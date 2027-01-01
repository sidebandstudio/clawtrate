import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, linkSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot } from "../src/bots/index.ts";
import { ConnectionPerson } from "../src/connections/record.ts";
import { openRecord, type EngineRecord, type RecordOptions } from "../src/index.ts";
import { asideName, copyName, WRITTEN_FILE } from "../src/record-copy.ts";
import { ENGINE_ID, MIGRATIONS, migrateTo, openDatabase } from "../src/schema.ts";
import type { Scope } from "../src/wire/frames.ts";

/** A record with only the latest migration undone: a chat from Slack or Discord had one thread. */
export const BEFORE_LAST_MIGRATION = `ALTER TABLE chat_threads RENAME TO chat_threads_since;
  CREATE TABLE chat_threads (
    link_id TEXT NOT NULL REFERENCES chat_links (id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL,
    task_id TEXT NOT NULL UNIQUE REFERENCES tasks (id) ON DELETE CASCADE,
    last_at INTEGER NOT NULL,
    PRIMARY KEY (link_id, thread_id)
  );
  INSERT INTO chat_threads SELECT * FROM chat_threads_since;
  DROP TABLE chat_threads_since;`;
/** No change kept that its check had no answer. */
export const BEFORE_UNCHECKED = `${BEFORE_LAST_MIGRATION} ALTER TABLE task_changes DROP COLUMN unchecked;`;
const BEFORE_APP_WIDGETS = `${BEFORE_UNCHECKED}
  DROP INDEX app_records_by_collection; ALTER TABLE widgets DROP COLUMN app_json;`;
const BEFORE_WIDGETS = `${BEFORE_APP_WIDGETS} DROP TABLE widgets; ALTER TABLE devices DROP COLUMN shows_widgets;`;
const BEFORE_SKIP = `${BEFORE_WIDGETS} ALTER TABLE check_ins DROP COLUMN skip_at;
  ALTER TABLE check_ins DROP COLUMN skip_through;
  ALTER TABLE check_ins DROP COLUMN moved_through;`;
/** Routines kept no files before `ROUTINE_FILES_MIGRATION`. */
export const BEFORE_ROUTINE_FILES = `${BEFORE_SKIP} DROP TABLE check_in_files; ALTER TABLE files DROP COLUMN for_routine;`;
/** No message named the app it was written from. */
const BEFORE_APP_MESSAGES = `${BEFORE_ROUTINE_FILES} ALTER TABLE messages DROP COLUMN app_id;`;
/** No app was kept before its migration (`APPS_MIGRATION`). */
const BEFORE_APPS = `${BEFORE_APP_MESSAGES} DROP TABLE app_access; DROP TABLE app_changes; DROP TABLE app_removed_records; DROP TABLE app_records;
  DROP TABLE app_versions; DROP TABLE apps;`;
const BEFORE_SAVED_ANSWERS = `${BEFORE_APPS} DROP TABLE saved_answers;`;
/** Before team chat receipts could be found by task id. */
export const BEFORE_TEAM_CHAT_RECEIPT = `${BEFORE_SAVED_ANSWERS} DROP INDEX receipts_by_team_chat;`;
/** Before a routine kept its original team destination. */
export const BEFORE_TEAM_ROUTINE = `${BEFORE_TEAM_CHAT_RECEIPT} DROP VIEW team_routine_chats; ALTER TABLE check_ins DROP COLUMN team_hold; ALTER TABLE check_ins DROP COLUMN team_confirm_chat; ALTER TABLE check_ins DROP COLUMN team_target;`;
/** Before each run kept what its program said it ran on. */
export const BEFORE_RUN_REPORT = `${BEFORE_TEAM_ROUTINE} ALTER TABLE turns DROP COLUMN ran_model; ALTER TABLE turns DROP COLUMN ran_effort;`;
/** No retry kept the weekly limit that stopped it before `RETRY_WEEK_MIGRATION`. */
export const BEFORE_RETRY_WEEK = `${BEFORE_RUN_REPORT} ALTER TABLE retries DROP COLUMN week_json;`;
/** A search went through every message for each page before `SEARCH_ORDER_MIGRATION`. */
export const BEFORE_SEARCH_ORDER = `${BEFORE_RETRY_WEEK} DROP INDEX messages_by_time;`;
/** No record kept who made the code a device joined with before `MADE_BY_MIGRATION`. */
export const BEFORE_MADE_BY = `${BEFORE_SEARCH_ORDER} ALTER TABLE devices DROP COLUMN made_by;`;
/** Every mark was the chat's own, for everyone, before its migration (`UNREAD_CHATS_MIGRATION`). */
export const BEFORE_UNREAD_CHATS = `${BEFORE_MADE_BY} DROP TABLE unread_chats;`;
/** No record kept whose a routine of several people's words is before `KEPT_FOR_MIGRATION`. */
export const BEFORE_KEPT_FOR = `${BEFORE_UNREAD_CHATS} ALTER TABLE check_ins DROP COLUMN kept_for;`;
/**
 * No record kept the bots others deleted, or which device a bot was changed from, before its
 * migration (`DELETED_BOTS_MIGRATION`).
 */
export const BEFORE_DELETED_BOTS = `${BEFORE_KEPT_FOR} DROP TABLE deleted_bots;
  ALTER TABLE bot_changes DROP COLUMN device_id;
  ALTER TABLE bot_changes DROP COLUMN device_name;
  ALTER TABLE bot_changes DROP COLUMN devices_differ;`;
/** No bot could read its linked Slack channel before its migration (`CHANNEL_READ_MIGRATION`). */
export const BEFORE_CHANNEL_READ = `${BEFORE_DELETED_BOTS}
  ALTER TABLE chat_links DROP COLUMN reads;
  ALTER TABLE chat_events DROP COLUMN read_of; ALTER TABLE chat_events DROP COLUMN read_at;
  ALTER TABLE chat_events DROP COLUMN read_count; ALTER TABLE chat_events DROP COLUMN read_last;`;
/** No record kept who changed what of a bot before its migration (`BOT_CHANGES_MIGRATION`). */
export const BEFORE_BOT_CHANGES = `${BEFORE_CHANNEL_READ}
  DROP TABLE bot_changes; ALTER TABLE turns DROP COLUMN files_before;`;
/** No message kept a bot's change to a setting beside its sentence before `SETTING_LINES_MIGRATION`. */
export const BEFORE_SETTING_LINES = `${BEFORE_BOT_CHANGES}
  DROP INDEX messages_by_change; ALTER TABLE messages DROP COLUMN change_json;`;
