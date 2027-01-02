// Routines: the gateway's scheduled jobs (`cron.*`), all read at
// `operator.read` (automation.md sections 3 to 8). The routine list in
// `ClawtrateState.routines` comes from `cron.list` and the
// `cron` event. A routine's runs, a run's conversation and the calendar's past
// runs are read when a screen asks and returned to it, never kept here.
//
// Changing them (sections 9 and 10) needs `operator.admin`: every write checks
// it here, just before it is sent, whatever asked for it. An update checks the
// acknowledged revision and writes only what the person changed from the original.
//
// What the gateway returns was read on a development gateway (2026.10.6) and
// is recorded in docs/decisions.md, "Routines: what the gateway returns" and
// "Routines: changing them".

import { cutText } from "./bounds.ts";
import { asRecord, type RawRecord } from "./mapping.ts";
import type { TranscriptItem, WeekLimitRefused } from "./types.ts";

/** Routines kept from `cron.list`; past it they are counted in `omitted`. */
export const MAX_ROUTINES = 200;
/** A routine's instruction or reminder text as kept and shown. */
export const MAX_ROUTINE_TEXT_CHARS = 4_096;
/**
 * The engine's own limit on a routine's instruction, in UTF-8 bytes (its `CHECKIN_TEXT_MAX_BYTES`).
 * A text within it has at most as many characters, so it also bounds the text as characters.
 */
export const MAX_ENGINE_ROUTINE_TEXT_BYTES = 64 * 1024;
/** Runs read for a routine's page at a time, newest first; older ones are read on request (F-355). */
export const MAX_ROUTINE_RUNS = 20;
/** Runs a routine's page shows across the pages read; past it no older page is offered. */
export const MAX_SHOWN_RUNS = 1_000;
/** Past runs across routines read for the calendar's dates; past it the read says it is partial. */
export const MAX_CALENDAR_RUNS = 1_000;
/** A run's summary or error as shown. */
export const MAX_ROUTINE_RUN_TEXT_CHARS = 2_048;

/**
 * What a brief may read, all of it from the engine's own record: `overnight`, the bots' work since
 * the last brief; `questions`, questions bots asked that wait on the person; `routines`, routines
 * due; `tasks`, tasks that need the person (waiting on an approval, or whose latest run failed).
 */
export const BRIEF_READS = ["overnight", "questions", "routines", "tasks"] as const;
export type BriefRead = { kind: (typeof BRIEF_READS)[number] };
/** Where a brief goes: always its bot's chat, the routine's task; with `phone`, a notification too. */
export type BriefDelivery = { chat: true; phone: boolean };
/**
 * Why an engine skipped a run (`lastStatus: "skipped"`): `missed`, nothing ran it when it
 * was due; `busy`, its last run hadn't finished; `too-soon`, a bot's own routine ran too recently;
 * `no-subscription`, its bot has no subscription chosen on this machine; `away`, the machine its
 * bot works on wasn't connected; `run-limit`, its bot had used its runs for the day;
 * `week-limit`, its bot had used its tokens for the week; `plan-out`, the plan its bot runs on was
 * used up.
 */
export const ROUTINE_SKIPS = [
  "missed",
  "busy",
  "too-soon",
  "no-subscription",
  "away",
  "run-limit",
  "week-limit",
  "plan-out",
] as const;
export type RoutineSkip = (typeof ROUTINE_SKIPS)[number];
/** Why nothing ran a routine when it was due, where the engine knows: `closed`, Clawtrate was. */
export const MISSED_WHYS = ["asleep", "closed"] as const;
export type MissedWhy = (typeof MISSED_WHYS)[number];
/**
 * What a run on the engine that hasn't begun waits for: `work`, its chat's earlier work to end;
 * `answer` and `approval`, what that work asks the person for; `place`, one of the chats that work
 * at once; `start`, only to be started.
 */
export const RUN_WAITS = ["work", "answer", "approval", "place", "start"] as const;
export type RunWait = (typeof RUN_WAITS)[number];
/**
 * Why an engine's last run of a routine failed (`lastStatus: "error"`): `not-started`, the engine
 * could not start it (its bot wasn't ready, its agent can't run here), its reason the engine's own
 * sentence; any other, how the turn it started failed, as the engine names the turn's failure.
 */
export const ROUTINE_FAILURES = [
  "busy",
  "not-started",
  "usage-limit",
  "not-found",
  "not-signed-in",
  "process-ended",
  "engine-restarted",
  "model-refused",
  "home-changed",
  "auth-required",
  "choice-needed",
  "machine-away",
  "other",
] as const;
export type RoutineFailure = (typeof ROUTINE_FAILURES)[number];

/** Files one routine keeps, at most (the engine's `MAX_MESSAGE_FILES`). */
export const MAX_ROUTINE_FILES = 10;

/** A file an engine's routine keeps and gives to each of its runs, by the id of those exact bytes. */
export type RoutineFile = {
  id: string;
  name: string;
  type: string;
  size: number;
  /** Its bytes are gone: the routine doesn't run until it is chosen again or removed. */
  lost?: true;
  /** The file it was copied from, as the save named it. */
  from?: string;
};

/** A file of a chat a routine could be given. */
export type RoutineChatFile = Omit<RoutineFile, "lost" | "from"> & {
  /** When it came into the chat. */
  at: number;
  by: "person" | "bot";
};

