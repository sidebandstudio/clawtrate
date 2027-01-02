// Which routines' last runs their person never opened (#5463). It is worked out when it is read, from
// the runs and their chats' marks (`tasks/marks.ts`). Only the time to count from is kept.
import type { DatabaseSync } from "node:sqlite";
import { QUIET_TOOLS, WEB_TOOLS } from "@clawtrate/agents";
import { LOCAL_PERSON } from "../connections/record.ts";
import { readMeta, writeMeta } from "../schema.ts";
import type { Payload, Reader } from "../types.ts";

/** It is said from this many unopened runs in a row on, once they span this long: both. */
export const UNREAD_RUNS = 5;
export const UNREAD_FOR = 14 * 24 * 60 * 60 * 1000;
/** The most runs of one routine looked at, and so the most said: over a year of one an hour. */
export const MOST_UNREAD = 10_000;

/** Where the time is kept that both count from. */
const COUNT_FROM = "routine-count-from:";

/** Where the time is kept that a chat's own person last opened or marked one of the routine's. */
const OPENED_AT = "routine-opened-at:";

/** The routine's unopened runs, and their days, count from `at` on. */
export const countFrom = (db: DatabaseSync, checkInId: string, at: number): void =>
  writeMeta(db, COUNT_FROM + checkInId, at);

export function forgetCount(db: DatabaseSync, checkInId: string): void {
  db.prepare("DELETE FROM meta WHERE key IN (?, ?)").run(
    COUNT_FROM + checkInId,
    OPENED_AT + checkInId,
  );
}

/**
 * The chat's own person opened it at `at`, marked it or did something there: kept when a routine's
 * run started it.
 */
export function openedByTheirs(db: DatabaseSync, taskId: string, at: number): void {
  const routine = db
    .prepare(
      `SELECT id FROM check_ins WHERE id =
         (SELECT check_in_id FROM messages WHERE task_id = ? ORDER BY ordinal LIMIT 1)`,
    )
    .get(taskId);
  if (routine !== undefined) writeMeta(db, OPENED_AT + String(routine.id), at);
}

/**
 * The engine's own tools that only read, only show the person something in the chat, or change only
 * what the bot remembers. Any other counts as doing something, so a new one does until it is named
 * here.
 */
const ENGINE_QUIET = [
  "check_app_update",
  "check_bot",
  "check_for_update",
  "connect_app",
  "forget",
  "invite_someone",
  "list_apps",
  "list_bot_teams",
  "list_computers",
  "list_devices",
  "list_routines",
  "list_subscriptions",
  "read_usage",
  "list_t3_threads",
  "list_tasks",
  "preview_page",
  "read_app",
  "read_app_records",
  "read_app_settings",
  "read_calendar",
  "read_gmail",
  "read_t3_thread",
  "read_task",
  "remember",
  "render_page",
  "replace_memory",
  "send_file",
  "widget_guide",
];
const inList = (values: Iterable<string>): string =>
  [...values].map((each) => `'${each}'`).join(", ");

// Whether what `person` did at `at` is the chat's own person's, for SQL. For the original owner's
// chat that is the owner's reference, and anyone's from before there was a team.
const theirs = (person: string, at: string): string => `CASE WHEN people.id IS NOT NULL
    THEN ${person} = people.id
    ELSE ${person} = (SELECT value FROM meta WHERE key = '${LOCAL_PERSON}')
      OR ifnull(${at} < (SELECT MIN(added_at) FROM people), 1) END`;

// When the chat's person last wrote in it, or answered or skipped what a run asked there. They had
// it open then, whatever the bot said after. No time is kept of a skip, so it is the chat's last.
const SQL_ACTED = `SELECT MAX(at) FROM (
      SELECT created_at AS at, person_id AS person FROM messages
        WHERE task_id = tasks.id AND role = 'person' AND by_client = 1
      UNION ALL SELECT iif(status = 'skipped', tasks.updated_at, answered_at), answered_by
        FROM requests WHERE task_id = tasks.id AND (status = 'skipped'
          OR answered_at IS NOT NULL AND answer_json ->> 'standing' IS NULL)
    ) AS acts WHERE ${theirs("acts.person", "acts.at")}`;

// The routine's runs that sent their message, newest first, each with whose chat it is, whether they
// have it unread, whether they marked it so themselves, when they last did something there, and what
// its turns said and did. Doing something is a changed file that isn't one the bot remembers in, or
// a call that may have done more than read: another server's tool, or a command its program doesn't
// say only read.
const SQL_RUNS = `SELECT runs.fired_at, turns.status, people.id AS person, tasks.updated_at,
    tasks.id IS NULL OR tasks.archived_at IS NOT NULL AS put_away,
    iif(people.id IS NULL, tasks.unread, marks.task_id IS NOT NULL) AS unread,
    iif(people.id IS NULL, tasks.marked_unread_at, marks.marked_at) IS NOT NULL AS by_hand,
    (${SQL_ACTED}) AS acted_at,
    EXISTS (SELECT 1 FROM messages WHERE task_id = tasks.id AND turn_id = turns.id AND role = 'bot'
      AND (trim(text, char(9, 10, 13, 32)) <> '' OR file_json IS NOT NULL
        OR files_json IS NOT NULL)) AS says,
    EXISTS (SELECT 1 FROM requests WHERE task_id = tasks.id AND status = 'open') AS asks,
    EXISTS (SELECT 1 FROM items WHERE task_id = tasks.id AND NOT CASE kind
      WHEN 'thinking' THEN 1
      WHEN 'search' THEN 1
      WHEN 'command' THEN changes_json IS '[]'
      WHEN 'file_change' THEN
        COALESCE(json_array_length(changes_json), 0) > 0
        AND NOT EXISTS (SELECT 1 FROM json_each(changes_json) WHERE value ->> 'outside' IS NOT NULL
          OR NOT (value ->> 'path' IN ('MEMORY.md', 'USER.md') OR value ->> 'path' GLOB 'memory/*.md'))
      WHEN 'tool_call' THEN iif(engine_tool IS NULL,
        title IN (${inList([...QUIET_TOOLS, ...WEB_TOOLS])}), engine_tool IN (${inList(ENGINE_QUIET)}))
      ELSE 0 END) AS did
  FROM check_in_runs AS runs
    LEFT JOIN tasks ON tasks.id = runs.task_id
    LEFT JOIN turns ON turns.id = runs.turn_id
    LEFT JOIN people ON people.id = tasks.person_id AND people.removed_at IS NULL
    LEFT JOIN unread_chats AS marks ON marks.person_id = people.id AND marks.task_id = tasks.id
  WHERE runs.check_in_id = ? AND runs.status = 'sent'
  ORDER BY runs.rowid DESC LIMIT ${MOST_UNREAD}`;

