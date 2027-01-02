// The rows of Slack and Discord chats (#4187). Nothing here is on in any release: no command,
// socket or program reaches it. No message, answer or sign-in is kept in them, and nothing here is
// an event of the record or a line of a log.
import type { DatabaseSync } from "node:sqlite";
import { DECLINES, HELPER_TOOLS, QUIET_TOOLS, WEB_TOOLS } from "@clawtrate/agents";
import { RECEIVED_FOLDER } from "../bots/received.ts";
import { REFERENCES_FOLDER } from "../bots/references.ts";
import { writeMeta } from "../schema.ts";
import type { AgentRequest } from "../wire/frames.ts";

/** How someone else's words came into a chat: a web page, a command, or anything else. */
export type Outside = "page" | "command" | "words";

/**
 * Keeps that a chat was given someone else's words, and how, the first time. Only of a chat that
 * holds a message from Slack or Discord: from then on they count there as any other person's
 * (`StateView.peopleIn`), so its bot can use no account in it again.
 */
export function broughtIn(db: DatabaseSync, taskId: string, how: Outside): void {
  db.prepare(
    `UPDATE tasks SET outside = ? WHERE id = ? AND outside IS NULL
       AND EXISTS (SELECT 1 FROM messages WHERE task_id = tasks.id AND via IS NOT NULL)`,
  ).run(how, taskId);
}

/** Kept from the first message that came from a service on, or the first such chat moved here. */
export const HEARD_SERVICE = "heard_service";

/** Keeps that others than its owner wrote in a chat moved here. */
export function othersWrote(db: DatabaseSync, taskId: string): void {
  db.prepare("UPDATE tasks SET outside = 'words' WHERE id = ? AND outside IS NULL").run(taskId);
  writeMeta(db, HEARD_SERVICE, 1);
}

/**
 * The engine's own tools that show a bot nothing said or done outside its chat. Any other counts, so
 * a new one does until it is named here. What an account gives back closes nothing (`chat/work.ts`).
 */
export const ENGINE_INSIDE = [
  "add_computer",
  "add_subscription",
  "ask_again",
  "ask_before_each_use",
  "ask_question",
  "cancel_update",
  "change_app_setting",
  "change_routine_message",
  "change_routine_schedule",
  "check_app_update",
  "check_bot",
  "check_folder",
  "check_for_update",
  "connect_app",
  "connect_computer_again",
  "connect_google",
  "copy_bot",
  "delete_bot",
  "forget",
  "install_agent",
  "invite_someone",
  "list_bot_teams",
  "list_computers",
  "list_devices",
  "list_routines",
  "list_subscriptions",
  "make_app",
  "make_bot",
  "message_task",
  "open_voice_settings",
  "pause_routine",
  "preview_page",
  "propose_bot_team",
  "propose_brief",
  "put_back_bot",
  "read_app_settings",
  "read_calendar",
  "read_gmail",
  "read_usage",
  "refresh_models",
  "remember",
  "remove_computer",
  "remove_device",
  "remove_skill",
  "remove_routine",
  "remove_subscription",
  "rename_bot",
  "rename_computer",
  "rename_device",
  "rename_subscription",
  "render_page",
  "replace_memory",
  "resume_routine",
  "revise_app",
  "schedule_check_in",
  "send_file",
  "send_gmail",
  "set_asking",
  "set_bot_model",
  "set_bot_picture",
  "set_effort",
  "set_fast_mode",
  "set_instructions",
  "set_job",
  "set_mac_access",
  "set_mac_level",
  "set_messages_from",
  "set_new_bots_start",
  "set_reads_about_you",
  "set_run_limit",
  "set_run_time_limit",
  "set_t3_code",
  "set_week_limit",
  "sign_in_agent",
  "turn_sharing_off",
  "update_clawtrate",
];
/** Claude Code's own tools that show nothing from outside the bot's folder and its session. */
const INSIDE = [...QUIET_TOOLS].filter((tool) => !WEB_TOOLS.has(tool));
const inList = (values: Iterable<string>): string =>
  [...values].map((each) => `'${each}'`).join(", ");
/** Kept once a bot moved here with files that others may have given it on its own engine. */
const OTHERS_FILES = "others_files";
export const keepOthersFiles = (db: DatabaseSync): void => writeMeta(db, OTHERS_FILES, 1);
/** Anyone but the original owner is, or was, on this engine, or such a bot moved here. */
const SHARED = `(EXISTS (SELECT 1 FROM people)
  OR EXISTS (SELECT 1 FROM meta WHERE key = '${OTHERS_FILES}'))`;
/** Whether a file a bot here was given, or another bot sent it, may be someone else's. */
export const othersFiles = (db: DatabaseSync): boolean =>
  db.prepare(`SELECT 1 WHERE ${SHARED}`).get() !== undefined;
/** The files of an item's bot that came with it as it was imported. */
const IMPORTED = `SELECT 1 FROM bot_references WHERE imported = 1 AND removed_at IS NULL
  AND bot_id = (SELECT bot_id FROM tasks WHERE id = items.task_id)`;
