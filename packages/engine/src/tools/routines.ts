// A bot's tools for its own routines: list them, pause or resume one, change when it runs or its
// message, and remove one. Each change is `checkin.bot.change`, which makes the write the Routines
// button makes and leaves the bot's line with Undo in its task; then the tool reads the routine
// back and says what it found.
import { ROUTINE_DAYS } from "@clawtrate/agents";
import { z } from "zod";
import { clockTime, lineZone } from "../checkins/commands.ts";
import { lostLine } from "../checkins/files.ts";
import { BOT_MIN_EVERY_MS, timeOnDays, type Schedule } from "../checkins/schedule.ts";
import { isOver, type ListedCheckIn, type ShownCheckIn } from "../checkins/state.ts";
import { listedZone } from "../situation.ts";
import type { CommitResult } from "../types.ts";
import type { RoutineChange, TaskLine } from "../wire/frames.ts";
import { MAX_TOOL_RESULT_CHARS } from "./limits.ts";
import { defineTool, receiptRefusal, refuse, type ToolContext, type ToolResult } from "./tool.ts";

type Day = (typeof ROUTINE_DAYS)[number];

/** The most of its routines a bot is listed at once: the most a page of `checkins.list` gives. */
const MAX_LISTED = 200;
/**
 * The most UTF-16 units of a routine's name, of the start of its message and of its cron expression
 * that list_routines gives; a longer one is cut, ending in "…". Each is at most six times as long
 * in JSON, so even a routine at its longest leaves room for several under `MAX_TOOL_RESULT_CHARS`.
 */
export const LISTED_TEXT_UNITS = 500;
export const NOT_AN_AFTER =
  "after is the next that list_routines gave you, and works for a day. Leave it out to list them " +
  "from the start.";
/**
 * Where a part of the list stopped: the place of the last routine it gave (when it was made, and
 * its id) and the record's sequence then, so the next part finds what joined the list before it.
 */
const STOPPED = /^(\d{1,16})\.(\d{1,16})\.(.+)$/;
/** A time of day on a 24-hour clock, as the Routines page writes one. */
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const TIME_REFUSED = "time is the time of day as HH:MM on a 24-hour clock, such as 08:30.";
export const ZONE_REFUSED = "time_zone is one of the IANA time zones, such as Europe/Berlin.";
/** The zones a routine is written in: those the Routines page offers. */
const ZONES: ReadonlySet<string> = new Set([...Intl.supportedValuesOf("timeZone"), "UTC"]);

const ROUTINE_ID = z.string().describe("The routine's id, as list_routines gives it.");

/** `text` cut to `LISTED_TEXT_UNITS`, between whole characters, with "…" when it was cut. */
function within(text: string): string {
  if (text.length <= LISTED_TEXT_UNITS) return text;
  let kept = "";
  for (const char of text) {
    if (kept.length + char.length >= LISTED_TEXT_UNITS) break;
    kept += char;
  }
  return `${kept}…`;
}

/** A schedule of days and a time, as `change_routine_schedule` takes it, when it is one. */
function daysAndTime(schedule: Schedule) {
  if (schedule.kind !== "cron") return undefined;
  const plain = timeOnDays(schedule.expression);
  if (plain === undefined) return undefined;
  const { minute, hour, days } = plain;
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    days: days.map((day) => ROUTINE_DAYS[day]!),
    time: `${pad(hour)}:${pad(minute)}`,
    time_zone: schedule.timeZone,
  };
}

/** A one-time reminder may name a time between whole minutes. */
export function scheduledTime(at: number, schedule: Schedule): string {
  if (schedule.kind !== "once" || at % 60_000 === 0) return clockTime(at, lineZone(schedule));
  return new Date(at)
    .toISOString()
    .replace("T", " ")
    .replace(/(?:\.000)?Z$/, " (UTC)");
}

