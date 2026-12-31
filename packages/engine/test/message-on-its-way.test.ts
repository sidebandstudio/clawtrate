// A message sent into a run is on its way to the bot's program until the program says it took it
// (#6093). When the program or the engine ends first, nobody can tell whether the bot got it: it
// isn't given again by itself, and what waits behind it goes on. The programs are stand-ins; the
// clock is the test's.
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { AgentAdapter, AgentEvent, LateAnswer } from "@clawtrate/agents";
import { ScriptedAgent, UnansweredError } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { MAX_ATTEMPTS, RETRY_BASE_MS, RETRY_MAX_MS } from "../src/effects.ts";
import { createTurnRunner, ERROR_RETRY_MS, Live } from "../src/index.ts";
import { RETURNED_WAIT_MS } from "../src/turns/runner.ts";
import { stoppedUnsaidLine, unsaidLine } from "../src/turns/commands.ts";
import { PROGRAM_ENDED_WAIT_MS, PROGRAM_STARTS_WITHIN_MS } from "../src/turns/recovery.ts";
import { MAX_TASKLESS_LANES } from "../src/worker.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const WAITING = ["Second", "Third", "Fourth"];

/**
 * An agent program: with `works` it answers each turn, with `holds` it takes its turn and goes on,
 * and with `gone` it can't be started. `given` is each text a turn began with and `steered` each
 * one sent into a turn, which stays unanswered until the test says how it went.
 */
function agent(program: "works" | "holds" | "gone") {
  const at = {
    program,
    given: [] as string[],
    steered: [] as string[],
    /** The program ends by itself; `steerFirst`: what it was sent fails before its session does. */
    ends: (_steerFirst: boolean) => {},
    /** The program takes what is on its way. */
    takes: () => {},
    /** The steer on its way fails with `error`, and the program goes on. */
    fails: (_error: Error) => {},
    /** The turn finishes. */
    finishes: () => {},
    /** The person's Stop has reached the program, which ends its turn once the test says so. */
    stops: 0,
    stopped: () => {},
  };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () =>
      new ScriptedAgent({ turns: [], capabilities: { canSteer: true } }).capabilities(),
    async openSession() {
      if (at.program === "gone") throw new Error("It could not be started.");
      const listeners = new Set<(event: AgentEvent) => void>();
      const emit = (event: AgentEvent) => listeners.forEach((listener) => listener(event));
      let onTheirWay: PromiseWithResolvers<void>[] = [];
      let over = false;
      const fail = (error: Error) => {
        const each = onTheirWay;
        onTheirWay = [];
        each.forEach(({ reject }) => reject(error));
      };
      const take = () => onTheirWay.splice(0).forEach(({ resolve }) => resolve());
      const end = (steerFirst: boolean) => {
        over = true;
        const unanswered = () => fail(new UnansweredError("the program ended"));
        if (steerFirst) unanswered();
        emit({ type: "session", status: "closed" });
        unanswered();
      };
      return {
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async startTurn({ turnId, text }) {
          at.given.push(text.split("\n").at(-1)!);
          at.ends = end;
          at.fails = fail;
          at.takes = take;
          at.finishes = () => emit({ type: "turn_ended", turnId, outcome: "finished" });
          at.stopped = () => emit({ type: "turn_ended", turnId, outcome: "stopped" });
          emit({ type: "turn_started", turnId });
          if (at.program === "works") at.finishes();
        },
        async steerTurn({ text, written }) {
          if (over) throw new Error("the program has ended");
          at.steered.push(text);
          written?.();
          const onItsWay = Promise.withResolvers<void>();
          onTheirWay.push(onItsWay);
          await onItsWay.promise;
        },
        async interruptTurn() {
          at.stops += 1;
        },
        async respond() {},
        async close() {
          end(false);
        },
      };
    },
  };
  return { at, adapter };
}

type Agent = ReturnType<typeof agent>;
type Clock = ReturnType<typeof manualClock>;

/** Everything under way has run. */
const settled = async () => {
  for (let i = 0; i < 30; i += 1) await new Promise((done) => setImmediate(done));
};

/** The record at `path` with its runner and worker, on `clock`; `close` ends them as a close does. */
function engine(path: string, clock: Clock, { adapter }: Agent) {
  const record = testRecord(path, { newId: randomUUID });
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", adapter]]),
    resolveBot: async () => ({ folder: "/bots/ada", agent: "scripted", instructions: "" }),
    live: new Live(),
    clock,
  });
  const worker = record.startWorker({
    handlers: runner.handlers,
    wakes: runner.wakes,
    now: clock.now,
    wait: (ms) => new Promise((done) => void clock.after(ms, done)),
  });
  let closed: Promise<void> | undefined;
  const close = () =>
    (closed ??= (async () => {
      await runner.close();
      await worker.stop();
      record.close();
    })());
  onTestFinished(close);
  const send = (payload: Record<string, unknown>, kind = "message.send") => {
    const done = record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
    expect(done.receipt).toMatchObject({ status: "accepted" });
    return done;
  };
  return { record, send, close };
}

