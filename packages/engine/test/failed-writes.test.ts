// A run whose reports the record can't take for a while, such as on a full disk: each is written
// later, once, its agent is given the message one time, and nothing unwritten passes for whole.
// Every write is refused as SQLite refuses one, as its transaction commits.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type ScriptStep, type TurnFailure } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  createTurnRunner,
  Live,
  TURN_LIMIT_CHECK_MS,
  type BotSetup,
  type Command,
  type EffectHandler,
  type EngineRecord,
  type RecordOptions,
} from "../src/index.ts";
import { DECIDERS } from "../src/commands.ts";
import {
  MAX_OWED,
  MAX_OWED_CHARS,
  NO_ROOM_LINE,
  NOT_SAVED_LINE,
  OWED_RETRY_MS,
} from "../src/turns/runner.ts";
import { UNSAVED_CHOICE } from "../src/wire/frames.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "scripted", instructions: "Be brief." };
const FULL = () => Object.assign(new Error("database or disk is full"), { errcode: 13 });
const MINUTE = 60_000;

const exec = DatabaseSync.prototype.exec;

/** What a run says and does. */
const WHOLE: ScriptStep[] = [
  { type: "say", pieces: ["Looking", " now."] },
  { type: "work", id: "w-1", kind: "command", title: "make", status: "running" },
  { type: "work", id: "w-1", kind: "command", title: "make", status: "completed" },
  { type: "say", pieces: ["All", " done."] },
];

type Refuses = (command: Command | undefined) => Error | undefined;

/** Refuses writes to `record` as they commit, by the command they carry, while `box.refuses` says so. */
function refusing(record: EngineRecord) {
  const given: Command[] = [];
  const box: { refuses?: Refuses | undefined } = {};
  let command: Command | undefined;
  let writes = false;
  const commit = record.commit.bind(record);
  record.commit = (next) => {
    given.push(next);
    const before = command;
    command = next;
    try {
      return commit(next);
    } finally {
      command = before;
    }
  };
  const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
    this: DatabaseSync,
    sql: string,
  ) {
    if (sql.startsWith("BEGIN")) writes = sql === "BEGIN IMMEDIATE";
    const error = sql === "COMMIT" && writes ? box.refuses?.(command) : undefined;
    if (error !== undefined) throw error;
    return exec.call(this, sql);
  });
  onTestFinished(() => void spy.mockRestore());
  return { given, box };
}

interface EngineOptions {
  deciders?: RecordOptions["deciders"];
  handlers?: Record<string, EffectHandler>;
  /** The agent takes a message into its running turn, but for the first one, which it refuses. */
  steers?: boolean;
}

/** A runner on a clock the test moves, with its worker. */
function engine(turns: ScriptStep[][], options: EngineOptions = {}) {
  const { deciders = {}, handlers = {}, steers = false } = options;
  const record = testRecord(recordPath(), { newId: randomUUID, deciders });
  const { given, box } = refusing(record);
  const clock = manualClock();
  clock.advance(10_000);
  const paused: (() => void)[] = [];
  const sleep = () => new Promise<void>((resolve) => paused.push(resolve));
  const capabilities = { canSteer: steers };
  const agent = new ScriptedAgent({ turns, clock: { sleep }, sessionId: "s-1", capabilities });
  /** The program's own ends: a turn's interrupt, and a session's close. */
  const ended = { interrupted: 0, closed: 0, turns: 0 };
  /** What it was asked to take into its running turn. */
  const steered: string[] = [];
  const open = agent.openSession.bind(agent);
  agent.openSession = async (input) => {
    const session = await open(input);
    const interrupt = session.interruptTurn.bind(session);
    const close = session.close.bind(session);
    session.interruptTurn = () => (ended.interrupted++, interrupt());
    session.close = () => (ended.closed++, close());
    const steer = session.steerTurn.bind(session);
    session.steerTurn = (given) =>
      steered.push(given.text) === 1 ? Promise.reject(new Error("not now")) : steer(given);
    session.subscribe((event) => void (event.type === "turn_ended" && ended.turns++));
    return session;
  };
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", agent]]),
    resolveBot: async () => BOT,
    live: new Live(),
    clock,
  });
  const waits: (() => void)[] = [];
  const worker = record.startWorker({
    handlers: { ...runner.handlers, ...handlers },
    wakes: runner.wakes,
    now: clock.now,
    wait: () => new Promise<void>((resolve) => waits.push(resolve)),
  });
  onTestFinished(async () => {
    box.refuses = undefined;
    await runner.close();
    for (const go of waits.splice(0)) go();
    await worker.stop();
  });
  let n = 0;
  const person = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `person-${++n}`, kind, payload, at: clock.now() });
  const taskId = taskIdOf(createTask(record));
  const shown = () => {
    const { turns: all, messages, items, requests } = record.snapshot(taskId);
    return {
      turns: all.map((turn) => [turn.status, turn.stopReason, turn.failureMessage]),
      messages: messages.map((each) => [each.role, each.text, each.status, each.progress]),
      items: items.map(({ title, status }) => [title, status]),
      requests: requests.map(({ prompt, status }) => [prompt, status]),
    };
  };
  /** Lets time pass, for what waits to be tried again, until `check` holds. */
  const until = (check: () => void) =>
    vi.waitFor(
      () => {
        clock.advance(OWED_RETRY_MS);
        for (const go of waits.splice(0)) go();
        check();
      },
      { interval: 2, timeout: 5000 },
    );
  const interrupted = () => ended.interrupted;
  const closed = () => ended.closed;
  return {
    ...{ record, clock, agent, runner, worker, box, given, paused, person, taskId, shown, until },
    ...{ interrupted, closed, steered, turnsEnded: () => ended.turns },
  };
}
type Engine = ReturnType<typeof engine>;

