// Calendar keeps the recorded next run. For later dates the engine moves a missing
// wall time across the gap, while the gateway skips it. Both run a repeated time once.

import {
  CLOCK_HOURS,
  validTimeZone,
  type Bot,
  type MissedRun,
  type Routine,
  type RoutineRun,
  type RoutineSchedule,
} from "@clawtrate/core";
import { nextRun } from "@clawtrate/engine/schedule";
import {
  cronWords,
  everyWords,
  onceWords,
  parseCron,
  zoneCity,
  type Cron,
} from "@clawtrate/engine/schedule-words";

export { parseCron, zoneCity, type Cron };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Minutes since midnight on the wall clock in `tz`: where a time sits on a day's hour scale. */
export function wallMinutes(ms: number, tz: string): number {
  const parts = partsIn(ms, tz);
  return parts.hour * 60 + parts.minute;
}

/** The viewer's own zone. */
export function viewerZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Whether `tz` is the viewer's zone, also by its other name: Asia/Kolkata is Asia/Calcutta. */
export function viewersZone(tz: string): boolean {
  const viewer = viewerZone();
  if (tz === viewer) return true;
  try {
    const listed = (timeZone: string) =>
      new Intl.DateTimeFormat("en-US", { timeZone }).resolvedOptions().timeZone;
    return listed(tz) === listed(viewer);
  } catch {
    return false;
  }
}

/** The zone a routine's own times are in, where it isn't the viewer's: "London time". */
export function otherZone({ schedule }: Routine): string | null {
  const tz = schedule.kind === "cron" ? schedule.tz : null;
  return tz === null ? null : awayZone(tz);
}

/** "London time" for a zone that isn't the viewer's, after a time said in it. */
export const awayZone = (tz: string): string | null =>
  viewersZone(tz) ? null : `${zoneCity(tz)} time`;

type Parts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
};

export function partsIn(ms: number, tz: string): Parts {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      weekday: "short",
    })
      .formatToParts(ms)
      .map((part) => [part.type, part.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(String(parts.weekday)),
  };
}

export function offsetAt(at: number, tz: string): number {
  const p = partsIn(at, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(at / MINUTE) * MINUTE;
}

/** The instant a wall-clock time in `tz` names. */
export function zonedTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  tz: string,
): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const offset = (at: number) => offsetAt(at, tz);
  const first = wall - offset(wall);
  const second = wall - offset(first);
  if (first === second) return second;
  // In a gap the offsets alternate. Croner uses the later instant.
  return wall - offset(second) === first ? Math.max(first, second) : second;
}

export const clock = (ms: number, tz: string) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "numeric",
    minute: "2-digit",
    ...CLOCK_HOURS,
  }).format(ms);

/** Calendar days in the schedule's zone, including days the clocks change. */
function daysBetween(at: Parts, today: Parts): number {
  return Math.round(
    (Date.UTC(at.year, at.month - 1, at.day) - Date.UTC(today.year, today.month - 1, today.day)) /
      DAY,
  );
}

/** Calendar days from today to a time, in `tz`: 1 for tomorrow, -1 for yesterday. */
export const daysFromToday = (ms: number, now: number, tz: string): number =>
  daysBetween(partsIn(ms, tz), partsIn(now, tz));

/** "6:00 PM your time", and "Mon 6:00 PM your time" where the viewer's day isn't the one in `tz`. */
export function yourTime(ms: number, tz: string): string {
  const viewer = viewerZone();
  const sameDay = daysBetween(partsIn(ms, viewer), partsIn(ms, tz)) === 0;
  const day = new Intl.DateTimeFormat("en-US", { timeZone: viewer, weekday: "short" }).format(ms);
  return `${sameDay ? "" : `${day} `}${clock(ms, viewer)} your time`;
}

/** The scheduled day in the routine's zone, even when the computer came back another day. */
function missedDay(at: number, clockZone: string, now: number, zone: string | null): string {
  // The engine's local date can differ from the viewer's reconstruction of the same instant.
  const days = zone === null ? null : daysBetween(partsIn(at, clockZone), partsIn(now, zone));
  if (days === 0) return "today";
  if (days === -1) return "yesterday";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: clockZone,
    ...(days !== null && days < 0 && days >= -7
      ? { weekday: "long" }
      : { month: "short", day: "numeric" }),
  }).format(at);
}

/** "Tue to Thu", by the local times of the first and the last; dates once a weekday could be another. */
function missedDays(since: number, at: number, now: number, zone: string | null): string {
  const back = zone === null ? null : daysBetween(partsIn(since, "UTC"), partsIn(now, zone));
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    ...(back !== null && back > -7 ? { weekday: "short" } : { month: "short", day: "numeric" }),
  });
  return `${format.format(since)} to ${format.format(at)}`;
}