/**
 * How it stands with each message in the order they were sent: what its own run ended with, or
 * "in the run" for one that has none.
 */
function fates({ record }: Pick<ReturnType<typeof engine>, "record">, taskId: string) {
  const { messages, turns } = record.snapshot(taskId);
  return messages.map((message) => {
    const own = turns.filter((turn) => turn.messageId === message.id);
    return [message.text, ...own.map((turn) => turn.failureKind ?? turn.status)].join(": ");
  });
}

/** "First" runs, "Extra" is on its way into it with a file, and those of `waiting` wait behind it. */
async function onItsWay(waiting: readonly string[] = WAITING) {
  const path = recordPath();
  const clock = manualClock();
  const bot = agent("holds");
  const now = engine(path, clock, bot);
  const sql = (text: string) => {
    const db = new DatabaseSync(path);
    db.exec(text);
    db.close();
  };
  sql("UPDATE bots SET name = 'Ada'");
  const taskId = taskIdOf(createTask(now.record));
  now.send({ taskId, text: "First" });
  await vi.waitFor(() => expect(bot.at.given).toEqual(["First"]));
  for (const text of waiting) now.send({ taskId, text, queue: true });
  const put = now.send(
    { taskId, name: "seeds.txt", type: "text/plain", size: 4, hash: "a".repeat(64) },
    "file.put",
  );
  const { file } = put.events[0]!.payload as { file: { id: string } };
  now.send({ taskId, text: "Extra", files: [file.id] });
  await vi.waitFor(() => expect(bot.at.steered).toEqual(["Extra"]));
  await settled();
  return {
    ...{ bot, clock, taskId, now, sql },
    fates: () => fates(now, taskId),
    /**
     * The engine starts again on what it left; `killed`: as it stands now, with no close, after
     * `sql` on the copy.
     */
    async startsAgain(killed: boolean, sql?: string) {
      let from = path;
      if (killed) {
        from = recordPath();
        for (const end of ["", "-wal"])
          if (existsSync(path + end)) copyFileSync(path + end, from + end);
        const copy = new DatabaseSync(from);
        if (sql !== undefined) copy.exec(sql);
        copy.close();
      } else await now.close();
      const next = agent("works");
      const again = engine(from, clock, next);
      return { ...again, at: next.at, fates: () => fates(again, taskId) };
    },
  };
}

type OnItsWay = Awaited<ReturnType<typeof onItsWay>>;

const WAIT = WAITING.map((text) => `${text}: queued`);
const WENT = WAITING.map((text) => `${text}: finished`);

