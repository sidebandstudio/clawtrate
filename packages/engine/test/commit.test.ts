import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { EVENT_RETENTION_MS } from "../src/index.ts";
import { createTask, recordPath, sendMessage, taskIdOf, testRecord } from "./helpers.ts";

const count = (path: string, table: string): number => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);
  } finally {
    db.close();
  }
};

describe("commit", () => {
  it("decides a command id once and returns the first result the second time", () => {
    const path = recordPath();
    const record = testRecord(path);
    const first = createTask(record);
    const again = createTask(record, "create-1", 5000);

    expect(first.committed).toBe(true);
    expect(again.committed).toBe(false);
    expect(again.receipt).toEqual(first.receipt);
    expect(again.events).toEqual(first.events);
    expect(count(path, "receipts")).toBe(1);
    expect(count(path, "events")).toBe(1);
    expect(count(path, "tasks")).toBe(1);
  });

  it("answers a repeat with the ids the command made after its events are pruned", () => {
    const record = testRecord();
    const first = createTask(record);
    expect(first.receipt.made).toEqual([taskIdOf(first)]);
    expect(record.prune(1000 + EVENT_RETENTION_MS + 1)).toBe(1);
    const again = createTask(record, "create-1", 5000);
    expect(again.events).toEqual([]);
    expect(again.receipt).toEqual(first.receipt);
  });

  it("writes nothing at all when a projector throws", () => {
    const path = recordPath();
    const record = testRecord(path, {
      projectors: {
        "message.sent"() {
          throw new Error("projector broke");
        },
      },
    });
    const taskId = taskIdOf(createTask(record));
    const heard: number[] = [];
    record.subscribe((event) => heard.push(event.sequence));

    expect(() => sendMessage(record, taskId, "send-1")).toThrow("projector broke");
    expect(count(path, "receipts")).toBe(1);
    expect(count(path, "events")).toBe(1);
    expect(count(path, "messages")).toBe(0);
    expect(count(path, "effects")).toBe(0);
    expect(heard).toEqual([]);
  });

  it("refuses a message to a task that does not exist, the same way each time", () => {
    const path = recordPath();
    const record = testRecord(path);
    const first = sendMessage(record, "no-such-task", "send-1");
    const again = sendMessage(record, "no-such-task", "send-1");

    expect(first.receipt).toMatchObject({ status: "refused", error: "That task does not exist." });
    expect(again).toEqual({ ...first, committed: false });
    expect(count(path, "events")).toBe(0);
    expect(count(path, "effects")).toBe(0);
  });

  it("tells subscribers each event after the commit, in order", () => {
    const record = testRecord();
    const heard: string[] = [];
    record.subscribe((event) => {
      heard.push(`${event.sequence} ${event.kind}`);
      // A commit from a listener is heard after the event in hand, never inside it.
      if (event.kind === "task.created") sendMessage(record, event.taskId ?? "", "send-1");
    });
    createTask(record);
    expect(heard).toEqual(["1 task.created", "2 message.sent"]);
    expect(record.snapshot("id-1").messages).toMatchObject([{ role: "person", text: "Hello" }]);
  });
});
