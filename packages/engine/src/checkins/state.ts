import type { DatabaseSync } from "node:sqlite";
import { hashText } from "../bots/files.ts";
import {
  forgetGoogleReadIn,
  passGoogleRead,
  passNamedReads,
} from "../connections/google-models.ts";
import type { Payload, Projector, StoredEvent } from "../types.ts";
import type { BotCheckIns, PersonShown } from "../wire/frames.ts";
import { fireCommandId } from "./scheduler.ts";
import { nextRun, type Schedule } from "./schedule.ts";
import { countFrom, forgetCount } from "./unread.ts";
import { chainFrom, chainText } from "../tasks/chain.ts";
import {
  allowedNow,
  SEVERAL,
  speakerColumns,
  speakerFrom,
  type Speaker,
} from "../turns/speaker.ts";

export type CheckInTarget = "new-task" | "one-task";

/** How long a routine the person deleted is kept, with its runs, so Undo can put it back. */
export const REMOVED_KEEP_MS = 60 * 60 * 1000;
/** A bot holds at most this many check-ins it scheduled itself. */
export const MAX_BOT_CHECKINS = 10;
export type PauseReason = "person" | "imported" | "bot-removed";
/**
 * `skipped-no-subscription`: its bot came here from a machine with no subscription chosen here.
 * `skipped-away`: the machine its bot works on wasn't connected when it came due.
 * `skipped-run-limit`: its bot had used its runs for the day (`turns/run-limit.ts`), or its tokens
 * for the week (`turns/week-limit.ts`), or the plan it runs on was used up, as the run's reason says.
 */
export type RunStatus =
  | "sent"
  | "skipped-missed"
  | "skipped-busy"
  | "skipped-too-soon"
  | "skipped-no-subscription"
  | "skipped-away"
  | "skipped-run-limit"
  | "failed";
export type MadeBy = "person" | "bot" | "import";

/**
 * What a brief may read, all of it from the engine's own record: `overnight`, the bots' work since
 * its last run; `questions`, the questions and approvals bots asked that wait on the person;
 * `routines`, the routines due; `tasks`, the tasks that need the person.
 */
export const BRIEF_READS = ["overnight", "questions", "routines", "tasks"] as const;
export type BriefRead = { kind: (typeof BRIEF_READS)[number] };
/** Where a brief goes: always its routine's chat; with `phone`, as a phone notification too. */
export type BriefDelivery = { chat: true; phone: boolean };

/** A message sent to a bot by itself at set times. */
export interface CheckIn {
  /** The change a guarded edit or removal must still find. */
  changeId?: string;
  id: string;
  botId: string;
  name: string;
  text: string;
  schedule: Schedule;
  target: CheckInTarget;
  /** For `one-task`: the task its runs go to, made at the first run. */
  taskId: string | null;
  enabled: boolean;
  /** Why it is off, when it was turned off rather than finished. */
  pausedReason: PauseReason | null;
  /** Null while it is off or has no run left. */
  nextRunAt: number | null;
  /** The time left out of this schedule. Undo is available only until then. */
  skipAt?: number;
  /** Scheduled decisions since a skip elapsed, carried on a move without the local receipts. */
  skipThrough?: number;
  /** The last decision on a previous computer, whose receipts aren't here. */
  movedThrough?: number;
  lastRunAt: number | null;
  lastStatus: RunStatus | null;
  lastError: string | null;
  /**
   * On a one-time routine whose time came at its bot's weekly limit, or its daily run limit
   * (`run-limit`), and that hasn't run since: it is off and stays, and Run now (`checkin.run`) runs
   * it. Gone once it ran or has another time.
   */
  notRun?: "week-limit" | "run-limit";
  madeBy: MadeBy;
  /** For an import: the id it had where it came from. */
  sourceId: string | null;
  createdAt: number;
  /** For one a bot made: the task it was scheduled in, which the tasks its runs make start from. */
  startedByTask: string | null;
  /** How deep in a chain of started tasks the tasks its runs make are. */
  chainDepth: number;
  /** `brief`: marked to write the person a brief. Absent on any other routine, as are the two below. */
  purpose?: "brief";
  /** A brief's: what it may read, each kind once. */
  reads?: BriefRead[];
  /** A brief's: where it goes. */
  deliver?: BriefDelivery;
}

