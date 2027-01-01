import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { stmt } from "./statements.ts";

/** The migration that made the shared skills' tables (`library/rows.ts`). */
export const LIBRARY_MIGRATION = 93;
/** What each run used, kept apart from its task (`turns/use.ts`). */
export const RUN_USE_MIGRATION = 98;
/** The migration that made the bot teams' tables (`bots/teams.ts`). */
export const BOT_TEAMS_MIGRATION = 100;
/** The migration of Slack and Discord chats (`chat/`). Its number is given here alone. */
export const CHAT_MIGRATION = 101;
/** That of the channel service's own rows (`chat/service.ts`). */
export const CHAT_SERVICE_MIGRATION = CHAT_MIGRATION + 1;
/** The email card a file is kept for (`tools/put.ts`). */
export const CARD_FILES_MIGRATION = 103;
/** A bot's weekly limit in tokens (`turns/week-limit.ts`). */
export const WEEK_LIMIT_MIGRATION = 104;
/**
 * Bots' tries on an account that isn't connected and which refusals came at once
 * (`connections/log.ts`), and which carried words aren't known to be one person's. Its number is
 * here alone.
 */
export const UNKNOWN_ACCOUNT_MIGRATION = 105;
/** The migration that keeps a taken-back or refused message's files with it (`tools/put.ts`). */
export const KEPT_FILES_MIGRATION = 106;
/** That of the signs a thread there still shows (`chat/service.ts`). */
export const CHAT_SIGNS_MIGRATION = 107;
/** The access log's lines for a device marked as the owner's, or no longer (`connections/log.ts`). */
export const DEVICE_MARK_MIGRATION = 108;
/** The migration that made the record of bots' calls to T3 Code and its switch (`t3code/record.ts`). */
export const T3_CODE_MIGRATION = 109;
/** What a bot may do on its engine's Mac (`bots/mac-level.ts`). Its number is given here alone. */
export const MAC_LEVEL_MIGRATION = 110;
/** The one that let a private chat's messages start real work (`chat/work.ts`). */
export const WORK_MIGRATION = 111;
/** What became of a bot's email, in the access log (`connections/log.ts`). Its number is here alone. */
export const MAIL_HISTORY_MIGRATION = 112;
/** Which limit a one-time routine that didn't run came at (`checkins/state.ts`). Its number is here alone. */
export const DAY_SKIPPED_MIGRATION = 113;
/** What becomes of a T3 Code thread a bot wrote to (`t3code/heard.ts`). Its number is given here alone. */
export const T3_WATCH_MIGRATION = 114;
/** The tools a bot asks about before each use (`bots/record.ts`). Its number is given here alone. */
export const ASK_FIRST_MIGRATION = 115;
/** A bot's change to a setting, beside its line (`setting-changes.ts`). Its number is here alone. */
export const SETTING_LINES_MIGRATION = 116;
/** Who changed what a bot goes by (`bots/changes.ts`). Its number is given here alone. */
export const BOT_CHANGES_MIGRATION = 117;
/** A bot that may read its linked Slack channel (`chat/reading.ts`). Its number is given here alone. */
export const CHANNEL_READ_MIGRATION = 118;
/**
 * The bots others deleted (`bots/deleted.ts`), and the device a bot was changed from. Its number is
 * given here alone.
 */
export const DELETED_BOTS_MIGRATION = 119;
/** Whose a routine of several people's words is (`checkins/state.ts`). Its number is given here alone. */
export const KEPT_FOR_MIGRATION = 120;
/** What is unread for each person but the original owner (`tasks/marks.ts`). */
export const UNREAD_CHATS_MIGRATION = 121;
/** Who made the code a person's device joined with (`devices/rows.ts`). Its number is given here alone. */
export const MADE_BY_MIGRATION = 122;

/** The messages by when they were sent, for a search (`tasks/state.ts`). */
export const SEARCH_ORDER_MIGRATION = 123;
/** The weekly limit that stopped a retry at its time (`turns/retry.ts`). Its number is given here alone. */
export const RETRY_WEEK_MIGRATION = 124;
/** The program's report on the run itself, kept through event pruning. */
export const RUN_REPORT_MIGRATION = 125;
/** The original destination of a routine kept in a bot team's chat. */
export const TEAM_ROUTINE_MIGRATION = 126;
/** Look up an original team chat after its chat row has gone. */
export const TEAM_CHAT_RECEIPT_MIGRATION = 127;
/** Each person's saved replies, separate from the task's shared history. */
export const SAVED_ANSWERS_MIGRATION = 128;

/** The apps' tables (`apps/apps.ts`). */
export const APPS_MIGRATION = 129;
/** The files a routine keeps (`checkins/files.ts`). Its number is given here alone. */
export const ROUTINE_FILES_MIGRATION = 131;
export const ROUTINE_SKIP_MIGRATION = 132;
/** The migration that goes with `earlier-answers.ts`. Its number is given here alone. */
export const EARLIER_ANSWERS_MIGRATION = 135;
/** From here on a chat from Slack can have several threads. */
export const CHAT_THREADS_MIGRATION = 137;

