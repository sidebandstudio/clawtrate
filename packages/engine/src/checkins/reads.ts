import type { DatabaseSync } from "node:sqlite";
import { headSequence, prunedThrough } from "../log.ts";
import { AT_REST, MAX_TASKS_AT_ONCE, quietSince } from "../tasks/at-rest.ts";
import { cutAtWord } from "../tasks/commands.ts";
import { afterValues, noBriefSql, paging, PREVIEW_MAX_CHARS } from "../tasks/state.ts";
import { chatPerson, isTheirs, routinePerson, type Writer } from "../devices/writes.ts";
import type { Payload, Reader, StateView } from "../types.ts";
import {
  MAX_MESSAGE_COMMAND_ID_CHARS,
  type ChatFile,
  type FilesForRoutine,
  FILES_TO_CHOOSE_MAX,
  MAX_MESSAGE_FILES,
  NAMED_FILES_MAX,
  SAME_NAME_MAX,
  routineRunReason,
} from "../wire/frames.ts";
import { MAX_LANES } from "../worker.ts";
import { CHECKIN_TEXT_MAX_BYTES } from "./commands.ts";
import { chatFiles, heldFiles, namedFiles, type KnownFile } from "./files.ts";
import {
  BY_HAND,
  REMOVED_KEEP_MS,
  toCheckIn,
  toRun,
  wholeCheckIn,
  type CheckIn,
  type CheckInRun,
  type HistoryRun,
  type ListedCheckIn,
  type ListedRun,
  type RunTurn,
  type ShownCheckIn,
} from "./state.ts";
import { HELPER_ROUTINES } from "./helper.ts";
import { teamHold } from "./team-target.ts";