export interface CheckInRun {
  id: string;
  checkInId: string;
  /** When it was due. */
  slot: number;
  firedAt: number;
  taskId: string | null;
  turnId: string | null;
  status: RunStatus;
  reason: string | null;
}

/** How the turn a run started stands, as its turn's row says when it is read. */
export interface RunTurn {
  state: "running" | "done" | "failed" | "stopped";
  waiting?: true;
  /** Not begun yet, and sent for this machine: it starts there alone. Told to whoever manages it. */
  waitsFor?: string;
  /** The failure's kind and its sentence, as the turn keeps them, when it has one. */
  failureKind?: string;
  failureMessage?: string;
  startedAt: number | null;
  endedAt: number | null;
  /**
   * The opening of the bot's last reply in the turn, on one line and cut to `PREVIEW_MAX_CHARS` as
   * a task's preview is; absent when it has none with words.
   */
  reply?: string;
}

/** A run as `checkin.runs` gives it: with its turn, or null when it started none still kept. */
export type ListedRun = CheckInRun & { turn: RunTurn | null };

/** A run as `checkins.runs` gives it: with its check-in's bot and name. */
export type HistoryRun = ListedRun & { botId: string; name: string };

/**
 * A check-in as a client reads it (`checkin.get`): for one an import brought over, the product it
 * came from, from its `sourceId`.
 */
export type ShownCheckIn = CheckIn & {
  importedFrom?: "openclaw" | "hermes";
  /**
   * To someone with `manage`, once the engine lets people be managed: whose the routine is, for
   * someone else's (`person`), and to the owner, that it isn't known to be theirs (`nobodys`), so
   * its runs don't use their connected accounts until it is (`checkin.claim`).
   */
  person?: PersonShown;
  nobodys?: true;
  /** To the owner, beside one they may take as theirs: what `checkin.claim` holds it to. */
  mark?: string;
  /** Beside a routine that is off: the person whose removal turned it off, by their name. */
  offWith?: string;
  /** With a team, to everyone but the person it is from: they can't change its words or run it now. */
  cantReword?: true;
  /** Whose it is, with `cantReword`; none on a device that is nobody's. */
  whose?: PersonShown;
};

/** A check-in as `checkins.list` gives it: its text cut to a preview; `checkin.get` has it whole. */
export type ListedCheckIn = Omit<ShownCheckIn, "text"> & { preview: string };

export type { BotCheckIns };

type Row = Record<string, unknown>;

const orNull = <T>(value: unknown, as: (value: unknown) => T): T | null =>
  value === null || value === undefined ? null : as(value);

/** Which limit the row's one-time routine came at, at its time as it is now; none for any other. */
const notRunOf = (row: Row): Pick<CheckIn, "notRun"> => {
  if (row.week_skipped_slot == null) return {};
  const schedule = JSON.parse(String(row.schedule_json)) as Schedule;
  if (schedule.kind !== "once" || schedule.at !== Number(row.week_skipped_slot)) return {};
  return { notRun: row.skipped_daily === 1 ? "run-limit" : "week-limit" };
};

export const toCheckIn = (row: Row): CheckIn => ({
  id: String(row.id),
  ...(typeof row.change_id === "string" ? { changeId: row.change_id } : {}),
  botId: String(row.bot_id),
  name: String(row.name),
  text: String(row.text),
  schedule: JSON.parse(String(row.schedule_json)) as Schedule,
  target: String(row.target) as CheckInTarget,
  taskId: orNull(row.task_id, String),
  enabled: row.enabled === 1,
  pausedReason: orNull(row.paused_reason, String) as PauseReason | null,
  nextRunAt: orNull(row.next_run_at, Number),
  ...(row.skip_at == null ? {} : { skipAt: Number(row.skip_at) }),
  ...(row.skip_through == null ? {} : { skipThrough: Number(row.skip_through) }),
  ...(row.moved_through == null ? {} : { movedThrough: Number(row.moved_through) }),
  lastRunAt: orNull(row.last_run_at, Number),
  lastStatus: orNull(row.last_status, String) as RunStatus | null,
  lastError: orNull(row.last_error, String),
  ...notRunOf(row),
  madeBy: String(row.made_by) as MadeBy,
  sourceId: orNull(row.source_id, String),
  createdAt: Number(row.created_at),
  startedByTask: orNull(row.started_by_task, String),
  chainDepth: Number(row.chain_depth ?? 0),
  ...(row.purpose === "brief"
    ? {
        purpose: "brief" as const,
        reads: JSON.parse(String(row.reads_json)) as BriefRead[],
        deliver: JSON.parse(String(row.deliver_json)) as BriefDelivery,
      }
    : {}),
});

