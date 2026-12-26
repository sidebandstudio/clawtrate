import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import {
  ERROR_RETRY_MS,
  MAX_ATTEMPTS,
  reportCommandId,
  type Decider,
  type Effect,
  type EngineRecord,
} from "../src/index.ts";
import { NotWrittenError } from "../src/not-written.ts";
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

  it("#5906: runs again later, with no attempt counted, one that couldn't write what must be there first", async () => {
    const path = recordPath();
    const record = testRecord(path);
    let time = 3000;
    let calls = 0;
    const waits: { ms: number; go: () => void }[] = [];
    const worker = record.startWorker({
      now: () => time,
      wait: (ms) => new Promise<void>((go) => waits.push({ ms, go })),
      handlers: {
        "turn.start": async () => {
          if (++calls <= MAX_ATTEMPTS + 1) throw new NotWrittenError(new Error("disk said no"));
          return undefined;
        },
      },
    });
    sendMessage(record, withTask(record), "send-1", time);
    for (let n = 1; n <= MAX_ATTEMPTS + 1; n++) {
      await vi.waitFor(() => expect(waits).toHaveLength(n));
      expect(waits[n - 1]!.ms).toBe(ERROR_RETRY_MS);
      time += ERROR_RETRY_MS;
      waits[n - 1]!.go();
    }
    await worker.drain();
    expect(calls).toBe(MAX_ATTEMPTS + 2);
    expect(effectRows(path)).toMatchObject([
      { status: "succeeded", attempt_count: 1, last_error: null },
    ]);
    await worker.stop();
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
