import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  ProgramNotFoundError,
  ScriptedAgent,
  type AgentAdapter,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createTurnRunner,
  Live,
  MAX_UNSENT_FILE_BYTES,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import { createSituation } from "../src/situation.ts";
import { ALREADY_READ, LEFT_ITS_MACHINE } from "../src/turns/commands.ts";
import { recoverRunning } from "../src/effects.ts";
import { KEPT_FILES_MIGRATION } from "../src/schema.ts";
import { MAX_SENT_FILE_BYTES } from "../src/wire/frames.ts";
import {
  BEFORE_HANDED,
  BEFORE_KEPT_FILES,
  createTask,
  recordPath,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
import { manualClock, owner, serve, type Frame } from "./socket.ts";

const NOT_WAITING = "That message is not waiting.";
const NOT_YOURS = "That message is not yours to change.";
/** A turn that waits until the test lets it go, then answers. */
const HOLD: ScriptStep[] = [
  { type: "pause", ms: 1 },
  { type: "say", pieces: ["Done"] },
];
/** A turn its program was given and failed. */
const FAIL: ScriptStep[] = [{ type: "end", outcome: "failed", failure: { kind: "other" } }];
const HASH = "a".repeat(64);

/**
 * A record with a ready bot, Ada, its turn runner whose scripted agent holds each turn until the
 * test lets it go, and the note ahead of each turn. `launch` false makes the next session fail to
 * open, as a program that does not start; `notFound` as a program that is not there.
 */
async function engine(
  turns: ScriptStep[][] = Array.from({ length: 10 }, () => HOLD),
  options: { canSteer?: boolean; steer?: () => Promise<void> } = {},
) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.advance(10_000);
  const held: (() => void)[] = [];
  const agent = new ScriptedAgent({
    turns,
    clock: { sleep: () => new Promise<void>((resolve) => held.push(resolve)) },
    capabilities: { canSteer: options.canSteer === true },
  });
  /** Each steer's text and links, and whether its message had the handover mark then. */
  const steers: { text: string; links: unknown; marked: boolean }[] = [];
  /** What each turn was given: its text and the note ahead of it. */
  const given: { text: string; context: string | undefined; links: unknown }[] = [];
  /** Runs one statement on the record's file, apart from the record; a read's first row. */
  const sql = (statement: string, ...values: (string | number)[]) => {
    const db = new DatabaseSync(path);
    try {
      return db.prepare(statement).get(...values);
    } finally {
      db.close();
    }
  };
  const control = { launch: true, notFound: false };
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      if (!control.launch) throw new Error("The program would not start.");
      if (control.notFound) throw new ProgramNotFoundError("Not on this computer.");
      const session = await agent.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => (
          given.push({ text: turn.text, context: turn.context, links: turn.links }),
          session.startTurn(turn)
        ),
        async steerTurn(steer) {
          const marked = sql("SELECT handed_at FROM messages WHERE text = ?", steer.text);
          steers.push({ text: steer.text, links: steer.links, marked: marked?.handed_at != null });
          await options.steer?.();
          return session.steerTurn(steer);
        },
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", adapter]]),
    resolveBot: createBotResolver({ record, botsRoot: root, rules: "" }),
    live: new Live(),
    clock,
    situation: createSituation({ record, botsRoot: root, clock }),
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({
    handlers: { ...botEffectHandlers(record, root), ...runner.handlers },
    now: clock.now,
  });
  let n = 0;
  const commit = (kind: string, payload: Frame, id = `test-${++n}`) =>
    record.commit({ id, kind, payload, at: clock.now() });
  commit("bot.create", { name: "Ada", job: "", agent: "codex" });
  await worker.drain();
  const task = (title: string) =>
    String(commit("task.create", { botId: "ada", title }).events[0]?.taskId);
  const taskId = task("Plan");
  /** A person's message to the task: its id. */
  const send = (payload: Frame = {}) => {
    const result = commit("message.send", { taskId, text: "Hello", ...payload });
    expect(result.receipt.error).toBeNull();
    return String(result.receipt.made[0]);
  };
  const put = (name: string, size: number, inTask = taskId) => {
    const payload = { taskId: inTask, name, type: "text/plain", size, hash: HASH };
    const file = commit("file.put", payload);
    expect(file.receipt.error).toBeNull();
    return String((file.events[0]?.payload.file as { id: string }).id);
  };
  const turnOf = (messageId: string) =>
    record.view((state) => state.turnOfMessage(messageId))?.status;
  const message = (id: string) => record.view((state) => state.message(id));
  /** Lets the turn waiting go, once it waits. */
  const release = async () => {
    await vi.waitFor(() => expect(held.length).toBeGreaterThan(0));
    held.shift()?.();
  };
  const row = (messageId: string) => sql("SELECT * FROM messages WHERE id = ?", messageId);
  /** As a message the person wrote that no client sent: an answer sent as a new message. */
  const notByClient = (messageId: string) =>
    sql("UPDATE messages SET by_client = 0 WHERE id = ? RETURNING id", messageId);
  return {
    path,
    record,
    clock,
    worker,
    control,
    given,
    commit,
    task,
    taskId,
    send,
    put,
    turnOf,
    message,
    release,
    row,
    sql,
    notByClient,
    steers,
  };
}

const refusal = (result: { receipt: { status: string; error: string | null } }) =>
  result.receipt.status === "refused" ? result.receipt.error : "accepted";

