// The chats brought over that a home held before it kept to the rule of what a bot goes on from
// (`broughtFrom`), that somebody had gone on with, and that aren't known to be the person's alone.
// Each begins a new conversation once, with its next message. That one is handed what the person
// wrote in the chat and nothing its bot had said up to there, which the bot can read (`read_task`).
import type { DatabaseSync } from "node:sqlite";
import { readMeta, transaction, writeMeta } from "../schema.ts";
import { PERSONS } from "./record.ts";

export const ANEW_LEFT_LINE =
  "A chat brought over could not begin a new conversation; the engine tries again at its next start.";

/** The meta key of those chats, by their tasks' ids: the last message before the new conversation. */
const BEGUN_ANEW = "begun_anew";
type Begun = Record<string, number>;

/**
 * Where its lines say that the bot was given nothing of what came over, there is nothing to begin.
 * An imported chat's own task had no line before #6695, so what its lines say doesn't count.
 */
const CHATS = `
  WITH lines AS (SELECT task_id, MAX(json_extract(line_json, '$.goesOn') IS NOT NULL) AS given
    FROM messages WHERE source LIKE 'import-line:%' GROUP BY task_id)
  SELECT id FROM tasks LEFT JOIN lines ON lines.task_id = tasks.id
  WHERE COALESCE(CASE WHEN tasks.imported = 0 THEN lines.given END, tasks.source GLOB 'openclaw:*' OR tasks.source GLOB 'hermes:*', 0)
    AND EXISTS (SELECT 1 FROM messages WHERE task_id = tasks.id AND role = 'person'
      AND source IS NOT NULL AND NOT COALESCE(${PERSONS}, 0))
    AND (agent_session_id IS NOT NULL OR EXISTS (SELECT 1 FROM messages
      WHERE task_id = tasks.id AND role = 'bot' AND source IS NULL))`;

const begunIn = (db: DatabaseSync): Begun | undefined => {
  const kept = readMeta(db, BEGUN_ANEW);
  return kept === undefined ? undefined : (JSON.parse(kept) as Begun);
};

/**
 * Once, at the engine's start, with a restart's turns settled: has each of those chats begin anew. A
 * question still open there is answered in the new conversation, as its answer says what was asked.
 */
export function beginAnew(db: DatabaseSync): void {
  if (begunIn(db) !== undefined) return;
  transaction(db, () => {
    const last = db.prepare(
      "SELECT COALESCE(MAX(ordinal), 0) AS at FROM messages WHERE task_id = ?",
    );
    const forget = db.prepare(`UPDATE tasks SET agent_session_id = NULL, agent_subscription = NULL,
      agent_home = NULL WHERE id = ?`);
    const chats: Begun = {};
    for (const { id } of db.prepare(CHATS).all()) {
      chats[String(id)] = Number(last.get(id!)!.at);
      forget.run(id!);
    }
    writeMeta(db, BEGUN_ANEW, JSON.stringify(chats));
  });
}

/** The place of the last message before the task's new conversation, where it is one of those chats. */
export const anewFrom = (db: DatabaseSync, taskId: string): number | undefined =>
  begunIn(db)?.[taskId];