/** No bot had tools it asks about before each use before `ASK_FIRST_MIGRATION`. */
export const BEFORE_ASK_FIRST = `${BEFORE_SETTING_LINES}
  ALTER TABLE bots DROP COLUMN ask_first_json;`;
/** Before its migration (`T3_WATCH_MIGRATION`), no record kept what became of a T3 Code thread. */
export const BEFORE_T3_WATCH = `${BEFORE_ASK_FIRST} DROP INDEX t3_calls_watched;
  ALTER TABLE t3_calls DROP COLUMN watch;
  ALTER TABLE t3_calls DROP COLUMN told_waiting;`;
/** Every one-time routine that didn't run came at the weekly limit before `DAY_SKIPPED_MIGRATION`. */
export const BEFORE_DAY_SKIPPED = `${BEFORE_T3_WATCH} ALTER TABLE check_ins DROP COLUMN skipped_daily;`;
/** Before theirs (`MAIL_HISTORY_MIGRATION`), no entry of an access log knew its email's card. */
export const BEFORE_MAIL_HISTORY = `${BEFORE_DAY_SKIPPED} DROP INDEX connection_log_by_press;
  ALTER TABLE connection_log DROP COLUMN request_id;
  ALTER TABLE connection_log DROP COLUMN pressed_by;
  ALTER TABLE connection_log DROP COLUMN unconfirmed;`;
/** Before theirs (`WORK_MIGRATION`), no message from Slack or Discord started real work. */
export const BEFORE_CHAT_WORK = `${BEFORE_MAIL_HISTORY} DROP INDEX chat_events_by_message; DROP INDEX turns_under_way;
  ALTER TABLE chat_links DROP COLUMN work; ALTER TABLE messages DROP COLUMN work;
  ALTER TABLE tasks DROP COLUMN outside;`;
/** Before its migration (`MAC_LEVEL_MIGRATION`), every bot that could use its Mac could control it. */
export const BEFORE_MAC_LEVEL = `${BEFORE_CHAT_WORK}
  ALTER TABLE bots DROP COLUMN mac_view_only; ALTER TABLE bots DROP COLUMN mac_level_change;`;
/** No call to T3 Code was kept, nor its switch, before its migration (`T3_CODE_MIGRATION`). */
export const BEFORE_T3_CODE = `${BEFORE_MAC_LEVEL}
  DROP TABLE t3_calls; ALTER TABLE settings DROP COLUMN t3_code;`;
/** No account's access log had a device's lines before their migration (`DEVICE_MARK_MIGRATION`). The table keeps what it allows. */
export const BEFORE_DEVICE_MARKS = `${BEFORE_T3_CODE} DELETE FROM connection_log WHERE device_id IS NOT NULL;`;
/** Before their migration (`CHAT_SIGNS_MIGRATION`), no record kept what a thread still shows. */
export const BEFORE_CHAT_SIGNS = `${BEFORE_DEVICE_MARKS} DROP TABLE chat_signs;`;
/** No file was kept for a taken-back message before its migration (`KEPT_FILES_MIGRATION`). */
export const BEFORE_KEPT_FILES = `${BEFORE_CHAT_SIGNS} ALTER TABLE files DROP COLUMN kept_at;`;
/**
 * No try on an account that isn't connected was kept before `UNKNOWN_ACCOUNT_MIGRATION`, nor which
 * carried words aren't known to be one person's, who named a task or which refusals came at once.
 */
export const BEFORE_UNKNOWN_ACCOUNTS = `${BEFORE_KEPT_FILES} DROP TABLE unknown_account_log;
  ALTER TABLE messages DROP COLUMN unproven; ALTER TABLE handoffs DROP COLUMN unproven;
  ALTER TABLE check_ins DROP COLUMN unproven; ALTER TABLE turns DROP COLUMN read_unproven;
  ALTER TABLE tasks DROP COLUMN title_person;
  ALTER TABLE connection_log DROP COLUMN at_once;`;
/** No bot had a weekly limit before its migration (`WEEK_LIMIT_MIGRATION`). */
export const BEFORE_WEEK_LIMIT = `${BEFORE_UNKNOWN_ACCOUNTS}
  DROP INDEX run_use_by_bot; ALTER TABLE receipts DROP COLUMN refused_detail_json;
  ALTER TABLE bots DROP COLUMN week_tokens; ALTER TABLE bots DROP COLUMN week_pause;
  ALTER TABLE bots DROP COLUMN week_until; ALTER TABLE bots DROP COLUMN week_told_at;
  ALTER TABLE bots DROP COLUMN week_told_tokens; ALTER TABLE bots DROP COLUMN week_uncounted_at;
  ALTER TABLE bots DROP COLUMN week_skipped_at; ALTER TABLE bots DROP COLUMN week_skipped_tokens;
  ALTER TABLE check_ins DROP COLUMN week_skipped_slot;`;
/** No file was kept for an email's card before its migration (`CARD_FILES_MIGRATION`). */
export const BEFORE_CARD_FILES = `${BEFORE_WEEK_LIMIT} ALTER TABLE files DROP COLUMN request_id;`;
/** Before theirs (`CHAT_SERVICE_MIGRATION`), no record kept the channel service's rows. */
export const BEFORE_CHAT_SERVICE = `${BEFORE_CARD_FILES} DROP TABLE chat_cards; DROP TABLE chat_posts;
  DROP TABLE chat_offers; DROP TABLE chat_files; DROP TABLE chat_service_links;
  ALTER TABLE chat_events DROP COLUMN others; ALTER TABLE chat_events DROP COLUMN audience;`;
/** Before their migration (`CHAT_MIGRATION`), no record kept Slack or Discord chats. */
export const BEFORE_CHATS = `${BEFORE_CHAT_SERVICE} DROP TABLE chat_events; DROP TABLE chat_threads; DROP TABLE chat_links;
  DROP INDEX messages_by_service; ALTER TABLE messages DROP COLUMN via;
  ALTER TABLE turns DROP COLUMN read_service; ALTER TABLE turns DROP COLUMN used_account;`;
/** No bot team was kept before its migration (`BOT_TEAMS_MIGRATION`). */
export const BEFORE_BOT_TEAMS = `${BEFORE_CHATS}
  DROP TABLE bot_team_chats; DROP TABLE bot_team_members; DROP TABLE bot_teams;`;
