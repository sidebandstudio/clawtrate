// A turn whose input never went to its agent carries on after the engine restarts, however it
// restarted: an update, a crash, the computer starting again, its service restarted, or the app
// quit and opened again. Its start is put back where it was in its task's lane, and goes once. A
// turn whose input may have gone, or did, ends stopped as before: nothing it may have done is done
// again. What says which is its attempt's phase (`turn_attempts`), never whether its message was
// handed over: that mark is also set by a steer, and a turn's items and requests count for it too.
import { randomUUID } from "node:crypto";
import type { StateView, Turn } from "../types.ts";
import type { RecoveryReason, TurnRecovery } from "../wire/frames.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";

/**
 * How long a task's next run waits after one whose agent program ended by itself. A computer that
 * shuts down or signs out can end that program well before the engine, and a program started then
 * ends too: this outlasts it, so what waits is there for the next start.
 */
export const PROGRAM_ENDED_WAIT_MS = 20_000;
/** A turn whose program can't be started goes again until this long after that end, then fails. */
export const PROGRAM_STARTS_WITHIN_MS = 60_000;

/** When what waited for `turn` may go, if its program ended by itself. */
export const waitsUntil = (turn: Turn | undefined): number | undefined =>
  turn?.failureKind === "process-ended" && turn.endedAt !== null
    ? turn.endedAt + PROGRAM_ENDED_WAIT_MS
    : undefined;

/**
 * The time `turn` has to start: `from` when the program of its task's run before it ended by itself,
 * and `sent` when `turn` was queued. Undefined when it has none. A run stopped before it was given
 * anything says nothing of that, so the one before it counts. A run that failed before it was given
 * anything leaves that time only to what waited behind it then: a message sent since fails at once.
 */
function timeToStart(state: StateView, turn: Pick<Turn, "id">) {
  let before = state.turnBefore(turn.id);
  while (before?.status === "stopped" && !before.handed) before = state.turnBefore(before.id);
  const sent = state.turn(turn.id)?.createdAt;
  if (before?.failureKind !== "process-ended" || before.endedAt === null || sent === undefined)
    return undefined;
  return before.handed || sent <= before.endedAt ? { from: before.endedAt, sent } : undefined;
}

/**
 * Whether `turn`, whose program couldn't be started at `at`, waits to go again rather than fails:
 * its task's run before it ended with its program a short while ago, so what ended that one may
 * still keep any from starting. Only for a turn whose input was never given.
 */
export function startsLater(state: StateView, turn: Pick<Turn, "id">, at: number): boolean {
  const time = timeToStart(state, turn);
  return time !== undefined && at - time.from < PROGRAM_STARTS_WITHIN_MS;
}

/**
 * Whether `turn`, which `startsLater` lets wait no more, was there in its time to start. It then ends
 * as one whose program ended, so that the next one waiting has a time of its own.
 */
export function waitedToStart(state: StateView, turn: Pick<Turn, "id">): boolean {
  const time = timeToStart(state, turn);
  return time !== undefined && time.sent - time.from < PROGRAM_STARTS_WITHIN_MS;
}

/** Restarts that put the same turn back with nothing to show between them, at most, in... */
export const MAX_RECOVERIES = 3;
/** ...this long; a turn put back once more stops and waits for the person. */
export const RECOVERY_WINDOW_MS = 5 * 60_000;

/**
 * Whether the input of `turn` is still to be given to its agent: it waits to begin, or its attempt
 * did, or was put back, and got no further. A turn an engine from before attempts began has none,
 * so nothing proves that of it.
 */
export function inputWaits(state: StateView, turn: Turn): boolean {
  if (turn.status !== "running") return turn.status === "queued";
  const phase = state.attempt(turn.id)?.phase;
  return phase === "claimed" || phase === "queued";
}

/**
 * Whether a restart at `at` puts `turn` back to go again: left by a process that ended with its
 * input never given, a turn of this engine's own, not asked to stop, its task there and not
 * archived, within its time limit, and put back fewer than `MAX_RECOVERIES` times in
 * `RECOVERY_WINDOW_MS` with nothing to show between.
 */
export function recoverable(state: StateView, turn: Turn, at: number): boolean {
  if (turn.worksOn !== undefined || !mayGoAgain(state, turn, at)) return false;
  if (!inputWaits(state, turn)) return false;
  const start = state.turnStart(turn.id);
  // Never begun, it was taken by the process that ended. Begun, it is still its start's to run,
  // taken or put back at a close.
  if (turn.status === "queued" ? start !== "running" : start === undefined) return false;
  return state.recoveriesSince(turn.id, at - RECOVERY_WINDOW_MS) < MAX_RECOVERIES;
}

