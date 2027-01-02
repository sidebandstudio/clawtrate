import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { claim, enqueueEffect, laneHeads, recoverRunning, settle } from "../src/effects.ts";
import { turnView } from "../src/turns/state.ts";
import {
  EngineClosingError,
  ERROR_RETRY_MS,
  MAX_ATTEMPTS,
  reportCommandId,
  type Decider,
  type Effect,
  type EngineRecord,
} from "../src/index.ts";
import { createTask, recordPath, sendMessage, taskIdOf, testRecord } from "./helpers.ts";

// What a turn reports: the bot's reply, as a command of its own.
const reply: Decider = (_state, command, newId) => ({
  events: [
    {
      kind: "message.sent",
      taskId: String(command.payload.taskId),
      payload: { messageId: newId(), role: "bot", text: "Hi", ordinal: 2 },
    },
  ],
  effects: [],
});

// An ordinary effect, one that does not die with the agent process.
const remember: Decider = (_state, command) => ({
  events: [],
  effects: [{ kind: "note.save", payload: command.payload }],
});

const withTask = (record: EngineRecord) => taskIdOf(createTask(record));

const raw = (path: string, sql: string) => {
  const db = new DatabaseSync(path);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
};

/** A trigger that makes the database refuse to set an effect's status to `status`. */
const refuseStatus = (path: string, status: string) =>
  raw(
    path,
    `CREATE TRIGGER refuse_${status} BEFORE UPDATE OF status ON effects
     WHEN NEW.status = '${status}' BEGIN SELECT RAISE(ABORT, 'disk said no'); END;`,
  );

/** A `wait` the test lets go of: `asked` resolves with the delay asked for. */
function heldWait() {
  let asked!: (ms: number) => void;
  let release!: () => void;
  const askedFor = new Promise<number>((resolve) => (asked = resolve));
  return {
    askedFor,
    release: () => release(),
    wait: (ms: number) => {
      asked(ms);
      return new Promise<void>((resolve) => (release = resolve));
    },
  };
}

const effectRows = (path: string) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT kind, status, attempt_count, last_error FROM effects").all();
  } finally {
    db.close();
  }
};