/** Before migration 99, no record kept when a waiting call was given its reply. */
export const BEFORE_GIVEN_AT = `${BEFORE_BOT_TEAMS} ALTER TABLE handoffs DROP COLUMN given_at;`;
/** Before migration 98, what a run used was kept only beside its task. */
export const BEFORE_RUN_USE = `${BEFORE_GIVEN_AT} DROP TABLE run_use;`;
/** Before migration 97, no record kept a team's people, nor whose a device, a reply, a chat, an answer or a file was. */
export const BEFORE_PEOPLE = `${BEFORE_RUN_USE} DROP TABLE people; ALTER TABLE devices DROP COLUMN person_id;
  ALTER TABLE handoffs DROP COLUMN person_id; ALTER TABLE handoffs DROP COLUMN allowed;
  DROP INDEX tasks_by_person; ALTER TABLE tasks DROP COLUMN person_id;
  ALTER TABLE requests DROP COLUMN answered_by; ALTER TABLE files DROP COLUMN person_id;`;
/** A person of the team, a stand-in written into the row: with one, the engine has a team. */
export function addPerson(db: DatabaseSync, id = "sam", role = "member", addedAt = 1): void {
  db.prepare("INSERT INTO people (id, name, role, added_at) VALUES (?, ?, ?, ?)").run(
    id,
    id,
    role,
    addedAt,
  );
}
/**
 * A device the record holds as `person`'s or nobody's, and its token: a stand-in, served after.
 * Nobody's is from before the team, unless `joinedAt` says otherwise.
 */
export function addDevice(
  record: EngineRecord,
  db: DatabaseSync,
  person: string | null,
  scopes: Scope[],
  ownerDevice = false,
  joinedAt = person === null ? 0 : Date.now(),
): string {
  const token = randomBytes(32).toString("base64url");
  const id = randomUUID();
  const rows = record.deviceRows();
  rows.setSharing(true);
  rows.insert({
    id,
    name: "Phone",
    scopes,
    tokenHash: createHash("sha256").update(token).digest("hex"),
    host: null,
    createdAt: joinedAt,
    lastSeenAt: Date.now(),
    claimed: true,
    pushAddress: null,
    pushChoices: null,
    pushKey: null,
  });
  db.prepare("UPDATE devices SET person_id = ?, owner_device = ? WHERE id = ?").run(
    person,
    ownerDevice ? 1 : 0,
    id,
  );
  return token;
}
/**
 * Before migration 96, every hand-off had the turn whose call made it, and no message was handed
 * straight to another bot. The hand-offs of such messages have no place in the older table.
 */
export const BEFORE_HAND_TO = `${BEFORE_PEOPLE}
  CREATE TABLE handoffs_before (
    task_id TEXT PRIMARY KEY,
    source_task_id TEXT NOT NULL,
    source_turn_id TEXT NOT NULL,
    tool TEXT NOT NULL CHECK (tool IN ('message_bot', 'start_task')),
    bot_id TEXT NOT NULL,
    turn_id TEXT,
    stop TEXT CHECK (stop IN ('pending', 'cancelled', 'finished', 'refused', 'uncertain',
      'stopped')),
    reply_back INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO handoffs_before SELECT task_id, source_task_id, source_turn_id, tool, bot_id, turn_id,
    stop, reply_back FROM handoffs WHERE tool <> 'person' ORDER BY rowid;
  DROP TABLE handoffs;
  ALTER TABLE handoffs_before RENAME TO handoffs;
  CREATE INDEX handoffs_by_source_turn ON handoffs (source_turn_id);
  CREATE INDEX handoffs_by_turn ON handoffs (turn_id);
  ALTER TABLE messages DROP COLUMN handed_to_json;`;
/** Before migration 95, no message kept the first one its work came from. */
export const BEFORE_FIRST_MESSAGES = `${BEFORE_HAND_TO} ALTER TABLE messages DROP COLUMN first_message_id; DROP TABLE message_starts;`;
/** Clears what no record before migration 95 kept, for one taken back to an earlier schema. */
export const WITHOUT_FIRST_MESSAGES = `UPDATE messages SET first_message_id = NULL; DELETE FROM message_starts;
  UPDATE events SET payload_json = json_remove(payload_json, '$.firstMessageId')
    WHERE json_extract(payload_json, '$.firstMessageId') IS NOT NULL;`;
/** Before migration 94, a reply that came back was found by reading through its whole task. */
export const BEFORE_REPLY_INDEX = `${BEFORE_FIRST_MESSAGES} DROP INDEX messages_by_from_task;`;
/** No skill was shared between bots before its migration (`LIBRARY_MIGRATION`). */
export const BEFORE_LIBRARY = `${BEFORE_REPLY_INDEX} DROP TABLE library_copies; DROP TABLE library_switches; DROP TABLE library_files; DROP TABLE library_versions; DROP TABLE library_skills;`;
/** No device kept where it runs, nor the record that one ever connected, before migration 92. */
export const BEFORE_JOINED = `${BEFORE_LIBRARY}
  ALTER TABLE devices DROP COLUMN here; DELETE FROM meta WHERE key = 'joined';`;
/** No bot dropped in a move kept the join it went to before migration 91. */
export const BEFORE_ARRIVAL_JOINS = `${BEFORE_JOINED} ALTER TABLE bots DROP COLUMN arrival_join;`;
/**
 * No bot had a limit on its runs before its migration. The check-in tables keep the run statuses they
 * allow: nothing before it wrote the new one.
 */
export const BEFORE_RUN_LIMIT = `${BEFORE_ARRIVAL_JOINS}
  DROP INDEX messages_runs_used; ALTER TABLE messages DROP COLUMN runs_used;
  DROP INDEX turns_by_start; DROP TABLE deleted_runs;
  ALTER TABLE bots DROP COLUMN runs_a_day; ALTER TABLE check_ins DROP COLUMN asked_for;`;
/** No bot kept when each of its allowed actions was allowed before migration 89. */
export const BEFORE_ALLOWED_AT = `${BEFORE_RUN_LIMIT}
  ALTER TABLE bots DROP COLUMN allowed_at_json; ALTER TABLE bots DROP COLUMN kept_always_json;`;
/** No bot was kept as arrived from a machine's move before migration 88. */
export const BEFORE_ARRIVED = `${BEFORE_ALLOWED_AT} ALTER TABLE bots DROP COLUMN arrived;`;
/** No bot was kept as dropped in a move its home hadn't confirmed before migration 87. */
export const BEFORE_MOVE_ARRIVALS = `${BEFORE_ARRIVED} ALTER TABLE bots DROP COLUMN arrival_unconfirmed;`;
/** No item said which of the files a person gave the bot it read before migration 86. */
export const BEFORE_FILES_READ = `${BEFORE_MOVE_ARRIVALS} ALTER TABLE items DROP COLUMN files_read_json;`;
/** Before migration 85, no message or routine kept who it was from. */
export const BEFORE_SPEAKERS = `${BEFORE_FILES_READ} ALTER TABLE messages DROP COLUMN person_id; ALTER TABLE messages DROP COLUMN allowed;
  ALTER TABLE check_ins DROP COLUMN person_id; ALTER TABLE check_ins DROP COLUMN allowed;`;
