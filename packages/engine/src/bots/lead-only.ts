// Undo restores a team's conversation. What was said while it was the lead's ordinary task
// stays out of the excerpts, even after the events expire or the team itself is purged.
import type { DatabaseSync } from "node:sqlite";
import { readMeta, writeMeta } from "../schema.ts";

const THROUGH = "team-lead-only-through";
const PREFIX = "team-lead-only:";

/**
 * At Undo, inside its write, and on opening a record an older engine may have written.
 * Undo reaches one hour, inside event retention. Never guess when the removal is missing.
 * Use sequence, not wall time. A single piece of a streamed reply counts.
 */
export function keepLeadOnly(db: DatabaseSync): void {
  const undos = db
    .prepare(
      `SELECT sequence, json_extract(payload_json,'$.teamId') AS team FROM events
     WHERE task_id IS NULL AND kind = 'botTeam.restored' AND sequence > ? ORDER BY sequence`,
    )
    .all(Number(readMeta(db, THROUGH) ?? 0));
  for (const undo of undos) {
    // task.origin belongs to the helper. Its payload names the chat that asked.
    // An older engine may already have purged the team but kept a helper's saved note.
    db.prepare(
      `WITH entries(chat,id) AS (
         SELECT CASE kind WHEN 'task.origin' THEN json_extract(payload_json,'$.taskId') ELSE task_id END,
           CASE kind WHEN 'task.origin' THEN task_id
             WHEN 'handoff.target' THEN json_extract(payload_json,'$.taskId')
             ELSE json_extract(payload_json,'$.messageId') END
         FROM events WHERE sequence < ?2 AND sequence > (
           SELECT max(sequence) FROM events WHERE task_id IS NULL AND sequence < ?2
             AND kind = 'botTeam.removed' AND json_extract(payload_json,'$.teamId') = ?1)
         AND (kind IN ('message.sent','bot.message','file.sent','task.origin')
           OR (kind = 'handoff.target' AND json_extract(payload_json,'$.targetEnd') = 'replied'))
       ), kept AS (
         SELECT chat,id FROM entries WHERE coalesce(
           (SELECT team_id FROM bot_team_chats WHERE task_id = chat),
           (SELECT json_extract(payload_json,'$.teamId') FROM events
             WHERE task_id = chat AND kind = 'botTeam.chat.opened')) = ?1
       )
       INSERT OR IGNORE INTO meta(key,value)
       SELECT '${PREFIX}' || chat || ':' || id, '1' FROM kept
       UNION SELECT '${PREFIX}' || chat || ':' || m.turn_id, '1' FROM kept k
         JOIN messages m ON m.id = k.id WHERE m.role = 'person' AND m.turn_id IS NOT NULL`,
    ).run(String(undo.team), Number(undo.sequence));
  }
  if (undos.length) writeMeta(db, THROUGH, Number(undos.at(-1)!.sequence));
}

export function forgetLeadOnly(db: DatabaseSync, chatId: string): void {
  db.prepare("DELETE FROM meta WHERE key >= ? AND key < ?").run(
    PREFIX + chatId + ":",
    PREFIX + chatId + ";",
  );
}

/**
 * ?1 is the chat. Look up only the candidate and its direct bindings by primary key.
 * A private request can finish after Undo, and a helper's return can start one more lead run.
 */
export const leadOnly = (id: string) => `(EXISTS (
  SELECT 1 FROM meta WHERE key >= '${PREFIX}' || ?1 || ':' AND key < '${PREFIX}' || ?1 || ';'
) AND EXISTS (
  SELECT 1 FROM (SELECT ${id} AS entry) e
  LEFT JOIN messages m ON m.id = e.entry
  LEFT JOIN turns run ON run.id = m.turn_id
  LEFT JOIN messages input ON input.id = run.message_id
  LEFT JOIN handoffs h ON h.task_id = coalesce(m.from_task, input.from_task, e.entry)
  LEFT JOIN turns source ON source.id = h.source_turn_id
  WHERE EXISTS (SELECT 1 FROM meta WHERE key IN (
    ${[
      "e.entry",
      "run.id",
      "run.message_id",
      "h.task_id",
      "h.source_message_id",
      "source.id",
      "source.message_id",
    ]
      .map((column) => `'${PREFIX}' || ?1 || ':' || ${column}`)
      .join(", ")}
  ))))`;
