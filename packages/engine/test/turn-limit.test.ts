import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  CodexAdapter,
  ScriptedAgent,
  type AgentAdapter,
  type AgentEvent,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  COMMAND_SCOPES,
  createTurnRunner,
  Live,
  TURN_LIMIT_CHECK_MS,
  TURN_LIMIT_DEFAULT_MINUTES,
  TURN_LIMIT_REFUSED,
  MAX_LANES,
  type BotSetup,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import { limitNear } from "../src/turns/limit-near.ts";
import { MAX_SESSIONS } from "../src/work.ts";
import { BEFORE_KEPT_COMMANDS, createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { owner, serve } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "scripted", instructions: "Be brief." };
const MINUTE = 60_000;
/** A turn that waits on the person's answer, which never comes. */
const ASKS: ScriptStep[] = [
  { type: "say", pieces: ["Which one?"] },
  { type: "ask", id: "q-1", kind: "question", prompt: "Which one?", options: [] },
];
/** A turn that works on and never ends by itself. */
const WORKS: ScriptStep[] = [
  { type: "work", id: "w-1", kind: "command", title: "make", status: "running" },
  { type: "pause", ms: 1 },
];

/**
 * A clock the test moves, as a computer's: `advance` is time awake, which moves the time and the
 * timers; `sleep` is time asleep. On Linux it moves the time alone, as no timer counts it. A Mac's
 * and a Windows PC's timers do (`goesOn`), and the system says apart how long it was awake.
 */
function sleepingClock(goesOn = false) {
  let time = 0;
  let awake = 0;
  let asleep = 0;
  const elapsed = () => awake + (goesOn ? asleep : 0);
  const timers = new Set<{ at: number; ms: number; fn: () => void }>();
  return {
    now: () => time,
    elapsed,
    // Its answer comes later, and says how long it was awake by then.
    ...(goesOn && {
      awake: (): Promise<number | undefined> => Promise.resolve().then(() => awake),
    }),
    setBack(ms: number) {
      time -= ms;
    },
    after(ms: number, fn: () => void) {
      const timer = { at: elapsed() + ms, ms, fn };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
    advance(ms: number) {
      const end = elapsed() + ms;
      for (;;) {
        const next = [...timers].sort((a, b) => a.at - b.at).find((timer) => timer.at <= end);
        const by = Math.max(0, (next?.at ?? end) - elapsed());
        time += by;
        awake += by;
        if (next === undefined) return;
        timers.delete(next);
        next.fn();
      }
    },
    sleep(ms: number) {
      time += ms;
      asleep += ms;
    },
    /** Awake, but too busy to run a timer. */
    busy(ms: number) {
      time += ms;
      awake += ms;
    },
    /** The timers waiting of this many milliseconds. */
    waiting: (ms: number) => [...timers].filter((timer) => timer.ms === ms).length,
  };
}

/**
 * A record, a turn runner on a clock the test moves, and its worker, the bot on `other` when it is
 * given. Pauses last until `paused` ends them.
 */
function engine(
  turns: ScriptStep[][],
  path = recordPath(),
  canSteer = false,
  other?: AgentAdapter,
  clock = sleepingClock(),
) {
  const record = testRecord(path, { newId: randomUUID });
  clock.advance(10_000);
  const paused: (() => void)[] = [];
  const sleep = () => new Promise<void>((resolve) => paused.push(resolve));
  const agent = new ScriptedAgent({ turns, clock: { sleep }, capabilities: { canSteer } });
  const near = limitNear();
  const runner = createTurnRunner({
    near,
    record,
    agents: new Map([["scripted", other ?? agent]]),
    resolveBot: async () => BOT,
    live: new Live(),
    clock,
    // The one folder `codexNowhere` is looked for in.
    ...(other !== undefined && { env: { Path: "\\\\server\\tools" } }),
  });
  const worker = record.startWorker({
    handlers: runner.handlers,
    wakes: runner.wakes,
    now: clock.now,
  });
  onTestFinished(() => runner.close());
  let n = 0;
  const command = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `person-${++n}`, kind, payload, at: clock.now() });
  const taskId = taskIdOf(createTask(record));
  /** How many effects of `kind` are `status`. */
  const effects = (kind: string, status: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const sql = "SELECT count(*) AS n FROM effects WHERE kind = ? AND status = ?";
      return Number((db.prepare(sql).get(kind, status) as { n: number }).n);
    } finally {
      db.close();
    }
  };
  return { record, clock, worker, runner, near, command, taskId, paused, effects, agent };
}

/**
 * Codex on a made-up Windows computer whose one PATH folder never answers, as on a share that is
 * gone; `asked` counts its reads. Nothing here starts a program.
 */
function codexNowhere() {
  const read = { asked: 0 };
  const never = () => {
    read.asked += 1;
    return new Promise<never>(() => {});
  };
  const files = { isFile: never, real: never, head: never };
  const agent = new CodexAdapter({
    version: "0.0.0",
    host: { platform: "win32", arch: "x64", files },
    start: () => expect.fail("Codex was started"),
  });
  return { agent, read };
}

const turns = (record: EngineRecord, taskId: string) => record.snapshot(taskId).turns;

/** The kinds of the task's events after `sequence`, in order. */
const kindsAfter = (record: EngineRecord, taskId: string, sequence: number) =>
  record.eventsAfter(sequence, { taskId }).map((event: StoredEvent) => event.kind);

/** Once what was read of the clock has been taken in. */
const flushed = () => new Promise((resolve) => setImmediate(resolve));

/** The task's turn is at work. */
const atWork = (e: ReturnType<typeof engine>) =>
  vi.waitFor(() => expect(e.record.snapshot(e.taskId).items).toHaveLength(1));