/**
 * How long the turn `turnId` has worked by `at`, from when it first began: the time this computer
 * was awake since. By the wall clock where that isn't known, or the computer started again since.
 */
export function ranFor(state: StateView, turnId: string, at: number): number {
  const first = state.firstAttempt(turnId)?.startedAt;
  if (first === null || first === undefined) return 0;
  const byClock = Math.max(0, at - first);
  const then = state.awakeAt(turnId);
  const now = state.awake?.sinceStart();
  if (then === undefined || now === undefined) return byClock;
  return now.up < byClock || now.awake < then ? byClock : now.awake - then;
}

/**
 * Whether the turn `turnId` has worked for its time limit by `at` (`ranFor`). Undefined while only
 * the wall clock says so and how long this computer was awake is still being read.
 */
export function pastLimit(state: StateView, turnId: string, at: number): boolean | undefined {
  if (ranFor(state, turnId, at) < state.settings().turnLimitMinutes * 60_000) return false;
  const { awake } = state;
  const unread = awake?.sinceStart() === undefined && awake?.looking() === true;
  return unread && state.awakeAt(turnId) !== undefined ? undefined : true;
}

/**
 * Whether `turn` may still go at `at`, checked when a restart puts it back and again whenever it
 * is about to go: not asked to stop, its task there and not archived, within its time limit from
 * when it first began, as far as that is known (`pastLimit`).
 */
export function mayGoAgain(state: StateView, turn: Turn, at: number): boolean {
  if (turn.stopRequested) return false;
  const task = state.task(turn.taskId);
  if (task === undefined || task.archivedAt !== null) return false;
  return pastLimit(state, turn.id, at) !== true;
}

/** What a turn's attempt runs on. */
export interface RunsOn {
  subscriptionId: string;
  model: string | null;
  folder: string;
}

/**
 * Why a turn a restart put back while it ran can't go again on `on`, or undefined when it can: its
 * bot moved to another subscription, model or folder since it began, or its subscription's folder
 * is not the one it began in.
 */
export function whyNotResumed(state: StateView, turn: Turn, on: RunsOn): string | undefined {
  const first = state.firstAttempt(turn.id);
  if (first === undefined) return "never began";
  if (first.subscriptionId !== on.subscriptionId) return "subscription";
  if (first.model !== on.model) return "model";
  if (first.folder !== on.folder) return "folder";
  const subscription = state.subscription(on.subscriptionId);
  if (subscription !== undefined && subscription.home !== null) {
    const recorded = state.turnHome(turn.id);
    if (subscription.homeChanged || recorded === null || subscription.homeIdentity !== recorded) {
      return "home";
    }
  }
  return undefined;
}

/** Whether the subscription `id`'s sign-in folder is not the one the turn `turnId` began in. */
function homeMoved(state: StateView, turnId: string, id: string): boolean {
  const subscription = state.subscription(id);
  if (subscription === undefined || subscription.home === null) return false;
  const recorded = state.turnHome(turnId);
  return subscription.homeChanged || recorded === null || subscription.homeIdentity !== recorded;
}

/**
 * Every reason `turn` can't go again on `on`, as `whyNotResumed` finds the first: its `account`
 * (another subscription, or its sign-in folder changed), its `model`, its working `folder`.
 */
export function movedReasons(state: StateView, turn: Turn, on: RunsOn): RecoveryReason[] {
  const first = state.firstAttempt(turn.id);
  if (first === undefined) return [];
  const reasons: RecoveryReason[] = [];
  if (first.model !== on.model) reasons.push("model");
  if (first.subscriptionId !== on.subscriptionId || homeMoved(state, turn.id, on.subscriptionId)) {
    reasons.push("account");
  }
  if (first.folder !== on.folder) reasons.push("folder");
  return reasons;
}

/**
 * What a restart at `at` can say of `turn` without its bot resolved: its `account` changed (another
 * subscription, or its sign-in folder), its `model` changed to one chosen by name, its time limit
 * passed, or it was put back `MAX_RECOVERIES` times in `RECOVERY_WINDOW_MS`.
 */
