// Which chats may be archived many at once: only one in which nothing was said for 30 days, and
// never one the person hasn't read, or that has anything running, asked or waiting, nor one they
// pinned, a bot's main one or one a check-in keeps its runs in.
import type { DatabaseSync } from "node:sqlite";

/** The most chats one command archives or restores, and one read of a routine's old runs lists. */
export const MAX_TASKS_AT_ONCE = 5000;

const QUIET_FOR = 30 * 24 * 60 * 60 * 1000;

/** The `:since` of `AT_REST` at `now`, by the engine's clock. */
export const quietSince = (now: number): number => now - QUIET_FOR;

/** Whether the joined `tasks` row is at rest, for SQL. Unread for anyone, it isn't. */
export const AT_REST = `tasks.archived_at IS NULL AND tasks.main = 0 AND tasks.pinned = 0
  AND tasks.unread = 0
  AND NOT EXISTS (SELECT 1 FROM unread_chats WHERE unread_chats.task_id = tasks.id)
  AND NOT EXISTS (SELECT 1 FROM turns
    WHERE turns.task_id = tasks.id AND turns.status IN ('queued', 'running'))
  AND NOT EXISTS (SELECT 1 FROM requests
    WHERE requests.task_id = tasks.id AND requests.status = 'open')
  AND NOT EXISTS (SELECT 1 FROM retries
    WHERE retries.task_id = tasks.id AND retries.state = 'scheduled')
  AND tasks.id NOT IN (SELECT task_id FROM check_ins
    WHERE task_id IS NOT NULL AND removed_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM messages
    WHERE messages.task_id = tasks.id AND messages.created_at >= :since)`;

/** Those of `taskIds` at rest at `now`, in the order given. */
export function atRest(db: DatabaseSync, taskIds: readonly string[], now: number): string[] {
  const rows = db
    .prepare(
      `SELECT tasks.id FROM json_each(:taskIds) AS given JOIN tasks ON tasks.id = given.value
       WHERE ${AT_REST} ORDER BY given.key`,
    )
    .all({ taskIds: JSON.stringify(taskIds), since: quietSince(now) });
  return rows.map((row) => String(row.id));
}