/** When a routine runs, as list_routines gives it. */
function runsOf(schedule: Schedule) {
  const plain = daysAndTime(schedule);
  if (plain !== undefined) return plain;
  switch (schedule.kind) {
    case "once":
      return { once_at: scheduledTime(schedule.at, schedule) };
    case "every":
      return { every_minutes: schedule.ms / 60_000 };
    case "cron":
      return { cron: within(schedule.expression), time_zone: schedule.timeZone };
  }
}

const capital = (day: string) => `${day[0]!.toUpperCase()}${day.slice(1)}`;

/**
 * When a routine on days of the week runs, in words for the bot: `days` in any order, each said
 * once, and the zone by its whole name, which the bot gives back to change it.
 */
function runsOnDays(days: readonly string[], time: string, zone: string): string {
  const kept = ROUTINE_DAYS.filter((day) => days.includes(day));
  const named = kept.map(capital);
  const on =
    kept.length === 7
      ? "every day"
      : kept.join() === "monday,tuesday,wednesday,thursday,friday"
        ? "on weekdays"
        : `on ${named.length === 1 ? named[0] : `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`}`;
  return `${on} at ${time} (${zone})`;
}

/** When a routine runs, in words for the bot. */
function runsWords(schedule: Schedule): string {
  const plain = daysAndTime(schedule);
  if (plain === undefined) {
    if (schedule.kind === "once") return `once, at ${scheduledTime(schedule.at, schedule)}`;
    if (schedule.kind === "every") return `every ${schedule.ms / 60_000} minutes`;
    return `on the cron schedule ${schedule.expression} (${schedule.timeZone})`;
  }
  return runsOnDays(plain.days, plain.time, plain.time_zone);
}

const MADE_BY: Record<string, string> = {
  bot: "you",
  person: "the person",
  import: "brought over",
};

/**
 * The routine as `checkin.get` reads it now: on with its next run, or paused; refused once it is
 * gone. What a change's result says it found.
 */
function readBack(context: ToolContext, checkInId: string): ShownCheckIn | undefined {
  const read = context.record.readers()["checkin.get"]!({ checkInId });
  return "refused" in read ? undefined : (read.value as ShownCheckIn);
}

/** The routine's missing files, by name: its times pass until the person chooses them again. */
function missingFile(context: ToolContext, checkInId: string): string | undefined {
  const lost = context.record
    .view((state) => state.keptFiles(checkInId))
    .filter((file) => file.lost);
  return lost.length === 0 ? undefined : within(lostLine(lost));
}

function foundWords(context: ToolContext, found: ShownCheckIn | undefined): string {
  if (found === undefined) return "it is no longer listed.";
  if (context.record.view((state) => isOver(state, found))) return "it is finished: its time came.";
  if (!found.enabled) return "it is paused.";
  const missing = missingFile(context, found.id);
  if (missing !== undefined)
    return `it is on, but doesn't run: ${missing} Only the person can, on the Routines page.`;
  if (found.nextRunAt === null) return "it is on, with no run left.";
  return `it is on, and its next run is ${scheduledTime(found.nextRunAt, found.schedule)}.`;
}

type Line = Extract<TaskLine, { kind: "routine-changed" }>;

/** The bot's change of its routine `checkInId`, as `checkin.bot.change` takes it. */
function changeOf(
  { botId, taskId }: Pick<ToolContext, "botId" | "taskId">,
  checkInId: string,
  what: RoutineChange,
  given: { schedule?: Schedule; text?: string } = {},
) {
  return { botId, taskId, checkInId, change: what, ...given };
}

/** Keeps that the turn is given the routine's name, which what a change says may hold. */
function names(context: ToolContext, checkInId: string): void {
  if (context.record.view((state) => state.checkIn(checkInId))?.botId === context.botId)
    context.turnReads?.given(context, { routines: [checkInId] });
}