/** No file given to a bot said that it came with an import before migration 84. */
export const BEFORE_IMPORTED_FILES = `${BEFORE_SPEAKERS} ALTER TABLE bot_references DROP COLUMN imported;`;
/** Nothing of what a run used was kept before migration 83. */
export const BEFORE_USAGE = `${BEFORE_IMPORTED_FILES}
  DROP TABLE turn_usage; DROP TABLE conversation_usage; DELETE FROM meta WHERE key = 'usage_counted_from';`;
/** No request named the work item it is for before migration 82. */
export const BEFORE_REQUEST_ITEMS = `${BEFORE_USAGE} ALTER TABLE requests DROP COLUMN item_id;`;
/** Before a disconnect could wait for Google, no account carried a pending removal. */
export const BEFORE_PENDING_REMOVAL = `${BEFORE_REQUEST_ITEMS} ALTER TABLE connections DROP COLUMN revoke_pending;`;
/** Before personal devices, the record did not say which pairings belonged to the owner. */
export const BEFORE_OWNER_DEVICES = `${BEFORE_PENDING_REMOVAL} ALTER TABLE devices DROP COLUMN owner_device;`;
/** No routine kept what a bot's own change to it replaced before migration 78. */
export const BEFORE_ROUTINE_UNDO = `${BEFORE_OWNER_DEVICES} ALTER TABLE check_ins DROP COLUMN undo_json;`;
/** No change a bot made to its own settings from its chat was kept before migration 77. */
export const BEFORE_SETTING_CHANGES = `${BEFORE_ROUTINE_UNDO} DROP TABLE setting_changes; ALTER TABLE bots DROP COLUMN instructions_rev;`;
/** No record said which files in a bot's references/ a person gave before migration 76. */
export const BEFORE_BOT_REFERENCES = `${BEFORE_SETTING_CHANGES} DROP TABLE bot_references;`;
/** No task or routine kept the chain of starts above it before migration 75. */
export const BEFORE_TASK_CHAINS = `${BEFORE_BOT_REFERENCES} ALTER TABLE tasks DROP COLUMN chain_json; ALTER TABLE check_ins DROP COLUMN chain_json;`;
/** No task kept when a person marked it unread before migration 74. */
export const BEFORE_MARKED_UNREAD = `${BEFORE_TASK_CHAINS} ALTER TABLE tasks DROP COLUMN marked_unread_at;`;
/** A make kept no line to say once its bot settles before migration 73. */
export const BEFORE_MADE_LINES = `${BEFORE_MARKED_UNREAD} ALTER TABLE bot_makes DROP COLUMN line_json;`;
/** No grant kept the sequence that set it before migration 72. Migration 71 needs no undo. */
export const BEFORE_GRANT_SINCE = `${BEFORE_MADE_LINES} ALTER TABLE connection_grants DROP COLUMN since;`;
/** Earlier messages keep only the text of a missed run, before migration 70. */
export const BEFORE_MISSED_RUNS = `${BEFORE_GRANT_SINCE} ALTER TABLE messages DROP COLUMN missed_run_json;`;
/** No account kept its Google subject or lost scopes before migration 69. */
export const BEFORE_SUBJECT_KEYS = `${BEFORE_MISSED_RUNS} DROP INDEX connections_by_subject; ALTER TABLE connections DROP COLUMN subject_key; ALTER TABLE connections DROP COLUMN scope_loss_json;`;
/** Bots kept no actions allowed for good before migration 68. */
export const BEFORE_BOT_ALLOWED = `${BEFORE_SUBJECT_KEYS} ALTER TABLE bots DROP COLUMN allowed_json;`;
/** No message was marked a progress note before migration 67. */
export const BEFORE_PROGRESS = `${BEFORE_BOT_ALLOWED} ALTER TABLE messages DROP COLUMN progress;`;
/** No account metadata, grants or access history before migration 66. */
export const BEFORE_CONNECTIONS = `${BEFORE_PROGRESS} DROP TABLE connection_log; DROP TABLE connection_grants; DROP TABLE connections;
   ALTER TABLE bots DROP COLUMN grant_since;
   ALTER TABLE bots DROP COLUMN bot_sequence;
   ALTER TABLE receipts DROP COLUMN connection_hash;`;
/** Bots kept no tools their agent reported before migration 65. */
export const BEFORE_BOT_TOOLS = `${BEFORE_CONNECTIONS} ALTER TABLE bots DROP COLUMN tools_json;`;
/** No skill a bot learned in a turn was kept before migration 64. */
export const BEFORE_SKILL_CHANGES = `${BEFORE_BOT_TOOLS} DROP TABLE skill_changes;`;
/** Before migration 63, every hand-off belonged to a routine and used its time zone. */
export const BEFORE_HANDOFFS_WITHOUT_ROUTINE = `${BEFORE_SKILL_CHANGES}
  DROP INDEX brief_handoffs_by_task;
  ALTER TABLE brief_handoffs RENAME TO brief_handoffs_63;
  CREATE TABLE brief_handoffs (
    turn_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    check_in_id TEXT NOT NULL,
    sources_json TEXT NOT NULL,
    read_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  INSERT INTO brief_handoffs SELECT turn_id, task_id, check_in_id, sources_json, read_json,
    created_at FROM brief_handoffs_63;
  DROP TABLE brief_handoffs_63;
  CREATE INDEX brief_handoffs_by_task ON brief_handoffs (task_id);`;