describe("deleting a message that never ran", () => {
  it("removes a message whose program would not start, with its turn, files and links", async () => {
    const e = await engine();
    const budget = e.task("Budget");
    const fileId = e.put("notes.txt", 10);
    e.control.launch = false;
    const messageId = e.send({ files: [fileId], links: [budget] });
    await vi.waitFor(() => expect(e.turnOf(messageId)).toBe("failed"));
    expect(e.record.snapshot(e.taskId).task?.status).toBe("failed");

    const deleted = e.commit("message.delete", { messageId }, "delete-1");
    expect(refusal(deleted)).toBe("accepted");
    expect(deleted.events.map((event) => event.kind)).toEqual(["turn.cancelled"]);
    const after = e.record.snapshot(e.taskId);
    expect([after.messages, after.turns, after.task?.status]).toEqual([[], [], "idle"]);
    expect(e.record.view((state) => state.storedFile(fileId))).toBeUndefined();
    expect(e.row(messageId)).toBeUndefined();

    // The same command again answers as before and writes nothing; another finds nothing.
    const sequence = after.sequence;
    expect(e.commit("message.delete", { messageId }, "delete-1")).toMatchObject({
      committed: false,
      receipt: { status: "accepted" },
    });
    expect(refusal(e.commit("message.delete", { messageId }))).toBe("That message does not exist.");
    expect(e.record.snapshot(e.taskId).sequence).toBe(sequence);
  });

  it("refuses a message that ran, runs or waits, a bot's and a check-in's, and changes nothing", async () => {
    const e = await engine([HOLD, FAIL, HOLD, HOLD]);
    const ran = e.send({ text: "First" });
    await vi.waitFor(() => expect(e.turnOf(ran)).toBe("running"));
    const waiting = e.send({ text: "Second" });
    const before = e.record.snapshot(e.taskId);
    expect(refusal(e.commit("message.delete", { messageId: ran }))).toBe(ALREADY_READ);
    expect(refusal(e.commit("message.delete", { messageId: waiting }))).toBe(
      "That message is still waiting. Cancel it.",
    );
    expect(e.record.snapshot(e.taskId)).toEqual(before);

    await e.release();
    // Its program had it and failed: it ran.
    await vi.waitFor(() => expect(e.turnOf(waiting)).toBe("failed"));
    await vi.waitFor(() => expect(e.turnOf(ran)).toBe("finished"));
    const reply = e.record.snapshot(e.taskId).messages.find((each) => each.role === "bot");
    const checkIn = e.commit("checkin.create", {
      botId: "ada",
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "once", at: e.clock.now() + 3_600_000 },
    }).events[0]?.payload.checkIn as { id: string };
    const fired = e.commit("checkin.run", { checkInId: checkIn.id }).events;
    const byCheckIn = String(fired.find((each) => each.kind === "message.sent")?.payload.messageId);
    const ended = e.record.snapshot(e.taskId);
    for (const [messageId, reason] of [
      [ran, ALREADY_READ],
      [waiting, ALREADY_READ],
      [reply?.id ?? "", NOT_YOURS],
      [byCheckIn, NOT_YOURS],
    ] as const) {
      expect(refusal(e.commit("message.delete", { messageId })), messageId).toBe(reason);
    }
    expect(e.record.snapshot(e.taskId)).toEqual(ended);
  });
});

