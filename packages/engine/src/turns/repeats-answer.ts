// A person's message sent again (Try again) is a new one of the same words. Of an answer to a bot's
// question it no longer says so, and would look like an instruction of its own (#5961). What the one
// it names was is kept with the copy as it is sent, as that one may be deleted since.
import { sendAgainPrefix } from "@clawtrate/core";
import type { DatabaseSync } from "node:sqlite";
import { stmt } from "../statements.ts";
import type { StateView } from "../types.ts";
import { INSTRUCTION } from "./again-kept.ts";

/** Whether the message `id` of the task was an instruction: what a copy of it keeps. */
export const wasInstruction = (state: StateView, taskId: string, id: string): boolean =>
  state.message(id)?.taskId === taskId &&
  state.writersOf([id]).get(id)?.directInstruction === true &&
  !state.repeatsAnswer([id]).has(id);

const KEPT = `(SELECT value FROM meta WHERE key = '${INSTRUCTION}' || messages.id)`;
const SQL_KEPT = `SELECT id, task_id, command_id, ${KEPT} AS kept FROM messages
  WHERE id IN (SELECT value FROM json_each(?)) AND command_id IS NOT NULL`;
const SQL_ANSWERED = `SELECT 1 FROM requests
  WHERE task_id = ? AND status = 'answered' AND kind = 'question' LIMIT 1`;
// An answer from before schema 48 says so in its command alone.
const SQL_SAME_WORDS = `WITH answers AS MATERIALIZED (
    SELECT text FROM messages WHERE task_id = ?1 AND command_id IS NOT NULL AND (
      answers_json IS NOT NULL OR EXISTS (SELECT 1 FROM receipts
        WHERE receipts.command_id = messages.command_id AND kind = 'request.answer')))
  SELECT id FROM messages
  WHERE id IN (SELECT value FROM json_each(?2)) AND text IN (SELECT text FROM answers)`;
const SQL_ENDED = `SELECT message_id FROM turns
  WHERE task_id = ? AND status IN ('failed', 'stopped')`;

/** An id an app gives a copy as it counts its attempts (`sendAgainId`). */
const COUNTED = /^message-send:[0-9a-f]{24}0000000[1-4]$/;

/**
 * Those of these messages that repeat an answer. A copy an app named nothing for has the answer's
 * very words, so only a chat with an answered question is looked through. Where the first message is
 * gone, one whose id is a counted copy's counts too, as nothing tells what it repeats.
 */
export function repeatsAnswer(db: DatabaseSync, messageIds: readonly string[]): Set<string> {
  const found = new Set<string>();
  const unsaid = new Map<string, { id: string; commandId: string }[]>();
  for (const row of stmt(db, SQL_KEPT).all(JSON.stringify(messageIds))) {
    const [id, taskId] = [String(row.id), String(row.task_id)];
    if (row.kept === "0") found.add(id);
    if (row.kept !== null) continue;
    unsaid.set(taskId, [...(unsaid.get(taskId) ?? []), { id, commandId: String(row.command_id) }]);
  }
  for (const [taskId, asked] of unsaid) {
    if (stmt(db, SQL_ANSWERED).get(taskId) !== undefined) {
      const ids = JSON.stringify(asked.map(({ id }) => id));
      for (const { id } of stmt(db, SQL_SAME_WORDS).all(taskId, ids)) found.add(String(id));
    }
    const counted = asked.filter(({ commandId }) => COUNTED.test(commandId));
    if (counted.length === 0) continue;
    // Only the message of a run that ended early is sent again.
    const there = stmt(db, SQL_ENDED)
      .all(taskId)
      .map((row) => sendAgainPrefix(String(row.message_id)));
    for (const { id, commandId } of counted)
      if (!there.some((prefix) => commandId.startsWith(prefix))) found.add(id);
  }
  return found;
}
