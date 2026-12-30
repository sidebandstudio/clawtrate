// One offer per engine. Keep the creation sequence rather than a bot name or id that a
// replacement can reuse. A deleted message can never move the offer to a later answer.
import type { DatabaseSync } from "node:sqlite";
import { writeMeta } from "../schema.ts";
import { stmt } from "../statements.ts";
import type { StoredEvent } from "../types.ts";

const KEY = "first-suggestions";
type Offer = {
  bot: number;
  sent: number;
  answer?: { taskId: string; messageId: string };
};

function offer(db: DatabaseSync): Offer | undefined {
  const row = stmt(db, "SELECT value FROM meta WHERE key = ?").get(KEY);
  return row && row.value !== "done" ? (JSON.parse(String(row.value)) as Offer) : undefined;
}

/** Only a new first bot. An upgrade, import or a replacement starts nothing. */
export function firstBot(db: DatabaseSync, sequence: number) {
  db.prepare(`INSERT OR IGNORE INTO meta (key, value)
    SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM purged_picture_revs)`).run(
    KEY,
    JSON.stringify({ bot: sequence, sent: 0 }),
  );
}

export function dismissSuggestions(db: DatabaseSync) {
  writeMeta(db, KEY, "done");
}

export function countSend(db: DatabaseSync, { payload }: StoredEvent) {
  if (payload.role !== "person" || !payload.byClient || payload.answers || payload.again) return;
  const current = offer(db);
  if (!current) return;
  if (++current.sent >= 3) dismissSuggestions(db);
  else writeMeta(db, KEY, JSON.stringify(current));
}

export function firstAnswer(db: DatabaseSync, { taskId, payload }: StoredEvent) {
  if (taskId === null || payload.status !== "finished") return;
  const current = offer(db);
  if (!current || current.answer || !current.sent) return;
  // The final words of a successful run started by a person, never a progress note,
  // a routine, a message from another bot or an answer still being streamed.
  const row = db
    .prepare(`SELECT reply.id FROM turns
    JOIN tasks ON tasks.id = turns.task_id
    JOIN bots ON bots.id = tasks.bot_id
    JOIN messages AS question ON question.id = turns.message_id
    JOIN messages AS reply ON reply.task_id = tasks.id AND reply.turn_id = turns.id
    WHERE turns.id = ? AND tasks.id = ? AND bots.bot_sequence = ?
      AND question.by_client = 1 AND question.role = 'person' AND question.via IS NULL
      AND reply.role = 'bot' AND reply.status = 'whole' AND reply.progress IS NOT 1
      AND trim(reply.text) <> '' ORDER BY reply.ordinal DESC LIMIT 1`)
    .get(String(payload.turnId), taskId, current.bot);
  if (!row) return;
  current.answer = { taskId, messageId: String(row.id) };
  writeMeta(db, KEY, JSON.stringify(current));
}

export function firstSuggestions(db: DatabaseSync) {
  return offer(db)?.answer;
}