describe("taking a queued message back", () => {
  it("removes it and puts its files back unsent under the same ids, keeping none of its words", async () => {
    const e = await engine();
    const server = await serve(e.record, { clock: e.clock });
    const peer = await owner(server.port);
    const budget = e.task("Budget");
    e.send({ text: "First" });
    await vi.waitFor(() => expect(e.record.snapshot(e.taskId).turns[0]?.status).toBe("running"));
    const notes = e.put("notes.txt", 10);
    const plan = e.put("plan.txt", 20);
    const words = "Words only the person keeps";
    const queued = e.send({ text: words, files: [notes, plan], links: [budget] });
    expect(e.record.view((state) => state.unsentFileBytes())).toBe(0);
    e.clock.advance(60_000);

    const back = {
      t: "command",
      id: "back-1",
      kind: "queued.take-back",
      payload: { messageId: queued },
    };
    peer.send(back);
    const answer = await peer.next();
    expect(answer).toEqual({
      t: "result",
      id: "back-1",
      ok: true,
      committed: true,
      sequence: expect.any(Number),
      made: [],
      at: expect.any(Number),
    });
    expect(e.message(queued)).toBeUndefined();
    expect(e.turnOf(queued)).toBeUndefined();
    expect(e.record.snapshot(e.taskId).turns).toHaveLength(1);
    // No receipt, event, row or effect keeps its words.
    const db = new DatabaseSync(e.path);
    for (const table of ["receipts", "events", "messages", "effects"]) {
      expect(JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()), table).not.toContain(
        words,
      );
    }
    db.close();
    // Put and not sent, kept from now.
    for (const id of [notes, plan]) {
      expect(e.record.view((state) => state.storedFile(id))).toMatchObject({
        messageId: null,
        createdAt: e.clock.now(),
      });
    }
    expect(e.record.view((state) => state.unsentFileBytes())).toBe(0);
    // A repeat answers as any repeated command does.
    peer.send(back);
    expect(await peer.next()).toEqual({ ...answer, committed: false });

    // Sent again in a new message, or dropped.
    const again = e.send({ text: "Again", files: [notes] });
    expect(e.message(again)?.files).toEqual([
      { id: notes, name: "notes.txt", type: "text/plain", size: 10 },
    ]);
    expect(refusal(e.commit("file.drop", { fileId: plan }))).toBe("accepted");
    expect(e.record.view((state) => state.unsentFileBytes())).toBe(0);
  });

  it("refuses a message that is not waiting", async () => {
    const e = await engine();
    const running = e.send({ text: "First" });
    await vi.waitFor(() => expect(e.turnOf(running)).toBe("running"));
    expect(refusal(e.commit("queued.take-back", { messageId: running }))).toBe(NOT_WAITING);
    expect(refusal(e.commit("queued.take-back", { messageId: "no-such" }))).toBe(NOT_WAITING);
  });

  it("#4791: files of messages taken back never fill the room for files not sent, nor does it refuse an Edit", async () => {
    const e = await engine();
    e.send({ text: "First" });
    await vi.waitFor(() => expect(e.record.snapshot(e.taskId).turns[0]?.status).toBe("running"));
    const TOO_MANY = "Too many files are waiting to be sent. Send or remove some first.";
    const many = MAX_UNSENT_FILE_BYTES / 2 / MAX_SENT_FILE_BYTES;
    const half = Array.from({ length: many }, (_, n) => e.put(`${n}.bin`, MAX_SENT_FILE_BYTES));
    const queued = e.send({ text: "Big", files: half });
    // Every byte that may wait is taken by files only put, in other tasks.
    for (const title of ["Second", "Third"]) {
      const task = e.task(title);
      for (let n = 0; n < many; n++) e.put(`${n}.bin`, MAX_SENT_FILE_BYTES, task);
    }
    const oneMore = (taskId: string) =>
      refusal(
        e.commit("file.put", { taskId, name: "a.txt", type: "text/plain", size: 1, hash: HASH }),
      );
    const last = e.task("Fourth");
    expect(oneMore(last)).toBe(TOO_MANY);
    expect(refusal(e.commit("queued.take-back", { messageId: queued }))).toBe("accepted");
    // The files only put gone after their hour, the old ones lie there and block no one's upload.
    const at = e.clock.now() + 1;
    e.commit("files.expire", { before: at, keptBefore: 0 });
    expect(e.record.view((state) => state.unsentFileBytes())).toBe(0);
    expect(e.record.view((state) => half.every((id) => state.storedFile(id)))).toBe(true);
    for (const title of ["Fifth", "Sixth"]) {
      const task = e.task(title);
      for (let n = 0; n < many; n++) e.put(`${n}.bin`, MAX_SENT_FILE_BYTES, task);
    }
    // Their own task's room is what bounds them.
    expect(oneMore(e.taskId)).toBe("This task has no room for more files.");
  });

  it("#4791: taken back, sent and taken back again, a file is one file, kept from the last time", async () => {
    const e = await engine();
    e.send({ text: "First" });
    await vi.waitFor(() => expect(e.record.snapshot(e.taskId).turns[0]?.status).toBe("running"));
    const file = e.put("notes.txt", 10);
    const keptAt = () => e.sql("SELECT kept_at FROM files WHERE id = ?", file)?.kept_at;
    for (const text of ["Once", "Twice"]) {
      const queued = e.send({ text, files: [file] });
      expect(keptAt()).toBeNull();
      e.clock.advance(60_000);
      expect(refusal(e.commit("queued.take-back", { messageId: queued }))).toBe("accepted");
      expect(keptAt()).toBe(e.clock.now());
    }
    expect(e.sql("SELECT COUNT(*) AS n FROM files")?.n).toBe(1);
  });

  it("#4791: a record from before keeps what was taken back then, and nothing only put", async () => {
    const e = await engine();
    e.send({ text: "First" });
    await vi.waitFor(() => expect(e.record.snapshot(e.taskId).turns[0]?.status).toBe("running"));
    const back = e.put("back.txt", 10);
    const queued = e.send({ text: "Then", files: [back] });
    e.clock.advance(60_000);
    e.commit("queued.take-back", { messageId: queued });
    const waiting = e.put("waiting.txt", 10);
    e.send({ text: "Later", files: [waiting] });
    e.clock.advance(60_000);
    const onlyPut = e.put("put.txt", 10);
    const at = e.clock.now();
    e.record.close();

    const db = new DatabaseSync(e.path);
    db.exec(
      `${BEFORE_KEPT_FILES} UPDATE meta SET value = '${KEPT_FILES_MIGRATION - 1}' WHERE key = 'schema_version';`,
    );
    db.close();
    const record = testRecord(e.path);
    const ids = record.view((state) => state.unsentFiles(at + 1, 0).map((file) => file.id));
    expect(ids).toEqual([onlyPut]);
    const kept = record.view((state) => state.unsentFiles(0, at + 1).map((file) => file.id));
    expect(kept).toEqual([back]);
  });

  it("takes back whole or refuses whole when its turn starts at the same moment, either order", async () => {
    const e = await engine();
    const first = e.send({ text: "First" });
    await vi.waitFor(() => expect(e.turnOf(first)).toBe("running"));
    const fileId = e.put("notes.txt", 10);
    const taken = e.send({ text: "Taken", files: [fileId] });

    // Taken back as the turn before it ends: its turn never starts.
    await e.release();
    expect(refusal(e.commit("queued.take-back", { messageId: taken }))).toBe("accepted");
    await e.worker.drain();
    expect(e.given.map((each) => each.text)).toEqual(["First"]);
    expect(e.record.view((state) => state.storedFile(fileId))?.messageId).toBeNull();

    // Its turn began first: refused, and the message is whole.
    const started = e.send({ text: "Started", files: [fileId] });
    await vi.waitFor(() => expect(e.turnOf(started)).toBe("running"));
    expect(refusal(e.commit("queued.take-back", { messageId: started }))).toBe(NOT_WAITING);
    expect(e.message(started)?.files).toMatchObject([{ id: fileId }]);
    expect(e.record.view((state) => state.storedFile(fileId))?.messageId).toBe(started);
    await e.release();
    await vi.waitFor(() => expect(e.given.map((each) => each.text)).toEqual(["First", "Started"]));
  });
});

describe("unlinking a thread from a sent message", () => {
  /** A message linking Budget whose turn has finished, and Budget's id. */
  const linked = async () => {
    const e = await engine();
    const budget = e.task("Budget");
    const messageId = e.send({ text: "See", links: [budget] });
    await e.release();
    await vi.waitFor(() => expect(e.turnOf(messageId)).toBe("finished"));
    return { e, budget, messageId };
  };

  it("marks it unlinked in the snapshot, the history and its event, and tells the next turn once", async () => {
    const { e, budget, messageId } = await linked();
    const events: StoredEvent[] = [];
    onTestFinished(e.record.subscribe((event) => events.push(event)));
    e.clock.advance(5000);
    const at = e.clock.now();
    expect(refusal(e.commit("message.unlink", { messageId, taskId: budget }))).toBe("accepted");
    const link = { taskId: budget, name: "Budget", state: "unlinked", unlinkedAt: at };
    expect(events.map((event) => [event.kind, event.payload])).toEqual([
      ["message.unlinked", { messageId, taskId: budget, link }],
    ]);
    expect(e.message(messageId)?.links).toEqual([link]);
    const last = e.record.snapshot(e.taskId).messages.at(-1)?.id;
    const history = e.record.readers()["task.history"]!({
      taskId: e.taskId,
      before: last,
      limit: 5,
    }) as {
      value: { messages: { id: string; links: unknown[] }[] };
    };
    expect(history.value.messages.find((each) => each.id === messageId)?.links).toEqual([link]);
    // It stays unlinked whatever becomes of the thread.
    e.commit("task.delete", { taskId: budget });
    expect(e.message(messageId)?.links).toEqual([link]);

    // A second time writes nothing.
    expect(e.commit("message.unlink", { messageId, taskId: budget }).events).toEqual([]);

    const told = 'The person unlinked the thread "Budget": you can no longer read it.';
    e.send({ text: "Next" });
    await e.release();
    e.send({ text: "After" });
    await e.release();
    await vi.waitFor(() => expect(e.given).toHaveLength(3));
    expect(e.given.map((each) => [each.text, each.context?.includes(told)])).toEqual([
      ["See", false],
      ["Next", true],
      ["After", false],
    ]);
  });

  it("refuses a message not the person's, a waiting one, and a thread it does not link", async () => {
    const { e, budget, messageId } = await linked();
    const reply = e.record.snapshot(e.taskId).messages.find((each) => each.role === "bot");
    const running = e.send({ text: "Running" });
    await vi.waitFor(() => expect(e.turnOf(running)).toBe("running"));
    const waiting = e.send({ text: "Waiting", links: [budget] });
    const before = e.record.snapshot(e.taskId);
    for (const [payload, reason] of [
      [{ messageId: "no-such", taskId: budget }, "That message does not exist."],
      [{ messageId: reply?.id, taskId: budget }, NOT_YOURS],
      [{ messageId: waiting, taskId: budget }, "That message is still waiting."],
      [{ messageId, taskId: e.taskId }, "That message doesn't link that thread."],
    ] as const) {
      expect(refusal(e.commit("message.unlink", payload)), JSON.stringify(payload)).toBe(reason);
    }
    expect(e.record.snapshot(e.taskId)).toEqual(before);
  });

  it("opens a record from before with no link unlinked and every turn that is not waiting given", async () => {
    const { e, budget, messageId } = await linked();
    e.record.close();
    const db = new DatabaseSync(e.path);
    db.exec(BEFORE_HANDED);
    db.prepare("UPDATE meta SET value = '20' WHERE key = 'schema_version'").run();
    db.close();

    const after = testRecord(e.path);
    expect(after.snapshot(e.taskId).messages.find((each) => each.id === messageId)?.links).toEqual([
      { taskId: budget, name: "Budget", state: "open" },
    ]);
    expect(after.view((state) => state.turnOfMessage(messageId))?.handed).toBe(true);
  });
});

