import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  EVENT_RETENTION_MS,
  FOLLOW_MAX_EVENTS,
  openRecord,
  RecordTooNewError,
  SCHEMA_VERSION,
} from "../src/index.ts";
import { startReplyCleanup } from "../src/log.ts";
import { manualClock } from "./socket.ts";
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

describe("old partial replies", () => {
  function reply() {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const taskId = taskIdOf(createTask(record));
    const clock = manualClock();
    let n = 0;
    const commit = (kind: string, payload: Record<string, unknown>, at = 3000) =>
      record.commit({ id: `command-${++n}`, kind, payload, at });
    const callId = commit("call.start", { taskId, speech: "local" }).receipt.made[0]!;
    commit("message.send", { taskId, text: "Hello", call: { id: callId } });
    const turnId = record.snapshot(taskId).turns[0]!.id;
    commit("turn.begin", { turnId });
    const piece = (messageId: string, whole = false, at = 3100) =>
      commit("turn.message", { turnId, messageId, text: `word ${n}`, whole }, at);
    const idle = () => db.exec("UPDATE effects SET status = 'succeeded'");
    return { record, db, taskId, turnId, clock, commit, piece, idle };
  }

  it("#7209: keeps a day's pieces, incomplete answers and the only copy of an interrupted reply", () => {
    const { record, db, taskId, turnId, clock, commit, piece, idle } = reply();
    const old = piece("saved", false, 3099);
    piece("saved");
    piece("saved", true);
    piece("interrupted", false, 3000);
    piece("missing", false, 3000);
    piece("missing", true);
    piece("different", false, 3000);
    piece("different", true);
    commit("turn.end", { turnId, status: "stopped" });
    // A stopped run makes its unfinished row whole. Another reply lacks a whole row.
    expect(record.snapshot(taskId).messages.find((m) => m.id === "interrupted")?.status).toBe(
      "whole",
    );
    db.exec("UPDATE messages SET status = 'streaming' WHERE id = 'missing'");
    db.exec("UPDATE messages SET text = 'changed' WHERE id = 'different'");
    idle();
    const before = record.eventsAfter(0);
    const stop = startReplyCleanup(db, { ...clock, now: () => EVENT_RETENTION_MS + 3100 });
    for (let i = 0; i < 20; i++) clock.advance(60_000);
    stop();
    expect(record.eventsAfter(0)).toEqual(
      before.filter((e) => e.sequence !== old.events[0]!.sequence),
    );
    expect(record.follow({ taskId, after: old.events[0]!.sequence }).mode).toBe("events");
  });

  it("#7209: pauses between batches and during work, and loses no receipt or cursor on interruption", () => {
    const { record, db, taskId, clock, piece, idle } = reply();
    const pieces = Array.from({ length: 72 }, () => piece("reply"));
    const other = taskIdOf(createTask(record, "other"));
    piece("reply", true);
    const last = pieces.at(-1)!.events[0]!.sequence;
    const before = record.snapshot(taskId);
    expect(before.messages[1]?.call?.id).toBe(before.calls[0]!.id);
    const receipts = () => db.prepare("SELECT * FROM receipts ORDER BY command_id").all();
    const all = receipts();
    const kept = () => record.eventsAfter(0).filter((e) => e.payload.status === "streaming").length;
    const stop = startReplyCleanup(db, clock);
    clock.advance(2 * EVENT_RETENTION_MS);
    expect(kept()).toBe(pieces.length);
    db.exec("UPDATE effects SET status = 'running'");
    clock.advance(60_000);
    expect(kept()).toBe(pieces.length);
    idle();
    let interrupted = 0;
    db.function("interruptWrite", () => ++interrupted);
    db.exec(`CREATE TEMP TRIGGER full BEFORE INSERT ON meta
      BEGIN SELECT interruptWrite(); SELECT RAISE(ABORT, 'cannot save cursor'); END`);
    for (let i = 0; i < 10 && !interrupted; i++) clock.advance(60_000);
    expect(interrupted).toBe(1);
    expect(kept()).toBe(pieces.length);
    expect(record.follow({ taskId, after: 0 }).mode).toBe("events");
    db.exec("DROP TRIGGER full");
    for (let i = 0; i < 100 && kept() === pieces.length; i++) clock.advance(60_000);
    const left = kept();
    expect(pieces.length - left).toBeGreaterThan(0);
    expect(pieces.length - left).toBeLessThanOrEqual(8);
    db.exec("UPDATE effects SET status = 'pending'");
    clock.advance(60_000);
    expect(kept()).toBe(left);
    stop();
    idle();
    clock.advance(EVENT_RETENTION_MS);
    expect(kept()).toBe(left);
    expect(record.follow({ taskId, after: last - 1 }).mode).toBe("snapshot");
    const restart = startReplyCleanup(db, clock);
    for (let i = 0; i < 100; i++) clock.advance(60_000);
    restart();
    expect(kept()).toBe(0);
    expect(record.follow({ taskId, after: last - 1 }).mode).toBe("snapshot");
    expect(record.follow({ taskId, after: last }).mode).toBe("events");
    expect(record.follow({ taskId: other, after: 0 }).mode).toBe("events");
    expect(record.snapshot(taskId)).toEqual(before);
    expect(record.view((state) => state.newsAfter(taskId, last))).toBe(true);
    const receipt = pieces[0]!.receipt;
    expect(
      record.commit({ id: receipt.commandId, kind: "turn.message", payload: {}, at: clock.now() }),
    ).toEqual({ committed: false, receipt, events: [] });
    expect(receipts()).toEqual(all);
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