const text = (payload: Payload, key: string): string | undefined => {
  const value = payload[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** The product an imported check-in came from: the first part of the source the import gave it. */
const IMPORTED_FROM = /^(openclaw|hermes):/;

/**
 * A check-in as a client sees it: no next run while it is off, and for one the import made, the
 * product it came from.
 */
const listed = ({
  skipThrough: _through,
  movedThrough: _moved,
  ...checkIn
}: CheckIn): ShownCheckIn => {
  const from = checkIn.madeBy === "import" ? IMPORTED_FROM.exec(checkIn.sourceId ?? "") : null;
  return {
    ...checkIn,
    lastError: routineRunReason(checkIn.lastError),
    ...(checkIn.enabled ? {} : { nextRunAt: null }),
    ...(from === null ? {} : { importedFrom: from[1] as "openclaw" | "hermes" }),
  };
};

const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim();

// Both lists need only the warning. The files themselves go with checkin.get.
const LIST_COLUMNS = `check_ins.*, EXISTS (
  SELECT 1 FROM check_in_files WHERE check_in_id = check_ins.id AND lost_at IS NOT NULL
) AS lost_file`;

/** A check-in's row as a list gives it, its text cut to a preview. */
const inList = (row: Record<string, unknown>): ListedCheckIn => {
  const { text: whole, ...rest } = listed(toCheckIn(row));
  const lost = row.lost_file === 1 ? { lostFile: true as const } : {};
  return { ...rest, ...lost, preview: cutAtWord(oneLine(whole), PREVIEW_MAX_CHARS) };
};

/** A turn's status as a run tells it: a queued turn is still under way, and says `waitsOn`. */
const STATES: Record<string, RunTurn["state"]> = {
  queued: "running",
  running: "running",
  finished: "done",
  failed: "failed",
  stopped: "stopped",
};

/** How much of a reply a run keeps for its preview, read before it is cut at a word. */
const REPLY_READ_CHARS = 4 * PREVIEW_MAX_CHARS;

/** Whether the turn `each` asks `kind` of a person, or anything with none, and isn't being stopped. */
const asks = (each: string, kind?: string): string =>
  `(${each}.stop_requested = 0 AND EXISTS (SELECT 1 FROM requests
     WHERE turn_id = ${each}.id AND status = 'open'${kind ? ` AND kind = '${kind}'` : ""}))`;

/**
 * What a queued turn waits for (`RunTurn.waitsOn`). A turn that waits for a person takes no place, and
 * what was sent after a message that asks the person where it goes (`meantFor`) goes ahead of it.
 */
const WAITS_ON = `CASE WHEN status <> 'queued' THEN NULL
  WHEN EXISTS (SELECT 1 FROM turns AS ahead WHERE ahead.task_id = turns.task_id
    AND ahead.status = 'running' AND ${asks("ahead", "approval")}) THEN 'approval'
  WHEN EXISTS (SELECT 1 FROM turns AS ahead WHERE ahead.task_id = turns.task_id
    AND ahead.status = 'running' AND ${asks("ahead")}) THEN 'answer'
  WHEN EXISTS (SELECT 1 FROM turns AS ahead WHERE ahead.task_id = turns.task_id
    AND (ahead.status = 'running' OR (ahead.status = 'queued' AND ahead.rowid < turns.rowid
      AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'asks-turn:' || ahead.id))))
    THEN 'work'
  WHEN (SELECT COUNT(*) FROM turns AS other WHERE other.status = 'running'
    AND NOT ${asks("other")}) >= ${MAX_LANES} THEN 'place'
  ELSE 'start' END`;

/** The first and last time a run of a read may have been due, from its `due`; any without one. */
const dueIn = (value: unknown): [number, number] | undefined => {
  if (value === undefined) return [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
  const { from, to } = (typeof value === "object" && value !== null ? value : {}) as Payload;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) return undefined;
  return [from as number, (to as number) - 1];
};

/**
 * The turns of `ids` that are still kept, read in one statement, by id. Each has the opening of
 * its bot's last reply, cut as a task's preview is, when it has one with words. The reply is looked
 * for among the messages of the turn's own time, never through the whole chat, which can hold every
 * run a routine ever had (#7256).
 */
function turnsOf(db: DatabaseSync, ids: string[]): Map<string, RunTurn> {
  const rows = db
    .prepare(
      `SELECT id, status, stop_reason, started_at, ended_at, failure_kind, failure_message,
         failure_detail, failure_choice, works_on,
         CASE WHEN works_on IS NULL AND failure_kind IN ('not-signed-in', 'auth-required')
           THEN subscription_id END AS sign_in,
         CASE WHEN status = 'queued' THEN works_on END AS waits_for, ${WAITS_ON} AS waits_on,
         status = 'running' AND stop_requested = 0 AND EXISTS (
           SELECT 1 FROM requests WHERE turn_id = turns.id AND status = 'open'
         ) AS waiting,
         ${noBriefSql} AS no_brief,
         (SELECT substr(text, 1, ${REPLY_READ_CHARS}) FROM messages
           WHERE created_at >= turns.created_at
             AND created_at <= ifnull(turns.ended_at, ${Number.MAX_SAFE_INTEGER})
             AND turn_id = turns.id AND role = 'bot'
           ORDER BY ordinal DESC LIMIT 1) AS reply
       FROM turns
       WHERE id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(ids));
  const number = (value: unknown) => (value === null ? null : Number(value));
  const replyOf = (value: unknown) =>
    typeof value === "string" ? cutAtWord(oneLine(value), PREVIEW_MAX_CHARS) : "";
  return new Map(
    rows.map((row) => [
      String(row.id),
      {
        state: STATES[String(row.status)] as RunTurn["state"],
        ...(row.stop_reason === "limit" && { stopReason: "limit" as const }),
        ...(row.waiting === 1 ? { waiting: true } : {}),
        ...(row.waits_for === null ? {} : { waitsFor: String(row.waits_for) }),
        ...(row.waits_on === null
          ? {}
          : { waitsOn: String(row.waits_on) as NonNullable<RunTurn["waitsOn"]> }),
        ...(typeof row.sign_in === "string" ? { signIn: row.sign_in } : {}),
        ...(row.failure_kind === null ? {} : { failureKind: String(row.failure_kind) }),
        ...(row.failure_message === null
          ? {}
          : { failureMessage: routineRunReason(String(row.failure_message))! }),
        ...(row.failure_detail === null ? {} : { failureDetail: String(row.failure_detail) }),
        ...(row.failure_kind === "model-refused" &&
          row.failure_choice !== null && {
            failureChoice: String(row.failure_choice),
          }),
        ...(row.status === "failed" && {
          elsewhere: row.works_on !== null,
          ...(row.works_on !== null && { ranOn: String(row.works_on) }),
        }),
        startedAt: number(row.started_at),
        endedAt: number(row.ended_at),
        ...(row.no_brief === 1 ? { noBrief: true } : {}),
        ...(replyOf(row.reply) === "" ? {} : { reply: replyOf(row.reply) }),
      },
    ]),
  );
}

/**
 * How many starts and ends the turns of a check-in's runs still have ahead: two for a queued one, one
 * for one that runs. It changes each time any of them begins or ends, however many there are.
 */
function turnsToCome(db: DatabaseSync, checkInId: string): number {
  const row = db
    .prepare(
      `SELECT SUM(CASE WHEN status = 'queued' THEN 2 ELSE 1 END) AS ahead FROM turns
       WHERE ended_at IS NULL AND EXISTS (SELECT 1 FROM check_in_runs
         WHERE check_in_id = ? AND turn_id = turns.id)`,
    )
    .get(checkInId);
  return Number(row?.ahead ?? 0);
}

/** A run's row, read with `BY_HAND AS by_hand`. */
const runIn = (row: Record<string, unknown>): Omit<ListedRun, "turn"> => ({
  ...toRun(row),
  ...(row.by_hand === 1 && { manual: true as const }),
});

/** Each run of `page` with its turn as its row says now, or null when it started none still kept. */
function withTurns<T extends CheckInRun>(
  db: DatabaseSync,
  page: T[],
): (T & { turn: RunTurn | null })[] {
  const turns = turnsOf(
    db,
    page.flatMap((run) => (run.turnId === null ? [] : [run.turnId])),
  );
  return page.map((run) => ({
    ...run,
    reason: routineRunReason(run.reason),
    turn: run.turnId === null ? null : (turns.get(run.turnId) ?? null),
  }));
}

/** Whether the file is one of the bot's that is `writer`'s own. */
function isOwnFile(state: StateView, fileId: string, botId: string, writer: Writer): boolean {
  const from = state.storedFile(fileId)?.taskId;
  const routine = state.keptFile(fileId)?.checkInId ?? "";
  const made = state.checkIn(routine) ?? state.removedCheckIn(routine);
  const of = from === undefined ? made : state.task(from);
  if (of?.botId !== botId) return false;
  const person = from === undefined ? routinePerson(state, of) : chatPerson(state, from);
  return !state.team() || isTheirs(writer, person);
}

/**
 * `held` of a `checkin.files` read by `writer`: of the files `shown` it and those of `files` that are
 * the writer's own, in whoever's chat it asks.
 */
export function heldOfRead(
  state: StateView,
  payload: Payload,
  writer: Writer,
  shown: readonly ChatFile[] = [],
): FilesForRoutine["held"] {
  const botId = state.task(text(payload, "taskId") ?? "")?.botId;
  if (botId === undefined) return undefined;
  const asked = Array.isArray(payload.files) ? payload.files.slice(0, MAX_MESSAGE_FILES) : [];
  const given = asked.map(String).filter((id) => isOwnFile(state, id, botId, writer));
  const routine = state.checkIn(text(payload, "checkInId") ?? "");
  const runsIn = routine?.target === "one-task" ? routine.taskId : null;
  return heldFiles(state, botId, [...new Set([...shown.map(({ id }) => id), ...given])], runsIn);
}

const inChat = ({ hash: _, ...file }: KnownFile): ChatFile => file;

export const CHECKIN_READERS: Record<string, Reader> = {
  /**
   * The files of the chat `taskId` that a routine saying `text` would be given, and those it could
   * be: the person confirms them, and `checkin.create` names them by id. None of a chat from Slack
   * or Discord. `held` also looks at `files`, those chosen so far, for the routine `checkInId` or a
   * new one.
   */
  "checkin.files"(db, payload, state) {
    const taskId = text(payload, "taskId");
    const words = payload.text ?? "";
    if (taskId === undefined || typeof words !== "string") return { refused: "Bad read." };
    if (Buffer.byteLength(words) > CHECKIN_TEXT_MAX_BYTES) return { refused: "Bad read." };
    if (db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskId) === undefined)
      return { refused: "That task does not exist." };
    const service = db.prepare("SELECT 1 FROM messages WHERE task_id = ? AND via IS NOT NULL");
    const files = service.get(taskId) === undefined ? chatFiles(db, taskId) : [];
    const { uses, choose } = namedFiles(words, files);
    const value: FilesForRoutine = { uses: uses.slice(0, NAMED_FILES_MAX).map(inChat), choose: [] };
    let room = FILES_TO_CHOOSE_MAX;
    for (const { name, files: same } of choose.slice(0, NAMED_FILES_MAX - value.uses.length)) {
      const shown = same.slice(0, Math.min(SAME_NAME_MAX, room)).map(inChat);
      // One alone would look like the only file of its name.
      if (shown.length < 2) break;
      room -= shown.length;
      const more = same.length - shown.length;
      value.choose.push({ name, files: shown, ...(more > 0 && { more }) });
    }
    const more = uses.length + choose.length - value.uses.length - value.choose.length;
    if (more > 0) value.more = more;
    // The chat is the asker's own (`server.ts` answers for any other).
    const person = chatPerson(state, taskId);
    const shown = [...value.uses, ...value.choose.flatMap((each) => each.files)];
    const held = heldOfRead(state, payload, { owner: person === null, person }, shown);
    if (held !== undefined) value.held = held;
    return { value };
  },

  /** The routine made by this create alone. Missing or refused commands prove nothing. */
  "checkin.created"(db, payload) {
    const commandId = text(payload, "commandId");
    if (!commandId || commandId.length > MAX_MESSAGE_COMMAND_ID_CHARS)
      return { refused: "Bad read." };
    const row = db
      .prepare(
        `SELECT made_json FROM receipts WHERE command_id = ?
           AND kind IN ('checkin.create', 'checkin.team.create') AND status = 'accepted'`,
      )
      .get(commandId);
    if (!row) return { value: null };
    const [id] = JSON.parse(String(row.made_json)) as string[];
    return { value: id ?? null };
  },

  /**
   * A page of the check-ins, or of one bot's, oldest first, each with its text cut to a preview;
   * `next` is the cursor of the page after, or null.
   */
  "checkins.list"(db, payload, state) {
    const botId = payload.botId === undefined ? null : text(payload, "botId");
    const pages = paging(payload);
    if (botId === undefined || pages === undefined) return { refused: "Bad read." };
    const deleting = botId !== null && payload.forDelete === true;
    const rows = db
      .prepare(
        `SELECT ${LIST_COLUMNS} FROM check_ins WHERE removed_at IS NULL AND (:bot IS NULL OR bot_id = :bot${deleting ? ` OR (${HELPER_ROUTINES})` : ""})
           AND (? IS NULL OR created_at > ? OR (created_at = ? AND id > ?))
         ORDER BY created_at, id LIMIT ?`,
      )
      .all({ bot: botId }, ...afterValues(pages.after), pages.limit + 1);
    // Page over candidates even when every team on this page was already blocked.
    const page = rows.slice(0, pages.limit);
    const checkIns = page
      .filter((row) => !deleting || row.bot_id === botId || !teamHold(state, toCheckIn(row)))
      .map(inList);
    const last = page.at(-1);
    const more = rows.length > pages.limit && last !== undefined;
    return { value: { checkIns, next: more ? { at: last.created_at, id: last.id } : null } };
  },

  /**
   * `list_routines`', never in the scope table: the record's last sequence now, `head`, and with
   * `after`, the place a list stopped at, and `since`, `head` as it was then, what a page after
   * that place leaves out: the bot's check-ins made or put back since that sort at or before it, in
   * the order they came, each with the sequence it came at. Refused once an event since then is no
   * longer kept.
   */
  "checkins.joined"(db, payload) {
    const botId = text(payload, "botId");
    const { since = null } = payload;
    const pages = paging({ after: payload.after ?? null });
    if (botId === undefined || pages === undefined) return { refused: "Bad read." };
    const head = headSequence(db);
    const { after } = pages;
    if (after === null || since === null) return { value: { head, joined: [] } };
    if (!Number.isSafeInteger(since) || (since as number) > head) return { refused: "Bad read." };
    if ((since as number) < prunedThrough(db)) return { refused: "That is no longer kept." };
    const rows = db
      .prepare(
        `SELECT ${LIST_COLUMNS}, came.sequence AS came_at FROM (
           SELECT MAX(sequence) AS sequence, CASE kind
               WHEN 'checkin.created' THEN json_extract(payload_json, '$.checkIn.id')
               ELSE json_extract(payload_json, '$.checkInId') END AS id
           FROM events
           WHERE sequence > ? AND kind IN ('checkin.created', 'checkin.restored') GROUP BY id
         ) AS came JOIN check_ins ON check_ins.id = came.id
         WHERE bot_id = ? AND removed_at IS NULL
           AND (created_at < ? OR (created_at = ? AND check_ins.id <= ?))
         ORDER BY came.sequence`,
      )
      .all(since as number, botId, after.at, after.at, after.id);
    const joined = rows.map((row) => ({ at: Number(row.came_at), checkIn: inList(row) }));
    return { value: { head, joined } };
  },

  /** One check-in whole. */
  "checkin.get"(db, payload) {
    const checkInId = text(payload, "checkInId");
    const row =
      checkInId === undefined
        ? undefined
        : db.prepare("SELECT * FROM check_ins WHERE id = ? AND removed_at IS NULL").get(checkInId);
    if (row === undefined) return { refused: "That routine does not exist." };
    return { value: listed(wholeCheckIn(db)(row)) };
  },

  /**
   * A page of one check-in's runs, newest first; `next` is the cursor of the page after, or null.
   * A cursor that is not one of this check-in's runs is refused. Each run has its turn as the
   * turn's row says now, all read at once, or null when it started none or the turn is gone.
   * Runs are recorded as they fire, so their rowids are in that order, and a page reads its own
   * runs only, not all the routine ever had (#7460).
   * `toCome`, while any of its runs is under way, is what `turnsToCome` says of all of them.
   * With `due`, only the runs that were due from `due.from` until before `due.to`.
   */
  "checkin.runs"(db, payload) {
    const checkInId = text(payload, "checkInId");
    const pages = paging(payload);
    const due = dueIn(payload.due);
    if (checkInId === undefined || pages === undefined || due === undefined)
      return { refused: "Bad read." };
    const { after } = pages;
    // A deleted routine's runs are kept for Undo, and read as none until it is put back.
    const removed =
      db
        .prepare("SELECT 1 FROM check_ins WHERE id = ? AND removed_at IS NOT NULL")
        .get(checkInId) !== undefined;
    let before = Number.MAX_SAFE_INTEGER;
    if (after !== null) {
      const known = removed
        ? undefined
        : db
            .prepare(
              "SELECT rowid FROM check_in_runs WHERE id = ? AND check_in_id = ? AND fired_at = ?",
            )
            .get(after.id, checkInId, after.at);
      if (known === undefined) return { refused: "That run is not in the routine." };
      before = Number(known.rowid);
    }
    if (removed) return { value: { runs: [], next: null } };
    const rows = db
      .prepare(
        `SELECT *, ${BY_HAND} AS by_hand FROM check_in_runs WHERE check_in_id = ?
           AND (? = 0 OR status = 'sent')
           AND iif(slot > 0, slot, fired_at) BETWEEN ? AND ? AND rowid < ?
         ORDER BY rowid DESC LIMIT ?`,
      )
      .all(checkInId, payload.sentOnly === true ? 1 : 0, ...due, before, pages.limit + 1);
    const runs: ListedRun[] = withTurns(db, rows.slice(0, pages.limit).map(runIn));
    const last = runs.at(-1);
    const more = rows.length > pages.limit && last !== undefined;
    const toCome = turnsToCome(db, checkInId);
    return {
      value: {
        runs,
        next: more ? { at: last.firedAt, id: last.id } : null,
        ...(toCome > 0 && { toCome }),
      },
    };
  },

  /**
   * The chats a check-in's runs made that are at rest at `now` (`at-rest.ts`), the oldest run's
   * first: what `tasks.archive` would put away then.
   */
  "checkin.runs.old"(db, payload) {
    const checkInId = text(payload, "checkInId");
    const { now } = payload;
    if (checkInId === undefined || !Number.isSafeInteger(now)) return { refused: "Bad read." };
    const rows = db
      .prepare(
        `SELECT tasks.id FROM check_in_runs AS runs
           JOIN check_ins ON check_ins.id = runs.check_in_id
           JOIN tasks ON tasks.id = runs.task_id
         WHERE runs.check_in_id = :checkInId AND check_ins.removed_at IS NULL AND ${AT_REST}
         GROUP BY tasks.id ORDER BY MAX(runs.fired_at), tasks.id LIMIT :most`,
      )
      .all({ checkInId, since: quietSince(now as number), most: MAX_TASKS_AT_ONCE });
    return { value: { taskIds: rows.map((row) => String(row.id)) } };
  },

  /**
   * A page of every check-in's runs, or one bot's, newest first, each with its check-in's name and
   * bot and its turn as `checkin.runs` gives it; `next` is the cursor of the page after, or null.
   * A check-in whose bot was removed is not listed, and neither are its runs. The runs are walked
   * back from the newest recorded, as `checkin.runs` does, until the page is full.
   */
  "checkins.runs"(db, payload) {
    const botId = payload.botId === undefined ? null : text(payload, "botId");
    const pages = paging(payload);
    if (botId === undefined || pages === undefined) return { refused: "Bad read." };
    const { after } = pages;
    // The cursor's run may be gone with its routine since: then from the last one fired by its time.
    const place =
      after === null
        ? undefined
        : db
            .prepare(
              `SELECT coalesce((SELECT rowid FROM check_in_runs WHERE id = ?),
                 (SELECT MAX(rowid) + 1 FROM check_in_runs WHERE fired_at <= ?), 0) AS before`,
            )
            .get(after.id, after.at);
    const rows = db
      .prepare(
        `SELECT check_in_runs.*, check_ins.bot_id, check_ins.name, ${BY_HAND} AS by_hand
         FROM check_in_runs
           CROSS JOIN check_ins ON check_ins.id = check_in_runs.check_in_id
         WHERE check_ins.paused_reason IS NOT 'bot-removed' AND check_ins.removed_at IS NULL
           AND (? IS NULL OR check_ins.bot_id = ?) AND check_in_runs.rowid < ?
         ORDER BY check_in_runs.rowid DESC LIMIT ?`,
      )
      .all(botId, botId, Number(place?.before ?? Number.MAX_SAFE_INTEGER), pages.limit + 1);
    const page = rows.slice(0, pages.limit).map((row) => ({
      ...runIn(row),
      botId: String(row.bot_id),
      name: String(row.name),
    }));
    const runs: HistoryRun[] = withTurns(db, page);
    const last = runs.at(-1);
    const more = rows.length > pages.limit && last !== undefined;
    return { value: { runs, next: more ? { at: last.firedAt, id: last.id } : null } };
  },

  /**
   * Whether a routine the person deleted is still kept to be put back: its time of deletion and the
   * time it is purged at. Refused once it is gone, and by an engine that deletes at once.
   */
  "checkin.removed"(db, payload) {
    const checkInId = text(payload, "checkInId");
    const row =
      checkInId === undefined
        ? undefined
        : db
            .prepare("SELECT removed_at FROM check_ins WHERE id = ? AND removed_at IS NOT NULL")
            .get(checkInId);
    if (row === undefined) return { refused: "That routine can't be put back." };
    const removedAt = Number(row.removed_at);
    return { value: { removedAt, purgedAt: removedAt + REMOVED_KEEP_MS } };
  },

  /** The scheduler's, never in the scope table: the deleted check-ins to purge at `now`. */
  "checkins.purgeable"(db, payload) {
    const { now } = payload;
    if (!Number.isSafeInteger(now)) return { refused: "Bad read." };
    const rows = db
      .prepare("SELECT id FROM check_ins WHERE removed_at IS NOT NULL AND removed_at <= ?")
      .all((now as number) - REMOVED_KEEP_MS);
    return { value: rows.map((row) => String(row.id)) };
  },

  /** The scheduler's, never in the scope table: the check-ins on whose next run is at or before `now`. */
  "checkins.due"(db, payload) {
    const { now } = payload;
    if (!Number.isSafeInteger(now)) return { refused: "Bad read." };
    const rows = db
      .prepare(
        `SELECT id, bot_id, next_run_at FROM check_ins
         WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? AND removed_at IS NULL
         ORDER BY next_run_at, id`,
      )
      .all(now as number);
    return {
      value: rows.map((row) => ({
        id: String(row.id),
        botId: String(row.bot_id),
        nextRunAt: Number(row.next_run_at),
      })),
    };
  },
};
