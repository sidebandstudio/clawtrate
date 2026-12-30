// How large a page of a task's history would be, added up from what the record keeps before any of
// it is read: one too large to send can also be too large to put together.
import type { DatabaseSync } from "node:sqlite";
import { isClosedStep } from "../devices/accounts.ts";
import { stmt } from "../statements.ts";
import type { StateView } from "../types.ts";
import { MAX_ANSWER_BYTES } from "../wire/frames.ts";

type Row = Record<string, unknown>;

/** The columns of a page's messages `isPageTooLarge` goes by: a system line may be left out. The
 * text counts as JSON writes it, which can be six times its own length. */
export const SIZED = `id, ordinal, turn_id, role,
  CASE WHEN role = 'system' THEN 0 ELSE octet_length(json_quote(text)) END AS bytes`;

const RUNS = `FROM turns WHERE task_id = ?
  AND (message_id IN (SELECT value FROM json_each(?)) OR id IN (SELECT value FROM json_each(?)))`;
const STEPS = `FROM items WHERE turn_id IN (SELECT id ${RUNS})`;
const BYTES = "octet_length(title) + octet_length(detail_json)";

// Allow for the fields around each message and step. This is a target for opening a chat,
// independent of the hard limit on a read's answer.
const PAGE_BYTES = 448 * 1024;

// Over this, one message with its run's steps may not fit an answer with the fields around them.
const ALONE_BYTES = MAX_ANSWER_BYTES * 0.75;

/** A newest-first page, cut only between runs. Never leave just a system line as the cursor:
 * some people aren't sent it. A single run can use the whole page. */
export function fittingMessages(db: DatabaseSync, taskId: string, rows: readonly Row[]): number {
  const runs = stmt(
    db,
    `SELECT id, message_id,
       EXISTS(SELECT 1 FROM messages WHERE id = turns.message_id AND task_id = turns.task_id) AS has_prompt,
       (SELECT SUM(${BYTES} + 200) FROM items WHERE turn_id = turns.id) AS bytes
     ${RUNS}`,
  );
  if (rows.length < 2) return rows.length;
  const ids = rows.map((row) => row.id);
  const turnIds = rows.map((row) => row.turn_id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const starts = new Map<unknown, number>();
  const sizes = rows.map((row) => Number(row.bytes) + 512);
  // Only the opening snapshot can carry a message that history can't answer by itself.
  let minimum = Math.max(1, rows.findLastIndex((row) => Number(row.bytes) > ALONE_BYTES) + 1);
  for (const run of runs.all(taskId, JSON.stringify(ids), JSON.stringify(turnIds))) {
    // A run brought over starting with a tool call has no prompt anywhere in the chat.
    const start = run.has_prompt ? index.get(run.message_id) : turnIds.lastIndexOf(run.id);
    if (start !== undefined) starts.set(run.id, start);
    // The count may already cut through a run. Its steps still come with its replies.
    const at = start ?? turnIds.indexOf(run.id);
    const steps = Number(run.bytes ?? 0);
    sizes[at] = sizes[at]! + steps;
    const said = rows.map((row, i) => (i === at || row.turn_id === run.id ? Number(row.bytes) : 0));
    if (steps > 0 && steps + Math.max(...said) > ALONE_BYTES) minimum = Math.max(minimum, at + 1);
  }

  // Replies can have queued messages between them and their prompt. Include the prompt
  // of every run we entered, or stop before the first of them.
  let through = 0;
  let keep = 0;
  let bytes = 0;
  for (const [i, row] of rows.entries()) {
    if (row.turn_id !== null) through = Math.max(through, starts.get(row.turn_id) ?? rows.length);
    bytes += sizes[i]!;
    if (bytes > PAGE_BYTES && keep >= minimum) return keep;
    if (i >= through && (keep > 0 || row.role !== "system")) keep = i + 1;
  }
  return rows.length;
}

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