/** Numbered in order; a migration never changes once released. */
export const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE receipts (
        command_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        accepted_at INTEGER NOT NULL,
        result_sequence INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('accepted', 'refused')),
        error TEXT
      );
      CREATE TABLE events (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        command_id TEXT NOT NULL REFERENCES receipts (command_id),
        task_id TEXT,
        kind TEXT NOT NULL,
        occurred_at INTEGER NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX events_by_command ON events (command_id);
      CREATE INDEX events_by_task ON events (task_id, sequence);
      CREATE TABLE effects (
        effect_id TEXT PRIMARY KEY,
        command_id TEXT NOT NULL REFERENCES receipts (command_id),
        task_id TEXT,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'cancelled')),
        attempt_count INTEGER NOT NULL DEFAULT 0,
        available_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER,
        last_error TEXT,
        dies_with_agent INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX effects_unsettled ON effects (status) WHERE status IN ('pending', 'running');
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_sequence INTEGER NOT NULL
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        ordinal INTEGER NOT NULL,
        UNIQUE (task_id, ordinal)
      );
    `,
  },
  {
    version: 2,
    sql: "ALTER TABLE receipts ADD COLUMN made_json TEXT NOT NULL DEFAULT '[]';",
  },
  {
    version: 3,
    sql: `
      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        message_id TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('queued', 'running', 'finished', 'stopped', 'failed')),
        can_steer INTEGER NOT NULL DEFAULT 0,
        stop_requested INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        ended_at INTEGER,
        failure_kind TEXT CHECK (failure_kind IN
          ('usage-limit', 'not-signed-in', 'process-ended', 'engine-restarted', 'other')),
        failure_message TEXT,
        resets_at INTEGER
      );
      CREATE INDEX turns_by_task ON turns (task_id, status);
      CREATE TABLE items (
        turn_id TEXT NOT NULL REFERENCES turns (id),
        id TEXT NOT NULL,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        kind TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'interrupted')),
        title TEXT NOT NULL,
        detail_json TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        PRIMARY KEY (turn_id, id)
      );
      CREATE INDEX items_by_task ON items (task_id);
      CREATE TABLE requests (
        turn_id TEXT NOT NULL REFERENCES turns (id),
        id TEXT NOT NULL,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        kind TEXT NOT NULL CHECK (kind IN ('question', 'approval')),
        prompt TEXT NOT NULL,
        options_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('open', 'answered', 'skipped', 'closed')),
        answer_json TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (turn_id, id)
      );
      CREATE INDEX requests_by_task ON requests (task_id, status);
      ALTER TABLE messages ADD COLUMN turn_id TEXT;
      ALTER TABLE tasks ADD COLUMN waiting_for TEXT;
      ALTER TABLE tasks ADD COLUMN agent_session_id TEXT;
      UPDATE tasks SET status = 'idle' WHERE status = 'open';
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE bots (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        picture_json TEXT NOT NULL,
        agent TEXT NOT NULL,
        model TEXT,
        effort TEXT,
        permissions TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('creating', 'ready', 'failed', 'removed')),
        failure TEXT,
        removed_entry TEXT,
        pending INTEGER NOT NULL DEFAULT 0
      );
    `,
  },
  {
    version: 5,
    sql: `
      ALTER TABLE tasks ADD COLUMN title_source TEXT;
      ALTER TABLE tasks ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN archived_at INTEGER;
      UPDATE tasks SET title_source = 'person' WHERE title <> '';
    `,
  },
  {
    version: 6,
    sql: `
      CREATE TABLE check_ins (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        name TEXT NOT NULL,
        text TEXT NOT NULL,
        schedule_json TEXT NOT NULL,
        target TEXT NOT NULL CHECK (target IN ('new-task', 'one-task')),
        task_id TEXT,
        enabled INTEGER NOT NULL,
        paused_reason TEXT CHECK (paused_reason IN ('person', 'imported', 'bot-removed')),
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_status TEXT
          CHECK (last_status IN ('sent', 'skipped-missed', 'skipped-busy', 'failed')),
        last_error TEXT,
        made_by TEXT NOT NULL CHECK (made_by IN ('person', 'bot', 'import')),
        source_id TEXT UNIQUE,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX check_ins_by_bot ON check_ins (bot_id);
      CREATE TABLE check_in_runs (
        id TEXT PRIMARY KEY,
        check_in_id TEXT NOT NULL REFERENCES check_ins (id),
        slot INTEGER NOT NULL,
        fired_at INTEGER NOT NULL,
        task_id TEXT,
        turn_id TEXT,
        status TEXT NOT NULL
          CHECK (status IN ('sent', 'skipped-missed', 'skipped-busy', 'failed')),
        reason TEXT
      );
      CREATE INDEX check_in_runs_by_check_in ON check_in_runs (check_in_id);
      ALTER TABLE messages ADD COLUMN check_in_id TEXT;
    `,
  },
  {
    version: 7,
    sql: `
      CREATE TABLE imports (
        id TEXT PRIMARY KEY,
        home TEXT NOT NULL,
        product TEXT NOT NULL CHECK (product IN ('openclaw', 'hermes')),
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'stopped')),
        stop_requested INTEGER NOT NULL DEFAULT 0,
        failure TEXT,
        counts_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TABLE imported_files (
        bot_id TEXT NOT NULL,
        name TEXT NOT NULL,
        hash TEXT NOT NULL,
        PRIMARY KEY (bot_id, name)
      );
      ALTER TABLE bots ADD COLUMN source TEXT;
      CREATE UNIQUE INDEX bots_by_source ON bots (source) WHERE source IS NOT NULL;
      ALTER TABLE tasks ADD COLUMN imported INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN source TEXT;
      CREATE UNIQUE INDEX tasks_by_source ON tasks (source) WHERE source IS NOT NULL;
      ALTER TABLE messages ADD COLUMN source TEXT;
      CREATE UNIQUE INDEX messages_by_source ON messages (task_id, source) WHERE source IS NOT NULL;
    `,
  },
  {
    version: 8,
    sql: `
      ALTER TABLE bots ADD COLUMN name_by TEXT;
      ALTER TABLE bots ADD COLUMN previous_name TEXT;
      ALTER TABLE bots ADD COLUMN rename_id TEXT;
      ALTER TABLE tasks ADD COLUMN started_by_bot TEXT;
      ALTER TABLE tasks ADD COLUMN started_by_task TEXT;
      ALTER TABLE tasks ADD COLUMN chain_depth INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE messages ADD COLUMN from_bot TEXT;
      ALTER TABLE messages ADD COLUMN file_json TEXT;
      CREATE TABLE files (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        message_id TEXT NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        size INTEGER NOT NULL,
        hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX files_by_task ON files (task_id);
      CREATE INDEX files_by_hash ON files (hash);
    `,
  },
  {
    version: 9,
    // A bot has at most one main task; the engine's start gives one to each bot without.
    sql: `
      ALTER TABLE tasks ADD COLUMN main INTEGER NOT NULL DEFAULT 0;
      CREATE UNIQUE INDEX tasks_one_main ON tasks (bot_id) WHERE main = 1;
    `,
  },
  {
    version: 10,
    // A run of a check-in a bot made can be skipped as too soon: both tables are made again with
    // that status allowed, the runs' table first, so no row ever names a check-in that is gone.
    // A check-in a bot made keeps the task it was scheduled in, and how deep the tasks it makes are.
    // An imported check-in the person removed is remembered by its source, so no import makes it again.
    sql: `
      CREATE TABLE check_ins_v12 (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        name TEXT NOT NULL,
        text TEXT NOT NULL,
        schedule_json TEXT NOT NULL,
        target TEXT NOT NULL CHECK (target IN ('new-task', 'one-task')),
        task_id TEXT,
        enabled INTEGER NOT NULL,
        paused_reason TEXT CHECK (paused_reason IN ('person', 'imported', 'bot-removed')),
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_status TEXT CHECK (last_status IN
          ('sent', 'skipped-missed', 'skipped-busy', 'skipped-too-soon', 'failed')),
        last_error TEXT,
        made_by TEXT NOT NULL CHECK (made_by IN ('person', 'bot', 'import')),
        source_id TEXT UNIQUE,
        created_at INTEGER NOT NULL,
        started_by_task TEXT,
        chain_depth INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO check_ins_v12 (id, bot_id, name, text, schedule_json, target, task_id, enabled, paused_reason, next_run_at, last_run_at, last_status, last_error, made_by, source_id, created_at)
        SELECT id, bot_id, name, text, schedule_json, target, task_id, enabled, paused_reason, next_run_at, last_run_at, last_status, last_error, made_by, source_id, created_at FROM check_ins;
      CREATE TABLE check_in_runs_v12 (
        id TEXT PRIMARY KEY,
        check_in_id TEXT NOT NULL REFERENCES check_ins_v12 (id),
        slot INTEGER NOT NULL,
        fired_at INTEGER NOT NULL,
        task_id TEXT,
        turn_id TEXT,
        status TEXT NOT NULL CHECK (status IN
          ('sent', 'skipped-missed', 'skipped-busy', 'skipped-too-soon', 'failed')),
        reason TEXT
      );
      INSERT INTO check_in_runs_v12 SELECT * FROM check_in_runs;
      DROP TABLE check_in_runs;
      DROP TABLE check_ins;
      ALTER TABLE check_ins_v12 RENAME TO check_ins;
      ALTER TABLE check_in_runs_v12 RENAME TO check_in_runs;
      CREATE INDEX check_ins_by_bot ON check_ins (bot_id);
      CREATE INDEX check_in_runs_by_check_in ON check_in_runs (check_in_id);
      CREATE TABLE IF NOT EXISTS removed_check_in_sources (source_id TEXT PRIMARY KEY);
    `,
  },
  {
    version: 11,
    sql: `
      CREATE TABLE subscriptions (
        id TEXT PRIMARY KEY,
        agent TEXT NOT NULL,
        name TEXT NOT NULL,
        home TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE subscription_state (
        subscription_id TEXT PRIMARY KEY,
        limits_json TEXT,
        limits_seen_at INTEGER,
        out_at INTEGER,
        out_until INTEGER
      );
      ALTER TABLE bots ADD COLUMN subscription TEXT;
      UPDATE bots SET subscription = agent;
      ALTER TABLE tasks ADD COLUMN agent_subscription TEXT;
      UPDATE tasks SET agent_subscription = (SELECT agent FROM bots WHERE bots.id = tasks.bot_id)
        WHERE agent_session_id IS NOT NULL;
    `,
  },
  {
    version: 12,
    // A turn can fail because its agent's program is not on this computer. The table is made again
    // with that kind allowed. Its items and requests name their turn: the checks wait for the end
    // of the migration, by which the turns are back under the same name with the same ids.
    sql: `
      PRAGMA defer_foreign_keys = ON;
      CREATE TABLE turns_old AS SELECT * FROM turns;
      DROP TABLE turns;
      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        message_id TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('queued', 'running', 'finished', 'stopped', 'failed')),
        can_steer INTEGER NOT NULL DEFAULT 0,
        stop_requested INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        ended_at INTEGER,
        failure_kind TEXT CHECK (failure_kind IN ('usage-limit', 'not-found', 'not-signed-in',
          'process-ended', 'engine-restarted', 'other')),
        failure_message TEXT,
        resets_at INTEGER
      );
      INSERT INTO turns SELECT * FROM turns_old;
      DROP TABLE turns_old;
      CREATE INDEX turns_by_task ON turns (task_id, status);
    `,
  },
  {
    version: 13,
    // The device sessions: a token's hash, never the token. `host` is the name the device was let
    // in by, answered for device sessions while a device holds it. `claimed` once the device has
    // shown it holds the token.
    sql: `
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        host TEXT,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        claimed INTEGER NOT NULL DEFAULT 0
      );
    `,
  },
  {
    version: 14,
    // A person's message carries files: a file put and not sent yet has no message. The files'
    // table is made again with its message allowed to be empty; nothing refers to its rows.
    sql: `
      ALTER TABLE messages ADD COLUMN files_json TEXT;
      CREATE TABLE files_v14 (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        message_id TEXT,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        size INTEGER NOT NULL,
        hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      INSERT INTO files_v14 SELECT id, task_id, message_id, name, type, size, hash, created_at
        FROM files;
      DROP TABLE files;
      ALTER TABLE files_v14 RENAME TO files;
      CREATE INDEX files_by_task ON files (task_id);
      CREATE INDEX files_by_hash ON files (hash);
      CREATE INDEX files_by_message ON files (message_id);
    `,
  },
  {
    version: 15,
    // A bot can run fast; a task has its own model, effort and speed, null being the bot's; each
    // subscription keeps the models its program last listed. A turn can fail because its program
    // would not run the model: the turns' table is made again with that kind allowed, as in 12.
    sql: `
      PRAGMA defer_foreign_keys = ON;
      ALTER TABLE bots ADD COLUMN fast INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN model TEXT;
      ALTER TABLE tasks ADD COLUMN effort TEXT;
      ALTER TABLE tasks ADD COLUMN fast INTEGER;
      ALTER TABLE tasks ADD COLUMN fast_unavailable INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE subscription_state ADD COLUMN models_json TEXT;
      ALTER TABLE subscription_state ADD COLUMN models_at INTEGER;
      CREATE TABLE turns_old AS SELECT * FROM turns;
      DROP TABLE turns;
      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        message_id TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('queued', 'running', 'finished', 'stopped', 'failed')),
        can_steer INTEGER NOT NULL DEFAULT 0,
        stop_requested INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        ended_at INTEGER,
        failure_kind TEXT CHECK (failure_kind IN ('usage-limit', 'not-found', 'not-signed-in',
          'process-ended', 'engine-restarted', 'model-refused', 'other')),
        failure_message TEXT,
        resets_at INTEGER
      );
      INSERT INTO turns SELECT * FROM turns_old;
      DROP TABLE turns_old;
      CREATE INDEX turns_by_task ON turns (task_id, status);
    `,
  },
  {
    version: 16,
    // What the program was when its models were last read (its version and sign-in), so a look
    // reads them again only when the list could have changed.
    sql: "ALTER TABLE subscription_state ADD COLUMN models_seen_json TEXT;",
  },
  {
    version: 17,
    // What a task's agent made, changed or removed, one row a file with what happened to it last.
    // A change takes a new id, so the newest change has the highest. The task's row counts the
    // files, goes up a revision at each change of its list, and notes a list cut short.
    sql: `
      CREATE TABLE IF NOT EXISTS task_changes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        path TEXT NOT NULL,
        outside INTEGER NOT NULL,
        change TEXT NOT NULL CHECK (change IN ('made', 'changed', 'removed')),
        turn_id TEXT NOT NULL,
        changed_at INTEGER NOT NULL,
        UNIQUE (task_id, outside, path)
      );
      CREATE INDEX IF NOT EXISTS task_changes_by_task ON task_changes (task_id, id);
      ALTER TABLE tasks ADD COLUMN changed_files INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN files_rev INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN files_cut INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 18,
    // What a bot's agent last said it offers to run by name, when, and under which agent and
    // subscription; a revision that goes up each time the list changes.
    sql: `
      ALTER TABLE bots ADD COLUMN commands_json TEXT;
      ALTER TABLE bots ADD COLUMN commands_at INTEGER;
      ALTER TABLE bots ADD COLUMN commands_under TEXT;
      ALTER TABLE bots ADD COLUMN commands_rev INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 19,
    // The tasks a person linked in a message, on its row, so they go with it in the same write.
    sql: "ALTER TABLE messages ADD COLUMN links_json TEXT;",
  },
  {
    version: 20,
    // Whether a client sent the message, with `message.send`: only such a message can run one of
    // the bot's agent's commands. One from before is taken as not. And the id a refusal was for,
    // when it was for one of the ids its command sent, so a repeat answers with it too.
    sql: `
      ALTER TABLE messages ADD COLUMN by_client INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE receipts ADD COLUMN refused_for TEXT;
    `,
  },
  {
    version: 21,
    // When a person's message was given to the agent's program, with its turn or as a steer. A
    // person's message from before that is not waiting is taken as given, so it is never deleted
    // and a bot keeps reading it.
    sql: `
      ALTER TABLE messages ADD COLUMN handed_at INTEGER;
      UPDATE messages SET handed_at = created_at WHERE role = 'person' AND NOT EXISTS (
        SELECT 1 FROM turns WHERE turns.message_id = messages.id AND turns.status = 'queued');
    `,
  },
  {
    version: 22,
    // Each bot a bot made at a person's word: which bot made it, in which task and turn, the line
    // that says so, and how far down a chain of bots made by bots it is. Whether a client has
    // changed a bot's settings or files. A system line's fields, for the lines kept with them.
    sql: `
      CREATE TABLE IF NOT EXISTS bot_makes (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL UNIQUE,
        maker_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        depth INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS bot_makes_by_turn ON bot_makes (turn_id);
      CREATE INDEX IF NOT EXISTS bot_makes_by_maker ON bot_makes (maker_id);
      ALTER TABLE bots ADD COLUMN client_changed INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE messages ADD COLUMN line_json TEXT;
    `,
  },
  {
    version: 23,
    // Which folder a subscription's home is beyond its path, so another folder made at the path
    // is not taken for it, and whether its last check failed. One added before is kept at its
    // next turn.
    sql: `
      ALTER TABLE subscriptions ADD COLUMN home_identity TEXT;
      ALTER TABLE subscriptions ADD COLUMN home_changed INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 24,
    // The line under a bot's name, as its `bot.json` keeps it beside the name. The emoji a person
    // put on a message, in the order they were added; null for none. The engine's own settings,
    // one row; and why a turn was stopped when the engine stopped it at its time limit. The index
    // of a task's messages that carry a file its bot handed over, newest first.
    sql: `
      ALTER TABLE bots ADD COLUMN label TEXT;
      ALTER TABLE messages ADD COLUMN reactions_json TEXT;
      CREATE TABLE IF NOT EXISTS settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        turn_limit_minutes INTEGER NOT NULL
      );
      ALTER TABLE turns ADD COLUMN stop_reason TEXT CHECK (stop_reason IN ('limit'));
      CREATE INDEX IF NOT EXISTS messages_handed ON messages (task_id, ordinal)
        WHERE file_json IS NOT NULL;
    `,
  },
  {
    version: 25,
    // A count on a bot's row that goes up each time its picture changes, 1 for a bot that has one
    // and 0 for one without; and the last count of each bot purged, so a bot made later under the
    // same id counts on past it.
    sql: `
      ALTER TABLE bots ADD COLUMN picture_rev INTEGER NOT NULL DEFAULT 0;
      UPDATE bots SET picture_rev = 1 WHERE picture_json <> 'null';
      CREATE TABLE purged_picture_revs (bot_id TEXT PRIMARY KEY, rev INTEGER NOT NULL);
    `,
  },
  {
    version: 26,
    // A failed turn's program's own words beside the engine's line, for a refused model.
    sql: `
      ALTER TABLE turns ADD COLUMN failure_detail TEXT;
    `,
  },
  {
    version: 27,
    // Every bot's list of what its agent offers is forgotten: one kept before only the kinds that
    // work in a turn were kept could still run a program's own command. A session reports it again.
    sql: `
      UPDATE bots SET commands_rev = commands_rev + (COALESCE(commands_json, '[]') IS NOT '[]'),
        commands_json = NULL, commands_at = NULL, commands_under = NULL;
    `,
  },
  {
    version: 28,
    // The other bots a bot takes no new task from, as its `bot.json` keeps them: "all" or a list
    // of ids, as JSON; null when everyone may message it.
    sql: `
      ALTER TABLE bots ADD COLUMN closed_to_json TEXT;
    `,
  },
  {
    version: 29,
    // The sealed address a device's notifications go to while it has no socket open; null when it
    // gave none. It goes with the device's row.
    sql: `
      ALTER TABLE devices ADD COLUMN push_address TEXT;
    `,
  },
  {
    version: 30,
    // The task a bot's call of `message_bot` or `start_task` started, on that call's item; null
    // for every other item.
    sql: `
      ALTER TABLE items ADD COLUMN started_task_id TEXT;
    `,
  },
  {
    version: 31,
    // The command whose `message.sent` event wrote a message a client sent; null for every other
    // message. One from before takes it from its event; when that event was pruned, from the
    // receipt whose made ids hold the message's id (receipts are never pruned). It stays null when
    // neither names it.
    sql: `
      ALTER TABLE messages ADD COLUMN command_id TEXT;
      UPDATE messages SET command_id = (
        SELECT events.command_id FROM events
        WHERE events.kind = 'message.sent' AND events.task_id = messages.task_id
          AND json_extract(events.payload_json, '$.messageId') = messages.id
        ORDER BY events.sequence LIMIT 1)
      WHERE by_client = 1;
      UPDATE messages SET command_id = made.command_id
      FROM (SELECT receipts.command_id, each.value AS message_id
            FROM receipts, json_each(receipts.made_json) AS each) AS made
      WHERE messages.by_client = 1 AND messages.command_id IS NULL
        AND made.message_id = messages.id;
    `,
  },
  {
    version: 32,
    // A work item's call as the agent's program gave it, its secrets hidden, as JSON: JSON null
    // when it was too long to keep, SQL null when it gave none. Read with `task.item` only.
    sql: `
      ALTER TABLE items ADD COLUMN input_json TEXT;
    `,
  },
  {
    version: 33,
    // What the device chose about its notifications, given with its push address: quiet hours,
    // the bots switched off and the tasks' own settings, as JSON; null when it gave none.
    sql: `
      ALTER TABLE devices ADD COLUMN push_choices_json TEXT;
    `,
  },
  {
    version: 34,
    // A turn keeps the subscription it ran on, written when it begins; null for one from before
    // and one that never began. A turn can fail because its subscription's folder moved or
    // changed: the turns' table is made again with that kind allowed, as in 12.
    sql: `
      PRAGMA defer_foreign_keys = ON;
      CREATE TABLE turns_old AS SELECT * FROM turns;
      DROP TABLE turns;
      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        message_id TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('queued', 'running', 'finished', 'stopped', 'failed')),
        can_steer INTEGER NOT NULL DEFAULT 0,
        stop_requested INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        ended_at INTEGER,
        failure_kind TEXT CHECK (failure_kind IN ('usage-limit', 'not-found', 'not-signed-in',
          'process-ended', 'engine-restarted', 'model-refused', 'home-changed', 'other')),
        failure_message TEXT,
        resets_at INTEGER,
        stop_reason TEXT CHECK (stop_reason IN ('limit')),
        failure_detail TEXT,
        subscription_id TEXT
      );
      INSERT INTO turns (id, task_id, message_id, status, can_steer, stop_requested, created_at,
          started_at, ended_at, failure_kind, failure_message, resets_at, stop_reason,
          failure_detail)
        SELECT id, task_id, message_id, status, can_steer, stop_requested, created_at,
          started_at, ended_at, failure_kind, failure_message, resets_at, stop_reason,
          failure_detail
        FROM turns_old;
      DROP TABLE turns_old;
      CREATE INDEX turns_by_task ON turns (task_id, status);
    `,
  },
  {
    version: 35,
    // A turn can fail because the model choice it tried needs signing in, which it names, or
    // because its bot's agent needs a chosen model and had none; the turns' table is made again
    // with both kinds allowed, as in 34. A bot keeps the subscription its model was chosen under:
    // null for one chosen before.
    sql: `
      PRAGMA defer_foreign_keys = ON;
      CREATE TABLE turns_old AS SELECT * FROM turns;
      DROP TABLE turns;
      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        message_id TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('queued', 'running', 'finished', 'stopped', 'failed')),
        can_steer INTEGER NOT NULL DEFAULT 0,
        stop_requested INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        ended_at INTEGER,
        failure_kind TEXT CHECK (failure_kind IN ('usage-limit', 'not-found', 'not-signed-in',
          'process-ended', 'engine-restarted', 'model-refused', 'home-changed', 'auth-required',
          'choice-needed', 'other')),
        failure_message TEXT,
        resets_at INTEGER,
        stop_reason TEXT CHECK (stop_reason IN ('limit')),
        failure_detail TEXT,
        subscription_id TEXT,
        failure_choice TEXT
      );
      INSERT INTO turns (id, task_id, message_id, status, can_steer, stop_requested, created_at,
          started_at, ended_at, failure_kind, failure_message, resets_at, stop_reason,
          failure_detail, subscription_id)
        SELECT id, task_id, message_id, status, can_steer, stop_requested, created_at,
          started_at, ended_at, failure_kind, failure_message, resets_at, stop_reason,
          failure_detail, subscription_id
        FROM turns_old;
      DROP TABLE turns_old;
      CREATE INDEX turns_by_task ON turns (task_id, status);
      ALTER TABLE bots ADD COLUMN model_subscription TEXT;
    `,
  },
  {
    version: 36,
    // A subscription whose folder the engine made for it, with that folder's identity as made,
    // which a confirm never changes; and, for each one removed, what became of its folder, why, and
    // where it is, kept after the subscription is gone.
    sql: `
      ALTER TABLE subscriptions ADD COLUMN home_made INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE subscriptions ADD COLUMN made_identity TEXT;
      CREATE TABLE subscription_removals (
        subscription_id TEXT PRIMARY KEY,
        agent TEXT NOT NULL,
        name TEXT NOT NULL,
        home TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('given', 'pending', 'deleted', 'gone', 'kept',
          'unchecked')),
        reason TEXT CHECK (reason IN ('holds-files', 'not-the-folder', 'unreachable')),
        removed_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 37,
    // A task a bot's tool started, bound when it was made to the exact turn whose call made it,
    // the tool, the bot it went to and that bot's first turn for it; and what a person's Stop of
    // that turn did to that first turn, null until a Stop reached it. Tasks started before have
    // no row: which turn started them was never kept.
    sql: `
      CREATE TABLE handoffs (
        task_id TEXT PRIMARY KEY,
        source_task_id TEXT NOT NULL,
        source_turn_id TEXT NOT NULL,
        tool TEXT NOT NULL CHECK (tool IN ('message_bot', 'start_task')),
        bot_id TEXT NOT NULL,
        turn_id TEXT,
        stop TEXT CHECK (stop IN ('pending', 'cancelled', 'finished', 'refused', 'uncertain',
          'stopped'))
      );
      CREATE INDEX handoffs_by_source_turn ON handoffs (source_turn_id);
      CREATE INDEX handoffs_by_turn ON handoffs (turn_id);
    `,
  },
  {
    version: 38,
    // When a work item started and ended, by the engine's clock as it recorded the item's events;
    // null for one from before, `started_at` null for one first reported already done, and
    // `ended_at` null while it runs. Never the agent's own times.
    sql: `
      ALTER TABLE items ADD COLUMN started_at INTEGER;
      ALTER TABLE items ADD COLUMN ended_at INTEGER;
    `,
  },
  {
    version: 39,
    // A failed turn's retry, which only a person asks for: when it is queued, the subscription it
    // runs on and the folder it may run in, whether it waits, was queued (with its own turn) or was
    // cancelled, and why. Beside the turns, the folder each one's named subscription was confirmed on
    // when it began; a turn from before, or on a default, has none. A row cancelled with no `why` is
    // one whose time was missed, as the engine wasn't running then (`whyOf` in `turns/state.ts`).
    sql: `
      CREATE TABLE retries (
        turn_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        subscription_id TEXT NOT NULL,
        at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('scheduled', 'queued', 'cancelled')),
        why TEXT CHECK (why IN ('message', 'stop', 'moved', 'cancelled', 'not-latest',
          'not-runnable', 'gone', 'folder')),
        retry_turn_id TEXT
      );
      CREATE INDEX retries_by_task ON retries (task_id, state);
      ALTER TABLE retries ADD COLUMN home_identity TEXT;
      CREATE TABLE turn_homes (turn_id TEXT PRIMARY KEY, home_identity TEXT NOT NULL);
      CREATE INDEX retries_by_retry_turn ON retries (retry_turn_id);
    `,
  },
  {
    version: 40,
    // The message of its task a person's message replies to, as it was when sent. Messages sent
    // before have none. And the accepted task starts by the message each sent, which names a
    // started task's brief from before handoffs were kept.
    sql: `
      ALTER TABLE messages ADD COLUMN reply_json TEXT;
      CREATE INDEX receipts_by_started_message ON receipts (json_extract(made_json, '$[1]'))
        WHERE kind = 'task.start' AND status = 'accepted';
    `,
  },
  {
    version: 41,
    // The device's key for its notifications' briefs, given with its push address: its P-256
    // public key and auth secret, base64url, as JSON; null when it gave none.
    sql: `
      ALTER TABLE devices ADD COLUMN push_key_json TEXT;
    `,
  },
  {
    version: 42,
    // How many of its turn's calls (its items but its thinking) there were when a message came into
    // it, a bot's or a person's steer. Null for any other message, and for one from before, whose
    // place among its turn's calls was never kept.
    sql: "ALTER TABLE messages ADD COLUMN calls_before INTEGER;",
  },
  {
    version: 43,
    // A file-change work item's files as its last event carried them, which its step names; null
    // for any other item, and for one from before.
    sql: `
      ALTER TABLE items ADD COLUMN changes_json TEXT;
    `,
  },
  {
    version: 44,
    // Beside a task's saved conversation, the folder its named subscription was confirmed on when
    // that conversation's session was opened, kept as the conversation is: it goes on only in that
    // folder. A conversation kept before has none, which on a named subscription proves nothing.
    sql: "ALTER TABLE tasks ADD COLUMN agent_home TEXT;",
  },
  {
    version: 45,
    // The machine bots work on that a bot works on, by that machine's session id; null for this
    // engine's own computer. A bot's subscription stays the one it runs on here. Whether the person
    // chose it: only a bot that came here from a machine with none chosen here has not, and every
    // bot before chose its own. A turn keeps the machine it was sent for, null for this computer. A
    // routine's run is skipped while its bot waits for a subscription: both check-in tables are made
    // again with that status allowed, as in 10. A machine's session that has ended keeps its token's
    // hash, so the engine can tell that machine, and no other, that it ended.
    sql: `
      CREATE TABLE machines_ended (token_hash TEXT PRIMARY KEY, id TEXT NOT NULL);
      ALTER TABLE bots ADD COLUMN works_on TEXT;
      ALTER TABLE bots ADD COLUMN subscription_chosen INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE turns ADD COLUMN works_on TEXT;
      CREATE TABLE check_ins_v45 (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        name TEXT NOT NULL,
        text TEXT NOT NULL,
        schedule_json TEXT NOT NULL,
        target TEXT NOT NULL CHECK (target IN ('new-task', 'one-task')),
        task_id TEXT,
        enabled INTEGER NOT NULL,
        paused_reason TEXT CHECK (paused_reason IN ('person', 'imported', 'bot-removed')),
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_status TEXT CHECK (last_status IN ('sent', 'skipped-missed', 'skipped-busy',
          'skipped-too-soon', 'skipped-no-subscription', 'failed')),
        last_error TEXT,
        made_by TEXT NOT NULL CHECK (made_by IN ('person', 'bot', 'import')),
        source_id TEXT UNIQUE,
        created_at INTEGER NOT NULL,
        started_by_task TEXT,
        chain_depth INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO check_ins_v45 SELECT * FROM check_ins;
      CREATE TABLE check_in_runs_v45 (
        id TEXT PRIMARY KEY,
        check_in_id TEXT NOT NULL REFERENCES check_ins_v45 (id),
        slot INTEGER NOT NULL,
        fired_at INTEGER NOT NULL,
        task_id TEXT,
        turn_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('sent', 'skipped-missed', 'skipped-busy',
          'skipped-too-soon', 'skipped-no-subscription', 'failed')),
        reason TEXT
      );
      INSERT INTO check_in_runs_v45 SELECT * FROM check_in_runs;
      DROP TABLE check_in_runs;
      DROP TABLE check_ins;
      ALTER TABLE check_ins_v45 RENAME TO check_ins;
      ALTER TABLE check_in_runs_v45 RENAME TO check_in_runs;
      CREATE INDEX check_ins_by_bot ON check_ins (bot_id);
      CREATE INDEX check_in_runs_by_check_in ON check_in_runs (check_in_id);
    `,
  },
  {
    version: 46,
    // A task one bot started on another with `message_bot` whose call did not wait: its first
    // turn's reply goes back to the task that started it. That reply, a message there from the bot
    // it went to, keeps the task it came from; null on every other message.
    sql: `
      ALTER TABLE handoffs ADD COLUMN reply_back INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE messages ADD COLUMN from_task TEXT;
    `,
  },
  {
    version: 47,
    // What an approval asks to do, as its agent's call showed it, and when the person answered a
    // request. Both null on a request kept before.
    sql: `
      ALTER TABLE requests ADD COLUMN action_json TEXT;
      ALTER TABLE requests ADD COLUMN answered_at INTEGER;
    `,
  },
  {
    version: 48,
    // A person's answer to a bot's question is their own message, in its place in the task: the
    // question it answers, by its turn and its id, is kept with it. Null on every other message.
    sql: `ALTER TABLE messages ADD COLUMN answers_json TEXT;`,
  },
  {
    version: 49,
    sql: `
      ALTER TABLE bots ADD COLUMN can_use_mac INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN can_use_mac INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 50,
    // What a refusal is about, when a client acts on it, so a repeat answers with it too. Null on
    // every receipt from before, which answers with its sentence alone, as it did.
    sql: "ALTER TABLE receipts ADD COLUMN refused_kind TEXT;",
  },
  { version: 51, sql: "ALTER TABLE messages ADD COLUMN quotes_json TEXT;" },
  {
    version: 52,
    // A call of the engine's own tool, as its handler took it: the tool, and the title of the
    // record it acted on then. Null on every item before, on any other call, and on an import.
    sql: `
      ALTER TABLE items ADD COLUMN engine_tool TEXT;
      ALTER TABLE items ADD COLUMN engine_title TEXT;
      `,
  },
  {
    version: 53,
    // Each attempt to start a turn's work, so a start finds after any restart whether the turn's
    // input never went to its agent, went, or was taken. `phase`: `queued` (put back by a restart,
    // not begun), `claimed` (begun, its input not yet given), `sending` (written, flushed, before
    // the input goes), `accepted` (the agent answered on it), `ended`. `recovered_at` is set on an
    // attempt a restart put back. The first attempt's `started_at` is when the turn's time limit
    // counts from; `subscription_id`, `model` and `folder` (a digest of its path, never the path)
    // are what it began on.
    sql: `
      CREATE TABLE turn_attempts (
        turn_id TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
        generation INTEGER NOT NULL,
        phase TEXT NOT NULL,
        recovered_at INTEGER,
        started_at INTEGER,
        subscription_id TEXT,
        model TEXT,
        folder TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (turn_id, generation)
      );
    `,
  },
  {
    version: 54,
    // `removed_at`: a routine the person deleted, kept with its runs for an hour so Undo can put it
    // back; then purged. Null on every routine that is not deleted. `change_id`: the id of its last
    // pause, resume, delete or put-back, so an Undo undoes only the change it was made for; null
    // until the first.
    sql: `
      ALTER TABLE check_ins ADD COLUMN removed_at INTEGER;
      ALTER TABLE check_ins ADD COLUMN change_id TEXT;
    `,
  },
  {
    version: 55,
    // What a restart did to a turn it found at work (`TurnRecovery` in `wire/frames.ts`), as JSON:
    // kept on the turn's own row, so it outlives the events that told it. Null on every turn
    // before, and on one no restart found at work. An approval the restart closed is marked 1 on
    // its own row (`closedByRestart`); null on every other.
    sql: `
      ALTER TABLE turns ADD COLUMN recovery_json TEXT;
      ALTER TABLE requests ADD COLUMN closed_by_restart INTEGER;
    `,
  },
  {
    version: 56,
    // A call with a task's bot (`calls/record.ts`): never a sound, only what the call was.
    // `started_by` is the device that started it, null for the owner's own app; `ended` is null
    // while it is on, then `hung-up` or `disconnected`. One call on a task at a time. A message
    // said in a call, or a reply to its words, names it (`messages.call_id`); null on every other.
    sql: `
      CREATE TABLE calls (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        bot_id TEXT NOT NULL,
        started_by TEXT,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        ended TEXT CHECK (ended IN ('hung-up', 'disconnected')),
        incomplete INTEGER NOT NULL DEFAULT 0,
        subject TEXT,
        speech TEXT NOT NULL,
        voice TEXT,
        pace REAL NOT NULL,
        feedback TEXT CHECK (feedback IN ('good', 'bad'))
      );
      CREATE INDEX calls_by_task ON calls (task_id, started_at);
      CREATE UNIQUE INDEX calls_on_by_task ON calls (task_id) WHERE ended IS NULL;
      ALTER TABLE messages ADD COLUMN call_id TEXT;
    `,
  },
  {
    version: 57,
    // A routine's purpose: `brief`, a routine marked to write the person a brief, with what it may
    // read (`reads_json`) and where it is to go (`deliver_json`), as JSON: stored choices only. All
    // three null on every routine before, and on any routine that is not a brief.
    sql: `
      ALTER TABLE check_ins ADD COLUMN purpose TEXT;
      ALTER TABLE check_ins ADD COLUMN reads_json TEXT;
      ALTER TABLE check_ins ADD COLUMN deliver_json TEXT;
    `,
  },
  {
    version: 58,
    // How much of a bot's reply spoken on a call the person heard before its playback was cut
    // (`call.heard`), in UTF-16 units of its text; null on every other message.
    sql: "ALTER TABLE messages ADD COLUMN heard_up_to INTEGER;",
  },
  {
    version: 59,
    // A brief routine's reply that `publish_brief` wrote keeps its structure beside its text, as
    // JSON: sections, rows, checked sources and the read summary. Null on every other message.
    // And what each brief routine's run was handed as its turn started: the ids of its sources and
    // the counts, never their words. A row's sources are only ids its run was handed.
    sql: `
      ALTER TABLE messages ADD COLUMN brief_json TEXT;
      CREATE TABLE brief_handoffs (
        turn_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        check_in_id TEXT NOT NULL,
        sources_json TEXT NOT NULL,
        read_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX brief_handoffs_by_task ON brief_handoffs (task_id);
    `,
  },
  {
    version: 60,
    // Whether the person's profile goes into a bot's turns: on for every bot. And who saved each
    // item of a memory file and when, with the hash the file had when the engine last looked
    // (`memory/rows.ts`): a source of null is an item from before anyone recorded one.
    sql: `
      ALTER TABLE bots ADD COLUMN uses_profile INTEGER NOT NULL DEFAULT 1;
      CREATE TABLE memory_items (
        file TEXT NOT NULL,
        text TEXT NOT NULL,
        source_json TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (file, text)
      );
      CREATE TABLE memory_files (file TEXT PRIMARY KEY, hash TEXT NOT NULL);
    `,
  },
  {
    version: 61,
    // A bot's rules as a person set them with `bot.update`, as JSON; null when it has none. Kept
    // here alone, never in its `bot.json`, which its agent can write.
    sql: "ALTER TABLE bots ADD COLUMN rules_json TEXT;",
  },
  {
    version: 62,
    // A call of the engine's own tool that found what it was to make already there (`remember`).
    sql: `ALTER TABLE items ADD COLUMN engine_existed INTEGER;`,
  },
  {
    version: 63,
    // A turn the bot handed a brief itself (`start_brief`), with no routine behind it: its
    // hand-off's `check_in_id` is null, and `time_zone` is the zone its day is told in, which a
    // routine's run takes from its routine (null there). Every hand-off before is a routine's.
    sql: `
      CREATE TABLE brief_handoffs_next (
        turn_id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        check_in_id TEXT,
        time_zone TEXT,
        sources_json TEXT NOT NULL,
        read_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      INSERT INTO brief_handoffs_next
        (turn_id, task_id, check_in_id, sources_json, read_json, created_at)
        SELECT turn_id, task_id, check_in_id, sources_json, read_json, created_at
        FROM brief_handoffs;
      DROP TABLE brief_handoffs;
      ALTER TABLE brief_handoffs_next RENAME TO brief_handoffs;
      CREATE INDEX brief_handoffs_by_task ON brief_handoffs (task_id);
    `,
  },
  {
    version: 64,
    // Each skill a bot made or changed in a turn (`bots/learned.ts`), with the hash its file had
    // then and, for a changed one, its earlier text, which Undo puts back.
    sql: `
      CREATE TABLE skill_changes (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        change TEXT NOT NULL,
        hash TEXT NOT NULL,
        before_text TEXT,
        changed_at INTEGER NOT NULL,
        undone INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX skill_changes_by_task ON skill_changes (task_id);
    `,
  },
  {
    version: 65,
    // The tools a session of the bot's agent program last said it has, with that agent, as JSON
    // `{ agent, tools }`; null before any said.
    sql: "ALTER TABLE bots ADD COLUMN tools_json TEXT;",
  },
  {
    version: 66,
    // Missing grants are off. The access log outlives a bot, within its retention limits.
    sql: `
      ALTER TABLE receipts ADD COLUMN connection_hash TEXT;
      ALTER TABLE bots ADD COLUMN bot_sequence INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bots ADD COLUMN grant_since INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE connections (
        connected_by TEXT NOT NULL,
        reported INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL CHECK (provider = 'google'),
        address TEXT NOT NULL UNIQUE COLLATE NOCASE,
        state TEXT NOT NULL CHECK (state IN ('connected', 'disconnected', 'needs-reconnect')),
        scopes_json TEXT NOT NULL,
        connected_at INTEGER NOT NULL
      );
      CREATE TABLE connection_grants (
        connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        capability TEXT NOT NULL CHECK (capability IN ('read', 'draft', 'send', 'calendar-read', 'calendar-change')),
        mode TEXT NOT NULL CHECK (mode IN ('allow', 'ask')),
        CHECK (mode = 'ask' OR capability NOT IN ('send', 'calendar-change')),
        PRIMARY KEY (connection_id, bot_id, capability)
      );
      CREATE INDEX grants_by_bot ON connection_grants (bot_id, connection_id);
      CREATE TABLE connection_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
        bot_id TEXT NOT NULL,
        bot_sequence INTEGER NOT NULL,
        agent TEXT NOT NULL,
        removed_by TEXT,
        capability TEXT NOT NULL CHECK (capability IN ('read', 'draft', 'send', 'calendar-read', 'calendar-change', 'bot.remove')),
        outcome TEXT NOT NULL CHECK (outcome IN ('pending', 'ok', 'blocked', 'asked', 'denied', 'failed')),
        occurred_at INTEGER NOT NULL,
        item_count INTEGER NOT NULL CHECK (item_count >= 0),
        item_ids_json TEXT NOT NULL
      );
      CREATE INDEX connection_log_by_time ON connection_log (occurred_at);
      CREATE INDEX connection_log_by_account ON connection_log (connection_id, id);
    `,
  },
  {
    version: 67,
    // 1 on a bot's whole message that is a progress note on the way to its turn's answer
    // (`TaskAnswer`); null on every other message, and on every message before.
    sql: "ALTER TABLE messages ADD COLUMN progress INTEGER;",
  },
  {
    version: 68,
    // The actions a person answered "Always allow" for, as JSON; null when there are none. Kept
    // here alone, as its rules are.
    sql: "ALTER TABLE bots ADD COLUMN allowed_json TEXT;",
  },
  {
    version: 69,
    sql: `
      ALTER TABLE connections ADD COLUMN scope_loss_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE connections ADD COLUMN subject_key TEXT;
      CREATE UNIQUE INDEX connections_by_subject ON connections(subject_key);
    `,
  },
  {
    version: 70,
    // Keep line_json empty for missed runs. A reader that sees an unfamiliar line hides its text.
    sql: "ALTER TABLE messages ADD COLUMN missed_run_json TEXT;",
  },
  {
    version: 71,
    // Allow busy as in 35. Dropping turns now cascades to its attempts even with deferred keys.
    sql: `
      PRAGMA defer_foreign_keys = ON;
      CREATE TABLE attempts_old AS SELECT * FROM turn_attempts;
      CREATE TABLE turns_old AS SELECT * FROM turns;
      DROP TABLE turns;
      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        message_id TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('queued', 'running', 'finished', 'stopped', 'failed')),
        can_steer INTEGER NOT NULL DEFAULT 0,
        stop_requested INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        ended_at INTEGER,
        failure_kind TEXT CHECK (failure_kind IN ('usage-limit', 'not-found', 'not-signed-in',
          'process-ended', 'engine-restarted', 'model-refused', 'home-changed', 'auth-required',
          'choice-needed', 'busy', 'other')),
        failure_message TEXT,
        resets_at INTEGER,
        stop_reason TEXT CHECK (stop_reason IN ('limit')),
        failure_detail TEXT,
        subscription_id TEXT,
        failure_choice TEXT,
        works_on TEXT,
        recovery_json TEXT
      );
      INSERT INTO turns SELECT * FROM turns_old;
      DROP TABLE turns_old;
      CREATE INDEX turns_by_task ON turns (task_id, status);
      INSERT INTO turn_attempts SELECT * FROM attempts_old;
      DROP TABLE attempts_old;
    `,
  },
  {
    version: 72,
    // The sequence of the `grant.changed` that set each grant. A bot's use of it is current only
    // when it was set after the bot's last relevant change. A grant from before carries 0.
    sql: "ALTER TABLE connection_grants ADD COLUMN since INTEGER NOT NULL DEFAULT 0;",
  },
  {
    version: 73,
    // The line a make says once its bot's creation settles: that it was made, or that it could
    // not be. A make from before has its line already.
    sql: "ALTER TABLE bot_makes ADD COLUMN line_json TEXT;",
  },
  {
    version: 74,
    // When a person marked the task unread, apart from the engine's own mark for a reply nobody saw.
    sql: "ALTER TABLE tasks ADD COLUMN marked_unread_at INTEGER;",
  },
  {
    version: 75,
    // A task started from another keeps the tasks above it in that chain of starts, each with its
    // bot, nearest first, as they were when it started: what another bot asked it from stays its
    // own once a task above is deleted. A routine a bot scheduled keeps the task it was scheduled
    // in and the chain above that, for its runs. NULL or empty: started by no task. A record from
    // before kept no chains, and none is made up for it, by depth alone: a task at the top (depth
    // 0) keeps none, any task below it is unknown. A routine follows the task it was scheduled in:
    // an empty chain under one at the top, unknown under any other or with that task gone.
    sql: `
      ALTER TABLE tasks ADD COLUMN chain_json TEXT;
      ALTER TABLE check_ins ADD COLUMN chain_json TEXT;
      UPDATE tasks SET chain_json = '[{"unknown":true}]' WHERE chain_depth > 0;
      UPDATE check_ins SET chain_json = CASE
          WHEN (SELECT chain_depth FROM tasks WHERE tasks.id = check_ins.started_by_task) = 0
          THEN '[]' ELSE '[{"unknown":true}]' END
        WHERE started_by_task IS NOT NULL;
    `,
  },
  {
    version: 76,
    // The files a person gave a bot to use (#3857), by name, with the hash and size of what they
    // gave: of what is in its references/, only a file of a given name that still matches is
    // theirs. Anything else put there, by the bot or anyone, is no reference. `removed_at`: the
    // person took it back; the row stays so the bot is still told it has none, and neither counts,
    // holds its name nor shows.
    sql: `
      CREATE TABLE bot_references (
        bot_id TEXT NOT NULL,
        name TEXT NOT NULL,
        added_at INTEGER NOT NULL,
        hash TEXT NOT NULL,
        size INTEGER NOT NULL,
        removed_at INTEGER,
        PRIMARY KEY (bot_id, name)
      );
    `,
  },
  {
    version: 77,
    // Each of a bot's own settings changed from its chat (`bots/own-settings.ts`): what it was
    // before, which Undo puts back, and what the change left (a file's hash, or `ask` or `full`).
    // And for each bot, a count of the changes to its job and instructions and their Undo, which
    // tells the apps to read them again.
    sql: `
      CREATE TABLE setting_changes (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        setting TEXT NOT NULL CHECK (setting IN ('job', 'instructions', 'asking')),
        before_text TEXT,
        after TEXT NOT NULL,
        changed_at INTEGER NOT NULL,
        undone INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX setting_changes_by_task ON setting_changes (task_id);
      ALTER TABLE bots ADD COLUMN instructions_rev INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 78,
    // What a bot's own change to a routine replaced, with that change's id, so the Undo on its line
    // can put it back. A routine changed before has none, and its changes had no line.
    sql: "ALTER TABLE check_ins ADD COLUMN undo_json TEXT;",
  },
  {
    version: 79,
    // A turn cut off by its machine's disconnect fails as `machine-away`, and a routine whose bot's
    // machine isn't connected is skipped as `skipped-away`: the three tables are made again with
    // those allowed, as in 71 and 45.
    sql: `
      PRAGMA defer_foreign_keys = ON;
      CREATE TABLE attempts_old AS SELECT * FROM turn_attempts;
      CREATE TABLE turns_old AS SELECT * FROM turns;
      DROP TABLE turns;
      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        message_id TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('queued', 'running', 'finished', 'stopped', 'failed')),
        can_steer INTEGER NOT NULL DEFAULT 0,
        stop_requested INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        ended_at INTEGER,
        failure_kind TEXT CHECK (failure_kind IN ('usage-limit', 'not-found', 'not-signed-in',
          'process-ended', 'engine-restarted', 'model-refused', 'home-changed', 'auth-required',
          'choice-needed', 'busy', 'machine-away', 'other')),
        failure_message TEXT,
        resets_at INTEGER,
        stop_reason TEXT CHECK (stop_reason IN ('limit')),
        failure_detail TEXT,
        subscription_id TEXT,
        failure_choice TEXT,
        works_on TEXT,
        recovery_json TEXT
      );
      INSERT INTO turns SELECT * FROM turns_old;
      DROP TABLE turns_old;
      CREATE INDEX turns_by_task ON turns (task_id, status);
      INSERT INTO turn_attempts SELECT * FROM attempts_old;
      DROP TABLE attempts_old;
      CREATE TABLE check_ins_v79 (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        name TEXT NOT NULL,
        text TEXT NOT NULL,
        schedule_json TEXT NOT NULL,
        target TEXT NOT NULL CHECK (target IN ('new-task', 'one-task')),
        task_id TEXT,
        enabled INTEGER NOT NULL,
        paused_reason TEXT CHECK (paused_reason IN ('person', 'imported', 'bot-removed')),
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_status TEXT CHECK (last_status IN ('sent', 'skipped-missed', 'skipped-busy',
          'skipped-too-soon', 'skipped-no-subscription', 'skipped-away', 'failed')),
        last_error TEXT,
        made_by TEXT NOT NULL CHECK (made_by IN ('person', 'bot', 'import')),
        source_id TEXT UNIQUE,
        created_at INTEGER NOT NULL,
        started_by_task TEXT,
        chain_depth INTEGER NOT NULL DEFAULT 0,
        removed_at INTEGER,
        change_id TEXT,
        purpose TEXT,
        reads_json TEXT,
        deliver_json TEXT,
        chain_json TEXT,
        undo_json TEXT
      );
      INSERT INTO check_ins_v79 SELECT * FROM check_ins;
      CREATE TABLE check_in_runs_v79 (
        id TEXT PRIMARY KEY,
        check_in_id TEXT NOT NULL REFERENCES check_ins_v79 (id),
        slot INTEGER NOT NULL,
        fired_at INTEGER NOT NULL,
        task_id TEXT,
        turn_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('sent', 'skipped-missed', 'skipped-busy',
          'skipped-too-soon', 'skipped-no-subscription', 'skipped-away', 'failed')),
        reason TEXT
      );
      INSERT INTO check_in_runs_v79 SELECT * FROM check_in_runs;
      DROP TABLE check_in_runs;
      DROP TABLE check_ins;
      ALTER TABLE check_ins_v79 RENAME TO check_ins;
      ALTER TABLE check_in_runs_v79 RENAME TO check_in_runs;
      CREATE INDEX check_ins_by_bot ON check_ins (bot_id);
      CREATE INDEX check_in_runs_by_check_in ON check_in_runs (check_in_id);
    `,
  },
  {
    version: 80,
    // The owner identifies a particular pairing. Neither its name nor its scopes identify it.
    sql: `
      ALTER TABLE devices ADD COLUMN owner_device INTEGER NOT NULL DEFAULT 0
        CHECK (owner_device IN (0, 1));
    `,
  },
  {
    version: 81,
    // After local access ends, only an explicit retry can use the saved sign-in for revocation.
    sql: `
      ALTER TABLE connections ADD COLUMN revoke_pending INTEGER NOT NULL DEFAULT 0
        CHECK (revoke_pending IN (0, 1));
    `,
  },
  {
    version: 82,
    // The agent's work item an approval is for, by the id its item carries, when the agent named
    // it (`AgentRequest.itemId`). Null on every request before, and on any whose agent named none.
    sql: "ALTER TABLE requests ADD COLUMN item_id TEXT;",
  },
  {
    version: 83,
    // What each run used, as its program reported it (`turns/usage.ts`), and each conversation's
    // running total after its last run, all null for one that only began. A run that ended before
    // this counts nowhere: `usage_counted_from` is when the counting began.
    sql: `
      CREATE TABLE turn_usage (
        turn_id TEXT PRIMARY KEY,
        part INTEGER NOT NULL CHECK (part IN (0, 1)),
        tokens_read INTEGER,
        tokens_reread INTEGER,
        tokens_written INTEGER,
        cost REAL,
        cost_unit TEXT
      );
      CREATE TABLE conversation_usage (
        task_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        tokens_read INTEGER,
        tokens_reread INTEGER,
        tokens_written INTEGER,
        cost REAL,
        cost_unit TEXT,
        PRIMARY KEY (task_id, conversation_id)
      );
      INSERT OR REPLACE INTO meta (key, value)
        VALUES ('usage_counted_from', CAST(unixepoch() * 1000 AS TEXT));
    `,
  },
  {
    version: 84,
    // Whether a file given to a bot came with an imported bot. No earlier row says: those read as
    // given by the owner, as they did.
    sql: `
      ALTER TABLE bot_references ADD COLUMN imported INTEGER NOT NULL DEFAULT 0
        CHECK (imported IN (0, 1));
    `,
  },
  {
    version: 85,
    // Who a message or a routine is from, and what they were allowed then (`turns/speaker.ts`).
    // Null where nothing was recorded, as for every row from before.
    sql: `
      ALTER TABLE messages ADD COLUMN person_id TEXT;
      ALTER TABLE messages ADD COLUMN allowed TEXT CHECK (allowed IN ('owner', 'manage', 'operate'));
      ALTER TABLE check_ins ADD COLUMN person_id TEXT;
      ALTER TABLE check_ins ADD COLUMN allowed TEXT CHECK (allowed IN ('owner', 'manage', 'operate'));
    `,
  },
  {
    // The files a person gave the bot that an item read (#3867), as a JSON list of
    // `ReferenceRead`; NULL for an item that read none, or one kept before.
    version: 86,
    sql: `ALTER TABLE items ADD COLUMN files_read_json TEXT;`,
  },
  {
    version: 87,
    // A bot this engine dropped in a move whose home hasn't yet confirmed it arrived (`move.ts`).
    // No earlier row says: no released build moved a bot.
    sql: `
      ALTER TABLE bots ADD COLUMN arrival_unconfirmed INTEGER NOT NULL DEFAULT 0
        CHECK (arrival_unconfirmed IN (0, 1));
    `,
  },
  {
    version: 88,
    // A bot a machine's move made arrive here: that machine sends nothing more of it, wherever it
    // works since (`move.ts`). No earlier row says: no released build moved a bot.
    sql: `ALTER TABLE bots ADD COLUMN arrived INTEGER NOT NULL DEFAULT 0 CHECK (arrived IN (0, 1));`,
  },
  {
    version: 89,
    // When each of a bot's allowed actions is allowed from here on, in the same order. None for one
    // from before: with its task gone, no answer left tells which one counted. Connector tools an
    // older engine kept go: `allowedOf` takes none, so they allow nothing. And whether Claude Code itself was told "always" for the
    // bot, before the engine only ever told it "once": it may still keep that.
    sql: `
      ALTER TABLE bots ADD COLUMN allowed_at_json TEXT;
      ALTER TABLE bots ADD COLUMN kept_always_json TEXT;
      UPDATE bots SET kept_always_json = '["claude"]' WHERE EXISTS (
        SELECT 1 FROM tasks t JOIN requests r ON r.task_id = t.id
        WHERE t.bot_id = bots.id AND r.kind = 'approval' AND r.status = 'answered'
          AND json_extract(r.answer_json, '$.optionId') = 'always_allow'
          AND json_extract(r.action_json, '$.computer') IS NULL
      );
      UPDATE bots SET allowed_json = (
        SELECT CASE WHEN COUNT(*) = 0 THEN NULL ELSE json_group_array(json(value)) END FROM (
          SELECT value FROM json_each(bots.allowed_json)
          WHERE COALESCE(substr(json_extract(value, '$.tool'), 1, 5), '') <> 'mcp__'
          ORDER BY key
        )
      ) WHERE allowed_json IS NOT NULL;
    `,
  },
  {
    version: 90,
    // How many runs a bot may have in a day (`turns/run-limit.ts`): its number, null for none; the
    // times of a deleted task's runs; the index the count reads; the runs a chat's line says are
    // used; and whether a person asked for a routine's time, read as they did for every one from
    // before. A run skipped for the limit is `skipped-run-limit`: the check-ins' two tables are made
    // again with that allowed, as in 79.
    sql: `
      ALTER TABLE bots ADD COLUMN runs_a_day INTEGER
        CHECK (runs_a_day IS NULL OR runs_a_day BETWEEN 1 AND 1000);
      ALTER TABLE messages ADD COLUMN runs_used INTEGER;
      CREATE INDEX messages_runs_used ON messages (created_at) WHERE runs_used IS NOT NULL;
      CREATE INDEX turns_by_start ON turns (started_at);
      CREATE TABLE deleted_runs (bot_id TEXT NOT NULL, started_at INTEGER NOT NULL);
      CREATE INDEX deleted_runs_by_bot ON deleted_runs (bot_id, started_at);
      PRAGMA defer_foreign_keys = ON;
      CREATE TABLE check_ins_new (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        name TEXT NOT NULL,
        text TEXT NOT NULL,
        schedule_json TEXT NOT NULL,
        target TEXT NOT NULL CHECK (target IN ('new-task', 'one-task')),
        task_id TEXT,
        enabled INTEGER NOT NULL,
        paused_reason TEXT CHECK (paused_reason IN ('person', 'imported', 'bot-removed')),
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_status TEXT CHECK (last_status IN ('sent', 'skipped-missed', 'skipped-busy',
          'skipped-too-soon', 'skipped-no-subscription', 'skipped-away', 'skipped-run-limit',
          'failed')),
        last_error TEXT,
        made_by TEXT NOT NULL CHECK (made_by IN ('person', 'bot', 'import')),
        source_id TEXT UNIQUE,
        created_at INTEGER NOT NULL,
        started_by_task TEXT,
        chain_depth INTEGER NOT NULL DEFAULT 0,
        removed_at INTEGER,
        change_id TEXT,
        purpose TEXT,
        reads_json TEXT,
        deliver_json TEXT,
        chain_json TEXT,
        undo_json TEXT,
        person_id TEXT,
        allowed TEXT CHECK (allowed IN ('owner', 'manage', 'operate')),
        asked_for INTEGER NOT NULL DEFAULT 1 CHECK (asked_for IN (0, 1))
      );
      INSERT INTO check_ins_new SELECT *, 1 FROM check_ins;
      CREATE TABLE check_in_runs_new (
        id TEXT PRIMARY KEY,
        check_in_id TEXT NOT NULL REFERENCES check_ins_new (id),
        slot INTEGER NOT NULL,
        fired_at INTEGER NOT NULL,
        task_id TEXT,
        turn_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('sent', 'skipped-missed', 'skipped-busy',
          'skipped-too-soon', 'skipped-no-subscription', 'skipped-away', 'skipped-run-limit',
          'failed')),
        reason TEXT
      );
      INSERT INTO check_in_runs_new SELECT * FROM check_in_runs;
      DROP TABLE check_in_runs;
      DROP TABLE check_ins;
      ALTER TABLE check_ins_new RENAME TO check_ins;
      ALTER TABLE check_in_runs_new RENAME TO check_in_runs;
      CREATE INDEX check_ins_by_bot ON check_ins (bot_id);
      CREATE INDEX check_in_runs_by_check_in ON check_in_runs (check_in_id);
    `,
  },
  {
    version: 91,
    // The join a bot dropped in a move went to: the engine's id and this computer's session there
    // (`move.ts`). A null join predates this record, so only a matching landing can confirm it.
    sql: "ALTER TABLE bots ADD COLUMN arrival_join TEXT;",
  },
  {
    version: 92,
    // Where each device said it runs: 1 on the engine's own computer, 0 on another, NULL not said
    // yet. And the meta key `joined`, which says a device ever connected with its session. A record
    // from before it that had one, or where a code was made and that can't be told, has one.
    sql: `
      ALTER TABLE devices ADD COLUMN here INTEGER CHECK (here IN (0, 1));
      INSERT INTO meta (key, value) SELECT 'joined', 'device'
        WHERE EXISTS (SELECT 1 FROM devices WHERE claimed = 1 AND scopes_json NOT LIKE '%"work"%')
          OR EXISTS (SELECT 1 FROM meta WHERE key = 'sharing');
    `,
  },
  {
    version: LIBRARY_MIGRATION,
    // The skills shared between bots (`library/rows.ts`): each skill, every version of it with who
    // made it, each version's files by the hash of their bytes in `library/`, every switch for a
    // bot, and what each bot's folder holds of it. A version whose files rows are gone has lost
    // its text; its name, who and when stay. No earlier row: no released build shared a skill.
    sql: `
      CREATE TABLE library_skills (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        version_id TEXT NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1))
      );
      CREATE TABLE library_versions (
        id TEXT PRIMARY KEY,
        skill_id TEXT NOT NULL REFERENCES library_skills (id),
        sequence INTEGER NOT NULL,
        change TEXT NOT NULL
          CHECK (change IN ('made', 'shared', 'edited', 'renamed', 'deleted', 'restored')),
        name TEXT NOT NULL,
        hash TEXT NOT NULL,
        size INTEGER NOT NULL,
        person_id TEXT,
        allowed TEXT CHECK (allowed IN ('owner', 'manage', 'operate')),
        from_bot_id TEXT,
        from_turn_id TEXT,
        at INTEGER NOT NULL,
        UNIQUE (skill_id, sequence)
      );
      CREATE TABLE library_files (
        version_id TEXT NOT NULL REFERENCES library_versions (id),
        path TEXT NOT NULL,
        hash TEXT NOT NULL,
        size INTEGER NOT NULL,
        executable INTEGER NOT NULL CHECK (executable IN (0, 1)),
        PRIMARY KEY (version_id, path)
      );
      CREATE INDEX library_files_by_hash ON library_files (hash);
      CREATE TABLE library_switches (
        skill_id TEXT NOT NULL REFERENCES library_skills (id),
        bot_id TEXT,
        sequence INTEGER NOT NULL,
        is_on INTEGER NOT NULL CHECK (is_on IN (0, 1)),
        person_id TEXT,
        allowed TEXT CHECK (allowed IN ('owner', 'manage', 'operate')),
        at INTEGER NOT NULL,
        PRIMARY KEY (skill_id, sequence)
      );
      CREATE INDEX library_switches_by_bot ON library_switches (bot_id);
      CREATE TABLE library_copies (
        skill_id TEXT NOT NULL REFERENCES library_skills (id),
        bot_id TEXT NOT NULL,
        version_id TEXT,
        placing_id TEXT,
        archived_as TEXT,
        ran_version_id TEXT,
        ran_changed INTEGER CHECK (ran_changed IN (0, 1)),
        ran_turn_id TEXT,
        ran_at INTEGER,
        PRIMARY KEY (skill_id, bot_id)
      );
    `,
  },
  {
    version: 94,
    // The reply another bot's task sent back, found without reading the whole of the task it came
    // to. With `ordinal`, or SQLite reads by the task's order instead.
    sql: `
      CREATE INDEX messages_by_from_task ON messages (task_id, from_task, ordinal)
        WHERE from_task IS NOT NULL;
    `,
  },
  {
    version: 95,
    // The first message a message's work came from, and how many tasks each first message has
    // started (`turns/first-message.ts`). Null for a message that is its own, as for every row
    // from before. A row of the count names a message that may be gone.
    sql: `
      ALTER TABLE messages ADD COLUMN first_message_id TEXT;
      CREATE TABLE message_starts (
        first_message_id TEXT PRIMARY KEY,
        tasks INTEGER NOT NULL
      );
    `,
  },
  {
    version: 96,
    // A person's message handed from a task straight to another bot (`task.handTo`): its hand-off
    // has no turn behind it, only the person's message (`source_message_id`), and the tool is
    // `person`. The message keeps the bot and task it went to; null on every other message.
    sql: `
      CREATE TABLE handoffs_next (
        task_id TEXT PRIMARY KEY,
        source_task_id TEXT NOT NULL,
        source_turn_id TEXT,
        source_message_id TEXT,
        tool TEXT NOT NULL CHECK (tool IN ('message_bot', 'start_task', 'person')),
        bot_id TEXT NOT NULL,
        turn_id TEXT,
        stop TEXT CHECK (stop IN ('pending', 'cancelled', 'finished', 'refused', 'uncertain',
          'stopped')),
        reply_back INTEGER NOT NULL DEFAULT 0,
        CHECK ((tool = 'person') = (source_turn_id IS NULL)),
        CHECK ((tool = 'person') = (source_message_id IS NOT NULL))
      );
      INSERT INTO handoffs_next
        (task_id, source_task_id, source_turn_id, tool, bot_id, turn_id, stop, reply_back)
        SELECT task_id, source_task_id, source_turn_id, tool, bot_id, turn_id, stop, reply_back
        FROM handoffs ORDER BY rowid;
      DROP TABLE handoffs;
      ALTER TABLE handoffs_next RENAME TO handoffs;
      CREATE INDEX handoffs_by_source_turn ON handoffs (source_turn_id);
      CREATE INDEX handoffs_by_turn ON handoffs (turn_id);
      CREATE INDEX handoffs_by_source_message ON handoffs (source_message_id);
      ALTER TABLE messages ADD COLUMN handed_to_json TEXT;
    `,
  },
  {
    version: 97,
    // The people of a team besides the original owner (`local_person`): with no row there is no
    // team, and one removed keeps their row. Whose each device is; whose words the reply a waiting
    // call was given holds; who made each chat, null for the original owner's; who answered a
    // request, null for no person the engine knows and for an answer of its own; and who put each
    // file, or was given it back.
    sql: `
      CREATE TABLE people (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'member')),
        added_at INTEGER NOT NULL,
        removed_at INTEGER
      );
      ALTER TABLE devices ADD COLUMN person_id TEXT;
      ALTER TABLE handoffs ADD COLUMN person_id TEXT;
      ALTER TABLE handoffs ADD COLUMN allowed TEXT CHECK (allowed IN ('owner', 'manage', 'operate'));
      -- What an answer given before this holds isn't known here in full. It counts as the least
      -- where anyone allowed no more spoke in its task or in one whose answer that task was given,
      -- and where any of these tasks is gone.
      WITH RECURSIVE low (task_id) AS (
        SELECT task_id FROM messages WHERE allowed = 'operate'
        UNION SELECT task_id FROM handoffs
          WHERE reply_back = 4 AND task_id NOT IN (SELECT id FROM tasks)
        UNION SELECT handoffs.source_task_id FROM handoffs JOIN low USING (task_id)
          WHERE handoffs.reply_back = 4
      )
      UPDATE handoffs SET allowed = 'operate' WHERE reply_back = 4
        AND task_id IN (SELECT task_id FROM low);
      ALTER TABLE tasks ADD COLUMN person_id TEXT;
      CREATE INDEX tasks_by_person ON tasks (person_id) WHERE person_id IS NOT NULL;
      ALTER TABLE requests ADD COLUMN answered_by TEXT;
      ALTER TABLE files ADD COLUMN person_id TEXT;
    `,
  },
  {
    version: RUN_USE_MIGRATION,
    // What each run used, kept apart from its task (`turns/use.ts`): one row for each run given to
    // its program or that reported something, with the bot whose task ran it, its agent, its
    // subscription and the model it asked for (null: the agent's default). `reported` is 0 for a
    // run that said nothing, and the cost its program gave as `turn_usage` has it, the run's own
    // share. A run a restart cut that said nothing has none, as the next report on
    // its conversation holds what it used. It stays when its task is deleted; a bot deleted for
    // good leaves its numbers with no bot (`bot_id` null), and a removed subscription its last name.
    // Filled in one statement from the runs since counting began, a removed subscription's name
    // from its removal. An imported run is none of this engine's. A message's `handed_at` is set
    // for each of its attempts once one runs, so of those that said nothing only its newest counts.
    sql: `
      CREATE TABLE run_use (
        turn_id TEXT PRIMARY KEY,
        ended_at INTEGER NOT NULL,
        bot_id TEXT,
        agent TEXT NOT NULL,
        subscription_id TEXT,
        subscription_name TEXT,
        model TEXT,
        reported INTEGER NOT NULL CHECK (reported IN (0, 1)),
        part INTEGER NOT NULL CHECK (part IN (0, 1)),
        tokens_read INTEGER,
        tokens_reread INTEGER,
        tokens_written INTEGER,
        cost REAL,
        cost_unit TEXT
      );
      CREATE INDEX run_use_by_end ON run_use (ended_at);
      INSERT INTO run_use
        SELECT runs.id, runs.ended_at, tasks.bot_id, bots.agent, runs.subscription_id,
          CASE WHEN NOT EXISTS (SELECT 1 FROM subscriptions WHERE id = runs.subscription_id)
            THEN (SELECT name FROM subscription_removals
              WHERE subscription_removals.subscription_id = runs.subscription_id) END,
          (SELECT model FROM turn_attempts WHERE turn_attempts.turn_id = runs.id
            ORDER BY generation DESC LIMIT 1),
          turn_usage.turn_id IS NOT NULL, COALESCE(turn_usage.part, 0),
          turn_usage.tokens_read, turn_usage.tokens_reread, turn_usage.tokens_written,
          turn_usage.cost, turn_usage.cost_unit
        FROM (SELECT turns.*, ROW_NUMBER() OVER (PARTITION BY message_id
            ORDER BY created_at DESC, rowid DESC) AS place FROM turns) AS runs
          JOIN tasks ON tasks.id = runs.task_id
          JOIN bots ON bots.id = tasks.bot_id
          LEFT JOIN messages ON messages.id = runs.message_id
          LEFT JOIN turn_usage ON turn_usage.turn_id = runs.id
        WHERE runs.ended_at IS NOT NULL
          AND runs.ended_at >= CAST((SELECT value FROM meta WHERE key = 'usage_counted_from')
            AS INTEGER)
          AND (messages.id IS NULL OR messages.source IS NULL)
          AND (turn_usage.turn_id IS NOT NULL OR (messages.handed_at IS NOT NULL
            AND runs.place = 1 AND runs.failure_kind IS NOT 'engine-restarted'));
    `,
  },
  {
    version: 99,
    // When a call that waited was given the reply: whose words with no person are goes by it. Null
    // for one given before this.
    sql: "ALTER TABLE handoffs ADD COLUMN given_at INTEGER;",
  },
  {
    version: BOT_TEAMS_MIGRATION,
    // The bot teams (`bots/teams.ts`): each team, its bots with what each does there, and the chats
    // begun with it. A team whose lead was deleted for good has none until a person chooses one. A
    // chat keeps the bots and the way of talking it began with; its lead is its task's own bot.
    sql: `
      CREATE TABLE bot_teams (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        goal TEXT,
        lead_bot_id TEXT,
        route TEXT NOT NULL CHECK (route IN ('lead', 'open')),
        example TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        removed_at INTEGER
      );
      CREATE TABLE bot_team_members (
        team_id TEXT NOT NULL REFERENCES bot_teams (id),
        bot_id TEXT NOT NULL,
        role TEXT NOT NULL,
        position INTEGER NOT NULL,
        PRIMARY KEY (team_id, bot_id)
      );
      CREATE INDEX bot_team_members_by_bot ON bot_team_members (bot_id);
      CREATE TABLE bot_team_chats (
        task_id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL REFERENCES bot_teams (id),
        route TEXT NOT NULL CHECK (route IN ('lead', 'open')),
        members_json TEXT NOT NULL
      );
      CREATE INDEX bot_team_chats_by_team ON bot_team_chats (team_id);
    `,
  },
  {
    version: CHAT_MIGRATION,
    // Slack and Discord chats (`chat/`), off in every release. Times are in ms. A link is never
    // changed but for its bot, when its person moves it. `chat_threads` has the task each
    // thread goes on in, `''` for what is in none, and when its last message came. It goes with its
    // link or its task. `person_id` is who linked it: the original owner's reference
    // (`local_person`) or one of `people`. `name` is what the place is called. `chat_events` keeps
    // no foreign key to its link, so what became of a post outlives the link, and no words: those
    // are the task's, by `message_id`. Its `provider_at` is the earliest the provider proves the
    // message was sent, and `seq` is never used again. A message's `via` is the service it came
    // through. A turn's `read_service` says it was given words from a service of another chat, by a
    // tool or in a brief's list (`turns/speaker.ts`), and its `used_account` that it used one of the
    // owner's connected accounts (`tools/turn-reads.ts`). Both go with the turn's row alone.
    sql: `
      ALTER TABLE messages ADD COLUMN via TEXT;
      ALTER TABLE turns ADD COLUMN read_service INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE turns ADD COLUMN used_account INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX messages_by_service ON messages (task_id) WHERE via IS NOT NULL;

      CREATE TABLE chat_links (
        id TEXT PRIMARY KEY,
        service TEXT NOT NULL CHECK (service IN ('slack', 'discord')),
        installation_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        place_id TEXT NOT NULL,
        thread_id TEXT,
        sender_id TEXT NOT NULL,
        person_id TEXT NOT NULL,
        bot_id TEXT NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
        audience TEXT NOT NULL CHECK (audience IN ('private', 'shared')),
        name TEXT NOT NULL,
        linked_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX chat_links_private_slack ON chat_links (workspace_id, person_id)
        WHERE service = 'slack' AND audience = 'private';
      CREATE UNIQUE INDEX chat_links_place ON chat_links (service, workspace_id, place_id,
        IFNULL(thread_id, ''), CASE audience WHEN 'shared' THEN '' ELSE sender_id END);
      CREATE INDEX chat_links_by_bot ON chat_links (bot_id);

      CREATE TABLE chat_threads (
        link_id TEXT NOT NULL REFERENCES chat_links (id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL,
        task_id TEXT NOT NULL UNIQUE REFERENCES tasks (id) ON DELETE CASCADE,
        last_at INTEGER NOT NULL,
        PRIMARY KEY (link_id, thread_id)
      );

      CREATE TABLE chat_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        link_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        received_at INTEGER NOT NULL,
        provider_at INTEGER NOT NULL,
        reply_until INTEGER,
        thread_id TEXT,
        message_id TEXT NOT NULL,
        turn_id TEXT,
        answer_digest TEXT,
        state TEXT NOT NULL
          CHECK (state IN ('waiting', 'running', 'asking', 'claimed', 'settled')),
        outcome TEXT
          CHECK (outcome IN ('posted', 'failed', 'uncertain', 'ended', 'expired')),
        UNIQUE (workspace_id, event_id),
        CHECK ((state = 'settled') = (outcome IS NOT NULL))
      );
      CREATE INDEX chat_events_open ON chat_events (seq) WHERE state <> 'settled';
      CREATE INDEX chat_events_by_link ON chat_events (link_id, received_at);
    `,
  },
  {
    version: CHAT_SERVICE_MIGRATION,
    // What the engine keeps about the channel service (`chat/service.ts`). `chat_service_links`:
    // each link the service may still have (`held`), its place as the service named it, and, once
    // the service ended it, why (`ended`), until its person takes it off the list. `gone_at`: when
    // the last one in a Slack workspace was unlinked and the app's sign-in there hadn't ended yet.
    // `chat_posts`: each post of a reply, under the id it is sent with, written before it is sent;
    // `digest` is of its words, which are the task's. `chat_cards`: each reply shown to its person for
    // a yes, and when a copy they asked to see runs out (`until`). A message keeps who sees the reply
    // to it (`audience`), its link's own when null, and whether its words or files are someone else's
    // (`others`). `chat_files`: the files a message came with, as the service names them, and whether
    // they wait (0), are being fetched (1) or came (2).
    // `chat_offers`: each line that offered a new chat, or began one, by the id its button names,
    // and each press on Post or Don't post that settled an answer, by its own (`line`: which).
    sql: `
      ALTER TABLE chat_events ADD COLUMN audience TEXT
        CHECK (audience IN ('private', 'shared'));
      ALTER TABLE chat_events ADD COLUMN others INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE chat_service_links (
        id TEXT PRIMARY KEY,
        service TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        workspace TEXT,
        place_id TEXT NOT NULL,
        place TEXT,
        audience TEXT NOT NULL,
        person_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        linked_at INTEGER NOT NULL,
        held INTEGER NOT NULL DEFAULT 1,
        trouble TEXT CHECK (trouble IN ('app-removed', 'sign-in-ended', 'permission-missing',
          'place-gone', 'moved', 'ended', 'unrevoked')),
        gone_at INTEGER
      );
      CREATE TABLE chat_posts (
        send_id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL REFERENCES chat_events (seq) ON DELETE CASCADE,
        part INTEGER NOT NULL,
        digest TEXT NOT NULL,
        state TEXT NOT NULL
          CHECK (state IN ('written', 'sending', 'posted', 'failed', 'uncertain')),
        why TEXT,
        UNIQUE (seq, part)
      );
      CREATE TABLE chat_files (
        seq INTEGER PRIMARY KEY REFERENCES chat_events (seq) ON DELETE CASCADE,
        files TEXT NOT NULL,
        begun INTEGER NOT NULL
      );
      CREATE TABLE chat_offers (
        card TEXT PRIMARY KEY,
        link_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        seq INTEGER REFERENCES chat_events (seq) ON DELETE CASCADE,
        line TEXT NOT NULL,
        used INTEGER NOT NULL,
        at INTEGER NOT NULL
      );
      CREATE TABLE chat_cards (
        seq INTEGER PRIMARY KEY REFERENCES chat_events (seq) ON DELETE CASCADE,
        gone INTEGER NOT NULL DEFAULT 0,
        until INTEGER
      );
    `,
  },
  {
    version: CARD_FILES_MIGRATION,
    // The email card a file is kept for (`tools/put.ts`): the engine's own copy, with no message.
    // Null for every other file, as for each one from before.
    sql: "ALTER TABLE files ADD COLUMN request_id TEXT;",
  },
  {
    version: WEEK_LIMIT_MIGRATION,
    // A bot's weekly limit in tokens (`turns/week-limit.ts`): null for none; whether it pauses new
    // work or only warns; for one week only, when that week ends. When its main chat was last told
    // it reached the limit, and at what number, the same for a repeating routine skipped there, and
    // when a run of it was last not counted, so each is said once a week. The time of a one-time
    // routine that came at the limit and so didn't run. What a refusal a client acts on carries
    // beside its words. The runs of a bot are read by bot and end, so a week's are read alone.
    sql: `
      ALTER TABLE bots ADD COLUMN week_tokens INTEGER
        CHECK (week_tokens IS NULL OR week_tokens BETWEEN 1000 AND 1000000000000);
      ALTER TABLE bots ADD COLUMN week_pause INTEGER NOT NULL DEFAULT 1 CHECK (week_pause IN (0, 1));
      ALTER TABLE bots ADD COLUMN week_until INTEGER;
      ALTER TABLE bots ADD COLUMN week_told_at INTEGER;
      ALTER TABLE bots ADD COLUMN week_told_tokens INTEGER;
      ALTER TABLE bots ADD COLUMN week_skipped_at INTEGER;
      ALTER TABLE bots ADD COLUMN week_skipped_tokens INTEGER;
      ALTER TABLE bots ADD COLUMN week_uncounted_at INTEGER;
      ALTER TABLE check_ins ADD COLUMN week_skipped_slot INTEGER;
      ALTER TABLE receipts ADD COLUMN refused_detail_json TEXT;
      CREATE INDEX run_use_by_bot ON run_use (bot_id, ended_at) WHERE bot_id IS NOT NULL;
    `,
  },
  {
    version: UNKNOWN_ACCOUNT_MIGRATION,
    // A bot's tries on an account that isn't connected, each refused (`connections/log.ts`). What
    // the bot called the account isn't kept: it may be anything. And `unproven`: words the engine
    // carried for a person hold others not known to be that person's, 1, or none, 0; NULL is from
    // before it was kept. A turn's `read_unproven` says it was given such words of another chat
    // (`turns/speaker.ts`). A routine the owner's own app made or worded last is theirs alone. A
    // task's `title_person` is who gave it its name, `several` for nobody known; NULL for a name
    // from before it was kept, and for one the engine made of the task's own words.
    // A run from before that read other chats of the record, or was handed a brief, counts as given
    // such words. A call with no `engine_tool` is known by the tool its title names. One of an agent
    // that titles its calls in its own words (`toolItemId`) counts too, unless its title names
    // another tool of the engine's or it read a file.
    sql: `
      ALTER TABLE messages ADD COLUMN unproven INTEGER;
      ALTER TABLE handoffs ADD COLUMN unproven INTEGER;
      ALTER TABLE check_ins ADD COLUMN unproven INTEGER;
      ALTER TABLE turns ADD COLUMN read_unproven INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN title_person TEXT;
      UPDATE check_ins SET unproven = 0 WHERE allowed = 'owner';
      UPDATE turns SET read_unproven = 1 WHERE id IN (SELECT turn_id FROM brief_handoffs
        UNION SELECT turn_id FROM items WHERE CASE
          WHEN engine_tool IS NOT NULL
            THEN engine_tool IN ('read_task', 'start_brief', 'list_tasks', 'list_routines')
          ELSE kind = 'tool_call' AND (instr(title, 'read_task') OR instr(title, 'start_brief')
            OR instr(title, 'list_tasks') OR instr(title, 'list_routines')
            OR (instr(id, turn_id || ':tool:') = 1 AND NOT instr(title, 'clawtrate')
              AND NOT (title = 'Read' AND detail_json <> 'null'))) END);
      ALTER TABLE connection_log ADD COLUMN at_once INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE unknown_account_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bot_id TEXT NOT NULL,
        bot_sequence INTEGER NOT NULL,
        agent TEXT NOT NULL,
        capability TEXT NOT NULL CHECK (capability IN ('read', 'draft', 'send', 'calendar-read', 'calendar-change')),
        occurred_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: KEPT_FILES_MIGRATION,
    // Since when a file not sent is kept for its message, which was taken back or refused
    // (`tools/put.ts`); null for one only put, and for one a message carries. One taken back
    // before this has the time of its event, which its row was given then.
    sql: `
      ALTER TABLE files ADD COLUMN kept_at INTEGER;
      UPDATE files SET kept_at = created_at WHERE message_id IS NULL AND EXISTS (
        SELECT 1 FROM events WHERE events.task_id = files.task_id
          AND kind = 'files.returned' AND occurred_at = files.created_at);
    `,
  },
  {
    version: CHAT_SIGNS_MIGRATION,
    // Each message whose thread may still show that its bot works or waits, until the service has
    // word that it is over: so an engine that starts again can end what the one before it left.
    sql: `
      CREATE TABLE chat_signs (
        seq INTEGER PRIMARY KEY REFERENCES chat_events (seq) ON DELETE CASCADE
      );
      INSERT INTO chat_signs SELECT seq FROM chat_events WHERE state <> 'settled';
    `,
  },
  {
    version: DEVICE_MARK_MIGRATION,
    // Each account's access log also says when a device was marked as the owner's own, or no
    // longer: such a line names the device and no bot. Its ids go on from where they were.
    sql: `
      CREATE TABLE connection_log_next (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
        bot_id TEXT,
        bot_sequence INTEGER,
        agent TEXT,
        removed_by TEXT,
        device_id TEXT,
        capability TEXT NOT NULL CHECK (capability IN ('read', 'draft', 'send', 'calendar-read',
          'calendar-change', 'bot.remove', 'device.mark', 'device.unmark')),
        outcome TEXT NOT NULL CHECK (outcome IN ('pending', 'ok', 'blocked', 'asked', 'denied', 'failed')),
        occurred_at INTEGER NOT NULL,
        item_count INTEGER NOT NULL CHECK (item_count >= 0),
        item_ids_json TEXT NOT NULL,
        at_once INTEGER NOT NULL DEFAULT 0,
        CHECK ((capability IN ('device.mark', 'device.unmark')) = (device_id IS NOT NULL)),
        CHECK ((device_id IS NULL) = (bot_id IS NOT NULL AND bot_sequence IS NOT NULL
          AND agent IS NOT NULL))
      );
      INSERT INTO connection_log_next (id, connection_id, bot_id, bot_sequence, agent, removed_by,
          capability, outcome, occurred_at, item_count, item_ids_json, at_once)
        SELECT id, connection_id, bot_id, bot_sequence, agent, removed_by, capability, outcome,
          occurred_at, item_count, item_ids_json, at_once FROM connection_log ORDER BY id;
      DELETE FROM sqlite_sequence WHERE name = 'connection_log_next';
      INSERT INTO sqlite_sequence (name, seq)
        SELECT 'connection_log_next', seq FROM sqlite_sequence WHERE name = 'connection_log';
      DROP TABLE connection_log;
      ALTER TABLE connection_log_next RENAME TO connection_log;
      CREATE INDEX connection_log_by_time ON connection_log (occurred_at);
      CREATE INDEX connection_log_by_account ON connection_log (connection_id, id);
    `,
  },
  {
    version: T3_CODE_MIGRATION,
    // Each message a bot sent to T3 Code, or thread it started there, written before T3 Code is
    // asked and told how it ended after (`t3code/record.ts`), with its work item once known. And
    // the owner's switch that lets the bots use T3 Code: null or 0 off, as it starts; 1 on.
    sql: `
      CREATE TABLE t3_calls (
        id TEXT PRIMARY KEY,
        turn_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        item_id TEXT,
        tool TEXT NOT NULL CHECK (tool IN ('send', 'start')),
        thread_id TEXT,
        title TEXT,
        project TEXT NOT NULL,
        computer TEXT,
        sent TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('unknown', 'sent', 'queued', 'answered',
          'refused', 'failed')),
        run_id TEXT,
        reason TEXT,
        at INTEGER NOT NULL
      );
      CREATE INDEX t3_calls_by_item ON t3_calls (turn_id, item_id);
      CREATE INDEX t3_calls_by_task ON t3_calls (task_id);
      ALTER TABLE settings ADD COLUMN t3_code INTEGER;
    `,
  },
  {
    version: MAC_LEVEL_MIGRATION,
    // A bot that may only look at this Mac (`bots/mac-level.ts`), and the bot's own change that made
    // it so, for its Undo: the line's message, null once anything changed the level since. A yes
    // given while it may only look is kept in `can_use_mac` as 2, which no control ever reads as one.
    sql: `
      ALTER TABLE bots ADD COLUMN mac_view_only INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE bots ADD COLUMN mac_level_change TEXT;
    `,
  },
  {
    version: WORK_MIGRATION,
    // Real work from a person's own private chat (`chat/work.ts`), off on every link until they turn
    // it on. A link's `work` goes up by one at each change, so it is on while it is odd, and a
    // message keeps the number it came under: one from before a change is never work of the next.
    // `outside` is what brought someone else's words into a chat first, which its accounts are closed
    // by from then on.
    sql: `
      ALTER TABLE chat_links ADD COLUMN work INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX chat_events_by_message ON chat_events (message_id);
      ALTER TABLE messages ADD COLUMN work INTEGER;
      CREATE INDEX turns_under_way ON turns (message_id) WHERE ended_at IS NULL;
      ALTER TABLE tasks ADD COLUMN outside TEXT CHECK (outside IN ('page', 'command', 'words'));
    `,
  },
  {
    version: MAIL_HISTORY_MIGRATION,
    // A `send` entry of the access log knows its email's card (`request_id`), so it can end as the
    // card did. `pressed_by` is whose press on Send was refused there, a paired device's id or
    // `owner`: null on the bot's own try. `unconfirmed` is 1 where Gmail never confirmed the send,
    // which may have gone. An entry from before has none of them.
    sql: `
      ALTER TABLE connection_log ADD COLUMN request_id TEXT;
      ALTER TABLE connection_log ADD COLUMN pressed_by TEXT;
      ALTER TABLE connection_log ADD COLUMN unconfirmed INTEGER NOT NULL DEFAULT 0;
      CREATE UNIQUE INDEX connection_log_by_press ON connection_log (request_id, pressed_by)
        WHERE request_id IS NOT NULL AND pressed_by IS NOT NULL;
    `,
  },
  {
    version: DAY_SKIPPED_MIGRATION,
    // The time of a one-time routine that didn't run (`week_skipped_slot`) came at its bot's daily
    // run limit, 1, rather than its weekly one. Null for one from before, which came at the weekly.
    sql: "ALTER TABLE check_ins ADD COLUMN skipped_daily INTEGER;",
  },
  {
    version: T3_WATCH_MIGRATION,
    // What the engine last heard of the thread a call went to: `working` or `waiting` while it asks
    // T3 Code, then how it ended, `expired` once it stopped after a day, or `ended` once it asks no
    // more for another reason; null for a call that never got there, or from before. `told_waiting` is 1 once the bot heard that the thread waits.
    sql: `
      ALTER TABLE t3_calls ADD COLUMN watch TEXT CHECK (watch IN ('working', 'waiting',
        'finished', 'failed', 'stopped', 'expired', 'ended'));
      ALTER TABLE t3_calls ADD COLUMN told_waiting INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX t3_calls_watched ON t3_calls (at) WHERE watch IN ('working', 'waiting');
    `,
  },
  {
    version: ASK_FIRST_MIGRATION,
    // The tools a bot asks about before each use, as a person set them with `bot.update`, a JSON
    // list; null when it has none. Kept here alone, as its rules are.
    sql: "ALTER TABLE bots ADD COLUMN ask_first_json TEXT;",
  },
  {
    version: SETTING_LINES_MIGRATION,
    // A bot's change to one of Clawtrate's settings, beside its line's sentence
    // (`setting-changes.ts`), and the index its Undo finds it by.
    sql: `
      ALTER TABLE messages ADD COLUMN change_json TEXT;
      CREATE INDEX messages_by_change ON messages (json_extract(change_json, '$.changeId'))
        WHERE change_json IS NOT NULL;
    `,
  },
  {
    version: BOT_CHANGES_MIGRATION,
    // With a team, the last change of each part of what a bot goes by, by each person, empty for
    // nobody known (`bots/changes.ts`), those found in its files as a run that person started ended
    // (`found`) apart from those they made: what tells its state then, null once gone; when the first
    // of its changes the owner wasn't told of was made; whether they were told; and when they
    // were last sent a line for the bot. And, while a turn runs, the look at its bot's files it began
    // with, so a restart in the middle doesn't lose what it changed: each path's part and state.
    sql: `
      CREATE TABLE bot_changes (
        bot_id TEXT NOT NULL,
        what TEXT NOT NULL,
        name TEXT NOT NULL,
        person_id TEXT NOT NULL,
        found INTEGER NOT NULL,
        state TEXT,
        since INTEGER NOT NULL,
        changed_at INTEGER NOT NULL,
        sequence INTEGER NOT NULL,
        said INTEGER NOT NULL DEFAULT 0,
        told_at INTEGER,
        PRIMARY KEY (bot_id, what, name, person_id, found)
      );
      ALTER TABLE turns ADD COLUMN files_before TEXT;
    `,
  },
  {
    version: CHANNEL_READ_MIGRATION,
    // Whether a bot may read its linked Slack channel, off on every link until its person turns it
    // on. `reads` goes up by one at each change, so it is on while it is odd, and a read on its way
    // over a change is known to be of before. A message keeps what was read for it, the channel or
    // its thread, when, how many messages that gave and the time of the last, and none of them.
    sql: `
      ALTER TABLE chat_links ADD COLUMN reads INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE chat_events ADD COLUMN read_of TEXT CHECK (read_of IN ('channel', 'thread'));
      ALTER TABLE chat_events ADD COLUMN read_at INTEGER;
      ALTER TABLE chat_events ADD COLUMN read_count INTEGER;
      ALTER TABLE chat_events ADD COLUMN read_last TEXT;
    `,
  },
  {
    version: DELETED_BOTS_MIGRATION,
    // Each bot someone besides the original owner deleted (`bots/deleted.ts`): its name then, the
    // person, or for nobody known the device it came from with its name then, each empty for none;
    // whether its folder was kept or is gone too, empty for one that had none; and whether the owner
    // was told. And of a change by nobody known, the device the last came from with its name then,
    // and whether those since the owner was last told came from more than one.
    sql: `
      CREATE TABLE deleted_bots (
        bot_id TEXT NOT NULL,
        bot_sequence INTEGER NOT NULL,
        name TEXT NOT NULL,
        person_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        device_name TEXT NOT NULL,
        folder TEXT NOT NULL CHECK (folder IN ('kept', 'gone', '')),
        deleted_at INTEGER NOT NULL,
        sequence INTEGER NOT NULL,
        told INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (bot_id, bot_sequence, person_id, device_id)
      );
      ALTER TABLE bot_changes ADD COLUMN device_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE bot_changes ADD COLUMN device_name TEXT NOT NULL DEFAULT '';
      ALTER TABLE bot_changes ADD COLUMN devices_differ INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: KEPT_FOR_MIGRATION,
    // With a team, whose a routine of several people's words is (`forRoutine`); null for any other.
    sql: "ALTER TABLE check_ins ADD COLUMN kept_for TEXT;",
  },
  {
    version: UNREAD_CHATS_MIGRATION,
    // With a team, each chat that is unread for someone besides the original owner, whose mark is the
    // chat's own (`tasks/marks.ts`), and when they marked it so themselves, null when they didn't.
    // What is unread already is so for the person whose chat it is, and what is read stays read.
    sql: `
      CREATE TABLE unread_chats (
        person_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        marked_at INTEGER,
        PRIMARY KEY (person_id, task_id)
      );
      INSERT INTO unread_chats SELECT person_id, id, marked_unread_at FROM tasks
        WHERE unread = 1 AND person_id IN (SELECT id FROM people WHERE removed_at IS NULL);
      UPDATE tasks SET unread = 0, marked_unread_at = NULL
        WHERE id IN (SELECT task_id FROM unread_chats);
    `,
  },
  {
    version: MADE_BY_MIGRATION,
    // Who made the code a person's device joined with; null for a device of nobody recorded, and for
    // one that joined before this was kept.
    sql: "ALTER TABLE devices ADD COLUMN made_by TEXT;",
  },
  {
    version: SEARCH_ORDER_MIGRATION,
    // A search reads the newest messages first, a page at a time. Without it, each page goes through
    // every message. The order they were stored in won't do: chats brought over are stored last.
    sql: "CREATE INDEX messages_by_time ON messages (created_at, id);",
  },
  {
    version: RETRY_WEEK_MIGRATION,
    // Beside a retry cancelled as `not-runnable` because its bot had reached its weekly limit: that
    // limit's tokens and when new work could start. Null for any other reason, and on a row from
    // before, whose reason nothing kept.
    sql: "ALTER TABLE retries ADD COLUMN week_json TEXT;",
  },
  {
    version: RUN_REPORT_MIGRATION,
    // Older starts kept the requested model but no effort. A startup report cannot
    // establish what a turn override used. Recover only a default model, never effort.
    sql: `
      ALTER TABLE turns ADD COLUMN ran_model TEXT;
      ALTER TABLE turns ADD COLUMN ran_effort TEXT;
      WITH history AS (
        SELECT task_id, sequence, kind, occurred_at,
          CASE WHEN json_valid(payload_json) THEN payload_json END AS body
        FROM events WHERE kind IN ('turn.began', 'turn.resumed', 'turn.afresh',
          'turn.requeued', 'agent.session', 'turn.ended')
      ), reports AS (
        SELECT task_id, kind, occurred_at, body,
          lag(CASE WHEN kind = 'agent.session' AND json_type(body, '$.model') = 'text'
            AND json_type(body, '$.agentSessionId') = 'text'
            AND trim(json_extract(body, '$.agentSessionId')) <> ''
            THEN json_extract(body, '$.model') END) OVER w AS model,
          lag(CASE WHEN kind IN ('turn.began', 'turn.resumed')
            AND json_type(body, '$.model') IS NULL
            THEN json_extract(body, '$.turnId') END, 2) OVER w AS begun
        FROM history WINDOW w AS (PARTITION BY task_id ORDER BY sequence)
      ), ends AS (
        SELECT task_id, json_extract(body, '$.turnId') AS turn_id, occurred_at,
          json_type(body, '$.handed') = 'true' AS handed,
          CASE WHEN begun = json_extract(body, '$.turnId') THEN model END AS model,
          count(*) AS copies
        FROM reports WHERE kind = 'turn.ended'
        GROUP BY task_id, json_extract(body, '$.turnId')
      ), defaults AS (
        SELECT t.id, coalesce(u.model, e.model) AS model
        FROM turns t JOIN run_use u ON u.turn_id = t.id
        JOIN turn_attempts a ON a.turn_id = t.id AND a.generation =
          (SELECT max(generation) FROM turn_attempts WHERE turn_id = t.id)
        JOIN messages m ON m.id = t.message_id AND m.handed_at IS NOT NULL
        LEFT JOIN ends e ON e.turn_id = t.id AND e.task_id = t.task_id
        WHERE a.model IS NULL AND a.started_at IS NOT NULL AND u.agent IN ('claude', 'codex')
          AND t.failure_kind IS NOT 'model-refused' AND t.ended_at = u.ended_at
          AND (e.turn_id IS NULL OR (e.copies = 1 AND e.handed AND e.occurred_at = t.ended_at))
          AND (u.model IS NULL OR e.model IS NULL OR u.model = e.model)
      )
      -- Only plain ids can go into an end event. Exclude paths, addresses and long names.
      UPDATE turns SET ran_model = defaults.model FROM defaults
      WHERE turns.id = defaults.id AND length(defaults.model) BETWEEN 1 AND 100
        AND instr(defaults.model, char(0)) = 0 AND defaults.model NOT GLOB '*[^a-zA-Z0-9_.-]*'
        AND defaults.model NOT GLOB '.*' AND defaults.model NOT GLOB '*.'
        AND defaults.model NOT GLOB '*.[^0-9]*'
        AND (defaults.model GLOB '*[^0-9.]*' OR defaults.model NOT GLOB '*.*.*.*');

      -- A follower with a cursor before this end must see the same report as a snapshot.
      UPDATE events SET payload_json = json_set(payload_json, '$.ranModel', turns.ran_model)
      FROM turns WHERE events.kind = 'turn.ended' AND events.task_id = turns.task_id
        AND turns.id = CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.turnId') END
        AND turns.ran_model IS NOT NULL;
    `,
  },
  {
    version: TEAM_ROUTINE_MIGRATION,
    // The original task, people, bots and roles belong to the routine, even if its chat is
    // deleted. Compare the material fields, not the team's name or its edit counter.
    sql: `
      ALTER TABLE check_ins ADD COLUMN team_target TEXT;
      ALTER TABLE check_ins ADD COLUMN team_confirm_chat TEXT;
      ALTER TABLE check_ins ADD COLUMN team_hold TEXT CHECK (team_hold IN ('team', 'team-lost'));
      CREATE VIEW team_routine_chats AS
        SELECT c.task_id, t.removed_at, t.revision,
          json_array(c.task_id, c.team_id, t.lead_bot_id, t.route, t.goal,
            a.person_id, p.role, (
              SELECT json_group_array(json_array(m.bot_id, m.role, b.created_at, b.works_on)
                ORDER BY m.position)
              FROM bot_team_members m LEFT JOIN bots b ON b.id = m.bot_id
              WHERE m.team_id = c.team_id
            )) AS destination,
          (a.bot_id = t.lead_bot_id AND c.route = t.route
            AND json_array_length(c.members_json) =
              (SELECT count(*) FROM bot_team_members WHERE team_id = c.team_id)
            AND NOT EXISTS (
              SELECT 1 FROM json_each(c.members_json) AS original
              LEFT JOIN bot_team_members m ON m.team_id = c.team_id
                AND m.bot_id = json_extract(original.value, '$.botId')
              WHERE m.bot_id IS NULL
            )) AS matches,
          NOT EXISTS (
            SELECT 1 FROM json_each(c.members_json) AS original JOIN bot_team_members m
              ON m.team_id = c.team_id AND m.bot_id = json_extract(original.value, '$.botId')
            WHERE m.role IS NOT json_extract(original.value, '$.role')
          ) AS original_roles
        FROM bot_team_chats c JOIN bot_teams t ON t.id = c.team_id
          JOIN tasks a ON a.id = c.task_id LEFT JOIN people p ON p.id = a.person_id;

      -- Older schedules remember the chat, not a team revision. Never ratify a different
      -- roster on upgrade, or an earlier fallback to another task.
      UPDATE check_ins AS i SET team_target = CASE
        WHEN i.task_id = c.task_id AND c.matches AND (c.revision > 1 OR c.original_roles)
          THEN c.destination
        ELSE 'unconfirmed' END
      FROM team_routine_chats c
      -- A bot can schedule fresh tasks from a team chat. Switching to one task
      -- before the first run leaves no destination. The origin alone is not one.
      WHERE i.target = 'one-task' AND i.task_id IS NOT NULL AND c.task_id =
        CASE WHEN i.made_by = 'bot' THEN i.started_by_task ELSE i.task_id END;

      -- Deleting a task or purging a removed team drops its chat row. The creation
      -- receipt still identifies a team chat even after its events have been pruned.
      UPDATE check_ins SET team_target = 'unconfirmed'
      WHERE target = 'one-task' AND task_id IS NOT NULL AND team_target IS NULL AND
        CASE WHEN made_by = 'bot' THEN started_by_task ELSE task_id END IN
          (SELECT json_extract(made_json, '$[0]') FROM receipts
            WHERE kind = 'botTeam.chat' AND status = 'accepted');

      -- A fresh-task routine may already have saved its first personal task after
      -- switching to one task. Preserve the creation evidence before it is pruned.
      INSERT OR IGNORE INTO meta(key, value)
      SELECT 'routine-first-task:' || i.id, i.task_id
      FROM events e JOIN check_ins i ON i.id = json_extract(e.payload_json, '$.checkIn.id')
      WHERE e.kind = 'checkin.created' AND json_extract(e.payload_json, '$.checkIn.target') = 'new-task'
        AND json_extract(e.payload_json, '$.checkIn.taskId') IS NULL
        AND i.made_by = 'bot' AND i.team_target = 'unconfirmed' AND i.task_id <> i.started_by_task
        AND NOT EXISTS (SELECT 1 FROM bot_team_chats WHERE task_id = i.task_id)
        AND NOT EXISTS (SELECT 1 FROM receipts WHERE kind = 'botTeam.chat' AND status = 'accepted'
          AND json_extract(made_json, '$[0]') = i.task_id);
      UPDATE check_ins AS i SET team_target = NULL
      WHERE team_target = 'unconfirmed' AND EXISTS (
        SELECT 1 FROM meta WHERE key = 'routine-first-task:' || i.id AND value = i.task_id
      );

      -- A brief can already have replaced its task. Its creation event, or an older
      -- run, can still name the original team chat. Do not bless the replacement.
      WITH chats AS (
        SELECT json_extract(made_json, '$[0]') AS task_id FROM receipts
        WHERE kind = 'botTeam.chat' AND status = 'accepted'
      ), originals AS (
        SELECT json_extract(payload_json, '$.checkIn.id') AS id,
               json_extract(payload_json, '$.checkIn.taskId') AS task_id
        FROM events WHERE kind = 'checkin.created'
        UNION ALL SELECT check_in_id, task_id FROM check_in_runs
      )
      UPDATE check_ins AS i SET team_target = 'unconfirmed'
      FROM originals o JOIN chats c ON c.task_id = o.task_id
      WHERE i.id = o.id AND i.target = 'one-task' AND i.task_id IS NOT o.task_id;

      -- A chat's opening roles may differ from the ones in force at scheduling.
      -- For an edited team, compare the last complete team event before the schedule,
      -- even when several edits shared a clock time. Missing history proves nothing.
      WITH made AS (
        SELECT sequence, json_extract(payload_json, '$.checkIn.id') AS id,
          json_extract(payload_json, '$.checkIn.taskId') AS task_id
        FROM events WHERE kind = 'checkin.created'
          AND json_extract(payload_json, '$.checkIn.target') = 'one-task'
      ), revisions AS MATERIALIZED (
        SELECT sequence, json_extract(payload_json, '$.team.id') AS team_id,
          json_extract(payload_json, '$.team') AS team
        FROM events WHERE kind IN ('botTeam.created', 'botTeam.changed')
      )
      UPDATE check_ins AS i SET team_target = 'unconfirmed'
      FROM bot_team_chats c JOIN bot_teams t ON t.id = c.team_id
      WHERE i.task_id = c.task_id AND i.team_target IS NOT NULL AND t.revision > 1
        AND NOT coalesce((
          SELECT made.task_id = c.task_id
            AND json_extract(r.team, '$.leadBotId') = t.lead_bot_id
            AND json_extract(r.team, '$.route') = t.route
            AND json_type(r.team, '$.goal') IS NOT NULL
            AND json_extract(r.team, '$.goal') IS t.goal
            AND json_array_length(r.team, '$.members') =
              (SELECT count(*) FROM bot_team_members WHERE team_id = t.id)
            AND NOT EXISTS (
              SELECT 1 FROM json_each(r.team, '$.members') AS member
              LEFT JOIN bot_team_members m ON m.team_id = t.id AND m.position = member.key
              WHERE m.bot_id IS NOT json_extract(member.value, '$.botId')
                OR m.role IS NOT json_extract(member.value, '$.role')
            )
          FROM revisions r JOIN made ON made.id = i.id
          WHERE r.team_id = t.id AND r.sequence < made.sequence
          ORDER BY r.sequence DESC LIMIT 1
        ), 0);

      -- Only a known, surviving original chat can be offered for confirmation.
      -- Remember its identity separately. It grants no permission to run.
      UPDATE check_ins AS i SET team_confirm_chat = json_array(c.task_id, c.team_id)
      FROM events e JOIN bot_team_chats c ON c.task_id = json_extract(e.payload_json, '$.checkIn.taskId')
        JOIN tasks a ON a.id = c.task_id JOIN bot_teams t ON t.id = c.team_id
      WHERE e.kind = 'checkin.created' AND json_extract(e.payload_json, '$.checkIn.id') = i.id
        AND json_extract(e.payload_json, '$.checkIn.target') = 'one-task'
        AND i.team_target = 'unconfirmed' AND i.task_id = c.task_id AND t.removed_at IS NULL
        AND (i.made_by <> 'bot' OR i.started_by_task = c.task_id);
    `,
  },
  {
    version: TEAM_CHAT_RECEIPT_MIGRATION,
    sql: `
      CREATE INDEX receipts_by_team_chat ON receipts (json_extract(made_json, '$[0]'))
      WHERE kind = 'botTeam.chat' AND status = 'accepted';
    `,
  },
  {
    version: SAVED_ANSWERS_MIGRATION,
    sql: `
      CREATE TABLE saved_answers (
        person_id TEXT NOT NULL,
        message_id TEXT NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
        saved_at INTEGER NOT NULL,
        save_id TEXT NOT NULL,
        PRIMARY KEY (message_id, person_id)
      );
      CREATE INDEX saved_by_person ON saved_answers (person_id, saved_at, message_id);
    `,
  },
  {
    version: APPS_MIGRATION,
    // An app, the versions of its page, its records, their changes for Undo and for a client that
    // was away, and the other bots that may use them. All of it goes with the app's row.
    sql: `
      CREATE TABLE apps (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        task_id TEXT,
        file_id TEXT,
        name TEXT NOT NULL,
        icon TEXT NOT NULL,
        tint TEXT NOT NULL,
        saved INTEGER NOT NULL,
        collections_json TEXT NOT NULL,
        values_json TEXT,
        version INTEGER NOT NULL,
        proposed INTEGER,
        changed INTEGER NOT NULL DEFAULT 0,
        shape_changed INTEGER NOT NULL DEFAULT 0,
        record_count INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        pinned_at INTEGER,
        opened_at INTEGER,
        removed_at INTEGER
      );
      CREATE TABLE app_versions (
        app_id TEXT NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
        n INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('jsx', 'html')),
        source TEXT NOT NULL,
        adds_json TEXT NOT NULL,
        note TEXT NOT NULL,
        made_at INTEGER NOT NULL,
        made_by TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('used', 'proposed', 'set-aside')),
        PRIMARY KEY (app_id, n)
      );
      CREATE TABLE app_records (
        app_id TEXT NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        collection TEXT NOT NULL,
        values_json TEXT NOT NULL,
        revision INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        created_by TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        updated_by TEXT NOT NULL,
        mixed INTEGER NOT NULL,
        PRIMARY KEY (app_id, id)
      );
      CREATE TABLE app_removed_records (
        app_id TEXT NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        PRIMARY KEY (app_id, id)
      );
      CREATE TABLE app_changes (
        app_id TEXT NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
        change INTEGER NOT NULL,
        at INTEGER NOT NULL,
        by_json TEXT NOT NULL,
        op TEXT NOT NULL CHECK (op IN ('add', 'update', 'remove')),
        record_id TEXT NOT NULL,
        title TEXT NOT NULL,
        before_json TEXT,
        after_json TEXT,
        PRIMARY KEY (app_id, change)
      );
      CREATE INDEX app_changes_by_record ON app_changes (app_id, record_id, change);
      CREATE INDEX app_changes_by_time ON app_changes (at);
      CREATE TABLE app_access (
        app_id TEXT NOT NULL REFERENCES apps (id) ON DELETE CASCADE,
        bot_id TEXT NOT NULL,
        level TEXT NOT NULL CHECK (level IN ('read', 'change')),
        PRIMARY KEY (app_id, bot_id)
      );
    `,
  },
  {
    version: APPS_MIGRATION + 1,
    // The app a person wrote a message from.
    sql: "ALTER TABLE messages ADD COLUMN app_id TEXT;",
  },
  {
    version: ROUTINE_FILES_MIGRATION,
    // The files each run of a routine is given, by the hash of their bytes: they stay when the chat
    // they came from is deleted. `lost_at`: when their bytes were found gone. `from_id`: the file
    // each was copied from, null for one that came with its routine. No routine from before has one.
    // `for_routine`: a file put for a routine's save alone, which no message is to carry.
    sql: `
      CREATE TABLE check_in_files (
        id TEXT PRIMARY KEY,
        check_in_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        size INTEGER NOT NULL,
        hash TEXT NOT NULL,
        lost_at INTEGER,
        from_id TEXT
      );
      CREATE INDEX check_in_files_by_check_in ON check_in_files (check_in_id, ordinal);
      CREATE INDEX check_in_files_by_hash ON check_in_files (hash);
      ALTER TABLE files ADD COLUMN for_routine INTEGER;
    `,
  },
  {
    version: ROUTINE_SKIP_MIGRATION,
    // The time a person chose to skip must survive a restart, even after the event is pruned.
    sql: `ALTER TABLE check_ins ADD COLUMN skip_at INTEGER;
          ALTER TABLE check_ins ADD COLUMN skip_through INTEGER;
          ALTER TABLE check_ins ADD COLUMN moved_through INTEGER;`,
  },
  {
    version: 133,
    sql: `
      CREATE TABLE widgets (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots (id) ON DELETE CASCADE,
        task_id TEXT NOT NULL,
        design_json TEXT NOT NULL,
        data_json TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        as_of INTEGER NOT NULL,
        made_at INTEGER NOT NULL,
        changed_at INTEGER NOT NULL
      );
      CREATE INDEX widgets_by_bot ON widgets (bot_id);
      ALTER TABLE devices ADD COLUMN shows_widgets INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 134,
    sql: `
      ALTER TABLE widgets ADD COLUMN app_json TEXT;
      CREATE INDEX app_records_by_collection ON app_records (app_id, collection, created_at, id);
    `,
  },
  {
    version: EARLIER_ANSWERS_MIGRATION,
    // Changes nothing by itself. `earlier-answers.ts` runs before a record is copied and migrated, so
    // this gives every record one migration to do.
    sql: "-- earlier-answers",
  },
  {
    version: 136,
    // Which file a report saw when its check had no answer (`TaskChange.unchecked`); null once a
    // check found that file there, and for every change from before.
    sql: "ALTER TABLE task_changes ADD COLUMN unchecked TEXT;",
  },
  {
    version: CHAT_THREADS_MIGRATION,
    // Several threads of a private Slack conversation can go on in one task (`chat/chat.ts`), which
    // was of one thread alone before. `task_id` is null once that task was deleted.
    sql: `
      CREATE TABLE chat_threads_of_tasks (
        link_id TEXT NOT NULL REFERENCES chat_links (id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL,
        task_id TEXT REFERENCES tasks (id) ON DELETE SET NULL,
        last_at INTEGER NOT NULL,
        PRIMARY KEY (link_id, thread_id)
      );
      INSERT INTO chat_threads_of_tasks SELECT link_id, thread_id, task_id, last_at FROM chat_threads;
      DROP TABLE chat_threads;
      ALTER TABLE chat_threads_of_tasks RENAME TO chat_threads;
      CREATE INDEX chat_threads_by_task ON chat_threads (task_id);
    `,
  },
];