/**
 * `away`: why nothing ran (`awayLine`), after the colon.
 * `usedUp`: for a run its bot's plan was used up for, that plan, its reset, and whether it is still.
 */
export function missedRunWords(
  { name, dueAt, timeZone, wallAt, sinceWallAt, days = 1 }: MissedRun,
  now: number,
  away: string,
  usedUp?: { plan: string; until: string; still: boolean },
): string | null {
  const zone = validTimeZone(timeZone);
  // wallAt encodes the local fields in UTC so a change to time-zone rules can't move the run.
  const clockZone = wallAt == null ? zone : "UTC";
  const at = wallAt ?? dueAt;
  if (clockZone === null || at == null || !Number.isFinite(new Date(at).getTime())) return null;
  if (sinceWallAt !== undefined && wallAt !== null && days > 1)
    return `“${name}” didn't run ${missedDays(sinceWallAt, wallAt, now, zone)} (${days} days): ${away}.`;
  const day = missedDay(at, clockZone, now, zone);
  // More than one that day: no one time was missed.
  if (sinceWallAt !== undefined) return `“${name}” didn't run ${day}: ${away}.`;
  const elsewhere = zone && awayZone(zone);
  const why = usedUp
    ? `${usedUp.plan} ${usedUp.still ? "is" : "was"} used up until ${usedUp.until}.`
    : `${away} at ${clock(at, clockZone)}${elsewhere ? ` ${elsewhere}` : ""}.`;
  return `“${name}” didn't run ${day}: ${why}`;
}

/** "today 8:00 AM", "tomorrow 8:00 AM", "Fri 9:00 AM", "Nov 20 9:00 AM", "Jan 1, 2035 9:00 AM", in `tz`. */
export function when(ms: number, now: number, tz: string): string {
  const at = partsIn(ms, tz);
  const today = partsIn(now, tz);
  const days = daysBetween(at, today);
  const time = clock(ms, tz);
  if (days === 0) return `today ${time}`;
  if (days === 1) return `tomorrow ${time}`;
  if (days === -1) return `yesterday ${time}`;
  if (days > 1 && days < 7)
    return `${new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(ms)} ${time}`;
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    month: "short",
    day: "numeric",
    ...(at.year === today.year ? {} : { year: "numeric" }),
  }).format(ms);
  return `${date} ${time}`;
}

/** "Tomorrow, Thu Nov 19, 8:00 AM": the routine page's next run. */
export function fullWhen(ms: number, now: number, tz: string): string {
  const relative = when(ms, now, tz).split(" ")[0]!;
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(partsIn(ms, tz).year === partsIn(now, tz).year ? {} : { year: "numeric" }),
  })
    .format(ms)
    .replace(",", "");
  const time = clock(ms, tz);
  return relative === "today" || relative === "tomorrow" || relative === "yesterday"
    ? `${relative[0]!.toUpperCase()}${relative.slice(1)}, ${date}, ${time}`
    : `${date}, ${time}`;
}

// The engine keeps only an instant for Once. Read it in the same zone as the editor.
export function routineZone(schedule: RoutineSchedule): string | null {
  return schedule.tz ?? (schedule.kind === "at" ? viewerZone() : null);
}

/**
 * The schedule in words, without its zone: "Weekdays at 8:00 AM", "Every 30
 * minutes", "Once, Jan 1, 2035 at 9:00 AM". `written` is set when a cron
 * expression is shown as written instead.
 */
export function scheduleWords(schedule: RoutineSchedule): { text: string; written: boolean } {
  const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);
  switch (schedule.kind) {
    case "every":
      return { text: capital(everyWords(schedule.everyMs!)), written: false };
    case "at": {
      const tz = routineZone(schedule)!;
      const ms = Date.parse(schedule.at!);
      if (Number.isNaN(ms)) return { text: `Once, at ${schedule.at}`, written: true };
      return { text: capital(onceWords(ms, tz, CLOCK_HOURS)), written: false };
    }
    case "cron": {
      const words = cronWords(schedule.expr!, CLOCK_HOURS);
      if (words !== null) return { text: capital(words), written: false };
      return { text: schedule.expr!, written: true };
    }
    default:
      return { text: `When the gateway decides (${schedule.name})`, written: true };
  }
}