describe("#6228: a message the program had and never took", () => {
  /** What an adapter says of one its program surely never took. */
  const never = () => new Error("The program ended before it took this.");
  /** The program ends having taken none of what is on its way, and works from then on. */
  const endsFirst = (e: OnItsWay) => {
    e.bot.at.program = "works";
    e.bot.at.fails(never());
    e.bot.at.ends(true);
  };
  const waits = async (e: OnItsWay) => {
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS - 1);
    await settled();
    expect(e.bot.at.given).toEqual(["First"]);
    e.clock.advance(1);
  };
  const ownRun = (e: OnItsWay, text: string) => {
    const { messages, turns } = e.now.record.snapshot(e.taskId);
    const message = messages.find((each) => each.text === text)!;
    return { message, turn: turns.find((turn) => turn.messageId === message.id) };
  };

  it("#6228: goes by itself once, where it was sent: behind what waited before it, ahead of what came after", async () => {
    const e = await onItsWay(["Second"]);
    e.now.send({ taskId: e.taskId, text: "Extra 2" });
    await vi.waitFor(() => expect(e.bot.at.steered).toEqual(["Extra", "Extra 2"]));
    e.now.send({ taskId: e.taskId, text: "Third", queue: true });
    e.now.send({ taskId: e.taskId, text: "Fourth", queue: true });
    e.now.send({ taskId: e.taskId, unread: true }, "task.mark");
    endsFirst(e);
    await vi.waitFor(() =>
      expect(e.fates().filter((fate) => fate.includes("queued"))).toHaveLength(5),
    );
    // Nobody did anything in the chat.
    expect(e.now.record.snapshot(e.taskId).task).toMatchObject({ unread: true });
    await waits(e);
    const order = ["Second", "Extra", "Extra 2", "Third", "Fourth"];
    await vi.waitFor(() => expect(e.bot.at.given).toEqual(["First", ...order]));
    await settled();
    e.clock.advance(PROGRAM_STARTS_WITHIN_MS);
    await settled();
    expect(e.bot.at.given).toEqual(["First", ...order]);
    expect(e.bot.at.steered).toEqual(["Extra", "Extra 2"]);
    expect(
      e
        .fates()
        .slice(1)
        .every((fate) => fate.endsWith(": finished")),
    ).toBe(true);
    expect(ownRun(e, "Extra").message).toMatchObject({ files: [{ name: "seeds.txt" }] });
  });

  it("#6228: one sent with Send now goes ahead of all that waits, two in the order they were sent so", async () => {
    const e = await onItsWay();
    const { messages } = e.now.record.snapshot(e.taskId);
    const now = (text: string) => {
      const messageId = messages.find((message) => message.text === text)!.id;
      e.now.send({ messageId }, "queued.send-now");
    };
    now("Fourth");
    await vi.waitFor(() => expect(e.bot.at.steered).toEqual(["Extra", "Fourth"]));
    now("Third");
    await vi.waitFor(() => expect(e.bot.at.steered).toEqual(["Extra", "Fourth", "Third"]));
    endsFirst(e);
    await waits(e);
    const order = ["Fourth", "Third", "Second", "Extra"];
    await vi.waitFor(() => expect(e.bot.at.given).toEqual(["First", ...order]));
  });

  it("#6228: what waits behind one that came back waits as long when that one is taken away", async () => {
    const e = await onItsWay([]);
    e.now.send({ taskId: e.taskId, text: "Second", queue: true });
    endsFirst(e);
    await vi.waitFor(() => expect(e.fates()[1]).toBe("Extra: queued"));
    e.now.send({ messageId: ownRun(e, "Extra").message.id }, "queued.cancel");
    await waits(e);
    await vi.waitFor(() => expect(e.bot.at.given).toEqual(["First", "Second"]));
  });

  it("#6228: goes at the next start when the engine closes in that wait", async () => {
    const e = await onItsWay([]);
    endsFirst(e);
    await vi.waitFor(() => expect(e.fates()).toEqual(["First: process-ended", "Extra: queued"]));
    const again = await e.startsAgain(false);
    await vi.waitFor(() => expect(again.fates().at(-1)).toBe("Extra: finished"));
    expect(again.at.given).toEqual(["Extra"]);
  });

  it("#6228: Try again on the run it was sent into leaves it alone", async () => {
    const e = await onItsWay([]);
    endsFirst(e);
    await vi.waitFor(() => expect(e.fates().at(-1)).toBe("Extra: queued"));
    // The app sends the run's own message once more.
    e.now.send({ taskId: e.taskId, text: "First" });
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.bot.at.given).toEqual(["First", "Extra", "First"]));
    e.clock.advance(PROGRAM_STARTS_WITHIN_MS);
    await settled();
    expect(e.bot.at.given).toHaveLength(3);
  });

  /** The person's Stop has reached the program, which hasn't said yet how the run ended. */
  const stops = async (e: OnItsWay, at = 0) => {
    const { turns } = e.now.record.snapshot(e.taskId);
    e.now.send({ turnId: turns.find((turn) => turn.status === "running")!.id }, "turn.stop");
    await vi.waitFor(() => expect(e.bot.at.stops).toBe(at + 1));
  };

  it.each([
    ["behind one that waited before it", ["Second"]],
    ["first", []],
  ])(
    "#6228: after a Stop it goes next by itself, once, %s and ahead of what came after it",
    async (_, before) => {
      const e = await onItsWay(before);
      e.now.send({ taskId: e.taskId, text: "Third", queue: true });
      await stops(e);
      e.bot.at.program = "works";
      e.bot.at.fails(never());
      e.bot.at.stopped();
      const order = [...before, "Extra", "Third"];
      await vi.waitFor(() => expect(e.bot.at.given).toEqual(["First", ...order]));
      e.clock.advance(PROGRAM_STARTS_WITHIN_MS);
      await settled();
      expect(e.bot.at.given).toEqual(["First", ...order]);
      expect(e.bot.at.steered).toEqual(["Extra"]);
      expect(e.fates()[0]).toBe("First: stopped");
    },
  );

  it("#6228: a second Stop ends the run of its own too", async () => {
    const e = await onItsWay([]);
    await stops(e);
    e.bot.at.fails(never());
    e.bot.at.stopped();
    await vi.waitFor(() => expect(e.bot.at.given).toEqual(["First", "Extra"]));
    await vi.waitFor(() => expect(e.fates()).toEqual(["First: stopped", "Extra: running"]));
    await stops(e, 1);
    e.bot.at.stopped();
    await vi.waitFor(() => expect(e.fates()).toEqual(["First: stopped", "Extra: stopped"]));
    e.clock.advance(PROGRAM_STARTS_WITHIN_MS);
    await settled();
    expect(e.bot.at.given).toEqual(["First", "Extra"]);
  });

  it("#6228: one the program took in the moment of the Stop stays in that run and isn't sent again", async () => {
    const e = await onItsWay([]);
    await stops(e);
    e.bot.at.takes();
    e.bot.at.stopped();
    await vi.waitFor(() => expect(e.fates()).toEqual(["First: stopped", "Extra"]));
    e.bot.at.program = "works";
    e.clock.advance(PROGRAM_STARTS_WITHIN_MS);
    await settled();
    expect(e.bot.at.given).toEqual(["First"]);
    expect(e.bot.at.steered).toEqual(["Extra"]);
  });

  it("#6228: one that nobody can tell of says so after a Stop too", async () => {
    const e = await onItsWay([]);
    const { turns } = e.now.record.snapshot(e.taskId);
    e.now.send({ turnId: turns[0]!.id }, "turn.stop");
    await vi.waitFor(() => expect(e.bot.at.stops).toBe(1));
    e.bot.at.ends(true);
    await vi.waitFor(() => expect(e.fates().at(-1)).toBe("Extra: other"));
    const line = stoppedUnsaidLine("Codex", "Ada");
    expect(ownRun(e, "Extra").turn).toMatchObject({ failureMessage: line, handed: true });
  });

  /** The run was stopped, and what became of the message sent into it isn't known yet. */
  const stopped = async (e: OnItsWay) => {
    await stops(e);
    e.bot.at.program = "works";
    e.bot.at.stopped();
    await vi.waitFor(() => expect(e.fates()[0]).toBe("First: stopped"));
  };
  const sendNow = (e: OnItsWay, text: string) =>
    e.now.send({ messageId: ownRun(e, text).message.id }, "queued.send-now");

  it.each([
    ["one that waited behind another", ["Second", "Third"], "Third", ["Third", "Extra", "Second"]],
    ["the only one that waits", ["Second"], "Second", ["Second", "Extra"]],
  ])(
    "#6286: with no run going, %s and is sent now goes ahead of one that then comes back",
    async (_, after, chosen, order) => {
      const e = await onItsWay([]);
      for (const text of after) e.now.send({ taskId: e.taskId, text, queue: true });
      await stopped(e);
      sendNow(e, chosen);
      e.bot.at.fails(never());
      await vi.waitFor(() => expect(e.bot.at.given).toEqual(["First", ...order]));
      e.clock.advance(PROGRAM_STARTS_WITHIN_MS);
      await settled();
      expect(e.bot.at.given).toEqual(["First", ...order]);
    },
  );

  it("#6286: two sent now with no run going both go ahead of one that then comes back", async () => {
    const e = await onItsWay([]);
    for (const text of WAITING) e.now.send({ taskId: e.taskId, text, queue: true });
    await stopped(e);
    sendNow(e, "Third");
    sendNow(e, "Fourth");
    e.bot.at.fails(never());
    const order = ["Fourth", "Third", "Extra", "Second"];
    await vi.waitFor(() => expect(e.bot.at.given).toEqual(["First", ...order]));
  });

  /** Writing down that a message comes back fails `times` times. */
  const failsToWrite = (e: OnItsWay, times: number) => {
    const { record } = e.now;
    const commit = record.commit.bind(record);
    let tries = 0;
    const full = vi.spyOn(record, "commit").mockImplementation((command) => {
      if (command.kind === "message.requeue" && (tries += 1) <= times) throw new Error("disk full");
      return commit(command);
    });
    onTestFinished(() => full.mockRestore());
    return () => tries;
  };

  it("#6286: what was written after it waits until its return is written, when the first try fails", async () => {
    const e = await onItsWay([]);
    e.now.send({ taskId: e.taskId, text: "Third", queue: true });
    const tries = failsToWrite(e, 1);
    await stops(e);
    e.bot.at.program = "works";
    e.bot.at.fails(never());
    e.bot.at.stopped();
    await vi.waitFor(() => expect(tries()).toBe(1));
    await settled();
    expect(e.bot.at.given).toEqual(["First"]);
    e.clock.advance(RETRY_BASE_MS);
    await vi.waitFor(() => expect(e.bot.at.given).toEqual(["First", "Extra", "Third"]));
    expect(tries()).toBe(2);
  });

  it("#6286: what was written after it goes on in the end when its return can't be written", async () => {
    const e = await onItsWay([]);
    e.now.send({ taskId: e.taskId, text: "Third", queue: true });
    const tries = failsToWrite(e, Infinity);
    await stops(e);
    e.bot.at.program = "works";
    e.bot.at.fails(never());
    e.bot.at.stopped();
    await vi.waitFor(() => expect(tries()).toBe(1));
    e.clock.advance(RETURNED_WAIT_MS);
    await vi.waitFor(() => expect(e.bot.at.given).toEqual(["First", "Third"]));
    await e.now.close();
  });

  it("#6286: the engine closes at once while a return can't be written", async () => {
    const e = await onItsWay([]);
    const tries = failsToWrite(e, Infinity);
    await stops(e);
    e.bot.at.fails(never());
    e.bot.at.stopped();
    await vi.waitFor(() => expect(tries()).toBe(1));
    // The clock stands still: nothing waits for a time to pass.
    await e.now.close();
  });

  it("#6228: a Stop reaches the program however many messages are on their way", async () => {
    const e = await onItsWay([]);
    const more = Array.from({ length: 2 * MAX_TASKLESS_LANES }, (_, at) => `More ${at}`);
    for (const text of more) e.now.send({ taskId: e.taskId, text });
    await vi.waitFor(() => expect(e.bot.at.steered).toEqual(["Extra", ...more]));
    const { turns } = e.now.record.snapshot(e.taskId);
    e.now.send({ turnId: turns[0]!.id }, "turn.stop");
    await vi.waitFor(() => expect(e.bot.at.stops).toBe(1));
  });
});