describe("a person's message no client sent", () => {
  it("is unlinked while its link reaches a task, and the reach ends", async () => {
    const e = await engine();
    const budget = e.task("Budget");
    const messageId = e.send({ text: "See", links: [budget] });
    await e.release();
    await vi.waitFor(() => expect(e.turnOf(messageId)).toBe("finished"));
    expect(e.notByClient(messageId)).toBeDefined();
    const reach = () => e.record.view((state) => state.linkReach("ada", e.taskId, budget));
    expect(reach()).toBe("open");
    expect(refusal(e.commit("message.unlink", { messageId, taskId: budget }))).toBe("accepted");
    expect(reach()).toBe("unlinked");
  });

  it("is deleted when it never ran and taken back while it waits", async () => {
    const e = await engine();
    e.control.launch = false;
    const failed = e.send({ text: "Failed" });
    await vi.waitFor(() => expect(e.turnOf(failed)).toBe("failed"));
    e.control.launch = true;
    const running = e.send({ text: "Running" });
    await vi.waitFor(() => expect(e.turnOf(running)).toBe("running"));
    const queued = e.send({ text: "Queued" });
    for (const id of [failed, queued]) expect(e.notByClient(id)).toBeDefined();
    expect(refusal(e.commit("message.delete", { messageId: failed }))).toBe("accepted");
    expect(refusal(e.commit("queued.take-back", { messageId: queued }))).toBe("accepted");
    expect([e.message(failed), e.message(queued)]).toEqual([undefined, undefined]);
  });
});

