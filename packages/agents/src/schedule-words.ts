// When a routine runs, in words: one place, for a routine's card and for the app's Routines page.
// This file imports nothing: the app takes it from here, by way of the engine.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type Field = { values: Set<number>; any: boolean };

/** One cron field: `*`, `n`, `a-b`, lists, and steps. Null for anything else (names, `L`, `#`, `?`). */
function field(text: string, min: number, max: number): Field | null {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const match = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/u.exec(part);
    if (!match) return null;
    const [, range, step] = match;
    const [from, to] =
      range === "*"
        ? [min, max]
        : range!.includes("-")
          ? range!.split("-").map(Number)
          : [Number(range), Number(range)];
    const by = step ? Number(step) : 1;
    if (from! < min || to! > max || from! > to! || by < 1) return null;
    for (let value = from!; value <= to!; value += by) values.add(value);
  }
  return { values, any: text === "*" };
}

export type Cron = { minute: Field; hour: Field; dom: Field; month: Field; dow: Field };

/** A five-field cron expression this client can read, or null. */
export function parseCron(expr: string): Cron | null {
  const fields = expr.trim().split(/\s+/u);
  if (fields.length !== 5) return null;
  const [minute, hour, dom, month, dowText] = fields as [string, string, string, string, string];
  // A range that ends on Sunday ends on 7, as the engine's own reading of it does.
  const weekdays = dowText
    .replace(/-sun/giu, "-7")
    .replace(/sun|mon|tue|wed|thu|fri|sat/giu, (name) =>
      String(DAYS.findIndex((day) => day.slice(0, 3).toLowerCase() === name.toLowerCase())),
    );
  const dow = field(weekdays.replaceAll("?", "*"), 0, 7);
  const parsed = {
    minute: field(minute, 0, 59),
    hour: field(hour, 0, 23),
    dom: field(dom.replaceAll("?", "*"), 1, 31),
    month: field(month, 1, 12),
    dow,
  };
  if (!parsed.minute || !parsed.hour || !parsed.dom || !parsed.month || !dow) return null;
  // Croner expands ? to all days but counts the field as restricted for day matching.
  if (dom === "?") parsed.dom.any = false;
  if (dowText === "?") dow.any = false;
  if (dow.values.has(7)) dow.values.add(0);
  return parsed as Cron;
}

/**
 * "America/New_York" → "New York". A zone that is only an offset is told as that offset from UTC:
 * its name has the sign the other way round, so "Etc/GMT+5" is "UTC-5".
 */
export function zoneCity(tz: string): string {
  if (tz === "UTC" || tz === "Etc/UTC") return "UTC";
  const offset = /^Etc\/GMT([+-])(\d+)$/iu.exec(tz);
  if (offset !== null) {
    const hours = Number(offset[2]);
    return hours === 0 ? "UTC" : `UTC${offset[1] === "+" ? "-" : "+"}${hours}`;
  }
  return (tz.split("/").at(-1) ?? tz).replaceAll("_", " ");
}

/** The clock an app's words follow; what a bot is told keeps AM and PM. */
type Hours = Pick<Intl.DateTimeFormatOptions, "hourCycle">;

/** "8:00 AM", in `zone`. */
const clock = (ms: number, zone: string, hours?: Hours) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    ...hours,
  }).format(ms);

function cronDays(dow: Field): string {
  const days = [...dow.values].filter((day) => day !== 7).sort();
  const key = days.join(",");
  if (dow.any || key === "0,1,2,3,4,5,6") return "every day";
  if (key === "1,2,3,4,5") return "weekdays";
  if (key === "0,6") return "weekends";
  const names = days.map((day) => `${DAYS[day]}s`);
  if (names.length === 1) return names[0]!;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * A cron expression in words, without its zone: "weekdays at 8:00 AM", "Mondays and Thursdays at
 * 9:00 AM". Null for one that isn't one time on days of the week, which is shown as written.
 */
export function cronWords(expr: string, hours?: Hours): string | null {
  const cron = parseCron(expr);
  if (
    cron === null ||
    cron.minute.values.size !== 1 ||
    cron.hour.values.size !== 1 ||
    cron.minute.any ||
    cron.hour.any ||
    !cron.dom.any ||
    !cron.month.any
  )
    return null;
  const at = Date.UTC(2000, 0, 1, [...cron.hour.values][0]!, [...cron.minute.values][0]!);
  return `${cronDays(cron.dow)} at ${clock(at, "UTC", hours)}`;
}

/**
 * The date and time of a cron expression that names one minute, hour, day and month: "on February 28
 * at 2:30 PM". Null for any other.
 */
export function cronDateWords(expr: string): string | null {
  const cron = parseCron(expr);
  if (cron === null || !cron.dow.any) return null;
  const { month, dom, hour, minute } = cron;
  const parts = [month, dom, hour, minute].map(({ values }) => [...values]);
  if (parts.some((values) => values.length !== 1)) return null;
  const [inMonth, day, atHour, atMinute] = parts.map(([value]) => value!);
  const at = Date.UTC(2000, inMonth! - 1, day, atHour, atMinute);
  // No such day in that month.
  if (new Date(at).getUTCDate() !== day) return null;
  const date = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric" });
  return `on ${date.format(at)} at ${clock(at, "UTC")}`;
}

const plural = (count: number, unit: string) => (count === 1 ? unit : `${count} ${unit}s`);

/** "every 30 minutes", "every 2 hours", "every day". */
export function everyWords(everyMs: number): string {
  if (everyMs % DAY === 0) return `every ${plural(everyMs / DAY, "day")}`;
  if (everyMs % HOUR === 0) return `every ${plural(everyMs / HOUR, "hour")}`;
  if (everyMs % MINUTE === 0) return `every ${plural(everyMs / MINUTE, "minute")}`;
  return `every ${plural(Math.round(everyMs / 1000), "second")}`;
}

/** "once, Jan 1, 2035 at 9:00 AM", in `zone`. */
export function onceWords(ms: number, zone: string, hours?: Hours): string {
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(ms);
  return `once, ${date} at ${clock(ms, zone, hours)}`;
}
