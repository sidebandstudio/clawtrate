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
 * The shortest time between two runs of a check-in a bot made: checked when made, changed and
 * fired, from its last planned run: a person's Run now counts for neither (#6701). A routine of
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

export const isTime = (value: unknown): value is number =>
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

export const sameSchedule = (a: Schedule, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * The values a cron field of numbers (minute or hour) takes, from 0 to `max`. A part it cannot read
 * is taken as every value, so the gap it gives is never longer than the real one.
 */
function fieldValues(field: string, max: number): number[] {
  const values = new Set<number>();
  for (const part of field.split(",")) {
    const match = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (match === null) return Array.from({ length: max + 1 }, (_, value) => value);
    const step = Number(match[4] ?? 1);
    const from = match[2] === undefined ? 0 : Number(match[2]);
    const to =
      match[3] !== undefined ? Number(match[3]) : match[2] === undefined || match[4] ? max : from;
    for (let value = from; value <= Math.min(to, max); value += Math.max(step, 1))
      values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

/**
 * The shortest gap between two runs of the schedule on the clock, in any year: from its minute and
 * hour fields and whether it runs on consecutive dates (a change of the clock is left to the check at each fire).
 */
export function shortestGap(schedule: Schedule): number | undefined {
  if (schedule.kind === "once") return undefined;
  if (schedule.kind === "every") return schedule.ms;
  const [minuteField = "*", hourField = "*"] = schedule.expression.split(" ");
  const minutes = fieldValues(minuteField, 59);
  const hours = new Set(fieldValues(hourField, 23));
  const first = minutes[0] ?? 0;
  const last = minutes.at(-1) ?? 0;
  let gap = Infinity;
  for (let index = 1; index < minutes.length; index++) {
    gap = Math.min(gap, (minutes[index] as number) - (minutes[index - 1] as number));
  }
  const acrossHour = 60 - last + first;
  for (const hour of hours) if (hours.has(hour + 1)) gap = Math.min(gap, acrossHour);
  if (acrossHour < gap && hours.has(23) && hours.has(0) && consecutiveDates(schedule.expression)) {
    gap = acrossHour;
  }
  return gap === Infinity ? undefined : gap * 60_000;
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

/** Only a run on the very next date can follow the last hour across midnight. */
function consecutiveDates(expression: string): boolean {
  const [, , date, month, weekday] = expression.split(" ");
  if (date === "*" && weekday !== undefined) {
    const days = plainDays(weekday);
    if (days !== undefined) return days.some((day) => days.includes((day + 1) % 7));
  }

  // Let the scheduler combine day-of-month and weekday rules. Between 2000 and 2027
  // every common and leap calendar occurs. Include the last New Year's boundary.
  const dates = new Cron(`0 0 ${date} ${month} ${weekday}`, { utcOffset: 0, paused: true });
  let previous = false;
  for (let at = Date.UTC(2000, 0, 1); at <= Date.UTC(2028, 0, 1); at += 86_400_000) {
    const matches = dates.match(new Date(at));
    if (previous && matches) return true;
    previous = matches;
  }
  return false;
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

export function clockParts(at: number, timeZone: string) {
  return Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(at))
      .map((part) => [part.type, part.value]),
  );
}

/** Local fields to the minute, encoded in UTC as on a missed run's line. */
export function wallMinute(at: number, timeZone: string): number {
  const parts = clockParts(at, timeZone);
  return Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
  );
}

/** A search just after a forward jump can miss a time shifted across it. Walk from
 * before the jump, bounded by the recorded run, even after a long sleep. */
function cronSearchStart(timeZone: string, due: number, after: number): number {
  // Cron slots fall on the minute. A tick in that same minute can't have crossed a gap.
  if (after - due < 60_000) return after;
  const offset = (at: number) => wallMinute(at, timeZone) - Math.floor(at / 60_000) * 60_000;
  const now = offset(after);
  const gap = now - offset(after - 24 * 60 * 60_000);
  return gap > 0 && offset(after - gap) < now ? Math.max(due, after - gap) : after;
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
 * hour; such an answer is stepped over along the schedule's own runs, never kept. Asked from the
 * hour after a jump forward, it misses the run moved into that hour, so it is asked from before.
 */
function nextCron(
  schedule: Schedule & { kind: "cron" },
  after: number,
  due?: number | null,
): number | null {
  const cron = cronOf(schedule.expression, schedule.timeZone);
  // A paused routine can be resumed without a recorded slot, even during the jump.
  let from = cronSearchStart(schedule.timeZone, due ?? Number.NEGATIVE_INFINITY, after);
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
 * at that day's first: none for the day of `slot`, nor for that of its last run, `ranAt`. `next` is
 * the routine's own next run, which steps over one the person skipped.
 */
export function missedSlots(
  schedule: Schedule & { kind: "cron" },
  due: number,
  slot: number | null,
  now: number,
  ranAt: number | null,
  next: (after: number) => number | null,
): number[] {
  const end = slot === null ? now : slot - 1;
  const format = new Intl.DateTimeFormat("en-CA", { timeZone: schedule.timeZone });
  const day = (at: number) => format.format(at);
  const missed: number[] = [];
  const back = end - MISSED_BACK_DAYS * DAY_MS;
  let at = due > back ? due : next(back);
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
      at = next(ends - 1);
    } else for (; at !== null && at < ends && at <= end; at = next(at)) missed.push(at);
  }
  return missed.length === 0 && slot === null ? [due] : missed;
}

/** The first run strictly after `after`, following the recorded slot `due` when given. */
export function nextRun(schedule: Schedule, after: number, due?: number | null): number | null {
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
      return nextCron(schedule, after, due);
  }
}

/**
 * The last run at or before `at`, or null when there is none in about eight years. The cron
 * library's own previous run differs from `nextRun` around a clock change, so this asks that.
 */
export function lastRun(schedule: Schedule, at: number): number | null {
  for (let back = MIN_EVERY_MS; back < 8 * MAX_EVERY_MS; back *= 2) {
    let last = nextRun(schedule, at - back);
    if (last === null || last > at) continue;
    // Halved, not walked: a window can hold a month of runs a minute apart. None is after `end`.
    let end = at;
    while (last < end) {
      const middle: number = last + Math.floor((end - last) / 2);
      const next = nextRun(schedule, middle);
      if (next !== null && next <= at) last = next;
      else end = middle;
    }
    return last;
  }
  return null;
}

/**
 * The slot a run due at `due` fires as, at `now`, or null when it was missed. `once` and `every`
 * fire once, late. A `cron` run fires late only within the grace; past it, a later slot that is
 * itself within the grace fires instead.
 */
export function slotToFire(
  schedule: Schedule,
  due: number,
  now: number,
  next: (after: number) => number | null,
): number | null {
  if (schedule.kind !== "cron" || now - due <= MISSED_GRACE_MS) return due;
  const current = next(now - MISSED_GRACE_MS - 1);
  return current !== null && current <= now && now - current <= MISSED_GRACE_MS ? current : null;
}