describe("a steered message", () => {
  it("is marked given before the program has it, and a link unlinked since is not handed again", async () => {
    let refuse = (_: Error) => {};
    const e = await engine(undefined, {
      canSteer: true,
      steer: () => new Promise<void>((_, reject) => (refuse = reject)),
    });
    const budget = e.task("Budget");
    const first = e.send({ text: "First" });
    await vi.waitFor(() => expect(e.turnOf(first)).toBe("running"));
    const steered = e.send({ text: "Steered", links: [budget] });
    expect(e.message(steered)?.status).toBe("steered");
    await vi.waitFor(() => expect(e.steers).toHaveLength(1));
    expect(e.steers[0]).toMatchObject({ text: "Steered", marked: true });

    // Unlinked once it is given; then the program would not take it, so it gets a turn of its own.
    expect(refusal(e.commit("message.unlink", { messageId: steered, taskId: budget }))).toBe(
      "accepted",
    );
    refuse(new Error("Not now."));
    await vi.waitFor(() => expect(e.turnOf(steered)).toBe("queued"));
    await e.release();
    await vi.waitFor(() => expect(e.given).toHaveLength(2));
    const told = 'The person unlinked the thread "Budget": you can no longer read it.';
    expect(e.given[1]).toMatchObject({ text: "Steered", links: undefined });
    expect(e.given[1]?.context).toContain(told);
  });

  it("#2531: a steer to a turn on a machine that the process ended before giving it gets a turn of its own", () => {
    const path = recordPath();
    const record = testRecord(path);
    let n = 0;
    const commit = (kind: string, payload: Frame) =>
      record.commit({ id: `c-${++n}`, kind, payload, at: 1000 });
    const taskId = taskIdOf(createTask(record, "create"));
    const turnId = String(
      commit("message.send", { taskId, text: "First" }).events[0]?.payload.startsTurn,
    );
    const db = new DatabaseSync(path);
    db.prepare("UPDATE turns SET works_on = 'machine-1' WHERE id = ?").run(turnId);
    commit("turn.begin", { turnId, canSteer: true });
    const messageId = String(commit("message.send", { taskId, text: "Steered" }).receipt.made[0]);
    expect(record.view((state) => state.message(messageId))?.status).toBe("steered");
    // Its steer was running, never handed, when the process ended: cancelled, as the restart does.
    db.prepare("UPDATE effects SET status = 'running' WHERE kind = 'turn.steer'").run();
    recoverRunning(db, 2000);
    db.close();
    commit("turns.recover", {});
    expect(record.view((state) => state.message(messageId))?.status).not.toBe("steered");
    // A turn of its own; this bot is no longer on that machine, so it is written ended with why.
    expect(record.view((state) => state.turnOfMessage(messageId))).toMatchObject({
      status: "failed",
      failureMessage: LEFT_ITS_MACHINE,
    });
  });

  it("#2531: a steer or an answer given to a turn on a machine as the process ended is never given again", () => {
    const path = recordPath();
    const record = testRecord(path);
    let n = 0;
    const commit = (kind: string, payload: Frame) =>
      record.commit({ id: `c-${++n}`, kind, payload, at: 1000 });
    const raw = (sql: string, ...values: string[]) => {
      const db = new DatabaseSync(path);
      try {
        return db.prepare(sql).all(...values);
      } finally {
        db.close();
      }
    };
    const working = (onMachine: boolean) => {
      const taskId = taskIdOf(createTask(record, `create-${++n}`));
      const turnId = String(
        commit("message.send", { taskId, text: "First" }).events[0]?.payload.startsTurn,
      );
      if (onMachine) raw("UPDATE turns SET works_on = 'machine-1' WHERE id = ?", turnId);
      commit("turn.begin", { turnId, canSteer: true });
      commit("message.send", { taskId, text: "Steered" });
      commit("turn.request", {
        turnId,
        requestId: "q1",
        kind: "question",
        prompt: "Which day?",
        options: [],
        status: "open",
      });
      commit("request.answer", { turnId, requestId: "q1", answer: { text: "Friday" } });
      return turnId;
    };
    // By id: a cancelled effect keeps none of its payload.
    const idsOf = (turnId: string) =>
      raw(
        `SELECT effect_id FROM effects WHERE kind IN ('turn.steer', 'request.respond')
           AND json_extract(payload_json, '$.turnId') = ?`,
        turnId,
      ).map((row) => String(row.effect_id));
    const given = (ids: string[]) =>
      `SELECT kind, status FROM effects WHERE effect_id IN (${ids.map((id) => `'${id}'`).join(", ")})
         ORDER BY kind`;
    const there = idsOf(working(true));
    const here = idsOf(working(false));
    // Both were running when the process ended.
    raw("UPDATE effects SET status = 'running' WHERE kind IN ('turn.steer', 'request.respond')");
    const db = new DatabaseSync(path);
    recoverRunning(db, 2000);
    db.close();
    expect(raw(given(there))).toEqual([
      { kind: "request.respond", status: "cancelled" },
      { kind: "turn.steer", status: "cancelled" },
    ]);
    // A turn here goes on as before: tried again, and falls back when it finds no turn.
    expect(raw(given(here))).toEqual([
      { kind: "request.respond", status: "pending" },
      { kind: "turn.steer", status: "pending" },
    ]);
  });

  it("#2531: meant for a turn on a machine the bot has left, is never run anywhere else, a steer or an answer", () => {
    const path = recordPath();
    const record = testRecord(path);
    let n = 0;
    const commit = (kind: string, payload: Frame) =>
      record.commit({ id: `c-${++n}`, kind, payload, at: 1000 });
    const taskId = taskIdOf(createTask(record));
    const first = commit("message.send", { taskId, text: "First" });
    const turnId = String(first.events[0]?.payload.startsTurn);
    // It ran on a machine; the bot works here now.
    const db = new DatabaseSync(path);
    db.prepare(
      "UPDATE turns SET works_on = 'machine-1', subscription_id = 'codex' WHERE id = ?",
    ).run(turnId);
    db.close();
    commit("turn.begin", { turnId, canSteer: true });
    const steered = String(commit("message.send", { taskId, text: "Steered" }).receipt.made[0]);
    commit("message.hand", { messageId: steered });
    commit("turn.request", {
      turnId,
      requestId: "q1",
      kind: "question",
      prompt: "Which day?",
      options: [],
      status: "open",
    });
    commit("request.answer", { turnId, requestId: "q1", answer: { text: "Friday" } });
    commit("turn.end", { turnId, status: "failed" });

    commit("message.requeue", { messageId: steered, refused: true });
    const own = record.view((state) => state.turnOfMessage(steered));
    expect(own).toMatchObject({ status: "failed", failureMessage: LEFT_ITS_MACHINE });
    const before = record.snapshot(taskId).messages.length;
    expect(commit("request.forward", { turnId, requestId: "q1" }).events).toEqual([]);
    expect(record.snapshot(taskId).messages).toHaveLength(before);
  });

  it("can't be unlinked before its steer is given, and stays given if it is requeued and fails", () => {
    const record = testRecord();
    let n = 0;
    const commit = (kind: string, payload: Frame) =>
      record.commit({ id: `c-${++n}`, kind, payload, at: 1000 });
    const taskId = taskIdOf(createTask(record));
    const budget = taskIdOf(createTask(record, "create-2"));
    const first = commit("message.send", { taskId, text: "First" });
    const firstTurn = String(first.events[0]?.payload.startsTurn);
    commit("turn.begin", { turnId: firstTurn, canSteer: true });
    const steered = String(
      commit("message.send", { taskId, text: "Steered", links: [budget] }).receipt.made[0],
    );
    expect(record.view((state) => state.message(steered))?.status).toBe("steered");
    const unlink = () => refusal(commit("message.unlink", { messageId: steered, taskId: budget }));
    expect(unlink()).toBe("That message is still waiting.");
    commit("message.hand", { messageId: steered });
    expect(unlink()).toBe("accepted");

    // The program would not take it: a turn of its own, which fails before it starts.
    commit("message.requeue", { messageId: steered });
    commit("turn.end", { turnId: firstTurn, status: "finished" });
    const own = String(record.view((state) => state.turnOfMessage(steered))?.id);
    commit("turn.begin", { turnId: own });
    commit("turn.end", { turnId: own, status: "failed" });
    expect(refusal(commit("message.delete", { messageId: steered }))).toBe(ALREADY_READ);
  });
});

it("never removes or changes a message that ran: only its link is marked", async () => {
  const e = await engine([FAIL, HOLD]);
  const budget = e.task("Budget");
  const fileId = e.put("notes.txt", 10);
  const messageId = e.send({ text: "See", files: [fileId], links: [budget] });
  await vi.waitFor(() => expect(e.turnOf(messageId)).toBe("failed"));
  const before = e.row(messageId) as Record<string, unknown>;

  expect(refusal(e.commit("message.delete", { messageId }))).toBe(ALREADY_READ);
  expect(refusal(e.commit("queued.take-back", { messageId }))).toBe(NOT_WAITING);
  expect(e.row(messageId)).toEqual(before);
  expect(refusal(e.commit("message.unlink", { messageId, taskId: budget }))).toBe("accepted");
  const { links_json: links, ...rest } = e.row(messageId) as Record<string, unknown>;
  const { links_json: linksBefore, ...restBefore } = before;
  expect(rest).toEqual(restBefore);
  expect(JSON.parse(String(links))).toEqual([
    { ...(JSON.parse(String(linksBefore)) as object[])[0], unlinkedAt: e.clock.now() },
  ]);
  expect(e.record.view((state) => state.storedFile(fileId))?.messageId).toBe(messageId);
  expect(e.record.view((state) => state.linkReach("ada", e.taskId, budget))).toBe("unlinked");
});

