// Routines are the engine's check-ins (`checkins.list`, `checkin.*`): each one as a routine the
// screens read, its runs as routine runs. Every run goes to the bot as a message, in a new task each
// run or in the same task every time, and nothing is delivered anywhere else.
import {
  BRIEF_READS,
  callFromStep,
  changedFields,
  fieldsOf,
  gatewayStamp,
  isRoutineRunGuard,
  isTerminal,
  lineOf,
  MAX_CALENDAR_RUNS,
  MAX_ROUTINE_RUNS,
  MAX_ENGINE_ROUTINE_TEXT_BYTES,
  MAX_ROUTINES,
  MISSED_WHYS,
  onlyOthers,
  randomId,
  ROUTINE_FAILURES,
  RUN_WAITS,
  sameSchedule,
  sameStamp,
  savedAs,
  fileIdsIn,
  utf8Length,
  withFilesOf,
  withoutRoutineFiles,
  withRoutineFiles,
  type BriefDelivery,
  type BriefRead,
  type GatewayStamp,
  type Routine,
  type RoutineDetail,
  type RoutineFields,
  type RoutineFile,
  type RoutineFilesNamed,
  type RoutineWhole,
  type RoutineHistoryRun,
  type RoutineRun,
  type RoutineRunNow,
  type RoutineFailure,
  type RoutineSkip,
  type RoutineSchedule,
  type RoutineTeamChange,
  type RoutineTeamCheck,
  type RoutineWrite,
  type RunWait,
} from "@clawtrate/core";
import {
  MISSED_REASONS,
  PLAN_SKIPPED,
  routineRunReason,
  WEEK_SKIPPED,
} from "@clawtrate/engine/wire";
import { scheduleOf, type Schedule } from "../schedule.ts";
import type { EngineClient } from "../client.ts";
import { NotAvailable, OutcomeUnknownError } from "../errors.ts";
import {
  earlierFrom,
  onlyNewest,
  shownRecord,
  withEarlier,
  type EarlierPage,
} from "../fold/record.ts";
import { transcriptOf } from "../fold/transcript.ts";
import { EngineRefusal, NOT_CONNECTED } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { heldTo, heldToHello } from "./bots.ts";
import { putForRoutine } from "./files.ts";

/** Where a routine's runs go here: a new task each run, or the same task every time. */
export const RUNS_IN_TASK = "A routine here runs in a new task each run or in the same task.";
/** Where a run's answer goes here: nowhere but its task. */
export const NOT_DELIVERED = "A routine here keeps its runs in its task; it doesn't send them on.";
const NO_SUCH_SCHEDULE = "This schedule can't be kept here.";
// The engine's refusals of a check-in that is gone, and of a write held to a change since; its
// wire exports no constant for either.
const GONE = "That routine does not exist.";
const CHANGED = "the routine has changed since.";
/** How long a run's conversation is waited for, as long as the editor waits for a save. */
const RECORD_WAIT_MS = 30_000;
const NO_ANSWER = "No answer in 30 seconds.";
const VIEWER_GONE = "this viewer has disconnected";

/** A routine's target as the engine keeps it: a new task each run, or the same one every time. */
const TARGETS: Partial<Record<Routine["target"], Target>> = {
  isolated: "new-task",
  other: "one-task",
};

// The engine's check-in, as its reads give it (`packages/engine/src/checkins/state.ts`).
type Target = "new-task" | "one-task";
export interface CheckIn {
  changeId?: string;
  id: string;
  botId: string;
  name: string;
  text: string;
  schedule: Schedule;
  target: Target;
  taskId: string | null;
  enabled: boolean;
  unconfirmedTeam?: true;
  pausedReason: "person" | "imported" | "bot-removed" | "team" | "team-lost" | null;
  nextRunAt: number | null;
  skipAt?: number;
  skipAction?: Routine["skipAction"];
  lastRunAt: number | null;
  lastStatus: string | null;
  lastError: string | null;
  /** A one-time routine whose time came at its bot's weekly or daily run limit, not run since. */
  notRun?: "week-limit" | "run-limit";
  madeBy: "person" | "bot" | "import";
  /** For one the import brought over: the product it came from. */
  importedFrom?: "openclaw" | "hermes";
  /** What it was made from, for one the import or a move brought. */
  sourceId?: string | null;
  /** A brief's, on an engine that keeps briefs; absent on every other routine. */
  purpose?: "brief";
  reads?: BriefRead[];
  deliver?: BriefDelivery;
  /** On an engine that keeps them: the files each run is given. */
  files?: RoutineFile[];
  /** On an engine several people share: its words are another person's, and whose. */
  cantReword?: true;
  whose?: { name?: string; owner?: true };
}
/** The turn a run started, as the record has it now: null when it started none or it is gone. */
type Turn = {
  state: "running" | "done" | "failed" | "stopped";
  /** `limit` of a stopped one: the time limit did; absent from an engine before it said so. */
  stopReason?: string;
  /** The engine's kind for a failed turn (`FailureKind`). */
  failureKind?: string;
  failureMessage?: string;
  signIn?: string;
  /** What the engine's card has beside it (`Turn.failureDetail`), and where it failed (`RoutineRun`). */
  failureDetail?: string;
  /** The model the agent refused, when the engine recorded it. */
  failureChoice?: string;
  elsewhere?: boolean;
  ranOn?: string;
  /** When it ended; null or absent where the engine doesn't say. */
  endedAt?: number | null;
  waiting?: true;
  /** A visible decision on a helper this turn is waiting for. */
  waitingTaskId?: string;
  /** Not begun yet, and sent for this other computer; absent from an engine before it said so. */
  waitsFor?: string;
  /** It finished with no brief posted, in a brief routine's run; absent where that isn't known. */
  noBrief?: true;
  /** Not begun yet: what it waits for (`RunWait`); absent from an engine before it said so. */
  waitsOn?: string;
  /** The opening of the bot's last reply in the turn; absent from an engine before it kept one. */
  reply?: string;
} | null;
interface CheckInRun {
  id: string;
  checkInId: string;
  /** When it was due. */
  slot?: number;
  firedAt: number;
  taskId: string | null;
  turnId: string | null;
  status: string;
  reason: string | null;
  turn: Turn;
  /** A person's Run now started it, or tried to; absent also from an engine before it said so. */
  manual?: true;
}
/** A run as `checkins.runs` gives it: with its check-in's bot and name. */
type HistoryRun = CheckInRun & { botId: string; name: string };
export type Cursor = { at: number; id: string };
export type Page<K extends string, T> = Record<K, T[]> & { next: Cursor | null };
/** One check-in's runs, with what its turns still have ahead, from an engine that says it. */
type RunsPage = Page<"runs", CheckInRun> & { toCome?: number };

/** A routine's schedule as the engine keeps it; a cron with no zone runs in this computer's. */
function engineSchedule(schedule: RoutineSchedule, now: number): Schedule {
  const at = schedule.at === null ? NaN : Date.parse(schedule.at);
  if (schedule.kind === "cron" && schedule.expr !== null) {
    const timeZone = schedule.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    return { kind: "cron", expression: schedule.expr, timeZone };
  }
  if (schedule.kind === "every" && schedule.everyMs !== null)
    return { kind: "every", ms: schedule.everyMs, anchor: schedule.anchorMs ?? now };
  if (schedule.kind === "at" && !Number.isNaN(at)) return { kind: "once", at };
  throw new EngineRefusal(NO_SUCH_SCHEDULE);
}

/** `map`'s own value for `key`, never one an object inherits ("constructor", "__proto__"). */
const own = <T>(map: Record<string, T>, key: string | null): T | undefined =>
  key !== null && Object.hasOwn(map, key) ? map[key] : undefined;
const LAST: Record<string, Routine["lastStatus"]> = { sent: "ok", failed: "error" };
const lastOf = (status: string | null): Routine["lastStatus"] =>
  status === null ? null : (own(LAST, status) ?? "skipped");
/** A skipped run's reason, by the engine's run status; none for a status it names no reason for. */
const SKIPS: Record<string, RoutineSkip> = {
  "skipped-missed": "missed",
  "skipped-busy": "busy",
  "skipped-too-soon": "too-soon",
  "skipped-no-subscription": "no-subscription",
  "skipped-away": "away",
  "skipped-run-limit": "run-limit",
};
/** The daily, the weekly and the plan's limit skip under one status, told apart by the engine's own sentence. */
const skipFor = (status: string | null, reason: string | null): RoutineSkip | undefined => {
  if (status !== "skipped-run-limit") return own(SKIPS, status);
  if (reason === WEEK_SKIPPED) return "week-limit";
  return reason?.endsWith(PLAN_SKIPPED) ? "plan-out" : "run-limit";
};
/** Why nothing ran a missed one, by the engine's own sentence; none for one that names no reason. */
const missedFor = (skip: RoutineSkip | undefined, reason: string | null) =>
  skip === "missed" ? MISSED_WHYS.find((why) => MISSED_REASONS[why] === reason) : undefined;