/** Sends a message whose turn works on, then a second that waits behind it. */
async function working(e: ReturnType<typeof engine>) {
  e.command("message.send", { taskId: e.taskId, text: "Hello" });
  await atWork(e);
  e.command("message.send", { taskId: e.taskId, text: "And then" });
  return e.record.eventsAfter(0).at(-1)?.sequence ?? 0;
}

describe("the turn limit", () => {
  it("is the engine's setting: whole minutes from 1 to 1,440, 50 until set, in the shell", () => {
    const { record, command } = engine([]);
    expect(record.shell().settings).toEqual({ turnLimitMinutes: TURN_LIMIT_DEFAULT_MINUTES });
    expect(TURN_LIMIT_DEFAULT_MINUTES).toBe(50);
    for (const turnLimitMinutes of [0, 1441, 1.5, "5", null, undefined]) {
      expect(command("settings.set", { turnLimitMinutes }).receipt.error).toBe(TURN_LIMIT_REFUSED);
    }
    for (const turnLimitMinutes of [1, 1440]) {
      expect(command("settings.set", { turnLimitMinutes }).events).toMatchObject([
        { kind: "settings.changed", taskId: null, payload: { turnLimitMinutes } },
      ]);
      expect(record.shell().settings).toEqual({ turnLimitMinutes });
    }
    // As it is already: nothing is written.
    expect(command("settings.set", { turnLimitMinutes: 1440 }).events).toEqual([]);
    expect(COMMAND_SCOPES["settings.set"]).toBe("manage");
    expect(COMMAND_SCOPES["turn.limit"]).toBeUndefined();
  });

  it("stops a working turn at the limit exactly as a person's Stop, saying why", async () => {
    // A person's Stop, for what the limit's stop must match.
    const person = engine([WORKS, []]);
    const before = await working(person);
    const stopped = turns(person.record, person.taskId)[0];
    person.command("turn.stop", { turnId: stopped?.id });
    await vi.waitFor(() =>
      expect(turns(person.record, person.taskId).map((turn) => turn.status)).toEqual([
        "stopped",
        "finished",
      ]),
    );
    await person.worker.drain();

    const e = engine([WORKS, []]);
    e.command("settings.set", { turnLimitMinutes: 3 });
    const at = await working(e);
    // Its time counts, to the next check after the limit.
    e.clock.advance(3 * MINUTE - 1);
    expect(turns(e.record, e.taskId)[0]).toMatchObject({ status: "running", stopReason: null });
    e.clock.advance(TURN_LIMIT_CHECK_MS);
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId).map((turn) => turn.status)).toEqual(["stopped", "finished"]),
    );
    await e.worker.drain();
    const [first, second] = turns(e.record, e.taskId);
    expect(first).toMatchObject({ stopReason: "limit", failureKind: null, failureMessage: null });
    expect(second).toMatchObject({ status: "finished", stopReason: null });
    // The same events in the same order, the stop's and its end's saying it was the limit.
    expect(kindsAfter(e.record, e.taskId, at)).toEqual(
      kindsAfter(person.record, person.taskId, before),
    );
    const events = e.record.eventsAfter(at, { taskId: e.taskId });
    expect(events.find((event) => event.kind === "turn.stopping")?.payload).toEqual({
      turnId: first?.id,
      handed: true,
      reason: "limit",
    });
    expect(events.find((event) => event.kind === "turn.ended")?.payload).toMatchObject({
      status: "stopped",
      stopReason: "limit",
    });
    expect(turns(person.record, person.taskId)[0]).toMatchObject({ stopReason: null });
  });

  it("#7370: the chat's row says that the limit stopped its last run, not a person, and no more once it runs again", async () => {
    const e = engine([WORKS, WORKS]);
    const row = () => e.record.shell().tasks.find((task) => task.id === e.taskId)!;
    e.command("settings.set", { turnLimitMinutes: 3 });
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await atWork(e);
    e.clock.advance(3 * MINUTE + TURN_LIMIT_CHECK_MS);
    await vi.waitFor(() => expect(row().status).toBe("stopped"));
    expect(row().endedAs).toBe("time-limit");
    e.command("message.send", { taskId: e.taskId, text: "Go on" });
    await vi.waitFor(() => expect(row().status).toBe("running"));
    expect(row()).not.toHaveProperty("endedAs");
    e.command("turn.stop", { turnId: turns(e.record, e.taskId)[1]?.id });
    await vi.waitFor(() => expect(row().status).toBe("stopped"));
    expect(row()).not.toHaveProperty("endedAs");
  });

  it("#7370: a stop by the limit leaves the chat unread, but not while somebody reads it, and a person's Stop never does", async () => {
    for (const how of ["limit", "limit, read here", "person"]) {
      const e = engine([WORKS]);
      const row = () => e.record.shell().tasks.find((task) => task.id === e.taskId)!;
      const peer = await owner((await serve(e.record)).port);
      if (how === "limit, read here") {
        peer.send({ t: "follow", stream: "task", taskId: e.taskId });
        expect(await peer.next()).toMatchObject({ t: "task.snapshot" });
      }
      e.command("settings.set", { turnLimitMinutes: 3 });
      e.command("message.send", { taskId: e.taskId, text: "Hello" });
      await atWork(e);
      if (how === "person") e.command("turn.stop", { turnId: turns(e.record, e.taskId)[0]?.id });
      else e.clock.advance(3 * MINUTE + TURN_LIMIT_CHECK_MS);
      await vi.waitFor(() => expect(row().status).toBe("stopped"));
      expect(row().unread, how).toBe(how === "limit");
    }
  });

  it("#5623: Stop, and its time limit, end a turn whose Codex is still being looked for", async () => {
    for (const reason of [null, "limit"]) {
      const { agent, read } = codexNowhere();
      const e = engine([], undefined, false, agent);
      e.command("settings.set", { turnLimitMinutes: 3 });
      e.command("message.send", { taskId: e.taskId, text: "Hello" });
      await vi.waitFor(() => expect(read.asked).toBe(1));
      if (reason === null) e.command("turn.stop", { turnId: turns(e.record, e.taskId)[0]?.id });
      else e.clock.advance(3 * MINUTE + TURN_LIMIT_CHECK_MS);
      await vi.waitFor(() =>
        expect(turns(e.record, e.taskId)).toMatchObject([
          { status: "stopped", stopReason: reason, failureKind: null },
        ]),
      );
      expect(read.asked).toBe(1);
    }
  });

  it("holds a running turn to the limit as it is from the moment it changes", async () => {
    const e = engine([WORKS, WORKS]);
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await vi.waitFor(() => expect(turns(e.record, e.taskId)[0]?.status).toBe("running"));
    e.clock.advance(10 * MINUTE);
    // Longer: it runs on to the new limit, from its start.
    e.command("settings.set", { turnLimitMinutes: 20 });
    e.clock.advance(10 * MINUTE - 1);
    expect(turns(e.record, e.taskId)[0]?.status).toBe("running");
    e.clock.advance(TURN_LIMIT_CHECK_MS);
    await vi.waitFor(() => expect(turns(e.record, e.taskId)[0]?.status).toBe("stopped"));

    // Shorter than it has run already: stopped at once.
    e.command("message.send", { taskId: e.taskId, text: "Again" });
    await vi.waitFor(() => expect(turns(e.record, e.taskId)[1]?.status).toBe("running"));
    e.clock.advance(5 * MINUTE);
    e.command("settings.set", { turnLimitMinutes: 1 });
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId)[1]).toMatchObject({
        status: "stopped",
        stopReason: "limit",
      }),
    );
  });

  it("#3873: a bot that sets the limit below its own turn's age is stopped by it, and the person still has its line and Undo", async () => {
    const e = engine([WORKS]);
    e.command("message.send", { taskId: e.taskId, text: "Stop replies after 5 minutes." });
    await atWork(e);
    e.clock.advance(10 * MINUTE);
    const [turn] = turns(e.record, e.taskId);
    expect(turn?.status).toBe("running");
    const botId = e.record.view((state) => state.task(e.taskId)!.botId);
    const changed = e.command("setting.change.bot", {
      ...{ botId, taskId: e.taskId, turnId: turn?.id },
      ...{ setting: "turn-limit", of: "every-bot", to: 5 },
    });
    expect(changed.receipt.status, changed.receipt.error ?? "").toBe("accepted");
    // At once, with no check waited for.
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId)[0]).toMatchObject({
        status: "stopped",
        stopReason: "limit",
      }),
    );
    const line = () =>
      e.record.snapshot(e.taskId).messages.find((message) => message.change !== undefined);
    expect(line()).toMatchObject({
      text: "Replies stop after 5 minutes now, for every bot. It was 50.",
      change: { undone: false },
    });
    const undone = e.command("setting.undo", { changeId: line()!.change!.changeId });
    expect(undone.receipt.status, undone.receipt.error ?? "").toBe("accepted");
    expect(e.record.shell().settings).toEqual({ turnLimitMinutes: 50 });
    expect(line()?.change?.undone).toBe(true);
  });

  it("leaves no timer behind a turn that ended first, nor one a person stopped", async () => {
    const e = engine([[{ type: "say", pieces: ["Done"] }], ASKS]);
    e.command("settings.set", { turnLimitMinutes: 1 });
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await vi.waitFor(() => expect(turns(e.record, e.taskId)[0]?.status).toBe("finished"));
    e.command("message.send", { taskId: e.taskId, text: "Again" });
    await vi.waitFor(() => expect(e.record.snapshot(e.taskId).requests).toHaveLength(1));
    e.command("turn.stop", { turnId: turns(e.record, e.taskId)[1]?.id });
    await vi.waitFor(() => expect(turns(e.record, e.taskId)[1]?.status).toBe("stopped"));
    e.clock.advance(5 * MINUTE);
    await e.worker.drain();
    expect(turns(e.record, e.taskId).map((turn) => turn.stopReason)).toEqual([null, null]);
    expect(e.clock.waiting(TURN_LIMIT_CHECK_MS)).toBe(0);
    expect(e.record.eventsAfter(0).filter((event) => event.payload.reason === "limit")).toEqual([]);
  });

  it("#7503: setting the clock back cannot extend a reply or count time waiting for an answer", async () => {
    const e = engine([[...ASKS, ...WORKS]]);
    e.clock.advance(2 * 60 * MINUTE);
    e.command("settings.set", { turnLimitMinutes: 10 });
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await vi.waitFor(() => expect(e.record.snapshot(e.taskId).requests).toHaveLength(1));
    e.clock.advance(20 * MINUTE);
    e.clock.setBack(30 * MINUTE);
    const [request] = e.record.snapshot(e.taskId).requests;
    e.command("request.answer", {
      turnId: request?.turnId,
      requestId: request?.id,
      answer: { text: "That one" },
    });
    await atWork(e);
    e.clock.advance(5 * MINUTE);
    e.clock.setBack(30 * MINUTE);
    e.clock.advance(5 * MINUTE - TURN_LIMIT_CHECK_MS);
    expect(turns(e.record, e.taskId)[0]).toMatchObject({ status: "running", stopRequested: false });
    e.clock.advance(TURN_LIMIT_CHECK_MS);
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId)[0]).toMatchObject({
        status: "stopped",
        stopReason: "limit",
      }),
    );
  });

  it("#8393: a clock set back and corrected costs a run none of its time", async () => {
    const e = engine([WORKS]);
    e.clock.advance(2 * 60 * MINUTE);
    e.command("settings.set", { turnLimitMinutes: 10 });
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await atWork(e);
    e.clock.advance(MINUTE);
    e.clock.setBack(10 * MINUTE);
    e.clock.advance(MINUTE);
    e.clock.setBack(-10 * MINUTE);
    e.clock.advance(8 * MINUTE - TURN_LIMIT_CHECK_MS);
    expect(turns(e.record, e.taskId)[0]).toMatchObject({ status: "running", stopRequested: false });
    e.clock.advance(TURN_LIMIT_CHECK_MS);
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId)[0]).toMatchObject({ stopReason: "limit" }),
    );
  });

  it.each([
    ["stand still in a sleep", false],
    ["go on in a sleep", true],
  ])(
    "#6208: time asleep, short or long, takes nothing from a run's limit where timers %s",
    async (_, goesOn) => {
      const e = engine([WORKS], undefined, false, undefined, sleepingClock(goesOn));
      e.command("settings.set", { turnLimitMinutes: 5 });
      e.command("message.send", { taskId: e.taskId, text: "Hello" });
      await atWork(e);
      e.clock.advance(5 * MINUTE - 6 * TURN_LIMIT_CHECK_MS);
      await flushed();
      for (const asleep of [MINUTE / 2, 8 * 60 * MINUTE, MINUTE / 2]) {
        e.clock.sleep(asleep);
        e.clock.advance(TURN_LIMIT_CHECK_MS);
        await flushed();
        expect(e.near.minutes(e.taskId)).toBe(1);
        expect(turns(e.record, e.taskId)[0]).toMatchObject({
          status: "running",
          stopRequested: false,
        });
      }
      e.clock.advance(2 * TURN_LIMIT_CHECK_MS);
      await flushed();
      expect(turns(e.record, e.taskId)[0]?.stopRequested).toBe(false);
      e.clock.advance(TURN_LIMIT_CHECK_MS);
      await vi.waitFor(() =>
        expect(turns(e.record, e.taskId)[0]).toMatchObject({ stopReason: "limit" }),
      );
    },
  );

  it.each([
    ["stand still in a sleep", false],
    ["go on in a sleep", true],
  ])(
    "#6208: a computer awake but too busy for any check gives a run no extra time where timers %s",
    async (_, goesOn) => {
      const e = engine([WORKS], undefined, false, undefined, sleepingClock(goesOn));
      e.command("settings.set", { turnLimitMinutes: 5 });
      e.command("message.send", { taskId: e.taskId, text: "Hello" });
      await atWork(e);
      e.clock.busy(5 * MINUTE - 2 * TURN_LIMIT_CHECK_MS);
      e.clock.advance(TURN_LIMIT_CHECK_MS);
      await flushed();
      expect(turns(e.record, e.taskId)[0]?.stopRequested).toBe(false);
      e.clock.advance(TURN_LIMIT_CHECK_MS);
      await vi.waitFor(() =>
        expect(turns(e.record, e.taskId)[0]).toMatchObject({ stopReason: "limit" }),
      );
    },
  );

  it("#6208: what a computer slept before a run began gives that run no extra time", async () => {
    const e = engine(
      [[{ type: "say", pieces: ["Hi"] }], WORKS],
      undefined,
      false,
      undefined,
      sleepingClock(true),
    );
    e.command("settings.set", { turnLimitMinutes: 5 });
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await vi.waitFor(() => expect(turns(e.record, e.taskId)[0]?.status).toBe("finished"));
    await flushed();
    e.clock.sleep(8 * 60 * MINUTE);
    e.command("message.send", { taskId: e.taskId, text: "Again" });
    await vi.waitFor(() => expect(turns(e.record, e.taskId)[1]?.status).toBe("running"));
    await flushed();
    // A late check, which reads how long the computer was awake.
    e.clock.busy(MINUTE);
    e.clock.advance(TURN_LIMIT_CHECK_MS);
    await flushed();
    e.clock.advance(4 * MINUTE - TURN_LIMIT_CHECK_MS);
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId)[1]).toMatchObject({ stopReason: "limit" }),
    );
  });

  it("#6208: a run begun right after a sleep, while another still goes, stops at its own limit", async () => {
    const e = engine([WORKS], undefined, false, undefined, sleepingClock(true));
    e.command("settings.set", { turnLimitMinutes: 5 });
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await atWork(e);
    e.clock.advance(MINUTE);
    await flushed();
    e.clock.sleep(8 * 60 * MINUTE);
    // Before any check has run since it woke.
    const later = taskIdOf(createTask(e.record, "task-later"));
    e.command("message.send", { taskId: later, text: "Good morning" });
    await vi.waitFor(() => expect(e.record.snapshot(later).items).toHaveLength(1));
    await flushed();
    e.clock.advance(4 * MINUTE);
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId)[0]).toMatchObject({ stopReason: "limit" }),
    );
    expect(turns(e.record, later)[0]).toMatchObject({ status: "running", stopRequested: false });
    e.clock.advance(MINUTE);
    await vi.waitFor(() =>
      expect(turns(e.record, later)[0]).toMatchObject({ stopReason: "limit" }),
    );
  });

  it("#6208: a run answered right after a sleep stops at its own limit", async () => {
    const e = engine([[...ASKS, ...WORKS]], undefined, false, undefined, sleepingClock(true));
    e.command("settings.set", { turnLimitMinutes: 5 });
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await vi.waitFor(() => expect(e.record.snapshot(e.taskId).requests).toHaveLength(1));
    await flushed();
    expect(e.near.minutes(e.taskId)).toBeUndefined();
    e.clock.sleep(8 * 60 * MINUTE);
    // Before any check has run since it woke.
    const [request] = e.record.snapshot(e.taskId).requests;
    const answer = { text: "That one" };
    e.command("request.answer", { turnId: request?.turnId, requestId: request?.id, answer });
    await atWork(e);
    await flushed();
    expect(e.near.minutes(e.taskId)).toBe(5);
    e.clock.advance(5 * MINUTE - TURN_LIMIT_CHECK_MS);
    await flushed();
    expect(turns(e.record, e.taskId)[0]).toMatchObject({ status: "running", stopRequested: false });
    e.clock.advance(TURN_LIMIT_CHECK_MS);
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId)[0]).toMatchObject({ stopReason: "limit" }),
    );
  });

  it("#6208: a run that asks right after a sleep still waits for its answer", async () => {
    const done: ScriptStep = {
      type: "work",
      id: "w-1",
      kind: "command",
      title: "make",
      status: "completed",
    };
    const e = engine([[...WORKS, done, ...ASKS]], undefined, false, undefined, sleepingClock(true));
    e.command("settings.set", { turnLimitMinutes: 5 });
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await atWork(e);
    await flushed();
    e.clock.sleep(8 * 60 * MINUTE);
    e.paused.shift()!();
    await vi.waitFor(() => expect(e.record.snapshot(e.taskId).requests).toHaveLength(1));
    await flushed();
    e.clock.advance(10 * MINUTE);
    await flushed();
    expect(turns(e.record, e.taskId)[0]).toMatchObject({ status: "running", stopRequested: false });
  });

  it("#6208: a limit changed right after a sleep doesn't count the sleep", async () => {
    const e = engine([WORKS], undefined, false, undefined, sleepingClock(true));
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await atWork(e);
    await flushed();
    e.clock.sleep(8 * 60 * MINUTE);
    e.command("settings.set", { turnLimitMinutes: 5 });
    await flushed();
    expect(turns(e.record, e.taskId)[0]).toMatchObject({ status: "running", stopRequested: false });
    e.clock.advance(5 * MINUTE);
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId)[0]).toMatchObject({ stopReason: "limit" }),
    );
  });

  it("#6208: a run beside another one asks the system nothing while the checks are on time", async () => {
    const timer = sleepingClock(true);
    let asked = 0;
    const awake = async () => {
      asked += 1;
      return timer.elapsed();
    };
    const e = engine([WORKS], undefined, false, undefined, { ...timer, awake });
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await atWork(e);
    await flushed();
    expect(asked).toBe(1);
    e.clock.advance(2000);
    const second = taskIdOf(createTask(e.record, "task-second"));
    e.command("message.send", { taskId: second, text: "Hello" });
    await vi.waitFor(() => expect(e.record.snapshot(second).items).toHaveLength(1));
    await flushed();
    expect(asked).toBe(1);
    // Its start is kept for a restart all the same.
    const turnId = turns(e.record, second)[0]!.id;
    expect(e.record.view((state) => state.awakeAt(turnId))).toBe(timer.elapsed());
  });

  it("#8849: a system that can't say how long it was awake still leaves a sleep out", async () => {
    const clock = { ...sleepingClock(true), awake: async () => undefined };
    const e = engine([WORKS], undefined, false, undefined, clock);
    e.command("settings.set", { turnLimitMinutes: 5 });
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await atWork(e);
    await flushed();
    for (const minutes of [120, 8 * 60]) {
      e.clock.sleep(minutes * MINUTE);
      e.clock.advance(MINUTE);
      await flushed();
      expect(turns(e.record, e.taskId)[0]).toMatchObject({
        status: "running",
        stopRequested: false,
      });
    }
    e.clock.advance(3 * MINUTE);
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId)[0]).toMatchObject({ stopReason: "limit" }),
    );
  });

  it("#6208: a system that never answers how long it was awake doesn't leave a run without its limit", async () => {
    const clock = { ...sleepingClock(true), awake: () => new Promise<undefined>(() => {}) };
    const e = engine([WORKS], undefined, false, undefined, clock);
    e.command("settings.set", { turnLimitMinutes: 5 });
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await atWork(e);
    e.clock.advance(5 * MINUTE - TURN_LIMIT_CHECK_MS);
    await flushed();
    expect(turns(e.record, e.taskId)[0]).toMatchObject({ status: "running", stopRequested: false });
    e.clock.advance(TURN_LIMIT_CHECK_MS);
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId)[0]).toMatchObject({ stopReason: "limit" }),
    );
  });

  it("stops a turn whose check comes late soon after, and leaves no check behind", async () => {
    const e = engine([WORKS]);
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await atWork(e);
    e.clock.advance(10 * MINUTE);
    e.clock.busy(120 * MINUTE);
    expect(turns(e.record, e.taskId)[0]?.status).toBe("running");
    e.clock.advance(TURN_LIMIT_CHECK_MS);
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId)[0]).toMatchObject({
        status: "stopped",
        stopReason: "limit",
      }),
    );
    await e.worker.drain();
    expect(e.clock.waiting(TURN_LIMIT_CHECK_MS)).toBe(0);
  });

  it("#8849: leaves the time the computer slept out of a turn's limit, and no check behind", async () => {
    const e = engine([WORKS]);
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await atWork(e);
    e.clock.advance(10 * MINUTE);
    // Two hours asleep: no timer counts them.
    e.clock.sleep(120 * MINUTE);
    e.clock.advance(39 * MINUTE);
    expect(turns(e.record, e.taskId)[0]).toMatchObject({ status: "running", stopRequested: false });
    e.clock.advance(MINUTE);
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId)[0]).toMatchObject({
        status: "stopped",
        stopReason: "limit",
      }),
    );
    await e.worker.drain();
    expect(e.clock.waiting(TURN_LIMIT_CHECK_MS)).toBe(0);
  });

  it("#4259: a turn waiting on a person holds none of the places for runs, so eight open questions keep no other run from starting", async () => {
    const e = engine([ASKS]);
    const tasks = [e.taskId];
    for (let n = 0; n < MAX_LANES; n += 1) tasks.push(taskIdOf(createTask(e.record, `task-${n}`)));
    const asked = (taskId: string) => e.record.snapshot(taskId).requests.length === 1;
    const waiting = tasks.slice(0, MAX_LANES);
    for (const taskId of waiting) e.command("message.send", { taskId, text: "Hello" });
    await vi.waitFor(() => expect(waiting.filter(asked)).toEqual(waiting));
    const ninth = tasks[MAX_LANES]!;
    e.command("message.send", { taskId: ninth, text: "Hello" });
    await vi.waitFor(() => expect(asked(ninth)).toBe(true));
  });

  it("#4259: at most eight more runs wait on a person than work, so no more run at once than a machine keeps sessions", async () => {
    expect(2 * MAX_LANES).toBeLessThanOrEqual(MAX_SESSIONS);
    const e = engine([ASKS]);
    const tasks = [e.taskId];
    for (let n = 1; n <= 2 * MAX_LANES; n += 1) {
      tasks.push(taskIdOf(createTask(e.record, `task-${n}`)));
    }
    for (const taskId of tasks) e.command("message.send", { taskId, text: "Hello" });
    const asked = (taskId: string) => e.record.snapshot(taskId).requests.length === 1;
    await vi.waitFor(() => {
      expect(tasks.filter(asked)).toHaveLength(2 * MAX_LANES);
      expect(e.effects("turn.start", "pending")).toBe(1);
    });
    const last = tasks.find((taskId) => !asked(taskId))!;
    expect(turns(e.record, last)[0]?.status).toBe("queued");
    // One ends: the run that waited for a place starts.
    e.command("turn.stop", { turnId: turns(e.record, e.taskId)[0]?.id });
    await vi.waitFor(() => expect(asked(last)).toBe(true));
  });

  it("#4259: an answer that would put a ninth run to work is taken and waits for a place, and its run goes on once one frees", async () => {
    const e = engine([[...ASKS, { type: "say", pieces: ["Got it"] }, ...WORKS]]);
    const tasks = [e.taskId];
    for (let n = 1; n < 12; n += 1) tasks.push(taskIdOf(createTask(e.record, `task-${n}`)));
    for (const taskId of tasks) e.command("message.send", { taskId, text: "Hello" });
    const requests = (taskId: string) => e.record.snapshot(taskId).requests;
    await vi.waitFor(() =>
      expect(tasks.filter((taskId) => requests(taskId).length === 1)).toEqual(tasks),
    );
    for (const taskId of tasks) {
      const [request] = requests(taskId);
      const answer = { text: "That one" };
      e.command("request.answer", { turnId: request?.turnId, requestId: request?.id, answer });
    }
    const going = () => tasks.filter((taskId) => e.record.snapshot(taskId).items.length > 0);
    await vi.waitFor(() => {
      expect(going()).toHaveLength(MAX_LANES);
      expect(e.effects("request.respond", "pending")).toBe(tasks.length - MAX_LANES);
    });
    // Each answer is taken, and each run runs on.
    for (const taskId of tasks) {
      expect(requests(taskId)).toMatchObject([{ status: "answered" }]);
      expect(turns(e.record, taskId)[0]?.status).toBe("running");
    }
    e.command("turn.stop", { turnId: turns(e.record, going()[0]!)[0]?.id });
    await vi.waitFor(() => expect(going()).toHaveLength(MAX_LANES + 1));
    expect(e.effects("request.respond", "pending")).toBe(tasks.length - MAX_LANES - 1);
  });

  it("#4259 #4455: a run waiting only on an approval of the call it holds takes no place, so eight keep no other run from starting", async () => {
    const e = engine([
      [
        { type: "work", id: "c-1", kind: "tool_call", title: "Run make", status: "running" },
        {
          type: "ask",
          id: "a-1",
          kind: "approval",
          prompt: "Run make?",
          options: [{ id: "once", label: "Allow once" }],
          itemId: "c-1",
        },
      ],
    ]);
    const tasks = [e.taskId];
    for (let n = 0; n < MAX_LANES; n += 1) tasks.push(taskIdOf(createTask(e.record, `task-${n}`)));
    const asked = (taskId: string) => e.record.snapshot(taskId).requests.length === 1;
    const waiting = tasks.slice(0, MAX_LANES);
    for (const taskId of waiting) e.command("message.send", { taskId, text: "Hello" });
    await vi.waitFor(() => expect(waiting.filter(asked)).toEqual(waiting));
    const ninth = tasks[MAX_LANES]!;
    e.command("message.send", { taskId: ninth, text: "Hello" });
    await vi.waitFor(() => expect(asked(ninth)).toBe(true));
  });

  it.each([
    {
      how: "the person answers the question it gave up as it asks another",
      wake: (e: ReturnType<typeof engine>, tell: (event: AgentEvent) => void) => {
        const [request] = e.record.snapshot(e.taskId).requests;
        const { turnId, id: requestId } = request!;
        e.command("request.answer", { turnId, requestId, answer: { text: "That one" } });
        const asks = { type: "request", turnId, kind: "question", options: [] } as const;
        tell({ ...asks, id: requestId, prompt: "Which one?", status: "dismissed" });
        tell({ ...asks, id: "q-2", prompt: "Which other?", status: "open" });
        return () => e.effects("request.respond", "succeeded") === 1;
      },
    },
    {
      how: "its program doesn't take the person's words",
      wake: (e: ReturnType<typeof engine>) => {
        e.command("message.send", { taskId: e.taskId, text: "Also this." });
        return () => e.effects("turn.steer", "succeeded") === 1;
      },
    },
  ])(
    "#4259 #4455: a run still waiting on a person when $how holds no place, and its limit leaves the wait out",
    async ({ wake }) => {
      const e = engine([ASKS], recordPath(), true);
      // Each session's runner, by its turn: to tell it what the script doesn't. Words given mid-run
      // are refused.
      const told = new Map<string, (event: AgentEvent) => void>();
      const open = e.agent.openSession.bind(e.agent);
      e.agent.openSession = async (input) => {
        const session = await open(input);
        return {
          subscribe: (listener) =>
            session.subscribe((event) => {
              if (event.type === "turn_started") told.set(event.turnId, listener);
              listener(event);
            }),
          startTurn: (turn) => session.startTurn(turn),
          steerTurn: async () => {
            throw new Error("Not now.");
          },
          interruptTurn: () => session.interruptTurn(),
          respond: (answer) => session.respond(answer),
          close: () => session.close(),
        };
      };
      e.command("settings.set", { turnLimitMinutes: 3 });
      const tasks = [e.taskId];
      for (let n = 1; n < MAX_LANES; n += 1)
        tasks.push(taskIdOf(createTask(e.record, `task-${n}`)));
      for (const taskId of tasks) e.command("message.send", { taskId, text: "Hello" });
      const asked = (taskId: string) => e.record.snapshot(taskId).requests.length === 1;
      await vi.waitFor(() => expect(tasks.filter(asked)).toEqual(tasks));
      const turnOf = (taskId: string) => turns(e.record, taskId)[0]!.id;
      // Seven of the eight work on: the eighth place is the waiting run's own.
      const others = tasks.slice(1);
      for (const taskId of others) {
        const turnId = turnOf(taskId);
        const work = { id: "w-1", kind: "command", title: "make", status: "running" } as const;
        told.get(turnId)!({ type: "work_item", turnId, ...work });
      }
      const woken = wake(e, told.get(turnOf(e.taskId))!);
      await vi.waitFor(() => expect(woken()).toBe(true));
      const ninth = taskIdOf(createTask(e.record, "task-ninth"));
      e.command("message.send", { taskId: ninth, text: "Hello" });
      await vi.waitFor(() => expect(asked(ninth)).toBe(true));
      // Past the limit the working runs stop; the waiting one goes on.
      e.clock.advance(3 * MINUTE + TURN_LIMIT_CHECK_MS);
      await vi.waitFor(() =>
        expect(others.map((taskId) => turns(e.record, taskId)[0]?.stopReason)).toEqual(
          others.map(() => "limit"),
        ),
      );
      expect(turns(e.record, e.taskId)[0]).toMatchObject({
        status: "running",
        stopRequested: false,
      });
    },
  );

  it("#4259: a person's words to a run that waits on them wait for a place too", async () => {
    const e = engine([ASKS], recordPath(), true);
    const tasks = [e.taskId];
    for (let n = 1; n < 12; n += 1) tasks.push(taskIdOf(createTask(e.record, `task-${n}`)));
    for (const taskId of tasks) e.command("message.send", { taskId, text: "Hello" });
    const asked = (taskId: string) => e.record.snapshot(taskId).requests.length === 1;
    await vi.waitFor(() => expect(tasks.filter(asked)).toEqual(tasks));
    for (const taskId of tasks) e.command("message.send", { taskId, text: "Also this." });
    await vi.waitFor(() => {
      expect(e.effects("turn.steer", "succeeded")).toBe(MAX_LANES);
      expect(e.effects("turn.steer", "pending")).toBe(tasks.length - MAX_LANES);
    });
  });

  const HELPER = { type: "work", kind: "tool_call", title: "Agent", status: "running" } as const;
  it.each<{ who: string; steps: ScriptStep[]; within?: string; waits: boolean }>([
    {
      who: "a helper's call",
      steps: [
        { ...HELPER, id: "one" },
        { ...HELPER, id: "call", within: "one" },
      ],
      waits: true,
    },
    {
      who: "a call of a helper's helper",
      steps: [
        { ...HELPER, id: "one" },
        { ...HELPER, id: "two", within: "one" },
        { ...HELPER, id: "call", within: "two" },
      ],
      waits: true,
    },
    {
      who: "a helper's call beside a helper at work",
      steps: [
        { ...HELPER, id: "one" },
        { ...HELPER, id: "other" },
        { ...HELPER, id: "call", within: "one" },
      ],
      waits: false,
    },
    {
      who: "a helper's call beside another call of its own",
      steps: [
        { ...HELPER, id: "one" },
        { ...HELPER, id: "make", within: "one" },
        { ...HELPER, id: "call", within: "one" },
      ],
      waits: false,
    },
    {
      who: "a call that isn't shown, of a helper's helper",
      steps: [
        { ...HELPER, id: "one" },
        { ...HELPER, id: "two", within: "one" },
      ],
      within: "two",
      waits: true,
    },
    {
      who: "a call that isn't shown, beside a helper at work",
      steps: [
        { ...HELPER, id: "one" },
        { ...HELPER, id: "two", within: "one" },
        { ...HELPER, id: "other", within: "one" },
      ],
      within: "two",
      waits: false,
    },
  ])("#4320: a run whose card asks about $who waits: $waits", async ({ steps, within, waits }) => {
    const options = [{ id: "once", label: "Allow once" }];
    const card = { kind: "approval", prompt: "Look?", options, itemId: "call" } as const;
    const e = engine([[...steps, { type: "ask", id: "a-1", ...card, ...(within && { within }) }]]);
    e.command("settings.set", { turnLimitMinutes: 3 });
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    const requests = () => e.record.snapshot(e.taskId).requests;
    await vi.waitFor(() => expect(requests()).toHaveLength(1));
    e.clock.advance(10 * MINUTE);
    const shown = waits ? { status: "running" } : { status: "stopped", stopReason: "limit" };
    await vi.waitFor(() => expect(turns(e.record, e.taskId)).toMatchObject([shown]));
    expect(turns(e.record, e.taskId)[0]!.stopRequested).toBe(!waits);
    expect(requests()).toMatchObject([{ status: waits ? "open" : "closed" }]);
  });

  it("#4259: stops a turn at the limit when it begins to wait on a person past it, before the next check", async () => {
    const done: ScriptStep = {
      type: "work",
      id: "w-1",
      kind: "command",
      title: "make",
      status: "completed",
    };
    const e = engine([[...WORKS, done, ...ASKS]]);
    e.command("settings.set", { turnLimitMinutes: 3 });
    e.command("message.send", { taskId: e.taskId, text: "Hello" });
    await atWork(e);
    // Too busy for a check until past its limit; then it asks.
    e.clock.busy(3 * MINUTE);
    e.paused.shift()!();
    await vi.waitFor(() =>
      expect(e.record.snapshot(e.taskId).requests).toMatchObject([{ status: "open" }]),
    );
    expect(turns(e.record, e.taskId)[0]).toMatchObject({ status: "running", stopReason: null });
    e.clock.advance(TURN_LIMIT_CHECK_MS);
    await vi.waitFor(() =>
      expect(turns(e.record, e.taskId)[0]).toMatchObject({
        status: "stopped",
        stopReason: "limit",
      }),
    );
  });

  it.each([
    ["stand still in a sleep", false],
    ["go on in a sleep", true],
  ])(
    "#4259: leaves out of the limit, once, the time a turn slept while it waited on a person, where timers %s",
    async (_, goesOn) => {
      const e = engine([[...ASKS, ...WORKS]], undefined, false, undefined, sleepingClock(goesOn));
      e.command("settings.set", { turnLimitMinutes: 3 });
      e.command("message.send", { taskId: e.taskId, text: "Hello" });
      await vi.waitFor(() => expect(e.record.snapshot(e.taskId).requests).toHaveLength(1));
      // Two hours asleep with the question open, and a check once it wakes.
      e.clock.sleep(120 * MINUTE);
      e.clock.advance(TURN_LIMIT_CHECK_MS);
      await flushed();
      expect(turns(e.record, e.taskId)[0]).toMatchObject({
        status: "running",
        stopRequested: false,
      });
      const [request] = e.record.snapshot(e.taskId).requests;
      const answer = { text: "That one" };
      e.command("request.answer", { turnId: request?.turnId, requestId: request?.id, answer });
      await atWork(e);
      // Its working time alone counts from here.
      e.clock.advance(3 * MINUTE - 2 * TURN_LIMIT_CHECK_MS);
      await flushed();
      expect(turns(e.record, e.taskId)[0]).toMatchObject({
        status: "running",
        stopRequested: false,
      });
      e.clock.advance(2 * TURN_LIMIT_CHECK_MS);
      await vi.waitFor(() =>
        expect(turns(e.record, e.taskId)[0]).toMatchObject({
          status: "stopped",
          stopReason: "limit",
        }),
      );
    },
  );

  it("ends a turn found running after a restart as before, with no limit's reason", async () => {
    const path = recordPath();
    const first = engine([ASKS], path);
    first.command("settings.set", { turnLimitMinutes: 1 });
    first.command("message.send", { taskId: first.taskId, text: "Hello" });
    await vi.waitFor(() => expect(first.record.snapshot(first.taskId).requests).toHaveLength(1));
    // The process ends with the turn running: its timer goes with it.
    first.record.close();
    const again = engine([], path);
    expect(turns(again.record, first.taskId)[0]).toMatchObject({
      status: "stopped",
      failureKind: "engine-restarted",
      stopReason: null,
    });
    again.clock.advance(5 * MINUTE);
    expect(turns(again.record, first.taskId)[0]?.stopReason).toBeNull();
  });

  it("opens a record from before with the default limit and no stop reasons", () => {
    const path = recordPath();
    const before = testRecord(path);
    const taskId = taskIdOf(createTask(before));
    before.commit({
      id: "send-1",
      kind: "message.send",
      payload: { taskId, text: "Hi" },
      at: 2000,
    });
    before.close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_KEPT_COMMANDS} UPDATE meta SET value = '23' WHERE key = 'schema_version';`);
    db.close();
    const after = testRecord(path);
    expect(after.shell().settings).toEqual({ turnLimitMinutes: 50 });
    expect(after.snapshot(taskId).turns[0]).toMatchObject({ stopReason: null });
  });
});