/**
 * The `handed` of the turn `messageId` started, the same in the whole snapshot and in a page of it
 * (the history's own read); and `message.delete` of the message agrees with it: accepted for a turn
 * that ended with it false, refused with it true. Last in a test: an accepted delete removes it.
 */
function handedAgrees(record: EngineRecord, taskId: string, messageId: string): boolean {
  const whole = record.snapshot(taskId).turns.find((turn) => turn.messageId === messageId);
  const paged = record.snapshot(taskId, 100).turns.find((turn) => turn.messageId === messageId);
  if (whole === undefined) throw new Error("The message started no turn.");
  expect(paged?.handed).toBe(whole.handed);
  expect(record.view((state) => state.turnOfMessage(messageId))?.handed).toBe(whole.handed);
  const ended = whole.status !== "queued" && whole.status !== "running";
  const deleted = record.commit({
    id: `delete-${messageId}`,
    kind: "message.delete",
    payload: { messageId },
    at: 9000,
  });
  expect(refusal(deleted)).toBe(ended && !whole.handed ? "accepted" : ALREADY_READ);
  return whole.handed;
}

/** A record with two tasks, and commands sent to it as a person and the turn runner send them. */
function turnsRecord(path = recordPath()) {
  const record = testRecord(path);
  let n = 0;
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `${kind}-${++n}`, kind, payload, at: 1000 + n });
  const taskId = taskIdOf(createTask(record));
  const other = taskIdOf(createTask(record, "create-2"));
  /** A person's message: its id and its turn's. */
  const send = (text: string, inTask = taskId, carries: Frame = {}) => {
    const sent = commit("message.send", { taskId: inTask, text, ...carries });
    return {
      messageId: String(sent.receipt.made[0]),
      turnId: String(sent.events[0]?.payload.startsTurn),
    };
  };
  const turnEvents = (kind: string) =>
    record
      .eventsAfter(0)
      .filter((event) => event.kind === kind)
      .map((event) => event.payload.handed);
  return { record, commit, taskId, other, send, turnEvents };
}

