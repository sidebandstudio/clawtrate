// The editor's draft (automation.md section 9): what the form holds, how it
// becomes a schedule the gateway takes, the checks made before any request,
// and the preview. A draft opened on a routine keeps the routine's own fields
// (`original`), so a save writes only what the person changed.

import {
  changedFields,
  CLOCK_HOURS,
  filesIn,
  sameSchedule,
  MAX_ENGINE_ROUTINE_TEXT_BYTES,
  utf8Bytes,
  type ConnectionState,
  type Routine,
  type RoutineFields,
  type RoutineFile,
  type RoutineSchedule,
} from "@clawtrate/core";
import { nextRun } from "@clawtrate/engine/schedule";
import { Cron } from "croner";
import {
  occurrences,
  parseCron,
  scheduleWords,
  viewersZone,
  viewerZone,
  yourTime,
  zoneCity,
  zonedTime,
  type Cron as ParsedCron,
} from "./schedule.ts";
import { nextRunWords, PAUSED, previewTime } from "./words.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Clawtrate's floor (F-195); the gateway itself takes a one-second interval. */
export const MIN_GAP_MINUTES = 5;
export const MAX_NAME_CHARS = 80;

/** Only the owner can replace a skip, and only the version the schedule preview showed. */
export function skipGuard(connection: ConnectionState, routine: Routine) {
  if (routine.skipAction !== "undo" || routine.skipAt === undefined || !routine.change) return;
  if (!connection.routineSkip || !connection.routineGuards) return;
  if (connection.scopes.includes("owner") || connection.ownersDevice)
    return { clearSkipAt: routine.skipAt };
}

export type WhenKind = "daily" | "weekdays" | "weekly" | "days" | "every" | "once";

/** How the form says a schedule repeats: Weekly is one day of the week, Choose days any of them. */
export const SCHEDULE_KINDS: Array<[WhenKind, string]> = [
  ["daily", "Every day"],
  ["weekdays", "Weekdays"],
  ["weekly", "Weekly"],
  ["days", "Choose days"],
  ["every", "Every few hours or minutes"],
  ["once", "Once"],
];

/** The kinds that run at one time of day, on some days. */
export const AT_A_TIME: ReadonlySet<WhenKind> = new Set(["daily", "weekdays", "weekly", "days"]);

/**
 * The draft moved to another kind: Weekly keeps one of its days, the first of the week; Choose days
 * starts from the days the kind before it ran on.
 */
export function withKind(draft: Draft, when: WhenKind): Draft {
  const week = [1, 2, 3, 4, 5, 6, 0];
  const first = week.find((day) => draft.days.includes(day)) ?? 1;
  const days =
    when === "weekly"
      ? [first]
      : when === "days" && draft.when === "weekdays"
        ? [1, 2, 3, 4, 5]
        : when === "days" && draft.when === "daily"
          ? week
          : draft.days;
  return { ...draft, when, days, cron: "" };
}

/** Each day's whole name, by its number, Sunday first. */
export const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

export const WEEK_DAYS: Array<[number, string]> = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [0, "Sun"],
];

/** Where the engine runs a routine, as its target: a new task each run, or the same task. */
export const ENGINE_TARGETS: Array<[Routine["target"], string]> = [
  ["isolated", "A new task each run"],
  ["other", "The same task every time"],
];