/** Why the change would be refused now, by its command's own decider. */
function changeRefusal(context: ToolContext, ...asked: Parameters<typeof changeOf>) {
  // A refusal with a link throws before the approval question. Keep its read too.
  try {
    const refused = context.refusal("checkin.bot.change", changeOf(...asked));
    if (refused !== undefined) names(context, asked[1]);
    return refused;
  } catch (error) {
    names(context, asked[1]);
    throw error;
  }
}

/** Commits the bot's change and gives its line, or a refusal the agent reads. */
function change(
  context: ToolContext,
  checkInId: string,
  what: RoutineChange,
  given: { schedule?: Schedule; text?: string } = {},
): Line {
  names(context, checkInId);
  const result: CommitResult = context.commit(
    "checkin.bot.change",
    changeOf(context, checkInId, what, given),
  );
  if (result.receipt.status === "refused") throw receiptRefusal(result.receipt);
  const sent = result.events.find((event) => event.kind === "message.sent");
  return sent?.payload.line as Line;
}

const said = (text: string, line: Line): ToolResult => ({ text, title: line.name });

/** How the turn of a routine's last sent message went, which may have failed since it was sent. */
const lastRunOf = (context: ToolContext, each: ListedCheckIn) =>
  each.lastStatus === "sent"
    ? context.record.view((state) => state.turn(state.lastSentRun(each.id)?.turnId ?? "")?.status)
    : undefined;

/** A routine as list_routines gives it. */
const entryOf = (context: ToolContext, each: ListedCheckIn) => ({
  id: each.id,
  name: within(each.name),
  state: each.enabled
    ? "on"
    : context.record.view((state) => isOver(state, each))
      ? "finished"
      : "paused",
  runs: runsOf(each.schedule),
  next_run:
    each.enabled && each.nextRunAt !== null && !each.lostFile
      ? scheduledTime(each.nextRunAt, each.schedule)
      : null,
  ...(each.lostFile && { missing_file: missingFile(context, each.id) }),
  // A missed one is noted once the computer is back, so later than it was due.
  ...(each.lastRunAt !== null &&
    each.lastStatus !== null && {
      last_run: {
        state: each.lastStatus,
        run: lastRunOf(context, each),
        noted: clockTime(each.lastRunAt, lineZone(each.schedule)),
      },
    }),
  made_by: MADE_BY[each.madeBy] ?? each.madeBy,
  ...(each.purpose === "brief" ? { brief: true } : {}),
  message: within(each.preview),
});