/**
 * What the owner says yes to when they take a routine as theirs (`checkin.claim`), as one hash:
 * all of it that a run goes by.
 */
export const routineMark = (routine: CheckIn): string => {
  const { botId, name, text, schedule, target, taskId, enabled } = routine;
  const { purpose = null, reads = null, deliver = null } = routine;
  return hashText(
    JSON.stringify([
      ...[botId, name, text, schedule, target, taskId, enabled],
      ...[purpose, reads, deliver],
      ...(routine.skipAt === undefined ? [] : [routine.skipAt]),
      ...(routine.movedThrough === undefined ? [] : [{ movedThrough: routine.movedThrough }]),
    ]),
  );
};

export const toRun = (row: Row): CheckInRun => ({
  id: String(row.id),
  checkInId: String(row.check_in_id),
  slot: Number(row.slot),
  firedAt: Number(row.fired_at),
  taskId: orNull(row.task_id, String),
  turnId: orNull(row.turn_id, String),
  status: String(row.status) as RunStatus,
  reason: orNull(row.reason, String),
});

type Scheduled = Pick<CheckIn, "id" | "schedule" | "skipAt" | "movedThrough">;

export interface CheckInView {
  checkIn(id: string): CheckIn | undefined;
  nextCheckInRun(checkIn: Scheduled, after: number): number | null;
  /** Who made or last changed the routine, as recorded; nulls where nothing was (`turns/speaker.ts`). */
  checkInSpeaker(id: string): Speaker;
  /**
   * Whose the routine is: the person's its words are from, or for several people's, the person's it
   * was kept for (`Speaker.of`). Null for nobody's known, and for no such routine.
   */
  checkInFrom(id: string): string | null;
  /** The routines from this person that are on, a deleted one that can still be put back among them. */
  routinesOn(person: string): string[];
  /** A check-in the person deleted that is still kept to be put back (`checkin.restore`). */
  removedCheckIn(id: string): CheckIn | undefined;
  /** When a check-in the person deleted was deleted; undefined for one not deleted. */
  removedAt(id: string): number | undefined;
  /**
   * The last change, even while deleted. Null for an unmarked routine, undefined for none.
   */
  changeOf(id: string): string | null | undefined;
  checkInOfSource(sourceId: string): CheckIn | undefined;
  /** The check-in's latest run that sent its text. */
  lastSentRun(checkInId: string): CheckInRun | undefined;
  /** The check-in's latest run with a task. */
  lastRunWithTask(checkInId: string): CheckInRun | undefined;
  /** Whether the check-in has a run for that slot. */
  ranAt(checkInId: string, slot: number): boolean;
  /** How many check-ins the bot has that it made itself. */
  botMadeCheckIns(botId: string): number;
  /** How many check-ins the bot has on. */
  checkInsOn(botId: string): number;
  /** Whether the person removed the check-in an import made from `sourceId`. */
  checkInSourceRemoved(sourceId: string): boolean;
  /**
   * Whether a person asked for the check-in's time: they set it, or their own message began the run
   * in which the bot did. True for one from before the record kept it.
   */
  checkInAskedFor(id: string): boolean;
  /** The brief routine, not deleted, whose runs stay in the task; undefined for none. */
  briefOfTask(taskId: string): CheckIn | undefined;
  /** What the bot's last change to the routine through its tools replaced; undefined for none. */
  undoOf(checkInId: string): KeptUndo | undefined;
}

/**
 * What a bot's own change to a routine replaced, kept with that change's id for the Undo on its
 * line: the schedule or the text.
 */
export interface KeptUndo {
  changeId: string;
  before: { schedule?: Schedule; text?: string };
  /** Who the replaced words were from, as an event keeps it; absent for one kept before that. */
  speaker?: Payload;
}

/** Whose a routine is (`checkInFrom`), for SQL. */
const ROUTINE_FROM = `iif(check_ins.person_id = '${SEVERAL}', check_ins.kept_for, check_ins.person_id)`;

