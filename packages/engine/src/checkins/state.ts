import type { DatabaseSync } from "node:sqlite";
import { hashText } from "../bots/files.ts";
import {
  forgetGoogleReadIn,
  passGoogleRead,
  passNamedReads,
} from "../connections/google-models.ts";
import { readMeta, writeMeta } from "../schema.ts";
import type { Payload, Projector, StoredEvent } from "../types.ts";
import type { BotCheckIns, PersonShown, RoutineFile } from "../wire/frames.ts";
import { filesOf, forgetFiles, keepFiles, routineFileView, type RoutineFileView } from "./files.ts";
import { fireCommandId } from "./scheduler.ts";
import { nextRun, type Schedule } from "./schedule.ts";
import { countFrom, forgetCount } from "./unread.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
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
/** A bot holds at most this many check-ins it scheduled itself, not counting those over (`isOver`). */
export const MAX_BOT_CHECKINS = 10;
export const BOT_CHECKINS_FULL =
  `You already have ${MAX_BOT_CHECKINS} routines you set up, the most you can have. ` +
  "Ask the person which of them to remove: you can remove it for them.";
export type PauseReason = "person" | "imported" | "bot-removed" | "team" | "team-lost";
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
  /** A personal pause that also needs its original team checked after an update. */
  unconfirmedTeam?: true;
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
  /** The files each run is given, in order; absent for none. */
  files?: RoutineFile[];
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
  /** Of a stopped one: the time limit stopped it, not a person. */
  stopReason?: "limit";
  waiting?: true;
  /** Not begun yet, and sent for this machine: it starts there alone. Told to whoever manages it. */
  waitsFor?: string;
  /**
   * Not begun yet: what it waits for. Its chat's earlier turn to end (`work`), or the person's
   * answer or approval that one asks for; else one of the `MAX_LANES` chats that work at once
   * (`place`), or only to be started (`start`). Its `state` is `running` all the same, as an app
   * from before this reads that alone.
   */
  waitsOn?: "work" | "answer" | "approval" | "place" | "start";
  /** The failure's kind and its sentence, as the turn keeps them, when it has one. */
  failureKind?: string;
  failureMessage?: string;
  /** The subscription that failed here. A different computer has its own sign-in. */
  signIn?: string;
  /** Of a failed one, as the turn keeps it (`Turn.failureDetail`). */
  failureDetail?: string;
  /** The model the agent refused, when the engine recorded it. */
  failureChoice?: string;
  /** Of a failed one: whether it was sent for another computer than this engine's. */
  elsewhere?: boolean;
  /** That computer. Told to whoever manages it. */
  ranOn?: string;
  startedAt: number | null;
  endedAt: number | null;
  /** It finished, was handed the routine's brief and stored none. Absent where that isn't known. */
  noBrief?: true;
  /**
   * The opening of the bot's last reply in the turn, on one line and cut to `PREVIEW_MAX_CHARS` as
   * a task's preview is; absent when it has none with words.
   */
  reply?: string;
}

/** A run as `checkin.runs` gives it: with its turn, or null when it started none still kept. */
export type ListedRun = CheckInRun & {
  turn: RunTurn | null;
  /** A person's Run now started it, or tried to; absent for a run the schedule started. */
  manual?: true;
};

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
  /**
   * With `review` alone: what `checkin.run.reviewed` holds a run to (`reviewGuard`). None beside
   * `cantReword`, or while the chat it keeps can't be used.
   */
  runGuard?: string;
};

/** A check-in as `checkins.list` gives it: its text cut to a preview, its files left out; `checkin.get` has it whole. */
export type ListedCheckIn = Omit<ShownCheckIn, "text" | "files" | "runGuard"> & {
  preview: string;
  /** A file it keeps is gone, so it waits for that to be chosen again. */
  lostFile?: true;
};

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

/** A check-in from its row, without its files (`wholeCheckIn`). */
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
  pausedReason: orNull(row.team_hold ?? row.paused_reason, String) as PauseReason | null,
  ...(row.enabled === 0 &&
    row.paused_reason === "person" &&
    row.team_hold === null &&
    row.team_target === "unconfirmed" && { unconfirmedTeam: true as const }),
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

/** A check-in from its row, with the files it keeps. */
export const wholeCheckIn =
  (db: DatabaseSync) =>
  (row: Row): CheckIn => ({ ...toCheckIn(row), ...filesOf(db, String(row.id)) });

/**
 * What the owner says yes to when they take a routine as theirs (`checkin.claim`), as one hash:
 * all of it that a run goes by.
 */
