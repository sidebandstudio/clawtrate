// A bot's tools for its own routines: list them, pause or resume one, change when it runs or its
// message, and remove one. Each change is `checkin.bot.change`, which makes the write the Routines
// button makes and leaves the bot's line with Undo in its task; then the tool reads the routine
// back and says what it found.
import { ROUTINE_DAYS, runsOnDays } from "@clawtrate/agents";
import { z } from "zod";
import { clockTime, lineZone } from "../checkins/commands.ts";
import type { Schedule } from "../checkins/schedule.ts";
import type { ListedCheckIn, ShownCheckIn } from "../checkins/state.ts";
import type { CommitResult } from "../types.ts";
import type { RoutineChange, TaskLine } from "../wire/frames.ts";
import { defineTool, refuse, type ToolContext, type ToolResult } from "./tool.ts";

type Day = (typeof ROUTINE_DAYS)[number];

/** The most of its routines a bot is listed at once: the most a page of `checkins.list` gives. */
const MAX_LISTED = 200;
/** A time of day on a 24-hour clock, as the Routines page writes one. */
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const TIME_REFUSED = "time is the time of day as HH:MM on a 24-hour clock, such as 08:30.";
export const ZONE_REFUSED = "time_zone is one of the IANA time zones, such as Europe/Berlin.";
/** The zones a routine is written in: those the Routines page offers. */
const ZONES: ReadonlySet<string> = new Set([...Intl.supportedValuesOf("timeZone"), "UTC"]);

const ROUTINE_ID = z.string().describe("The routine's id, as list_routines gives it.");

/** The days a plain `<minute> <hour> * * <days>` expression runs on, in week order; or undefined. */
function plainDays(days: string): number[] | undefined {
  if (days === "*") return [0, 1, 2, 3, 4, 5, 6];
  const found = new Set<number>();
  for (const part of days.split(",")) {
    const range = /^([0-7])(?:-([0-7]))?$/.exec(part);
    if (range === null) return undefined;
    const from = Number(range[1]);
    const to = range[2] === undefined ? from : Number(range[2]);
    if (to < from) return undefined;
    for (let day = from; day <= to; day++) found.add(day % 7);
  }
  return [...found].sort((a, b) => a - b);
}

/** A schedule of days and a time, as `change_routine_schedule` takes it, when it is one. */
function daysAndTime(schedule: Schedule) {
  if (schedule.kind !== "cron") return undefined;
  const parts = /^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/.exec(schedule.expression);
  const days = parts === null ? undefined : plainDays(parts[3]!);
  const [minute, hour] = [Number(parts?.[1]), Number(parts?.[2])];
  if (days === undefined || minute > 59 || hour > 23) return undefined;
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    days: days.map((day) => ROUTINE_DAYS[day]!),
    time: `${pad(hour)}:${pad(minute)}`,
    time_zone: schedule.timeZone,
  };
}

/** When a routine runs, as list_routines gives it. */
function runsOf(schedule: Schedule) {
  const plain = daysAndTime(schedule);
  if (plain !== undefined) return plain;
  switch (schedule.kind) {
    case "once":
      return { once_at: clockTime(schedule.at, "UTC") };
    case "every":
      return { every_minutes: schedule.ms / 60_000 };
    case "cron":
      return { cron: schedule.expression, time_zone: schedule.timeZone };
  }
}

