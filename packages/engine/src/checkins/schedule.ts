import { Cron } from "croner";

export type Schedule =
  | { kind: "once"; at: number }
  | { kind: "every"; ms: number; anchor: number }
  | { kind: "cron"; expression: string; timeZone: string };

/** A `cron` run this late still fires; a later one is recorded as missed. */
export const MISSED_GRACE_MS = 10 * 60_000;
/** The shortest `every`. */
export const MIN_EVERY_MS = 60_000;

const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function cronOf(expression: string, timeZone: string): Cron {
  return new Cron(expression, { timezone: timeZone, paused: true });
}

/** The schedule a payload gives, or the reason it is not one. */
export function parseSchedule(value: unknown): Schedule | { refused: string } {
  const given = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  switch (given.kind) {
    case "once":
      return isTime(given.at) ? { kind: "once", at: given.at } : { refused: "A time is needed." };
    case "every":
      if (!isTime(given.ms) || given.ms < MIN_EVERY_MS) {
        return { refused: "Every needs at least a minute." };
      }
      if (!isTime(given.anchor)) return { refused: "A time to count from is needed." };
      return { kind: "every", ms: given.ms, anchor: given.anchor };
    case "cron": {
      const { expression, timeZone } = given;
      if (typeof expression !== "string" || typeof timeZone !== "string") {
        return { refused: "A cron schedule needs an expression and a time zone." };
      }
      try {
        new Intl.DateTimeFormat("en", { timeZone });
        cronOf(expression, timeZone);
      } catch {
        return { refused: "That cron schedule cannot be read." };
      }
      return { kind: "cron", expression, timeZone };
    }
    default:
      return { refused: "A schedule is once, every or cron." };
  }
}

/** The first run after `after`, or null when there is none. */
export function nextRun(schedule: Schedule, after: number): number | null {
  switch (schedule.kind) {
    case "once":
      return schedule.at > after ? schedule.at : null;
    case "every": {
      const { ms, anchor } = schedule;
      if (anchor > after) return anchor;
      // The next multiple of the interval from the anchor: never a burst of the ones gone by.
      return anchor + (Math.floor((after - anchor) / ms) + 1) * ms;
    }
    case "cron":
      return (
        cronOf(schedule.expression, schedule.timeZone).nextRun(new Date(after))?.getTime() ?? null
      );
  }
}

/**
 * The slot a run due at `due` fires as, at `now`, or null when it was missed. `once` and `every`
 * fire once, late. A `cron` run fires late only within the grace; past it, a later slot the engine
 * is back in time for fires instead.
 */
export function slotToFire(schedule: Schedule, due: number, now: number): number | null {
  if (schedule.kind !== "cron" || now - due <= MISSED_GRACE_MS) return due;
  const current = nextRun(schedule, now - MISSED_GRACE_MS - 1);
  return current !== null && current <= now ? current : null;
}