export const SCHEMA_VERSION = MIGRATIONS.at(-1)?.version ?? 0;

/**
 * Brings an empty record to schema `version` exactly, through the real migrations as an engine
 * whose last migration is `version` makes it: for checks of a record from before.
 */
export function migrateTo(db: DatabaseSync, version: number): void {
  transaction(db, () => {
    db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    for (const migration of MIGRATIONS) {
      if (migration.version > version) break;
      db.exec(migration.sql);
      writeMeta(db, "schema_version", migration.version);
    }
  });
}

export const ENGINE_ID = "engine_id";
/** When this record began to keep what its runs use, an engine time (migration 83). */
export const USAGE_COUNTED_FROM = "usage_counted_from";

export class RecordTooNewError extends Error {
  readonly found: number;
  constructor(path: string, found: number) {
    super(
      `${path} was written by a newer version (schema ${found}); this version reads schema ${SCHEMA_VERSION} at most. Update to open it.`,
    );
    this.name = "RecordTooNewError";
    this.found = found;
  }
}

/** SQLite's own codes for a database that can't be written now: busy, locked, out of memory,
 * read-only, a failed read or write, a full disk, a file that can't be opened. */
const NOT_NOW: ReadonlySet<number> = new Set([5, 6, 7, 8, 10, 13, 14]);