export const listRoutines = defineTool({
  name: "list_routines",
  description:
    "Lists your routines: the messages you are sent at set times, which the person sees on the " +
    "Routines page, whoever made them, oldest first. Returns JSON: routines, each one's id, name, " +
    "whether it is on, paused or finished (a one-time one whose time came), when it runs, its " +
    "next run, how its last one went (sent, skipped or failed) and when that was noted, for one " +
    "sent also its run (queued, running, finished, stopped or failed), missing_file where a file it " +
    "keeps is gone (it doesn't run, on or not, until the person chooses the file again on the " +
    "Routines page), and the start of its " +
    "message, as many whole ones as fit; left_out, how many more did not; and next, where this part stopped while " +
    "any are left out, else null: call again with it as after for the rest. A routine added or put " +
    "back between two parts comes in the next one, so by the last part you were given every one " +
    "you have, though one put back can come twice. Changes nothing.",
  input: {
    after: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe("The next a call returned, as it was given, for the routines it left out."),
  },
  run({ after }, context) {
    const { botId } = context;
    const stopped = after === undefined ? null : STOPPED.exec(after);
    if (after !== undefined && stopped === null) return refuse(NOT_AN_AFTER);
    const from = stopped && { at: Number(stopped[1]), id: stopped[3]! };
    const since = stopped && Number(stopped[2]);
    const readers = context.record.readers();
    const found = readers["checkins.joined"]!({ botId, after: from, since });
    if ("refused" in found) return refuse(NOT_AN_AFTER);
    const { head, joined } = found.value as {
      head: number;
      joined: { at: number; checkIn: ListedCheckIn }[];
    };
    const read = readers["checkins.list"]!;
    const listed: ListedCheckIn[] = [];
    let cursor: unknown = from;
    do {
      const page = read({ botId, limit: MAX_LISTED, after: cursor });
      if ("refused" in page) return refuse(page.refused);
      const { checkIns, next } = page.value as { checkIns: ListedCheckIn[]; next: unknown };
      listed.push(...checkIns);
      cursor = next;
    } while (cursor !== null);
    // What joined the list before the place the last part stopped at comes first. A part that stops
    // among those stays at that place, and goes on from when the last one given joined.
    const place = (at: number, id: string, sequence: number) => `${at}.${sequence}.${id}`;
    const entries = [
      ...joined.map(({ at, checkIn }) => ({
        id: checkIn.id,
        entry: entryOf(context, checkIn),
        next: place(from!.at, from!.id, at),
      })),
      ...listed.map((each) => ({
        id: each.id,
        entry: entryOf(context, each),
        next: place(each.createdAt, each.id, head),
      })),
    ];
    const result = (kept: number) =>
      JSON.stringify({
        routines: entries.slice(0, kept).map(({ entry }) => entry),
        left_out: entries.length - kept,
        next: kept > 0 && kept < entries.length ? entries[kept - 1]!.next : null,
      });
    // As many whole entries as fit under the result limit, so it is never cut in the middle.
    let [fits, over] = [0, Math.min(entries.length, MAX_LISTED) + 1];
    while (over - fits > 1) {
      const kept = Math.floor((fits + over) / 2);
      if (result(kept).length <= MAX_TOOL_RESULT_CHARS) fits = kept;
      else over = kept;
    }
    context.turnReads?.given(context, { routines: entries.slice(0, fits).map(({ id }) => id) });
    return result(fits);
  },
});

export const pauseRoutine = defineTool({
  name: "pause_routine",
  description:
    "Pauses one of your routines, as Pause on the Routines page does: it does not run until it " +
    "is resumed. This task shows a line saying so, and the person can undo it. Returns what the " +
    "routine reads as after the change, or why it was refused.",
  input: { routine_id: ROUTINE_ID },
  refusal: ({ routine_id }, context) => changeRefusal(context, context, routine_id, "paused"),
  run({ routine_id }, context) {
    const line = change(context, routine_id, "paused");
    const found = foundWords(context, readBack(context, routine_id));
    return said(`Paused the routine "${line.name}". Read back: ${found}`, line);
  },
});

export const resumeRoutine = defineTool({
  name: "resume_routine",
  description:
    "Turns one of your paused routines on again, as Resume on the Routines page does. This task " +
    "shows a line saying so, and the person can undo it. Returns its next run, read back after " +
    "the change, or why it was refused.",
  input: { routine_id: ROUTINE_ID },
  refusal: ({ routine_id }, context) => changeRefusal(context, context, routine_id, "resumed"),
  run({ routine_id }, context) {
    const line = change(context, routine_id, "resumed");
    const found = foundWords(context, readBack(context, routine_id));
    return said(`Resumed the routine "${line.name}". Read back: ${found}`, line);
  },
});

/** The schedule `change_routine_schedule` sets, as the Routines page writes it; or why not. */
function scheduleOf({ days, time, time_zone }: { days: Day[]; time: string; time_zone: string }) {
  const at = TIME.exec(time);
  if (at === null) return TIME_REFUSED;
  if (!ZONES.has(listedZone(time_zone) ?? "")) return ZONE_REFUSED;
  const numbers = [...new Set(days.map((day: Day) => ROUTINE_DAYS.indexOf(day)))].sort(
    (a, b) => a - b,
  );
  // Written as the Routines page writes a time on days: every day, weekdays, or the days listed.
  const on =
    numbers.length === 7 ? "*" : numbers.join() === "1,2,3,4,5" ? "1-5" : numbers.join(",");
  const expression = `${Number(at[2])} ${Number(at[1])} * * ${on}`;
  const schedule: Schedule = { kind: "cron", expression, timeZone: time_zone };
  return schedule;
}