/** When a routine runs, in words. */
function runsWords(schedule: Schedule): string {
  const plain = daysAndTime(schedule);
  if (plain === undefined) {
    if (schedule.kind === "once") return `once, at ${clockTime(schedule.at, "UTC")}`;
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

function foundWords(found: ShownCheckIn | undefined): string {
  if (found === undefined) return "it is no longer listed.";
  if (!found.enabled) return "it is paused.";
  if (found.nextRunAt === null) return "it is on, with no run left.";
  return `it is on, and its next run is ${clockTime(found.nextRunAt, lineZone(found.schedule))}.`;
}

type Line = Extract<TaskLine, { kind: "routine-changed" }>;

/** Commits the bot's change and gives its line, or a refusal the agent reads. */
function change(
  context: ToolContext,
  checkInId: string,
  what: RoutineChange,
  given: { schedule?: Schedule; text?: string } = {},
): Line {
  const { botId, taskId } = context;
  const result: CommitResult = context.commit("checkin.bot.change", {
    botId,
    taskId,
    checkInId,
    change: what,
    ...given,
  });
  if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
  const sent = result.events.find((event) => event.kind === "message.sent");
  return sent?.payload.line as Line;
}

const said = (text: string, line: Line): ToolResult => ({ text, title: line.name });

export const listRoutines = defineTool({
  name: "list_routines",
  description:
    "Lists your routines: the messages you are sent at set times, which the person sees on the " +
    "Routines page, whoever made them. Returns each one's id, name, whether it is on or paused, " +
    "when it runs, its next run and the start of its message. Changes nothing.",
  input: {},
  run(_input, context) {
    const read = context.record.readers()["checkins.list"]!({
      botId: context.botId,
      limit: MAX_LISTED,
    });
    if ("refused" in read) return refuse(read.refused);
    const { checkIns, next } = read.value as { checkIns: ListedCheckIn[]; next: unknown };
    const routines = checkIns.map((each) => ({
      id: each.id,
      name: each.name,
      state: each.enabled ? "on" : "paused",
      runs: runsOf(each.schedule),
      next_run:
        each.enabled && each.nextRunAt !== null
          ? clockTime(each.nextRunAt, lineZone(each.schedule))
          : null,
      made_by: MADE_BY[each.madeBy] ?? each.madeBy,
      ...(each.purpose === "brief" ? { brief: true } : {}),
      message: each.preview,
    }));
    return JSON.stringify({ routines, ...(next === null ? {} : { more: true }) });
  },
});

export const pauseRoutine = defineTool({
  name: "pause_routine",
  description:
    "Pauses one of your routines, as Pause on the Routines page does: it does not run until it " +
    "is resumed. This task shows a line saying so, and the person can undo it. Returns what the " +
    "routine reads as after the change, or why it was refused.",
  input: { routine_id: ROUTINE_ID },
  run({ routine_id }, context) {
    const line = change(context, routine_id, "paused");
    const found = foundWords(readBack(context, routine_id));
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
  run({ routine_id }, context) {
    const line = change(context, routine_id, "resumed");
    const found = foundWords(readBack(context, routine_id));
    return said(`Resumed the routine "${line.name}". Read back: ${found}`, line);
  },
});

export const changeRoutineSchedule = defineTool({
  name: "change_routine_schedule",
  description:
    "Changes when one of your routines runs: on the days given, at one time of day, in one time " +
    "zone, as the Routines page sets it. This task shows a line saying so, and the person can " +
    "undo it. Returns when it runs and its next run, read back after the change, or why it was " +
    "refused.",
  input: {
    routine_id: ROUTINE_ID,
    days: z
      .array(z.enum(ROUTINE_DAYS))
      .min(1)
      .describe("The days it runs on; all seven for every day."),
    time: z.string().describe("The time of day it runs, as HH:MM on a 24-hour clock."),
    time_zone: z.string().describe("The IANA time zone it keeps, such as Europe/Berlin."),
  },
  run({ routine_id, days, time, time_zone }, context) {
    const at = TIME.exec(time);
    if (at === null) return refuse(TIME_REFUSED);
    if (!ZONES.has(time_zone)) return refuse(ZONE_REFUSED);
    const numbers = [...new Set(days.map((day: Day) => ROUTINE_DAYS.indexOf(day)))].sort(
      (a, b) => a - b,
    );
    // Written as the Routines page writes a time on days: every day, weekdays, or the days listed.
    const on =
      numbers.length === 7 ? "*" : numbers.join() === "1,2,3,4,5" ? "1-5" : numbers.join(",");
    const expression = `${Number(at[2])} ${Number(at[1])} * * ${on}`;
    const schedule: Schedule = { kind: "cron", expression, timeZone: time_zone };
    const line = change(context, routine_id, "schedule", { schedule });
    const found = readBack(context, routine_id);
    const runs = found === undefined ? "" : `it runs ${runsWords(found.schedule)}, and `;
    return said(
      `Changed when the routine "${line.name}" runs. Read back: ${runs}${foundWords(found)}`,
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
  run({ routine_id, message }, context) {
    const line = change(context, routine_id, "message", { text: message });
    const found = readBack(context, routine_id);
    const kept = found?.text === message ? "its message is the one you gave, and " : "";
    return said(
      `Changed the message of the routine "${line.name}". Read back: ${kept}${foundWords(found)}`,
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
  run({ routine_id }, context) {
    const line = change(context, routine_id, "removed");
    const found = foundWords(readBack(context, routine_id));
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