/**
 * The files of a chat an instruction names: `uses`, each the only one of its name, and `choose`, the
 * files of one name that differ, which only the person can tell apart. `more` counts what is past the
 * most the engine lists: names, and older files of one name. `held`: those of these files and the ones
 * asked about that the bot can't run with on what it runs on now, and `why`, in the engine's words.
 */
export type RoutineFilesNamed = {
  uses: RoutineChatFile[];
  choose: { name: string; files: RoutineChatFile[]; more?: number }[];
  more?: number;
  held?: { why: string; files: string[] };
};

export type RoutineSchedule = {
  kind: "cron" | "every" | "at" | "other";
  /** `cron`: the expression as written. */
  expr: string | null;
  /** `cron` and `at`: the IANA zone, or null for the gateway's own (cron) or UTC (at). */
  tz: string | null;
  everyMs: number | null;
  /**
   * `every`: the phase the gateway anchored the job at (it writes one for every
   * new job), and `cron`: a stagger. Kept so a recovery copy runs as the
   * original did; the form writes neither, and a patch of the schedule drops
   * them again.
   */
  anchorMs?: number | null;
  staggerMs?: number | null;
  /** `at`: the ISO time as written. */
  at: string | null;
  /** `other`: the gateway's kind (`on-exit`, `stream`, …). */
  name: string | null;
};

export const isRoutineRunGuard = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);

/** Only an explicit review can return a guard. It never belongs to a listed routine. */
export type RoutineDetail = RoutineWhole & { runGuard?: string };

export type Routine = {
  /** Last change recorded by the engine, for Undo. */
  change?: string;
  id: string;
  botId: string;
  name: string;
  enabled: boolean;
  schedule: RoutineSchedule;
  /** `agentTurn` runs a bot; `systemEvent` posts a reminder in the main conversation. */
  payload: "agentTurn" | "systemEvent" | "other";
  /** The instruction (`payload.message`) or the reminder (`payload.text`), cut to its bound. */
  text: string;
  /** `text` was cut: the editor must not write it back. */
  textCut: boolean;
  /** The creation form can reproduce the job's payload, conditions and delivery. */
  canRecreate?: boolean;
  /** `isolated`: a conversation of its own each run; `main`: the bot's main conversation. */
  target: "isolated" | "main" | "other";
  /** The bound conversation of a current or named target, as the gateway recorded it. */
  sharedSessionKey?: string;
  delivery: "none" | "announce" | "webhook" | "other";
  deliveryChannel: string | null;
  nextRunAt: number | null;
  skipAt?: number;
  skipAction?: "skip" | "undo";
  lastRunAt: number | null;
  /**
   * When the last run ended: its start plus its duration, when the gateway gives both. On the
   * engine, when the turn it started ended; absent where the engine doesn't say.
   */
  lastEndedAt?: number | null;
  lastStatus: "ok" | "error" | "skipped" | null;
  /** On the engine, when its last run was skipped: why. Absent elsewhere and on a gateway. */
  lastSkip?: RoutineSkip;
  /** With `missed`: why nothing ran it, where the engine knows. */
  lastMissed?: MissedWhy;
  /**
   * On the engine: one-time, its time came at its bot's weekly limit, or its daily run limit
   * (`run-limit`), and it hasn't run since. It is off and stays, and Run now runs it.
   */
  notRun?: "week-limit" | "run-limit";
  /** On the engine, when its last run failed: why, by kind. Absent elsewhere and on a gateway. */
  lastFailure?: RoutineFailure;
  /**
   * On the engine, for a last run missed or not started: when it was due (its slot), where
   * `lastRunAt` is when the engine recorded it, after it was running again. Absent elsewhere.
   */
  lastDueAt?: number;
  lastError: string | null;
  /**
   * On the engine: how the turn its last run started went, while that turn is kept. A failed one is
   * `lastStatus: "error"` with the engine's sentence. `no-brief`: a brief's finished with none posted.
   * `time-limit`: the time limit stopped it.
   */
  lastTurn?: "running" | "done" | "no-brief" | "stopped" | "time-limit";
  /** On the engine, while that turn hasn't begun: the other computer it was sent for. */
  waitsFor?: string;
  /** On the engine, while that turn hasn't begun: what it waits for, and its chat's title. */
  waitsOn?: RunWait;
  waitsIn?: string;
  /** With them, when it was due, for one the schedule started; and that turn's id. */
  waitsDue?: number;
  waitsTurn?: string;
  /**
   * On the engine, how many starts and ends the turns of its runs still have ahead; none when no run
   * is under way. Another number means one of them began or ended, not only its last.
   */
  runsToCome?: number;
  /** The chat waiting for an answer, including a helper's, even across later skipped runs. */
  waitingSessionKey?: string;
  /** The chat belongs to a helper. Never open it as the routine's own bot. */
  waitingOnHelper?: true;
  /** On the engine: its own bot made it, with its tool. */
  madeBy?: "bot";
  /**
   * On the engine, why it is paused, where that isn't the person's own pause. `imported`: it came
   * over with its bot, until the person turns it on. Read only: `team`, the bot team or the chat it
   * was made for changed; `team-lost`, that chat is gone or couldn't be confirmed.
   */
  pausedReason?: "imported" | "team" | "team-lost";
  /** The person paused it and the engine still needs to check the original team. */
  unconfirmedTeam?: true;
  /** On the engine: brought over from OpenClaw or Hermes, which the app may name. */
  importedFrom?: "openclaw" | "hermes";
  /** On the engine: it came with its bot from another computer. */
  movedHere?: true;
  /**
   * On an engine that keeps briefs: `brief`, a routine whose runs write the person a brief in its
   * bot's chat. Absent on every other routine, as are `reads` and `deliver`.
   */
  purpose?: "brief";
  /** A brief's: what it may read, each kind once. */
  reads?: BriefRead[];
  /** A brief's: where it goes. */
  deliver?: BriefDelivery;
  /**
   * On an engine that keeps them: the ids of the files each run is given, and how many of those are
   * gone; absent for none. Their names are read for one routine at a time (`RoutineWhole`).
   */
  fileIds?: string[];
  lostFiles?: number;
  /**
   * The files themselves: in one routine's read, and in the state only of an app that doesn't read
   * them as a routine opens, such as the iPhone's, which then has no `fileIds`.
   */
  files?: RoutineFile[];
  /**
   * On an engine several people share, its words are another person's: they can't be changed here,
   * nor the routine run now.
   */
  cantReword?: true;
  /** Whose it is, with `cantReword`; absent on a device that isn't marked as anyone's. */
  whose?: { name?: string; owner?: true };
  /** Set from `started` until `finished` (`state.runningAtMs`). */
  runningAt: number | null;
  deleteAfterRun: boolean;
  /** A condition script or pacing: when it runs is the gateway's to decide. */
  gated: boolean;
  updatedAt: number | null;
};

