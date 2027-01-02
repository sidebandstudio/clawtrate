import { z } from "zod";
import type { CheckIn } from "../checkins/state.ts";
import {
  BOT_MIN_EVERY_MS,
  MISSED_GRACE_MS,
  clockParts,
  nextRun,
  parseSchedule,
  timeOnDays,
  type Schedule,
} from "../checkins/schedule.ts";
import type { Payload, StateView } from "../types.ts";
import { MAX_MESSAGE_FILES } from "../wire/frames.ts";
import { MAX_BOT_CHECKINS, ownCheckInName } from "./record.ts";
import { scheduledTime } from "./routines.ts";
import {
  askedIn,
  defineTool,
  madeAlready,
  madeBefore,
  nextAskId,
  refuse,
  type ToolContext,
  type ToolResult,
} from "./tool.ts";

/** A time with its offset from UTC, or `Z`: never one read in this computer's own zone. */
const ZONED =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|([+-])(\d{2}):(\d{2}))$/i;

/** The time `text` names, or undefined when it has no offset or is not on the calendar or clock. */
export function zonedTime(text: string): number | undefined {
  const parts = ZONED.exec(text);
  if (parts === null) return undefined;
  const [year, month, day, hour, minute, second = 0, , offsetHour = 0, offsetMinute = 0] = parts
    .slice(1)
    .map((part) => (part === undefined || part === "+" || part === "-" ? undefined : Number(part)));
  const date = new Date(Date.UTC(year as number, (month as number) - 1, day, hour, minute, second));
  // 30 February would roll on to March: only a date that exists is taken.
  const real =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === (month as number) - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second &&
    (offsetHour as number) < 24 &&
    (offsetMinute as number) < 60;
  if (!real) return undefined;
  return Date.parse(text);
}

/** What `schedule_check_in` is given, as the tool reads it. */
interface Given {
  readonly text: string;
  readonly at?: string | undefined;
  readonly every_minutes?: number | undefined;
  readonly cron?: string | undefined;
  readonly time_zone?: string | undefined;
  readonly name?: string | undefined;
  readonly new_task_each_time?: boolean | undefined;
  readonly files?: readonly string[] | undefined;
}

/** The destination shown on the approval and sent to the record. */
export const routineTarget = (each: unknown) => (each === true ? "new-task" : "one-task");

/** The check-in a call schedules, as `checkin.schedule` takes it, or why its input can't be one. */
function checkInOf(
  input: Given,
  context: Pick<ToolContext, "botId" | "taskId">,
): { payload: Payload } | { refused: string } {
  const given = [input.at, input.every_minutes, input.cron].filter((each) => each !== undefined);
  if (given.length !== 1) return { refused: "Give exactly one of at, every_minutes or cron." };
  let schedule;
  if (input.at !== undefined) {
    const at = zonedTime(input.at);
    if (at === undefined || Number.isNaN(at)) {
      return {
        refused:
          "at needs a real date and time in ISO 8601 with its offset, such as 2026-12-24T09:00Z.",
      };
    }
    schedule = { kind: "once", at };
  } else if (input.every_minutes !== undefined) {
    schedule = { kind: "every", ms: input.every_minutes * 60_000 };
  } else {
    if (input.time_zone === undefined) return { refused: "A cron schedule needs its time_zone." };
    schedule = { kind: "cron", expression: input.cron, timeZone: input.time_zone };
  }
  const { botId, taskId } = context;
  return {
    payload: {
      botId,
      taskId,
      text: input.text,
      schedule,
      target: routineTarget(input.new_task_each_time),
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.files === undefined ? {} : { files: input.files }),
    },
  };
}

const TOOL = "check-in";

/**
 * What makes two asks for a check-in the same: its message, schedule, place to run, name, and the
 * files it is given by id, in their order. None said and an empty list are the same ask.
 */
function sameAsk({ text, schedule, target, name, files }: Payload): unknown {
  const body = String(text).trim();
  // As the record keeps it, with no time an `every` counts from: that is the time it was made.
  const kept = parseSchedule({ anchor: 0, ...(schedule as Payload) });
  const given = Array.isArray(files) && files.length > 0 ? [files] : [];
  return [body, kept, target, ownCheckInName(name, body).trim(), ...given];
}

/**
 * What a retry is told of the check-in `id` that an earlier attempt of its turn made: what that
 * attempt was told, while it is as it was made. One changed, turned off or removed since is left
 * so, and the bot is told which.
 */
function toldAgain(checkIn: CheckIn | undefined, id: string): ToolResult {
  const said = (what: string) => ({
    text: `You already scheduled the check-in ${id}. ${what}`,
    existed: true as const,
  });
  if (checkIn === undefined) return said("It has been removed since: don't schedule it again.");
  if (checkIn.pausedReason !== null) return said("It has been turned off since: leave it off.");
  if (checkIn.changeId !== id) return said("It has been changed since: leave it as it is.");
  const { schedule, createdAt } = checkIn;
  return { text: scheduled(id, nextRun(schedule, createdAt), schedule), existed: true };
}

/** Enough to show that a cron expression meant as once a month also runs on other days. */
const RUNS_TOLD = 6;

/**
 * The next runs from `first` of a cron schedule that isn't one time on days of the week, each with
 * its weekday: read back, one that says something else than was meant is seen. Empty for any other.
 */
