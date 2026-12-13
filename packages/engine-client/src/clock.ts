// The time and the timers the client uses, and how long it waits before each reconnect.

/** Tests pass one they move by hand. */
export interface EngineClock {
  now(): number;
  /** Calls `fn` after `ms`; what it returns cancels that. */
  after(ms: number, fn: () => void): () => void;
}

export const SYSTEM_CLOCK: EngineClock = {
  now: () => Date.now(),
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

/** The first wait before a reconnect; each failed one doubles it, up to `RETRY_MAX_MS`. */
export const RETRY_FIRST_MS = 500;
export const RETRY_MAX_MS = 30_000;

export const retryWait = (attempt: number): number =>
  Math.min(RETRY_FIRST_MS * 2 ** attempt, RETRY_MAX_MS);