const skipOf = (
  status: string | null,
  reason: string | null,
): Pick<Routine, "lastSkip" | "lastMissed"> => {
  const skip = skipFor(status, reason);
  const missed = missedFor(skip, reason);
  return {
    ...(skip === undefined ? {} : { lastSkip: skip }),
    ...(missed === undefined ? {} : { lastMissed: missed }),
  };
};

/** How a turn failed; a kind this app doesn't know is `other`. */
const failureKindOf = (turn: NonNullable<Turn>): RoutineFailure => {
  const kind: unknown = turn.failureKind;
  return ROUTINE_FAILURES.find((each) => each === kind && each !== "not-started") ?? "other";
};

/** How a run's turn failed, what the engine said beside it, and on which computer. */
const failedAs = (turn: NonNullable<Turn>) => ({
  failure: failureKindOf(turn),
  ...(typeof turn.failureDetail === "string" &&
    turn.failureDetail !== "" && { failureDetail: turn.failureDetail }),
  ...(turn.failureKind === "model-refused" &&
    typeof turn.failureChoice === "string" &&
    turn.failureChoice !== "" && { failureChoice: turn.failureChoice }),
  ...(typeof turn.elsewhere === "boolean" && { elsewhere: turn.elsewhere }),
  ...(typeof turn.ranOn === "string" && { ranOn: turn.ranOn }),
});

/**
 * Why the last run failed, by kind: how its turn failed, a kind this app doesn't know being
 * `other`; or that the engine could not start it. Nothing for a run that didn't fail.
 */
function failureOf(
  status: string | null,
  turn: Turn,
): { lastFailure: RoutineFailure } | Record<string, never> {
  if (turn !== null && turn.state === "failed") {
    return { lastFailure: failureKindOf(turn) };
  }
  return status === "failed" ? { lastFailure: "not-started" } : {};
}

/** When a run was due, only when its slot is a time. */
function dueOf(run: CheckInRun | undefined): number | undefined {
  const slot: unknown = run?.slot;
  return typeof slot === "number" && Number.isFinite(new Date(slot).getTime()) && slot > 0
    ? slot
    : undefined;
}

/**
 * The routine with when its last run was due: that run's slot, only for the run its last status is
 * of, and only a time. Unchanged for any other.
 */
export function withDue(
  routine: RoutineWhole,
  status: string,
  run: CheckInRun | undefined,
): RoutineWhole {
  const due = dueOf(run);
  if (
    run?.status !== status ||
    run.checkInId !== routine.id ||
    run.firedAt !== routine.lastRunAt ||
    due === undefined
  )
    return routine;
  return { ...routine, lastDueAt: due };
}

/** A turn that did not fail, as a routine or a run says it; a failed one is an error. */
const turnOf = (turn: Turn) => {
  if (turn === null || turn.state === "failed") return {};
  if (turn.noBrief) return { state: "no-brief" as const };
  const limited = turn.state === "stopped" && turn.stopReason === "limit";
  return { state: limited ? ("time-limit" as const) : turn.state };
};
/** The computer a run that hasn't begun waits for, as a routine or a run says it. */
const waitOf = (turn: Turn): Pick<RoutineRun, "waitsFor" | "waitsOn"> => ({
  ...(turn?.waitsFor === undefined ? {} : { waitsFor: turn.waitsFor }),
  // One a newer engine names otherwise hasn't begun either.
  ...(turn?.waitsOn === undefined
    ? {}
    : { waitsOn: RUN_WAITS.find((each) => each === turn.waitsOn) ?? "start" }),
});
/**
 * `shown`, a routine or its run, with where `run` waits to begin: its chat's title here, and when it
 * was due. Run now's was due at no time of its own.
 */
function waitIn<T extends { waitsOn?: RunWait }>(client: EngineClient, shown: T, run?: CheckInRun) {
  if (shown.waitsOn === undefined || run === undefined) return shown;
  const chat = Object.values(client.state.tasksByBot)
    .flat()
    .find((task) => task.key === run.taskId);
  const due = run.manual ? undefined : dueOf(run);
  return {
    ...shown,
    ...(chat?.title && { waitsIn: chat.title }),
    ...(due !== undefined && { waitsDue: due }),
  };
}

/** A brief's purpose, reads and delivery, as `checkin.get` gave them; none for any other. */
function briefFieldsOf(checkIn: CheckIn): Pick<Routine, "purpose" | "reads" | "deliver"> {
  const { purpose, reads, deliver } = checkIn;
  if (purpose !== "brief" || reads === undefined || deliver === undefined) return {};
  const kinds = reads.flatMap(({ kind }) => (BRIEF_READS.includes(kind) ? [{ kind }] : []));
  return { purpose, reads: kinds, deliver: { chat: true, phone: deliver.phone === true } };
}

const TEAM_CHANGES: ReadonlySet<string> = new Set<RoutineTeamChange["kind"]>([
  ...(["removed", "goal", "route", "lead", "joined", "left", "job"] as const),
]);

/** `checkin.teamRecovery` and `checkin.nextTeam`, as the engine answers them: null for a routine that isn't held. */
interface TeamCheck {
  hold: "team" | "team-lost" | null;
  reason: string | null;
  changes: RoutineTeamChange[];
  confirmation?: { proof: string; chat: string; lead: string };
  chat: { taskId: string; botId: string; settled?: true; mayReopen?: true } | null;
  resume: { at: number } | { refused: string };
  run: { refused?: string };
}

/** The answer for the screens; undefined is an engine from before it. A change of a kind this app doesn't know is left out. */
export function teamCheckOf(answer: unknown): RoutineTeamCheck {
  if (answer === undefined) return { status: "unsupported" };
  if (answer === null) return { status: "not-held" };
  const { hold, reason, changes, chat, resume, run, confirmation } = answer as TeamCheck;
  return {
    status: "read",
    hold: hold && { kind: hold, reason: reason ?? "" },
    changes: changes.filter(({ kind }) => TEAM_CHANGES.has(kind)),
    ...(hold === "team-lost" &&
      confirmation &&
      typeof confirmation.proof === "string" &&
      confirmation.proof.length > 0 &&
      typeof confirmation.chat === "string" &&
      confirmation.chat.trim() &&
      typeof confirmation.lead === "string" &&
      confirmation.lead.trim() && { confirmation }),
    chat: chat && {
      ...{ key: chat.taskId, botId: chat.botId },
      ...{ settled: chat.settled === true, mayReopen: chat.mayReopen === true },
    },
    resume,
    mayRun: run.refused === undefined,
  };
}

/** Why it is paused, for a reason the app says; none for any other, or one it doesn't know. */
const pauseOf = ({ pausedReason }: CheckIn): Pick<Routine, "pausedReason"> =>
  pausedReason === "imported" || pausedReason === "team" || pausedReason === "team-lost"
    ? { pausedReason }
    : {};

/** How the source of a routine begins that came with its bot from another computer (`move.ts`). */
const MOVED_FROM = "machine:";

/**
 * A check-in as a routine, with the turn its last run started. `idsToo`: also its files' ids, for an
 * app whose state has only those.
 */
export function routineOf(checkIn: CheckIn, last: Turn = null, idsToo = false): RoutineWhole {
  const cut = checkIn.text.length > MAX_ENGINE_ROUTINE_TEXT_BYTES;
  const failed = last !== null && last.state === "failed";
  const { state } = turnOf(last);
  const own = checkIn.target === "new-task";
  const routine: Routine = {
    id: checkIn.id,
    ...(checkIn.changeId === undefined ? {} : { change: checkIn.changeId }),
    botId: checkIn.botId,
    name: checkIn.name,
    enabled: checkIn.enabled,
    schedule: scheduleOf(checkIn.schedule),
    payload: "agentTurn",
    text: cut ? checkIn.text.slice(0, MAX_ENGINE_ROUTINE_TEXT_BYTES) : checkIn.text,
    textCut: cut,
    canRecreate: own,
    target: own ? "isolated" : "other",
    ...(!own && checkIn.taskId !== null ? { sharedSessionKey: checkIn.taskId } : {}),
    delivery: "none",
    deliveryChannel: null,
    nextRunAt: checkIn.nextRunAt,
    ...(checkIn.skipAt === undefined ? {} : { skipAt: checkIn.skipAt }),
    ...(checkIn.skipAction && { skipAction: checkIn.skipAction }),
    lastRunAt: checkIn.lastRunAt,
    ...(typeof last?.endedAt === "number" ? { lastEndedAt: last.endedAt } : {}),
    lastStatus: failed ? "error" : lastOf(checkIn.lastStatus),
    ...(failed ? {} : skipOf(checkIn.lastStatus, checkIn.lastError)),
    ...failureOf(checkIn.lastStatus, last),
    lastError: routineRunReason(failed ? (last.failureMessage ?? null) : checkIn.lastError),
    ...(checkIn.notRun === undefined ? {} : { notRun: checkIn.notRun }),
    ...(state === undefined ? {} : { lastTurn: state }),
    ...waitOf(last),
    ...(checkIn.madeBy === "bot" ? { madeBy: "bot" as const } : {}),
    ...pauseOf(checkIn),
    ...(checkIn.unconfirmedTeam === true && { unconfirmedTeam: true as const }),
    ...(checkIn.importedFrom === undefined ? {} : { importedFrom: checkIn.importedFrom }),
    ...(checkIn.sourceId?.startsWith(MOVED_FROM) && { movedHere: true as const }),
    ...briefFieldsOf(checkIn),
    ...(checkIn.cantReword === true && { cantReword: true as const }),
    ...(checkIn.cantReword === true && checkIn.whose && { whose: checkIn.whose }),
    runningAt: null,
    deleteAfterRun: false,
    gated: false,
    updatedAt: null,
  };
  if (idsToo) return withRoutineFiles(routine, checkIn.files);
  return checkIn.files === undefined ? routine : { ...routine, files: checkIn.files };
}

