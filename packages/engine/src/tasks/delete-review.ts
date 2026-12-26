// What a destructive confirmation covers, read again in the write that acts on it.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "../statements.ts";

/**
 * Only the tail of the conversation and the work still in it. A running turn already stands
 * for the reply it is writing. When its first word adds a row, keep counting the message just
 * before it. A later message from anyone counts in its own right.
 */
export function chatRevision(
  db: DatabaseSync,
  taskId: string,
  archivedAt: number | null,
  waiting: ReadonlySet<string>,
): string {
  const [last, previous] = stmt(
    db,
    `SELECT id, status, turn_id FROM messages
     WHERE task_id = ? ORDER BY ordinal DESC LIMIT 2`,
  ).all(taskId);
  const active = stmt(
    db,
    `SELECT id, status FROM turns WHERE task_id = ? AND status IN ('queued', 'running')
     ORDER BY rowid`,
  ).all(taskId);
  const writing =
    last?.status === "streaming" &&
    active.some((turn) => turn.status === "running" && turn.id === last.turn_id);
  // A retry can run to completion on an existing message. Take the last id in each range of
  // turns_by_task, so that even a run that came and went without a reply counts.
  const ended = stmt(
    db,
    "SELECT id FROM turns WHERE task_id = ? AND status = ? ORDER BY rowid DESC LIMIT 1",
  );
  const latest = ["finished", "failed", "stopped"].map((status) => ended.get(taskId, status)?.id);
  const open = stmt(
    db,
    "SELECT turn_id, id FROM requests WHERE task_id = ? AND status = 'open' ORDER BY rowid",
  ).all(taskId);
  const scheduled = stmt(
    db,
    "SELECT turn_id, message_id FROM retries WHERE task_id = ? AND state = 'scheduled' ORDER BY rowid",
  ).all(taskId);
  const facts = [
    taskId,
    archivedAt,
    (writing ? previous : last)?.id,
    [...waiting].sort(),
    active,
    latest,
    open,
    scheduled,
  ];
  return createHash("sha256").update(JSON.stringify(facts)).digest("hex");
}