export function restartReasons(state: StateView, turn: Turn, at: number): RecoveryReason[] {
  const reasons: RecoveryReason[] = [];
  const first = state.firstAttempt(turn.id);
  const task = state.task(turn.taskId);
  const bot = task === undefined ? undefined : state.bot(task.botId);
  if (first !== undefined && task !== undefined && bot !== undefined) {
    const sent = state.sentFor(turn.id);
    const chosen = sent === undefined ? (task.model ?? bot.model) : sent.model;
    if (chosen !== null && chosen !== first.model) reasons.push("model");
    const now = sent?.subscription ?? bot.subscription ?? bot.agent;
    if (
      first.subscriptionId !== null &&
      (first.subscriptionId !== now || homeMoved(state, turn.id, now))
    ) {
      reasons.push("account");
    }
  }
  if (pastLimit(state, turn.id, at) === true) reasons.push("time-limit");
  if (
    state.attempt(turn.id)?.phase !== undefined &&
    state.recoveriesSince(turn.id, at - RECOVERY_WINDOW_MS) >= MAX_RECOVERIES
  ) {
    reasons.push("restarts");
  }
  return reasons;
}

/**
 * What a restart at `at` keeps on `turn`, which it ends rather than carries on (`TurnRecovery`):
 * undefined for a turn a person stopped or whose task is archived (an ordinary stop), and for a
 * queued one with no attempt kept. A running turn with none, which an engine from before attempts
 * began, is work whose outcome is unknown: nothing proves its message never went. `reasons`, when
 * given, are why it was not carried on; else they are found.
 */
export function restartSummary(
  state: StateView,
  turn: Turn,
  at: number,
  reasons?: readonly RecoveryReason[],
): TurnRecovery | undefined {
  if (!showsRestart(state, turn)) return undefined;
  const attempt = state.attempt(turn.id);
  if (attempt === undefined && turn.status !== "running") return undefined;
  const why = [...(reasons ?? restartReasons(state, turn, at))];
  const common = {
    generation: attempt?.generation ?? 1,
    at,
    ...(why.length > 0 && { reasons: why }),
  };
  const asking = state
    .openRequests(turn.taskId)
    .some((request) => request.turnId === turn.id && request.kind === "question");
  if (asking) return { ...common, outcome: "waiting" };
  if (attempt?.phase === "claimed" || attempt?.phase === "queued") {
    return { ...common, outcome: "not-resumed" };
  }
  const output = state.turnOutput(turn.id);
  const item = output.unfinishedItem ?? output.lastItem;
  return {
    ...common,
    outcome: "unknown",
    ...(output.unfinishedItem !== undefined && { action: true as const }),
    ...(item !== undefined
      ? { boundary: { item } }
      : output.lastMessage !== undefined
        ? { boundary: { message: output.lastMessage } }
        : {}),
  };
}

/**
 * Whether a restart's end of `turn` is said as one: not when a person asked it to stop, which stays
 * an ordinary stop, nor when its task is archived or gone.
 */
export function showsRestart(state: StateView, turn: Turn): boolean {
  if (turn.stopRequested) return false;
  const task = state.task(turn.taskId);
  return task !== undefined && task.archivedAt === null;
}

/** What a start writes before anything runs, in this order. The first is decided once a record, at
 * its first start on a version that has it: its receipt, which is never pruned, says so. It is kept
 * where nothing had to end too. Without it the next start would be the first, and would end a
 * person's request whose source was deleted since, which this version knows as theirs. */
export const atStart = () => [
  { id: `${REPORT_ID_PREFIX}orphaned`, kind: "turns.orphaned" },
  { id: `${REPORT_ID_PREFIX}recover:${randomUUID()}`, kind: "turns.recover" },
];

const RESEND = "Send it again if you still want it.";

/**
 * Why what a bot asked for in `turn` ends unstarted at an update: the task it was asked from, or the
 * bot that asked, was deleted, and an engine from before kept nothing to say whose work it was. That
 * is a task's first message from a tool, what a bot writes to a task of its own, or an answer that
 * comes back. Never what a person wrote or handed on, nor a routine's run. An archived task is there.
 */
export function orphaned(state: StateView, turn: Pick<Turn, "messageId">): string | undefined {
  const message = state.message(turn.messageId);
  if (message === undefined || message.checkInId !== null || state.sentByClient(message.id))
    return undefined;
  const opened = message.ordinal === 1 ? state.task(message.taskId)?.startedBy : undefined;
  const taskId = message.fromTask ?? opened?.taskId;
  if (taskId === undefined) return undefined;
  if (state.task(taskId) === undefined)
    return `The chat this came from was deleted before it started. ${RESEND}`;
  const botId = message.fromBot ?? opened?.botId;
  const bot = botId === undefined ? undefined : state.bot(botId);
  return bot === undefined || bot.status === "removed"
    ? `The bot that asked for this was deleted before it started. ${RESEND}`
    : undefined;
}
