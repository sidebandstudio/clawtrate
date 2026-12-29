// How large a page of a task's history would be, added up from what the record keeps before any of
// it is read: one too large to send can also be too large to put together.
import type { DatabaseSync } from "node:sqlite";
import { isClosedStep } from "../devices/accounts.ts";
import { stmt } from "../statements.ts";
import type { StateView } from "../types.ts";
import { MAX_ANSWER_BYTES } from "../wire/frames.ts";

type Row = Record<string, unknown>;

/** The columns of a page's messages `isPageTooLarge` goes by: a system line may be left out. */
export const SIZED = `id, ordinal, turn_id,
  CASE WHEN role = 'system' THEN 0 ELSE octet_length(text) END AS bytes`;

const STEPS = `FROM items WHERE turn_id IN (SELECT id FROM turns WHERE task_id = ?
  AND (message_id IN (SELECT value FROM json_each(?)) OR id IN (SELECT value FROM json_each(?))))`;
const BYTES = "octet_length(title) + octet_length(detail_json)";

/**
 * Whether an answer with these messages (`SIZED`) and, unless `steps` is false, their runs' steps is
 * surely longer than `MAX_ANSWER_BYTES`. Only what everyone is sent counts, as short as JSON can
 * write it, so no page that fits is refused: with `accountsClosed`, for someone the owner's
 * connected accounts are closed to, not what their steps found. The answer itself is measured too.
 */
export function isPageTooLarge(
  db: DatabaseSync,
  state: StateView,
  taskId: string,
  messages: readonly Row[],
  { steps, accountsClosed }: { steps: boolean; accountsClosed: boolean },
): boolean {
  const said = messages.reduce((sum, row) => sum + Number(row.bytes), 0);
  if (said > MAX_ANSWER_BYTES) return true;
  if (!steps) return false;
  const page = [
    taskId,
    JSON.stringify(messages.map((row) => row.id)),
    JSON.stringify(messages.map((row) => row.turn_id)),
  ];
  const all = stmt(db, `SELECT SUM(${BYTES}) AS bytes ${STEPS}`).get(...page);
  let bytes = said + Number(all?.bytes ?? 0);
  if (bytes <= MAX_ANSWER_BYTES || !accountsClosed) return bytes > MAX_ANSWER_BYTES;
  const each = stmt(db, `SELECT id, turn_id, kind, title, engine_tool, ${BYTES} AS bytes ${STEPS}`);
  for (const row of each.all(...page)) {
    const { id, kind, title, turn_id: turnId, engine_tool: tool } = row;
    const step = { id, turnId, kind, title, ...(tool !== null && { engineTool: tool }) };
    if (isClosedStep(step, state)) bytes -= Number(row.bytes);
  }
  return bytes > MAX_ANSWER_BYTES;
}
