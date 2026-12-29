// What an app draws a bot team's chat with besides the chat's own messages (#4322): what the bots
// asked from it answered and asked for, each read from the task it is in, and where each stands.
// Nothing is kept for it, and nothing here says more than those tasks' own reads.
import type { DatabaseSync } from "node:sqlite";
import { botUnsavedApps } from "../apps/apps.ts";
import {
  pageAsked,
  pageOf,
  replyIn,
  REQUEST_COLUMNS,
  wordsOf,
  type Asked,
} from "../tools/exchange.ts";
import { latestAttempt, toRequest } from "../turns/state.ts";
import { GAVE_UP, LATE, REPLY_GIVEN } from "../turns/task-result.ts";
import type { Reader } from "../types.ts";
import {
  BOT_TEAM_ASKED_MAX,
  type BotTeamAskedList,
  type BotTeamEntries,
  type BotTeamEntry,
  type BotTeamLeft,
  type BotWaitedFor,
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

/**
 * The chats of other bots an answer of the bot ?1 is still to come to, from each run of its that is
 * waiting or going and that nobody asked to stop. A `message_bot` call that kept no way back
 * (`reply_back` 0) holds for the answer, unless its run answers a reply itself: then it may have
 * asked without waiting, and it counts only while its item says it is still open.
 */
const WAITING_FOR = `SELECT source.id AS task_id, source.bot_id, h.tool
  FROM tasks AS target JOIN handoffs h ON h.task_id = target.id
    JOIN turns run ON run.id = ${latestAttempt("h")}
    JOIN tasks AS source ON source.id = h.source_task_id
    JOIN bots AS asker ON asker.id = source.bot_id
  WHERE target.bot_id = ?1 AND source.bot_id <> ?1 AND asker.status <> 'removed'
    AND run.status IN ('queued', 'running') AND run.stop_requested = 0
    AND source.archived_at IS NULL
    AND (h.tool = 'person' OR h.reply_back IN (1, ${LATE}, ${GAVE_UP})
      OR (h.tool = 'message_bot' AND h.reply_back = 0 AND EXISTS (SELECT 1 FROM turns asking
        JOIN messages m ON m.id = asking.message_id
        WHERE asking.id = h.source_turn_id AND asking.status = 'running'
          AND asking.stop_requested = 0 AND (m.from_task IS NULL OR EXISTS (SELECT 1 FROM items i
            WHERE i.turn_id = asking.id AND i.started_task_id = h.task_id
              AND i.status = 'running')))))
  ORDER BY h.rowid`;

/** Who waits for the bot's answer now, each once, with the team in whose chat it was asked. */
function waitingFor(db: DatabaseSync, botId: string): BotWaitedFor[] {
  const view = botTeamChatView(db);
  const found = new Map<string, BotWaitedFor>();
  for (const row of db.prepare(WAITING_FOR).all(botId)) {
    const asker = String(row.bot_id);
    const by = row.tool === "message_bot" ? "bot" : "chat";
    const chat = view.botTeamChat(String(row.task_id));
    const team = chat && { id: chat.teamId, name: chat.name };
    const key = JSON.stringify([asker, by, team?.id]);
    if (!found.has(key)) found.set(key, { botId: asker, by, ...(team && { team }) });
  }
  return [...found.values()];
}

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
  /**
   * What deleting the bot would change for its teams, for good, and who waits for its answer now:
   * the question before it names these. `mayDelete` is the engine's word for who asks, never the app's.
   */
  "bot.teams"(db, { botId, deleting, mayDelete }) {
    if (typeof botId !== "string") return { refused: "Bad read." };
    const teams = db
      .prepare(
        `SELECT id, name, lead_bot_id IS :bot AS leads,
           (SELECT COUNT(*) FROM bot_team_chats JOIN tasks ON tasks.id = bot_team_chats.task_id
              WHERE team_id = bot_teams.id AND tasks.bot_id = :bot) AS chats
         FROM bot_teams WHERE removed_at IS NULL AND (chats > 0
           OR id IN (SELECT team_id FROM bot_team_members WHERE bot_id = :bot))
         ORDER BY rowid`,
      )
      .all({ bot: botId })
      .map((row): BotTeamLeft => ({
        id: String(row.id),
        name: String(row.name),
        leads: row.leads === 1,
        chats: Number(row.chats),
      }));
    // Unsaved apps go too, even those hidden from the list.
    const appIds = deleting === true ? botUnsavedApps(db, botId) : undefined;
    const value = {
      teams,
      waiting: waitingFor(db, botId),
      ...(appIds && { appCount: appIds.length, ...(mayDelete === true && { appIds }) }),
    };
    return { value };
  },
};
