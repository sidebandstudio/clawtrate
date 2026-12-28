import type { Bot, ConnectionState, Routine, RoutineChatFile, RoutineFile } from "@clawtrate/core";
import {
  fullWhen,
  routineZone,
  scheduleWords,
  viewerZone,
  when,
  zoneCity,
  zoneWords,
} from "./schedule.ts";
import { atStart } from "../format.ts";

/** What a pause, a resume or a delete says in the view's notice, as Settle does, and its Undo. */
export const ROUTINE_SAID = {
  paused: (name: string) => `Paused “${name}”`,
  resumed: (name: string) => `Resumed “${name}”`,
  deleted: (name: string) => `Deleted “${name}”`,
  /** Said once Undo has put it back, as the engine confirmed. */
  putBack: (name: string) => `Put back “${name}”`,
  /** Undo of a delete an engine turned out not to know: only on an unexpected answer. */
  cantRestore: "This engine can't bring it back.",
  /** Undo of a delete after it was purged, an hour on. */
  gone: (name: string) => `Couldn't put back “${name}”: it's gone for good.`,
} as const;

/** The files a routine keeps, in its editor and on its page. */
export const ROUTINE_FILES = {
  label: "Files",
  add: "Add a file",
  which: (name: string) => `Which ${name} should it use?`,
  /** One of several files of a name, by who sent it, when, and its size. */
  one: (file: RoutineChatFile, at: string, size: string) =>
    `${file.by === "bot" ? "From the bot" : "From you"}, ${at}, ${size}`,
  none: "Don't use one",
  /** Files of one name past the newest the engine lists. */
  older: (count: number) =>
    count === 1
      ? "1 older file with this name isn't shown."
      : `${count} older files with this name aren't shown.`,
  /** Names past the most the engine lists. */
  more: (count: number) =>
    `The instructions name ${count} more ${count === 1 ? "file" : "files"} than can be shown. Name fewer.`,
  /** `chat`: the open chat's title, or null for the bot's own chat. */
  from: (chat: string | null, bot: string) =>
    `Named in the instructions, from ${chat === null ? `your chat with ${bot}` : `“${chat}”`}.`,
  /** Said when a save finds files the person hasn't seen yet. */
  look: "Check the files it will use, then save.",
  failed: "Couldn't look for files in this chat. Add the ones it needs.",
  /** Why it doesn't run, on its page. */
  lost: (files: readonly RoutineFile[]) => {
    const names = files.filter((file) => file.lost).map((file) => file.name);
    return names.length === 1
      ? `${names[0]} is missing. This routine won't run until you choose it again.`
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)} are missing. This routine won't run until you choose them again.`;
  },
} as const;

/** The notice's way back. */
export const UNDO = "Undo";

export const ROUTINES_EMPTY = {
  title: "No routines yet",
  body: "A routine runs one of your bots on a schedule: a morning summary, a weekly check.",
} as const;

/** Enabled routines by next run, then paused ones by name (automation.md section 3). */
export function ordered(routines: Routine[]): Routine[] {
  return [...routines].sort((a, b) =>
    a.enabled !== b.enabled
      ? a.enabled
        ? -1
        : 1
      : a.enabled
        ? (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) || a.name.localeCompare(b.name)
        : a.name.localeCompare(b.name),
  );
}

/** The schedule as a row and the page say it, with its zone: "Weekdays at 8:00 AM, New York". */
export function scheduleLine(
  routine: Routine,
  /** On the engine, the machine the routine runs on. */
  on?: string,
): { text: string; written: boolean } {
  const words = scheduleWords(routine.schedule);
  const zone = zoneWords(routine.schedule, on);
  return { text: zone ? `${words.text}, ${zone}` : words.text, written: words.written };
}

/** The zone a routine's times are said in: its own, else the viewer's. */
export const zoneOf = (routine: Routine) => routineZone(routine.schedule) ?? viewerZone();

/** "today at 8:00 AM", "Dec 15 at 8:00 AM", in `tz`. */
const whenAt = (ms: number, now: number, tz: string) =>
  when(ms, now, tz).replace(/ (\d{1,2}:\d{2}\s[AP]M)$/u, " at $1");

/**
 * When a one-time routine was due, while it waits for its bot's folder: the engine keeps it due and
 * runs it once the folder is back (docs/engine-v2.md, "A missing bot folder"). Null for any other.
 */
export function waitingSince(
  routine: Routine,
  bot: Pick<Bot, "missingFolder">,
  now: number,
): string | null {
  const due = routine.nextRunAt;
  return routine.schedule.kind === "at" &&
    routine.enabled &&
    due !== null &&
    due < now &&
    bot.missingFolder !== undefined
    ? whenAt(due, now, zoneOf(routine))
    : null;
}

/** What Routines says of it, with `since` as `waitingSince` gives it. */
export const folderWaitWords = (since: string, bot: string) =>
  `Was due ${since}. It runs once ${bot}'s folder is back.`;

/** The next time the gateway reported, in the routine's zone. */
export function nextRunWords(routine: Routine, now: number): string {
  if (!routine.enabled) return "None while paused";
  if (routine.nextRunAt !== null) return fullWhen(routine.nextRunAt, now, zoneOf(routine));
  return routine.schedule.kind === "at" && routine.lastRunAt !== null
    ? "None: it ran once and is done"
    : "None scheduled";
}

/** The time zone note below Next run in the routine's detail. */
export function nextRunZoneWords(routine: Routine, now: number, on?: string): string | null {
  const at = routine.nextRunAt;
  if (at === null || !routine.enabled) return null;
  const tz = routineZone(routine.schedule);
  if (!tz)
    return routine.schedule.kind === "cron"
      ? `Your time. The schedule itself runs in ${on ?? "the gateway"}'s time zone.`
      : "Your time";
  const yours = when(at, now, viewerZone());
  return when(at, now, tz) === yours
    ? `${zoneCity(tz)} time`
    : `${yours.replace(/^\S+ /u, "")} your time`;
}

export function omittedWords(omitted: number, on?: string): string {
  return `${on === undefined ? "The gateway" : atStart(on)} has ${omitted} more ${omitted === 1 ? "routine" : "routines"} than Clawtrate keeps.`;
}

/**
 * A delete held to the version of the routine the person saw, on an engine that keeps guards; on
 * any other, or for one the engine named no change for, a delete as before.
 */
export const deleteGuard = (
  connection: Pick<ConnectionState, "routineGuards">,
  routine: Routine,
): { ifChange?: string } =>
  connection.routineGuards === true && routine.change !== undefined
    ? { ifChange: routine.change }
    : {};

/** What a delete held to a version since changed says, before it asks again. */
export const DELETE_CHANGED = "This routine changed. Check it before deleting it.";

/** The delete confirmation's last sentence (F-352). */
export function deleteLastRunLine(routine: Routine, now: number): string {
  return routine.lastRunAt === null
    ? "It hasn't run yet."
    : `Its last run was ${whenAt(routine.lastRunAt, now, routine.schedule.tz ?? viewerZone())}.`;
}
