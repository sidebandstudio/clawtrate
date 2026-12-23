// What an app draws a bot team's chat with besides the chat's own messages (#4322): what the bots
// asked from it answered and asked for, each read from the task it is in, and where each stands.
// Nothing is kept for it, and nothing here says more than those tasks' own reads.
import type { DatabaseSync } from "node:sqlite";
import {
  pageAsked,
  pageOf,
  replyIn,
  REQUEST_COLUMNS,
  wordsOf,
  type Asked,
} from "../tools/exchange.ts";
import { toRequest } from "../turns/state.ts";
import { LATE, REPLY_GIVEN } from "../turns/task-result.ts";
import type { Reader } from "../types.ts";
import {
  BOT_TEAM_ASKED_MAX,
  type BotTeamAskedList,
  type BotTeamEntries,
  type BotTeamEntry,
  type Payload,
} from "../wire/frames.ts";
import { ASKED_AT, askedBy, BOT_TEAM_CHAT_GONE, botTeamChatView } from "./team-chat.ts";

/**
 * What was asked of other bots from the chat ?1, by its lead or by a person straight from it, and
 * whether its answer `came` back: as a message there, or to the call that waited.
 */
const ASKED = `${REQUEST_COLUMNS}, h.source_message_id, h.tool, h.turn_id AS first_turn_id,
    ${ASKED_AT} AS asked_at,
    h.reply_back = ${REPLY_GIVEN} OR EXISTS (SELECT 1 FROM messages m WHERE m.task_id = ?1
      AND m.from_task = h.task_id AND m.role = 'person' AND m.line_json IS NULL) AS came
  FROM handoffs h LEFT JOIN tasks t ON t.id = h.task_id
  WHERE h.source_task_id = ?1 AND h.tool IN ('message_bot', 'person')`;

/**
 * The approvals and questions of the run a request to a bot started, tried again too, but for those
 * an "Always allow" answered, which have no card.
 */
const REQUESTS = `SELECT r.rowid AS n, r.created_at AS at FROM turns AS first
    JOIN turns AS run ON run.task_id = first.task_id AND run.message_id = first.message_id
    JOIN requests r ON r.turn_id = run.id
  WHERE first.id = ? AND json_extract(r.answer_json, '$.standing') IS NULL`;

/** An answer, or a request by its row's id (`request`), with the row of what was asked. */
type Entry = Asked & { request?: number };

/** The chat `taskId` names, when it is a bot team's own. */
const chatOf = (db: DatabaseSync, { taskId }: Payload) => {
  if (typeof taskId !== "string") return undefined;
  const chat = botTeamChatView(db).botTeamChat(taskId);
  return chat?.taskId === taskId ? chat : undefined;
};

export const BOT_TEAM_CHAT_READERS: Record<string, Reader> = {
  /**
   * What the bots asked from the chat `taskId` said and asked for there, oldest first and paged as
   * `task.exchange` is: each answer that came back, at the time it was done, and each approval and
   * question of its run, at the time it was asked. With `startedTaskId`, only that task's.
   */
  "botTeam.entries"(db, payload) {
    const page = pageAsked(payload);
    if (typeof payload.taskId !== "string" || page === undefined) return { refused: "Bad read." };
    const chat = chatOf(db, payload);
    if (chat === undefined) return { refused: BOT_TEAM_CHAT_GONE };
    const { startedTaskId: one } = page;
    const rows = db
      .prepare(one === undefined ? ASKED : `${ASKED} AND h.task_id = ?2`)
      .all(chat.taskId, ...(one === undefined ? [] : [one]));
    const requests = db.prepare(REQUESTS);
    const all = rows.flatMap((row): Entry[] => [
      ...(row.came === 1 && row.replied_at !== null ? [replyIn(row)] : []),
      ...(row.first_turn_id == null ? [] : requests.all(row.first_turn_id)).map((each) => ({
        ...{ at: Number(each.at), n: 2 * Number(each.n), reply: false, row },
        request: Number(each.n),
      })),
    ]);
    const { page: entries, earlier } = pageOf(all, page, (each): BotTeamEntry => {
      const { at, n, row, request } = each;
      const taskId = String(row.task_id);
      const from = { at, n, botId: String(row.bot_id), taskId, asked: askedBy(row) };
      if (request !== undefined) {
        const held = toRequest(db.prepare("SELECT * FROM requests WHERE rowid = ?").get(request)!);
        const id = `${taskId}:${held.turnId}:${held.id}`;
        return { id, ...from, kind: "request", request: held };
      }
      // Tried again for it, or no call waited for it any more.
      const again = row.turn_id !== null && row.turn_id !== row.first_turn_id;
      const late = again || (row.tool === "message_bot" && row.reply_back === LATE);
      const { text, files, cut } = wordsOf(db, chat.taskId, each);
      return {
        ...{ id: `${taskId}:reply`, ...from, kind: "answer", text, files },
        ...(cut && { cut }),
        ...(late && { late }),
      };
    });
    const value: BotTeamEntries = { entries, earlier };
    return { value };
  },
  /** Where each bot asked from the chat `taskId` stands: the newest requests, oldest first. */
  "botTeam.asked"(db, payload) {
    const chat = chatOf(db, payload);
    if (chat === undefined) return { refused: BOT_TEAM_CHAT_GONE };
    const asked = botTeamChatView(db).askedInChat(chat.taskId, BOT_TEAM_ASKED_MAX + 1);
    const value: BotTeamAskedList = {
      route: chat.open ? "open" : "lead",
      asked: asked.slice(-BOT_TEAM_ASKED_MAX),
      ...(asked.length > BOT_TEAM_ASKED_MAX && { more: true }),
    };
    return { value };
  },
};
