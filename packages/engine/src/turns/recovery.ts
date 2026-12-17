// A turn whose input never went to its agent carries on after the engine restarts, however it
// restarted: an update, a crash, the computer starting again, its service restarted, or the app
// quit and opened again. Its start is put back where it was in its task's lane, and goes once. A
// turn whose input may have gone, or did, ends stopped as before: nothing it may have done is done
// again. What says which is its attempt's phase (`turn_attempts`), never whether its message was
// handed over: that mark is also set by a steer, and a turn's items and requests count for it too.
import type { StateView, Turn } from "../types.ts";

/** Restarts that put the same turn back with nothing to show between them, at most, in... */
export const MAX_RECOVERIES = 3;
/** ...this long; a turn put back once more stops and waits for the person. */
export const RECOVERY_WINDOW_MS = 5 * 60_000;

/**
 * Whether a restart at `at` puts `turn` back to go again: left by a process that ended with its
 * input never given, a turn of this engine's own, not asked to stop, its task there and not
 * archived, within its time limit, and put back fewer than `MAX_RECOVERIES` times in
 * `RECOVERY_WINDOW_MS` with nothing to show between.
 */
export function recoverable(state: StateView, turn: Turn, at: number): boolean {
  if (turn.worksOn !== undefined || !mayGoAgain(state, turn, at)) return false;
  const start = state.turnStart(turn.id);
  if (turn.status === "queued") {
    // Taken by the process that ended, and never begun.
    if (start !== "running") return false;
  } else {
    // Begun, its input never given: still its start's to run, taken or put back at a close.
    const attempt = state.attempt(turn.id);
    if (attempt?.phase !== "claimed" && attempt?.phase !== "queued") return false;
    if (start === undefined) return false;
  }
  return state.recoveriesSince(turn.id, at - RECOVERY_WINDOW_MS) < MAX_RECOVERIES;
}

/**
 * Whether `turn` may still go at `at`, checked when a restart puts it back and again whenever it
 * is about to go: not asked to stop, its task there and not archived, within its time limit from
 * when it first began.
 */
export function mayGoAgain(state: StateView, turn: Turn, at: number): boolean {
  if (turn.stopRequested) return false;
  const task = state.task(turn.taskId);
  if (task === undefined || task.archivedAt !== null) return false;
  const first = state.firstAttempt(turn.id)?.startedAt;
  const limit = state.settings().turnLimitMinutes * 60_000;
  return first === null || first === undefined || at - first < limit;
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