type UnreadStreak = { runs: number; person: string | null; since: number };
type Counts = Map<string, UnreadStreak | undefined>;
const saved = new WeakMap<DatabaseSync, { version: string; counts: Counts }>();

// In the reader's transaction, total_changes covers writes here and data_version covers
// commits on other connections. Only keep what doesn't depend on the time of the read.
function unreadCountsFor(db: DatabaseSync): Counts {
  const version = String(
    db
      .prepare("SELECT total_changes() || ':' || data_version AS version FROM pragma_data_version")
      .get()!.version,
  );
  const previous = saved.get(db);
  if (previous?.version === version) return previous.counts;
  const counts: Counts = new Map();
  saved.set(db, { version, counts });
  return counts;
}

/**
 * The routine's last runs that their person left unread, in a row, and whose their chats are, null
 * for the original owner's; undefined when there are too few to name. One opened, put away or
 * deleted ends the row, and so does one they wrote in or answered, though the bot said more since.
 * The days count anew from when they last did any of it, whatever anyone else did there. A run that
 * ended with nothing to read, or waits for an answer, counts neither way. A routine that did
 * something in the row is left out: work done isn't unread.
 */
function leftUnread(
  db: DatabaseSync,
  checkInId: string,
  from: number,
  opened: string | undefined,
): UnreadStreak | undefined {
  let since = Math.max(from, Number(opened ?? 0));
  let [runs, counted] = [0, 0];
  let oldest = 0;
  let person: string | null | undefined;
  for (const run of db.prepare(SQL_RUNS).iterate(checkInId)) {
    const at = Number(run.fired_at);
    const under = run.status === "queued" || run.status === "running";
    const acted = run.acted_at === null ? undefined : Number(run.acted_at);
    if (run.put_away !== 1 && acted === undefined && (under || run.says === 0)) continue;
    const marked = run.put_away === 1 || run.unread === 0 || run.by_hand === 1;
    if (marked || acted !== undefined) {
      // Done before that time was kept: the chat's last change is the nearest to a mark's.
      if (opened === undefined)
        since = Math.max(since, Number(marked ? (run.updated_at ?? 0) : acted));
      break;
    }
    if (run.status !== "finished" || run.asks === 1) continue;
    if (run.did === 1 && at > from) return undefined;
    const whose = run.person === null ? null : String(run.person);
    if (run.did === 1 || (person !== undefined && whose !== person)) break;
    person = whose;
    runs += 1;
    if (at > from) counted += 1;
    oldest = at;
  }
  if (person === undefined || counted < UNREAD_RUNS) return undefined;
  return { runs, person, since: Math.max(since, oldest) };
}

/** A routine nobody opens, as its last change left it: how many runs, and whose its chats are. */
export type UnreadRoutine = {
  checkInId: string;
  changeId?: string;
  runs: number;
  person: string | null;
};

export const UNREAD_ROUTINE_READERS: Record<string, Reader> = {
  /** The routines that are on whose last runs were left unread by `now`, oldest first. */
  "checkins.unread"(db, { now }: Payload) {
    if (typeof now !== "number" || !Number.isSafeInteger(now)) return { refused: "Bad read." };
    const rows = db
      .prepare(
        `SELECT id, change_id FROM check_ins
         WHERE enabled = 1 AND removed_at IS NULL AND target = 'new-task' AND purpose IS NULL
         ORDER BY created_at, id`,
      )
      .all();
    const counts = unreadCountsFor(db);
    const routines = rows.flatMap((row): UnreadRoutine[] => {
      const checkInId = String(row.id);
      if (!counts.has(checkInId)) {
        const from = Number(readMeta(db, COUNT_FROM + checkInId) ?? 0);
        const opened = readMeta(db, OPENED_AT + checkInId);
        if (now - Math.max(from, Number(opened ?? 0)) < UNREAD_FOR) return [];
        counts.set(checkInId, leftUnread(db, checkInId, from, opened));
      }
      const left = counts.get(checkInId);
      if (left === undefined || !(now - left.since >= UNREAD_FOR)) return [];
      const change = row.change_id === null ? {} : { changeId: String(row.change_id) };
      return [{ checkInId, ...change, runs: left.runs, person: left.person }];
    });
    return { value: { routines } };
  },
};
