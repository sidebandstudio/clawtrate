// The whole exchange between two bots in one task (#4326): each message the task's bot sent another
// with `message_bot`, and each reply. Every request starts a task of the other bot's, so both are
// read from there, whole, never from the copies the task itself was given.
import type { DatabaseSync } from "node:sqlite";
import { toMessages } from "../state.ts";
import { cutForWire } from "../tasks/state.ts";
import { askedOfCall, keptInput } from "../turns/call-asked.ts";
import { isCutReply, replyWords } from "../turns/commands.ts";
import { latestAttempt } from "../turns/state.ts";
import { answerOf, REPLY_GIVEN } from "../turns/task-result.ts";
import type { Reader } from "../types.ts";
import { MAX_REPLY_CHARS } from "./message-bot.ts";
import {
  EXCHANGE_PAGE,
  EXCHANGE_PAGE_BYTES,
  MAX_ASKED_CHARS,
  type Exchange,
  type ExchangeMessage,
  type ExchangePlace,
  type Payload,
} from "../wire/frames.ts";

export type Row = Record<string, unknown>;

/** One request, with where its words are: `sent_at` and `replied_at` are null where it has none. */
export type Asked = ExchangePlace & { reply: boolean; row: Row };

/**
 * A request, with when it was sent and when its first turn, or a retry of it, ended with something
 * to say: that is its reply, as the call that waited is given it. Once the task it started is
 * deleted, what is left is what the asking task kept: the call's own words, and the copy of a reply
 * that came back by itself. A reply the call waited for has no copy: only that it was given
 * (`reply_back`).
 */
export const REQUEST_COLUMNS = `SELECT h.rowid AS n, h.task_id, h.bot_id, ${latestAttempt("h")} AS turn_id, h.source_turn_id, h.reply_back,
    t.id IS NULL AS gone,
    CASE WHEN t.id IS NOT NULL THEN
      (SELECT created_at FROM messages WHERE task_id = h.task_id ORDER BY ordinal LIMIT 1)
    ELSE (SELECT coalesce(started_at, ended_at) FROM items
      WHERE turn_id = h.source_turn_id AND started_task_id = h.task_id) END AS sent_at,
    CASE WHEN t.id IS NOT NULL THEN
      (SELECT r.ended_at FROM turns r WHERE r.id = ${latestAttempt("h")} AND r.status = 'finished'
        AND EXISTS (SELECT 1 FROM messages m WHERE m.task_id = h.task_id AND m.turn_id = r.id
          AND m.role = 'bot' AND (trim(m.text) <> '' OR m.file_json IS NOT NULL)))
    ELSE (SELECT created_at FROM messages WHERE task_id = h.source_task_id
      AND from_task = h.task_id AND line_json IS NULL ORDER BY ordinal LIMIT 1) END AS replied_at`;

/**
 * The requests the task's bot made of the other. The turns lead to them by their index. A request a
 * Stop took back before the other bot read it is none.
 */
export const REQUESTS = `${REQUEST_COLUMNS}
  FROM turns s JOIN handoffs h ON h.source_turn_id = s.id LEFT JOIN tasks t ON t.id = h.task_id
  WHERE s.task_id = ? AND h.source_task_id = s.task_id AND h.tool = 'message_bot' AND h.bot_id = ?
    AND h.stop IS NOT 'cancelled'`;

/** The one of them that started a task. */
const REQUEST = `${REQUESTS} AND h.task_id = ?`;

/** How many there are, with none of their replies read. */
const ASKED = `SELECT count(sent_at) AS asked FROM (${REQUESTS})`;

/**
 * A task of the other bot's that this task's bot started before the engine kept which turn started
 * a task (`handoffs`, migration 37): its messages have no place in the exchange.
 */
const OLDER = `SELECT 1 FROM tasks t WHERE t.started_by_task = ? AND t.bot_id = ?
  AND t.started_by_bot <> t.bot_id
  AND NOT EXISTS (SELECT 1 FROM handoffs h WHERE h.task_id = t.id) LIMIT 1`;

/** The request was replied to, and the reply's words went with the task it was written in. */
const replyGone = (row: Row) =>
  row.gone === 1 && row.reply_back === REPLY_GIVEN && row.replied_at === null;

/** The words and files of one message, from where it was written. */
export function wordsOf(
  db: DatabaseSync,
  taskId: string,
  { reply, row }: Asked,
): Pick<ExchangeMessage, "text" | "files" | "fileNames" | "cut"> {
  const at = String(row.task_id);
  if (row.gone === 1) {
    if (reply) {
      const copy = db
        .prepare(`SELECT text FROM messages WHERE task_id = ? AND from_task = ? AND line_json IS NULL
           ORDER BY ordinal`)
        .get(taskId, at);
      const text = String(copy?.text ?? "");
      // `cutAtWord` cut it as it came back, keeping at least half, and says so with its last mark.
      const cut = isCutReply(text) && text.length >= MAX_REPLY_CHARS / 2;
      return { text, files: [], ...(cut && { cut }) };
    }
    const call = db
      .prepare("SELECT input_json FROM items WHERE turn_id = ? AND started_task_id = ?")
      .get(String(row.source_turn_id), at);
    const input = (keptInput(call?.input_json) ?? {}) as Payload;
    const { asked = "", askedFiles } = askedOfCall({
      status: "completed",
      engineTool: "message_bot",
      handoff: "asked",
      input: () => input,
      sent: () => [],
    });
    // The preview can end one unit early to keep a surrogate pair together.
    const cut = typeof input.message === "string" && input.message.length >= MAX_ASKED_CHARS;
    return {
      text: asked,
      files: [],
      ...(askedFiles && { fileNames: askedFiles.map(({ name }) => name) }),
      ...(cut && { cut }),
    };
  }
  const messages = reply
    ? answerOf(
        toMessages(
          db,
          db
            .prepare(
              "SELECT * FROM messages WHERE task_id = ? AND turn_id = ? AND role = 'bot' ORDER BY ordinal",
            )
            .all(at, String(row.turn_id)),
        ),
      )
    : toMessages(
        db,
        db.prepare("SELECT * FROM messages WHERE task_id = ? ORDER BY ordinal LIMIT 1").all(at),
      );
  return {
    // A request is shown as it was sent, with its indentation.
    text: reply ? replyWords(messages) : (messages[0]?.text ?? ""),
    files: messages.flatMap(({ file, files }) => (file === null ? files : [file, ...files])),
  };
}