export function skippedThrough({ skipAt, skipThrough, movedThrough }: CheckIn): number | undefined {
  if (skipAt === undefined && skipThrough === undefined && movedThrough === undefined) return;
  return Math.max(skipAt ?? 0, skipThrough ?? 0, movedThrough ?? 0);
}

function nextCheckInRun(db: DatabaseSync, checkIn: Scheduled, after: number): number | null {
  const { schedule, skipAt, movedThrough } = checkIn;
  let next = nextRun(schedule, Math.max(after, movedThrough ?? after));
  // Undo clears the pending skip, but a clock change can still bring back a decided slot.
  const receipt = db.prepare("SELECT kind, accepted_at FROM receipts WHERE command_id = ?");
  while (next !== null) {
    if (next === skipAt) {
      next = nextRun(schedule, next);
      continue;
    }
    const decided = receipt.get(fireCommandId(checkIn.id, next));
    if (!decided) break;
    // A tick covers the time it caught up through. A skip covers only its own slot.
    const through = decided.kind === "checkin.fire" ? Number(decided.accepted_at) : next;
    next = nextRun(schedule, Math.max(next, through));
  }
  return next;
}

export function checkInView(db: DatabaseSync): CheckInView {
  const one = <T>(as: (row: Row) => T, sql: string, value: string): T | undefined => {
    const row = db.prepare(sql).get(value);
    return row === undefined ? undefined : as(row);
  };
  const latest = (where: string) => (checkInId: string) =>
    one(
      toRun,
      `SELECT * FROM check_in_runs WHERE check_in_id = ? AND ${where} ORDER BY rowid DESC LIMIT 1`,
      checkInId,
    );
  const speaker = (id: string): Speaker => {
    const row = db
      .prepare(
        `SELECT person_id, ${allowedNow("check_ins", ROUTINE_FROM)} AS allowed, unproven, kept_for
         FROM check_ins
         WHERE id = ?`,
      )
      .get(id);
    const said = speakerFrom(row);
    return said.person === SEVERAL && row?.kept_for != null
      ? { ...said, of: String(row.kept_for) }
      : said;
  };
  return {
    checkInSpeaker: speaker,
    nextCheckInRun: (checkIn, after) => nextCheckInRun(db, checkIn, after),
    checkInFrom(id) {
      const { person, of } = speaker(id);
      return person === SEVERAL ? (of ?? null) : person;
    },
    routinesOn: (person) =>
      db
        .prepare(
          `SELECT id FROM check_ins WHERE enabled = 1
             AND ${ROUTINE_FROM} = ? ORDER BY rowid`,
        )
        .all(person)
        .map((row) => String(row.id)),
    checkIn: (id) =>
      one(toCheckIn, "SELECT * FROM check_ins WHERE id = ? AND removed_at IS NULL", id),
    removedCheckIn: (id) =>
      one(toCheckIn, "SELECT * FROM check_ins WHERE id = ? AND removed_at IS NOT NULL", id),
    removedAt: (id) =>
      one(
        (row) => Number(row.removed_at),
        "SELECT removed_at FROM check_ins WHERE id = ? AND removed_at IS NOT NULL",
        id,
      ),
    changeOf: (id) =>
      one(
        (row) => (row.change_id === null ? null : String(row.change_id)),
        "SELECT change_id FROM check_ins WHERE id = ?",
        id,
      ),
    checkInOfSource: (sourceId) =>
      one(
        toCheckIn,
        "SELECT * FROM check_ins WHERE source_id = ? AND removed_at IS NULL",
        sourceId,
      ),
    lastSentRun: latest("status = 'sent'"),
    lastRunWithTask: latest("task_id IS NOT NULL"),
    ranAt: (checkInId, slot) =>
      db
        .prepare("SELECT 1 FROM check_in_runs WHERE check_in_id = ? AND slot = ?")
        .get(checkInId, slot) !== undefined,
    checkInSourceRemoved: (sourceId) =>
      db.prepare("SELECT 1 FROM removed_check_in_sources WHERE source_id = ?").get(sourceId) !==
      undefined,
    checkInAskedFor: (id) =>
      db.prepare("SELECT 1 FROM check_ins WHERE id = ? AND asked_for = 1").get(id) !== undefined,
    briefOfTask: (taskId) =>
      one(
        toCheckIn,
        `SELECT * FROM check_ins
         WHERE task_id = ? AND purpose = 'brief' AND target = 'one-task' AND removed_at IS NULL
         ORDER BY rowid LIMIT 1`,
        taskId,
      ),
    undoOf: (checkInId) =>
      one(
        (row) =>
          row.undo_json === null ? undefined : (JSON.parse(String(row.undo_json)) as KeptUndo),
        "SELECT undo_json FROM check_ins WHERE id = ?",
        checkInId,
      ),
    botMadeCheckIns: (botId) =>
      Number(
        db
          .prepare(
            `SELECT COUNT(*) AS made FROM check_ins
             WHERE bot_id = ? AND made_by = 'bot' AND removed_at IS NULL`,
          )
          .get(botId)?.made ?? 0,
      ),
    checkInsOn: (botId) =>
      Number(
        db
          .prepare(
            `SELECT COUNT(*) AS kept FROM check_ins
             WHERE bot_id = ? AND enabled = 1 AND removed_at IS NULL`,
          )
          .get(botId)?.kept ?? 0,
      ),
  };
}

