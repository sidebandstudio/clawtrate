// Which message a person's message sends again (`message.send`'s `again`): kept beside the new one, by
// its id, for as long as that is there. One taken back no longer sent anything.
import { sendAgainPrefix } from "@clawtrate/core";
import type { DatabaseSync } from "node:sqlite";
import { writeMeta } from "../schema.ts";
import { stmt } from "../statements.ts";
import { isMessageSendId } from "../wire/frames.ts";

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
const SQL_SENDS = `SELECT ids.value AS id, meta.value AS again FROM json_each(?) AS ids
  JOIN meta ON meta.key = '${AGAIN}' || ids.value`;
const SQL_ENDED = `SELECT DISTINCT message_id AS id FROM turns
  WHERE task_id = ? AND status IN ('failed', 'stopped')`;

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

/** Which message each of these sends again, of those that send one. */
export const sendsAgain = (
  db: DatabaseSync,
  messageIds: readonly string[],
): ReadonlyMap<string, string> =>
  new Map(
    stmt(db, SQL_SENDS)
      .all(JSON.stringify(messageIds))
      .map(({ id, again }) => [String(id), String(again)]),
  );

/**
 * The message of the task that the command `commandId` sends again, where an app from before `again`
 * says so in that id alone: of a run that failed or was stopped.
 */
export function againById(db: DatabaseSync, taskId: string, commandId: string): string | undefined {
  if (!isMessageSendId(commandId)) return undefined;
  const row = stmt(db, SQL_ENDED)
    .all(taskId)
    .find(({ id }) => commandId.startsWith(sendAgainPrefix(String(id))));
  return row && String(row.id);
}

/**
 * `messageId`, about to be removed, was itself a message sent again: the one that sent it again now
 * sends what it did, so that never goes a second time.
 */
export function passAgain(db: DatabaseSync, messageId: string): void {
  db.prepare(
    `UPDATE meta SET value = (SELECT value FROM meta WHERE key = ?1)
     WHERE key >= '${AGAIN}' AND key < 'sent-again;' AND value = ?2
       AND EXISTS (SELECT 1 FROM meta WHERE key = ?1)`,
  ).run(AGAIN + messageId, messageId);
}

/** The marks of messages about to be removed: `ids` is SQL that lists them, by `value`. */
export function forgetAgain(db: DatabaseSync, ids: string, value: string): void {
  for (const mark of [AGAIN, INSTRUCTION])
    db.prepare(`DELETE FROM meta WHERE key IN (SELECT '${mark}' || id FROM (${ids}))`).run(value);
}
