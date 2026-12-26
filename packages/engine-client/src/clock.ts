// The time and the timers the client uses, and how long it waits before each reconnect.

/** Tests pass one they move by hand. */
export interface EngineClock {
  /** The wall clock: for timestamps only, since a person or the system may step it. */
  now(): number;
  /**
   * A monotonic count of milliseconds, which only moves forward, as time passes: what the engine's
   * silence is measured by (`liveness`). Without it, the system's own monotonic clock.
   */
  elapsed?(): number;
  /** Calls `fn` after `ms`; what it returns cancels that. */
  after(ms: number, fn: () => void): () => void;
}

/** The platform's monotonic clock (Node's and React Native's `performance`). */
export const monotonic = (): number =>
  (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now();

export const SYSTEM_CLOCK: EngineClock = {
  now: () => Date.now(),
  elapsed: monotonic,
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * An engine on an open connection that has sent nothing this long is asked with a `ping`, and
 * again each time as long after while it stays silent (#2576).
 */
export const PING_AFTER_MS = 10_000;
/**
 * One that has sent no frame at all for this long, since its last or since a dial after the first
 * welcome, is let go as gone silent.
 */
export const SILENT_MS = 45_000;
/**
 * A look that comes strictly more than this late means this process stalled (a sleep, a hold), not
 * the engine: the engine is asked once and given `RESUME_MS` from then, if that is later than its
 * deadline, once in a silence.
 */
export const STALL_MS = 5_000;
export const RESUME_MS = 10_000;
/**
 * How long an engine on another computer, asked because there is a reason to doubt the connection
 * (`EngineClient.lookNow`), may say nothing before a second connection is tried, and again before
 * the first is let go once that one opened. One on this computer has `SILENT_MS` alone: no network
 * lies between that can go, only an engine that is busy.
 */
export const ASKED_MS = 5_000;
/** A message sent this long after the last frame is such a reason. */
export const QUIET_MS = 3_000;

/** The first wait before a reconnect; each failed one doubles it, up to `RETRY_MAX_MS`. */
export const RETRY_FIRST_MS = 500;
export const RETRY_MAX_MS = 30_000;

export const retryWait = (attempt: number): number =>
  Math.min(RETRY_FIRST_MS * 2 ** attempt, RETRY_MAX_MS);

/**
 * The wait before each reconnect while the engine restarts on its own update (`engineUpdate`), the
 * same every time, so the client is back about this soon after the engine is.
 */
export const RESTART_RETRY_MS = 1_000;