/** A call of an engine tool kept no `existed` before migration 62. */
export const BEFORE_EXISTED = `${BEFORE_HANDOFFS_WITHOUT_ROUTINE} ALTER TABLE items DROP COLUMN engine_existed;`;
/** Bots had no rules before migration 61. */
export const BEFORE_BOT_RULES = `${BEFORE_EXISTED} ALTER TABLE bots DROP COLUMN rules_json;`;
/** Bots had no profile switch, nor memory items a source, before the memory's migration (60). */
export const BEFORE_MEMORY_SOURCES = `${BEFORE_BOT_RULES} ALTER TABLE bots DROP COLUMN uses_profile; DROP TABLE memory_items; DROP TABLE memory_files;`;
/** Messages kept no brief, nor runs what they were handed, before the brief's migration (59). */
export const BEFORE_PUBLISHED_BRIEFS = `${BEFORE_MEMORY_SOURCES} ALTER TABLE messages DROP COLUMN brief_json; DROP TABLE brief_handoffs;`;
/** What a person heard of a reply spoken on a call wasn't kept before migration 58. */
export const BEFORE_HEARD = `${BEFORE_PUBLISHED_BRIEFS} ALTER TABLE messages DROP COLUMN heard_up_to;`;
/** Routines had no purpose, reads or delivery before migration 57. Each earlier record builds on this one. */
export const BEFORE_BRIEFS = `${BEFORE_HEARD} ALTER TABLE check_ins DROP COLUMN purpose; ALTER TABLE check_ins DROP COLUMN reads_json; ALTER TABLE check_ins DROP COLUMN deliver_json;`;
/** Calls weren't kept before migration 56. */
export const BEFORE_CALLS = `${BEFORE_BRIEFS} DROP TABLE calls; ALTER TABLE messages DROP COLUMN call_id;`;
/** What a restart did to a turn wasn't kept before migration 55. */
export const BEFORE_RECOVERY = `${BEFORE_CALLS} ALTER TABLE turns DROP COLUMN recovery_json; ALTER TABLE requests DROP COLUMN closed_by_restart;`;
/** Deleted routines weren't kept for Undo, nor routines' changes marked, before migration 54. */
export const BEFORE_REMOVED_ROUTINES = `${BEFORE_RECOVERY} ALTER TABLE check_ins DROP COLUMN removed_at; ALTER TABLE check_ins DROP COLUMN change_id;`;
/** Turns' attempts weren't kept before migration 53. */
export const BEFORE_TURN_ATTEMPTS = `${BEFORE_REMOVED_ROUTINES} DROP TABLE turn_attempts;`;
/** Engine calls weren't marked on items before migration 52. */
export const BEFORE_ENGINE_CALLS = `${BEFORE_TURN_ATTEMPTS} ALTER TABLE items DROP COLUMN engine_tool; ALTER TABLE items DROP COLUMN engine_title;`;
/** Quotes weren't kept on messages before migration 51. */
export const BEFORE_QUOTES = `${BEFORE_ENGINE_CALLS} ALTER TABLE messages DROP COLUMN quotes_json;`;
/** Refusals' kinds weren't kept before migration 50. Each earlier record builds on this one. */
export const BEFORE_REFUSAL_KINDS =
  BEFORE_QUOTES + " ALTER TABLE receipts DROP COLUMN refused_kind;";
/** Permissions weren't kept before migration 49. */
export const BEFORE_COMPUTER =
  BEFORE_REFUSAL_KINDS +
  " ALTER TABLE bots DROP COLUMN can_use_mac; ALTER TABLE tasks DROP COLUMN can_use_mac;";
export const BEFORE_ANSWERS = BEFORE_COMPUTER + " ALTER TABLE messages DROP COLUMN answers_json;";

/**
 * Takes what an approval asks to do and when a request was answered back out, for a test that
 * stands in for a record from before them.
 */
export const BEFORE_REQUEST_ACTIONS =
  BEFORE_ANSWERS +
  " ALTER TABLE requests DROP COLUMN action_json; ALTER TABLE requests DROP COLUMN answered_at;";

/**
 * Takes replies that come back to the task that started theirs back out, for a test that stands in
 * for a record from before them.
 */
export const BEFORE_REPLY_BACK =
  BEFORE_REQUEST_ACTIONS +
  " ALTER TABLE handoffs DROP COLUMN reply_back; ALTER TABLE messages DROP COLUMN from_task;";

/**
 * Takes the machines bots work on back out, for a test that stands in for a record from before
 * them. The check-in tables keep the run statuses they allow: nothing before wrote the new one.
 */
export const BEFORE_MACHINES =
  BEFORE_REPLY_BACK +
  " DROP TABLE machines_ended; ALTER TABLE bots DROP COLUMN works_on; ALTER TABLE bots DROP COLUMN subscription_chosen; ALTER TABLE turns DROP COLUMN works_on;";

/**
 * Takes the folder a task's saved conversation was made in back out, for a test that stands in for
 * a record from before it.
 */
export const BEFORE_AGENT_HOME = `${BEFORE_MACHINES} ALTER TABLE tasks DROP COLUMN agent_home;`;

/** Takes the work items' changes back out, for a test that stands in for a record from before them. */
export const BEFORE_ITEM_CHANGES = `${BEFORE_AGENT_HOME} ALTER TABLE items DROP COLUMN changes_json;`;

/** Takes where messages came into their turns back out, for a test that stands in for a record from before it. */
export const BEFORE_MESSAGE_PLACE = `${BEFORE_ITEM_CHANGES} ALTER TABLE messages DROP COLUMN calls_before;`;

/** Takes the push key's migration back out, for a test that stands in for a record from before it. */
export const BEFORE_PUSH_KEY = `${BEFORE_MESSAGE_PLACE} ALTER TABLE devices DROP COLUMN push_key_json;`;

/** Takes the replies' references back out, for a test that stands in for a record from before them. */
export const BEFORE_REPLIES = `${BEFORE_PUSH_KEY} ALTER TABLE messages DROP COLUMN reply_json; DROP INDEX receipts_by_started_message;`;

/** Takes the retries' table back out, for a test that stands in for a record from before it. */
export const BEFORE_RETRIES = `${BEFORE_REPLIES} DROP TABLE retries; DROP TABLE turn_homes;`;

/** Takes the work items' times back out, for a test that stands in for a record from before them. */
export const BEFORE_ITEM_TIMES = `${BEFORE_RETRIES} ALTER TABLE items DROP COLUMN started_at; ALTER TABLE items DROP COLUMN ended_at;`;

/** Takes the started tasks' bindings back out, for a test that stands in for a record from before them. */
export const BEFORE_HANDOFFS = `${BEFORE_ITEM_TIMES} DROP TABLE handoffs;`;

/** Takes the made homes' migration back out, for a test that stands in for a record from before it. */
export const BEFORE_MADE_HOME = `${BEFORE_HANDOFFS} ALTER TABLE subscriptions DROP COLUMN home_made; ALTER TABLE subscriptions DROP COLUMN made_identity; DROP TABLE subscription_removals;`;

/**
 * Takes the model choice's migration back out, for a test that stands in for a record from before
 * it. The turns' table keeps the failure kinds it allows: nothing before it wrote one.
 */