/** Each bot with its count of check-ins on and the time of its next one. */
export function withCheckIns<T extends { id: string }>(
  db: DatabaseSync,
  bots: T[],
): (T & BotCheckIns)[] {
  const counts = new Map(
    db
      .prepare(
        `SELECT bot_id, COUNT(*) AS enabled, MIN(next_run_at) AS next_run_at FROM check_ins
         WHERE enabled = 1 AND removed_at IS NULL GROUP BY bot_id`,
      )
      .all()
      .map((row) => [String(row.bot_id), row]),
  );
  return bots.map((bot) => {
    const row = counts.get(bot.id);
    return {
      ...bot,
      checkIns: row === undefined ? 0 : Number(row.enabled),
      nextCheckInAt: orNull(row?.next_run_at, Number),
    };
  });
}

/**
 * What a bot's change does to its check-ins, inside the change's transaction, at `at`. Removed,
 * the ones on are turned off with no next run; restored, those come back with their next run
 * from `at` (a `once` whose time has gone stays off, and the app shows it as Paused); purged,
 * they and their runs are deleted.
 */
export function botChanged(
  db: DatabaseSync,
  botId: string,
  change: "removed" | "restored" | "purged",
  at: number,
): void {
  if (change === "removed") {
    db.prepare(
      `UPDATE check_ins SET enabled = 0, paused_reason = 'bot-removed', next_run_at = NULL
       WHERE bot_id = ? AND enabled = 1 AND removed_at IS NULL`,
    ).run(botId);
  } else if (change === "restored") {
    const paused = db
      .prepare(
        `SELECT * FROM check_ins
         WHERE bot_id = ? AND paused_reason = 'bot-removed' AND removed_at IS NULL`,
      )
      .all(botId)
      .map(toCheckIn);
    for (const checkIn of paused) {
      const next = nextCheckInRun(db, checkIn, at);
      db.prepare(
        "UPDATE check_ins SET enabled = ?, paused_reason = NULL, next_run_at = ? WHERE id = ?",
      ).run(next === null ? 0 : 1, next, checkIn.id);
    }
  } else {
    for (const { id } of db.prepare("SELECT id FROM check_ins WHERE bot_id = ?").all(botId)) {
      forgetCount(db, String(id));
      forgetGoogleReadIn(db, String(id));
    }
    db.prepare(
      "DELETE FROM check_in_runs WHERE check_in_id IN (SELECT id FROM check_ins WHERE bot_id = ?)",
    ).run(botId);
    db.prepare("DELETE FROM check_ins WHERE bot_id = ?").run(botId);
  }
}

/** The columns an event may set, by their payload names. */
const COLUMNS: Record<string, { column: string; json?: boolean; flag?: boolean }> = {
  name: { column: "name" },
  text: { column: "text" },
  schedule: { column: "schedule_json", json: true },
  target: { column: "target" },
  taskId: { column: "task_id" },
  enabled: { column: "enabled", flag: true },
  pausedReason: { column: "paused_reason" },
  nextRunAt: { column: "next_run_at" },
  skipAt: { column: "skip_at" },
  skipThrough: { column: "skip_through" },
  movedThrough: { column: "moved_through" },
  lastRunAt: { column: "last_run_at" },
  lastStatus: { column: "last_status" },
  lastError: { column: "last_error" },
  weekSkippedSlot: { column: "week_skipped_slot" },
  skippedDaily: { column: "skipped_daily", flag: true },
  changeId: { column: "change_id" },
  purpose: { column: "purpose" },
  reads: { column: "reads_json", json: true },
  deliver: { column: "deliver_json", json: true },
  askedFor: { column: "asked_for", flag: true },
};