const turnOf = (e: Engine) => e.record.snapshot(e.taskId).turns[0]!;
const send = (e: Engine, text = "Hello") => e.person("message.send", { taskId: e.taskId, text });

/** The whole run, its question answered as it stands. */
async function whole(refuses?: Refuses) {
  const ask: ScriptStep = { type: "ask", id: "q", kind: "question", prompt: "Which?", options: [] };
  const e = engine([[...WHOLE.slice(0, 1), ask, ...WHOLE.slice(1)]]);
  e.box.refuses = refuses;
  send(e);
  await e.until(() => expect(e.shown().requests).toEqual([["Which?", "open"]]));
  const { id: turnId } = turnOf(e);
  const { id: requestId } = e.record.snapshot(e.taskId).requests[0]!;
  e.person("request.answer", { turnId, requestId, answer: { text: "This" } });
  await e.until(() => expect(turnOf(e).status).not.toBe("running"));
  return e;
}

/** What must not be lost of a run; the rest only tells something. */
const KEPT = [
  "turn.begin",
  "turn.hand",
  "turn.session",
  "turn.message",
  "turn.progress",
  "turn.item",
  "turn.request",
  "turn.end",
];
const isKept = (command: Command | undefined): command is Command =>
  command !== undefined && KEPT.includes(command.kind);

/** A run that works, and waits for `goOn` before `rest`. */
const PAUSED = (...rest: ScriptStep[]): ScriptStep[] => [
  { type: "work", id: "w-0", kind: "command", title: "make", status: "running" },
  { type: "pause", ms: 1 },
  ...rest,
];
async function paused(e: Engine) {
  await e.until(() => expect(e.paused).toHaveLength(1));
  return () => e.paused[0]!();
}
const tried = (e: Engine, kind: string) => e.given.filter((each) => each.kind === kind);
const statuses = (e: Engine) => e.shown().turns.map(([status]) => status);
/** Keeps what the engine logs out of the test's output. */
function logged() {
  const log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  onTestFinished(() => void log.mockRestore());
  return log;
}