describe("#6093: a message on its way to the bot's program", () => {
  for (const steerFirst of [true, false]) {
    const heard = steerFirst ? "before" : "after";
    it(`#6093: isn't given again when the program crashes, told ${heard} the end, and the rest go once, in order`, async () => {
      const e = await onItsWay();
      e.bot.at.program = "works";
      e.bot.at.ends(steerFirst);
      const failed = "Extra: other";
      await vi.waitFor(() => expect(e.fates()).toEqual(["First: process-ended", ...WAIT, failed]));
      await settled();
      e.clock.advance(PROGRAM_ENDED_WAIT_MS - 1);
      await settled();
      expect(e.bot.at.given).toEqual(["First"]);
      e.clock.advance(1);
      await vi.waitFor(() => expect(e.fates()).toEqual(["First: process-ended", ...WENT, failed]));
      e.clock.advance(PROGRAM_STARTS_WITHIN_MS);
      await settled();
      expect(e.bot.at.given).toEqual(["First", ...WAITING]);
      expect(e.bot.at.steered).toEqual(["Extra"]);
    });
  }

  it("#6093: isn't given again when the program ends and none can start, and the rest wait", async () => {
    const e = await onItsWay();
    e.bot.at.program = "gone";
    e.bot.at.ends(true);
    const stands = ["First: process-ended", ...WAIT, "Extra: other"];
    await vi.waitFor(() => expect(e.fates()).toEqual(stands));
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await settled();
    expect(e.fates()).toEqual(stands);
    e.bot.at.program = "works";
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() =>
      expect(e.fates()).toEqual(["First: process-ended", ...WENT, "Extra: other"]),
    );
    expect(e.bot.at.given).toEqual(["First", ...WAITING]);
    expect(e.bot.at.steered).toEqual(["Extra"]);
  });

  for (const killed of [false, true])
    it(`#6093: isn't given again once the engine ${killed ? "was killed" : "closed"} first, and the rest go at once`, async () => {
      const e = await onItsWay();
      const again = await e.startsAgain(killed);
      await vi.waitFor(() => expect(again.fates().slice(1)).toEqual([...WENT, "Extra: other"]));
      const { turns, messages } = again.record.snapshot(e.taskId);
      const line =
        "Clawtrate restarted before it could tell whether Ada got this. Check what Ada did before you send it again.";
      expect(turns.find((turn) => turn.messageId === messages.at(-1)!.id)).toMatchObject({
        ...{ failureMessage: line, failureDetail: line, handed: true },
      });
      expect(again.at.given).toEqual(WAITING);
      expect(again.at.steered).toEqual([]);
    });

  it("#6093: goes once in a run of its own when the program refused it", async () => {
    const e = await onItsWay();
    e.bot.at.fails(new Error("no active turn to steer"));
    await vi.waitFor(() => expect(e.fates()).toEqual(["First: running", ...WAIT, "Extra: queued"]));
    e.bot.at.program = "works";
    e.bot.at.finishes();
    const all = ["First: finished", ...WENT, "Extra: finished"];
    await vi.waitFor(() => expect(e.fates()).toEqual(all));
    expect(e.bot.at.given).toEqual(["First", ...WAITING, "Extra"]);
    expect(e.bot.at.steered).toEqual(["Extra"]);
  });

  /** `onItsWay`, with the program's time to answer over; `answers` is what it says later. */
  async function silent() {
    const e = await onItsWay();
    const later = Promise.withResolvers<LateAnswer | undefined>();
    e.bot.at.fails(new UnansweredError("It did not answer in time.", later.promise));
    const stands = ["First: running", ...WAIT, "Extra: other"];
    await vi.waitFor(() => expect(e.fates()).toEqual(stands));
    const last = () => e.now.record.snapshot(e.taskId).turns.at(-1)!;
    const extra = () =>
      e.now.record.snapshot(e.taskId).messages.find((message) => message.text === "Extra")!;
    const answers = async (answer: LateAnswer | undefined) => {
      later.resolve(answer);
      await settled();
    };
    const line = unsaidLine("Codex", "Ada");
    expect(line).toBe(
      "Codex hasn't said whether Ada got this. Check what Ada does before you send it again.",
    );
    expect(last()).toMatchObject({ failureMessage: line, failureDetail: line, handed: true });
    /** The run ends, and those behind it go, each below what went into the run. */
    const goesOn = async (...taken: string[]) => {
      const all = ["First: finished", ...taken, ...WENT];
      e.bot.at.program = "works";
      e.bot.at.finishes();
      await vi.waitFor(() => expect(e.fates().slice(0, all.length)).toEqual(all));
      await settled();
    };
    return { ...e, stands, line, last, extra, answers, goesOn };
  }

  it("#6093: isn't given again when a program that goes on never says whether it took it, which stays said", async () => {
    const e = await silent();
    await e.goesOn();
    await e.answers(undefined);
    expect(e.fates().at(-1)).toBe("Extra: other");
    expect(e.last()).toMatchObject({ failureMessage: e.line, failureDetail: e.line });
    expect(e.bot.at.given).toEqual(["First", ...WAITING]);
    expect(e.bot.at.steered).toEqual(["Extra"]);
    const again = await e.startsAgain(false);
    await settled();
    expect(again.fates().at(-1)).toBe("Extra: other");
    expect(again.at.given).toEqual([]);
  });

  it("#6093: shows as taken when the program says so late, while the run goes on", async () => {
    const e = await silent();
    const run = e.now.record.snapshot(e.taskId).turns[0]!.id;
    await e.answers({ took: true });
    expect(e.fates()).toEqual(["First: running", ...WAIT, "Extra"]);
    expect(e.extra()).toMatchObject({ status: "steered", turnId: run, handed: true });
    await e.goesOn("Extra");
    expect(e.fates()).toEqual(["First: finished", "Extra", ...WENT]);
    expect(e.bot.at.given).toEqual(["First", ...WAITING]);
    expect(e.bot.at.steered).toEqual(["Extra"]);
  });

  it("#6093: stays failed, with nothing to check first, when the program refuses it late", async () => {
    const e = await silent();
    const { record } = e.now;
    const { sequence } = record.snapshot(e.taskId);
    await e.answers({ took: false, why: "no active turn to steer" });
    expect(e.fates()).toEqual(e.stands);
    // The phone was told when it failed first.
    const ended = record.eventsAfter(sequence).filter(({ kind }) => kind === "turn.ended");
    expect(ended).toMatchObject([{ payload: { status: "failed", late: true } }]);
    expect(e.last()).toMatchObject({ failureMessage: "no active turn to steer", handed: false });
    expect(e.last()).not.toHaveProperty("failureDetail");
    expect(e.extra()).toMatchObject({ files: [{ name: "seeds.txt" }] });
    await e.goesOn();
    expect(e.fates().at(-1)).toBe("Extra: other");
    expect(e.bot.at.given).toEqual(["First", ...WAITING]);
  });

  it("#6093: what the person sent again meanwhile stays as it is when the program says late that it took the first", async () => {
    const e = await silent();
    const again = { taskId: e.taskId, text: "Extra again" };
    e.now.send(again);
    e.now.send({ ...again, queue: true });
    await vi.waitFor(() => expect(e.bot.at.steered).toEqual(["Extra", "Extra again"]));
    const stands = () => e.now.record.snapshot(e.taskId).messages.slice(-2);
    const before = stands();
    await e.answers({ took: true });
    expect(e.fates().slice(4)).toEqual(["Extra", "Extra again", "Extra again: queued"]);
    expect(stands()).toEqual(before);
    e.bot.at.fails(new Error("no active turn to steer"));
    await e.goesOn("Extra");
    await vi.waitFor(() =>
      expect(e.fates().slice(5)).toEqual(["Extra again: finished", "Extra again: finished"]),
    );
    expect(e.bot.at.given).toEqual(["First", ...WAITING, "Extra again", "Extra again"]);
  });

  for (const answer of [{ took: true }, { took: false, why: "no active turn" }] as const)
    it(`#6093: a ${answer.took ? "yes" : "no"} that comes once the run is over changes nothing`, async () => {
      const e = await silent();
      await e.goesOn();
      const before = e.now.record.snapshot(e.taskId);
      await e.answers(answer);
      expect(e.now.record.snapshot(e.taskId)).toEqual(before);
      expect(e.last()).toMatchObject({ failureMessage: e.line, failureDetail: e.line });
    });

  for (const answer of [{ took: true }, { took: false, why: "no active turn" }] as const)
    it.each([
      ["unread", true, false],
      ["read", false, false],
      ["unread for each person of a team", true, true],
    ])(
      `#6093: a late ${answer.took ? "yes" : "no"} leaves a chat that is %s as it was`,
      async (_, unread, team) => {
        const e = await silent();
        const { record } = e.now;
        const mark = { taskId: e.taskId, unread: true };
        e.now.send(mark, "task.mark");
        if (!unread) e.now.send({ ...mark, unread }, "task.mark");
        if (team)
          e.sql(`INSERT INTO people (id, name, role, added_at) VALUES ('sam', 'Sam', 'member', 0);
                 INSERT INTO unread_chats VALUES ('sam', '${e.taskId}', 7)`);
        const marks = () => {
          const { unread: now, markedUnreadAt } = record.snapshot(e.taskId).task!;
          return { now, markedUnreadAt, theirs: record.view((state) => state.unreadOf("sam")) };
        };
        const before = marks();
        expect(before).toMatchObject({ now: unread });
        expect(before.theirs.size).toBe(team ? 1 : 0);
        e.clock.advance(1);
        const stood = record.snapshot(e.taskId).sequence;
        await e.answers(answer);
        expect(record.snapshot(e.taskId).sequence).toBeGreaterThan(stood);
        expect(marks()).toEqual(before);
      },
    );

  it.each([
    [
      "refused it",
      (e: OnItsWay) => e.bot.at.fails(new Error("no active turn to steer")),
      undefined,
    ],
    ["ended", (e: OnItsWay) => e.bot.at.ends(true), stoppedUnsaidLine("Codex", "Ada")],
    [
      "never answered",
      (e: OnItsWay) => e.bot.at.fails(new UnansweredError("late", Promise.resolve(undefined))),
      unsaidLine("Codex", "Ada"),
    ],
  ])(
    "#6093: isn't sent into the run again when the program %s and that can't be written at first, and says so",
    async (_, happens, line) => {
      const e = await onItsWay([]);
      const { record } = e.now;
      const commit = record.commit.bind(record);
      let failed = 0;
      const full = vi.spyOn(record, "commit").mockImplementation((command) => {
        if (command.kind === "message.requeue" && (failed += 1) <= 2) throw new Error("disk full");
        return commit(command);
      });
      onTestFinished(() => full.mockRestore());
      e.bot.at.program = "works";
      happens(e);
      for (const wait of [RETRY_BASE_MS, 2 * RETRY_BASE_MS]) {
        await settled();
        expect(e.fates().at(-1)).toBe("Extra");
        e.clock.advance(wait);
      }
      await settled();
      expect(failed).toBe(3);
      e.bot.at.finishes();
      const fate = line === undefined ? "Extra: finished" : "Extra: other";
      await vi.waitFor(() => expect(e.fates().at(-1)).toBe(fate));
      if (line !== undefined)
        expect(e.now.record.snapshot(e.taskId).turns.at(-1)).toMatchObject({
          failureMessage: line,
        });
      expect(e.bot.at.steered).toEqual(["Extra"]);
    },
  );

  it("#6093: names the program the run was on, though the bot is on another by now", async () => {
    const e = await onItsWay([]);
    e.sql("UPDATE turns SET subscription_id = 'codex'; UPDATE bots SET agent = 'claude'");
    e.bot.at.ends(true);
    await vi.waitFor(() => expect(e.fates().at(-1)).toBe("Extra: other"));
    expect(e.now.record.snapshot(e.taskId).turns.at(-1)).toMatchObject({
      failureMessage: stoppedUnsaidLine("Codex", "Ada"),
    });
  });

  it.each([
    ["alone", []],
    ["behind the others", WAITING],
  ])(
    "#6093: one the program had surely not been given goes by itself after the wait, %s",
    async (_, waiting) => {
      const e = await onItsWay(waiting);
      e.bot.at.program = "works";
      // Sent into the run, which is over before anything of it goes to the program.
      e.now.send({ taskId: e.taskId, text: "Late" });
      e.bot.at.ends(false);
      await vi.waitFor(() => expect(e.fates().at(-1)).toBe("Late: queued"));
      await settled();
      e.clock.advance(PROGRAM_ENDED_WAIT_MS - 1);
      await settled();
      expect(e.bot.at.given).toEqual(["First"]);
      e.clock.advance(1);
      await vi.waitFor(() => expect(e.fates().at(-1)).toBe("Late: finished"));
      expect(e.bot.at.given).toEqual(["First", ...waiting, "Late"]);
      expect(e.bot.at.steered).toEqual(["Extra"]);
    },
  );

  it("#6093: keeps its words and files, so sending it again sends the same", async () => {
    const e = await onItsWay();
    e.bot.at.program = "works";
    e.bot.at.ends(true);
    await vi.waitFor(() => expect(e.fates().at(-1)).toBe("Extra: other"));
    const { messages, turns } = e.now.record.snapshot(e.taskId);
    const failed = turns.at(-1)!;
    const kept = messages.find((message) => message.id === failed.messageId)!;
    const line = stoppedUnsaidLine("Codex", "Ada");
    expect(line).toBe(
      "Codex stopped before Clawtrate could tell whether Ada got this. Check what Ada did before you send it again.",
    );
    const said = { failureMessage: line, failureDetail: line };
    expect(failed).toMatchObject({ status: "failed", ...said, handed: true });
    expect(kept).toMatchObject({ text: "Extra", files: [{ name: "seeds.txt", size: 4 }] });
    const files = kept.files!.map((file) => file.id);
    e.now.send({ taskId: e.taskId, text: kept.text, files });
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.fates().at(-1)).toBe("Extra: finished"));
    expect(e.now.record.snapshot(e.taskId).messages.at(-1)).toMatchObject({
      text: "Extra",
      files: [{ name: "seeds.txt", size: 4 }],
    });
  });
});