export const BEFORE_MODEL_CHOICE = `${BEFORE_MADE_HOME} ALTER TABLE turns DROP COLUMN failure_choice; ALTER TABLE bots DROP COLUMN model_subscription;`;

/**
 * Takes the turn's subscription's migration back out, for a test that stands in for a record from
 * before it. The turns' table keeps the failure kind it allows: nothing before it wrote one.
 */
export const BEFORE_TURN_SUBSCRIPTION = `${BEFORE_MODEL_CHOICE} ALTER TABLE turns DROP COLUMN subscription_id;`;

/** Takes the push choices' migration back out, for a test that stands in for a record from before it. */
export const BEFORE_PUSH_CHOICES = `${BEFORE_TURN_SUBSCRIPTION} ALTER TABLE devices DROP COLUMN push_choices_json;`;

/** Takes the item input's migration back out, for a test that stands in for a record from before it. */
export const BEFORE_ITEM_INPUT = `${BEFORE_PUSH_CHOICES} ALTER TABLE items DROP COLUMN input_json;`;

/** Takes the message command's migration back out, for a test that stands in for a record from before it. */
export const BEFORE_MESSAGE_COMMAND = `${BEFORE_ITEM_INPUT} ALTER TABLE messages DROP COLUMN command_id;`;

/** Takes the started task's migration back out, for a test that stands in for a record from before it. */
export const BEFORE_STARTED_TASK = `${BEFORE_MESSAGE_COMMAND} ALTER TABLE items DROP COLUMN started_task_id;`;

/** Takes the push address's migration back out, for a test that stands in for a record from before it. */
export const BEFORE_PUSH_ADDRESS = `${BEFORE_STARTED_TASK} ALTER TABLE devices DROP COLUMN push_address;`;

/** Takes the closed bots' migration back out, for a test that stands in for a record from before it. */
export const BEFORE_CLOSED_TO = `${BEFORE_PUSH_ADDRESS} ALTER TABLE bots DROP COLUMN closed_to_json;`;

/** Takes the failure detail's migration back out, for a test that stands in for a record from before it. */
export const BEFORE_FAILURE_DETAIL = `${BEFORE_CLOSED_TO} ALTER TABLE turns DROP COLUMN failure_detail;`;

/** Takes the picture count's migration back out, for a test that stands in for a record from before it. */
export const BEFORE_PICTURE_REV = `
  ${BEFORE_FAILURE_DETAIL}
  ALTER TABLE bots DROP COLUMN picture_rev;
  DROP TABLE purged_picture_revs;
`;

/** Takes the kept commands' migration back out, for a test that stands in for a record from before it. */
export const BEFORE_KEPT_COMMANDS = `
  ${BEFORE_PICTURE_REV}
  ALTER TABLE bots DROP COLUMN label;
  ALTER TABLE messages DROP COLUMN reactions_json;
  DROP TABLE settings;
  ALTER TABLE turns DROP COLUMN stop_reason;
  DROP INDEX messages_handed;
`;

/** Takes the home identity's migration back out, for a test that stands in for a record from before it. */
export const BEFORE_HOME_IDENTITY = `
  ${BEFORE_KEPT_COMMANDS}
  ALTER TABLE subscriptions DROP COLUMN home_identity;
  ALTER TABLE subscriptions DROP COLUMN home_changed;
`;

/** Takes the bot makes' migration back out, for a test that stands in for a record from before it. */
export const BEFORE_BOT_MAKES = `
  ${BEFORE_HOME_IDENTITY}
  DROP TABLE bot_makes;
  ALTER TABLE bots DROP COLUMN client_changed;
  ALTER TABLE messages DROP COLUMN line_json;
`;

/** Takes the handover mark's migration back out, for a test that stands in for a record from before it. */
export const BEFORE_HANDED = `${BEFORE_BOT_MAKES} ALTER TABLE messages DROP COLUMN handed_at;`;

/** Takes the client's mark's migration back out, for a test that stands in for a record from before it. */
export const BEFORE_CLIENT_MARK = `${BEFORE_HANDED} ALTER TABLE messages DROP COLUMN by_client; ALTER TABLE receipts DROP COLUMN refused_for;`;

/** Takes the message links' migration back out, for a test that stands in for a record from before it. */
export const BEFORE_MESSAGE_LINKS = `${BEFORE_CLIENT_MARK} ALTER TABLE messages DROP COLUMN links_json;`;

/** Takes the agents' lists' migration back out, for a test that stands in for a record from before it. */
export const BEFORE_AGENT_COMMANDS = `
  ${BEFORE_MESSAGE_LINKS}
  ALTER TABLE bots DROP COLUMN commands_json;
  ALTER TABLE bots DROP COLUMN commands_at;
  ALTER TABLE bots DROP COLUMN commands_under;
  ALTER TABLE bots DROP COLUMN commands_rev;
`;

/** Takes the task changes' migration back out, for a test that stands in for a record from before it. */
export const BEFORE_TASK_CHANGES = `
  ${BEFORE_AGENT_COMMANDS}
  DROP TABLE task_changes;
  ALTER TABLE tasks DROP COLUMN changed_files;
  ALTER TABLE tasks DROP COLUMN files_rev;
  ALTER TABLE tasks DROP COLUMN files_cut;
`;

/**
 * Takes the models' migration back out, for a test that stands in for a record from before it. The
 * turns' table keeps the failure kind it allows: nothing before it wrote one.
 */
export const BEFORE_MODELS = `
  ${BEFORE_TASK_CHANGES}
  ALTER TABLE subscription_state DROP COLUMN models_seen_json;
  ALTER TABLE bots DROP COLUMN fast;
  ALTER TABLE tasks DROP COLUMN model;
  ALTER TABLE tasks DROP COLUMN effort;
  ALTER TABLE tasks DROP COLUMN fast;
  ALTER TABLE tasks DROP COLUMN fast_unavailable;
  ALTER TABLE subscription_state DROP COLUMN models_json;
  ALTER TABLE subscription_state DROP COLUMN models_at;
`;

/** Takes the message files' migration back out, for a test that stands in for a record from before it. */
export const BEFORE_MESSAGE_FILES = `${BEFORE_MODELS} ALTER TABLE messages DROP COLUMN files_json;`;

/** Takes the subscriptions' migration back out, for a test that stands in for a record from before it. */
export const BEFORE_SUBSCRIPTIONS = `
  ${BEFORE_MESSAGE_FILES}
  DROP TABLE subscriptions;
  DROP TABLE subscription_state;
  ALTER TABLE bots DROP COLUMN subscription;
  ALTER TABLE tasks DROP COLUMN agent_subscription;
`;