/** A routine as one read gives it, with the files it keeps. */
export type RoutineWhole = Routine;

/** The routine with these files, in order, and what the state holds of them. */
export function withRoutineFiles(
  routine: RoutineWhole,
  files: RoutineFile[] | undefined,
): RoutineWhole {
  const { files: _files, fileIds: _ids, lostFiles: _lost, ...bare } = routine;
  if (files === undefined || files.length === 0) return bare;
  const lost = files.filter((file) => file.lost).length;
  return {
    ...{ ...bare, files, fileIds: files.map((file) => file.id) },
    ...(lost > 0 && { lostFiles: lost }),
  };
}

/** The routine as the Mac's state holds it: its files left out, their ids kept. */
export function withoutRoutineFiles({ files: _, ...routine }: RoutineWhole): Routine {
  return routine;
}

export type RoutinesState = {
  status: "idle" | "loading" | "loaded" | "error";
  error: string | null;
  /** `cron.status.enabled`: false when the gateway's scheduler is off; null before it is read. */
  schedulerOn: boolean | null;
  routines: Routine[];
  /** Routines past `MAX_ROUTINES` the gateway listed (heartbeat jobs among those not read); the list says so. */
  omitted: number;
  /** Changes with each event, even about a routine outside the retained list, and each read published. */
  revision: number;
  /**
   * The last routine the `removed` event took away: `ranOnce` only when the
   * gateway's `finished` came just before with a snapshot of the one-shot
   * consumed (succeeded, no next run left), as the gateway sends them when a
   * one-shot removes itself.
   */
  removed: { id: string; ranOnce: boolean; runAt: number | null } | null;
  /**
   * The connection the list was read on. A row's Pause, Run now and Delete send
   * it back, and are refused once another connection has begun: the row's id
   * may name another gateway's routine there.
   */
  listedOn: number;
};

export const initialRoutinesState: RoutinesState = {
  status: "idle",
  error: null,
  schedulerOn: null,
  routines: [],
  omitted: 0,
  revision: 0,
  removed: null,
  listedOn: 0,
};

export type RoutineRun = {
  /** The local subscription the engine says could not sign in. */
  signIn?: string;
  jobId: string;
  runId: string | null;
  runAt: number;
  /** On the engine: when it was due, which a run decided late (`runAt`) can be a day before. */
  dueAt?: number;
  status: "ok" | "error" | "skipped" | "other";
  /** On the engine, for a skipped run: why. */
  skip?: RoutineSkip;
  /** On the engine, for a missed run (`skip`): why, where it knows. */
  missed?: MissedWhy;
  /** On the engine: its computer disconnected first, so how it went isn't known; `error` says so. */
  cutOff?: true;
  /** On the engine: how the turn it started failed. None for one the engine didn't start. */
  failure?: RoutineFailure;
  /** Beside `failure`: what the turn's card has as `RunError.detail`. */
  failureDetail?: string;
  /** The model the agent refused, when the engine recorded it. */
  failureChoice?: string;
  /**
   * Beside `failure`: whether it failed on another computer than the engine's, and which where this
   * person is told. Neither from an engine before it said so.
   */
  elsewhere?: boolean;
  ranOn?: string;
  completion: "succeeded" | "failed" | "unknown" | null;
  error: string | null;
  summary: string | null;
  durationMs: number | null;
  model: string | null;
  provider: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  /** The session the gateway used for this run, when it reports one. */
  sessionKey: string | null;
  /** Run now started it, or tried to: the engine says so, or the id a gateway gave it (`isManualRunId`). */
  manual: boolean;
  /**
   * On the engine: how the turn this run started went, while that turn is kept. A failed one is
   * `status: "error"` with the engine's sentence. `no-brief`: a brief's finished with none posted.
   * `time-limit`: the time limit stopped it.
   */
  turn?: "running" | "done" | "no-brief" | "stopped" | "time-limit";
  waiting?: true;
  /** The helper's chat when it holds the decision. The run's own conversation stays in sessionKey. */
  waitingSessionKey?: string;
  /** On the engine, while that turn hasn't begun: the other computer it was sent for. */
  waitsFor?: string;
  /** On the engine, while that turn hasn't begun: what it waits for, and its chat's title. */
  waitsOn?: RunWait;
  waitsIn?: string;
  /** With them, when it was due, for one the schedule started. */
  waitsDue?: number;
  /** On the engine, that turn's id, which its run in the task goes by. */
  turnId?: string;
};