function decideSlot(
  db: DatabaseSync,
  event: StoredEvent,
  slot: number,
  kind: "checkin.skip" | "checkin.fire",
): void {
  const id = fireCommandId(idOf(event), slot);
  if (id === event.commandId) return;
  db.prepare(
    `INSERT INTO receipts (command_id, kind, accepted_at, result_sequence, status)
     VALUES (?, ?, ?, ?, 'accepted') ON CONFLICT (command_id) DO NOTHING`,
  ).run(id, kind, event.occurredAt, event.sequence);
}

function setFields(db: DatabaseSync, event: StoredEvent, fields: Payload): void {
  const checkInId = idOf(event);
  if ("skipAt" in fields) {
    // When the exception leaves the schedule, a clock rollback must still find its slot decided.
    // Undo and rescheduling before the slot leave it available.
    const skipped = db
      .prepare("SELECT skip_at FROM check_ins WHERE id = ?")
      .get(checkInId)?.skip_at;
    if (typeof skipped === "number" && skipped <= event.occurredAt)
      decideSlot(db, event, skipped, "checkin.skip");
  }
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  for (const [key, value] of Object.entries(fields)) {
    const known = COLUMNS[key];
    if (known === undefined) throw new Error(`A check-in has no ${key}`);
    sets.push(`${known.column} = ?`);
    if (known.json) values.push(value === null ? null : JSON.stringify(value));
    else if (known.flag) values.push(value === true ? 1 : 0);
    else values.push((value ?? null) as string | number | null);
  }
  if (sets.length === 0) return;
  const changed = db
    .prepare(`UPDATE check_ins SET ${sets.join(", ")} WHERE id = ?`)
    .run(...values, checkInId);
  if (changed.changes !== 1) throw new Error("That check-in does not exist.");
}

const idOf = (event: StoredEvent): string => {
  const id = event.payload.checkInId;
  if (typeof id !== "string") throw new Error(`${event.kind} has no checkInId`);
  return id;
};

/** Whose a routine of several people's words is, as its event's `speaker` says it. */
const keptFor = (speaker: unknown): string | null => {
  const { of } = (speaker ?? {}) as Payload;
  return typeof of === "string" ? of : null;
};

