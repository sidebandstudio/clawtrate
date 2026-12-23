// The whole exchange between two bots in one task (#4326): each message the task's bot sent another
// with `message_bot`, and each reply. Every request starts a task of the other bot's, so both are
// read from there, whole, never from the copies the task itself was given.
import type { DatabaseSync } from "node:sqlite";
import { toMessages } from "../state.ts";
import { cutForWire } from "../tasks/state.ts";
import { askedOfCall, keptInput } from "../turns/call-asked.ts";
import { replyWords } from "../turns/commands.ts";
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
} from "../wire/frames.ts";

type Row = Record<string, unknown>;

/** One request, with where its words are: `sent_at` and `replied_at` are null where it has none. */
type Asked = ExchangePlace & { reply: boolean; row: Row };

/**
 * The requests the task's bot made of the other, each with when it was sent and when its first turn,
 * or a retry of it, ended with something to say: that is its reply, as the call that waited is given it. The turns
 * lead to them by their index. A request a Stop took back before the other bot read it is none.
 * Once the other bot's task is deleted, what is left is what this task kept: the call's own words,
 * and the copy of a reply that came back by itself. A reply the call waited for has no copy: only
 * that it was given (`reply_back`).
 */
export const REQUESTS = `SELECT h.rowid AS n, h.task_id, ${latestAttempt("h")} AS turn_id, h.source_turn_id, h.reply_back,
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
      AND from_task = h.task_id AND line_json IS NULL ORDER BY ordinal LIMIT 1) END AS replied_at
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
function wordsOf(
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
      const cut = text.endsWith("…") && text.length >= MAX_REPLY_CHARS / 2;
      return { text, files: [], ...(cut && { cut }) };
    }
    const call = db
      .prepare("SELECT input_json FROM items WHERE turn_id = ? AND started_task_id = ?")
      .get(String(row.source_turn_id), at);
    const { asked = "", askedFiles } = askedOfCall({
      status: "completed",
      engineTool: "message_bot",
      handoff: "asked",
      input: () => keptInput(call?.input_json),
      sent: () => [],
    });
    return {
      text: asked,
      files: [],
      ...(askedFiles && { fileNames: askedFiles.map(({ name }) => name) }),
      ...(asked.length < MAX_ASKED_CHARS ? {} : { cut: true }),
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
    text: replyWords(messages),
    files: messages.flatMap(({ file, files }) => (file === null ? files : [file, ...files])),
  };
}

const isPlace = (value: unknown): value is ExchangePlace => {
  const { at, n } = (typeof value === "object" && value !== null ? value : {}) as Row;
  return Number.isSafeInteger(at) && Number.isSafeInteger(n);
};

const isBefore = (one: ExchangePlace, other: ExchangePlace) =>
  one.at < other.at || (one.at === other.at && one.n < other.n);

export const EXCHANGE_READERS: Record<string, Reader> = {
  /**
   * The messages between the task's bot and `botId` that this task started, oldest first: the last
   * `limit` of them, or those before the place `before`. A reply stands at the time it was done, so
   * a new message always comes after the ones a client has. With `startedTaskId`, only the message
   * that started that task and its reply, with `asked` still counting them all. The first page says
   * when there were older messages than the engine can place (`older`).
   */
  "task.exchange"(db, payload) {
    const { taskId, botId, before = null, limit = EXCHANGE_PAGE, startedTaskId } = payload;
    if (typeof taskId !== "string" || typeof botId !== "string") return { refused: "Bad read." };
    if (before !== null && !isPlace(before)) return { refused: "Bad read." };
    if (!Number.isSafeInteger(limit) || (limit as number) < 1) return { refused: "Bad read." };
    if (startedTaskId !== undefined && typeof startedTaskId !== "string")
      return { refused: "Bad read." };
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
      const n = 2 * Number(row.n);
      all.push({ at: Number(row.sent_at), n, reply: false, row });
      if (row.replied_at !== null)
        all.push({ at: Number(row.replied_at), n: n + 1, reply: true, row });
    }
    const held = all
      .filter((each) => before === null || isBefore(each, before))
      .sort((a, b) => (isBefore(a, b) ? -1 : 1));
    const size = Math.min(limit as number, EXCHANGE_PAGE);
    const messages: ExchangeMessage[] = [];
    let bytes = 0;
    while (messages.length < size && messages.length < held.length) {
      const each = held[held.length - 1 - messages.length]!;
      const message: ExchangeMessage = {
        id: `${String(each.row.task_id)}:${each.reply ? "reply" : "asked"}`,
        botId: each.reply ? botId : String(task.bot_id),
        taskId: String(each.row.task_id),
        at: each.at,
        n: each.n,
        ...wordsOf(db, taskId, each),
        ...(!each.reply && replyGone(each.row) && { replyGone: true }),
      };
      bytes += Buffer.byteLength(JSON.stringify(message));
      if (bytes > EXCHANGE_PAGE_BYTES) {
        if (messages.length > 0) break;
        const text = cutForWire(message.text, EXCHANGE_PAGE_BYTES);
        messages.push(text === message.text ? message : { ...message, text, cut: true });
        break;
      }
      messages.push(message);
    }
    messages.reverse();
    const first = messages.length < held.length ? messages[0] : undefined;
    const value: Exchange = {
      messages,
      asked,
      earlier: first === undefined ? null : { at: first.at, n: first.n },
      ...(first === undefined &&
        !one &&
        db.prepare(OLDER).get(taskId, botId) !== undefined && { older: true }),
    };
    return { value };
  },
};
