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
/**
 * The waits of a read asked again every time, added up, when the gateway names no longer wait
 * (`retryAfterMs`): 1 + 2 + 4 + 8 seconds.
 */
export const READ_AGAIN_WAIT_MS = Array.from({ length: READ_AGAIN_TRIES }, (_, attempt) =>
  Math.min(READ_AGAIN_MS * 2 ** attempt, READ_AGAIN_MAX_MS),
).reduce((sum, each) => sum + each, 0);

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

/** How the waits of `readAgain` are told apart from the gateway's: what may end them early. */
export type ReadAgainOptions<T> = {
  /**
   * An answer that says it isn't ready yet (`models.authStatus` while OpenClaw rebuilds its
   * account catalogue): asked again within the same bound, as an answer that may pass is. The
   * last one, when the bound is spent, is returned as it came.
   */
  notReady?: ((answer: T) => boolean) | undefined;
  /** Also ends a wait, as the connection's end does (the screen that waited has gone). */
  stop?: AbortSignal | undefined;
  /**
   * Sends each read after the first, when its turn comes: a line that several reads share, so
   * their reads again go out one at a time and in the order they were asked (#1008).
   */
  line?: (<A>(send: () => Promise<A>) => Promise<A>) | undefined;
  /**
   * A newer read of the same thing, begun since this one (a Check again): this read is not asked
   * again but takes that read's answer, so the two never wait side by side.
   */
  join?: (() => Promise<T> | null) | undefined;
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
  const settle = (sent: Promise<T>): Promise<Outcome<T>> =>
    sent.then(
      (answer) => ({ ok: true, answer }),
      (error: unknown) => ({ ok: false, error }),
    );
  // The first read goes at once; each one after it takes its turn in `line`, if one is given,
  // and isn't sent when its turn comes after its connection or its wait has ended.
  // A newer read is joined outside the line, so a line of reads never waits on itself.
  const again = () =>
    (options.line ?? ((send) => send()))<Outcome<T> | { newer: Promise<T> } | null>(() => {
      if (!current() || stopped()) return Promise.resolve(null);
      const newer = options.join?.();
      return newer ? Promise.resolve({ newer }) : settle(read());
    });
  let last = await settle(read());
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const passing = last.ok ? options.notReady?.(last.answer) === true : askedAgain(last.error);
    if (!passing || !current() || stopped()) break;
    const asked = last.ok ? 0 : ((last.error as GatewayProtocolRequestError).retryAfterMs ?? 0);
    await wait(Math.min(Math.max(firstMs * 2 ** attempt, asked), READ_AGAIN_MAX_MS));
    if (!current() || stopped()) break;
    const newer = options.join?.();
    const next = newer ? { newer } : await again();
    if (!next) break;
    if ("newer" in next) {
      last = await settle(next.newer);
      break;
    }
    last = next;
  }
  if (last.ok) return last.answer;
  throw last.error;
}

/** A read's answer or its error, as it came. */
type Outcome<T> = { ok: true; answer: T } | { ok: false; error: unknown };