/** The path an item read, as its program names it, goes through a folder of that name. */
const under = (folder: string) =>
  `'/' || replace(trim(detail_json ->> '$'), '\\', '/') LIKE '%/${folder}/%'`;
// The first of a turn's calls that showed its bot something from outside: a command, a web page or
// another server's tool, or one of the engine's that may. What a command or another server's tool
// showed can't be told, so each counts. One the person was asked about counts by their answer. In
// real work a helper that started without asking brought nothing by itself: each of its own calls
// counts as the bot's do. In any other run its calls aren't all told of, so its start counts.
// Reading a file someone else may have given the bot counts too: one that came with an imported bot, or
// may have, and, once anyone else was on the engine or on one a bot moved here from, each it was
// given or another bot sent it, as nothing keeps whose those were. A search of files says none it
// read, so with any such file it counts.
const SQL_BROUGHT = `SELECT CASE WHEN kind = 'command' THEN 'command'
    WHEN kind = 'search' OR title IN (${inList(WEB_TOOLS)}) THEN 'page' ELSE 'words' END AS how
  FROM items WHERE turn_id = ?1 AND (?2 IS NULL OR id = ?2)
    AND kind NOT IN ('file_change', 'thinking')
    AND CASE WHEN engine_tool IS NOT NULL
      THEN engine_tool NOT IN (${inList(ENGINE_INSIDE)})
        AND (engine_tool <> 'read_task'
          OR COALESCE(json_extract(input_json, '$.task_id'), task_id) <> task_id)
      ELSE title NOT IN (${inList(INSIDE)})
        AND NOT (kind = 'tool_call' AND title IN (${inList(HELPER_TOOLS)})
          AND EXISTS (SELECT 1 FROM turns JOIN messages ON messages.id = turns.message_id
            WHERE turns.id = items.turn_id AND messages.work IS NOT NULL))
        AND NOT EXISTS (SELECT 1 FROM requests
          WHERE requests.turn_id = items.turn_id AND requests.item_id = items.id)
        OR title = 'Read' AND status <> 'failed'
          AND (${SHARED} AND (${under(REFERENCES_FOLDER)} OR ${under(RECEIVED_FOLDER)})
            OR ${under(REFERENCES_FOLDER)} AND EXISTS (${IMPORTED} AND (items.files_read_json IS NULL
              OR name IN (SELECT value ->> 'name' FROM json_each(items.files_read_json)))))
        OR title IN ('Grep', 'LSP') AND (${SHARED} OR EXISTS (${IMPORTED})) END
  ORDER BY ordinal LIMIT 1`;

/** Keeps what the turn's calls brought into its chat: those that ended, or `itemId`'s alone. */
export function broughtByCalls(
  db: DatabaseSync,
  taskId: string,
  turnId: string,
  itemId: string | null = null,
): void {
  const how = db.prepare(SQL_BROUGHT).get(turnId, itemId)?.how;
  if (how !== undefined) broughtIn(db, taskId, how as Outside);
}

/** The prefix of the id of a card the engine puts up for a call of one of its own tools. */
export const ENGINE_CARD = "tool-";

/** The option id the agents take as declining a request. */
export const DECLINE = "decline";

type Asked = Pick<AgentRequest, "id" | "kind" | "action" | "stopAsking">;

/**
 * What a yes to an approval lets into its chat; undefined for nothing. A changed file lets nothing
 * in, and an engine's own tool counts as it is called.
 */
export function letInByYes({ id, kind, action, stopAsking }: Asked): Outside | undefined {
  if (kind !== "approval" || stopAsking !== undefined) return undefined;
  if (action === undefined && id.startsWith(ENGINE_CARD)) return undefined;
  if (action?.kind === "file_change" || action?.kind === "access") return undefined;
  if (action?.kind === "tool" && WEB_TOOLS.has(action.tool ?? "")) return "page";
  return action?.kind === "command" ? "command" : "words";
}

/**
 * Keeps what an approval the person gave lets into the chat, from that moment: the call it allows
 * may read at once.
 */
export function broughtByYes(
  db: DatabaseSync,
  taskId: string,
  { optionId, ...request }: Asked & { optionId: unknown },
): void {
  if (typeof optionId !== "string" || DECLINES.has(optionId)) return;
  const how = letInByYes(request);
  if (how !== undefined) broughtIn(db, taskId, how);
}

/**
 * The bot was removed, or its folder is missing or can't be told to be its own: its links end, and
 * with them the chats on them. In the commit that says so, as its row can outlive it: a restored bot,
 * or another under its id, has no link. What was open on them ends as after any unlink, at the next
 * `Chat.sweep`.
 */
export function forgetBotChat(db: DatabaseSync, botId: string): void {
  db.prepare("DELETE FROM chat_links WHERE bot_id = ?").run(botId);
}

/**
 * Ends the links of everyone removed from the team, and the chats on them. The row of a person
 * says so and stays, so this reads the same whenever it is called again.
 */
export function forgetRemovedPeople(db: DatabaseSync): void {
  db.prepare(
    "DELETE FROM chat_links WHERE person_id IN (SELECT id FROM people WHERE removed_at IS NOT NULL)",
  ).run();
}
