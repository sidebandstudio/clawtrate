// A person's message sent again (Try again) is a new one of the same words. Of an answer to a bot's
// question it no longer says so, and would look like an instruction of its own (#5961). What the one
// it names was is kept with the copy as it is sent, as that one may be deleted since.
import { sendAgainPrefix } from "@clawtrate/core";
import type { DatabaseSync } from "node:sqlite";
import type { StateView } from "../types.ts";
import { INSTRUCTION } from "./again-kept.ts";

/** Whether the message `id` of the task was an instruction: what a copy of it keeps. */
export const wasInstruction = (state: StateView, taskId: string, id: string): boolean =>
  state.message(id)?.taskId === taskId &&
  state.writersOf([id]).get(id)?.directInstruction === true &&
  !state.repeatsAnswer([id]).has(id);

const KEPT = `(SELECT value FROM meta WHERE key = '${INSTRUCTION}' || messages.id)`;
const PREFIX_CHARS = sendAgainPrefix("").length;
/** An id an app gives a copy as it counts its attempts (`sendAgainId`). */
const COUNTED = /^message-send:[0-9a-f]{24}0000000[1-4]$/;

/**
 * Those of these messages that repeat an answer. One sent by an app that named nothing is told by its
 * command's id, made of the id of the message it repeats: from an answer in its chat, or from a copy
 * of one. One whose id is a copy's and whose first message is gone counts too, as nothing tells.
 */
export function repeatsAnswer(db: DatabaseSync, messageIds: readonly string[]): Set<string> {
  const asked = db
    .prepare(
      `SELECT messages.id, task_id, command_id, ${KEPT} AS kept FROM messages
       WHERE messages.id IN (SELECT value FROM json_each(?)) AND command_id IS NOT NULL`,
    )
    .all(JSON.stringify(messageIds));
  const found = new Set(asked.filter(({ kept }) => kept === "0").map(({ id }) => String(id)));
  const unsaid = asked.filter(({ kept }) => kept === null);
  const under = (row: { command_id?: unknown }) => String(row.command_id).slice(0, PREFIX_CHARS);
  for (const taskId of new Set(unsaid.map((row) => String(row.task_id)))) {
    const sent = db
      .prepare(
        `SELECT messages.id, command_id, answers_json IS NOT NULL OR ${KEPT} = '0' OR EXISTS (
             SELECT 1 FROM receipts
             WHERE command_id = messages.command_id AND kind = 'request.answer') AS told
         FROM messages WHERE task_id = ? AND command_id IS NOT NULL ORDER BY ordinal`,
      )
      .all(taskId);
    // A copy comes after what it repeats.
    const answers = new Set<string>();
    for (const row of sent) {
      if (row.told !== 1 && !answers.has(under(row))) continue;
      if (row.told !== 1) found.add(String(row.id));
      answers.add(sendAgainPrefix(String(row.id)));
    }
    for (const row of unsaid)
      if (
        row.task_id === taskId &&
        COUNTED.test(String(row.command_id)) &&
        !sent.some((each) => sendAgainPrefix(String(each.id)) === under(row))
      )
        found.add(String(row.id));
  }
  return found;
}