const CRON_REQUEST_RUN_ID =
  /^cron-request\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A run someone started with `cron.run` (Run now, another client, a bot's cron tool) or a plugin
 * asked for, by the id the gateway gave it, which no caller chooses. OpenClaw 2026.10.6 gives such
 * a run `manual:<job>:<ms>:<n>`; 2026.11.10 gives it `cron-request.<uuid>`. A scheduled run has no
 * id on 2026.10.6 and one beginning `cron:` on 2026.11.10, as does a run 2026.11.10 starts when a
 * watched process exits (`cron:<job>:<ms>:cron-request.<uuid>`); an event's run is `event:<hash>`.
 */
function isManualRunId(runId: string | null): boolean {
  return runId !== null && (runId.startsWith("manual:") || CRON_REQUEST_RUN_ID.test(runId));
}

/**
 * A run's conversation, as `cron.history` keeps it. `kept` only on positive
 * evidence: the first row is the scheduler's message for this job and this
 * run's session. `none` when the gateway returned none (or refused, as it
 * does for a run it has no transcript of); `too-long` when its first message
 * is further back than Clawtrate reads. A failed read is thrown, not `none`.
 */
export type RunConversation =
  | {
      status: "kept";
      /** The scheduler's message as recorded with this run, never the routine's current instruction. */
      message: string;
      /** The message was longer than `MAX_RUN_MESSAGE_CHARS` and is cut. */
      messageCut: boolean;
      items: TranscriptItem[];
      /** On the engine, only the turn the routine's message started. */
      waiting?: boolean;
      actions?: string[];
      /**
       * On the engine: the run has ended, its reply is here in full and its chat holds nothing
       * newer. Whoever is shown it has read that chat.
       */
      readThrough?: number;
      omitted: number;
    }
  | { status: "none"; reason: "no-session" | "not-kept" | "too-long"; error: string | null };

/** One bot's routines as `cron.list` filtered to it gives them. */
export type BotRoutines = { routines: Routine[]; omitted: number };

/** A routine's runs as shown, and where the gateway's next older page starts, null when it has none. */
export type RoutineRuns = { runs: RoutineRun[]; nextOffset: number | null };

/** A run in History: with its routine's name and bot, as the engine had them when it was read. */
export type RoutineHistoryRun = RoutineRun & { name: string; botId: string };

/** Every routine's runs, or one bot's, newest first, and where the next older page starts. */
export type RoutineHistory = { runs: RoutineHistoryRun[]; nextOffset: number | null };

/**
 * The calendar's recorded runs for its dates, and whether some in them were left unread. `ids` are
 * the routines whose runs were read, which the screen holds against those it shows.
 */
export type CalendarRuns = { runs: RoutineRun[]; partial: boolean; ids: string[] };

const str = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;
const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const cut = (value: string | null, max: number) => (value === null ? null : cutText(value, max));

function parseSchedule(value: unknown): RoutineSchedule {
  const schedule = asRecord(value) ?? {};
  const kind = str(schedule.kind);
  const base = { expr: null, tz: null, everyMs: null, at: null, name: null };
  if (kind === "cron" && str(schedule.expr))
    return {
      ...base,
      kind,
      expr: str(schedule.expr),
      tz: str(schedule.tz),
      ...(num(schedule.staggerMs) !== null ? { staggerMs: num(schedule.staggerMs) } : {}),
    };
  if (kind === "every" && num(schedule.everyMs))
    return {
      ...base,
      kind,
      everyMs: num(schedule.everyMs),
      ...(num(schedule.anchorMs) !== null ? { anchorMs: num(schedule.anchorMs) } : {}),
    };
  if (kind === "at" && str(schedule.at))
    return { ...base, kind, at: str(schedule.at), tz: str(schedule.tz) };
  return { ...base, kind: "other", name: kind ?? "unknown" };
}

function instructionOf(payload: RawRecord): string {
  return (
    str(payload.message) ?? str(payload.text) ?? str(payload.script) ?? str(payload.command) ?? ""
  );
}

/** A `cron.list` job as a routine; null for a check-in job, which is a bot's check-ins, not a routine. */
export function parseRoutine(value: unknown): Routine | null {
  const job = asRecord(value);
  const id = str(job?.id);
  if (!job || !id) return null;
  const payload = asRecord(job.payload) ?? {};
  const payloadKind = str(payload.kind);
  if (payloadKind === "heartbeat") return null;
  const state = asRecord(job.state) ?? {};
  const delivery = asRecord(job.delivery);
  const mode = str(delivery?.mode);
  const last = str(state.lastRunStatus) ?? str(state.lastStatus);
  const target = str(job.sessionTarget);
  const fullText = instructionOf(payload);
  const schedule = parseSchedule(job.schedule);
  const gated = asRecord(job.trigger) !== null || asRecord(job.pacing) !== null;
  const toolsAllow = arr(payload.toolsAllow);
  const text = cutText(fullText, MAX_ROUTINE_TEXT_CHARS);
  const sharedSessionKey =
    target === "current"
      ? str(job.sessionKey)
      : target?.startsWith("session:")
        ? str(target.slice(8))
        : null;
  return {
    id,
    botId: str(job.agentId) ?? str(job.effectiveAgentId) ?? "main",
    name: str(job.name) ?? "Routine",
    enabled: job.enabled !== false,
    schedule,
    payload: payloadKind === "agentTurn" || payloadKind === "systemEvent" ? payloadKind : "other",
    text,
    textCut: text.length < fullText.length,
    canRecreate:
      payloadKind === "agentTurn" &&
      text.length === fullText.length &&
      target === "isolated" &&
      !gated &&
      // A copy is made with `cron.add` and the form's fields alone, so a job
      // carrying anything the form cannot write again (a pause, a wake mode
      // other than now, a one-shot that does not delete itself) is offered no
      // copy that would run differently (F-189). The schedule's anchor and
      // stagger are carried over in the copy itself.
      job.enabled !== false &&
      (job.wakeMode == null || job.wakeMode === "now") &&
      (schedule.kind !== "at" || job.deleteAfterRun !== false) &&
      wireSchedule(schedule) !== null &&
      Object.keys(payload).every(
        (key) => key === "kind" || key === "message" || key === "toolsAllow",
      ) &&
      // The gateway supplies this default when the form leaves toolsAllow out.
      (payload.toolsAllow === undefined || (toolsAllow.length === 1 && toolsAllow[0] === "*")) &&
      (mode === null || mode === "none" || mode === "announce") &&
      Object.keys(delivery ?? {}).every((key) => key === "mode") &&
      job.sessionKey == null &&
      job.failureAlert == null,
    target: target === "isolated" || target === "main" ? target : "other",
    ...(sharedSessionKey ? { sharedSessionKey } : {}),
    // A job without delivery announces: the gateway's default (`mode: "announce"`, observed).
    delivery:
      mode === null
        ? "announce"
        : mode === "none" || mode === "announce" || mode === "webhook"
          ? mode
          : "other",
    deliveryChannel: str(delivery?.channel),
    nextRunAt: num(state.nextRunAtMs),
    lastRunAt: num(state.lastRunAtMs),
    lastEndedAt:
      num(state.lastRunAtMs) !== null && num(state.lastDurationMs) !== null
        ? num(state.lastRunAtMs)! + num(state.lastDurationMs)!
        : null,
    lastStatus: last === "ok" || last === "error" || last === "skipped" ? last : null,
    lastError: cut(str(state.lastError), MAX_ROUTINE_RUN_TEXT_CHARS),
    runningAt: num(state.runningAtMs),
    deleteAfterRun: job.deleteAfterRun === true,
    gated,
    updatedAt: num(job.updatedAtMs),
  };
}

export function parseRun(value: unknown): RoutineRun | null {
  const entry = asRecord(value);
  const jobId = str(entry?.jobId);
  const runAt = num(entry?.runAtMs) ?? num(entry?.ts);
  if (!entry || !jobId || runAt === null) return null;
  const status = str(entry.status);
  const completion = str(entry.completionStatus);
  const usage = asRecord(entry.usage) ?? {};
  const runId = str(entry.runId);
  return {
    jobId,
    runId,
    runAt,
    status: status === "ok" || status === "error" || status === "skipped" ? status : "other",
    completion:
      completion === "succeeded" || completion === "failed" || completion === "unknown"
        ? completion
        : null,
    error: cut(str(entry.error), MAX_ROUTINE_RUN_TEXT_CHARS),
    summary: cut(str(entry.summary), MAX_ROUTINE_RUN_TEXT_CHARS),
    durationMs: num(entry.durationMs),
    model: str(entry.model),
    provider: str(entry.provider),
    inputTokens: num(usage.input_tokens),
    outputTokens: num(usage.output_tokens),
    totalTokens: num(usage.total_tokens),
    sessionKey: str(entry.sessionKey),
    manual: isManualRunId(runId),
  };
}

/**
 * `older`, the page read at `shown.nextOffset`, under the runs shown. A run
 * that finished between the reads moves the gateway's list down, so a run
 * already shown is not repeated; past `MAX_SHOWN_RUNS` no further page is offered.
 */
export function withOlderRuns(shown: RoutineRuns, older: RoutineRuns): RoutineRuns {
  const key = (run: RoutineRun) => JSON.stringify(run.runId ?? run.runAt);
  const seen = new Set(shown.runs.map(key));
  const runs = [...shown.runs, ...older.runs.filter((run) => !seen.has(key(run)))].slice(
    0,
    MAX_SHOWN_RUNS,
  );
  return { runs, nextOffset: runs.length < MAX_SHOWN_RUNS ? older.nextOffset : null };
}

/**
 * A `cron` event's job that is a summary, not the job: OpenClaw 2026.11.10 sends only its
 * identity and run state (`id`, `name`, `agentId`, `enabled`, `updatedAtMs`, `state`), with no
 * schedule or instruction; 2026.10.6 sends the whole job. Told by what the job carries.
 */
export function isJobSummary(value: unknown): boolean {
  const job = asRecord(value);
  return job !== null && (asRecord(job.schedule) === null || asRecord(job.payload) === null);
}

/**
 * What a summary carries, put on the routine already held: its name, whether it is on, when it
 * was changed and its run state. Its schedule, instruction, target and delivery stay as held.
 * `changed`: the event says the job was added or changed, so its definition may differ from the
 * one held until the job is read.
 */
function withSummary(held: Routine, value: unknown, changed: boolean): Routine {
  const job = asRecord(value) ?? {};
  const state = asRecord(job.state);
  const enabled = typeof job.enabled === "boolean" ? job.enabled : held.enabled;
  const runs = state ? parseRoutine({ id: held.id, state }) : null;
  return {
    ...held,
    name: str(job.name) ?? held.name,
    enabled,
    // A paused routine is offered no copy; one turned back on, or added or changed (it may now
    // have a condition the summary doesn't carry), waits for its job to be read.
    canRecreate: held.canRecreate === true && enabled && !changed,
    updatedAt: num(job.updatedAtMs) ?? held.updatedAt,
    ...(runs
      ? {
          nextRunAt: runs.nextRunAt,
          lastRunAt: runs.lastRunAt,
          lastEndedAt: runs.lastEndedAt,
          lastStatus: runs.lastStatus,
          runningAt: runs.runningAt,
          // A summary carries no error: one held is of the run it was held with.
          ...(runs.lastRunAt !== held.lastRunAt ? { lastError: null } : {}),
        }
      : {}),
  };
}

/**
 * One `cron` event applied to the list; the same list when it changes nothing.
 * `started` and `finished` carry their run's `runAtMs`, so one that arrives
 * after a newer run's is told apart: an older finish never clears a newer
 * start or replaces a newer finish, and an older start never replaces the
 * last finished run or a newer start. A `finished` only updates a routine
 * already listed: the gateway also finishes a run whose job was removed while
 * it ran, with the removed job's snapshot. A summary of the job (`isJobSummary`) never replaces
 * a routine and never adds one: it is merged into the routine held, if any.
 */
export function applyCronEvent(routines: Routine[], payload: RawRecord): Routine[] {
  const jobId = str(payload.jobId);
  const action = str(payload.action);
  if (!jobId) return routines;
  if (action === "removed") return routines.filter((each) => each.id !== jobId);
  const at = routines.findIndex((each) => each.id === jobId);
  const current = at >= 0 ? routines[at]! : null;
  const summary = isJobSummary(payload.job);
  const fromJob = summary ? null : parseRoutine(payload.job);
  if (asRecord(payload.job) && !summary && !fromJob) return routines;
  let next =
    fromJob ??
    (current && summary
      ? withSummary(current, payload.job, action === "added" || action === "updated")
      : current);
  if (!next) return routines;
  const runAt = num(payload.runAtMs);
  if (action === "started") {
    if (runAt !== null && current?.lastRunAt != null && runAt <= current.lastRunAt) return routines;
    if (runAt !== null && current?.runningAt != null && runAt < current.runningAt) return routines;
    next = { ...next, runningAt: runAt ?? next.runningAt };
  }
  if (action === "finished") {
    if (!current) return routines;
    if (runAt !== null && current.runningAt !== null && runAt < current.runningAt) return routines;
    if (runAt !== null && current.lastRunAt !== null && runAt < current.lastRunAt) return routines;
    if (!fromJob) {
      const status = str(payload.status);
      const duration = num(payload.durationMs);
      next = {
        ...next,
        lastRunAt: runAt ?? next.lastRunAt,
        lastEndedAt: runAt !== null && duration !== null ? runAt + duration : null,
        lastStatus: status === "ok" || status === "error" || status === "skipped" ? status : null,
        lastError: cut(str(payload.error), MAX_ROUTINE_RUN_TEXT_CHARS),
        nextRunAt: Object.hasOwn(payload, "nextRunAtMs")
          ? num(payload.nextRunAtMs)
          : next.nextRunAt,
      };
    }
    next = { ...next, runningAt: null };
  }
  if (at < 0) return routines.length < MAX_ROUTINES ? [...routines, next] : routines;
  return routines.map((each, index) => (index === at ? next : each));
}

/** What the editor writes, and what it compares with a fresh read before writing. */
export type RoutineFields = {
  name: string;
  /** The instruction (`agentTurn`) or the reminder (`systemEvent`); never written for another payload. */
  text: string;
  /** Written as `cron`, `every` or `at` (an ISO time with its offset); `other` is never written. */
  schedule: RoutineSchedule;
  target: Routine["target"];
  delivery: Routine["delivery"];
  /**
   * The files it keeps, in order; absent for none. In an edit, absent leaves the ones it has, as from
   * an editor that doesn't show them.
   */
  files?: RoutineFile[];
  /** With no `files`: the ids of those it has, where they weren't read. Never the same as none. */
  fileIds?: string[];
};

export type NewRoutine = RoutineFields & { botId: string };

/**
 * A brief routine to make (`createBriefRoutine`): its bot, name, message, schedule (its days, time
 * and time zone, a `cron` with its zone), where its runs go, what it reads and where it delivers.
 */
export type NewBriefRoutine = Omit<NewRoutine, "delivery"> & {
  reads: BriefRead[];
  deliver: BriefDelivery;
  /**
   * The bot's own task its briefs go to ("This chat"), for a routine whose runs stay in one task;
   * absent, its first run makes one. Sent only to an engine that takes it (`briefRoutines`).
   */
  taskId?: string;
};

/**
 * A press on the card of a brief a bot proposed (`brief-proposed`), sent with the routine write it
 * makes: the proposal's message and id, and the days (0 Sunday to 6 Saturday), time (HH:MM) and
 * zone the card showed. The engine keeps them on the card's line as its receipt, once, in the same
 * write, only when that write leaves the routine so.
 */
export type ProposalPress = {
  messageId: string;
  proposalId: string;
  days: number[];
  time: string;
  timeZone: string;
};

/**
 * What an edit of a brief routine writes (`updateBriefRoutine`): only the fields given, each as
 * given; the engine keeps the rest. A routine's bot is never changed by an edit.
 */
export type BriefRoutineEdit = Partial<
  Pick<NewBriefRoutine, "name" | "text" | "schedule" | "reads" | "deliver">
>;
/**
 * What an edit is held to. `change`: the version shown (`Routine.change`). On an engine that keeps
 * guards, a write goes only while it is still the routine's last change; never filled in with a
 * newer one.
 */
export type RoutineRevision = RoutineFields & { updatedAt: number | null; change?: string };

/** How a write ended. Only `saved` says the gateway shows the change. */
export type RoutineWrite =
  /**
   * The change this write made, as its Undo must name it, or null if it changed nothing.
   * Absent on a gateway or an engine without the corresponding guard.
   */
  | { status: "saved"; routine: RoutineWhole; change?: string | null }
  /**
   * Nothing was sent: this connection has no admin access, no connection, no
   * confirmed gateway identity yet, or the viewer that asked has gone away.
   */
  | { status: "not-sent"; reason: "admin" | "offline" | "gateway" | "changed" }
  | { status: "refused"; error: string; existingBrief?: Routine }
  /** Sent, with no answer that settles it: it may or may not have landed. */
  | { status: "unknown"; error: string }
  /**
   * It was changed elsewhere since the editor opened: nothing was written, or, where `current` is
   * newer than this write, it changed again after it.
   */
  | { status: "conflict"; current: RoutineWhole }
  | { status: "deleted" };

/** What a read shows of a save whose answer never came. Reads only. */
export type RoutineSaveCheck =
  /** No routine from this draft, or the edited routine is gone. */
  | { status: "missing" }
  /** It reads as the save would leave it: maybe this save, maybe the same change made elsewhere. */
  | { status: "matches"; routine: RoutineWhole }
  /** It reads as it did before the save, which may not have been applied yet. */
  | { status: "unchanged" }
  /** Neither: something else changed it. */
  | { status: "changed"; routine: RoutineWhole };

/** A save in doubt as it was sent: a create's fields, or an edit as `update` was given it. */
export type SentRoutine =
  | { input: RoutineFields }
  | { original: RoutineFields; edit: RoutineFields; expected: RoutineFields };

/**
 * The whole job against what the save would leave and, for an edit, what it
 * was held to. `text` is the job's whole instruction: a routine's own is cut
 * for display, so an instruction the save wrote is compared in full, and one
 * it left alone as both sides show it.
 */
export function savedAs(routine: RoutineWhole, text: string, sent: SentRoutine): RoutineSaveCheck {
  let wrote = "input" in sent ? sent.input : sent.expected;
  let wholeText = true;
  if (!("input" in sent)) {
    // As `update` writes it: the target is never changed, only fields edited from the original.
    const fields = { ...withFilesOf(sent.original, sent.edit), target: sent.original.target };
    const written = changedFields(sent.original, fields);
    wrote = { ...wrote, ...Object.fromEntries(written.map((key) => [key, fields[key]])) };
    wholeText = written.includes("text");
  }
  const actual = wholeText ? { ...fieldsOf(routine), text } : fieldsOf(routine);
  if (changedFields(wrote, actual).length === 0) return { status: "matches", routine };
  if (!("input" in sent) && changedFields(sent.expected, actual).length === 0)
    return { status: "unchanged" };
  return { status: "changed", routine };
}

/** A routine whose last `runs` runs nobody opened, and its last change then (`Routine.change`). */
export type UnreadRoutine = { id: string; change?: string; runs: number };

/** What isn't as it was when a team routine was scheduled, with the bot it is about. */
export type RoutineTeamChange =
  | { kind: "removed" | "goal" | "route" }
  | { kind: "lead" | "joined" | "left" | "job"; botId: string };

/** What the engine says now of a routine it holds for its bot team's chat (`readRoutineTeam`). */
export type RoutineTeamCheck =
  /** An engine from before it could say. */
  | { status: "unsupported" }
  /** It isn't held any more. */
  | { status: "not-held" }
  | {
      status: "read";
      /** What keeps it from running, in the engine's words; null once its chat can be used again. */
      hold: { kind: "team" | "team-lost"; reason: string } | null;
      changes: RoutineTeamChange[];
      /** Only for a proven original chat this person may confirm now. */
      confirmation?: { proof: string; chat: string; lead: string };
      /** The very chat it was scheduled in, while that is known and there. */
      chat: { key: string; botId: string; settled: boolean; mayReopen: boolean } | null;
      /** When Resume would run it next, or why this person's Resume is refused. */
      resume: { at: number } | { refused: string };
      /** Run now would start a run. */
      mayRun: boolean;
    };

/** How keeping one on ended (`keepRoutine`). */
export type RoutineKeep =
  | { status: "kept" }
  | { status: "not-sent"; reason: "admin" | "offline" | "gateway" | "changed" }
  | { status: "refused"; error: string }
  | { status: "unknown"; error: string };

export type RoutineRunNow =
  /**
   * A retry can confirm a run that already finished before this press. `runId`: the run this press
   * made, or null where the engine's answer doesn't say. `sessionKey`: the chat that run was sent
   * to; absent when that isn't known.
   */
  | { status: "started"; runId: string | null; sessionKey?: string; retried?: true }
  | { status: "already-running" }
  | { status: "not-sent"; reason: "admin" | "offline" | "gateway" | "changed" }
  /** `weekLimit`: refused because its bot has used its tokens for the week. */
  | { status: "refused"; error: string; weekLimit?: WeekLimitRefused }
  | { status: "unknown"; error: string };

export type RoutineRemove =
  /**
   * `restorable`: the engine keeps it for an hour, so Undo can put it back (`restoreRoutine`).
   * Absent where it is gone at once: a gateway, or an engine from before it kept them.
   */
  | {
      status: "removed";
      restorable?: true;
      /** With `restorable`: the id of this delete, which its Undo names (`restoreRoutine.ifChange`). */
      change?: string;
    }
  | { status: "not-sent"; reason: "admin" | "offline" | "gateway" | "changed" }
  | { status: "refused"; error: string }
  | { status: "unknown"; error: string }
  /** Held to a version that is no longer its last change (`removeRoutine.ifChange`): kept, as now. */
  | { status: "conflict"; current: Routine };

/** Undo of a delete (`restoreRoutine`): put back, gone for good, or not something this end can do. */
export type RoutineRestore =
  | { status: "restored" }
  /** No longer kept: purged an hour after it was deleted. */
  | { status: "gone" }
  /** A gateway, or an engine that doesn't know the command: nothing can be put back here. */
  | { status: "unsupported" }
  /** Changed since the delete it undoes (put back and deleted again): nothing was done. */
  | { status: "conflict" }
  | { status: "not-sent"; reason: "admin" | "offline" | "gateway" | "changed" }
  | { status: "refused"; error: string }
  | { status: "unknown"; error: string };
/** A draft's key: what the editor makes once per new routine and reuses for every try of it. */
export const MAX_DRAFT_KEY_CHARS = 64;

const instant = (at: string | null) => (at === null ? null : Date.parse(at));

export function sameSchedule(a: RoutineSchedule, b: RoutineSchedule): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "at") return instant(a.at) === instant(b.at);
  // The anchor and stagger are not compared: the form writes neither, a patch
  // of the schedule drops them, and they never differ on their own.
  return a.expr === b.expr && a.tz === b.tz && a.everyMs === b.everyMs && a.name === b.name;
}