describe("#6218: Stop of a run whose program ended before it was given its message", () => {
  /** A message with a file and a chat linked, its run begun; `back` puts it back to wait. */
  const begun = () => {
    const e = turnsRecord();
    const payload = {
      taskId: e.taskId,
      name: "notes.txt",
      type: "text/plain",
      size: 3,
      hash: HASH,
    };
    const file = (e.commit("file.put", payload).events[0]?.payload.file as { id: string }).id;
    const { messageId, turnId } = e.send("Print this", e.taskId, {
      files: [file],
      links: [e.other],
    });
    e.commit("turn.begin", { turnId });
    const back = () => e.commit("turn.requeue", { turnId, after: 90_000 });
    const stop = () => e.commit("turn.stop", { turnId });
    const shown = () => e.record.snapshot(e.taskId);
    /** The message as it was sent, and its run stopped with nothing given. */
    const isKept = () => {
      expect(shown().turns).toMatchObject([
        { id: turnId, status: "stopped", stopRequested: true, stopReason: null, handed: false },
      ]);
      expect(shown().messages).toMatchObject([
        { id: messageId, text: "Print this", files: [{ id: file }], links: [{ taskId: e.other }] },
      ]);
    };
    return { ...e, messageId, turnId, file, back, stop, shown, isKept };
  };

  it("#6218: keeps the message with its files and chats when the program ended first", () => {
    const e = begun();
    e.back();
    expect(e.shown().turns).toMatchObject([{ status: "queued" }]);
    expect(refusal(e.stop())).toBe("accepted");
    e.isKept();
    // It never begins again, and can be deleted as any message that never ran.
    expect(e.commit("turn.begin", { turnId: e.turnId }).events).toEqual([]);
    e.isKept();
    expect(refusal(e.commit("message.delete", { messageId: e.messageId }))).toBe("accepted");
    expect(e.shown().messages).toEqual([]);
  });

  it("#6218: keeps it as well when Stop came first", () => {
    const e = begun();
    e.stop();
    expect(e.back().events).toEqual([]);
    e.commit("turn.end", { turnId: e.turnId, status: "stopped" });
    e.isKept();
  });

  it("#6218: keeps it when two devices press Stop, before and after the program ended", () => {
    for (const order of [
      ["back", "stop", "stop"],
      ["stop", "back", "stop"],
    ] as const) {
      const e = begun();
      for (const step of order) e[step]();
      e.commit("turn.end", { turnId: e.turnId, status: "stopped" });
      e.isKept();
      expect(e.turnEvents("turn.stopping")).toEqual([false]);
      expect(e.turnEvents("turn.ended")).toEqual([false]);
    }
  });

  it("#6218: a Cancel after that Stop finds nothing waiting, and one before it takes the message back", () => {
    const e = begun();
    e.back();
    e.stop();
    expect(refusal(e.commit("queued.cancel", { messageId: e.messageId }))).toBe(NOT_WAITING);
    e.isKept();

    const first = begun();
    first.back();
    expect(refusal(first.commit("queued.cancel", { messageId: first.messageId }))).toBe("accepted");
    expect(refusal(first.stop())).toBe("That turn does not exist.");
    expect(first.shown().messages).toEqual([]);
  });

  it("#6218: after a restart a Stop keeps the message of a run that had begun, and takes back one that never did", () => {
    const path = recordPath();
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const { record, commit, taskId, other, send } = turnsRecord(path);
    const back = send("Print this");
    commit("turn.begin", { turnId: back.turnId });
    commit("turn.requeue", { turnId: back.turnId });
    const never = send("And this", other);
    // The engine had taken both starts, and ended before either run began.
    db.prepare(
      "UPDATE effects SET status = 'running' WHERE kind = 'turn.start' AND status = 'pending'",
    ).run();
    commit("turns.recover", {});
    for (const { turnId } of [back, never]) {
      expect(record.view((state) => state.attempt(turnId))).toMatchObject({ phase: "queued" });
      expect(refusal(commit("turn.stop", { turnId }))).toBe("accepted");
    }
    expect(record.snapshot(taskId)).toMatchObject({
      turns: [{ id: back.turnId, status: "stopped" }],
      messages: [{ id: back.messageId, text: "Print this" }],
    });
    expect(record.snapshot(other)).toMatchObject({ turns: [], messages: [] });
  });

  it("#6218: archiving the chat keeps the message as sent, whether the program ended before or after", () => {
    for (const order of [
      ["back", "archive"],
      ["archive", "back"],
    ] as const) {
      const e = begun();
      const steps = {
        back: e.back,
        archive: () => e.commit("task.archive", { taskId: e.taskId, stop: true }),
      };
      for (const step of order) expect(refusal(steps[step]())).toBe("accepted");
      e.commit("turn.end", { turnId: e.turnId, status: "stopped" });
      expect(e.shown().task!.archivedAt).not.toBeNull();
      e.isKept();
      expect(e.turnEvents("turn.ended")).toEqual([false]);
      // Back from the archive it is there still, and never begins again.
      e.commit("task.restore", { taskId: e.taskId });
      expect(e.commit("turn.begin", { turnId: e.turnId }).events).toEqual([]);
      e.isKept();
    }
  });

  /** A message with a file behind the one that began; `isThere`: both are, once, and nothing runs. */
  const behind = (e: ReturnType<typeof begun>) => {
    const more = { name: "more.txt", type: "text/plain", size: 3, hash: HASH };
    const put = e.commit("file.put", { taskId: e.taskId, ...more }).events[0]!;
    const { id: file } = put.payload.file as { id: string };
    const { messageId, turnId } = e.send("And this", e.taskId, {
      files: [file],
      links: [e.other],
    });
    const isThere = () => {
      expect(e.commit("turn.begin", { turnId }).events).toEqual([]);
      const { turns, messages } = e.shown();
      const ended = { status: "stopped", stopReason: null, handed: false };
      expect(turns).toMatchObject([
        { id: e.turnId, ...ended },
        { id: turnId, startedAt: null, ...ended },
      ]);
      expect(messages).toHaveLength(2);
      expect(messages).toMatchObject([
        { id: e.messageId, files: [{ id: e.file }] },
        { id: messageId, text: "And this", files: [{ id: file }], links: [{ taskId: e.other }] },
      ]);
    };
    return { messageId, turnId, isThere };
  };

  it.each([
    ["the run goes on", [], "stopped"],
    ["the person had stopped it", ["stop"], "stopped"],
    ["the run waits to go again", ["back"], "stopped"],
    ["the bot may have it", [], "failed"],
  ] as const)(
    "#6218: a message sent into a run that comes back after an archive and a restore starts nothing, when %s",
    (_, before, status) => {
      const e = turnsRecord();
      const { turnId } = e.send("Print this");
      e.commit("turn.begin", { turnId, canSteer: true });
      const { messageId } = e.commit("message.send", { taskId: e.taskId, text: "And this" })
        .events[0]!.payload;
      const steps = {
        stop: () => e.commit("turn.stop", { turnId }),
        back: () => e.commit("turn.requeue", { turnId }),
      };
      for (const step of before) expect(refusal(steps[step]())).toBe("accepted");
      e.commit("task.archive", { taskId: e.taskId, stop: true });
      e.commit("task.restore", { taskId: e.taskId });
      e.commit("turn.end", { turnId, status: "stopped" });
      // One the program was given and said nothing of asks to check first, as any does.
      const unsaid = status === "failed";
      if (unsaid) e.commit("message.hand", { messageId });
      e.commit("message.requeue", { messageId, ...(!unsaid && { refused: true }) });
      const { turns, messages } = e.record.snapshot(e.taskId);
      expect(turns).toMatchObject([
        { id: turnId, status: "stopped" },
        { messageId, status },
      ]);
      expect(messages.map(({ text }) => text)).toEqual(["Print this", "And this"]);
    },
  );

  it("#6218: archiving the chat keeps a message behind it that never began, and a restore starts neither", () => {
    const e = begun();
    const { isThere } = behind(e);
    e.back();
    e.commit("task.archive", { taskId: e.taskId, stop: true });
    isThere();
    e.commit("task.restore", { taskId: e.taskId });
    isThere();
  });

  it("#6218: Cancel and Stop still take back a message whose run never began", () => {
    for (const press of ["queued.cancel", "turn.stop"]) {
      const e = begun();
      const { messageId, turnId } = behind(e);
      expect(refusal(e.commit(press, { messageId, turnId }))).toBe("accepted");
      expect(e.shown().messages).toMatchObject([{ id: e.messageId }]);
    }
  });

  it("#6218: deleting the chat removes the message with it", () => {
    const e = begun();
    e.back();
    expect(refusal(e.commit("task.delete", { taskId: e.taskId }))).toBe("accepted");
    expect(e.record.view((state) => state.task(e.taskId))).toBeUndefined();
    expect(e.record.view((state) => state.message(e.messageId))).toBeUndefined();
    expect(e.record.view((state) => state.turn(e.turnId))).toBeUndefined();
  });

  it("#6218: deleting the bot keeps its messages as sent, also one that never began, so Undo brings them back with the bot", () => {
    for (const order of [
      ["back", "remove"],
      ["remove", "back"],
    ] as const) {
      const e = begun();
      const { botId } = e.shown().task!;
      const { isThere } = behind(e);
      const steps = {
        back: e.back,
        remove: () => e.commit("bot.remove", { botId, stopWork: true }),
      };
      for (const step of order) expect(refusal(steps[step]())).toBe("accepted");
      e.commit("turn.end", { turnId: e.turnId, status: "stopped" });
      e.commit("bot.settle", { botId, work: "remove", ok: true, entry: "bot-1-removed" });
      expect(e.record.view((state) => state.bot(botId))?.status).toBe("removed");
      expect(refusal(e.commit("bot.restore", { botId }))).toBe("accepted");
      expect(
        refusal(e.commit("bot.settle", { botId, work: "restore", ok: true, name: "Ada" })),
      ).toBe("accepted");
      isThere();
    }
  });

  it("#6218: a bot doesn't move to another computer while its message waits to go again", () => {
    const e = begun();
    e.back();
    const { botId } = e.shown().task!;
    expect(refusal(e.commit("move.dropped", { botId, joinKey: null }))).toBe(
      "That bot is working on a task. Stop it first.",
    );
    expect(e.shown().messages).toMatchObject([{ id: e.messageId, files: [{ id: e.file }] }]);
  });
});

