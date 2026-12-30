// Which message a person's message sends again (`message.send`'s `again`): kept beside the new one, by
// its id, for as long as that is there. One taken back no longer sent anything.
import { sendAgainPrefix } from "@clawtrate/core";
import type { DatabaseSync } from "node:sqlite";
import { writeMeta } from "../schema.ts";
import { stmt } from "../statements.ts";

const AGAIN = "sent-again:";
/** With a copy's id: whether what it sends again was an instruction, `1`, or not or not known, `0`. */
export const INSTRUCTION = "again-instruction:";
const SQL_COPY = `SELECT messages.id FROM meta
  JOIN messages ON messages.id = substr(meta.key, ${AGAIN.length + 1})
  WHERE meta.key >= '${AGAIN}' AND meta.key < 'sent-again;' AND meta.value = ? LIMIT 1`;
// An app that names no message says it in its command's id, made of the first one's (`sendAgainId`).
const SQL_COPY_BY_ID = `SELECT id FROM messages
  WHERE task_id = (SELECT task_id FROM messages WHERE id = ?1)
    AND command_id >= ?2 AND command_id < ?2 || '~' LIMIT 1`;

export const keepAgain = (db: DatabaseSync, copy: string, messageId: string): void =>
  writeMeta(db, AGAIN + copy, messageId);

export const keepInstruction = (db: DatabaseSync, copy: string, was: boolean): void =>
  writeMeta(db, INSTRUCTION + copy, was ? "1" : "0");

/** The message that sent `messageId` again, while it is there. */
export function sentAgain(db: DatabaseSync, messageId: string): string | undefined {
  const row =
    stmt(db, SQL_COPY).get(messageId) ??
    stmt(db, SQL_COPY_BY_ID).get(messageId, sendAgainPrefix(messageId));
  return row === undefined ? undefined : String(row.id);
}

/** The marks of messages about to be removed: `ids` is SQL that lists them, by `value`. */
export function forgetAgain(db: DatabaseSync, ids: string, value: string): void {
  for (const mark of [AGAIN, INSTRUCTION])
    db.prepare(`DELETE FROM meta WHERE key IN (SELECT '${mark}' || id FROM (${ids}))`).run(value);
}