/** Its fields, with the version they were read at (`change`), which no field comparison reads. */
export function fieldsOf(routine: RoutineWhole): RoutineFields & Pick<Routine, "change"> {
  return {
    name: routine.name,
    text: routine.text,
    schedule: routine.schedule,
    target: routine.target,
    delivery: routine.delivery,
    ...filesIn(routine),
    ...(routine.change === undefined ? {} : { change: routine.change }),
  };
}

type Files = Pick<RoutineFields, "files" | "fileIds">;

/** What is known of its files: the files, else their ids; nothing for none. */
export const filesIn = ({ files, fileIds }: Files): Files =>
  files !== undefined ? { files } : fileIds?.length ? { fileIds } : {};

/** Whether it has files that weren't read. */
export const filesUnread = ({ files, fileIds }: Files): boolean =>
  files === undefined && (fileIds?.length ?? 0) > 0;

/** An edit with the files of what it was made from, when it says nothing of them. */
export function withFilesOf(original: RoutineFields, edit: RoutineFields): RoutineFields {
  if (edit.files !== undefined) return edit;
  const { fileIds: _, ...said } = edit;
  return { ...said, ...filesIn(original) };
}

type FileId = Pick<RoutineFile, "id" | "from">;

/** The same files in the same order: a saved one is also the file it was copied from, never a namesake. */
export const sameRoutineFiles = (a: readonly FileId[] = [], b: readonly FileId[] = []): boolean =>
  a.length === b.length &&
  a.every((file, at) => {
    const other = b[at]!;
    return file.id === other.id || file.from === other.id || file.id === other.from;
  });