describe("whether a turn reached the agent's program", () => {
  it("is false for a turn whose program is not found, everywhere a turn is given, and its message goes", async () => {
    const e = await engine();
    const events: StoredEvent[] = [];
    onTestFinished(e.record.subscribe((event) => events.push(event)));
    e.control.notFound = true;
    const messageId = e.send({ text: "Hello" });
    await vi.waitFor(() => expect(e.turnOf(messageId)).toBe("failed"));
    expect(e.record.view((state) => state.turnOfMessage(messageId))).toMatchObject({
      failureKind: "not-found",
      handed: false,
    });
    const turnEvents = events.filter((event) => event.kind.startsWith("turn."));
    expect(turnEvents.map((event) => [event.kind, event.payload.handed])).toEqual([
      ["turn.began", false],
      ["turn.ended", false],
    ]);
    expect(handedAgrees(e.record, e.taskId, messageId)).toBe(false);
    expect(e.message(messageId)).toBeUndefined();
  });

  it("is true from the moment its message is given, for a turn that then fails, and its message stays", async () => {
    const e = await engine([FAIL]);
    const events: StoredEvent[] = [];
    onTestFinished(e.record.subscribe((event) => events.push(event)));
    const messageId = e.send({ text: "Hello" });
    await vi.waitFor(() => expect(e.turnOf(messageId)).toBe("failed"));
    const turnEvents = events.filter((event) => event.kind.startsWith("turn."));
    expect(turnEvents.map((event) => [event.kind, event.payload.handed])).toEqual([
      ["turn.began", false],
      ["turn.handed", true],
      ["turn.ended", true],
    ]);
    expect(handedAgrees(e.record, e.taskId, messageId)).toBe(true);
    expect(e.message(messageId)).toBeDefined();
  });

  it("is false for a turn stopped before its message was given; one stopped while queued is gone", () => {
    const { record, commit, taskId, send, turnEvents } = turnsRecord();
    const waiting = send("Waiting");
    expect(record.view((state) => state.turnOfMessage(waiting.messageId))?.handed).toBe(false);
    commit("turn.stop", { turnId: waiting.turnId });
    expect(record.view((state) => state.message(waiting.messageId))).toBeUndefined();
    expect(record.snapshot(taskId).turns).toEqual([]);

    const starting = send("Starting");
    commit("turn.begin", { turnId: starting.turnId });
    commit("turn.stop", { turnId: starting.turnId });
    commit("turn.end", { turnId: starting.turnId, status: "stopped" });
    expect(turnEvents("turn.stopping")).toEqual([false]);
    expect(turnEvents("turn.ended")).toEqual([false]);
    expect(handedAgrees(record, taskId, starting.messageId)).toBe(false);
  });

  it("is what each turn the engine finds at a restart had, given or not", () => {
    const { record, commit, taskId, other, send, turnEvents } = turnsRecord();
    const opening = send("Opening");
    commit("turn.begin", { turnId: opening.turnId });
    const given = send("Given", other);
    commit("turn.begin", { turnId: given.turnId });
    commit("turn.hand", { turnId: given.turnId });
    commit("turns.recover", {});
    // The turn given ends as before; the one whose session was still opening is put back to go
    // again, given nothing yet.
    expect(turnEvents("turn.ended")).toEqual([true]);
    expect(record.snapshot(taskId).turns).toMatchObject([{ status: "running", handed: false }]);
    expect(turnEvents("turn.recovering")).toHaveLength(1);
    expect(handedAgrees(record, other, given.messageId)).toBe(true);
    expect(handedAgrees(record, taskId, opening.messageId)).toBe(false);
  });

  it("is on no row of a queued message steered into the running turn, and true on the turn it gets back", () => {
    const { record, commit, taskId, send, turnEvents } = turnsRecord();
    const first = send("First");
    const queued = send("Queued");
    commit("turn.begin", { turnId: first.turnId, canSteer: true });
    commit("turn.hand", { turnId: first.turnId });
    commit("queued.send-now", { messageId: queued.messageId });
    // Its queued turn's row is gone: the message is part of the running turn, which has no say.
    expect(record.view((state) => state.turnOfMessage(queued.messageId))).toBeUndefined();
    expect(record.snapshot(taskId).turns.map((turn) => turn.id)).toEqual([first.turnId]);
    expect(refusal(commit("message.delete", { messageId: queued.messageId }))).toBe(ALREADY_READ);

    // Given, then the program would not take it: its own turn starts out given.
    commit("message.hand", { messageId: queued.messageId });
    commit("message.requeue", { messageId: queued.messageId });
    expect(turnEvents("turn.queued")).toEqual([true]);
    const own = String(record.view((state) => state.turnOfMessage(queued.messageId))?.id);
    commit("turn.end", { turnId: first.turnId, status: "finished" });
    commit("turn.begin", { turnId: own });
    commit("turn.end", { turnId: own, status: "failed" });
    expect(handedAgrees(record, taskId, queued.messageId)).toBe(true);
  });

  it("gives a record made before it the same answers as message.delete", () => {
    const path = recordPath();
    const made = turnsRecord(path);
    const { commit } = made;
    const ended = (text: string, status: string, given: boolean, inTask = made.taskId) => {
      const { messageId, turnId } = made.send(text, inTask);
      commit("turn.begin", { turnId });
      if (given) commit("turn.hand", { turnId });
      commit("turn.end", { turnId, status });
      return messageId;
    };
    const cases = [
      [ended("Never", "failed", false), false],
      [ended("Read", "failed", true), true],
      [ended("Done", "finished", true), true],
      [ended("Stopped", "stopped", false), false],
    ] as const;
    // A step without the mark, as a turn from before the mark has: it ran.
    const { messageId: stepped, turnId } = made.send("Stepped", made.other);
    commit("turn.begin", { turnId });
    commit("turn.item", {
      turnId,
      itemId: "i1",
      kind: "tool_call",
      status: "completed",
      title: "Read",
    });
    commit("turn.end", { turnId, status: "failed" });
    made.record.close();

    const opened = testRecord(path, { newId: randomUUID });
    for (const [messageId, handed] of cases) {
      expect(handedAgrees(opened, made.taskId, messageId), messageId).toBe(handed);
    }
    expect(handedAgrees(opened, made.other, stepped)).toBe(true);
  });
});
