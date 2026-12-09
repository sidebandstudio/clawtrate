import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createTurnRunner,
  Live,
  MAX_UNSENT_FILE_BYTES,
  type StoredEvent,
} from "../src/index.ts";
import { createSituation } from "../src/situation.ts";
import { ALREADY_READ } from "../src/turns/commands.ts";
import { MAX_SENT_FILE_BYTES } from "../src/wire/frames.ts";
import { BEFORE_HANDED, recordPath, testRecord } from "./helpers.ts";
import { manualClock, owner, serve, type Frame } from "./socket.ts";

const NOT_WAITING = "That message is not waiting.";
const NOT_YOURS = "Only a message you wrote can be changed.";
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
 * open, as a program that does not start.
 */
async function engine(turns: ScriptStep[][] = Array.from({ length: 10 }, () => HOLD)) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.advance(10_000);
  const held: (() => void)[] = [];
  const agent = new ScriptedAgent({
    turns,
    clock: { sleep: () => new Promise<void>((resolve) => held.push(resolve)) },
  });
  /** What each turn was given: its text and the note ahead of it. */
  const given: { text: string; context: string | undefined }[] = [];
  const control = { launch: true };
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      if (!control.launch) throw new Error("The program would not start.");
      const session = await agent.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => (
          given.push({ text: turn.text, context: turn.context }),
          session.startTurn(turn)
        ),
        steerTurn: (steer) => session.steerTurn(steer),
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
    handlers: { ...botEffectHandlers(root), ...runner.handlers },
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
  const row = (messageId: string) => {
    const db = new DatabaseSync(path);
    try {
      return db.prepare("SELECT * FROM messages WHERE id = ?").get(messageId);
    } finally {
      db.close();
    }
  };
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
  it("gives back its words, links and files, the files unsent again under the same ids", async () => {
    const e = await engine();
    const server = await serve(e.record, { clock: e.clock });
    const peer = await owner(server.port);
    const budget = e.task("Budget");
    e.send({ text: "First" });
    await vi.waitFor(() => expect(e.record.snapshot(e.taskId).turns[0]?.status).toBe("running"));
    const notes = e.put("notes.txt", 10);
    const plan = e.put("plan.txt", 20);
    const queued = e.send({ text: "Second", files: [notes, plan], links: [budget] });
    expect(e.record.view((state) => state.unsentFileBytes())).toBe(0);
    e.clock.advance(60_000);

    peer.send({
      t: "command",
      id: "back-1",
      kind: "queued.take-back",
      payload: { messageId: queued },
    });
    const answer = await peer.next();
    const files = [
      { id: notes, name: "notes.txt", type: "text/plain", size: 10 },
      { id: plan, name: "plan.txt", type: "text/plain", size: 20 },
    ];
    expect(answer).toMatchObject({
      t: "result",
      id: "back-1",
      ok: true,
      answer: { text: "Second", links: [budget], files },
    });
    expect(e.message(queued)).toBeUndefined();
    expect(e.turnOf(queued)).toBeUndefined();
    expect(e.record.snapshot(e.taskId).turns).toHaveLength(1);
    // Put and not sent, kept from now as a file just put is.
    for (const id of [notes, plan]) {
      expect(e.record.view((state) => state.storedFile(id))).toMatchObject({
        messageId: null,
        createdAt: e.clock.now(),
      });
    }
    expect(e.record.view((state) => state.unsentFileBytes())).toBe(30);
    // A repeat answers the same.
    peer.send({
      t: "command",
      id: "back-1",
      kind: "queued.take-back",
      payload: { messageId: queued },
    });
    expect(await peer.next()).toMatchObject({ ok: true, committed: false, answer: { files } });

    // Sent again in a new message, or dropped.
    const again = e.send({ text: "Second again", files: [notes] });
    expect(e.message(again)?.files).toEqual([files[0]]);
    expect(refusal(e.commit("file.drop", { fileId: plan }))).toBe("accepted");
    expect(e.record.view((state) => state.unsentFileBytes())).toBe(0);
  });

  it("refuses a message that is not waiting, and one whose files would be too many unsent", async () => {
    const e = await engine();
    const running = e.send({ text: "First" });
    await vi.waitFor(() => expect(e.turnOf(running)).toBe("running"));
    expect(refusal(e.commit("queued.take-back", { messageId: running }))).toBe(NOT_WAITING);
    expect(refusal(e.commit("queued.take-back", { messageId: "no-such" }))).toBe(NOT_WAITING);

    // Half of all that may wait unsent, in this task's message; the other half and a byte put in
    // other tasks, as a task holds at most a half.
    const many = MAX_UNSENT_FILE_BYTES / 2 / MAX_SENT_FILE_BYTES;
    const half = Array.from({ length: many }, (_, n) => e.put(`${n}.bin`, MAX_SENT_FILE_BYTES));
    const queued = e.send({ text: "Big", files: half });
    const other = e.task("Other");
    for (let n = 0; n < many; n++) e.put(`${n}.bin`, MAX_SENT_FILE_BYTES, other);
    e.put("one.bin", 1, e.task("Third"));
    const before = e.record.snapshot(e.taskId);
    expect(refusal(e.commit("queued.take-back", { messageId: queued }))).toBe(
      "Too many files are waiting to be sent. Send or remove some first.",
    );
    expect(e.record.snapshot(e.taskId)).toEqual(before);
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
      [
        { messageId: waiting, taskId: budget },
        "That message is still waiting. Take it back to change it.",
      ],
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
    const turnId = String(after.view((state) => state.turnOfMessage(messageId))?.id);
    expect(after.view((state) => state.turnRan(turnId))).toBe(true);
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