export const routineMark = (routine: CheckIn): string => {
  const { botId, name, text, schedule, target, taskId, enabled } = routine;
  const { purpose = null, reads = null, deliver = null, files } = routine;
  return hashText(
    JSON.stringify([
      ...[botId, name, text, schedule, target, taskId, enabled],
      ...[purpose, reads, deliver],
      ...(files === undefined ? [] : [files.map((file) => file.id)]),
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

export interface CheckInView extends RoutineFileView {
  /** Engine-only. Undefined for an ordinary chat, null for one detached from its team. */
  teamDestination(taskId: string): string | null | undefined;
  /** Only the root of this team's own chat can be selected. */
  teamChatRevision(taskId: string, teamId: string): number | undefined;
  /** The chat's team as it is, also where it no longer matches the chat. Engine-only too. */
  destinationNow(taskId: string): string | undefined;
  /** What was scheduled. Never included in the check-in sent to a client. */
  scheduledTeam(id: string, taskId?: string): string | undefined;
  /** The upgrade proved the original chat, but could not prove its team was unchanged. */
  confirmableTeam(id: string): { taskId: string; revision: number } | undefined;
  /** A removed team still has a row until the next cleanup, even after Undo expires. */
  teamRemovedAt(taskId: string): number | undefined;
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
  /** The latest of those that its schedule started, never a person's Run now. */
  lastPlannedRun(checkInId: string): CheckInRun | undefined;
  /** The check-in's latest run with a task. */
  lastRunWithTask(checkInId: string): CheckInRun | undefined;
  /** Whether the check-in has a run for that slot. */
  ranAt(checkInId: string, slot: number): boolean;
  /** How many check-ins the bot has that it made itself, not counting those over (`isOver`). */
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

// A routine's replacement task can still have work queued after Undo expires. Keep only
// the link to that task, never the routine's contents or the team's roster.
const REPLACEMENT = "team-routine-replacement:";
// Only an allocation from a null destination writes this proof. Editing a
// routine cannot name another chat. All later ordinary tasks of that same
// routine therefore replace an ordinary task, even after archive or deletion.
const FIRST_TASK = "routine-first-task:";

function wasTeamChat(db: DatabaseSync, taskId: string): boolean {
  return (
    db.prepare("SELECT 1 FROM bot_team_chats WHERE task_id = ?").get(taskId) !== undefined ||
    db
      .prepare(
        `SELECT 1 FROM receipts WHERE kind = 'botTeam.chat' AND status = 'accepted'
           AND json_extract(made_json, '$[0]') = ? LIMIT 1`,
      )
      .get(taskId) !== undefined
  );
}

/**
 * Whether a person's brief left a team chat for the task it keeps now (#6627). It names its chat as
 * it is made and never another, so only a task one of its own runs made can be a replacement: for
 * any other its creation isn't looked up. That lookup starts at the first team chat and ends at the
 * creation. A deleted task has no events left to say who made it, so its brief is looked up. A task's
 * creation is its first event: every run asks, and a chat routines write in has tens of thousands.
 */
function leftTeamChat(db: DatabaseSync, id: string, taskId: string): boolean {
  const made = db
    .prepare(
      `SELECT max(json_extract(ran.payload_json, '$.run.checkInId') = ?) AS by_run
       FROM events made JOIN events ran ON ran.command_id = made.command_id
       WHERE made.sequence = (SELECT sequence FROM events
           WHERE task_id = ? AND kind = 'task.created' ORDER BY sequence LIMIT 1)
         AND ran.kind = 'checkin.ran'`,
    )
    .get(id, taskId);
  const there = db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskId) !== undefined;
  if (there && made?.by_run !== 1) return false;
  const created = db
    .prepare(
      `SELECT json_extract(payload_json, '$.checkIn.taskId') AS task_id FROM events
       WHERE task_id IS NULL AND kind = 'checkin.created'
         AND json_extract(payload_json, '$.checkIn.id') = ?
         AND sequence > (SELECT min(result_sequence) FROM receipts
           WHERE kind = 'botTeam.chat' AND status = 'accepted')
       ORDER BY sequence LIMIT 1`,
    )
    .get(id);
  return created?.task_id != null && wasTeamChat(db, String(created.task_id));
}

// A legacy bot routine may have switched to new tasks after it queued a run
// in a replacement. The task it kept is still distinct from those fresh tasks.
function keptReplacement(db: DatabaseSync, id: string, row: Row, taskId: string): boolean {
  if (row.task_id !== taskId) return false;
  if (row.team_target != null) return row.team_target === "unconfirmed";
  return row.started_by_task == null
    ? leftTeamChat(db, id, taskId)
    : wasTeamChat(db, String(row.started_by_task));
}

/** Already purged before upgrade. Both kinds of bot run inherit the scheduling task.
 * Only a one-task run writes its destination back in checkin.ran. Look up that exact
 * command through its message, so a later switch to fresh tasks cannot inherit a hold. */
function replacedTeamChat(db: DatabaseSync, id: string, taskId: string): boolean {
  const kept = db
    .prepare(
      `SELECT 1 FROM events sent JOIN events ran ON ran.command_id = sent.command_id
       WHERE sent.task_id = ? AND sent.kind = 'message.sent' AND ran.kind = 'checkin.ran'
         AND json_extract(ran.payload_json, '$.run.checkInId') = ?
         AND json_extract(ran.payload_json, '$.fields.taskId') = sent.task_id
         AND json_extract(ran.payload_json, '$.run.turnId') =
             json_extract(sent.payload_json, '$.startsTurn') LIMIT 1`,
    )
    .get(taskId, id);
  if (!kept) return false;
  const origin = db.prepare("SELECT started_by_task FROM tasks WHERE id = ?").get(taskId);
  if (origin?.started_by_task != null) return wasTeamChat(db, String(origin.started_by_task));

  // A person's brief has no started_by_task. Its creation or an earlier run (even
  // a missed one) can still tie this same routine to a team chat.
  return (
    db
      .prepare(
        `SELECT 1 FROM events e JOIN receipts r
           ON json_extract(r.made_json, '$[0]') = coalesce(
             json_extract(e.payload_json, '$.checkIn.taskId'),
             json_extract(e.payload_json, '$.run.taskId'))
         WHERE e.task_id IS NULL AND e.kind IN ('checkin.created', 'checkin.ran')
           AND coalesce(json_extract(e.payload_json, '$.checkIn.id'),
                        json_extract(e.payload_json, '$.run.checkInId')) = :id
           AND r.kind = 'botTeam.chat' AND r.status = 'accepted'
         UNION ALL
         SELECT 1 FROM receipts r CROSS JOIN messages m
         WHERE r.kind = 'botTeam.chat' AND r.status = 'accepted'
           AND m.task_id = json_extract(r.made_json, '$[0]') AND m.check_in_id = :id
         LIMIT 1`,
      )
      .get({ id }) !== undefined
  );
}

const FIRED = `'${REPORT_ID_PREFIX}checkin:' || check_in_runs.check_in_id || ':'`;
/**
 * Whether a person's Run now started the run: it was due as it was sent, and the scheduler's last
 * decision up to then (`fireCommandId`) made another run or none, by the ids on its receipt. The two
 * can come at one instant. Receipts are never pruned.
 */
export const BY_HAND = `(check_in_runs.slot = check_in_runs.fired_at AND coalesce((
  SELECT NOT EXISTS (SELECT 1 FROM json_each(receipts.made_json) WHERE value = check_in_runs.id)
  FROM receipts
  WHERE command_id > ${FIRED} AND command_id <= ${FIRED} || check_in_runs.slot
    AND kind = 'checkin.fire'
  ORDER BY command_id DESC LIMIT 1), 1))`;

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
  const whole = wholeCheckIn(db);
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
    ...routineFileView(db),
    teamDestination: (taskId) =>
      one(
        (row) => (row.removed_at === null && row.matches === 1 ? String(row.destination) : null),
        "SELECT * FROM team_routine_chats WHERE task_id = ?",
        taskId,
      ),
    teamChatRevision(taskId, teamId) {
      const row = db
        .prepare(
          `SELECT t.revision FROM bot_team_chats c JOIN bot_teams t ON c.team_id = t.id
           WHERE c.task_id = ? AND t.id = ? AND t.removed_at IS NULL`,
        )
        .get(taskId, teamId);
      return row && Number(row.revision);
    },
    destinationNow: (taskId) =>
      one(
        (row) => String(row.destination),
        "SELECT destination FROM team_routine_chats WHERE task_id = ?",
        taskId,
      ),
    confirmableTeam: (id) =>
      one(
        (row) => ({ taskId: String(row.task_id), revision: Number(row.revision) }),
        `SELECT i.task_id, t.revision FROM check_ins i JOIN bot_team_chats c ON c.task_id = i.task_id
         JOIN bot_teams t ON t.id = c.team_id AND t.removed_at IS NULL
         WHERE i.id = ? AND i.team_target = 'unconfirmed' AND i.enabled = 0 AND i.removed_at IS NULL
           AND ((i.team_hold = 'team-lost' AND i.paused_reason IS NULL)
             OR (i.team_hold IS NULL AND i.paused_reason = 'person'))
           AND i.team_confirm_chat = json_array(c.task_id, c.team_id)`,
        id,
      ),
    scheduledTeam(id, taskId) {
      const row = db
        .prepare("SELECT team_target, task_id, started_by_task FROM check_ins WHERE id = ?")
        .get(id);
      if (row?.team_target != null) return String(row.team_target);
      if (taskId === undefined) return undefined;
      if (wasTeamChat(db, taskId)) return "unconfirmed";
      if (!row && readMeta(db, REPLACEMENT + id) === taskId) return "unconfirmed";
      if (readMeta(db, FIRST_TASK + id) !== undefined) return undefined;
      const replaced = row
        ? keptReplacement(db, id, row, taskId)
        : replacedTeamChat(db, id, taskId);
      return replaced ? "unconfirmed" : undefined;
    },
    teamRemovedAt: (taskId) =>
      one(
        (row) => Number(row.removed_at),
        "SELECT removed_at FROM team_routine_chats WHERE task_id = ? AND removed_at IS NOT NULL",
        taskId,
      ),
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
    checkIn: (id) => one(whole, "SELECT * FROM check_ins WHERE id = ? AND removed_at IS NULL", id),
    removedCheckIn: (id) =>
      one(whole, "SELECT * FROM check_ins WHERE id = ? AND removed_at IS NOT NULL", id),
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
      one(whole, "SELECT * FROM check_ins WHERE source_id = ? AND removed_at IS NULL", sourceId),
    lastSentRun: latest("status = 'sent'"),
    lastPlannedRun: latest(`status = 'sent' AND NOT ${BY_HAND}`),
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
        whole,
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
             WHERE bot_id = ? AND made_by = 'bot' AND removed_at IS NULL
               AND NOT (enabled = 0 AND EXISTS (SELECT 1 FROM check_in_runs
                 WHERE check_in_id = check_ins.id
                   AND slot = json_extract(check_ins.schedule_json, '$.at')))`,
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

/** Whether it is a one-time check-in whose time came: it is off for good, and nobody paused it. */
export const isOver = (
  state: CheckInView,
  { id, enabled, schedule }: Pick<CheckIn, "id" | "enabled" | "schedule">,
): boolean => !enabled && schedule.kind === "once" && state.ranAt(id, schedule.at);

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

/** Once Undo expires, keep the source with the local bot that lost the routine until
 * that landing either arrives or gives up its source. */
const purgedOnLanding = (botId: string) => `purged-landing-routine:${botId}:`;

export function endRoutineLanding(db: DatabaseSync, botId: string, abandonedSource?: string): void {
  const prefix = purgedOnLanding(botId);
  if (abandonedSource !== undefined) {
    // A previous, completed move can have exactly the same source. A deletion without
    // a row or a purge record tying it to this copy must stand.
    db.prepare(
      `DELETE FROM removed_check_in_sources WHERE instr(source_id, ?) = 1 AND source_id IN (
         SELECT source_id FROM check_ins WHERE bot_id = ? AND removed_at IS NOT NULL
         UNION ALL SELECT value FROM meta WHERE instr(key, ?) = 1
       )`,
    ).run(`${abandonedSource}:routine:`, botId, prefix);
  }
  db.prepare("DELETE FROM meta WHERE instr(key, ?) = 1").run(prefix);
}

/**
 * What a bot's change does to its check-ins, inside the change's transaction, at `at`. Removed,
 * the ones on are turned off with no next run; restored, those come back with their next run
 * from `at` (a `once` whose time has gone stays off, and the app says nothing is scheduled); put
 * back later, they stay paused until a person turns them on; purged, they and their runs are deleted.
 */
export function botChanged(
  db: DatabaseSync,
  botId: string,
  change: "removed" | "restored" | "put-back" | "purged",
  at: number,
): void {
  if (change === "removed") {
    db.prepare(
      `UPDATE check_ins SET enabled = 0, paused_reason = 'bot-removed', next_run_at = NULL
       WHERE bot_id = ? AND enabled = 1 AND removed_at IS NULL`,
    ).run(botId);
  } else if (change === "put-back") {
    db.prepare(
      `UPDATE check_ins SET paused_reason = 'person'
       WHERE bot_id = ? AND paused_reason = 'bot-removed'`,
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
      forgetFiles(db, String(id));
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
  teamHold: { column: "team_hold" },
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

function decideSlot(db: DatabaseSync, event: StoredEvent, slot: number, runId?: string): void {
  const id = fireCommandId(idOf(event), slot);
  if (id === event.commandId) return;
  // BY_HAND reads the latest decision for this slot, including a catch-up exactly on time.
  const kind = runId === undefined ? "checkin.skip" : "checkin.fire";
  db.prepare(
    `INSERT INTO receipts (command_id, kind, accepted_at, result_sequence, status, made_json)
     VALUES (?, ?, ?, ?, 'accepted', ?) ON CONFLICT (command_id) DO NOTHING`,
  ).run(
    id,
    kind,
    event.occurredAt,
    event.sequence,
    JSON.stringify(runId === undefined ? [] : [runId]),
  );
}

function setFields(db: DatabaseSync, event: StoredEvent, fields: Payload): void {
  const checkInId = idOf(event);
  if ("skipAt" in fields) {
    // When the exception leaves the schedule, a clock rollback must still find its slot decided.
    // Undo and rescheduling before the slot leave it available.
    const skipped = db
      .prepare("SELECT skip_at FROM check_ins WHERE id = ?")
      .get(checkInId)?.skip_at;
    if (typeof skipped === "number" && skipped <= event.occurredAt) decideSlot(db, event, skipped);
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
    keepFiles(db, made.id, event.payload, event.occurredAt);
    if (made.target === "one-task" && made.taskId != null) {
      db.prepare(
        `UPDATE check_ins SET team_target = (
           SELECT destination FROM team_routine_chats WHERE task_id = ?
         ) WHERE id = ?`,
      ).run(made.taskId, made.id);
    }
    passGoogleRead(db, made.startedByTask, made.id);
  },
  "checkin.changed"(db, event) {
    const fields = event.payload.fields as Payload;
    if (event.payload.teamConfirmed === true) {
      // The decision checked this destination in the same transaction. Keep the
      // roster, roles and goal out of the event sent to clients.
      db.prepare(`UPDATE check_ins SET team_confirm_chat = NULL, team_target = (
        SELECT destination FROM team_routine_chats WHERE task_id = check_ins.task_id
      ) WHERE id = ?`).run(idOf(event));
    }
    setFields(db, event, fields);
    keepFiles(db, idOf(event), event.payload, event.occurredAt);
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
    const row = db
      .prepare(
        `SELECT team_target, task_id, started_by_task, bot_id, source_id FROM check_ins
         WHERE id = ? AND removed_at IS NOT NULL`,
      )
      .get(id);
    if (typeof row?.source_id === "string") {
      const botId = String(row.bot_id);
      const source = db
        .prepare("SELECT source FROM bots WHERE id = ? AND arrived IS NOT 1")
        .get(botId)?.source;
      if (typeof source === "string" && row.source_id.startsWith(`${source}:routine:`))
        writeMeta(db, purgedOnLanding(botId) + id, row.source_id);
    }
    if (row?.task_id != null) {
      const taskId = String(row.task_id);
      if (
        keptReplacement(db, id, row, taskId) &&
        !wasTeamChat(db, taskId) &&
        (row.team_target === "unconfirmed" || readMeta(db, FIRST_TASK + id) === undefined)
      )
        writeMeta(db, REPLACEMENT + id, taskId);
    }
    db.prepare("DELETE FROM check_in_runs WHERE check_in_id = ?").run(id);
    db.prepare("DELETE FROM check_ins WHERE id = ? AND removed_at IS NOT NULL").run(id);
    forgetCount(db, id);
    forgetFiles(db, id);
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
    keepFiles(db, run.checkInId, event.payload, event.occurredAt);
    const last = { lastRunAt: event.occurredAt, lastStatus: run.status, lastError: run.reason };
    const fields = event.payload.fields as Payload;
    // A bot can schedule fresh tasks from a team chat. If the person later switches to
    // one task, its first saved destination inherits the scheduling chat as its origin.
    // Keep proof of how the routine first got its destination, even after purge.
    if (run.taskId !== null && fields.taskId === run.taskId) {
      const first = db
        .prepare(
          `SELECT started_by_task FROM check_ins WHERE id = ? AND target = 'one-task'
         AND task_id IS NULL AND team_target IS NULL AND made_by = 'bot'`,
        )
        .get(run.checkInId);
      if (first?.started_by_task != null && wasTeamChat(db, String(first.started_by_task)))
        writeMeta(db, FIRST_TASK + run.checkInId, run.taskId);
    }
    // A late cron tick has a receipt for the original due time, even when it ran a later slot.
    if ("nextRunAt" in fields) decideSlot(db, event, run.slot, run.id);
    setFields(db, event, { ...last, ...fields });
  },
};
