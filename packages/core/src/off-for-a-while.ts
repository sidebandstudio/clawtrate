// Notifications off for a while (#5081): when each choice ends on this device's clock, whether an
// end still stands, and the words for it, for every app. An end is kept as a moment, in milliseconds:
// an hour is an hour whatever the clock does meanwhile, and in another time zone the words name the
// same moment by the clock there.

import type { ClockTime, NotifyTask, QuietHours } from "./notifications.ts";

/**
 * For how long: an hour, until tomorrow morning, or until the next time the clock shows a time; or
 * until the very moment a screen said, whatever the clock shows by the press.
 */
export type OffFor = "hour" | "morning" | ClockTime | { until: number };

/** What is turned off: this device, one bot, or one task. */
export type OffWhat = "device" | { botId: string } | { task: NotifyTask };

/** What is off for a while now, each until its moment. */
export type OffForAWhile = {
  /** This device; null when it isn't. */
  device: number | null;
  bots: { id: string; until: number }[];
  tasks: (NotifyTask & { until: number })[];
};

const HOUR_MS = 3_600_000;
/**
 * The furthest a kept end may be: more than any choice makes. One further off was made by a clock
 * that has been set back since, and is over, or it could last for years.
 */
export const MAX_OFF_MS = 48 * HOUR_MS;

/** Before this hour, the night still belongs to the day before. */
const DAY_STARTS = 4;
const MORNING: ClockTime = { hour: 8, minute: 0 };

/** When the morning is: the end of quiet hours while they are on and end before noon, else 8 AM. */
const morningTime = ({ on, to }: QuietHours): ClockTime =>
  on && to.hour >= DAY_STARTS && to.hour < 12 ? to : MORNING;

/** `time` by this device's clock, `days` after the day of `now`. */
function onDay(now: Date, days: number, { hour, minute }: ClockTime): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour, minute);
}

/**
 * When the clock shows `time` on a day, `days` after the day of `now`: twice in the night it is set
 * back, not at all where it is set forward past it.
 */
function shownOn(now: Date, days: number, time: ClockTime): number[] {
  const first = onDay(now, days, time);
  const midnight = (day: number) => onDay(now, day, { hour: 0, minute: 0 }).getTimezoneOffset();
  // How far this day sets the clock back.
  const back = (midnight(days + 1) - midnight(days)) * 60_000;
  return [first, ...(back > 0 ? [new Date(first.getTime() + back)] : [])]
    .filter((at) => at.getHours() === time.hour && at.getMinutes() === time.minute)
    .map((at) => at.getTime());
}

/**
 * When quiet hours ended last and end next, by this device's clock, whatever they were then, and
 * when those that ended last began; null for none. At `now` the last end is never later than it.
 */
export function quietEnds(
  quiet: QuietHours,
  now: Date,
): { began: number; last: number; next: number } | null {
  const { on, from, to } = quiet;
  if (!on || (from.hour === to.hour && from.minute === to.minute)) return null;
  const ended = onDay(now, 0, to).getTime() <= now.getTime() ? 0 : -1;
  const overnight = from.hour * 60 + from.minute > to.hour * 60 + to.minute;
  return {
    began: onDay(now, overnight ? ended - 1 : ended, from).getTime(),
    last: onDay(now, ended, to).getTime(),
    next: onDay(now, ended + 1, to).getTime(),
  };
}

/** The moment `offFor` ends when chosen at `now`: later than it, but for one named that has passed. */
export function offUntil(offFor: OffFor, now: Date, quiet: QuietHours): number {
  if (typeof offFor === "object" && "until" in offFor) return offFor.until;
  if (offFor === "hour") return now.getTime() + HOUR_MS;
  if (offFor === "morning")
    return onDay(now, now.getHours() < DAY_STARTS ? 0 : 1, morningTime(quiet)).getTime();
  // The day after tomorrow only for a time that tomorrow doesn't have.
  const shown = [0, 1, 2].flatMap((days) => shownOn(now, days, offFor));
  return shown.find((at) => at > now.getTime())!;
}

/** The time "Until…" starts at: the next full hour at least an hour away. */
export function untilFirst(now: Date): ClockTime {
  const at = new Date(now.getTime() + HOUR_MS);
  if (at.getMinutes() + at.getSeconds() + at.getMilliseconds() > 0) at.setHours(at.getHours() + 1);
  return { hour: at.getHours(), minute: 0 };
}

/** Whether an end kept as `until` still stands at `now`. */
export const stillOff = (until: number, now: number): boolean =>
  until > now && until - now <= MAX_OFF_MS;

/** How a device writes a time of day: its locale, and 12 or 24 hours where the person chose. */
export type ClockStyle = { locale?: string; hour12?: boolean };

/**
 * A time of day as a sentence has it: "8 AM", "5:30 PM", or "08:00" on a 24-hour clock. With `whole`
 * its minutes always show: "8:00 AM".
 */
export function timeWords(at: Date, { locale, hour12 }: ClockStyle = {}, whole = false): string {
  // By its cycle: some regions write midnight as 24:00 when only told that it isn't 12 hours.
  const chosen = hour12 === undefined ? {} : hour12 ? { hour12 } : { hourCycle: "h23" as const };
  const as = (more: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...more, ...chosen });
  const half = as({ hour: "numeric" }).resolvedOptions().hour12 === true;
  const words = as(
    half
      ? { hour: "numeric", ...((whole || at.getMinutes() !== 0) && { minute: "2-digit" }) }
      : { hour: "2-digit", minute: "2-digit" },
  );
  return words.format(at).replace(/\s/gu, " ");
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

/** An end by its weekday, for words that stay after that day: "Tuesday, 8 AM". */
export function endOnWeekday(until: number, style: ClockStyle = {}): string {
  const at = new Date(until);
  return `${new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(at)}, ${timeWords(at, style)}`;
}

/** An end as it reads at `now`: "6:40 PM", "tomorrow, 8 AM", or by its weekday past that. */
export function endWords(until: number, now: Date, style: ClockStyle = {}): string {
  const at = new Date(until);
  if (sameDay(at, now)) return timeWords(at, style);
  if (sameDay(at, onDay(now, 1, MORNING))) return `tomorrow, ${timeWords(at, style)}`;
  return endOnWeekday(until, style);
}

/** The words of the choice and of what is off, wherever they stand. */
export const OFF_FOR_A_WHILE = {
  title: "Off for a while",
  hour: "For an hour",
  /** Before 4 AM "tomorrow morning" would skip a day. */
  morning: (now: Date) =>
    now.getHours() < DAY_STARTS ? "Until this morning" : "Until tomorrow morning",
  /** Under it: when that is. */
  morningNote: (now: Date, quiet: QuietHours, style: ClockStyle = {}) =>
    `${now.getHours() < DAY_STARTS ? "Today" : "Tomorrow"}, ${timeWords(new Date(offUntil("morning", now, quiet)), style)}`,
  until: "Until…",
  off: (until: number, now: Date, style: ClockStyle = {}) =>
    `Off until ${endWords(until, now, style)}`,
  turnOn: "Turn on now",
} as const;