describe("#6125: a message whose last try to reach the program was cut short", () => {
  const LAST_TRY = `UPDATE effects SET attempt_count = ${MAX_ATTEMPTS} WHERE kind = 'turn.steer'`;
  const NOT_GIVEN = "UPDATE messages SET handed_at = NULL WHERE text = 'Extra'";

  it("#6125: goes once in a run of its own when the engine was killed before it was given", async () => {
    const e = await onItsWay();
    const again = await e.startsAgain(true, `${LAST_TRY}; ${NOT_GIVEN};`);
    await vi.waitFor(() => expect(again.fates().slice(1)).toEqual([...WENT, "Extra: finished"]));
    expect(again.at.given).toEqual([...WAITING, "Extra"]);
    expect(again.at.steered).toEqual([]);
  });

  it("#6125: isn't given again, and says so, when the engine was killed after it was given", async () => {
    const e = await onItsWay();
    const again = await e.startsAgain(true, `${LAST_TRY};`);
    await vi.waitFor(() => expect(again.fates().slice(1)).toEqual([...WENT, "Extra: other"]));
    expect(again.at.given).toEqual(WAITING);
    const { turns, messages } = again.record.snapshot(e.taskId);
    const own = turns.find((turn) => turn.messageId === messages.at(-1)!.id);
    expect(own?.failureDetail).toContain("before it could tell whether Ada got this");
  });

  it("#6125: doesn't stay shown as in the run when what came of it can't be written for long", async () => {
    const e = await onItsWay([]);
    const { record } = e.now;
    const commit = record.commit.bind(record);
    let tries = 0;
    const full = vi.spyOn(record, "commit").mockImplementation((command) => {
      if (command.kind === "message.requeue" && (tries += 1) <= 3 * MAX_ATTEMPTS)
        throw new Error("disk full");
      return commit(command);
    });
    onTestFinished(() => full.mockRestore());
    e.bot.at.fails(new Error("no active turn to steer"));
    for (let i = 0; i < 3 * MAX_ATTEMPTS; i += 1) {
      await settled();
      expect(e.fates()).toEqual(["First: running", "Extra"]);
      e.clock.advance(RETRY_MAX_MS);
    }
    await vi.waitFor(() => expect(e.fates()).toEqual(["First: running", "Extra: queued"]));
    e.bot.at.program = "works";
    e.bot.at.finishes();
    await vi.waitFor(() => expect(e.fates()).toEqual(["First: finished", "Extra: finished"]));
    expect(e.bot.at.steered).toEqual(["Extra"]);
  });

  it("#6125: goes in a run of its own once there is room again on a disk that took no write at all", async () => {
    const e = await onItsWay([]);
    const exec = DatabaseSync.prototype.exec;
    let writes = false;
    const full = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      sql,
    ) {
      if (sql.startsWith("BEGIN")) writes = sql === "BEGIN IMMEDIATE";
      if (sql === "COMMIT" && writes) throw new Error("database or disk is full");
      return exec.call(this, sql);
    });
    onTestFinished(() => full.mockRestore());
    e.bot.at.fails(new Error("no active turn to steer"));
    await settled();
    e.clock.advance(ERROR_RETRY_MS);
    await settled();
    expect(e.fates()).toEqual(["First: running", "Extra"]);
    full.mockRestore();
    for (const wait of [ERROR_RETRY_MS, RETRY_BASE_MS]) {
      e.clock.advance(wait);
      await settled();
    }
    expect(e.fates()).toEqual(["First: running", "Extra: queued"]);
    e.bot.at.program = "works";
    e.bot.at.finishes();
    await vi.waitFor(() => expect(e.fates()).toEqual(["First: finished", "Extra: finished"]));
    expect(e.bot.at.steered).toEqual(["Extra"]);
  });
});
