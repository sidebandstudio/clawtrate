import { describe, expect, it } from "vitest";
import {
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
});
