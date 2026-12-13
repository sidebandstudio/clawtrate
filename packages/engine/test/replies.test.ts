import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import type { EngineRecord } from "../src/index.ts";
import { NOT_IN_TASK } from "../src/turns/commands.ts";
import { REPLY_PREVIEW_CHARS } from "../src/wire/frames.ts";
import {
  BEFORE_REPLIES,
  createTask,
  recordPath,
  sendMessage,
  taskIdOf,
  testRecord,
} from "./helpers.ts";

let n = 0;
const run = (record: EngineRecord, kind: string, payload: Record<string, unknown>) =>
  record.commit({ id: `run-${++n}`, kind, payload, at: 3000 });

const reply = (record: EngineRecord, taskId: string, replyTo: unknown, text = "Why?") =>
  run(record, "message.send", { taskId, text, replyTo });

/** A task with the person's message and the bot's whole answer to it, its turn still running. */
function answered(record: EngineRecord, answer = "Done", canSteer = false) {
  const taskId = taskIdOf(createTask(record));
  const sent = sendMessage(record, taskId, "send-1").events[0]?.payload;
  const turnId = String(sent?.startsTurn);
  run(record, "turn.begin", { turnId, canSteer });
  run(record, "turn.message", { turnId, messageId: "answer-1", text: answer, whole: true });
  return { taskId, turnId, asked: String(sent?.messageId), answer: "answer-1" };
}

describe("a reply in a thread", () => {
  it("keeps the message it answers, its words and who wrote it, in the event, the snapshot and history", () => {
    const record = testRecord();
    const { taskId, turnId, asked, answer } = answered(record);
    run(record, "turn.end", { turnId, status: "finished" });
    const toAnswer = { messageId: answer, text: "Done", from: "Bot" };
    expect(reply(record, taskId, answer).events[0]).toMatchObject({
      kind: "message.sent",
      payload: { replyTo: toAnswer },
    });
    // The person's own message is written by no bot.
    reply(record, taskId, asked, "And this?");
    const messages = () => record.snapshot(taskId).messages;
    expect(messages().map((message) => message.replyTo)).toEqual([
      undefined,
      undefined,
      toAnswer,
      { messageId: asked, text: "Hello", from: null },
    ]);
    const history = record.readers()["task.history"]?.({ taskId, before: messages()[3]!.id });
    expect(history).toMatchObject({ value: { messages: [{}, {}, { replyTo: toAnswer }] } });
  });

  it("keeps it on a reply steered into the running turn, and cuts the words it keeps", () => {
    const record = testRecord();
    const long = "word ".repeat(REPLY_PREVIEW_CHARS);
    const { taskId, answer } = answered(record, long, true);
    const [sent] = reply(record, taskId, answer).events;
    expect(sent?.payload.status).toBe("steered");
    const kept = record.snapshot(taskId).messages.at(-1)?.replyTo;
    expect(kept?.text).toHaveLength(REPLY_PREVIEW_CHARS);
    expect(long.startsWith(kept!.text)).toBe(true);
  });

  it("is refused, and nothing is written, for a message of another task, one that does not exist or no id", () => {
    const record = testRecord();
    const { taskId } = answered(record);
    const other = taskIdOf(createTask(record, "create-2"));
    const elsewhere = String(sendMessage(record, other, "send-2").events[0]?.payload.messageId);
    for (const replyTo of [elsewhere, "nope", 7, null]) {
      const refused = reply(record, taskId, replyTo);
      expect(refused.receipt.error, String(replyTo)).toBe(NOT_IN_TASK);
      expect(refused.events).toEqual([]);
    }
    expect(record.snapshot(taskId).messages).toHaveLength(2);
  });
});

describe("migration 40", () => {
  it("adds the replies' references: a message sent before answers none, and one sent after keeps its own", () => {
    const path = recordPath();
    const before = testRecord(path);
    const { taskId, turnId, answer } = answered(before);
    run(before, "turn.end", { turnId, status: "finished" });
    before.close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_REPLIES} UPDATE meta SET value = '39' WHERE key = 'schema_version';`);
    db.close();
    const after = testRecord(path);
    expect(after.snapshot(taskId).messages.map((message) => message.replyTo)).toEqual([
      undefined,
      undefined,
    ]);
    reply(after, taskId, answer);
    expect(after.snapshot(taskId).messages.at(-1)?.replyTo).toEqual({
      messageId: answer,
      text: "Done",
      from: "Bot",
    });
    const raw = new DatabaseSync(path);
    onTestFinished(() => raw.close());
    expect(raw.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()).toEqual({
      value: "40",
    });
  });
});
