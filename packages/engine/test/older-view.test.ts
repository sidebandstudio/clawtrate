// A connection that hasn't said it understands retries is sent the older view of a task: a
// retry's own turn names its own id where it would name its message, and a queued retry's
// cancellation is that turn cancelled. Everything else, and every connection that said it
// understands retries before a task was sent to it, is sent the task as kept. Each delivery is
// checked: a follow's snapshot, its catch-up, the live events, and a page of history.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { ENGINE_PROTOCOL, type EngineRecord, type StoredEvent } from "../src/index.ts";
import { olderEvent, olderTurn, olderTurns } from "../src/older-view.ts";
import type { Turn } from "../src/wire/frames.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { connect, owner, serve, type Frame, type Peer } from "./socket.ts";

const RESET = 50_000;

// Two more credentials: one that may only read, one that may read and operate.
const READER = "reader-secret-0c3e-4b1a-9d27-58f6";
const OPERATOR = "operator-secret-3b8e-4f02-a6d1-7c95";
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    credentialScopes: (credential: string, ownerSecret: string) =>
      credential === READER
        ? ["read"]
        : credential === OPERATOR
          ? ["read", "operate"]
          : real.credentialScopes(credential, ownerSecret),
  };
});

/** A record with Ada on Codex's own subscription, and the person's, runner's and worker's commits. */
function engine(path = recordPath()) {
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  db.exec(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
     VALUES ('ada', 'Ada', 'null', 'codex', 'full', 0, 'ready', 'codex')`,
  );
  db.close();
  let now = 1000;
  const ok = (kind: string, payload: Record<string, unknown>, at = ++now) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const turns = (taskId: string) => record.snapshot(taskId).turns;
  /** A turn begun on Codex's own that stops on a usage limit. */
  const stopOnLimit = (turnId: string) => {
    ok("turn.begin", { turnId, subscriptionId: "codex" });
    ok("turn.end", {
      turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "The usage limit was reached.",
      resetsAt: RESET,
    });
  };
  /** Ada's task with the person's message, stopped on a usage limit. */
  const failed = () => {
    const taskId = String(ok("task.create", { botId: "ada" }).events[0]?.taskId);
    ok("message.send", { taskId, text: "Read the note" });
    const turn = turns(taskId)[0]!;
    stopOnLimit(turn.id);
    return { taskId, turnId: turn.id, messageId: turn.messageId };
  };
  /** The retry asked for and its time come: its own turn, queued. */
  const retry = (turnId: string, taskId: string) => {
    ok("turn.retry.schedule", { turnId });
    ok("turn.retry", { turnId }, RESET);
    return turns(taskId).find((each) => each.retryOf === turnId)!;
  };
  const reopen = () => {
    record.close();
    record = testRecord(path, { newId: randomUUID });
    return record;
  };
  /** How many events the record holds. */
  const written = () => {
    const read = new DatabaseSync(path, { readOnly: true });
    try {
      return Number((read.prepare("SELECT count(*) AS n FROM events").get() as { n: number }).n);
    } finally {
      read.close();
    }
  };
  return { record: () => record, ok, turns, stopOnLimit, failed, retry, reopen, written };
}

/** The next frame of `kind`, skipping the shell. */
async function next(peer: Peer, t: string): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (frame.t === t) return frame;
  }
}
const events = async (peer: Peer) => (await next(peer, "task.events")).events as StoredEvent[];
let calls = 0;
/** Says what the peer's app understands; the engine's answer. */
async function understands(peer: Peer, payload: Record<string, unknown>) {
  const id = `u${++calls}`;
  peer.send({ t: "call", id, kind: "connection.understands", payload });
  return next(peer, "answer");
}
const follow = async (peer: Peer, taskId: string, after?: number) => {
  peer.send({ t: "follow", stream: "task", taskId, ...(after === undefined ? {} : { after }) });
  return peer.next();
};
const turnsOf = (frame: Frame) => frame.turns as Turn[];

describe("the older view, itself", () => {
  const queued: StoredEvent = {
    sequence: 7,
    eventId: "e7",
    commandId: "c7",
    taskId: "t1",
    kind: "turn.queued",
    occurredAt: 1,
    payload: { turnId: "u2", messageId: "m1", handed: false, retryOf: "u1" },
  };

  it("a retry's own turn queued names its own id as its message, its sequence and ids as kept", () => {
    expect(olderEvent(queued)).toEqual({
      ...queued,
      payload: { turnId: "u2", messageId: "u2", handed: false, retryOf: "u1" },
    });
  });

  it("a queued retry cancelled is that turn cancelled, its id as both turn and message", () => {
    const cancelled = {
      ...queued,
      kind: "turn.retry.cancelled",
      payload: { turnId: "u1", why: "cancelled", retryTurnId: "u2" },
    };
    expect(olderEvent(cancelled)).toEqual({
      ...queued,
      kind: "turn.cancelled",
      payload: { turnId: "u2", messageId: "u2" },
    });
  });

  it("leaves an ordinary queued message, a scheduled retry's cancellation and every other event as kept", () => {
    const ordinary = { ...queued, payload: { turnId: "u2", messageId: "m2", handed: false } };
    const scheduledOnly = {
      ...queued,
      kind: "turn.retry.cancelled",
      payload: { turnId: "u1", why: "message" },
    };
    const began = { ...queued, kind: "turn.began", payload: { turnId: "u2" } };
    for (const event of [ordinary, scheduledOnly, began]) expect(olderEvent(event)).toBe(event);
  });

  it("a turn: a retry's own names its own id; any other is as kept", () => {
    const turn = { id: "u2", messageId: "m1", retryOf: "u1" } as Turn;
    const plain = { id: "u1", messageId: "m1" } as Turn;
    expect(olderTurn(turn)).toEqual({ ...turn, messageId: "u2" });
    expect(olderTurn(plain)).toBe(plain);
    const page = { turns: [plain], messages: [] };
    expect(olderTurns(page)).toBe(page);
    expect(olderTurns({ turns: [plain, turn] }).turns.map((each) => each.messageId)).toEqual([
      "m1",
      "u2",
    ]);
  });
});

describe("each delivery, to an older and a declared connection on one engine", () => {
  async function two(e: ReturnType<typeof engine>) {
    const { port } = await serve(e.record());
    const older = await owner(port);
    const declared = await owner(port);
    expect((await understands(declared, { retries: true })).value).toEqual({ retries: true });
    return { port, older, declared };
  }

  it("live: the retry queued and its cancellation, each as the connection's view has it", async () => {
    const e = engine();
    const f = e.failed();
    const { older, declared } = await two(e);
    await follow(older, f.taskId);
    await follow(declared, f.taskId);
    const retryTurn = e.retry(f.turnId, f.taskId);

    const queuedOf = async (peer: Peer) => {
      for (;;) {
        const found = (await events(peer)).find((event) => event.kind === "turn.queued");
        if (found) return found.payload;
      }
    };
    expect(await queuedOf(older)).toMatchObject({ turnId: retryTurn.id, messageId: retryTurn.id });
    expect(await queuedOf(declared)).toMatchObject({
      turnId: retryTurn.id,
      messageId: f.messageId,
      retryOf: f.turnId,
    });

    e.ok("turn.retry.cancel", { turnId: f.turnId, retryTurnId: retryTurn.id });
    expect((await events(older))[0]).toMatchObject({
      kind: "turn.cancelled",
      payload: { turnId: retryTurn.id, messageId: retryTurn.id },
    });
    expect((await events(declared))[0]).toMatchObject({
      kind: "turn.retry.cancelled",
      payload: { turnId: f.turnId, retryTurnId: retryTurn.id },
    });
    // The record keeps the original message and its failed turn either way.
    expect(e.turns(f.taskId).map((turn) => turn.id)).toEqual([f.turnId]);
    expect(
      e
        .record()
        .snapshot(f.taskId)
        .messages.map((each) => each.id),
    ).toEqual([f.messageId]);
  });

  it("a follow's snapshot and its catch-up, while queued, begun and ended", async () => {
    const e = engine();
    const f = e.failed();
    const before = e.record().snapshot(f.taskId).sequence;
    const retryTurn = e.retry(f.turnId, f.taskId);
    const { port } = await two(e);
    const check = async () => {
      const older = await owner(port);
      const declared = await owner(port);
      await understands(declared, { retries: true });
      const seen = (frame: Frame) =>
        turnsOf(frame).find((turn) => turn.id === retryTurn.id)?.messageId;
      expect(seen(await follow(older, f.taskId))).toBe(retryTurn.id);
      expect(seen(await follow(declared, f.taskId))).toBe(f.messageId);
      // The original's own turn is as kept for both.
      const olderAgain = await owner(port);
      const caught = (await follow(olderAgain, f.taskId, before)).events as StoredEvent[];
      return caught;
    };
    expect((await check()).find((event) => event.kind === "turn.queued")?.payload.messageId).toBe(
      retryTurn.id,
    );
    e.ok("turn.begin", { turnId: retryTurn.id, subscriptionId: "codex" });
    await check();
    e.ok("turn.end", { turnId: retryTurn.id, status: "finished" });
    await check();
  });

  it("a page of history: the retry's own turn names its own id for an older connection", async () => {
    const e = engine();
    const f = e.failed();
    const retryTurn = e.retry(f.turnId, f.taskId);
    e.ok("turn.begin", { turnId: retryTurn.id, subscriptionId: "codex" });
    e.ok("turn.end", { turnId: retryTurn.id, status: "finished" });
    e.ok("message.send", { taskId: f.taskId, text: "Thanks" });
    const last = e.record().snapshot(f.taskId).messages.at(-1)!.id;
    const { older, declared } = await two(e);
    const page = async (peer: Peer) => {
      peer.send({
        t: "read",
        id: `h${++calls}`,
        kind: "task.history",
        payload: { taskId: f.taskId, before: last },
      });
      const answer = await next(peer, "answer");
      return (answer.value as { turns: Turn[] }).turns;
    };
    const ids = (turns: Turn[]) => turns.map((turn) => [turn.id, turn.messageId]);
    expect(ids(await page(older))).toEqual([
      [f.turnId, f.messageId],
      [retryTurn.id, retryTurn.id],
    ]);
    expect(ids(await page(declared))).toEqual([
      [f.turnId, f.messageId],
      [retryTurn.id, f.messageId],
    ]);
  });

  it("said after a task was sent, it changes nothing: the connection keeps the older view", async () => {
    const e = engine();
    const f = e.failed();
    const { port } = await two(e);
    const late = await owner(port);
    await follow(late, f.taskId);
    expect((await understands(late, { retries: true })).value).toEqual({ retries: false });
    const retryTurn = e.retry(f.turnId, f.taskId);
    for (;;) {
      const found = (await events(late)).find((event) => event.kind === "turn.queued");
      if (found) {
        expect(found.payload.messageId).toBe(retryTurn.id);
        break;
      }
    }
  });

  it("a new connection starts again with the older view; a restarted engine too", async () => {
    const e = engine();
    const f = e.failed();
    const retryTurn = e.retry(f.turnId, f.taskId);
    const { port, declared } = await two(e);
    expect(
      turnsOf(await follow(declared, f.taskId)).find((t) => t.id === retryTurn.id)?.messageId,
    ).toBe(f.messageId);
    declared.socket.close();
    await declared.closed;
    // The same app, reattached, before saying anything.
    const again = await owner(port);
    expect(
      turnsOf(await follow(again, f.taskId)).find((t) => t.id === retryTurn.id)?.messageId,
    ).toBe(retryTurn.id);

    const reopened = await serve(e.reopen());
    const after = await owner(reopened.port);
    expect(
      turnsOf(await follow(after, f.taskId)).find((t) => t.id === retryTurn.id)?.messageId,
    ).toBe(retryTurn.id);
  });

  it("a retry of a retry names its own id too; an ordinary queued message keeps its own", async () => {
    const e = engine();
    const f = e.failed();
    const first = e.retry(f.turnId, f.taskId);
    e.stopOnLimit(first.id);
    const second = e.retry(first.id, f.taskId);
    // An ordinary message, queued behind a running turn of another task's sort: its own.
    const other = e.failed();
    e.ok("turn.begin", { turnId: e.retry(other.turnId, other.taskId).id, subscriptionId: "codex" });
    e.ok("message.send", { taskId: other.taskId, text: "And this" });
    const { older } = await two(e);
    const ids = (frame: Frame) => turnsOf(frame).map((turn) => [turn.id, turn.messageId]);
    expect(ids(await follow(older, f.taskId))).toEqual([
      [f.turnId, f.messageId],
      [first.id, first.id],
      [second.id, second.id],
    ]);
    const otherTurns = ids(await follow(older, other.taskId));
    const messages = e.record().snapshot(other.taskId).messages;
    const queuedTurn = e.turns(other.taskId).find((turn) => turn.status === "queued");
    expect(queuedTurn?.retryOf).toBeUndefined();
    expect(otherTurns).toContainEqual([queuedTurn!.id, messages.at(-1)!.id]);
  });

  it("refuses a bad answer to what it understands, and gives no permission", async () => {
    const e = engine();
    const { older } = await two(e);
    const bad = await understands(older, { retries: "yes" });
    expect(bad).toMatchObject({ ok: false, reason: "Bad call." });
    expect((await understands(older, {})).value).toEqual({ retries: false });
  });
});

describe("saying it understands retries gives nothing", () => {
  /** A connection with `credential`, welcomed with `scopes`. */
  async function as(port: number, credential: string, scopes: string[]) {
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect(await peer.next()).toMatchObject({ t: "welcome", scopes });
    return peer;
  }
  const command = async (peer: Peer, kind: string, payload: Record<string, unknown>) => {
    peer.send({ t: "command", id: `c${++calls}`, kind, payload });
    return next(peer, "result");
  };

  it("a connection that may only read, having said it, still may not cancel a pending retry: nothing changes", async () => {
    const e = engine();
    const f = e.failed();
    const queued = e.retry(f.turnId, f.taskId);
    const { port } = await serve(e.record());
    const reader = await as(port, READER, ["read"]);
    expect((await understands(reader, { retries: true })).value).toEqual({ retries: true });
    const before = { snapshot: e.record().snapshot(f.taskId), written: e.written() };
    expect(
      await command(reader, "turn.retry.cancel", { turnId: f.turnId, retryTurnId: queued.id }),
    ).toMatchObject({ ok: false, reason: "not allowed" });
    expect(e.record().snapshot(f.taskId)).toEqual(before.snapshot);
    expect(e.written()).toBe(before.written);
  });

  it("a connection that may operate, having said nothing, cancels it", async () => {
    const e = engine();
    const f = e.failed();
    const queued = e.retry(f.turnId, f.taskId);
    const { port } = await serve(e.record());
    const operator = await as(port, OPERATOR, ["read", "operate"]);
    expect(
      await command(operator, "turn.retry.cancel", { turnId: f.turnId, retryTurnId: queued.id }),
    ).toMatchObject({ ok: true });
    expect(e.turns(f.taskId).map((turn) => turn.id)).toEqual([f.turnId]);
    expect(e.turns(f.taskId)[0]?.retry).toMatchObject({ state: "cancelled", why: "cancelled" });
  });

  it("the owner, having said it, can't schedule or move a retry: unknown commands, nothing written", async () => {
    const e = engine();
    const f = e.failed();
    const { port } = await serve(e.record());
    const declared = await owner(port);
    expect((await understands(declared, { retries: true })).value).toEqual({ retries: true });
    const written = e.written();
    for (const [kind, payload] of [
      ["turn.retry.schedule", { turnId: f.turnId }],
      ["turn.retry.move", { turnId: f.turnId, subscriptionId: "codex" }],
    ] as const) {
      expect(await command(declared, kind, payload)).toMatchObject({
        ok: false,
        reason: "unknown command",
      });
    }
    expect(e.written()).toBe(written);
    expect(e.turns(f.taskId)[0]?.retry).toBeUndefined();
  });
});

describe("#3145: a message's quotes, to a connection that hasn't said it reads them", () => {
  const WORDS = "> Quoting Ada:\n> Got\n\nSlow down\n\nThanks";
  const ONLY = "> Quoting Ada:\n> it\n\nKeep both";

  /** Ada's task with her finished reply "Got it". */
  function replied(e: ReturnType<typeof engine>) {
    const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
    e.ok("message.send", { taskId, text: "Start" });
    const turnId = e.turns(taskId)[0]!.id;
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    e.ok("turn.message", { turnId, messageId: "answer-1", text: "Got it", whole: true });
    e.ok("turn.end", { turnId, status: "finished" });
    return taskId;
  }
  /** The person's message quoting the reply with words of their own, and one that is only a quote. */
  function quote(e: ReturnType<typeof engine>, taskId: string) {
    const passage = { messageId: "answer-1", at: 0, text: "Got", comment: "Slow down" };
    e.ok("message.send", { taskId, text: "Thanks", quotes: [passage] });
    const only = { messageId: "answer-1", at: 4, text: "it", comment: "Keep both" };
    e.ok("message.send", { taskId, quotes: [only] });
  }
  async function two(e: ReturnType<typeof engine>) {
    const { port } = await serve(e.record());
    const older = await owner(port);
    const current = await owner(port);
    expect((await understands(current, { quotes: true })).value).toEqual({
      retries: false,
      quotes: true,
    });
    return { older, current };
  }
  /** The two quoting messages, between the first message and any later one. */
  const quoted = (messages: Frame[]) =>
    messages.filter((each) => each.role === "person").slice(1, 3) as Frame[];

  it("#3145: a live message with words and quotes, and one with quotes only, reach an older client as text", async () => {
    const e = engine();
    const taskId = replied(e);
    const { older, current } = await two(e);
    await follow(older, taskId);
    await follow(current, taskId);
    quote(e, taskId);
    const sent = async (peer: Peer) => {
      const found: Frame[] = [];
      while (found.length < 2) {
        for (const event of await events(peer))
          if (event.kind === "message.sent") found.push(event.payload as Frame);
      }
      return found;
    };
    const [words, only] = await sent(older);
    expect(words).toMatchObject({ text: WORDS });
    expect(only).toMatchObject({ text: ONLY });
    expect(words).not.toHaveProperty("quotes");
    expect(only).not.toHaveProperty("quotes");
    const [kept, keptOnly] = await sent(current);
    expect(kept).toMatchObject({ text: "Thanks", quotes: [{ text: "Got", from: "Ada" }] });
    expect(keptOnly).toMatchObject({ text: "", quotes: [{ text: "it", comment: "Keep both" }] });
  });

  it("#3145: a follow's snapshot and a page of history reach an older client as text; the record keeps the quotes", async () => {
    const e = engine();
    const taskId = replied(e);
    quote(e, taskId);
    e.ok("message.send", { taskId, text: "Next" });
    const last = e.record().snapshot(taskId).messages.at(-1)!.id;
    const { older, current } = await two(e);
    const page = async (peer: Peer) => {
      peer.send({
        t: "read",
        id: `h${++calls}`,
        kind: "task.history",
        payload: { taskId, before: last },
      });
      return quoted(((await next(peer, "answer")).value as { messages: Frame[] }).messages);
    };
    const plain = (messages: Frame[]) => {
      expect(messages).toMatchObject([{ text: WORDS }, { text: ONLY }]);
      for (const each of messages) expect(each).not.toHaveProperty("quotes");
    };
    const kept = [
      { text: "Thanks", quotes: [{ text: "Got" }] },
      { text: "", quotes: [{ text: "it" }] },
    ];
    plain(quoted((await follow(older, taskId)).messages as Frame[]));
    plain(await page(older));
    expect(quoted((await follow(current, taskId)).messages as Frame[])).toMatchObject(kept);
    expect(await page(current)).toMatchObject(kept);
    expect(quoted(e.record().snapshot(taskId).messages as unknown as Frame[])).toMatchObject(kept);
  });
});

describe("#4730: the mark on a bot's progress notes goes only to an app that asks for it", () => {
  const NOTE = "I'm reading the plant list first.";
  const ANSWER = "The fern needs water.";

  /** Ada's task, her note said and marked in a turn still going. */
  function noted(e: ReturnType<typeof engine>) {
    const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
    e.ok("message.send", { taskId, text: "Which plant needs water?" });
    const turnId = e.turns(taskId)[0]!.id;
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    const say = (messageId: string, text: string) =>
      e.ok("turn.message", { turnId, messageId, text, whole: true });
    const mark = (messageId: string) =>
      e.ok("turn.progress", { turnId, messageIds: [messageId], progress: true });
    return { taskId, turnId, say, mark };
  }
  async function two(e: ReturnType<typeof engine>) {
    const { port } = await serve(e.record());
    const older = await owner(port);
    const current = await owner(port);
    expect((await understands(current, { progress: true })).value).toMatchObject({
      progress: true,
    });
    return { port, older, current };
  }
  /** What a bot's messages say, each with its mark if it was sent one. */
  const said = (messages: unknown) =>
    (messages as Frame[])
      .filter((each) => each.role === "bot")
      .map((each) => [each.text, each.progress]);

  it("#4730: a snapshot and a page of history: every word for both, the mark for the one that asked", async () => {
    const e = engine();
    const { taskId, turnId, say, mark } = noted(e);
    say("note", NOTE);
    mark("note");
    say("answer", ANSWER);
    e.ok("turn.end", { turnId, status: "finished" });
    e.ok("message.send", { taskId, text: "Thanks" });
    const last = e.record().snapshot(taskId).messages.at(-1)!.id;
    const { older, current } = await two(e);
    const page = async (peer: Peer) => {
      const id = `h${++calls}`;
      peer.send({ t: "read", id, kind: "task.history", payload: { taskId, before: last } });
      return ((await next(peer, "answer")).value as { messages: Frame[] }).messages;
    };
    const plain = [
      [NOTE, undefined],
      [ANSWER, undefined],
    ];
    const marked = [
      [NOTE, true],
      [ANSWER, undefined],
    ];
    expect(said((await follow(older, taskId)).messages)).toEqual(plain);
    expect(said(await page(older))).toEqual(plain);
    expect(said((await follow(current, taskId)).messages)).toEqual(marked);
    expect(said(await page(current))).toEqual(marked);
    expect(said(e.record().snapshot(taskId).messages)).toEqual(marked);
  });

  it("#4730: live and in a catch-up, the event that marks a note reaches only the one that asked", async () => {
    const e = engine();
    const { taskId, turnId, say, mark } = noted(e);
    const { port, older, current } = await two(e);
    const before = e.record().snapshot(taskId).sequence;
    await follow(older, taskId);
    await follow(current, taskId);
    say("note", NOTE);
    mark("note");
    say("answer", ANSWER);
    e.ok("turn.end", { turnId, status: "finished" });
    const kindsUntilEnd = async (peer: Peer) => {
      const kinds: string[] = [];
      while (!kinds.includes("turn.ended"))
        kinds.push(...(await events(peer)).map((event) => event.kind));
      return kinds;
    };
    const plain = await kindsUntilEnd(older);
    expect(plain.filter((kind) => kind === "message.progress")).toEqual([]);
    const marked = await kindsUntilEnd(current);
    expect(marked.filter((kind) => kind === "message.progress")).toHaveLength(1);
    // Only the mark is left out.
    expect(marked.filter((kind) => kind !== "message.progress")).toEqual(plain);

    const caughtUp = async (peer: Peer) =>
      ((await follow(peer, taskId, before)).events as StoredEvent[]).map((event) => event.kind);
    expect(await caughtUp(await owner(port))).toEqual(plain);
    const again = await owner(port);
    await understands(again, { progress: true });
    expect(await caughtUp(again)).toEqual(marked);
  });

  it("#4730: a mark taken back reaches an app that didn't ask too, which can hold one from an engine before this", async () => {
    const e = engine();
    const { taskId, turnId, say, mark } = noted(e);
    say("note", NOTE);
    mark("note");
    const { older } = await two(e);
    await follow(older, taskId);
    e.ok("turn.progress", { turnId, messageIds: ["note"], progress: false });
    expect(await events(older)).toMatchObject([
      { kind: "message.progress", payload: { messageIds: ["note"], progress: false } },
    ]);
  });
});