export const CHECKIN_PROJECTORS: Record<string, Projector> = {
  "checkin.created"(db, event) {
    const made = event.payload.checkIn as Omit<CheckIn, "createdAt"> & { askedFor?: boolean };
    db.prepare(
      `INSERT INTO check_ins (id, bot_id, name, text, schedule_json, target, enabled,
         paused_reason, next_run_at, made_by, source_id, created_at, task_id, started_by_task,
         chain_depth, purpose, reads_json, deliver_json, change_id, chain_json, person_id, allowed,
         unproven, asked_for, kept_for, moved_through)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      made.id,
      made.botId,
      made.name,
      made.text,
      JSON.stringify(made.schedule),
      made.target,
      made.enabled ? 1 : 0,
      made.pausedReason,
      made.nextRunAt,
      made.madeBy,
      made.sourceId,
      event.occurredAt,
      made.taskId ?? null,
      made.startedByTask ?? null,
      made.chainDepth ?? 0,
      made.purpose ?? null,
      made.reads === undefined ? null : JSON.stringify(made.reads),
      made.deliver === undefined ? null : JSON.stringify(made.deliver),
      // The id made by the create is also its first change, already on the receipt.
      made.id,
      // A routine a bot scheduled keeps the task it was scheduled in and the chain above that
      // one, as they are now: its runs start under them, whatever becomes of that task.
      made.startedByTask == null
        ? null
        : chainText(chainFrom(db, null, made.startedByTask, made.botId)),
      ...speakerColumns(db, event.payload.speaker),
      made.askedFor === false ? 0 : 1,
      keptFor(event.payload.speaker),
      made.movedThrough ?? null,
    );
    passGoogleRead(db, made.startedByTask, made.id);
  },
  "checkin.changed"(db, event) {
    const fields = event.payload.fields as Payload;
    setFields(db, event, fields);
    // Turned on again, or with something else to do or another time, it is to be judged anew.
    if (fields.enabled === true || "text" in fields || "schedule" in fields)
      countFrom(db, idOf(event), event.occurredAt);
    passNamedReads(db, event, idOf(event));
    // Only a change of its words says who they are from now (`SENDER` in `turns/speaker.ts`).
    if (event.payload.speaker !== undefined) {
      const { rest, named } = event.payload.speaker as Payload;
      db.prepare(
        `UPDATE check_ins SET person_id = iif(?5, person_id, ?1), allowed = iif(?5, allowed, ?2),
           unproven = ?3 OR (?4 AND (unproven IS NOT 0 OR person_id IS NOT ?1)),
           kept_for = iif(?5, kept_for, ?7) WHERE id = ?6`,
      ).run(
        ...speakerColumns(db, event.payload.speaker),
        Number(rest === true),
        Number(named === true),
        idOf(event),
        keptFor(event.payload.speaker),
      );
    }
  },
  /** Its person wants it on although nobody opened its last runs. */
  "checkin.kept"(db, event) {
    countFrom(db, idOf(event), event.occurredAt);
  },
  /** Its bot's own change, undone from the line in its task (`checkin.line.undo`). */
  "checkin.line.undone"(db, event) {
    db.prepare(
      "UPDATE messages SET line_json = json_set(line_json, '$.undone', json('true')) WHERE id = ?",
    ).run(String(event.payload.messageId));
    db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  },
  /** What a bot's own change replaced, for the Undo on its line: only the last is kept. */
  "checkin.undo.kept"(db, event) {
    const { changeId, before, speaker } = event.payload;
    db.prepare("UPDATE check_ins SET undo_json = ? WHERE id = ?").run(
      JSON.stringify({ changeId, before, ...(speaker !== undefined && { speaker }) }),
      idOf(event),
    );
  },
  /** Deleted, but kept with its runs for an hour, so Undo can put it back (`checkin.restored`). */
  "checkin.removed"(db, event) {
    const id = idOf(event);
    const { sourceId } = event.payload;
    if (typeof sourceId === "string") {
      db.prepare("INSERT OR IGNORE INTO removed_check_in_sources (source_id) VALUES (?)").run(
        sourceId,
      );
    }
    const { changeId } = event.payload;
    db.prepare("UPDATE check_ins SET removed_at = ?, change_id = ? WHERE id = ?").run(
      event.occurredAt,
      typeof changeId === "string" ? changeId : null,
      id,
    );
  },
  /** Put back as it was, with its runs; an imported one's source is no longer one it removed. */
  "checkin.restored"(db, event) {
    const id = idOf(event);
    const { sourceId } = event.payload;
    if (typeof sourceId === "string")
      db.prepare("DELETE FROM removed_check_in_sources WHERE source_id = ?").run(sourceId);
    db.prepare("UPDATE check_ins SET removed_at = NULL WHERE id = ?").run(id);
    setFields(db, event, event.payload.fields as Payload);
  },
  /** Gone for good, with its runs: deleted more than an hour before. */
  "checkin.purged"(db, event) {
    const id = idOf(event);
    db.prepare("DELETE FROM check_in_runs WHERE check_in_id = ?").run(id);
    db.prepare("DELETE FROM check_ins WHERE id = ? AND removed_at IS NOT NULL").run(id);
    forgetCount(db, id);
    forgetGoogleReadIn(db, id);
  },
  "checkin.ran"(db, event) {
    const run = event.payload.run as Omit<CheckInRun, "firedAt">;
    db.prepare(
      `INSERT INTO check_in_runs (id, check_in_id, slot, fired_at, task_id, turn_id, status, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      run.id,
      run.checkInId,
      run.slot,
      event.occurredAt,
      run.taskId,
      run.turnId,
      run.status,
      run.reason,
    );
    const last = { lastRunAt: event.occurredAt, lastStatus: run.status, lastError: run.reason };
    const fields = event.payload.fields as Payload;
    // A late cron tick has a receipt for the original due time, even when it ran a later slot.
    if ("nextRunAt" in fields) decideSlot(db, event, run.slot, "checkin.fire");
    setFields(db, event, { ...last, ...fields });
  },
};