const isPlace = (value: unknown): value is ExchangePlace => {
  const { at, n } = (typeof value === "object" && value !== null ? value : {}) as Row;
  return Number.isSafeInteger(at) && Number.isSafeInteger(n);
};

const isBefore = (one: ExchangePlace, other: ExchangePlace) =>
  one.at < other.at || (one.at === other.at && one.n < other.n);

/** Which page a read asks for, or undefined when it asks for none there can be. */
export function pageAsked({ before = null, limit = EXCHANGE_PAGE, startedTaskId }: Payload) {
  if (before !== null && !isPlace(before)) return undefined;
  if (!Number.isSafeInteger(limit) || (limit as number) < 1) return undefined;
  if (startedTaskId !== undefined && typeof startedTaskId !== "string") return undefined;
  return { before, size: Math.min(limit as number, EXCHANGE_PAGE), startedTaskId };
}

/**
 * The last of `all` before the place `before` that fit in a page, oldest first, each as `write`
 * gives it: one too long for a page by itself has its text cut.
 */
export function pageOf<T extends ExchangePlace, Shown extends object>(
  all: readonly T[],
  { before, size }: { before: ExchangePlace | null; size: number },
  write: (each: T) => Shown,
): { page: Shown[]; earlier: ExchangePlace | null } {
  const held = all
    .filter((each) => before === null || isBefore(each, before))
    .sort((a, b) => (isBefore(a, b) ? -1 : 1));
  const page: Shown[] = [];
  let bytes = 0;
  while (page.length < size && page.length < held.length) {
    const shown = write(held[held.length - 1 - page.length]!);
    bytes += Buffer.byteLength(JSON.stringify(shown));
    if (bytes > EXCHANGE_PAGE_BYTES) {
      if (page.length > 0) break;
      const whole = "text" in shown ? String(shown.text) : "";
      const text = cutForWire(whole, EXCHANGE_PAGE_BYTES);
      page.push(text === whole ? shown : { ...shown, text, cut: true });
      break;
    }
    page.push(shown);
  }
  page.reverse();
  const first = page.length < held.length ? held[held.length - page.length] : undefined;
  return { page, earlier: first === undefined ? null : { at: first.at, n: first.n } };
}

/** A request's reply, at the time it was done. */
export const replyIn = (row: Row): Asked => ({
  at: Number(row.replied_at),
  n: 2 * Number(row.n) + 1,
  reply: true,
  row,
});

export const EXCHANGE_READERS: Record<string, Reader> = {
  /**
   * The messages between the task's bot and `botId` that this task started, oldest first: the last
   * `limit` of them, or those before the place `before`. A reply stands at the time it was done, so
   * a new message always comes after the ones a client has. With `startedTaskId`, only the message
   * that started that task and its reply, with `asked` still counting them all. The first page says
   * when there were older messages than the engine can place (`older`).
   */
  "task.exchange"(db, payload) {
    const { taskId, botId } = payload;
    const page = pageAsked(payload);
    if (typeof taskId !== "string" || typeof botId !== "string" || page === undefined)
      return { refused: "Bad read." };
    const { startedTaskId } = page;
    const task = db.prepare("SELECT bot_id FROM tasks WHERE id = ?").get(taskId);
    if (task === undefined) return { refused: "That task does not exist." };
    const one = startedTaskId !== undefined;
    const rows = one
      ? db.prepare(REQUEST).all(taskId, botId, startedTaskId)
      : db.prepare(REQUESTS).all(taskId, botId);
    const sent = rows.filter((row) => row.sent_at !== null);
    const asked = one ? Number(db.prepare(ASKED).get(taskId, botId)?.asked) : sent.length;
    const all: Asked[] = [];
    for (const row of sent) {
      all.push({ at: Number(row.sent_at), n: 2 * Number(row.n), reply: false, row });
      if (row.replied_at !== null) all.push(replyIn(row));
    }
    const { page: messages, earlier } = pageOf(all, page, (each): ExchangeMessage => ({
      id: `${String(each.row.task_id)}:${each.reply ? "reply" : "asked"}`,
      botId: each.reply ? botId : String(task.bot_id),
      taskId: String(each.row.task_id),
      at: each.at,
      n: each.n,
      ...wordsOf(db, taskId, each),
      ...(!each.reply && replyGone(each.row) && { replyGone: true }),
    }));
    const value: Exchange = {
      messages,
      asked,
      earlier,
      ...(earlier === null &&
        !one &&
        db.prepare(OLDER).get(taskId, botId) !== undefined && { older: true }),
    };
    return { value };
  },
};
