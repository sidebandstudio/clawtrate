// How the first-run check rides out a slow runner (#1316). Only the check's own commands are tried
// again: a window or process list, and the fixture's account save. A press, a read of the app and
// anything the walk asserts about a person's path are never repeated or loosened here.
import { setTimeout as sleep } from "node:timers/promises";

/**
 * The pauses between tries of one window or process list: four tries in all, over at least 14 s
 * of pauses, plus each try's own limit (10 s for the window list, 5 s for the process list).
 */
export const OBSERVATION_PAUSES_MS = [2_000, 4_000, 8_000] as const;

/** Which list of a system sample failed after its last try, and how: fixed words, public. */
export const OBSERVATION_FAILURES = [
  "window-list-timeout",
  "window-list-failed",
  "process-list-timeout",
  "process-list-failed",
] as const;
export type ObservationFailure = (typeof OBSERVATION_FAILURES)[number];

/** A list that failed every try. Its message, with the command's own error, stays on the runner. */
export class ObservationError extends Error {
  readonly failure: ObservationFailure;
  constructor(failure: ObservationFailure, message: string) {
    super(message);
    this.failure = failure;
  }
}

/** A command `execFile` ended at its own time limit: it kills the child and says so. */
export function timedOut(error: unknown): boolean {
  return typeof error === "object" && error !== null && "killed" in error && error.killed === true;
}

/**
 * One list of a system sample, tried again after each pause while it fails or times out. Every
 * try is the whole list, so a sample is complete or the walk stops: none is skipped.
 */
export async function listWithRetries<T>(
  list: "window-list" | "process-list",
  attempt: () => Promise<T>,
  onRetry: () => void,
  pauses: readonly number[] = OBSERVATION_PAUSES_MS,
  wait: (ms: number) => Promise<unknown> = sleep,
): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (tries > pauses.length) {
        const timeout = timedOut(error);
        throw new ObservationError(
          `${list}-${timeout ? "timeout" : "failed"}`,
          `The ${list} ${timeout ? "timed out" : "failed"} ${tries} times; last: ${String(error)}`,
        );
      }
      onRetry();
      await wait(pauses[tries - 1]!);
    }
  }
}

/**
 * How long the fixture keeps trying to save the scripted account while the gateway restarts for
 * its config: the walk's own wait for the gateway to return, more than three times the 45 s the
 * app waits before it says the gateway hasn't reconnected (`FIRST_BOT_RECONNECT_WAIT_MS`).
 */
export const ACCOUNT_SAVE_PATIENCE_MS = 150_000;

/** The pause before the account save is tried again. */
export const ACCOUNT_SAVE_PAUSE_MS = 2_000;

/**
 * Tries the save again after a pause while it fails, until `deadline`; each try gets the time
 * left. The save writes the same profile and the same config each time, so repeating a failed
 * one is safe; a save that succeeded is never repeated. Resolves to the number of tries.
 */
export async function saveWithPatience(
  attempt: (timeoutMs: number) => Promise<void>,
  deadline: number,
  onRetry: () => void,
  now: () => number = () => performance.now(),
  wait: (ms: number) => Promise<unknown> = sleep,
  pause = ACCOUNT_SAVE_PAUSE_MS,
): Promise<number> {
  for (let tries = 1; ; tries += 1) {
    try {
      await attempt(Math.max(1_000, deadline - now()));
      return tries;
    } catch (error) {
      if (now() + pause >= deadline) {
        throw new Error(`The account save failed ${tries} times; last: ${String(error)}`, {
          cause: error,
        });
      }
      onRetry();
      await wait(pause);
    }
  }
}