export const changeRoutineSchedule = defineTool({
  name: "change_routine_schedule",
  description:
    "Changes when one of your routines runs: on the days given, at one time of day, in one time " +
    "zone, as the Routines page sets it. It then repeats every week: to move a one-time routine, " +
    "or for any other repeat, schedule a new one with schedule_check_in and remove this one. This " +
    "task shows a line saying so, and the person can undo it. Its next run comes no sooner than " +
    `${BOT_MIN_EVERY_MS / 60_000} minutes after its last planned run, nor after a routine's run that led ` +
    "to this turn. Returns when it runs and its next run, read back after the change, or why it " +
    "was refused.",
  input: {
    routine_id: ROUTINE_ID,
    days: z
      .array(z.enum(ROUTINE_DAYS))
      .min(1)
      .describe("The days it runs on; all seven for every day."),
    time: z.string().describe("The time of day it runs, as HH:MM on a 24-hour clock."),
    time_zone: z.string().describe("The IANA time zone it keeps, such as Europe/Berlin."),
  },
  refusal({ routine_id, ...when }, context) {
    const schedule = scheduleOf(when);
    if (typeof schedule === "string") return schedule;
    return changeRefusal(context, context, routine_id, "schedule", { schedule });
  },
  run({ routine_id, ...when }, context) {
    const schedule = scheduleOf(when);
    if (typeof schedule === "string") return refuse(schedule);
    const line = change(context, routine_id, "schedule", { schedule });
    const found = readBack(context, routine_id);
    const runs = found === undefined ? "" : `it runs ${runsWords(found.schedule)}, and `;
    return said(
      `Changed when the routine "${line.name}" runs. Read back: ${runs}${foundWords(context, found)}`,
      line,
    );
  },
});

export const changeRoutineMessage = defineTool({
  name: "change_routine_message",
  description:
    "Changes the message of one of your routines: what you are sent at each run, as free text, " +
    "as the Routines page takes it. This task shows a line saying so, and the person can undo " +
    "it. Returns what the routine reads as after the change, or why it was refused.",
  input: {
    routine_id: ROUTINE_ID,
    message: z.string().describe("Its new message, whole."),
  },
  refusal: ({ routine_id, message }, context) =>
    changeRefusal(context, context, routine_id, "message", { text: message }),
  run({ routine_id, message }, context) {
    const line = change(context, routine_id, "message", { text: message });
    const found = readBack(context, routine_id);
    const kept = found?.text === message ? "its message is the one you gave, and " : "";
    return said(
      `Changed the message of the routine "${line.name}". Read back: ${kept}${foundWords(context, found)}`,
      line,
    );
  },
});

export const removeRoutine = defineTool({
  name: "remove_routine",
  description:
    "Removes one of your routines, as Delete on the Routines page does. This task shows a line " +
    "saying so, and for an hour the person can undo it, which puts it back as it was, with its " +
    "runs. Returns what was read back after the change, or why it was refused.",
  input: { routine_id: ROUTINE_ID },
  refusal: ({ routine_id }, context) => changeRefusal(context, context, routine_id, "removed"),
  run({ routine_id }, context) {
    const line = change(context, routine_id, "removed");
    const found = foundWords(context, readBack(context, routine_id));
    const until = clockTime(Number(line.until), "UTC");
    return said(
      `Removed the routine "${line.name}". Read back: ${found} The person can put it back ` +
        `with Undo on the line in this task until ${until}.`,
      line,
    );
  },
});

export const ROUTINE_TOOLS = [
  listRoutines,
  pauseRoutine,
  resumeRoutine,
  changeRoutineSchedule,
  changeRoutineMessage,
  removeRoutine,
];
