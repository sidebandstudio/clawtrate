// A message a client sent keeps the id of the command that sent it, on every read and through a
// restart; a record from before takes it from the event log or, past pruning, from the receipts.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { EngineRecord } from "../src/index.ts";
import {
  BEFORE_MESSAGE_COMMAND,
  createTask,
  recordPath,
  sendMessage,
  taskIdOf,
  testRecord,
} from "./helpers.ts";

/** The task's messages as `[id, commandId]`, from each read that builds them. */
function reads(record: EngineRecord, taskId: string) {
  const pairs = (messages: readonly { id: string; commandId: string | null }[]) =>
    messages.map((message) => [message.id, message.commandId]);
  const snapshot = record.snapshot(taskId).messages;
  const last = snapshot.at(-1)?.id ?? "";
  const history = record.readers()["task.history"]!({ taskId, before: last, limit: 50 });
  if (history === undefined || !("value" in history)) throw new Error(JSON.stringify(history));
  return {
    snapshot: pairs(snapshot),
    one: pairs(snapshot.map((each) => record.view((state) => state.message(each.id))!)),
    all: pairs(record.view((state) => state.messages(taskId))),
    earlier: pairs(
      (history.value as { messages: { id: string; commandId: string | null }[] }).messages,
    ),
  };
}

const messageIdOf = (result: ReturnType<typeof sendMessage>) =>
  String(result.events.find((event) => event.kind === "message.sent")?.payload.messageId);

describe("a message's command", () => {
  it("is the client's send's, on every read, and stays through a restart", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    const first = messageIdOf(sendMessage(record, taskId, "send-1"));
    const second = messageIdOf(sendMessage(record, taskId, "send-2", 3000));
    const expected = {
      snapshot: [
        [first, "send-1"],
        [second, "send-2"],
      ],
      one: [
        [first, "send-1"],
        [second, "send-2"],
      ],
      all: [
        [first, "send-1"],
        [second, "send-2"],
      ],
      earlier: [[first, "send-1"]],
    };
    expect(reads(record, taskId)).toEqual(expected);
    record.close();

    const reopened = testRecord(path);
    expect(reads(reopened, taskId)).toEqual(expected);
  });

  it("of a send retried under the same id is that id, on its one message", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const sent = sendMessage(record, taskId, "send-1");
    const again = sendMessage(record, taskId, "send-1");
    expect(again.committed).toBe(false);
    const messageId = messageIdOf(sent);
    expect(messageIdOf(again)).toBe(messageId);
    expect(record.snapshot(taskId).messages.map((each) => [each.id, each.commandId])).toEqual([
      [messageId, "send-1"],
    ]);
    expect(record.view((state) => state.message(messageId))?.commandId).toBe("send-1");
  });
});

describe("migration 31", () => {
  it("takes a client's message's command from its event, then its receipt, and leaves the rest null", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    const logged = messageIdOf(sendMessage(record, taskId, "send-1"));
    const pruned = messageIdOf(sendMessage(record, taskId, "send-2", 3000));
    const lost = messageIdOf(sendMessage(record, taskId, "send-3", 4000));
    const notClient = messageIdOf(sendMessage(record, taskId, "send-4", 5000));
    record.close();

    const db = new DatabaseSync(path);
    db.exec(BEFORE_MESSAGE_COMMAND);
    db.prepare("UPDATE meta SET value = '30' WHERE key = 'schema_version'").run();
    const pruneEvent = (messageId: string) =>
      db
        .prepare(
          `DELETE FROM events WHERE kind = 'message.sent'
             AND json_extract(payload_json, '$.messageId') = ?`,
        )
        .run(messageId);
    // Its event pruned: the receipt still names the message among the ids its command made.
    pruneEvent(pruned);
    // Its event pruned and its receipt naming nothing, as one from before made ids were kept.
    pruneEvent(lost);
    db.prepare("UPDATE receipts SET made_json = '[]' WHERE command_id = 'send-3'").run();
    // A person's message no client sent.
    db.prepare("UPDATE messages SET by_client = 0 WHERE id = ?").run(notClient);
    db.close();

    const after = testRecord(path);
    expect(after.snapshot(taskId).messages.map((each) => [each.id, each.commandId])).toEqual([
      [logged, "send-1"],
      [pruned, "send-2"],
      [lost, null],
      [notClient, null],
    ]);
  });
});