/** A path for a new record in a folder this test owns. */
export const recordPath = (): string => join(tempDir("engine-"), "record.sqlite");

// Run the real migrations once per test file. Keep only the bytes of a
// private, closed database. Opening each copy gives it a new engine id.
let emptySchema: Buffer | undefined;
function migratedSchema(): Buffer {
  if (emptySchema) return emptySchema;
  const path = recordPath();
  const db = openDatabase(path);
  try {
    db.prepare("DELETE FROM meta WHERE key = ?").run(ENGINE_ID);
  } finally {
    db.close();
  }
  emptySchema = readFileSync(path);
  return emptySchema;
}

/** Tables their own migration fills from rows an older record has too: none of it is lost. */
const MADE_AGAIN: ReadonlySet<string> = new Set(["run_use"]);
/**
 * Columns an engine always writes, with what says there is nothing to tell: NULL there means the
 * row is from before the column was kept, as a record taken back and brought up again reads it.
 */
const NOTHING_TOLD: Readonly<Record<string, string>> = {
  "messages.unproven": "0",
  "handoffs.unproven": "0",
  "check_ins.unproven": "0",
};

/**
 * The record `raw` holds, made again as an engine whose last migration is `version` keeps it: its
 * schema built by the real migrations up to `version` on an empty record, then every row it holds
 * put back with the columns that schema has. Never made by undoing a newer schema, so a migration
 * added after `version` can't break it. Nothing a newer engine wrote is lost unseen: it throws
 * when a column or a table that schema doesn't have holds any value, so a check that imitates an
 * older engine sets every value that engine wrote itself. A column at its own default holds none:
 * nothing wrote it; nor does one of `NOTHING_TOLD` that says so. `raw` is the closed record, opened alone.
 */
export function recordAt(raw: DatabaseSync, version: number): void {
  const target = new DatabaseSync(":memory:");
  try {
    migrateTo(target, version);
    const at = (db: DatabaseSync, table: string) =>
      db.prepare(`PRAGMA table_info("${table}")`).all() as {
        name: string;
        dflt_value: string | null;
      }[];
    const kept = new Set(
      (
        target
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
          )
          .all() as { name: string }[]
      ).map(({ name }) => name),
    );
    for (const { name: table } of raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[]) {
      if (!kept.has(table)) {
        if (
          !MADE_AGAIN.has(table) &&
          raw.prepare(`SELECT 1 FROM "${table}" LIMIT 1`).get() !== undefined
        )
          throw new Error(`${table} has rows a record at schema ${version} can't keep.`);
        continue;
      }
      const has = new Set(at(target, table).map(({ name }) => name));
      for (const { name: column, dflt_value: unset } of at(raw, table).filter(
        ({ name }) => !has.has(name),
      ))
        if (
          raw
            .prepare(
              `SELECT 1 FROM "${table}" WHERE "${column}" IS NOT NULL
                AND "${column}" IS NOT ${unset ?? NOTHING_TOLD[`${table}.${column}`] ?? "NULL"} LIMIT 1`,
            )
            .get()
        )
          throw new Error(
            `${table}.${column} holds a value a record at schema ${version} can't keep.`,
          );
    }
  } finally {
    target.close();
  }
  const names = (where: string) =>
    (
      raw
        .prepare(
          `SELECT name FROM ${where}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
        )
        .all() as { name: string }[]
    ).map(({ name }) => name);
  const columns = (where: string, table: string) =>
    (raw.prepare(`PRAGMA ${where}.table_info("${table}")`).all() as { name: string }[]).map(
      ({ name }) => name,
    );
  raw.exec("PRAGMA foreign_keys = OFF; ATTACH ':memory:' AS kept");
  const tables = names("main");
  for (const table of tables)
    raw.exec(`CREATE TABLE kept."${table}" AS SELECT * FROM main."${table}"`);
  const sequences = raw.prepare("SELECT name, seq FROM main.sqlite_sequence").all() as {
    name: string;
    seq: number;
  }[];
  // Everything the newer schema made goes: triggers, views and indexes, then the tables.
  for (const { type, name } of raw
    .prepare(
      "SELECT type, name FROM main.sqlite_master WHERE name NOT LIKE 'sqlite_%' AND type != 'table'",
    )
    .all() as { type: string; name: string }[])
    raw.exec(`DROP ${type.toUpperCase()} IF EXISTS main."${name}"`);
  for (const table of tables) raw.exec(`DROP TABLE main."${table}"`);
  migrateTo(raw, version);
  for (const table of names("main")) {
    if (table === "meta" || !tables.includes(table)) continue;
    const kept = new Set(columns("kept", table));
    const both = columns("main", table).filter((name) => kept.has(name));
    const list = both.map((name) => `"${name}"`).join(", ");
    raw.exec(`INSERT INTO main."${table}" (${list}) SELECT ${list} FROM kept."${table}"`);
  }
  // The record's own facts, as it kept them, at this schema: when it began counting what runs use
  // only where that schema counts it.
  raw.exec(`INSERT OR REPLACE INTO main.meta (key, value) SELECT key, value FROM kept.meta
    WHERE key != 'schema_version' AND (key != 'usage_counted_from'
      OR EXISTS (SELECT 1 FROM main.meta WHERE key = 'usage_counted_from'))`);
  raw
    .prepare("UPDATE main.meta SET value = ? WHERE key = 'opened_for_schema'")
    .run(String(version));
  raw.exec("DELETE FROM main.sqlite_sequence");
  for (const { name, seq } of sequences)
    raw.prepare("INSERT INTO main.sqlite_sequence (name, seq) VALUES (?, ?)").run(name, seq);
  raw.exec("DETACH kept; PRAGMA foreign_keys = ON");
}

/**
 * Clears in `raw` what a newer engine writes on its own that a release at schema `version` never
 * did, so `recordAt` takes the record back as that release kept it: when a waited reply was given,
 * who named a task, in its row and in the event that made it, and T3 Code's switch, which
 * `settings.set` writes as off. Each only where this engine's record has it and that schema
 * doesn't.
 */
export function asReleaseWrote(raw: DatabaseSync, version: number): void {
  const target = new DatabaseSync(":memory:");
  try {
    migrateTo(target, version);
    const has = (db: DatabaseSync, table: string, column: string) =>
      db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(column) !==
      undefined;
    /** Clears `table.column` where only this engine's record has it; whether it did. */
    const cleared = (table: string, column: string) => {
      if (!has(raw, table, column) || has(target, table, column)) return false;
      raw.exec(`UPDATE "${table}" SET "${column}" = NULL`);
      return true;
    };
    cleared("handoffs", "given_at");
    cleared("settings", "t3_code");
    if (cleared("tasks", "title_person"))
      raw.exec(`UPDATE events SET payload_json = json_remove(payload_json, '$.titledBy')
        WHERE json_extract(payload_json, '$.titledBy') IS NOT NULL`);
  } finally {
    target.close();
  }
}

export function emptyRecordPath(path = recordPath()): string {
  writeFileSync(path, migratedSchema(), { flag: "wx", mode: 0o600 });
  return path;
}

/** Open this test's record without adding a bot. Only a new file gets the empty schema. */
export function openTestRecord(path: string, options: RecordOptions = {}): EngineRecord {
  if (!existsSync(path)) emptyRecordPath(path);
  const record = openRecord(path, options);
  onTestFinished(() => record.close());
  return record;
}

/** A record with counting ids and a ready bot `bot-1` (put in without an event), closed when the test ends. */
export function testRecord(path = recordPath(), options: RecordOptions = {}): EngineRecord {
  let next = 0;
  const record = openTestRecord(path, { newId: () => `id-${++next}`, ...options });
  const db = new DatabaseSync(path);
  try {
    db.exec(
      `INSERT OR IGNORE INTO bots (id, name, picture_json, agent, permissions, created_at, status)
       VALUES ('bot-1', 'Bot', 'null', 'codex', 'full', 0, 'ready')`,
    );
  } finally {
    db.close();
  }
  return record;
}

/** A folder with one of its own for each bot, as made at `at`: `testRecord`'s `bot-1` was at 0. */
export function botFolders(ids: string[] = ["bot-1"], root = tempDir("bots-"), at = 0): string {
  for (const id of ids) createBot(root, { id, name: "Bot", agent: "codex", at });
  return root;
}

export function testConnection(record: EngineRecord, botId?: string) {
  const account = {
    provider: "google",
    address: "notes@example.com",
    state: "connected",
    scopes: ["gmail.readonly"],
    connectedAt: 500,
  };
  const payload = { ...account, connectedBy: new ConnectionPerson() };
  const [connectionId] = record.commit({ id: "add", kind: "connection.record", payload, at: 500 })
    .receipt.made;
  if (!connectionId) throw new Error("Missing account");
  if (botId) {
    const grant = {
      botId,
      connectionId,
      capability: "read",
      mode: "allow",
      reviewed: record.shell().sequence,
    };
    const { receipt } = record.commit({ id: "enable", kind: "grant.set", payload: grant, at: 501 });
    if (receipt.status !== "accepted") throw new Error("Missing grant");
  }
  return { account, connectionId };
}

/** Gives a bot an account and a Slack link, and counts what it has of each when called. */
export function testAccess(record: EngineRecord, path: string, botId: string) {
  const asked = <T>(ask: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(path);
    try {
      return ask(db);
    } finally {
      db.close();
    }
  };
  testConnection(record, botId);
  asked((db) =>
    db
      .prepare(
        `INSERT INTO chat_links (id, service, installation_id, workspace_id, place_id, sender_id,
           person_id, bot_id, audience, name, linked_at)
         VALUES ('l1', 'slack', 'i1', 'w1', 'c1', 's1', 'p1', ?, 'shared', 'Plans', 1)`,
      )
      .run(botId),
  );
  const count = (db: DatabaseSync, table: string) =>
    db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE bot_id = ?`).get(botId)!.n;
  return () =>
    asked((db) => ({
      connection_grants: count(db, "connection_grants"),
      chat_links: count(db, "chat_links"),
    }));
}