describe("effects", () => {
  it("#7207: the worker and recovery look only at open jobs and keep the first pending job per lane in queue order", () => {
    const path = recordPath();
    const record = testRecord(path);
    const a = taskIdOf(createTask(record, "first"));
    const b = taskIdOf(createTask(record, "second"));
    const db = new DatabaseSync(path);
    const prepare = vi.spyOn(db, "prepare");
    try {
      const add = (id: string, taskId: string) =>
        enqueueEffect(db, id, "first", { kind: "note.save", taskId, payload: {} }, 2000);
      add("done", a);
      claim(db, "done", 2001);
      settle(db, "done", "succeeded", 2002);
      add("active", b);
      claim(db, "active", 2003);
      add("z", a);
      add("a", b);
      add("later", a);

      prepare.mockClear();
      expect(laneHeads(db).map((job) => job.effectId)).toEqual(["z", "a"]);
      const turns = turnView(db);
      turns.unfinishedTurns();
      turns.givingAtStop();
      turns.waitingTurns({ id: "message", taskId: a, turnId: "turn" });
      recoverRunning(db, 2010);
      const queries = prepare.mock.calls
        .map(([sql]) => sql)
        .filter((sql) => /\beffects\b/.test(sql));
      expect(queries[0]).toContain("ORDER BY rowid");
      for (const sql of queries) {
        const plan = db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all()
          .map((row) => row.detail);
        expect(plan.join("\n"), sql).toContain("effects_unsettled");
      }
      expect(laneHeads(db).map((job) => job.effectId)).toEqual(["active", "z"]);
    } finally {
      prepare.mockRestore();
      db.close();
    }
  });

  it("run after their command commits and report back as a command, once", async () => {
    const record = testRecord(recordPath(), { deciders: { "turn.reply": reply } });
    const taskId = withTask(record);
    const seen: { messages: number; effect: Effect }[] = [];
    const worker = record.startWorker({
      now: () => 3000,
      handlers: {
        "turn.start": async (effect) => {
          seen.push({ messages: record.snapshot(taskId).messages.length, effect });
          return { kind: "turn.reply", payload: { taskId } };
        },
      },
    });
    sendMessage(record, taskId, "send-1");
    expect(seen).toEqual([]);
    await worker.drain();

    expect(seen).toHaveLength(1);
    expect(seen[0]?.messages).toBe(1);
    const effectId = seen[0]?.effect.effectId ?? "";
    expect(record.snapshot(taskId).messages.map((m) => m.role)).toEqual(["person", "bot"]);

    const repeated = record.commit({
      id: reportCommandId(effectId),
      kind: "turn.reply",
      payload: { taskId },
      at: 4000,
    });
    expect(repeated.committed).toBe(false);
    expect(record.snapshot(taskId).messages).toHaveLength(2);
    await worker.stop();
  });

  it("after a restart, cancels what died with the agent and runs the rest again", async () => {
    const path = recordPath();
    const before = testRecord(path, { deciders: { "note.remember": remember } });
    const taskId = withTask(before);
    let claimed!: () => void;
    const hung = new Promise<void>((resolve) => (claimed = resolve));
    before.startWorker({
      handlers: {
        "turn.start": () => (claimed(), new Promise(() => {})),
      },
    });
    sendMessage(before, taskId, "send-1");
    await hung;
    before.close();

    // The turn was running when the process ended.
    const ran: string[] = [];
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    const middle = testRecord(path, { deciders: { "note.remember": remember } });
    middle.startWorker({
      handlers: { "note.save": () => (held(), new Promise(() => {})) },
    });
    middle.commit({ id: "note-1", kind: "note.remember", payload: { n: 1 }, at: 3000 });
    await holding;
    middle.close();

    // The note was running when the process ended.
    const after = testRecord(path, { deciders: { "note.remember": remember } });
    const worker = after.startWorker({
      handlers: {
        "turn.start": async () => void ran.push("turn"),
        "note.save": async () => void ran.push("note"),
      },
    });
    await worker.drain();
    expect(ran).toEqual(["note"]);
    await worker.stop();
  });

  it("#7504: queued messages start in order when the reply ends after the clock moved back", async () => {
    const record = testRecord();
    const taskId = withTask(record);
    let now = 3_600_000;
    const starts: string[] = [];
    const waits: number[] = [];
    const worker = record.startWorker({
      now: () => now,
      wait: async (ms) => {
        waits.push(ms);
        now += ms;
      },
      handlers: {
        "turn.start": async (effect) => {
          starts.push(effect.commandId);
          if (starts.length === 1) {
            sendMessage(record, taskId, "second", now);
            sendMessage(record, taskId, "third", now);
            now -= 30 * 60_000;
          }
          return undefined;
        },
      },
    });
    sendMessage(record, taskId, "first", now);
    await worker.drain();
    await worker.stop();
    expect(starts).toEqual(["first", "second", "third"]);
    expect(waits).toEqual([]);
  });

  it("retries a failed handler later each time, then marks it failed", async () => {
    let clock = 3000;
    const attempts: number[] = [];
    const waits: number[] = [];
    const record = testRecord();
    const taskId = withTask(record);
    const worker = record.startWorker({
      now: () => clock,
      wait: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
      handlers: {
        "turn.start": async (effect) => {
          attempts.push(effect.attemptCount);
          throw new Error("no answer");
        },
      },
    });
    sendMessage(record, taskId, "send-1");
    await worker.drain();
    expect(attempts).toEqual([1, 2, 3].slice(0, MAX_ATTEMPTS));
    expect(waits).toEqual([1000, 2000]);
    await worker.stop();
  });

  it("marks failed, at a restart, an effect the process ended during each of its attempts", async () => {
    const path = recordPath();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const record = testRecord(path, { deciders: { "note.remember": remember } });
      let held!: () => void;
      const holding = new Promise<void>((resolve) => (held = resolve));
      record.startWorker({ handlers: { "note.save": () => (held(), new Promise(() => {})) } });
      record.commit({ id: "note-1", kind: "note.remember", payload: {}, at: 3000 });
      await holding;
      record.close();
    }
    const ran: string[] = [];
    const after = testRecord(path, { deciders: { "note.remember": remember } });
    const worker = after.startWorker({
      handlers: { "note.save": async () => void ran.push("note") },
    });
    await worker.drain();
    expect(ran).toEqual([]);
    expect(effectRows(path)).toMatchObject([{ status: "failed", attempt_count: MAX_ATTEMPTS }]);
    await worker.stop();
  });

  it("keeps a database error from a closed record as the worker's last error", async () => {
    const record = testRecord();
    const taskId = withTask(record);
    let claimed!: () => void;
    let finish!: () => void;
    const started = new Promise<void>((resolve) => (claimed = resolve));
    const worker = record.startWorker({
      handlers: {
        "turn.start": () => {
          claimed();
          return new Promise((resolve) => (finish = () => resolve(undefined)));
        },
      },
    });
    sendMessage(record, taskId, "send-1");
    await started;
    record.close();
    finish();
    await worker.stop();
    expect(String(worker.lastError)).toMatch(/not open/);
  });

  it("marks failed, and never runs again, an effect whose report is refused or throws", async () => {
    const path = recordPath();
    const record = testRecord(path, {
      deciders: { "turn.refuse": () => ({ refused: "Not now." }) },
    });
    const taskId = withTask(record);
    const reports = ["turn.unknown", "turn.refuse"];
    let calls = 0;
    const worker = record.startWorker({
      handlers: {
        "turn.start": async () => ({ kind: reports[calls++] ?? "", payload: { taskId } }),
      },
    });
    sendMessage(record, taskId, "send-1");
    sendMessage(record, taskId, "send-2");
    await worker.drain();
    expect(calls).toBe(2);
    expect(effectRows(path)).toEqual([
      expect.objectContaining({
        status: "failed",
        attempt_count: 1,
        last_error: "The report failed: No decider for turn.unknown",
      }),
      expect.objectContaining({
        status: "failed",
        attempt_count: 1,
        last_error: "The report was refused: Not now.",
      }),
    ]);
    await worker.stop();
  });

  it("keeps the real error of an earlier attempt when it marks an effect failed at a restart", async () => {
    const path = recordPath();
    let clock = 3000;
    const before = testRecord(path, { deciders: { "note.remember": remember } });
    let third!: () => void;
    const onThird = new Promise<void>((resolve) => (third = resolve));
    before.startWorker({
      now: () => clock,
      wait: async (ms) => void (clock += ms),
      handlers: {
        "note.save": async (effect) => {
          if (effect.attemptCount < MAX_ATTEMPTS) throw new Error("no answer");
          third();
          return new Promise(() => {});
        },
      },
    });
    before.commit({ id: "note-1", kind: "note.remember", payload: {}, at: 3000 });
    await onThird;
    before.close();

    const after = testRecord(path, { deciders: { "note.remember": remember } });
    const worker = after.startWorker({ handlers: {} });
    await worker.drain();
    expect(effectRows(path)).toMatchObject([{ status: "failed", last_error: "no answer" }]);
    await worker.stop();
  });

  it("tries again after a database error, with nothing new queued", async () => {
    const path = recordPath();
    const record = testRecord(path, { deciders: { "note.remember": remember } });
    record.commit({ id: "note-1", kind: "note.remember", payload: {}, at: 3000 });
    refuseStatus(path, "running");
    let ran!: () => void;
    const hasRun = new Promise<void>((resolve) => (ran = resolve));
    const held = heldWait();
    const worker = record.startWorker({
      wait: held.wait,
      handlers: { "note.save": async () => void ran() },
    });
    expect(await held.askedFor).toBe(ERROR_RETRY_MS);
    expect(String(worker.lastError)).toContain("disk said no");
    raw(path, "DROP TRIGGER refuse_running");
    held.release();
    await hasRun;
    await worker.stop();
  });

  it("writes a failed mark the database refused later, and never runs the handler again", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = withTask(record);
    refuseStatus(path, "failed");
    let calls = 0;
    const held = heldWait();
    const worker = record.startWorker({
      wait: held.wait,
      handlers: {
        "turn.start": async () => (calls++, { kind: "turn.unknown", payload: { taskId } }),
      },
    });
    sendMessage(record, taskId, "send-1");
    expect(await held.askedFor).toBe(ERROR_RETRY_MS);
    raw(path, "DROP TRIGGER refuse_failed");
    held.release();
    await worker.drain();
    expect(calls).toBe(1);
    expect(effectRows(path)).toMatchObject([
      { status: "failed", last_error: "The report failed: No decider for turn.unknown" },
    ]);
    await worker.stop();
  });

  const ODD = [
    [
      "an error whose message is an object",
      Object.assign(new Error(), { message: {} }),
      "[object Object]",
    ],
    ["an object with no prototype", Object.create(null) as object, "What was thrown has no text."],
  ] as const;
  it.each(
    ODD.flatMap(([what, thrown, text]) => [
      [what, "a handler", thrown, text, MAX_ATTEMPTS] as const,
      [what, "a report", thrown, `The report failed: ${text}`, 1] as const,
    ]),
  )(
    "#6125: writes that an effect failed, and runs the others, when %s is thrown by %s",
    async (_what, by, thrown, text, tries) => {
      const path = recordPath();
      let clock = 3000;
      const throws = () => {
        throw thrown;
      };
      const record = testRecord(path, {
        deciders: { "note.remember": remember, "note.odd": throws },
      });
      let calls = 0;
      const worker = record.startWorker({
        now: () => clock,
        wait: async (ms) => void (clock += ms),
        handlers: {
          "note.save": async ({ payload }) => {
            if (payload.odd !== true) return undefined;
            calls += 1;
            return by === "a report" ? { kind: "note.odd", payload: {} } : throws();
          },
        },
      });
      record.commit({ id: "note-1", kind: "note.remember", payload: { odd: true }, at: 3000 });
      await worker.drain();
      record.commit({ id: "note-2", kind: "note.remember", payload: {}, at: 3000 });
      await worker.drain();
      expect(calls).toBe(tries);
      expect(effectRows(path)).toMatchObject([
        { status: "failed", attempt_count: tries, last_error: text },
        { status: "succeeded" },
      ]);
      await worker.stop();
    },
  );

  it("#6125: puts work back, with no try counted, when the engine closes under it, and the next start does it", async () => {
    const path = recordPath();
    const record = testRecord(path, { deciders: { "note.remember": remember } });
    let stopping: Promise<void> | undefined;
    const worker = record.startWorker({
      handlers: {
        "note.save": async () => {
          stopping = worker.stop();
          throw new EngineClosingError();
        },
      },
    });
    record.commit({ id: "note-1", kind: "note.remember", payload: {}, at: 3000 });
    await worker.drain();
    await stopping;
    expect(effectRows(path)).toMatchObject([
      { status: "pending", attempt_count: 0, last_error: null },
    ]);
    record.close();

    const after = testRecord(path, { deciders: { "note.remember": remember } });
    const next = after.startWorker({ handlers: { "note.save": async () => undefined } });
    await next.drain();
    expect(effectRows(path)).toMatchObject([{ status: "succeeded", attempt_count: 1 }]);
    await next.stop();
  });

  it("never loses a wake, whatever microtask a command lands in", async () => {
    // Each instant from the worker's start, and from a handler's end, up to the round going idle.
    for (let ticks = 0; ticks < 12; ticks++) {
      const record = testRecord();
      const taskId = withTask(record);
      const ran: (() => void)[] = [];
      const runs = [0, 1].map(() => new Promise<void>((resolve) => ran.push(resolve)));
      let calls = 0;
      const worker = record.startWorker({
        handlers: { "turn.start": async () => void ran[calls++]?.() },
      });
      for (let tick = 0; tick < ticks; tick++) await Promise.resolve();
      sendMessage(record, taskId, "send-1");
      await runs[0];
      for (let tick = 0; tick < ticks; tick++) await Promise.resolve();
      sendMessage(record, taskId, "send-2");
      await runs[1];
      await worker.stop();
    }
  });
});
