import { Cron } from "croner";
import type { RoutineScheduleKind } from "../wire/frames.ts";

export type Schedule =
  | { kind: "once"; at: number }
  | { kind: "every"; ms: number; anchor: number }
  | { kind: "cron"; expression: string; timeZone: string };

/** A `cron` run this late still fires; a later one is recorded as missed. */
export const MISSED_GRACE_MS = 10 * 60_000;
/** The shortest `every`. */
export const MIN_EVERY_MS = 60_000;
/** The longest `every`: a year. */
export const MAX_EVERY_MS = 365 * 24 * 60 * 60_000;
/** The last time a date can hold. */
const MAX_TIME = 8.64e15;
/**
 * The shortest time between two runs of a check-in a bot made: checked as it is made and as it
 * fires, from its last planned run: a person's Run now counts for neither (#6701). A routine of
 * anyone's that the bot reschedules is held to it from that routine's last planned run,
 * and a time the bot sets in work a routine's run led to, from that run (`routineRunOf`). Turning a
 * routine on again is not: it runs at the times its schedule already had.
 */
export const BOT_MIN_EVERY_MS = 10 * 60_000;
/**
 * Whether a run at `next` comes sooner than that after one at `ran`, counted from the start of its
 * minute: a run is a few seconds late at times, and the bot is told, and gives, times to the minute.
 */
export const isTooSoonAfter = (next: number, ran: number): boolean =>
  next < ran - (ran % 60_000) + BOT_MIN_EVERY_MS;
/** A cron expression's fields: minute, hour, day of the month, month and day of the week. */
export const CRON_FIELDS = 5;