describe("#5906: what a run reports is kept until it can be written", () => {
  it("#5906: whichever write of a run is refused, it ends as it does with none, its agent asked once", async () => {
    const plain = await whole();
    const kinds = plain.given.filter(isKept);
    expect(plain.shown().turns).toEqual([["finished", null, null]]);
    expect(new Set(kinds.map(({ kind }) => kind))).toEqual(new Set(KEPT));
    for (let nth = 0; nth < kinds.length; nth++) {
      const seen = new Set<string>();
      let tries = 0;
      let refused: Command | undefined;
      const e = await whole((command) => {
        if (!isKept(command)) return undefined;
        seen.add(command.id);
        if (seen.size === nth + 1) refused ??= command;
        return command.id === refused?.id && ++tries <= 2 ? FULL() : undefined;
      });
      const which = `${nth}: ${refused?.kind}`;
      expect(refused, which).toBeDefined();
      expect(e.shown(), which).toEqual(plain.shown());
      expect(e.agent.started.length, which).toBe(1);
      // Tried again under the id it had; a message's newer piece goes in place of an older one.
      if (["turn.session", "turn.request", "turn.end"].includes(refused!.kind))
        expect(tries, which).toBe(3);
    }
  });

  it("#5906: half a reply is not shown as the whole one, and the next message waits until it is written", async () => {
    const e = engine([[{ type: "say", pieces: ["One.", " Two."] }], []]);
    e.box.refuses = (command) =>
      command?.kind === "turn.message" && command.payload.whole === true ? FULL() : undefined;
    send(e);
    await e.until(() => expect(tried(e, "turn.message").length).toBeGreaterThan(3));
    send(e, "And then");
    await e.until(() =>
      expect(e.shown().turns.map(([status]) => status)).toEqual(["running", "queued"]),
    );
    expect(e.shown().messages.map(([role, , status]) => [role, status])).not.toContainEqual([
      "bot",
      "whole",
    ]);
    expect(tried(e, "turn.end")).toEqual([]);
    expect(e.agent.started).toHaveLength(1);
    e.box.refuses = undefined;
    await e.until(() =>
      expect(e.shown().turns.map(([status]) => status)).toEqual(["finished", "finished"]),
    );
    const said = e.record.snapshot(e.taskId).messages.filter(({ role }) => role === "bot");
    expect(said.map(({ text }) => text)).toEqual(["One. Two."]);
    expect(e.agent.started).toHaveLength(2);
  });

  it("#5906: Stop on a full disk ends the program at once, and the chat says Stopped by itself once there is room", async () => {
    const e = engine([PAUSED()]);
    send(e);
    await paused(e);
    e.box.refuses = FULL;
    const { id: turnId } = turnOf(e);
    expect(() => e.person("turn.stop", { turnId })).toThrow("full");
    // At once, with no time passed.
    expect(e.interrupted()).toBe(1);
    await e.until(() => expect(tried(e, "turn.stop").length).toBeGreaterThan(2));
    expect(turnOf(e)).toMatchObject({ status: "running" });
    e.box.refuses = undefined;
    await e.until(() => expect(turnOf(e).status).toBe("stopped"));
    expect(turnOf(e)).toMatchObject({ stopReason: null, failureKind: null, failureMessage: null });
    expect(e.shown().items).toEqual([["make", "interrupted"]]);
    expect(e.agent.started).toHaveLength(1);
  });

  it("#5906: a run past its time limit stops though that can't be written, and says so later", async () => {
    const e = engine([PAUSED()]);
    e.person("settings.set", { turnLimitMinutes: 3 });
    send(e);
    await paused(e);
    e.box.refuses = FULL;
    e.clock.advance(3 * MINUTE + TURN_LIMIT_CHECK_MS);
    await e.until(() => expect(e.interrupted()).toBe(1));
    expect(turnOf(e).status).toBe("running");
    e.box.refuses = undefined;
    await e.until(() => expect(e.shown().turns).toEqual([["stopped", "limit", null]]));
    expect(new Set(tried(e, "turn.limit").map(({ id }) => id)).size).toBe(1);
  });

  it("#5906: a question that can't be written doesn't stop the run's clock", async () => {
    const ask = { type: "ask", id: "q", kind: "question", prompt: "Which?", options: [] } as const;
    const e = engine([[ask]]);
    e.person("settings.set", { turnLimitMinutes: 3 });
    e.box.refuses = (command) => (command?.kind === "turn.request" ? FULL() : undefined);
    send(e);
    await e.until(() => expect(tried(e, "turn.request").length).toBeGreaterThan(1));
    e.clock.advance(3 * MINUTE + TURN_LIMIT_CHECK_MS);
    await e.until(() => expect(e.interrupted()).toBe(1));
    e.box.refuses = undefined;
    await e.until(() => expect(e.shown().turns).toEqual([["stopped", "limit", null]]));
  });

  it("#5906: with too much waiting, a run's steps go first and its words stay", async () => {
    const steps = Array.from({ length: MAX_OWED + 40 }, (_, n): ScriptStep => {
      const step = { id: `w-${n + 1}`, title: `step ${n + 1}`, status: "completed" } as const;
      return { type: "work", kind: "command", ...step };
    });
    const e = engine([PAUSED(...steps, { type: "say", pieces: ["All done."] })]);
    send(e);
    const goOn = await paused(e);
    e.box.refuses = FULL;
    goOn();
    await e.until(() => expect(tried(e, "turn.item").length).toBeGreaterThan(2));
    e.box.refuses = undefined;
    await e.until(() => expect(e.shown().turns).toEqual([["finished", null, null]]));
    const { items, messages } = e.record.snapshot(e.taskId);
    expect(items.length).toBeLessThanOrEqual(MAX_OWED + 1);
    expect(items.at(-1)?.title).toBe(`step ${MAX_OWED + 40}`);
    expect(messages.at(-1)?.text).toBe("All done.");
  });

  it("#5906: with more words waiting than it holds, the run ends, saying there isn't enough space", async () => {
    const says = Array.from({ length: MAX_OWED + 40 }, (_, n): ScriptStep => {
      return { type: "say", pieces: [`Line ${n}.`] };
    });
    const e = engine([PAUSED(...says, { type: "pause", ms: 1 })]);
    send(e);
    const goOn = await paused(e);
    e.box.refuses = FULL;
    goOn();
    await e.until(() => expect(e.closed()).toBe(1));
    e.box.refuses = undefined;
    await e.until(() => expect(e.shown().turns).toEqual([["failed", null, NO_ROOM_LINE]]));
    expect(turnOf(e)).toMatchObject({
      failureKind: "other",
      failureDetail: NO_ROOM_LINE,
      failureChoice: UNSAVED_CHOICE,
    });
    expect(e.agent.started).toHaveLength(1);
  });

  it.each(["turn.message", "turn.item", "turn.end"])(
    "#5906: a %s the record never takes ends the run as failed, logged once by its kind alone",
    async (kind) => {
      const log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      onTestFinished(() => void log.mockRestore());
      const e = engine([
        [
          { type: "work", id: "w-1", kind: "command", title: "Private step" },
          { type: "say", pieces: ["Private words."] },
        ],
        [],
      ]);
      e.box.refuses = (command) =>
        command?.kind === kind && !command.id.endsWith(":bare")
          ? new TypeError("can't take Private words.")
          : undefined;
      send(e);
      await e.until(() => expect(e.shown().turns).toEqual([["failed", null, NOT_SAVED_LINE]]));
      expect(turnOf(e)).toMatchObject({ failureKind: "other", failureChoice: UNSAVED_CHOICE });
      expect(log.mock.calls.map(([line]) => line)).toEqual([
        `A report of a run can't be written: ${kind}, TypeError.\n`,
      ]);
      e.box.refuses = undefined;
      send(e, "And then");
      await e.until(() => expect(e.shown().turns[1]).toEqual(["finished", null, null]));
      expect(e.agent.started).toHaveLength(2);
    },
  );

  it("#5906: however many of its reports are refused for good, a run logs it once", async () => {
    const log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    onTestFinished(() => void log.mockRestore());
    const steps = [1, 2, 3].map((n): ScriptStep => {
      return { type: "work", id: `w-${n}`, kind: "command", title: "make", status: "completed" };
    });
    const e = engine([PAUSED(...steps)]);
    send(e);
    const goOn = await paused(e);
    e.box.refuses = FULL;
    goOn();
    await vi.waitFor(() => expect(e.turnsEnded()).toBe(1));
    e.box.refuses = (command) => (command?.kind === "turn.item" ? new TypeError("no") : undefined);
    await e.until(() => expect(e.shown().turns).toEqual([["failed", null, NOT_SAVED_LINE]]));
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("#5906: closing writes what waits when there is room, and waits for nothing when there is none", async () => {
    for (const room of [true, false]) {
      const e = engine([PAUSED({ type: "say", pieces: ["All done."] })]);
      send(e);
      const goOn = await paused(e);
      e.box.refuses = FULL;
      goOn();
      await vi.waitFor(() => expect(e.turnsEnded()).toBe(1));
      if (room) e.box.refuses = undefined;
      e.runner.beginClose();
      await e.runner.close();
      expect(e.shown().turns).toEqual([[room ? "finished" : "running", null, null]]);
      expect(e.shown().messages.length).toBe(room ? 2 : 1);
    }
  });

  it("#5906: an import whose report is refused ends once it is written, and the next one starts", async () => {
    const record = testRecord(recordPath(), { newId: randomUUID });
    const { box } = refusing(record);
    let ran = 0;
    const worker = record.startWorker({
      handlers: {
        "import.run": async ({ payload }) => {
          ran++;
          // Refused once: the report alone, and not what the worker writes after it.
          if (ran === 1) box.refuses = () => ((box.refuses = undefined), FULL());
          const ended = { importId: payload.importId, status: "done", progress: {}, bots: [] };
          return { kind: "import.end", payload: ended };
        },
      },
    });
    const start = (id: string) =>
      record.commit({
        id,
        kind: "import.start",
        payload: { home: "hermes-0123456789abcdef", bots: ["x"], agent: "codex" },
        at: 3000,
      }).receipt;
    const [importId] = start("one").made ?? [];
    const status = () => record.view((state) => state.importRow(importId!)?.status);
    await vi.waitFor(() => expect(status()).toBe("done"));
    expect(ran).toBe(1);
    expect(start("two").status).toBe("accepted");
    await vi.waitFor(() => expect(ran).toBe(2));
    await worker.stop();
  });

  it("#5906: an import whose end can't be written holds up no chat's Stop, end or next start", async () => {
    let room = false;
    let refused = 0;
    const e = engine([PAUSED(), []], {
      handlers: {
        "import.run": async ({ payload }) => {
          const ended = { importId: payload.importId, status: "done", progress: {}, bots: [] };
          return { kind: "import.end", payload: ended };
        },
      },
      deciders: {
        "import.end": (state, command, newId) => {
          if (room) return DECIDERS["import.end"]!(state, command, newId);
          refused++;
          throw FULL();
        },
      },
    });
    const started = { home: "hermes-0123456789abcdef", bots: ["x"], agent: "codex" };
    const [importId] = e.person("import.start", started).receipt.made ?? [];
    const importIs = () => e.record.view((state) => state.importRow(importId!)?.status);
    await vi.waitFor(() => expect(refused).toBeGreaterThan(0));
    // All of it with no wait over: nothing here is only got to as the import's end is tried again.
    send(e);
    await vi.waitFor(() => expect(e.paused).toHaveLength(1));
    e.person("turn.stop", { turnId: turnOf(e).id });
    await vi.waitFor(() => expect(statuses(e)).toEqual(["stopped"]));
    send(e, "And then");
    await vi.waitFor(() => expect(statuses(e)).toEqual(["stopped", "finished"]));
    expect(importIs()).toBe("running");
    room = true;
    await e.until(() => expect(importIs()).toBe("done"));
  });

  it.each([true, false])(
    "#5906: Stop while a start waits to be queued again keeps its message from the agent (Stop written at once: %s)",
    async (written) => {
      const e = engine([[], []]);
      const refused = ["turn.hand", "turn.requeue", ...(written ? [] : ["turn.stop"])];
      e.box.refuses = (command) =>
        command !== undefined && refused.includes(command.kind) ? FULL() : undefined;
      send(e);
      // With no time passed, it goes back to waiting and that has not been written.
      await vi.waitFor(() => expect(tried(e, "turn.hand")).toHaveLength(1));
      expect(turnOf(e).status).toBe("running");
      const stop = () => e.person("turn.stop", { turnId: turnOf(e).id });
      if (written) stop();
      else expect(stop).toThrow("full");
      await e.until(() => expect(tried(e, "turn.stop").length).toBeGreaterThan(written ? 0 : 2));
      e.box.refuses = undefined;
      await e.until(() => expect(e.shown().turns).toEqual([["stopped", null, null]]));
      expect(e.agent.started).toHaveLength(0);
      send(e, "And then");
      await e.until(() => expect(statuses(e)).toEqual(["stopped", "finished"]));
      expect(e.agent.started).toHaveLength(1);
    },
  );

  it("#5906: the next message waits until the run before it has an end, however often each one is refused", async () => {
    const log = logged();
    const e = engine([[], []]);
    e.box.refuses = (command) => (command?.kind === "turn.end" ? new TypeError("no") : undefined);
    send(e);
    await e.until(() => expect(tried(e, "turn.end").length).toBeGreaterThan(3));
    send(e, "And then");
    const before = tried(e, "turn.end").length;
    await e.until(() => expect(tried(e, "turn.end").length).toBeGreaterThan(before + 3));
    expect(statuses(e)).toEqual(["running", "queued"]);
    expect(e.agent.started).toHaveLength(1);
    e.box.refuses = undefined;
    await e.until(() => expect(statuses(e)).toEqual(["failed", "finished"]));
    expect(turnOf(e)).toMatchObject({ failureMessage: NOT_SAVED_LINE });
    expect(e.agent.started).toHaveLength(2);
    expect(log).toHaveBeenCalledTimes(1);
  });

  /** A run that fails as `failure` says, a step of it refused for good. */
  const failedWithout = async (failure: TurnFailure) => {
    logged();
    const step = { id: "w-1", kind: "command", title: "make", status: "completed" } as const;
    const end = { type: "end", outcome: "failed", failure } as const;
    const e = engine([PAUSED({ type: "work", ...step }, end)]);
    send(e);
    const goOn = await paused(e);
    e.box.refuses = (command) => (command?.kind === "turn.item" ? FULL() : undefined);
    goOn();
    await vi.waitFor(() => expect(e.turnsEnded()).toBe(1));
    e.box.refuses = (command) => (command?.kind === "turn.item" ? new TypeError("no") : undefined);
    await e.until(() => expect(turnOf(e).status).toBe("failed"));
    return turnOf(e);
  };

  it("#5906: a failed run that not all is kept of says so, with why it failed beside it", async () => {
    expect(await failedWithout({ kind: "other", message: "The program gave up." })).toMatchObject({
      failureKind: "other",
      failureMessage: NOT_SAVED_LINE,
      failureDetail: "The program gave up.",
      failureChoice: UNSAVED_CHOICE,
    });
  });

  it("#5906: a run its plan's limit stopped stays that, though not all is kept of it", async () => {
    const turn = await failedWithout({ kind: "usage_limit", message: "Used up." });
    expect(turn).toMatchObject({ failureKind: "usage-limit", failureMessage: "Used up." });
    expect(turn.failureChoice ?? null).toBeNull();
  });

  it("#5906: a text longer than all that may wait is not kept waiting, and the run says so", async () => {
    const long = "x".repeat(MAX_OWED_CHARS);
    const e = engine([PAUSED({ type: "say", pieces: [long] }, { type: "pause", ms: 1 })]);
    send(e);
    const goOn = await paused(e);
    e.box.refuses = FULL;
    goOn();
    await e.until(() => expect(e.closed()).toBe(1));
    const before = e.given.length;
    e.box.refuses = undefined;
    await e.until(() => expect(e.shown().turns).toEqual([["failed", null, NO_ROOM_LINE]]));
    const after = e.given.slice(before);
    expect(after.filter(({ payload }) => payload.text === long)).toEqual([]);
    expect(e.shown().messages).toHaveLength(1);
  });

  it("#5906: the last pieces of many replies, written as the run ends, keep to what may wait", async () => {
    const says = Array.from({ length: MAX_OWED + 40 }, (_, n): ScriptStep => {
      return { type: "say", pieces: [`Line ${n}`, " goes on"], unfinished: true };
    });
    const e = engine([PAUSED(...says, { type: "pause", ms: 1 })]);
    send(e);
    const goOn = await paused(e);
    goOn();
    // With no time passed, each reply's second piece still waits for its turn to be written.
    await vi.waitFor(() => expect(e.paused).toHaveLength(2), { timeout: 5000 });
    e.box.refuses = FULL;
    e.paused[1]!();
    // Too much waits before its program has said it ended: the engine ends the run and closes it.
    await vi.waitFor(() => expect(e.closed()).toBe(1));
    const before = e.given.length;
    e.box.refuses = undefined;
    await e.until(() => expect(e.shown().turns).toEqual([["failed", null, NO_ROOM_LINE]]));
    const kept = e.given.slice(before).filter(({ kind }) => kind === "turn.message");
    expect(kept.length).toBeGreaterThan(MAX_OWED / 2);
    expect(kept.length).toBeLessThanOrEqual(MAX_OWED);
  });

  it("#5906: a message the agent won't take into its run is offered once, though its own turn can't be written yet", async () => {
    const e = engine([PAUSED(), []], { steers: true });
    send(e);
    const goOn = await paused(e);
    e.box.refuses = (command) => (command?.kind === "message.requeue" ? FULL() : undefined);
    send(e, "Faster");
    await e.until(() => expect(tried(e, "message.requeue").length).toBeGreaterThan(2));
    expect(e.steered).toEqual(["Faster"]);
    e.box.refuses = undefined;
    await e.until(() => expect(statuses(e)).toEqual(["running", "queued"]));
    goOn();
    await e.until(() => expect(statuses(e)).toEqual(["finished", "finished"]));
    expect(e.steered).toEqual(["Faster"]);
    expect(e.agent.started).toHaveLength(2);
  });
});
