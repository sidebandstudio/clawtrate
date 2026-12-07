import type { EngineRecord } from "../record.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import type { CheckIn } from "./state.ts";

/** How often `start()` looks for runs that are due. */
export const TICK_MS = 5000;

/** The time and the timers the scheduler uses; tests pass one they move by hand. */
export interface SchedulerClock {
  now(): number;
  /** Calls `fn` after `ms`; what it returns cancels that. */
  after(ms: number, fn: () => void): () => void;
}

export interface CheckInScheduler {
  /** Fires every check-in that is due now; returns how many it decided. */
  tick(): number;
  start(): void;
  stop(): void;
  /** The last error a tick threw; the next tick tries again. */
  readonly lastError: unknown;
}

/**
 * The id a run is committed under: made from the check-in and its slot, so a tick that runs twice,
 * or two engines on one record, decide it once. Its prefix is one no client may use.
 */
export const fireCommandId = (checkInId: string, slot: number): string =>
  `${REPORT_ID_PREFIX}checkin:${checkInId}:${slot}`;

export function createCheckInScheduler(options: {
  record: EngineRecord;
  clock: SchedulerClock;
}): CheckInScheduler {
  const { record, clock } = options;
  let cancel: (() => void) | undefined;
  let lastError: unknown;

  const tick = (): number => {
    const now = clock.now();
    const answer = record.read("checkins.list", {});
    const listed = answer !== undefined && "value" in answer ? (answer.value as CheckIn[]) : [];
    let fired = 0;
    for (const { id, enabled, nextRunAt } of listed) {
      if (!enabled || nextRunAt === null || nextRunAt > now) continue;
      try {
        const payload = { checkInId: id, slot: nextRunAt };
        record.commit({ id: fireCommandId(id, nextRunAt), kind: "checkin.fire", payload, at: now });
        fired += 1;
      } catch (error) {
        lastError = error;
      }
    }
    return fired;
  };

  const loop = (): void => {
    cancel = clock.after(TICK_MS, () => {
      try {
        tick();
      } catch (error) {
        lastError = error;
      }
      if (cancel !== undefined) loop();
    });
  };

  return {
    tick,
    start() {
      if (cancel === undefined) loop();
    },
    stop() {
      cancel?.();
      cancel = undefined;
    },
    get lastError() {
      return lastError;
    },
  };
}