/** Those words inside a sentence: "weekdays at 8:00 AM", "Wednesdays at 5:00 PM". */
export const inSentence = (text: string): string =>
  /^(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day/u.test(text)
    ? text
    : text[0]!.toLowerCase() + text.slice(1);

/** The zone as a row says it: ", New York", ", gateway's time", "" for a repeating schedule. */
export function zoneWords(
  schedule: RoutineSchedule,
  /** On the engine, the machine whose time a zone-less schedule runs in. */
  on?: string,
): string {
  if (schedule.kind === "every" || schedule.kind === "other") return "";
  const tz = routineZone(schedule);
  return tz ? zoneCity(tz) : `${on ?? "gateway"}'s time`;
}

/** Whether occurrences can be computed from the schedule, beyond the next run. */
export function computable(routine: Routine): boolean {
  if (routine.gated) return false;
  const { schedule } = routine;
  if (schedule.kind === "every" || schedule.kind === "at") return true;
  // A cron schedule with no zone runs in the gateway host's zone, which a client cannot read.
  return schedule.kind === "cron" && schedule.tz !== null && parseCron(schedule.expr!) !== null;
}

/** Runs more than four times a day: drawn as one band per day, not as chips. */
export function frequent(routine: Routine): boolean {
  const { schedule } = routine;
  if (schedule.kind === "every") return schedule.everyMs! < 6 * HOUR;
  if (schedule.kind !== "cron") return false;
  const cron = parseCron(schedule.expr!);
  return cron !== null && cron.minute.values.size * cron.hour.values.size > 4;
}

/**
 * The scheduled times of a routine from `from` to `to`; empty for a paused one.
 * Nothing is drawn before the recorded next run, even when it was moved a few minutes later.
 */
export function occurrences(routine: Routine, from: number, to: number, engine = false): number[] {
  const next = routine.nextRunAt;
  if (!routine.enabled || next === null || next >= to) return [];
  const own = next >= from && next !== routine.skipAt ? [next] : [];
  if (!computable(routine) || routine.schedule.kind === "at") return own;
  return [...own, ...scheduled(routine, next, Math.max(from, next + 1), to, engine)];
}

export function hasOccurrence(routine: Routine, from: number, to: number, engine = false): boolean {
  const next = routine.nextRunAt;
  if (!routine.enabled || next === null || next >= to) return false;
  if (next >= from && next !== routine.skipAt) return true;
  return (
    computable(routine) &&
    routine.schedule.kind !== "at" &&
    scheduled(routine, next, Math.max(from, next + 1), to, engine, 1).length > 0
  );
}

/** Without the skipped time, which can come after the next run once the engine's clock goes back. */
function scheduled(
  { schedule, skipAt }: Routine,
  next: number,
  from: number,
  to: number,
  engine: boolean,
  limit = 2_000,
): number[] {
  if (schedule.kind === "every") {
    const out: number[] = [];
    const step = schedule.everyMs!;
    let at = next + Math.ceil((from - next) / step) * step;
    while (at < to && out.length < limit) {
      if (at !== skipAt) out.push(at);
      at += step;
    }
    return out;
  }
  const tz = schedule.tz!;
  if (engine) {
    const out: number[] = [];
    const timed = { kind: "cron", expression: schedule.expr!, timeZone: tz } as const;
    let at = nextRun(timed, from - 1, next);
    while (at !== null && at < to && out.length < limit) {
      if (at !== skipAt) out.push(at);
      if (out.length < limit) at = nextRun(timed, at);
    }
    return out;
  }
  const cron = parseCron(schedule.expr!)!;
  const start = partsIn(from, tz);
  const times = new Set<number>();
  for (let offset = 0; offset * DAY <= to - from + DAY; offset += 1) {
    const date = new Date(Date.UTC(start.year, start.month - 1, start.day + offset));
    const [year, month, day, weekday] = [
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      date.getUTCDay(),
    ];
    if (!cron.month.values.has(month)) continue;
    // Cron's rule: with both day fields restricted, either may match.
    const domOk = cron.dom.values.has(day);
    const dowOk = cron.dow.values.has(weekday);
    if (cron.dom.any || cron.dow.any ? !(domOk && dowOk) : !(domOk || dowOk)) continue;
    for (const hour of [...cron.hour.values].sort((a, b) => a - b))
      for (const minute of [...cron.minute.values].sort((a, b) => a - b)) {
        let at = zonedTime(year, month, day, hour, minute, tz);
        const wall = partsIn(at, tz);
        if (wall.hour !== hour || wall.minute !== minute) continue;
        // Passed twice (fall back): the gateway runs it once, the first time.
        // shortcut: assumes an hour's shift, as in every zone with daylight saving but Lord Howe's.
        const earlier = partsIn(at - HOUR, tz);
        if (earlier.hour === hour && earlier.minute === minute && earlier.day === wall.day)
          at -= HOUR;
        if (at >= from && at < to && at !== skipAt) {
          if (limit === 1) return [at];
          times.add(at);
        }
      }
  }
  return [...times].sort((a, b) => a - b).slice(0, 2_000);
}

/**
 * Which run is which (automation.md section 7): its job's id and its `runId`,
 * or its job's id and its start while it runs or when it has no `runId`.
 */
export const runKey = (jobId: string, runId: string | null, runAt: number) =>
  runId === null ? `${jobId}:at:${runAt}` : `${jobId}:run:${runId}`;

/** Whether its last run failed; not one whose computer disconnected first, which may have done well. */
export const lastFailed = (routine: Pick<Routine, "lastStatus" | "lastFailure">): boolean =>
  routine.lastStatus === "error" && routine.lastFailure !== "machine-away";

/** Whether its last run's computer disconnected before how it ended was known. */
export const lastCutOff = (routine: Pick<Routine, "lastStatus" | "lastFailure">): boolean =>
  routine.lastStatus === "error" && routine.lastFailure === "machine-away";

/** A run on the engine that sent its message, by how its turn went (`RoutineRun.turn`). */
export const ENGINE_RUN = {
  started: "Started",
  running: "Running",
  done: "Done",
  "no-brief": "No brief posted",
  stopped: "Stopped",
} as const;

/** Why nothing ran, where the screen doesn't name the computer. */
const MISSED_WORDS = {
  asleep: "the computer was asleep",
  closed: "Clawtrate was closed",
} as const;

/** "Succeeded · 2.6 s · 600 tokens", "Failed: …", and so on (automation.md section 6). */
export function runOutcome(
  run: RoutineRun,
  engine = false,
  /** What it waits for before it begins, as a sentence says it (`awayWait`). */
  wait?: string,
  /** Why nothing ran, for a missed one (`awayLine`). */
  away?: string,
  /** Why it failed in a person's words (`runFailure`), null where only its details say it. */
  reason?: string | null,
): { text: string; mark: "failed" | "stopped" | null } {
  // The engine's own sentence: it couldn't confirm how the run ended, so it isn't said to have failed.
  if (run.cutOff && run.error) return { text: run.error, mark: "stopped" };
  if (run.status === "error" && reason !== undefined)
    return { text: reason === null ? "Failed" : `Failed: ${reason}`, mark: "failed" };
  if (run.status === "error")
    return { text: `Failed: ${(run.error ?? "no reason given").split("\n")[0]}`, mark: "failed" };
  if (run.skip === "missed") {
    const why = away ?? (run.missed ? MISSED_WORDS[run.missed] : "the computer was away");
    return { text: `Didn't run: ${why}`, mark: "stopped" };
  }
  if (run.status === "skipped") {
    const why = run.error?.split("\n")[0];
    // The engine's own sentence, which goes on after the colon here.
    const words =
      run.skip === "run-limit" || run.skip === "week-limit" ? why?.replace(/^Its/u, "its") : why;
    return { text: words ? `Skipped: ${words}` : "Skipped", mark: "stopped" };
  }
  if (run.status === "ok" && run.turn === "running" && wait) return { text: wait, mark: null };
  // On the engine, how the turn the run started went, while it is kept; else that it started.
  if (engine && run.status === "ok") return { text: ENGINE_RUN[run.turn ?? "started"], mark: null };
  if (run.status === "ok" && run.completion === "failed")
    return {
      text: `Ran, but its result wasn't delivered${run.error ? `: ${run.error.split("\n")[0]}` : ""}`,
      mark: "failed",
    };
  if (run.status === "ok" && run.completion === "unknown")
    return { text: "Ran · whether it finished isn't known", mark: null };
  const parts = ["Succeeded"];
  if (run.durationMs !== null) parts.push(`${(run.durationMs / 1000).toFixed(1)} s`);
  if (run.totalTokens !== null) parts.push(`${run.totalTokens.toLocaleString("en-US")} tokens`);
  return { text: parts.join(" · "), mark: null };
}

/**
 * The routine's bot, or one named by its id when Clawtrate does not hold that
 * bot (it keeps at most `MAX_BOTS`): its routine is still listed and opened.
 */
export function ownerOf(bots: Bot[], botId: string): Bot {
  return (
    bots.find((each) => each.id === botId) ?? {
      id: botId,
      name: botId,
      emoji: null,
      avatarUrl: null,
      theme: null,
      model: null,
      isDefault: false,
    }
  );
}