/** A routine as this app's state and lists hold it (`readsRoutineFiles`). */
const heldAs =
  ({ readsRoutineFiles }: EngineClient) =>
  (routine: RoutineWhole): Routine =>
    readsRoutineFiles ? withoutRoutineFiles(routine) : routine;

/** A decision in the lead's own task takes precedence over any of its helpers. */
function waitingChat(run: CheckInRun) {
  if (run.turn?.state !== "running" || run.taskId === null) return undefined;
  return run.turn.waiting ? run.taskId : run.turn.waitingTaskId;
}

export function runOf(run: CheckInRun): RoutineRun {
  const waiting = waitingChat(run);
  const failedTurn = run.turn !== null && run.turn.state === "failed";
  const { state } = turnOf(run.turn);
  const skip = failedTurn ? undefined : skipFor(run.status, run.reason);
  const missed = missedFor(skip, run.reason);
  const due = dueOf(run);
  return {
    jobId: run.checkInId,
    runId: run.id,
    runAt: run.firedAt,
    ...(due === undefined ? {} : { dueAt: due }),
    status:
      run.status === "failed" || failedTurn ? "error" : run.status === "sent" ? "ok" : "skipped",
    ...(skip === undefined ? {} : { skip }),
    ...(missed === undefined ? {} : { missed }),
    ...(failedTurn && run.turn?.failureKind === "machine-away" ? { cutOff: true } : {}),
    ...(failedTurn && run.turn && failedAs(run.turn)),
    completion: null,
    error: routineRunReason(failedTurn ? (run.turn?.failureMessage ?? null) : run.reason),
    ...(failedTurn &&
    run.turn?.signIn &&
    (run.turn.failureKind === "not-signed-in" ||
      (run.turn.failureKind === "auth-required" &&
        /^(OpenCode|GitHub Copilot|Kiro) isn't signed in\.$/u.test(run.turn.failureMessage ?? "")))
      ? { signIn: run.turn.signIn }
      : {}),
    summary: run.turn?.reply ?? null,
    durationMs: null,
    model: null,
    provider: null,
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    sessionKey: run.taskId,
    manual: run.manual === true,
    ...(state === undefined ? {} : { turn: state }),
    ...(run.turnId === null ? {} : { turnId: run.turnId }),
    ...waitOf(run.turn),
    ...(waiting && { waiting: true }),
    ...(waiting && waiting !== run.taskId && { waitingSessionKey: waiting }),
  };
}

/** Why a read failed. It changes nothing: with its answer lost there is nothing to check first. */
const unread = (error: unknown): unknown =>
  error instanceof OutcomeUnknownError ? new Error(NOT_CONNECTED) : error;
const asRead = <T>(read: Promise<T>): Promise<T> =>
  read.catch((error: unknown) => {
    throw unread(error);
  });

/** One check-in whole; null once it is gone. */
async function readOne(client: EngineClient, id: string): Promise<CheckIn | null> {
  try {
    return (await client.read("checkin.get", { checkInId: id })) as CheckIn;
  } catch (error) {
    if (error instanceof EngineRefusal && error.reason === GONE) return null;
    throw error;
  }
}

/**
 * Every check-in, or one bot's, as the list gives it: each text cut to a preview. One whose bot was
 * removed is not a routine anyone can have.
 */
export async function listAll(
  client: Pick<EngineClient, "read">,
  botId?: string,
  forDelete = false,
) {
  const listed: CheckIn[] = [];
  let after: Cursor | null = null;
  do {
    const page = (await client.read("checkins.list", {
      ...(botId === undefined ? {} : { botId }),
      ...(forDelete && { forDelete }),
      limit: 200,
      ...(after === null ? {} : { after }),
    })) as Page<"checkIns", CheckIn>;
    listed.push(...page.checkIns.filter((each) => each.pausedReason !== "bot-removed"));
    after = page.next;
  } while (after !== null);
  return listed;
}

/** The first `MAX_ROUTINES` of those listed, each read whole, and how many more there are. */
async function wholeOf(
  client: EngineClient,
  listed: readonly { id: string }[],
  reuse?: ReadonlyMap<string, Routine>,
) {
  const shown = listed.slice(0, MAX_ROUTINES);
  const whole = await Promise.all(shown.map(({ id }) => reuse?.get(id) ?? wholeOne(client, id)));
  const routines = whole.filter((each) => each !== null);
  return { routines, omitted: Math.max(0, listed.length - MAX_ROUTINES) };
}

const readAll = async (client: EngineClient, botId?: string) =>
  wholeOf(client, await listAll(client, botId));

/** A run's page, newest first; with `due`, of those due then, which an older engine doesn't heed. */
const runsPage = (
  client: Pick<EngineClient, "read">,
  id: string,
  after: Cursor | null,
  limit: number,
  due?: { from: number; to: number },
) =>
  client.read("checkin.runs", {
    checkInId: id,
    limit,
    ...(due === undefined ? {} : { due }),
    ...(after === null ? {} : { after }),
  }) as Promise<Page<"runs", CheckInRun>>;

/**
 * The run a `checkin.run` made: the recorded one whose id is on that command's receipt, never the
 * newest, which another device or the schedule may have started. Null when none can be told.
 */
async function runMade(
  client: EngineClient,
  id: string,
  made: readonly string[],
  reviewed: boolean,
) {
  try {
    const { runs } = reviewed
      ? ((await client.readNow("checkin.runs", { checkInId: id, limit: MAX_ROUTINE_RUNS })) as Page<
          "runs",
          CheckInRun
        >)
      : await runsPage(client, id, null, MAX_ROUTINE_RUNS);
    return runs.find((run) => run.checkInId === id && made.includes(run.id)) ?? null;
  } catch {
    // The run started all the same: only the way to its chat is missing.
    return null;
  }
}

/** A skipped slot can hide the run still waiting for an answer, even beyond the first page. */
async function wholeOne(client: EngineClient, id: string): Promise<RoutineWhole | null> {
  const checkIn = await readOne(client, id);
  if (checkIn === null) return null;
  return withLast(client, checkIn, client.read.bind(client));
}

/** Keep a review's follow-up read on the same connection as its instructions. */
async function withLast(
  client: EngineClient,
  checkIn: CheckIn,
  read: EngineClient["readNow"],
): Promise<RoutineWhole> {
  const { id } = checkIn;
  // A run missed or not started names when it was due, from the run itself.
  const unsent = checkIn.lastStatus === "skipped-missed" || checkIn.lastStatus === "failed";
  if (!unsent && !["sent", "skipped-busy", "skipped-away"].includes(checkIn.lastStatus ?? ""))
    return routineOf(checkIn, null, client.readsRoutineFiles);
  const newest = unsent
    ? ((await read("checkin.runs", { checkInId: id, limit: 1 })) as RunsPage).runs[0]
    : undefined;
  const { runs, toCome } = (await read("checkin.runs", {
    checkInId: id,
    sentOnly: true,
    limit: 1,
  })) as RunsPage;
  const last = runs[0];
  const routine: RoutineWhole = waitIn(
    client,
    routineOf(
      checkIn,
      checkIn.lastStatus === "sent" || last?.turn?.state === "running" ? last?.turn : null,
      client.readsRoutineFiles,
    ),
    last,
  );
  if (routine.waitsOn !== undefined && last?.turnId != null) routine.waitsTurn = last.turnId;
  if (toCome !== undefined) routine.runsToCome = toCome;
  const waiting = last && waitingChat(last);
  if (last && waiting) {
    routine.waitingSessionKey = waiting;
    if (waiting !== last.taskId) routine.waitingOnHelper = true;
  }
  return unsent ? withDue(routine, checkIn.lastStatus!, newest) : routine;
}

const listedOn = (client: EngineClient) => client.state.connection.hello;

/** Whether its last run is under way, or an earlier one that is still to come. */
const underWay = ({ lastTurn, runsToCome }: Routine) =>
  lastTurn === "running" || runsToCome !== undefined;

/**
 * On the same connection a routine can keep its details while its list row stays the same.
 * Its runs can go on and end without changing that row, so follow them until they end. A rebuild
 * reads everything again in a read that starts after it was requested.
 */
function lister(client: EngineClient) {
  let reading: Promise<void> | null = null;
  let again = false;
  let rebuild = false;
  let seen = new Map<string, string>();
  const read = async (): Promise<void> => {
    const fresh = rebuild;
    rebuild = false;
    const on = listedOn(client);
    if (client.state.routines.listedOn !== on)
      client.store.update((state) => ({
        ...state,
        routines: { ...state.routines, status: "loading" },
      }));
    try {
      const listed = await listAll(client);
      if (listedOn(client) !== on) return;
      const current = client.state.routines;
      const now = new Map(listed.map((row) => [row.id, JSON.stringify(row)]));
      const reuse = new Map<string, Routine>();
      if (!fresh && current.listedOn === on && current.status === "loaded") {
        if (
          // A detail read can lose a race with a delete. Retry rows missing from the screen.
          current.routines.length + current.omitted === listed.length &&
          seen.size === listed.length &&
          [...seen].every(([id, row], i) => id === listed[i]?.id && row === now.get(id))
        )
          return await settle(on);
        for (const routine of current.routines) {
          // Older engines can omit the change id that distinguishes edits past the preview.
          if (
            routine.change !== undefined &&
            !underWay(routine) &&
            seen.get(routine.id) === now.get(routine.id)
          )
            reuse.set(routine.id, routine);
        }
      }
      const { routines, omitted } = await wholeOf(client, listed, reuse);
      if (listedOn(client) !== on) return;
      seen = now;
      client.store.update((state) => ({
        ...state,
        routines: {
          ...state.routines,
          status: "loaded",
          error: null,
          schedulerOn: true,
          routines: routines.map(heldAs(client)),
          omitted,
          revision: state.routines.revision + 1,
          listedOn: on,
        },
      }));
    } catch (error) {
      if (listedOn(client) !== on) return;
      const why = unread(error);
      const words = why instanceof Error ? why.message : String(why);
      client.store.update((state) => ({
        ...state,
        routines: { ...state.routines, status: "error", error: words },
      }));
    }
  };
  /** The listed routines with a run under way, read again. */
  const settle = async (on: number): Promise<void> => {
    const running = client.state.routines.routines.filter(underWay);
    if (running.length === 0) return;
    const fresh = await Promise.all(running.map((each) => wholeOne(client, each.id)));
    if (listedOn(client) !== on) return;
    const byId = new Map(
      fresh.filter((each) => each !== null).map((each) => [each.id, heldAs(client)(each)]),
    );
    client.store.update((state) => ({
      ...state,
      routines: {
        ...state.routines,
        routines: state.routines.routines.map((each) => byId.get(each.id) ?? each),
        revision: state.routines.revision + 1,
      },
    }));
  };
  return (fresh = false): Promise<void> => {
    if (fresh) rebuild = true;
    if (reading !== null) {
      again = true;
      // A rebuild waits for the read that goes after this one.
      return fresh ? reading.then(() => reading ?? undefined) : reading;
    }
    reading = read().finally(() => {
      reading = null;
      if (again) {
        again = false;
        void refresh(client);
      }
    });
    return reading;
  };
}
const listers = new WeakMap<EngineClient, (fresh?: boolean) => Promise<void>>();
function refresh(client: EngineClient, fresh = false): Promise<void> {
  let list = listers.get(client);
  if (list === undefined) listers.set(client, (list = lister(client)));
  return list(fresh);
}

/**
 * Keeps `state.routines` read with each shell, which follows every change on the engine: a check-in
 * made, changed or run, here, on another device or by an import.
 */
export const keepRoutines = (client: EngineClient): (() => void) =>
  client.onShell(() => void refresh(client));

/** The engine's refusal of a restore once the routine is no longer kept. */
const NOT_KEPT = "That routine can't be put back.";

/** An Undo that did nothing, since its change was superseded: as the routine reads now. */
const changedSince = (back: RoutineWrite): RoutineWrite =>
  back.status === "saved" ? { status: "conflict", current: back.routine } : back;

type NotSent = { status: "not-sent"; reason: "admin" | "offline" | "gateway" | "changed" };

/** Why a write is not sent: not connected, another engine or list than the screen's, or access. */
function notSent(
  client: EngineClient,
  stamp: GatewayStamp,
  need: "canManage" | "canOperate",
  listed?: number,
): NotSent | null {
  const { connection } = client.state;
  const reason =
    connection.status !== "connected"
      ? "offline"
      : !sameStamp(stamp, gatewayStamp(connection)) ||
          (listed !== undefined && listed !== connection.hello)
        ? "gateway"
        : connection[need]
          ? null
          : "admin";
  return reason === null ? null : { status: "not-sent", reason };
}

/** How a write that went ended when the engine didn't take it. */
function failed(error: unknown) {
  if (error instanceof OutcomeUnknownError)
    return { status: "unknown" as const, error: error.message };
  if (error instanceof EngineRefusal) {
    const { reason, weekLimit } = error;
    return { status: "refused" as const, error: reason, ...(weekLimit && { weekLimit }) };
  }
  return { status: "not-sent" as const, reason: "offline" as const };
}

/** A write the engine took, read back; a read that fails then leaves how it ended unknown. */
async function readBack(client: EngineClient, id: string) {
  try {
    return await saved(client, id);
  } catch {
    return { status: "unknown" as const, error: new OutcomeUnknownError().message };
  }
}

/**
 * The engine's fields for those of `fields` named in `keys`: a target and a delivery are only ever
 * what the engine keeps.
 */
function checkInFields(fields: RoutineFields, keys: readonly (keyof RoutineFields)[]) {
  const target = TARGETS[fields.target];
  if (keys.includes("target") && target === undefined) throw new EngineRefusal(RUNS_IN_TASK);
  if (keys.includes("delivery") && fields.delivery !== "none")
    throw new EngineRefusal(NOT_DELIVERED);
  return {
    ...(keys.includes("name") ? { name: fields.name } : {}),
    ...(keys.includes("text") ? { text: fields.text } : {}),
    ...(keys.includes("schedule") ? { schedule: engineSchedule(fields.schedule, Date.now()) } : {}),
    ...(keys.includes("target") ? { target } : {}),
    ...(keys.includes("files") ? { files: fileIdsIn(fields).map((file) => file.id) } : {}),
  };
}
const EVERY_FIELD = ["name", "text", "schedule", "target", "delivery"] as const;

/**
 * The client, once its engine has said it keeps briefs (`ConnectionState.briefs`): any other is
 * sent nothing of one, as it would make a plain routine of it.
 */
function briefing(client: EngineClient): EngineClient {
  if (client.state.connection.briefs !== true) throw new NotAvailable();
  return client;
}

/** Files go only to an engine that keeps them: any other would save the routine without them. */
const keepsFiles = (client: EngineClient) => client.state.connection.routineFiles === true;
const NO_ROUTINE_FILES = { status: "not-sent", reason: "changed" } as const;

/** The routine as written, once the list is read again. */
async function saved(client: EngineClient, id: string) {
  await refresh(client);
  const now = await wholeOne(client, id);
  return now === null ? { status: "deleted" as const } : { status: "saved" as const, routine: now };
}

// Older editors reuse a form key after a refusal and replace it when retrying. Give each
// press its own id. Only their most recent create can be checked, never offered for replay.
const lastCreate = new WeakMap<EngineClient, { key: string; commandId: string }>();
const UNCONFIRMED = "Clawtrate couldn’t confirm this save. Check again in a moment.";

const sameFields = (a: RoutineFields, b: RoutineFields) => changedFields(a, b).length === 0;

/**
 * A write the engine refused as held to a change since: the routine as it reads now. Nothing was
 * written, so a read that fails says nothing was sent, for the person to look again.
 */
const changedNow = (client: EngineClient, id: string): Promise<RoutineWrite> =>
  saved(client, id).then(changedSince, () => ({ status: "not-sent", reason: "gateway" }));

type TaskRecord = NonNullable<ReturnType<EngineClient["record"]>>;

/**
 * A task's record, read while it is followed. The wait ends with this connection, with the viewer
 * or after `RECORD_WAIT_MS`, and the follow always goes with it.
 */
function recordOf(client: EngineClient, taskId: string, signal: AbortSignal): Promise<TaskRecord> {
  const on = client.state.connection.hello;
  client.follow(taskId);
  return new Promise((resolve, reject) => {
    let done = false;
    const end = (settle: () => void) => {
      if (done) return;
      done = true;
      stop();
      cancel();
      signal.removeEventListener("abort", check);
      settle();
      client.unfollow(taskId);
    };
    const check = () => {
      if (done) return;
      const { connection } = client.state;
      if (signal.aborted) return end(() => reject(new Error(VIEWER_GONE)));
      if (connection.status !== "connected" || connection.hello !== on)
        return end(() => reject(new Error(NOT_CONNECTED)));
      const found = client.record(taskId);
      if (found) end(() => resolve(found));
    };
    const timer = setTimeout(() => end(() => reject(new Error(NO_ANSWER))), RECORD_WAIT_MS);
    const cancel = () => clearTimeout(timer);
    signal.addEventListener("abort", check);
    const stop = client.store.subscribe(check);
    check();
  });
}

/** A run page's cursor by where it starts, per client and routine, for `readRoutineRuns`. */
const cursors = new WeakMap<EngineClient, Map<string, Cursor>>();
/** A History page's cursor by where it starts, per client and bot, for `readRoutineHistory`. */
const historyCursors = new WeakMap<EngineClient, Map<string, Cursor>>();

/** A run as the screens show it, with what it waits for and where. */
const shownRun = (client: EngineClient, run: CheckInRun): RoutineRun =>
  waitIn(client, runOf(run), run);
const historyRunOf = (client: EngineClient, run: HistoryRun): RoutineHistoryRun => ({
  ...shownRun(client, run),
  name: run.name,
  botId: run.botId,
});

// An older engine can silently ignore extra fields on an ordinary routine, so a team message
// never uses that command, and nothing of it goes to an engine without `teamRoutines`.
async function teamReview(
  client: EngineClient,
  selection: {
    taskId: string;
    botId: string;
    teamId: string;
    teamRevision: number;
    stamp: GatewayStamp;
  },
) {
  const { taskId, botId, teamId, teamRevision, stamp } = selection;
  const { hello, teamRoutines } = client.state.connection;
  if (!stamp.gatewayId || !teamRoutines || notSent(client, stamp, "canManage")) return null;
  try {
    const reply = await client.readNow("checkin.team", { taskId, botId, teamId, teamRevision });
    if (
      notSent(client, stamp, "canManage", hello) ||
      !reply ||
      typeof reply !== "object" ||
      !("guard" in reply) ||
      typeof reply.guard !== "string" ||
      !/^[0-9a-f]{64}$/u.test(reply.guard)
    )
      return null;
    return { guard: reply.guard };
  } catch {
    return null;
  }
}

/** Only an explicit review may carry a guard. An older engine returns ordinary detail. */
async function reviewRoutine(client: EngineClient, id: string, stamp: GatewayStamp) {
  const { hello } = client.state.connection;
  const stale = () => notSent(client, stamp, "canOperate", hello);
  if (stale()) return null;
  try {
    const detail = (await client.readNow("checkin.get", { checkInId: id, review: true })) as
      | (CheckIn & { runGuard?: unknown })
      | null;
    if (
      !detail ||
      detail.id !== id ||
      typeof detail.text !== "string" ||
      detail.pausedReason === "bot-removed" ||
      stale()
    )
      return null;
    const routine = await withLast(client, detail, client.readNow.bind(client));
    if (stale()) return null;
    if (
      !routine.cantReword &&
      !routine.textCut &&
      utf8Length(routine.text) <= MAX_ENGINE_ROUTINE_TEXT_BYTES &&
      isRoutineRunGuard(detail.runGuard)
    )
      return { ...routine, runGuard: detail.runGuard };
    return routine;
  } catch {
    return null;
  }
}

export const ROUTINE_COMMANDS = {
  async refreshRoutines(_command, { client }) {
    await refresh(client);
  },
  async readBotRoutines(command, { client }) {
    const { routines, omitted } = await asRead(readAll(client, command.botId));
    return { routines: routines.map(heldAs(client)), omitted };
  },
  async readRoutine(command, { client }): Promise<RoutineDetail | null> {
    if (command.review) return reviewRoutine(client, command.id, command.stamp);
    if (command.stamp !== undefined) heldTo(client, command.stamp);
    return asRead(wholeOne(client, command.id));
  },
  async readRoutineRuns(command, { client }) {
    const byStart = cursors.get(client) ?? new Map<string, Cursor>();
    cursors.set(client, byStart);
    const after = command.offset === 0 ? null : byStart.get(`${command.id}\n${command.offset}`);
    if (after === undefined) throw new EngineRefusal("Read the newest runs first.");
    const page = await asRead(runsPage(client, command.id, after, MAX_ROUTINE_RUNS));
    const runs = page.runs.map((run) => shownRun(client, run));
    if (page.next === null) return { runs, nextOffset: null };
    const nextOffset = command.offset + page.runs.length;
    if (byStart.size >= 64) byStart.clear();
    byStart.set(`${command.id}\n${nextOffset}`, page.next);
    return { runs, nextOffset };
  },
  async readOldRuns(command, { client }) {
    const old = await client.read("checkin.runs.old", { checkInId: command.id });
    return (old as { taskIds: string[] }).taskIds;
  },
  async readRoutineTeam(command, { client }) {
    return teamCheckOf(
      await client
        .read(command.next ? "checkin.nextTeam" : "checkin.teamRecovery", { checkInId: command.id })
        .catch((error: unknown) => {
          if (error instanceof EngineRefusal && error.reason === "unknown read") return undefined;
          throw unread(error);
        }),
    );
  },
  async readUnreadRoutines(_command, { client }) {
    const unread = (await client.read("checkins.unread", {})) as {
      routines: { checkInId: string; changeId?: string; runs: number }[];
    };
    return unread.routines.map(({ checkInId, changeId, runs }) => ({
      ...{ id: checkInId, runs },
      ...(changeId === undefined ? {} : { change: changeId }),
    }));
  },
  async readRoutineHistory(command, { client }) {
    const byStart = historyCursors.get(client) ?? new Map<string, Cursor>();
    historyCursors.set(client, byStart);
    const key = (offset: number) => `${command.botId ?? ""}\n${offset}`;
    const after = command.offset === 0 ? null : byStart.get(key(command.offset));
    if (after === undefined) throw new EngineRefusal("Read the newest runs first.");
    const page = (await asRead(
      client.read("checkins.runs", {
        ...(command.botId === null ? {} : { botId: command.botId }),
        limit: MAX_ROUTINE_RUNS,
        ...(after === null ? {} : { after }),
      }),
    )) as Page<"runs", HistoryRun>;
    const runs = page.runs.map((run) => historyRunOf(client, run));
    if (page.next === null) return { runs, nextOffset: null };
    const nextOffset = command.offset + page.runs.length;
    if (byStart.size >= 64) byStart.clear();
    byStart.set(key(nextOffset), page.next);
    return { runs, nextOffset };
  },
  // The engine reads runs a check-in at a time: each routine's due then, newest fired first. One from
  // before `due` (#7256) gives all of them, so they are read back to `from`. A run is placed when it
  // was due. One decided late fired after `to`, maybe days later, and slots needn't keep the order
  // runs fired in, so only a run fired before the earliest time still wanted ends the walk.
  async readCalendarRuns(command, { client }) {
    const { botId } = command;
    const { connection } = client.state;
    const here: Pick<EngineClient, "read"> = {
      async read(kind, payload) {
        heldToHello(client, connection);
        const once = client.readNow(kind, payload);
        if (once === null) throw new Error(NOT_CONNECTED);
        return once;
      },
    };
    const listed: readonly { id: string }[] =
      botId === undefined ? client.state.routines.routines : await listAll(here, botId);
    const ids = listed.slice(0, MAX_ROUTINES).map((each) => each.id);
    let partial =
      botId === undefined ? client.state.routines.omitted > 0 : listed.length > ids.length;
    const runs: { at: number; run: CheckInRun }[] = [];
    const due = { from: command.from, to: command.to };
    const pending: { id: string; after: Cursor | null }[] = ids.map((id) => ({ id, after: null }));
    // Leave room on a slow link for other reads. No later batch starts if one page fails.
    while (pending.length) {
      const batch = pending.splice(0, 12);
      const pages = await Promise.all(
        batch.map(({ id, after }) => runsPage(here, id, after, 200, due)),
      );
      for (const page of pages) {
        for (const run of page.runs) {
          const at = dueOf(run) ?? run.firedAt;
          if (at >= due.from && at < due.to) runs.push({ at, run });
        }
      }
      if (runs.length > MAX_CALENDAR_RUNS) {
        runs.sort((a, b) => b.at - a.at || a.run.id.localeCompare(b.run.id));
        runs.length = MAX_CALENDAR_RUNS;
        partial = true;
        due.from = runs.at(-1)!.at;
      }
      for (const page of pages) {
        const oldest = page.runs.at(-1);
        if (page.next && oldest && oldest.firedAt >= due.from)
          pending.push({ id: oldest.checkInId, after: page.next });
      }
    }
    heldToHello(client, connection);
    return { runs: runs.map(({ run }) => shownRun(client, run)), partial, ids };
  },
  async readRunConversation(command, { client, signal }) {
    const taskId = command.sessionKey;
    if (taskId === null) return { status: "none", reason: "no-session", error: null };
    const { hello } = client.state.connection;
    const held = await recordOf(client, taskId, signal);
    // A prompt or its reply may be between the two visible parts. Read
    // from the newest contiguous part, leaving the chat where it was.
    let rows = onlyNewest(held);
    // The check-in and its message share the command's time. A later run in this task
    // must never stand in for one whose message has fallen out of the record.
    const prompt = (row: TaskRecord["messages"][number]) =>
      row.checkInId === command.id && row.role === "person";
    const wanted = (row: TaskRecord["messages"][number]) =>
      prompt(row) && row.createdAt === command.runAt;
    // Read privately. Loading earlier into the chat would change every reader's place.
    while (rows.earlier && !rows.messages.some(wanted)) {
      const before = earlierFrom(rows);
      if (signal.aborted) throw new Error(VIEWER_GONE);
      if (client.state.connection.hello !== hello) throw new Error(NOT_CONNECTED);
      if (!before || rows.skipped?.length) break;
      // Waiting messages can precede the actual page in a small snapshot.
      const edge = rows.messages.find(({ id }) => id === before);
      if (!edge) break;
      let page: EarlierPage | null;
      try {
        page = (await client.readNow("task.history", {
          taskId,
          before,
          limit: 100,
        })) as EarlierPage | null;
      } catch (error) {
        if (error instanceof EngineRefusal) break;
        throw error;
      }
      if (signal.aborted) throw new Error(VIEWER_GONE);
      if (client.state.connection.hello !== hello) throw new Error(NOT_CONNECTED);
      if (
        !page?.messages.length ||
        page.skipped?.length ||
        page.messages.at(-1)!.ordinal >= edge.ordinal
      )
        break;
      // The same routine cannot start again while busy. Once a later prompt is
      // on this page nothing after the page can belong to the run we want.
      if (page.messages.some(prompt) && !page.messages.some(wanted)) {
        rows = { sequence: held.sequence, task: held.task, live: {}, ...page };
      } else rows = withEarlier(rows, page);
    }
    const record = shownRecord(rows, client.hideOwn);
    const asked = record.messages.find(wanted);
    if (asked === undefined)
      return {
        status: "none",
        reason: record.earlier || record.gap ? "too-long" : "not-kept",
        error: null,
      };
    const transcript = transcriptOf(taskId, record, null);
    const turn = transcript.runs.find((each) => each.anchorItemId === asked.id);
    const messages = new Map(record.messages.map((message) => [message.id, message]));
    const items = transcript.items.filter((item) => {
      if (!turn) return false;
      if (item.runId !== undefined) return item.runId === turn.id;
      const at = item.timestamp;
      if (at === null || (!item.files && !item.pictures)) return false;
      if (turn.startedAt === null || at < turn.startedAt) return false;
      if (turn.endedAt !== null && at > turn.endedAt) return false;
      // Older files lack a turn id. A turn can't send one before its prompt.
      // The same routine skips a run while its last one is busy, so its next
      // prompt proves the previous run ended. A queued chat message can't.
      const file = messages.get(item.id)!;
      if (file.ordinal < asked.ordinal) return false;
      return !record.turns.some((other) => {
        if (other.id === turn.id || other.startedAt === null || other.startedAt > at) return false;
        if (other.endedAt !== null && other.endedAt < at) return false;
        const prompt = messages.get(other.messageId);
        if (!prompt) return true;
        if (prompt.ordinal > file.ordinal) return false;
        return prompt.checkInId !== command.id || prompt.ordinal >= asked.ordinal;
      });
    });
    // A line beside the run, such as a warning, is not newer than it. A bot's message shown
    // nowhere here is, whenever it came.
    const here = new Set(items.map((item) => item.id));
    const readsChat =
      rows === held &&
      turn !== undefined &&
      isTerminal(turn.state) &&
      items.length > 0 &&
      !items.some((item) => item.truncated || item.cut) &&
      !record.messages.some(
        (each) =>
          each.ordinal > asked.ordinal &&
          each.turnId !== turn.id &&
          !here.has(each.id) &&
          (each.role === "bot" || turn.endedAt === null || each.createdAt > turn.endedAt),
      );
    const actions =
      turn?.steps
        .filter((step) => step.kind === "tool")
        .map((step) => lineOf(callFromStep(step, turn), { quiet: true }).title) ?? [];
    return {
      status: "kept",
      message: asked.text,
      messageCut: false,
      items,
      waiting: turn?.state === "waiting" && !onlyOthers(turn, transcript),
      actions,
      ...(readsChat && { readThrough: record.sequence }),
      omitted: 0,
    };
  },

  readTeamRoutine(command, { client }) {
    return teamReview(client, command);
  },
  async createTeamRoutine(command, { client, signal }) {
    const { taskId, teamId, teamRevision, stamp, guard, input, commandId, again } = command;
    const { botId } = input;
    const { hello } = client.state.connection;
    const held = notSent(client, stamp, "canManage");
    if (held) return held;
    const place = { taskId, teamId, teamRevision, botId };
    // Sent again it isn't looked at first: a team changed since would keep it from the engine, which
    // answers its id with what it did the first time, or refuses it for good.
    const review = again
      ? client.state.connection.teamRoutines && { guard }
      : await teamReview(client, { ...place, stamp });
    if (
      !review ||
      review.guard !== guard ||
      signal.aborted ||
      notSent(client, stamp, "canManage", hello) ||
      input.target !== "other" ||
      input.delivery !== "none"
    )
      return { status: "not-sent", reason: "changed" };
    let id: string | undefined;
    try {
      const payload = { ...place, guard, ...checkInFields(input, EVERY_FIELD) };
      const result = await client.commandOnce("checkin.team.create", payload, commandId, signal);
      id = result.made[0];
    } catch (error) {
      return failed(error);
    }
    // The destination guard doesn't cover the message. Confirm the complete saved record.
    const unknown = { status: "unknown" as const, error: new OutcomeUnknownError().message };
    if (!id || notSent(client, stamp, "canManage", hello)) return unknown;
    const back = await readBack(client, id);
    if (back.status !== "saved" || notSent(client, stamp, "canManage", hello)) return unknown;
    const { routine } = back;
    return routine.id === id &&
      routine.botId === botId &&
      routine.sharedSessionKey === taskId &&
      !routine.textCut &&
      routine.enabled &&
      routine.nextRunAt !== null &&
      sameFields(fieldsOf(routine), input)
      ? back
      : unknown;
  },
  async createRoutine(command, { client }) {
    const held = notSent(client, command.stamp, "canManage");
    if (held !== null) return held;
    // An editor that shows no files names them by id alone, and the engine copies those bytes.
    const withFiles = fileIdsIn(command.input).length > 0;
    if (withFiles && !keepsFiles(client)) return NO_ROUTINE_FILES;
    let made: string;
    try {
      const keys = withFiles ? ([...EVERY_FIELD, "files"] as const) : EVERY_FIELD;
      const fields = checkInFields(command.input, keys);
      const commandId = command.reuseKey ? command.key : randomId();
      if (!command.reuseKey) lastCreate.set(client, { key: command.key, commandId });
      const payload = { botId: command.input.botId, ...fields };
      const committed = await client.commandOnce("checkin.create", payload, commandId);
      made = committed.made[0]!;
    } catch (error) {
      return failed(error);
    }
    return readBack(client, made);
  },
  async readRoutineCreate({ commandId, stamp }, { client }) {
    if (client.state.connection.routineGuards !== true || notSent(client, stamp, "canManage"))
      return null;
    try {
      const id = await client.readNow("checkin.created", { commandId });
      return typeof id === "string" && id !== "" && !notSent(client, stamp, "canManage")
        ? id
        : null;
    } catch {
      return null;
    }
  },
  // A brief routine: a routine whose runs write the person a brief, with what it reads and where
  // it goes. Its runs never go anywhere but its task: the chat it names, only to an engine that
  // takes one (`briefRoutines`); any other would ignore it, so it is left out.
  async createBriefRoutine(command, { client }) {
    briefing(client);
    const held = notSent(client, command.stamp, "canManage");
    if (held !== null) return held;
    const { hello } = client.state.connection;
    // A press on a proposal's card goes only to an engine that writes its receipt with it.
    if (command.proposal !== undefined && client.state.connection.proposalReceipts !== true)
      return { status: "not-sent", reason: "gateway" };
    let made: string;
    try {
      const { botId, reads, deliver, taskId, ...input } = command.input;
      const fields = checkInFields({ ...input, delivery: "none" }, EVERY_FIELD);
      const chat =
        taskId !== undefined && client.state.connection.briefRoutines === true ? { taskId } : {};
      const brief = { purpose: "brief", reads, deliver, ...chat };
      // From a proposal's card: what it showed, for the receipt the engine keeps on its line.
      const proposal = command.proposal === undefined ? {} : { proposal: command.proposal };
      const payload = { botId, ...fields, ...brief, ...proposal };
      const committed =
        command.commandId === undefined
          ? await client.command("checkin.create", payload)
          : await client.commandOnce("checkin.create", payload, command.commandId);
      made = committed.made[0]!;
    } catch (error) {
      // The refusal names the winner. Only a current read of that same brief can
      // open it. A failed read leaves the refusal intact, never a retryable save.
      const id = error instanceof EngineRefusal ? error.briefId : undefined;
      const { botId, taskId } = command.input;
      const stale = () => notSent(client, command.stamp, "canManage", hello);
      if (id && taskId && !stale() && error instanceof EngineRefusal) {
        const read = client.readNow("checkin.get", { checkInId: id });
        if (read === null) return failed(error);
        const one = (await read.catch(() => null)) as CheckIn | null;
        if (
          !stale() &&
          one?.id === id &&
          one.botId === botId &&
          one.purpose === "brief" &&
          one.target === "one-task" &&
          one.taskId === taskId
        )
          return { status: "refused" as const, error: error.reason, existingBrief: routineOf(one) };
      }
      return failed(error);
    }
    const back = await readBack(client, made);
    // The create's own change, never a later edit that the read back may already see.
    return back.status === "saved" && client.state.connection.routineGuards === true
      ? { ...back, change: made }
      : back;
  },
  // Only the fields the edit gives are sent: the engine keeps the rest, a brief's reads included.
  async updateBriefRoutine(command, { client }) {
    briefing(client);
    const held = notSent(client, command.stamp, "canManage");
    if (held !== null) return held;
    // A press on a proposal's card goes only to an engine that writes its receipt with it.
    if (command.proposal !== undefined && client.state.connection.proposalReceipts !== true)
      return { status: "not-sent", reason: "gateway" };
    const { ifChange } = command;
    if (ifChange !== undefined && client.state.connection.routineGuards !== true)
      return { status: "not-sent", reason: "changed" };
    let change: string | undefined;
    const { name, text, schedule, reads, deliver } = command.edit;
    try {
      const payload = {
        ...(name === undefined ? {} : { name }),
        ...(text === undefined ? {} : { text }),
        ...(schedule === undefined ? {} : { schedule: engineSchedule(schedule, Date.now()) }),
        ...(reads === undefined ? {} : { reads }),
        ...(deliver === undefined ? {} : { deliver }),
      };
      if (Object.keys(payload).length > 0) {
        const result = await client.command("checkin.update", {
          checkInId: command.id,
          ...payload,
          ...(ifChange === undefined ? {} : { ifChange }),
          ...(command.proposal === undefined ? {} : { proposal: command.proposal }),
        });
        change = result.made[0];
      }
    } catch (error) {
      return failed(error);
    }
    const back = await readBack(client, command.id);
    return back.status === "saved" && client.state.connection.routineGuards === true
      ? { ...back, change: change ?? null }
      : back;
  },
  // Only the create's receipt identifies a routine. Its fields tell us if it changed since.
  async checkRoutineCreate({ stamp, input, key, reuseKey }, { client }) {
    heldTo(client, stamp);
    const last = lastCreate.get(client);
    const commandId = reuseKey ? key : last?.key === key ? last.commandId : undefined;
    if (!commandId || !client.state.connection.routineGuards || notSent(client, stamp, "canManage"))
      throw new Error(UNCONFIRMED);
    const id = await client.readNow("checkin.created", { commandId });
    if (notSent(client, stamp, "canManage")) throw new Error(UNCONFIRMED);
    if (id === null && reuseKey) return { status: "missing" };
    if (typeof id !== "string" || !id) throw new Error(UNCONFIRMED);
    const checkIn = await readOne(client, id);
    if (notSent(client, stamp, "canManage")) throw new Error(UNCONFIRMED);
    if (!checkIn) throw new Error("This routine was created but is no longer available.");
    const routine = routineOf(checkIn, null, client.readsRoutineFiles);
    const schedule = scheduleOf(engineSchedule(input.schedule, 0));
    if (input.schedule.anchorMs != null && input.schedule.anchorMs !== routine.schedule.anchorMs)
      return { status: "changed", routine };
    return savedAs(routine, checkIn.text, { input: { ...input, schedule } });
  },
  async readRoutineFiles(command, { client }) {
    heldTo(client, command.stamp);
    if (!keepsFiles(client)) return { uses: [], choose: [] };
    const { key: taskId, text, files, routineId } = command;
    const read = { taskId, text, files, ...(routineId !== undefined && { checkInId: routineId }) };
    return (await client.readNow("checkin.files", read)) as RoutineFilesNamed;
  },
  /**
   * From the open chat's record: the ids aren't in the state, which only says what to draw. One whose
   * bytes the engine no longer has is `lost`, as a routine's own would be.
   */
  async readMessageFiles(command, viewer) {
    const { client } = viewer;
    heldTo(client, command.stamp);
    if (!keepsFiles(client) || !client.state.connection.canManage) throw new NotAvailable();
    const taskId = viewer.mine(command.key);
    const message = client.record(taskId)?.messages.find((each) => each.id === command.messageId);
    // Only one Make routine is offered on: this person's own.
    if (message?.directInstruction !== true)
      throw new Error("That message is no longer in this chat.");
    return Promise.all(
      message.files.map(async ({ id, name, type, size }): Promise<RoutineFile> => {
        const file = { id, name, type, size };
        try {
          // Its end is read, never its bytes: whether it is there.
          await client.readNow("task.file", { taskId, fileId: id, offset: size });
          return file;
        } catch (error) {
          if (error instanceof EngineRefusal) return { ...file, lost: true };
          throw error;
        }
      }),
    );
  },
  async addRoutineFile(command, viewer) {
    heldTo(viewer.client, command.stamp);
    if (!keepsFiles(viewer.client)) throw new NotAvailable();
    return putForRoutine(viewer, command.key, command.attachmentId);
  },
  async checkRoutineUpdate(command, { client }) {
    heldTo(client, command.stamp);
    const checkIn = await readOne(client, command.id);
    if (checkIn === null) return { status: "missing" };
    const { original, edit, expected } = command;
    const routine = routineOf(checkIn, null, client.readsRoutineFiles);
    return savedAs(routine, checkIn.text, { original, edit, expected });
  },
  // Only what differs from what the editor opened with is written, and only while the routine
  // still reads as it did then: on an engine that keeps guards, only while the version shown is
  // still its last change, which the engine holds the write to.
  async updateRoutine(command, { client }) {
    const held = notSent(client, command.stamp, "canManage");
    if (held !== null) return held;
    const { expected } = command;
    // Asked again after each read: one can end on a later welcome, from an engine without guards.
    const guards = () => client.state.connection.routineGuards === true;
    let mine = expected.change;
    try {
      const current = await readOne(client, command.id);
      const moved = notSent(client, command.stamp, "canManage");
      if (moved !== null) return moved;
      if (current === null) return { status: "deleted" };
      const routine = routineOf(current, null, client.readsRoutineFiles);
      if (!sameFields(fieldsOf(routine), expected) || (guards() && routine.change !== mine))
        return { status: "conflict", current: routine };
      const edit = withFilesOf(command.original, command.edit);
      // The same interval saved elsewhere already has an anchor. Sending it again resets the clock.
      const keys = changedFields(command.original, edit).filter(
        (key) => key !== "schedule" || !sameSchedule(routine.schedule, edit.schedule),
      );
      if (keys.includes("files") && !keepsFiles(client)) return NO_ROUTINE_FILES;
      const payload = checkInFields(edit, keys);
      if (keys.includes("schedule") && command.clearSkipAt !== undefined)
        Object.assign(payload, { clearSkipAt: command.clearSkipAt });
      // A routine the engine named no change for takes no guard: it would refuse any.
      const guard = guards() && mine !== undefined ? { ifChange: mine } : {};
      if (Object.keys(payload).length > 0)
        [mine] = (
          await client.command("checkin.update", { checkInId: command.id, ...payload, ...guard })
        ).made;
    } catch (error) {
      if (error instanceof EngineRefusal && error.reason === CHANGED)
        return changedNow(client, command.id);
      return failed(error);
    }
    const back = await readBack(client, command.id);
    // Changed again since this write: theirs is newer, and not what was saved.
    return guards() && back.status === "saved" && back.routine.change !== mine
      ? changedSince(back)
      : back;
  },
  async setRoutineEnabled(command, { client }) {
    const held = notSent(client, command.stamp, "canManage", command.listedOn);
    if (held !== null) return held;
    // An Undo of a pause or resume that changed nothing does nothing.
    if (command.ifChange === null) return changedSince(await readBack(client, command.id));
    let made: string[];
    try {
      const kind = command.enabled ? "checkin.enable" : "checkin.disable";
      // Undo of a resume puts back one that came over with its bot as it was.
      const reason =
        !command.enabled && command.pausedReason === "imported" ? { pausedReason: "imported" } : {};
      // An Undo names the change it undoes; the engine does nothing once that is superseded.
      const undoing = command.ifChange === undefined ? {} : { ifChange: command.ifChange };
      ({ made } = await client.command(kind, { checkInId: command.id, ...reason, ...undoing }));
    } catch (error) {
      return failed(error);
    }
    const back = await readBack(client, command.id);
    if (command.ifChange !== undefined && made.length === 0) return changedSince(back);
    // The engine that keeps deleted routines marks each change, for an Undo of it.
    if (back.status !== "saved" || client.state.connection.routineRestore !== true) return back;
    return { ...back, change: made[0] ?? null };
  },
  async setRoutineSkip(command, { client }) {
    const held = notSent(client, command.stamp, "canManage", command.listedOn);
    if (held !== null) return held;
    if (client.state.connection.routineSkip !== true) throw new NotAvailable();
    const { routines } = client.state;
    if (routines.status !== "loaded" || routines.listedOn !== command.listedOn)
      return { status: "not-sent", reason: "changed" };
    const { id, slot, skip, ifChange } = command;
    let made: string[];
    try {
      ({ made } = await client.command("checkin.skip", { checkInId: id, slot, skip, ifChange }));
    } catch (error) {
      if (error instanceof EngineRefusal && error.reason === CHANGED) return changedNow(client, id);
      return failed(error);
    }
    const back = await readBack(client, id);
    if (back.status !== "saved") return back;
    // Another device may even have undone and skipped the same time again.
    const change = made[0];
    if (change === undefined || back.routine.change !== change) return changedSince(back);
    return { ...back, change };
  },
  async confirmRoutineTeam(command, { client }) {
    const held = notSent(client, command.stamp, "canManage", command.listedOn);
    if (held !== null) return held;
    try {
      await client.command("checkin.confirmTeam", { checkInId: command.id, proof: command.proof });
    } catch (error) {
      return failed(error);
    }
    return readBack(client, command.id);
  },
  async keepRoutine(command, { client }) {
    const held = notSent(client, command.stamp, "canManage", command.listedOn);
    if (held !== null) return held;
    try {
      await client.command("checkin.keep", { checkInId: command.id });
      return { status: "kept" };
    } catch (error) {
      return failed(error);
    }
  },
  async runRoutineNow(command, { client, routineStarts }) {
    const held = notSent(client, command.stamp, "canOperate", command.listedOn);
    if (held !== null) return held;
    const { runGuard } = command;
    if ("runGuard" in command && !isRoutineRunGuard(runGuard))
      return { status: "not-sent", reason: "changed" };
    const past = command.pastWeekLimit === true && { pastWeekLimit: true as const };
    const payload = { checkInId: command.id, ...past };
    // A run may finish before the phone reconnects. Only another press sends the command
    // again, under the original id so the engine can return its first answer.
    const key = JSON.stringify([command.stamp.gatewayId, command.id, !!past, runGuard]);
    const previous = routineStarts?.get(key);
    if (previous?.pending) return previous.pending;
    if (routineStarts && !previous && routineStarts.size >= MAX_ROUTINES)
      return { status: "refused", error: "Too many routine starts are still unconfirmed." };
    const start = async (id?: string): Promise<RoutineRunNow> => {
      try {
        // An older engine ignores extra fields on checkin.run. Only the reviewed command
        // can check this guard, and a lost reply must never trigger an automatic retry.
        const { made, runOutcome } =
          runGuard !== undefined
            ? await client.commandOnce(
                "checkin.run.reviewed",
                { ...payload, runGuard },
                id ?? `run:${randomId()}`,
              )
            : id
              ? await client.commandOnce("checkin.run", payload, id)
              : await client.command("checkin.run", payload);
        // A remounted phone row can still show the old skip. Keep its start or retry
        // pending in the session until a read begun after confirmation finishes.
        const stale = () =>
          runGuard !== undefined && notSent(client, command.stamp, "canOperate", command.listedOn);
        const [record] = await Promise.all([
          routineStarts || runOutcome !== "sent" || !made?.length || stale()
            ? null
            : runMade(client, command.id, made, runGuard !== undefined),
          refresh(client, routineStarts !== undefined),
        ]);
        const run = stale() ? null : record;
        routineStarts?.delete(key);
        // Taken either way: an engine that doesn't say what became of it is never asked again.
        if (runOutcome === "skipped-busy") return { status: "already-running" };
        if (runOutcome !== "sent")
          return { status: "unknown", error: new OutcomeUnknownError().message };
        return {
          status: "started",
          runId: run?.id ?? null,
          ...(run?.taskId && { sessionKey: run.taskId }),
          ...(previous && { retried: true }),
        };
      } catch (error) {
        const result =
          runGuard !== undefined && error instanceof NotAvailable
            ? { status: "refused" as const, error: error.message }
            : failed(error);
        // A retry that never left the phone says nothing about the first press.
        if (
          id &&
          routineStarts?.has(key) &&
          (result.status === "unknown" || (previous && result.status === "not-sent"))
        )
          routineStarts.set(key, { id });
        else routineStarts?.delete(key);
        return result;
      }
    };
    if (!routineStarts) return start();
    const id = previous?.id ?? `run:${randomId()}`;
    const pending = start(id);
    routineStarts.set(key, { id, pending });
    return pending;
  },
  async removeRoutine(command, { client }) {
    const held = notSent(client, command.stamp, "canManage", command.listedOn);
    if (held !== null) return held;
    const { ifChange } = command;
    if (ifChange !== undefined && client.state.connection.routineGuards !== true)
      return { status: "not-sent", reason: "changed" };
    let made: string[];
    try {
      ({ made } = await client.command("checkin.remove", {
        checkInId: command.id,
        ...(ifChange === undefined ? {} : { ifChange }),
      }));
      client.store.update((state) => ({
        ...state,
        routines: {
          ...state.routines,
          routines: state.routines.routines.filter((each) => each.id !== command.id),
          revision: state.routines.revision + 1,
          removed: { id: command.id, ranOnce: false, runAt: null },
        },
      }));
      // Kept for Undo only by an engine that said so as it welcomed this connection.
      if (client.state.connection.routineRestore !== true) return { status: "removed" };
      const change = made[0];
      return change === undefined
        ? { status: "removed", restorable: true }
        : { status: "removed", restorable: true, change };
    } catch (error) {
      if (error instanceof EngineRefusal && error.reason === CHANGED) {
        // Kept: as it reads now, to be asked about again. Gone since, as without a guard.
        const now = await changedNow(client, command.id);
        if (now.status === "conflict") return now;
        if (now.status === "deleted") return { status: "refused", error: GONE };
      }
      return failed(error);
    }
  },
  // Undo of a delete: the routine as it was, with its runs, while the engine still keeps it.
  async restoreRoutine(command, { client }) {
    const held = notSent(client, command.stamp, "canManage", command.listedOn);
    if (held !== null) return held;
    let made: string[];
    try {
      const undoing = command.ifChange === undefined ? {} : { ifChange: command.ifChange };
      ({ made } = await client.command("checkin.restore", { checkInId: command.id, ...undoing }));
    } catch (error) {
      if (error instanceof EngineRefusal && error.reason === "unknown command")
        return { status: "unsupported" };
      if (error instanceof EngineRefusal && error.reason === NOT_KEPT) return { status: "gone" };
      return failed(error);
    }
    // Rebuilt: a read from before the delete could leave the list without it.
    await refresh(client, true).catch(() => undefined);
    // Put back and deleted again since: not this Undo's delete, so nothing was done.
    if (command.ifChange !== undefined && made.length === 0) return { status: "conflict" };
    return { status: "restored" };
  },
} satisfies Handlers;