function runsAhead(schedule: Schedule, first: number): string {
  if (schedule.kind !== "cron" || timeOnDays(schedule.expression) !== undefined) return "";
  const { timeZone } = schedule;
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" });
  const runs: string[] = [];
  for (let at: number | null = first; at !== null && runs.length < RUNS_TOLD;) {
    const { year, month, day, hour, minute } = clockParts(at, timeZone);
    runs.push(`${weekday.format(at)} ${year}-${month}-${day} ${hour}:${minute}`);
    at = nextRun(schedule, at);
  }
  return (
    ` It runs ${runs.join(", ")} and so on. If that isn't what was asked for, remove it and ` +
    "schedule it again."
  );
}

/** The first run as the routine tools give it. */
const scheduled = (id: string, first: number | null, schedule: Schedule): string =>
  `Scheduled the check-in ${id}. Its first run is at ${scheduledTime(Number(first), schedule)}.` +
  `${runsAhead(schedule, Number(first))}\n${SCHEDULED_TEXT}`;

/** What a bot does once it has scheduled one: without it, it tries the work out first. */
export const SCHEDULED_TEXT =
  "Don't try it out or look anything up for it now. Say what comes and when, and that Clawtrate has " +
  "to be running then, in one or two short sentences.";

/** The check-ins the turn `earlier` made with this tool for exactly `ask`, oldest first. */
const madeFor =
  (ask: Payload) =>
  (state: StateView, earlier: string): { id: string }[] =>
    // The check-in's id is the first its command made.
    askedIn(state, TOOL, earlier, sameAsk(ask)).made.map(([id]) => ({ id: id! }));

export const scheduleCheckIn = defineTool({
  name: "schedule_check_in",
  description:
    "Schedules a check-in for yourself: a message you are sent at set times, each run starting a " +
    "turn. Give exactly one of at (once), every_minutes (every so often, the first run that long " +
    "from now) or cron (with time_zone). Its runs come to this task unless new_task_each_time is " +
    "true. Each run is given its own copy of every file of this chat that text names in full, such as " +
    "report.xlsx, unless its runs come to a bot team's chat. This task shows a line saying what was " +
    "scheduled. Returns the check-in's id and its " +
    `first run. You can hold at most ${MAX_BOT_CHECKINS} check-ins you scheduled, and none runs ` +
    `more often than every ${BOT_MIN_EVERY_MS / 60_000} minutes: for one more often, say that ` +
    "the person can make it on the Routines page. One you schedule in a " +
    "routine's run, or in work that run led to, first runs at least " +
    `${BOT_MIN_EVERY_MS / 60_000} minutes after that run. ` +
    "Runs need Clawtrate running and its computer awake. After sleep, a one-time or repeating " +
    "reminder can run late. A cron run more than " +
    `${MISSED_GRACE_MS / 60_000} minutes late is skipped. When the person asks ` +
    "for something at a set time, say so once. The person sees your check-ins " +
    "as routines, on the Routines page; list_routines lists them, and the routine tools change " +
    "or remove one.",
  input: {
    text: z
      .string()
      .min(1)
      .max(20_000)
      .describe(
        "What you are sent at each run. Say what to do and leave how to that run: give no web address or " +
          "command you haven't used already.",
      ),
    at: z
      .string()
      .optional()
      .describe("Once: the time, in ISO 8601 with its offset, such as 2026-12-24T09:00:00+01:00."),
    every_minutes: z
      .number()
      .int()
      .optional()
      .describe(
        "Every so often: the minutes between runs. For a time of day give cron, which keeps to it " +
          "when the clocks change.",
      ),
    cron: z
      .string()
      .optional()
      .describe(
        "On a cron expression of five fields, such as 0 8 * * 1-5 for weekdays at 08:00, " +
          "0 8 * * 1#1,1#3 for the first and third Monday of a month or 0 8 * * 5#L for its last " +
          "Friday. With both a day of the month and a weekday, it runs on either. None runs every " +
          "other week.",
      ),
    time_zone: z
      .string()
      .optional()
      .describe("With cron: the IANA time zone it keeps, such as Europe/Berlin."),
    name: z
      .string()
      .max(1000)
      .optional()
      .describe("A short name of one line; made from the text when left out."),
    new_task_each_time: z.boolean().optional().describe("Whether each run starts a new task."),
    files: z
      .array(z.string())
      .max(MAX_MESSAGE_FILES)
      .optional()
      .describe("Only after this tool said that two files have one name: the id the person chose."),
  },
  refusal(input, context) {
    const asked = checkInOf(input, context);
    if ("refused" in asked) return asked.refused;
    // One that finds the check-in an earlier attempt made schedules none, so nothing refuses it.
    if (madeAlready(context, madeFor(asked.payload)) !== undefined) return undefined;
    return context.refusal("checkin.schedule", asked.payload);
  },
  run(input, context) {
    const asked = checkInOf(input, context);
    if ("refused" in asked) return refuse(asked.refused);
    const { payload: ask } = asked;
    // A turn that retries one stopped on a usage limit schedules nothing an earlier attempt did.
    const before = madeBefore(context, madeFor(ask));
    if (before !== undefined) {
      return toldAgain(
        context.record.view((state) => state.checkIn(before.id)),
        before.id,
      );
    }
    const result = context.commit("checkin.schedule", ask, nextAskId(context, TOOL, sameAsk(ask)));
    if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    const made = result.events.find((event) => event.kind === "checkin.created");
    const checkIn = made?.payload.checkIn as CheckIn;
    return {
      text: scheduled(checkIn.id, checkIn.nextRunAt, checkIn.schedule),
      ...(typeof checkIn.name === "string" ? { title: checkIn.name } : {}),
    };
  },
});