/**
 * Whether `error` is SQLite refusing a write that may go through later, as on a full disk. An error
 * of the write itself, or of a closed database, is none: it would only come again.
 */
export const isRefusedWrite = (error: unknown): boolean => {
  const { errcode } = (error ?? {}) as { errcode?: unknown };
  // The low byte is the code; the rest of it says more.
  return typeof errcode === "number" && NOT_NOW.has(errcode & 0xff);
};

/** Runs `fn` in one transaction, a write one unless told; anything it throws rolls the whole of it back. */
export function transaction<T>(
  db: DatabaseSync,
  fn: () => T,
  mode: "IMMEDIATE" | "DEFERRED" = "IMMEDIATE",
): T {
  db.exec(`BEGIN ${mode}`);
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    // SQLite may have rolled it back itself, as it can on a full disk: `error` is what went wrong.
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

export function readMeta(db: DatabaseSync, key: string): string | undefined {
  const row = stmt(db, "SELECT value FROM meta WHERE key = ?").get(key);
  return row === undefined ? undefined : String(row.value);
}

export function writeMeta(db: DatabaseSync, key: string, value: string | number): void {
  db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  ).run(key, String(value));
}

function storedVersion(db: DatabaseSync): number {
  const hasMeta = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'");
  if (hasMeta.get() === undefined) return 0;
  return Number(readMeta(db, "schema_version") ?? 0);
}