/** Its files by their ids, which name exact bytes, whether they were read or not. */
export const fileIdsIn = ({ files, fileIds = [] }: Files): readonly FileId[] =>
  files ?? fileIds.map((id) => ({ id }));

/** The fields of `b` that differ from `a`. */
export function changedFields(a: RoutineFields, b: RoutineFields): Array<keyof RoutineFields> {
  return (["name", "text", "schedule", "target", "delivery", "files"] as const).filter((key) =>
    key === "schedule"
      ? !sameSchedule(a.schedule, b.schedule)
      : key === "files"
        ? !sameRoutineFiles(fileIdsIn(a), fileIdsIn(b))
        : a[key] !== b[key],
  );
}

// An `at` time names its offset: the gateway drops a `tz` beside it and reads the
// wall time as UTC (observed on 2026.10.6).
const OFFSET = /(Z|[+-]\d\d:\d\d)$/u;

function wireSchedule(schedule: RoutineSchedule): RawRecord | null {
  if (schedule.kind === "cron" && schedule.expr)
    return { kind: "cron", expr: schedule.expr, ...(schedule.tz ? { tz: schedule.tz } : {}) };
  if (schedule.kind === "every" && schedule.everyMs)
    return { kind: "every", everyMs: schedule.everyMs };
  if (
    schedule.kind === "at" &&
    schedule.at &&
    OFFSET.test(schedule.at) &&
    !Number.isNaN(instant(schedule.at))
  )
    return { kind: "at", at: schedule.at };
  return null;
}
