// A read the gateway may answer if asked again is asked again, a few times further apart, while
// the connection it belongs to lasts. A gateway that is starting answers some reads
// `UNAVAILABLE` for a moment (its agent databases change hands during discovery, say); the same
// read a second later succeeds. A refusal (no scope, not found, invalid) is never asked again.
//
// What the gateway says of its answer (OpenClaw 2026.10.6 and 2026.11.10, docs/decisions.md):
// - It marks an answer that may succeed if asked again `retryable: true`, often with a
//   `retryAfterMs` and a `details.code` or `details.reason` saying why (starting up, a session's
//   access refreshing, a database still being inspected).
// - 2026.11.10 names storage failures in `details.code`. `unavailable` (the database connection
//   was lost; "Please retry") comes without the flag and passes. `SQLITE_FULL` (the disk is full)
//   comes with the flag and lasts until someone frees space. `SQLITE_BUSY` and `SQLITE_LOCKED`
//   pass when they are named.
// - Any other error a handler throws comes as `UNAVAILABLE` with no flag and no reason, in both
//   versions: the gateway doesn't say whether it passes. It is asked again within the same
//   bound, but never called passing.

import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { asRecord } from "./mapping.ts";

/** How many more times a read is asked, after the first. */
export const READ_AGAIN_TRIES = 4;
/** The wait before the first try again; each later wait doubles (1, 2, 4, 8 seconds). */
export const READ_AGAIN_MS = 1_000;
/** No wait is longer, whatever the gateway asks for (`retryAfterMs`). */
export const READ_AGAIN_MAX_MS = 8_000;

/** A reason the gateway names that passes, though it doesn't mark it retryable. */
function passingReason(reason: string): boolean {
  return reason === "unavailable" || reason === "SQLITE_BUSY" || reason === "SQLITE_LOCKED";
}

/** A reason that lasts until someone acts, though the gateway marks it retryable. */
function lastingReason(reason: string): boolean {
  return reason === "SQLITE_FULL";
}

/**
 * What an answer says about asking again: `passing`, the gateway says it may succeed soon;
 * `unclassified`, an `UNAVAILABLE` the gateway gives no reason for; `lasting`, anything else
 * (a refusal, a named lasting reason, or no answer from the gateway at all).
 */
export type AnswerKind = "passing" | "unclassified" | "lasting";

export function answerKind(error: unknown): AnswerKind {
  if (!(error instanceof GatewayProtocolRequestError)) return "lasting";
  const details = asRecord(error.details);
  const named = typeof details?.code === "string" ? details.code : details?.reason;
  const reason = typeof named === "string" ? named : null;
  if (reason !== null && lastingReason(reason)) return "lasting";
  if (error.retryable) return "passing";
  if (error.gatewayCode !== "UNAVAILABLE") return "lasting";
  if (reason === null) return details?.code === undefined ? "unclassified" : "lasting";
  return passingReason(reason) ? "passing" : "lasting";
}

/** Asked again: an answer the gateway marks as passing, or gives no reason for. */
export function askedAgain(error: unknown): boolean {
  return answerKind(error) !== "lasting";
}

/** What else `readAgain` asks again, and what else ends its waits (#1008). */
export type ReadAgainOptions<T> = {
  /**
   * An answer that says it isn't ready yet (`models.authStatus` while OpenClaw rebuilds its
   * account catalogue): asked again with the same waits as an answer that may pass. The last one,
   * when the tries are spent, is returned as it came.
   */
  notReady?: ((answer: T) => boolean) | undefined;
  /** Also ends a wait, as the connection's end does, and no try is made after it. */
  stop?: AbortSignal | undefined;
};

/**
 * Read, and while the answer may pass (`askedAgain`, or `notReady`) and `current()` holds (the
 * same connection, the same gateway), read again after a growing wait, at most `tries` more
 * times. Anything else, or the last answer, is thrown or returned as it came. A wait ends early
 * when `ended` or `stop` is aborted (the connection it belongs to has ended, or what waited has
 * gone), and no try is made after it. Each wait takes its listeners off when it ends, either way,
 * so nothing builds up on a connection that lasts.
 */
export async function readAgain<T>(
  read: () => Promise<T>,
  current: () => boolean,
  options: {
    tries?: number | undefined;
    firstMs?: number | undefined;
    ended?: AbortSignal | undefined;
  } & ReadAgainOptions<T> = {},
): Promise<T> {
  const tries = options.tries ?? READ_AGAIN_TRIES;
  const firstMs = options.firstMs ?? READ_AGAIN_MS;
  const signals = [options.ended, options.stop].filter((each) => each !== undefined);
  const stopped = () => signals.some((each) => each.aborted);
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      if (stopped()) return resolve();
      const done = () => {
        clearTimeout(timer);
        for (const each of signals) each.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      for (const each of signals) each.addEventListener("abort", done, { once: true });
    });
  for (let attempt = 0; ; attempt += 1) {
    let answer: T;
    try {
      answer = await read();
    } catch (error) {
      if (attempt >= tries || !askedAgain(error) || !current() || stopped()) throw error;
      const asked = (error as GatewayProtocolRequestError).retryAfterMs ?? 0;
      await wait(Math.min(Math.max(firstMs * 2 ** attempt, asked), READ_AGAIN_MAX_MS));
      if (!current() || stopped()) throw error;
      continue;
    }
    if (attempt >= tries || !options.notReady?.(answer) || !current() || stopped()) return answer;
    await wait(Math.min(firstMs * 2 ** attempt, READ_AGAIN_MAX_MS));
    if (!current() || stopped()) return answer;
  }
}

/**
 * OpenClaw 2026.12.1's refusal of an account read while its worker rebuilds the model catalogue
 * the read began on, for about a quarter of a second after a sign-in saves: `UNAVAILABLE`, not
 * marked retryable, no reason, in the words "prepared model runtime catalog generation was
 * superseded for <the bot's folder>". The same read asked again is answered. 2026.11's
 * "prepared model runtime publication was superseded" is not this: 2026.11.11 and 2026.11.12
 * keep refusing it for minutes after a sign-in (docs/decisions.md, #1008), so it is not asked
 * again.
 */
const SUPERSEDED = /\bprepared model runtime catalog generation was superseded\b/;

export function supersededRefusal(error: unknown): boolean {
  return (
    error instanceof GatewayProtocolRequestError &&
    error.gatewayCode === "UNAVAILABLE" &&
    SUPERSEDED.test(error.message)
  );
}

/** How many more times a read refused as superseded is asked. */
export const SUPERSEDED_TRIES = 3;
/** The wait before each of them. */
export const SUPERSEDED_WAIT_MS = 500;

/**
 * Read, and while the gateway refuses it as superseded (`supersededRefusal`) and `current()`
 * holds, read again after `waitMs`, at most `tries` more times. Any other answer, or the last
 * refusal, is returned or thrown as it came. A wait ends early when `ended` is aborted, and no try
 * is made after it.
 */
export async function askedAgainWhenSuperseded<T>(
  read: () => Promise<T>,
  current: () => boolean,
  options: { tries?: number; waitMs?: number; ended?: AbortSignal | undefined } = {},
): Promise<T> {
  const tries = options.tries ?? SUPERSEDED_TRIES;
  const waitMs = options.waitMs ?? SUPERSEDED_WAIT_MS;
  const ended = options.ended;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await read();
    } catch (error) {
      if (attempt >= tries || !supersededRefusal(error) || !current() || ended?.aborted)
        throw error;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          ended?.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, waitMs);
        ended?.addEventListener("abort", done, { once: true });
      });
      if (!current() || ended?.aborted) throw error;
    }
  }
}