export type Draft = {
  botId: string;
  name: string;
  text: string;
  when: WhenKind;
  /** "08:00", for the daily kinds and Once. */
  time: string;
  /** Cron weekdays, 0 for Sunday. */
  days: number[];
  count: string;
  unit: "minutes" | "hours";
  /** "2026-11-20", for Once. */
  date: string;
  /** The zone the times are in; "auto" writes this device's zone as a fixed name. */
  tz: string;
  /**
   * The person chose `tz` (F-196), or it is the routine's own: a new routine's untouched zone
   * follows its bot, and a chosen one is kept.
   */
  tzChosen: boolean;
  /** A cron expression from More: while filled, it replaces the choice list. */
  cron: string;
  target: Routine["target"];
  delivery: Routine["delivery"];
  /** A schedule the form does not write (section 9): kept exactly as it is. */
  locked: RoutineSchedule | null;
  /**
   * The routine's schedule and the fields it was read into: while those fields
   * stay as they were, the schedule is written back as the gateway gave it, so
   * a new name never moves a saved time.
   */
  from: { key: string; schedule: RoutineSchedule } | null;
  /** The files the person confirmed, and those the routine has; absent for none yet. */
  files?: RoutineFile[];
  /** With no `files`: the ids of those the routine has, until they are read. */
  fileIds?: string[];
  /** Names the instruction has that the person left out, in lower case. */
  without?: string[];
};

const scheduleKey = (draft: Draft) =>
  JSON.stringify([
    draft.when,
    draft.time,
    draft.days,
    draft.count,
    draft.unit,
    draft.date,
    draft.tz,
    draft.cron,
  ]);

const pad = (value: number) => String(value).padStart(2, "0");