const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_TIME;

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
      if (typeof given.ms === "number" && given.ms > MAX_EVERY_MS) {
        return { refused: "Every is at most a year." };
      }
      if (!isTime(given.ms) || given.ms < MIN_EVERY_MS) {
        return { refused: "Every needs at least a minute." };
      }
      if (!isTime(given.anchor)) return { refused: "A time to count from is needed." };
      return { kind: "every", ms: given.ms, anchor: given.anchor };
    case "cron": {
      const { timeZone } = given;
      if (typeof given.expression !== "string" || typeof timeZone !== "string") {
        return { refused: "A cron schedule needs an expression and a time zone." };
      }
      const fields = given.expression.trim().split(/\s+/);
      if (fields.length !== CRON_FIELDS) {
        return {
          refused:
            "A cron expression has five fields: minute, hour, day of the month, month and day of the week.",
        };
      }
      const expression = fields.join(" ");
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

const DAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/**
 * The days a plain `<minute> <hour> * * <days>` expression runs on, in week order; or undefined.
 * Reads the days the Routines page reads: numbers, names, ranges, lists and steps.
 */
function plainDays(days: string): number[] | undefined {
  // A range that ends on Sunday ends on 7, as the cron library reads it.
  const numbered = days
    .replace(/-sun/gi, "-7")
    .replace(/sun|mon|tue|wed|thu|fri|sat/gi, (name) =>
      String(DAY_NAMES.indexOf(name.toLowerCase())),
    );
  const found = new Set<number>();
  for (const part of numbered.split(",")) {
    const range = /^(?:[*?]|0*([0-7])(?:-0*([0-7]))?)(?:\/0*([1-9]\d*))?$/.exec(part);
    if (range === null) return undefined;
    const from = Number(range[1] ?? 0);
    const to = Number(range[2] ?? range[1] ?? 7);
    if (to < from) return undefined;
    for (let day = from; day <= to; day += Number(range[3] ?? 1)) found.add(day % 7);
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * The minute, hour and days (0 Sunday to 6 Saturday, in week order) of a cron expression that runs
 * at one time of day on set days, as the Routines page writes one; undefined for any other.
 */
export function timeOnDays(
  expression: string,
): { minute: number; hour: number; days: number[] } | undefined {
  const parts = /^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/.exec(expression);
  const days = parts === null ? undefined : plainDays(parts[3]!);
  const [minute, hour] = [Number(parts?.[1]), Number(parts?.[2])];
  if (days === undefined || minute > 59 || hour > 23) return undefined;
  return { minute, hour, days };
}

/** A schedule's kind, as a routine's line names a change of it. */
export function scheduleKind(schedule: Schedule): RoutineScheduleKind {
  if (schedule.kind !== "cron") return schedule.kind;
  return timeOnDays(schedule.expression) === undefined ? "cron" : "days";
}

/** How many times `nextRun` asks the cron library before it gives up on a `cron`. */
const CRON_TRIES = 5000;

/**
 * The next time a `cron` runs, strictly after `after`. Each time on the clock runs once, by the
 * schedule's time zone:
 * - In the hour a clock goes back, a time that comes twice runs the first time only: a daily 01:30
 *   once, before the change; a quarter-hourly schedule at 01:00 to 01:45 before it, then at 02:00.
 * - In the hour a clock goes forward, a time that is not on the clock runs an hour later: a daily
 *   02:30 runs at 03:30 that day. A quarter-hourly schedule has no runs in that hour.
 * The library answers with a time before `after` when asked from the second pass of a repeated
 * hour; such an answer is stepped over along the schedule's own runs, never kept.
 */
function nextCron(schedule: Schedule & { kind: "cron" }, after: number): number | null {
  const cron = cronOf(schedule.expression, schedule.timeZone);
  let from = after;
  let last = Number.NEGATIVE_INFINITY;
  for (let tries = 0; tries < CRON_TRIES; tries++) {
    const answer = cron.nextRun(new Date(from))?.getTime() ?? null;
    if (answer === null || answer > after) return answer;
    // Walk on from that answer; if it did not move, a second on from where it was asked.
    from = answer > last ? answer : last + 1000;
    last = from;
  }
  return null;
}

/** How far back missed runs are recorded one by one. */
const MISSED_BACK_DAYS = 365;
/** A schedule due more often than this on a day has that day's first missed run alone. */
const MISSED_A_DAY = 4;
const DAY_MS = 24 * 60 * 60_000;

/** The first time after `from`, at the latest `to`, that is `there`, as every later one is. */
function edge(from: number, to: number, there: (at: number) => boolean): number {
  let [before, after] = [from, to];
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (there(middle)) after = middle;
    else before = middle;
  }
  return after;
}

/**
 * The runs of a `cron` due at `due` that nothing ran, oldest first, at `now`, when `slot` is the
 * one that fires instead (`slotToFire`), or null when none does. Each has a record of its own, at
 * most a year back (#6703). A schedule due all day long has one for each whole day without a run,
 * at that day's first: none for the day of `slot`, nor for that of its last run, `ranAt`.
 */
export function missedSlots(
  schedule: Schedule & { kind: "cron" },
  due: number,
  slot: number | null,
  now: number,
  ranAt: number | null,
): number[] {
  const end = slot === null ? now : slot - 1;
  const format = new Intl.DateTimeFormat("en-CA", { timeZone: schedule.timeZone });
  const day = (at: number) => format.format(at);
  const missed: number[] = [];
  const back = end - MISSED_BACK_DAYS * DAY_MS;
  let at = due > back ? due : nextRun(schedule, back);
  while (at !== null && at <= end) {
    const first = at;
    const today = day(first);
    // No day is longer than 25 hours, as the clocks change.
    const starts = edge(first - DAY_MS - 60 * 60_000, first, (each) => day(each) === today);
    const ends = edge(first, first + DAY_MS + 60 * 60_000, (each) => day(each) !== today);
    let onDay = 0;
    let each = nextRun(schedule, starts - 1);
    for (; each !== null && each < ends && onDay <= MISSED_A_DAY; onDay++)
      each = nextRun(schedule, each);
    if (onDay > MISSED_A_DAY) {
      const ran = [slot, ranAt].some((time) => time !== null && day(time) === today);
      if (!ran) missed.push(first);
      at = nextRun(schedule, ends - 1);
    } else
      for (; at !== null && at < ends && at <= end; at = nextRun(schedule, at)) missed.push(at);
  }
  return missed.length === 0 && slot === null ? [due] : missed;
}

/** The first run strictly after `after`, or null when there is none. */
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
      return nextCron(schedule, after);
  }
}

/**
 * The slot a run due at `due` fires as, at `now`, or null when it was missed. `once` and `every`
 * fire once, late. A `cron` run fires late only within the grace; past it, a later slot that is
 * itself within the grace fires instead.
 */
export function slotToFire(schedule: Schedule, due: number, now: number): number | null {
  if (schedule.kind !== "cron" || now - due <= MISSED_GRACE_MS) return due;
  const current = nextRun(schedule, now - MISSED_GRACE_MS - 1);
  return current !== null && current <= now && now - current <= MISSED_GRACE_MS ? current : null;
}
