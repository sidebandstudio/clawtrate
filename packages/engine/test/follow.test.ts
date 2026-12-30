import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  EVENT_RETENTION_MS,
  FOLLOW_MAX_EVENTS,
  openRecord,
  RecordTooNewError,
  SCHEMA_VERSION,
} from "../src/index.ts";
import { saidAfter } from "../src/tasks/said-after.ts";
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

  it("#5058: a commit and a snapshot prepare no more queries in a chat with many open cards", () => {
    const record = testRecord();
    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    onTestFinished(() => prepare.mockRestore());
    const taskId = taskIdOf(createTask(record));
    sendMessage(record, taskId, "send");
    const turnId = record.snapshot(taskId).turns[0]!.id;
    let at = 3000;
    const commit = (kind: string, payload: Record<string, unknown>) =>
      record.commit({ id: `${kind}-${++at}`, kind, payload: { turnId, ...payload }, at });
    commit("turn.begin", {});
    const card = { kind: "approval", prompt: "Run it?", options: [], status: "open" };
    const prepared = (cards: number) => {
      const open = () => record.snapshot(taskId, 100).requests.length;
      for (let n = open(); n < cards; n++)
        commit("turn.request", { requestId: `card-${at}`, ...card });
      commit("turn.message", { messageId: "reply", text: `${at}`, whole: false });
      prepare.mockClear();
      commit("turn.message", { messageId: "reply", text: `${at}`, whole: false });
      expect(open()).toBe(cards);
      return prepare.mock.calls.map(([sql]) => sql);
    };
    const one = prepared(1);
    expect(one.length).toBeGreaterThan(0);
    expect(prepared(20)).toEqual(one);
    // The largest, a turn's own, was prepared before.
    expect(one.filter((sql) => sql.includes("AS handoffs_json"))).toEqual([]);
  });
});

describe("prune", () => {
  it("#8298: thinning resumes after a restart and leaves other events, recent pieces and receipts intact", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    sendMessage(record, taskId, "send");
    const turnId = record.snapshot(taskId).turns[0]!.id;
    record.commit({ id: "begin", kind: "turn.begin", payload: { turnId }, at: 2001 });
    for (const detail of ["Looking", "Looking around"]) {
      const payload = {
        turnId,
        itemId: "thought",
        kind: "thinking",
        title: "Thinking",
        status: "running",
        detail,
      };
      record.commit({ id: detail, kind: "turn.item", payload, at: 2001 });
    }
    const piece = (n: number, at = 2002) => ({
      id: "piece-" + n,
      kind: "turn.message",
      at,
      payload: { turnId, messageId: "reply", text: "x".repeat(n), whole: n === 152 },
    });
    const first = record.commit(piece(1));
    for (let n = 2; n <= 150; n++) record.commit(piece(n));
    record.commit(piece(151, 2003));
    record.commit(piece(152, 2004));
    const before = record.eventsAfter(0);
    const now = EVENT_RETENTION_MS + 2003;
    expect(record.thin(now)).toBe(true);
    const left = record.eventsAfter(0);
    expect(left.length).toBeLessThan(before.length);
    expect(left.some((e) => e.occurredAt === 2002)).toBe(true);
    record.close();

    const again = openRecord(path);
    onTestFinished(() => again.close());
    expect(again.eventsAfter(0)).toEqual(left);
    let count = left.length;
    while (again.thin(now)) {
      const remaining = again.eventsAfter(0).length;
      expect(remaining).toBeLessThan(count);
      count = remaining;
    }
    expect(again.eventsAfter(0)).toEqual(before.filter((event) => event.occurredAt !== 2002));
    expect(again.commit(piece(1))).toMatchObject({
      committed: false,
      receipt: first.receipt,
      events: [],
    });
    const last = before.at(-3)!.sequence;
    expect(again.follow({ taskId, after: last - 1 }).mode).toBe("snapshot");
    expect(again.follow({ taskId, after: last })).toEqual({
      mode: "events",
      events: before.slice(-2),
    });
    expect(
      again.readers()["checkins.joined"]!({ botId: "bot-1", after: { at: 1, id: "a" }, since: 1 }),
    ).toMatchObject({ value: { joined: [] } });
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    expect(saidAfter(db, 1, { botId: "another" })).toBe(false);
  });

  it("#8298: a crash leaves the last words of an unfinished reply and their unread and delete guards", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    sendMessage(record, taskId, "send");
    const turnId = record.snapshot(taskId).turns[0]!.id;
    record.commit({ id: "begin", kind: "turn.begin", payload: { turnId }, at: 2001 });
    const seen = record.sequence;
    for (const text of ["One", "One more"]) {
      const payload = { turnId, messageId: "reply", text, whole: false };
      record.commit({ id: text, kind: "turn.message", payload, at: 2002 });
    }
    record.close();
    const again = openRecord(path);
    onTestFinished(() => again.close());
    again.commit({ id: "recover", kind: "turns.recover", payload: {}, at: 3000 });
    expect(again.thin(EVENT_RETENTION_MS + 3001)).toBe(true);
    expect(again.eventsAfter(seen).filter((e) => e.kind === "bot.message")).toHaveLength(1);
    expect(again.snapshot(taskId).messages.at(-1)).toMatchObject({
      text: "One more",
      status: "whole",
    });
    expect(again.view((state) => state.newsAfter(taskId, seen))).toBe(true);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    expect(saidAfter(db, seen, { taskId })).toBe(true);
    expect(saidAfter(db, seen, { botId: "another" })).toBe(false);
  });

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