function wall(ms: number, tz: string): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(ms)
      .map((part) => [part.type, part.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

/** A daily kind the choice list writes: one time, every day of the month and year. */
function plain(cron: ParsedCron | null): cron is ParsedCron {
  return (
    cron !== null &&
    !cron.minute.any &&
    !cron.hour.any &&
    cron.minute.values.size === 1 &&
    cron.hour.values.size === 1 &&
    cron.dom.any &&
    cron.month.any
  );
}

const sorted = (days: Iterable<number>) =>
  [...new Set([...days].map((day) => day % 7))].sort((a, b) => a - b);

/** Whether `tz` names a time zone this device knows (an IANA name such as "Europe/London"). */
export function knownZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * The zone a bot's new routine starts in (F-196, section 9): the one valid zone its routines use
 * more than any other. Null, so Auto-detect, when none has one, two or more share the most, or
 * `complete` is false: a list that leaves some of the bot's routines out can't say which is most.
 */
export function usualZone(routines: Routine[], botId: string, complete = true): string | null {
  if (!complete) return null;
  const counts = new Map<string, number>();
  for (const each of routines) {
    const tz = each.schedule.tz;
    if (each.botId === botId && tz && knownZone(tz)) counts.set(tz, (counts.get(tz) ?? 0) + 1);
  }
  const most = Math.max(0, ...counts.values());
  const leaders = [...counts].filter(([, count]) => count === most);
  return leaders.length === 1 ? leaders[0]![0] : null;
}

/**
 * The draft moved to another bot: an untouched zone follows the bot (F-196); a chosen one stays. Its
 * files are of the bot it leaves, so they go.
 */
export function forBot(draft: Draft, botId: string, routines: Routine[], complete = true): Draft {
  const { files: _files, fileIds: _ids, without: _without, ...rest } = draft;
  return {
    ...(botId === draft.botId ? draft : rest),
    botId,
    ...(draft.tzChosen ? {} : { tz: usualZone(routines, botId, complete) ?? "auto" }),
  };
}

export function newDraft(botId: string, routines: Routine[], now: number, complete = true): Draft {
  const today = Date.parse(`${wall(now, viewerZone()).date}T00:00:00Z`);
  return {
    botId,
    name: "",
    text: "",
    when: "weekdays",
    time: "08:00",
    days: [1],
    count: "30",
    unit: "minutes",
    // Tomorrow by the calendar: a day the clocks change isn't 24 hours.
    date: new Date(today + DAY).toISOString().slice(0, 10),
    tz: usualZone(routines, botId, complete) ?? "auto",
    tzChosen: false,
    cron: "",
    target: "isolated",
    delivery: "none",
    locked: null,
    from: null,
  };
}

/** A routine's draft: its schedule in the choice list when the list can say it, else kept as written. */
export function draftOf(routine: Routine, now: number): Draft {
  const draft = readDraft(routine, now);
  return { ...draft, from: { key: scheduleKey(draft), schedule: routine.schedule } };
}

function readDraft(routine: Routine, now: number): Draft {
  const base: Draft = {
    ...newDraft(routine.botId, [], now),
    name: routine.name,
    text: routine.text,
    target: routine.target,
    delivery: routine.delivery,
    tz: routine.schedule.tz ?? "auto",
    tzChosen: true,
    ...filesIn(routine),
  };
  const { schedule } = routine;
  if (routine.gated) return { ...base, locked: schedule };
  if (schedule.kind === "every") {
    const hours = schedule.everyMs! % HOUR === 0;
    const minutes = schedule.everyMs! % MINUTE === 0;
    if (!minutes) return { ...base, locked: schedule };
    return {
      ...base,
      when: "every",
      count: String(schedule.everyMs! / (hours ? HOUR : MINUTE)),
      unit: hours ? "hours" : "minutes",
    };
  }
  if (schedule.kind === "at") {
    const ms = Date.parse(schedule.at!);
    if (Number.isNaN(ms)) return { ...base, locked: schedule };
    // The gateway keeps the instant only; it is shown in this device's zone.
    const tz = viewerZone();
    return { ...base, when: "once", tz: "auto", ...wall(ms, tz) };
  }
  if (schedule.kind === "cron" && schedule.tz) {
    const cron = parseCron(schedule.expr!);
    if (plain(cron)) {
      const days = sorted(cron.dow.values);
      const time = `${pad([...cron.hour.values][0]!)}:${pad([...cron.minute.values][0]!)}`;
      const when: WhenKind =
        cron.dow.any || days.length === 7
          ? "daily"
          : days.join() === "1,2,3,4,5"
            ? "weekdays"
            : days.length === 1
              ? "weekly"
              : "days";
      return { ...base, when, time, days: when === "days" || when === "weekly" ? days : base.days };
    }
  }
  return { ...base, locked: schedule };
}

/**
 * The draft the editor opens with: an existing routine's own, its time and zone kept, so a save
 * sends its schedule only once the person changes it (F-189); a new routine's in its bot's usual
 * zone, else this device's (F-196). `complete`: `routines` holds every routine of the bot.
 */
export function openingDraft(
  routine: Routine | undefined,
  botId: string,
  routines: Routine[],
  now: number,
  complete = true,
): Draft {
  return routine ? draftOf(routine, now) : newDraft(botId, routines, now, complete);
}

/**
 * The zone the draft's times are read in. Once is always this device's: its date and time are
 * the viewer's own wall clock, written as an instant.
 */
export const zoneOf = (draft: Draft) =>
  draft.when === "once" && !draft.cron.trim()
    ? viewerZone()
    : draft.tz === "auto"
      ? viewerZone()
      : draft.tz;

const schedule = (over: Partial<RoutineSchedule>): RoutineSchedule => ({
  kind: "cron",
  expr: null,
  tz: null,
  everyMs: null,
  at: null,
  name: null,
  ...over,
});

/** An ISO time with this zone's offset at that moment: the gateway reads an `at` without one as UTC. */
export function isoAt(date: string, time: string, tz: string): string | null {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  if (![year, month, day, hour, minute].every((value) => Number.isInteger(value))) return null;
  const wallMs = Date.UTC(year!, month! - 1, day!, hour!, minute!);
  const ms = zonedTime(year!, month!, day!, hour!, minute!, tz);
  const offset = Math.round((wallMs - ms) / MINUTE);
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return `${date}T${time}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** The schedule the draft writes; the locked one as it was. */
export function scheduleOf(draft: Draft): RoutineSchedule {
  if (draft.locked) return draft.locked;
  if (draft.from && draft.from.key === scheduleKey(draft)) return draft.from.schedule;
  const tz = zoneOf(draft);
  if (draft.cron.trim()) return schedule({ expr: draft.cron.trim().split(/\s+/u).join(" "), tz });
  if (draft.when === "every") {
    const count = Number(draft.count);
    return schedule({
      kind: "every",
      everyMs: Math.round(count * (draft.unit === "hours" ? HOUR : MINUTE)),
    });
  }
  if (draft.when === "once") return schedule({ kind: "at", at: isoAt(draft.date, draft.time, tz) });
  const [hour, minute] = draft.time.split(":").map(Number);
  const days =
    draft.when === "daily"
      ? "*"
      : draft.when === "weekdays"
        ? "1-5"
        : sorted(draft.when === "weekly" ? draft.days.slice(0, 1) : draft.days).join(",");
  return schedule({ expr: `${minute ?? 0} ${hour ?? 0} * * ${days}`, tz });
}

/** A day on Calendar can end in a repeated hour. Keep the suggested instant until edited. */
export function onceAt(base: Draft, at: Date): Draft {
  const draft: Draft = { ...base, when: "once", ...wall(at.getTime(), viewerZone()) };
  const once = schedule({ kind: "at", at: at.toISOString() });
  return { ...draft, from: { key: scheduleKey(draft), schedule: once } };
}

export function fieldsOfDraft(draft: Draft): RoutineFields {
  return {
    name: draft.name.trim(),
    text: draft.text,
    schedule: scheduleOf(draft),
    target: draft.target,
    delivery: draft.delivery,
    ...filesIn(draft),
  };
}

const gaps = new Map<string, number | null | Error>();
/** F-195's window: 2,922 calendar days (eight years), today included whole. */
const WINDOW_DAYS = 2_922;

/**
 * The shortest time between two consecutive runs of a cron expression, in
 * minutes, on the schedule's nominal wall clock (automation.md section 9),
 * across F-195's window from today's date in `tz`. Read by croner 10.0.1 with
 * the gateway's own options (OpenClaw 2026.10.6 reads every cron schedule
 * so). Exact below the floor; above it, a gap the schedule really has. Null
 * when it runs at most once in the window. Throws the reader's error for an
 * expression the gateway would refuse, such as an out-of-range field.
 */
export function shortestGap(expr: string, tz: string, now: number): number | null {
  const today = Date.parse(`${wall(now, tz).date}T00:00:00Z`);
  const key = `${today} ${expr.trim()}`;
  let gap = gaps.get(key);
  if (gap === undefined) {
    try {
      const cron = new Cron(expr.trim(), { catch: false, paused: true, utcOffset: 0 });
      const end = today + WINDOW_DAYS * DAY;
      const next = (after: number) => {
        const at = cron.nextRun(new Date(after))?.getTime();
        return at !== undefined && at < end ? at : null;
      };
      const floor = MIN_GAP_MINUTES * MINUTE;
      let shortest = Infinity;
      const first = next(today - 1_000);
      if (first !== null) {
        // Every date that fires fires at the same times of day, so its first
        // date gives the spacing within a day, and every two consecutive dates
        // share one overnight spacing.
        const day = first - (first % DAY);
        let last = first;
        let after = next(first);
        for (; after !== null && after < day + DAY && shortest >= floor; after = next(after)) {
          shortest = Math.min(shortest, after - last);
          last = after;
        }
        if (after !== null && shortest >= floor) {
          shortest = Math.min(shortest, after - last);
          const overnight = first + DAY - last;
          for (let date = day, run: number | null = after; overnight < shortest && run !== null;) {
            const runDate = run - (run % DAY);
            if (runDate === date + DAY) shortest = overnight;
            date = runDate;
            run = next(date + last - day);
          }
        }
      }
      gap = shortest === Infinity ? null : shortest / MINUTE;
    } catch (error) {
      gap = error instanceof Error ? error : new Error(String(error));
    }
    if (gaps.size > 64) gaps.clear();
    gaps.set(key, gap);
  }
  if (gap instanceof Error) throw gap;
  return gap;
}

export type Problems = Partial<Record<"name" | "text" | "files" | "when" | "cron", string>>;

const FLOOR = "Routines run at least 5 minutes apart.";
const NEVER = "This never runs in the next eight years.";

const VALID_TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;

function validDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) return false;
  const [year, month, day] = date.split("-").map(Number);
  const parsed = new Date(Date.UTC(year!, month! - 1, day!));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() + 1 === month &&
    parsed.getUTCDate() === day
  );
}

/** What stops a save, before any request is made (section 9). `engine` as for `nextRuns`. */
export function problems(draft: Draft, now: number, engine = false): Problems {
  const out: Problems = {};
  if (!draft.name.trim()) out.name = "Give it a name.";
  else if (draft.name.trim().length > MAX_NAME_CHARS)
    out.name = `Keep the name to ${MAX_NAME_CHARS} characters.`;
  if (!draft.text.trim()) out.text = "Say what it should do.";
  else if (utf8Bytes(draft.text).length > MAX_ENGINE_ROUTINE_TEXT_BYTES)
    out.text = "This instruction is longer than a routine can hold. Shorten it to save a change.";
  if (draft.locked) return out;
  if (draft.cron.trim()) {
    try {
      if ((shortestGap(draft.cron, zoneOf(draft), now) ?? Infinity) < MIN_GAP_MINUTES)
        out.cron = FLOOR;
      else if (nextRuns(draft, now, engine).length === 0) out.cron = NEVER;
    } catch {
      out.cron = "This schedule can't be read. Try five parts, like 0 9 * * 1.";
    }
    return out;
  }
  if (draft.when === "every") {
    const minutes = Number(draft.count) * (draft.unit === "hours" ? 60 : 1);
    if (
      !Number.isFinite(minutes) ||
      !Number.isInteger(Number(draft.count)) ||
      Number(draft.count) < 1
    )
      out.when = "Enter a whole number.";
    else if (minutes < MIN_GAP_MINUTES) out.when = FLOOR;
  }
  if ((draft.when === "days" || draft.when === "weekly") && draft.days.length === 0)
    out.when = draft.when === "weekly" ? "Choose a day." : "Choose at least one day.";
  if (draft.when === "once") {
    if (!validDate(draft.date)) out.when = "Choose a date.";
    else if (!VALID_TIME.test(draft.time)) out.when = "Choose a time.";
    else {
      const at = scheduleOf(draft).at;
      if (!at || Date.parse(at) <= now) out.when = "Pick a time in the future.";
    }
  } else if (draft.when !== "every" && !VALID_TIME.test(draft.time)) out.when = "Choose a time.";
  return out;
}

/** Only an edit can keep a recorded run. Creates and receipt checks calculate it independently. */
export type PreviewEdit = { original: RoutineFields; current: Routine };

export function skipPreview(
  edit: PreviewEdit | undefined,
  schedule: RoutineSchedule,
  now: number,
  clearsSkip: boolean,
) {
  if (!edit || edit.current.skipAction !== "undo" || edit.current.skipAt === undefined) return null;
  const { current, original } = edit;
  // Save mine anyway writes only fields changed since opening. A name-only edit
  // keeps the other device's schedule and its pending skip.
  if (!sameSchedule(current.schedule, schedule) && !sameSchedule(original.schedule, schedule))
    return {
      line: clearsSkip
        ? "Saving this schedule clears the skip."
        : "Undo the skip before changing the schedule.",
    };
  const next = current.enabled ? current.nextRunAt : null;
  return {
    next: `Next run · ${next === null ? nextRunWords(current, now) : previewTime(current, next, now)}`,
    line: `Skipping · ${previewTime(current, edit.current.skipAt, now)}`,
  };
}

/** The next three runs of what the draft writes, using the connected scheduler's clock rules. */
export function nextRuns(draft: Draft, now: number, engine = false, edit?: PreviewEdit): number[] {
  const schedule = scheduleOf(draft);
  // A save leaves unchanged timing alone. Keep the engine's next run across clock
  // changes and use it as the starting point for intervals too.
  const current =
    engine && edit && sameSchedule(edit.original.schedule, schedule) ? edit.current : null;
  const saved =
    current?.enabled && !current.gated && sameSchedule(current.schedule, schedule)
      ? current.nextRunAt
      : null;
  if (schedule.kind === "cron") {
    try {
      const tz = schedule.tz ?? viewerZone();
      const endDate = new Date(Date.parse(`${wall(now, tz).date}T00:00:00Z`) + WINDOW_DAYS * DAY);
      const end = zonedTime(
        endDate.getUTCFullYear(),
        endDate.getUTCMonth() + 1,
        endDate.getUTCDate(),
        0,
        0,
        tz,
      );
      const runs: number[] = [];
      if (engine) {
        const timed = { kind: "cron", expression: schedule.expr!, timeZone: tz } as const;
        let at = saved !== null && saved >= now ? saved : nextRun(timed, now);
        while (at !== null && at < end && runs.length < 3) {
          runs.push(at);
          at = nextRun(timed, at);
        }
        return runs;
      }
      const cron = new Cron(schedule.expr!, {
        catch: false,
        paused: true,
        ...(schedule.tz ? { timezone: schedule.tz } : {}),
      });
      // The bulk iterator can revisit an instant during a daylight-saving gap.
      // Croner moves a wall time the clocks skip past the gap; the gateway
      // runs only at an instant that matches the pattern, so it skips that day.
      while (runs.length < 3) {
        const next = cron.nextRun(new Date(now));
        if (!next || next.getTime() <= now || next.getTime() >= end) break;
        if (cron.match(next)) runs.push(next.getTime());
        now = next.getTime();
      }
      return runs;
    } catch {
      return [];
    }
  }
  if (schedule.kind === "at") {
    const at = Date.parse(schedule.at ?? "");
    return at > now ? [at] : [];
  }
  const probe = {
    enabled: true,
    gated: false,
    schedule,
    nextRunAt: schedule.kind === "every" ? (saved ?? now + schedule.everyMs!) : null,
  } as Routine;
  return occurrences(probe, now, now + 400 * DAY).slice(0, 3);
}

/** One-line summary of a saved schedule, with its zone city when named. */
export function whenWords(fields: RoutineFields): string {
  const words = scheduleWords(fields.schedule).text;
  return fields.schedule.tz ? `${words}, ${zoneCity(fields.schedule.tz)}` : words;
}

/** A draft or its fields with the files it has, once they are read. */
export function withFiles<T extends Pick<Draft, "files" | "fileIds">>(of: T, files: RoutineFile[]) {
  const { fileIds: _, ...rest } = of;
  return { ...rest, files };
}

/** The other version, with only the fields the person changed from their base put back. */
export function mineOver(theirs: Draft, mine: { draft: Draft; base: RoutineFields }): Draft {
  const changed = changedFields(mine.base, fieldsOfDraft(mine.draft));
  const { when, time, days, count, unit, date, tz, cron, locked } = mine.draft;
  return {
    ...(changed.includes("files") ? withFiles(theirs, mine.draft.files ?? []) : theirs),
    ...(changed.includes("name") ? { name: mine.draft.name } : {}),
    ...(changed.includes("text") ? { text: mine.draft.text } : {}),
    ...(changed.includes("schedule")
      ? { when, time, days, count, unit, date, tz, cron, locked }
      : {}),
    ...(changed.includes("delivery") ? { delivery: mine.draft.delivery } : {}),
  };
}

/**
 * The person's version kept through another change: what they had, with what they changed since on
 * the version they were shown put over it. Each field counts as theirs against the base it was
 * edited from, so neither edit is lost.
 */
export function mineSince(
  kept: { draft: Draft; base: RoutineFields },
  shown: { draft: Draft; base: RoutineFields },
): { draft: Draft; base: RoutineFields } {
  const since = changedFields(shown.base, fieldsOfDraft(shown.draft));
  return {
    draft: mineOver(kept.draft, shown),
    base: {
      ...(since.includes("files") ? withFiles(kept.base, shown.base.files ?? []) : kept.base),
      ...Object.fromEntries(since.map((key) => [key, shown.base[key]])),
    },
  };
}

/** The schedule's plain-language preview and next three times (automation.md section 9). */
export function schedulePreview(
  draft: Draft,
  now: number,
  on: string,
  engine = false,
  edit?: PreviewEdit,
): { text: string; hasNext: boolean } {
  const tz = zoneOf(draft);
  const viewer = viewerZone();
  const schedule = scheduleOf(draft);
  const next = nextRuns(draft, now, engine, edit);
  const day = (ms: number) =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: schedule.kind === "every" ? viewer : tz,
      weekday: "short",
      month: "short",
      day: "numeric",
    })
      .format(ms)
      .replace(",", "");
  const clock = (ms: number, zone: string) =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hour: "numeric",
      minute: "2-digit",
      ...CLOCK_HOURS,
    }).format(ms);
  const words = scheduleWords(schedule);
  const lead = words.written
    ? `Runs as ${on} reads "${schedule.expr}", ${zoneCity(tz)} time`
    : `Runs ${/^(Every|Weekdays|Weekends|Once)\b/u.test(words.text) ? words.text[0]!.toLowerCase() + words.text.slice(1) : `on ${words.text}`}${schedule.kind === "every" ? "" : `, ${zoneCity(tz)} time`}`;
  if (next.length === 0 || schedule.kind === "at")
    return { text: `${lead}.`, hasNext: next.length > 0 };
  const zone = schedule.kind === "every" ? viewer : tz;
  const firstDay = day(next[0]!);
  const firstClock = clock(next[0]!, zone);
  const first = `${firstDay}, ${firstClock}${!viewersZone(zone) ? ` (${yourTime(next[0]!, tz)})` : ""}`;
  let prevDay = firstDay;
  let prevClock = firstClock;
  const rest = next
    .slice(1)
    .map((ms) => {
      const d = day(ms);
      const t = clock(ms, zone);
      const label = d === prevDay ? t : t !== prevClock ? `${d} ${t}` : d;
      prevDay = d;
      prevClock = t;
      return label;
    })
    .join(", ");
  return {
    text: `${lead}. Next: ${first}${rest ? `, then ${rest}` : ""}.`,
    hasNext: true,
  };
}

/**
 * The desktop editor's line under the schedule: its next run, short ("Next run · Tue Nov 17 at
 * 8:00 AM"), with the viewer's time, and day where it differs, beside it when the routine keeps
 * another zone. With no next run, what it does in words, as `schedulePreview` says it. `engine` as
 * for `nextRuns`. A paused routine (`edit`) stays paused when it is saved, so it is promised none.
 */
export function nextRunLine(
  draft: Draft,
  now: number,
  on: string,
  engine = false,
  edit?: PreviewEdit,
  next = nextRuns(draft, now, engine, edit)[0],
): { text: string; hasNext: boolean } {
  const tz = zoneOf(draft);
  const viewer = viewerZone();
  const schedule = scheduleOf(draft);
  if (next === undefined) return schedulePreview(draft, now, on, engine, edit);
  if (edit && !edit.current.enabled) return { text: PAUSED, hasNext: true };
  const zone = schedule.kind === "every" ? viewer : tz;
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "short",
    month: "short",
    day: "numeric",
  })
    .format(next)
    .replace(",", "");
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    ...CLOCK_HOURS,
  }).format(next);
  const here = !viewersZone(zone) ? ` (${yourTime(next, zone)})` : "";
  return { text: `Next run · ${day} at ${clock}${here}`, hasNext: true };
}