export const createTask = (record: EngineRecord, id = "create-1", at = 1000) =>
  record.commit({ id, kind: "task.create", payload: { botId: "bot-1", title: "Plan" }, at });

export const sendMessage = (record: EngineRecord, taskId: string, id: string, at = 2000) =>
  record.commit({ id, kind: "message.send", payload: { taskId, text: "Hello" }, at });

/** The created task's id, from the result of `createTask`. */
export const taskIdOf = (result: ReturnType<typeof createTask>): string => {
  const taskId = result.events[0]?.taskId;
  if (taskId == null) throw new Error("no task was created");
  return taskId;
};

/**
 * Another copy of the record in `home`, with its private second name, and a record set aside, both
 * kept until `until` and on the list of files written, as a copy that couldn't be removed when the
 * next was made stays there. Returns their names.
 */
export function othersKept(home: string, until: number): string[] {
  const [copy, aside] = [copyName(1, until), asideName(2, until)];
  const link = `.record-copy-id-${randomBytes(6).toString("hex")}`;
  for (const name of [copy, aside]) writeFileSync(join(home, name), "kept");
  linkSync(join(home, copy), join(home, link));
  const idOf = (name: string): string => {
    const { dev, ino, mtimeNs, size } = lstatSync(join(home, name), { bigint: true });
    return `${dev}:${ino}:${mtimeNs}:${size}`;
  };
  const list = JSON.parse(readFileSync(join(home, WRITTEN_FILE), "utf8")) as { written: object[] };
  list.written.push(
    { name: link, until, kind: "link", id: idOf(link) },
    { name: copy, until, kind: "copy", link, id: idOf(copy) },
    { name: aside, until, kind: "aside", id: idOf(aside) },
  );
  writeFileSync(join(home, WRITTEN_FILE), JSON.stringify(list));
  return [copy, aside, link];
}

/** A disk with no room left for the last migration, as `noRoomAt` has it. */
export const noRoomToMigrate = (): (() => void) => noRoomAt(MIGRATIONS.at(-1)!.sql);

/** The first thing every start writes to the record, a new one or not. */
export const FIRST_WRITE =
  "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)";

/**
 * A disk with no room left once a start comes to run `last`, as SQLite itself finds and says it: the
 * record may grow by no page there. Gives what makes room again; the end of the test does too.
 */
export function noRoomAt(last: string): () => void {
  const { exec } = DatabaseSync.prototype;
  const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
    this: DatabaseSync,
    sql: string,
  ) {
    if (sql !== last) return exec.call(this, sql);
    const pages = Number(this.prepare("PRAGMA page_count").get()!.page_count);
    exec.call(this, `PRAGMA max_page_count = ${pages}`);
    exec.call(this, "CREATE TABLE filler (x); INSERT INTO filler VALUES (zeroblob(10000000));");
  });
  const free = () => spy.mockRestore();
  onTestFinished(free);
  return free;
}