/**
 * On macOS `fsync` leaves a write in the drive's cache, where a power cut loses it, and Node has no
 * `F_FULLFSYNC`. With these on, SQLite asks the drive to store each commit, checkpoint and
 * `VACUUM INTO` of the connection (#4286, #4368). Every connection to a record turns them on before
 * its first statement: the last one to close folds the write-ahead file into the record. It adds
 * about 4 ms a commit, and a streaming reply is written at most once each `STREAM_WRITE_MS`. The
 * unit tests, which need no power cut's safety, turn them off with `CLAWTRATE_TEST_NO_FULLFSYNC`:
 * their many records flushing at once took 30 ms a commit.
 */
export function flushToDrive(db: DatabaseSync): void {
  if (process.platform === "darwin" && process.env.CLAWTRATE_TEST_NO_FULLFSYNC !== "1") {
    db.exec("PRAGMA fullfsync = ON; PRAGMA checkpoint_fullfsync = ON");
  }
}

/**
 * Opens or creates the database at `path` and brings its schema up to date. `exclusive` keeps it
 * locked for as long as it is open: no other connection, in this process or another, can open it
 * meanwhile, and the system lets the lock go when the process ends, however it ends.
 */
export function openDatabase(
  path: string,
  options: {
    exclusive?: boolean;
    /**
     * Called before the migrations of a record that has some schema and needs them, with what it
     * has; what it throws leaves the record unmigrated.
     */
    beforeMigrating?: (db: DatabaseSync, found: number) => void;
  } = {},
): DatabaseSync {
  const { exclusive = false, beforeMigrating } = options;
  // Held, a lock is never let go of, so there is nothing to wait for.
  const timeout = exclusive ? 0 : 5000;
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true, timeout });
  try {
    flushToDrive(db);
    // Before the first read: from it on, the locks taken are kept. The write below takes them all.
    if (exclusive) db.exec("PRAGMA locking_mode = EXCLUSIVE");
    // Checked before anything is written, so a newer database is left exactly as it was.
    const found = storedVersion(db);
    if (found > SCHEMA_VERSION) throw new RecordTooNewError(path, found);
    db.exec("PRAGMA journal_mode = WAL");
    // A big chat's deletion fills this file with hundreds of MB, and an engine that runs for months
    // never closes the record, which is all that would give them back. 16 MB is above what it needs.
    db.exec("PRAGMA journal_size_limit = 16777216");
    // What is deleted or cleared is overwritten with zeros, so a settled effect's text (a bot's job
    // or instructions) cannot be read from the file's bytes. Not FAST: it leaves the freelist pages,
    // where a long text's overflow pages go, as they were.
    db.exec("PRAGMA secure_delete = ON");
    if (found > 0 && found < SCHEMA_VERSION) beforeMigrating?.(db, found);
    transaction(db, () => {
      db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      // Read again inside the write lock: another process may have migrated meanwhile.
      const current = storedVersion(db);
      if (current > SCHEMA_VERSION) throw new RecordTooNewError(path, current);
      for (const migration of MIGRATIONS) {
        if (migration.version <= current) continue;
        db.exec(migration.sql);
        writeMeta(db, "schema_version", migration.version);
      }
      // Made once, so a client can tell this record from another.
      if (readMeta(db, ENGINE_ID) === undefined) writeMeta(db, ENGINE_ID, randomUUID());
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
