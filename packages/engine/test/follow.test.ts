import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  EVENT_RETENTION_MS,
  FOLLOW_MAX_EVENTS,
  openRecord,
  RecordTooNewError,
  SCHEMA_VERSION,
} from "../src/index.ts";
import { createTask, recordPath, sendMessage, taskIdOf, testRecord } from "./helpers.ts";

const raw = (path: string, sql: string) => {
  const db = new DatabaseSync(path);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
};

describe("follow", () => {
  it("gives the events for a small gap", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    for (const id of ["a", "b", "c"]) sendMessage(record, taskId, id);
    const result = record.follow({ taskId, after: 1 });
    expect(result.mode === "events" && result.events.map((e) => e.sequence)).toEqual([2, 3, 4]);
  });

  it("gives a snapshot, with the sequence it is true at, for a gap too long or too large", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    for (let n = 0; n <= FOLLOW_MAX_EVENTS; n++) sendMessage(record, taskId, `send-${n}`);
    const long = record.follow({ taskId, after: 1 });
    expect(long.mode === "snapshot" && long.snapshot.sequence).toBe(FOLLOW_MAX_EVENTS + 2);
    expect(long.mode === "snapshot" && long.snapshot.messages).toHaveLength(FOLLOW_MAX_EVENTS + 1);

    const payload = { taskId, text: "x".repeat(1024 * 1024 + 1) };
    record.commit({ id: "big", kind: "message.send", payload, at: 3000 });
    const head = FOLLOW_MAX_EVENTS + 3;
    expect(record.follow({ taskId, after: head - 1 }).mode).toBe("snapshot");
    expect(record.follow({ taskId, after: head }).mode).toBe("events");
  });
});

describe("prune", () => {
  it("removes old events, keeps recent ones and what a state row still needs", () => {
    const path = recordPath();
    const record = testRecord(path);
    const day = EVENT_RETENTION_MS;
    const taskId = taskIdOf(createTask(record, "create-1", 1000)); // 1
    sendMessage(record, taskId, "send-1", 1000); // 2
    const other = taskIdOf(createTask(record, "create-2", 1000)); // 3
    sendMessage(record, other, "send-2", 1000); // 4
    sendMessage(record, taskId, "send-3", 1000); // 5
    sendMessage(record, taskId, "send-4", 1000 + day); // 6
    // As if the other task's row had not yet taken in its message.
    raw(path, `UPDATE tasks SET last_sequence = 3 WHERE id = '${other}'`);

    expect(record.prune(1000 + day + 1)).toBe(3);
    expect(record.eventsAfter(0).map((e) => e.sequence)).toEqual([4, 5, 6]);
    expect(record.follow({ taskId, after: 2 }).mode).toBe("snapshot");
    expect(record.follow({ taskId, after: 3 }).mode).toBe("events");
    expect(record.snapshot(taskId).messages.map((m) => m.ordinal)).toEqual([1, 2, 3]);

    raw(path, `UPDATE tasks SET last_sequence = 4 WHERE id = '${other}'`);
    expect(record.prune(1000 + day + 1)).toBe(2);
    expect(record.eventsAfter(0).map((e) => e.sequence)).toEqual([6]);
    // Receipts stay, so a command already decided is still not decided again.
    expect(sendMessage(record, taskId, "send-1", 9000).committed).toBe(false);
  });

  it("refuses a database written by a newer schema and leaves it as it was", () => {
    const path = recordPath();
    testRecord(path).close();
    const newer = SCHEMA_VERSION + 1;
    raw(path, `UPDATE meta SET value = '${newer}' WHERE key = 'schema_version'`);
    expect(() => openRecord(path)).toThrow(RecordTooNewError);
    const db = new DatabaseSync(path, { readOnly: true });
    expect(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value).toBe(
      String(newer),
    );
    db.close();
  });
});
