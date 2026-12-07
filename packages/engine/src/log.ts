import type { DatabaseSync } from "node:sqlite";
import { readMeta, writeMeta } from "./schema.ts";
import { stateView } from "./state.ts";
import { itemsOf, requestsOf, turnsOf } from "./turns/state.ts";
import type { FollowCursor, FollowResult, Snapshot, StoredEvent } from "./types.ts";

/** A follower this far behind gets a snapshot instead of the events. */
export const FOLLOW_MAX_EVENTS = 128;
export const FOLLOW_MAX_BYTES = 1024 * 1024;
/** Events are kept at least this long. */
export const EVENT_RETENTION_MS = 24 * 60 * 60 * 1000;

const PRUNED_THROUGH = "events_pruned_through";

export const toEvent = (row: Record<string, unknown>): StoredEvent => ({
  sequence: Number(row.sequence),
  eventId: String(row.event_id),
  commandId: String(row.command_id),
  taskId: row.task_id === null ? null : String(row.task_id),
  kind: String(row.kind),
  occurredAt: Number(row.occurred_at),
  payload: JSON.parse(String(row.payload_json)) as StoredEvent["payload"],
});

/** The last sequence ever given out, including events since pruned. */
export function headSequence(db: DatabaseSync): number {
  const row = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'events'").get();
  return row === undefined ? 0 : Number(row.seq);
}

export function eventsOfCommand(db: DatabaseSync, commandId: string): StoredEvent[] {
  return db
    .prepare("SELECT * FROM events WHERE command_id = ? ORDER BY sequence")
    .all(commandId)
    .map(toEvent);
}

export function eventsAfter(
  db: DatabaseSync,
  sequence: number,
  options: { taskId?: string } = {},
): StoredEvent[] {
  const rows =
    options.taskId === undefined
      ? db.prepare("SELECT * FROM events WHERE sequence > ? ORDER BY sequence").all(sequence)
      : db
          .prepare("SELECT * FROM events WHERE sequence > ? AND task_id = ? ORDER BY sequence")
          .all(sequence, options.taskId);
  return rows.map(toEvent);
}

export function snapshot(db: DatabaseSync, taskId: string): Snapshot {
  const view = stateView(db);
  return {
    sequence: headSequence(db),
    task: view.task(taskId),
    messages: view.messages(taskId),
    turns: turnsOf(db, taskId),
    items: itemsOf(db, taskId),
    requests: requestsOf(db, taskId),
  };
}

/** The events since the cursor when they are few and still kept, else a snapshot. */
export function follow(db: DatabaseSync, cursor: FollowCursor): FollowResult {
  const prunedThrough = Number(readMeta(db, PRUNED_THROUGH) ?? 0);
  if (cursor.after < prunedThrough || cursor.after > headSequence(db)) {
    return { mode: "snapshot", snapshot: snapshot(db, cursor.taskId) };
  }
  const gap = db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(length(CAST(payload_json AS BLOB))), 0) AS bytes
       FROM events WHERE sequence > ? AND task_id = ?`,
    )
    .get(cursor.after, cursor.taskId);
  if (Number(gap?.count) > FOLLOW_MAX_EVENTS || Number(gap?.bytes) > FOLLOW_MAX_BYTES) {
    return { mode: "snapshot", snapshot: snapshot(db, cursor.taskId) };
  }
  return { mode: "events", events: eventsAfter(db, cursor.after, { taskId: cursor.taskId }) };
}

/**
 * Deletes the oldest events up to the first one that must stay: one newer than the retention, or
 * one a task row does not reflect yet. Only a run of the oldest is deleted, so a follower whose
 * cursor is at or past the mark never misses an event. Returns how many were deleted.
 */
export function prune(db: DatabaseSync, now: number): number {
  const keep = db
    .prepare(
      `SELECT MIN(sequence) AS sequence FROM events AS event
       WHERE event.occurred_at >= ?
          OR EXISTS (SELECT 1 FROM tasks
                     WHERE tasks.id = event.task_id AND tasks.last_sequence < event.sequence)`,
    )
    .get(now - EVENT_RETENTION_MS);
  const through =
    keep?.sequence === null || keep === undefined ? headSequence(db) : Number(keep.sequence) - 1;
  if (through <= Number(readMeta(db, PRUNED_THROUGH) ?? 0)) return 0;
  writeMeta(db, PRUNED_THROUGH, through);
  return Number(db.prepare("DELETE FROM events WHERE sequence <= ?").run(through).changes);
}
