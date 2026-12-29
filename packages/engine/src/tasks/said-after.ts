// Whether somebody said something in a chat, or to a bot, after a point in the record (#5911).
import type { DatabaseSync } from "node:sqlite";
import { headSequence, prunedThrough } from "../log.ts";

/** One chat, or every chat of a bot. */
export type SaidIn = { taskId: string } | { botId: string };

/**
 * Whether a message of a person or a bot came after `sequence` and is still there. Clawtrate's own
 * lines are nobody's. What a bot says in a run that still goes on is that run's, which the delete
 * stops: it counts once the run has ended, or a bot at work could never be deleted. A sequence the
 * record can't answer for, pruned past or not reached yet, counts as one with something after it.
 */
export function saidAfter(db: DatabaseSync, sequence: number, where: SaidIn): boolean {
  if (sequence < prunedThrough(db) || sequence > headSequence(db)) return true;
  const [column, id] =
    "taskId" in where ? ["tasks.id", where.taskId] : ["tasks.bot_id", where.botId];
  const row = db
    .prepare(
      `SELECT 1 FROM events
         JOIN tasks ON tasks.id = events.task_id
         JOIN messages ON messages.id = json_extract(events.payload_json, '$.messageId')
           AND messages.task_id = events.task_id
         LEFT JOIN turns ON turns.id = messages.turn_id
       WHERE events.sequence > ? AND ${column} = ?
         AND events.kind IN ('message.sent', 'bot.message', 'file.sent')
         AND messages.role <> 'system'
         AND NOT (messages.role = 'bot' AND COALESCE(turns.status, '') = 'running')
       LIMIT 1`,
    )
    .get(sequence, id);
  return row !== undefined;
}
