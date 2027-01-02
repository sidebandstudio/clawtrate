import type {
  Bot,
  ConnectionState,
  MissedWhy,
  Routine,
  RoutineChatFile,
  RoutineFile,
} from "@clawtrate/core";
import {
  fullWhen,
  offsetAt,
  otherZone,
  routineZone,
  scheduleWords,
  viewersZone,
  viewerZone,
  when,
  yourTime,
  zoneCity,
  zoneWords,
} from "./schedule.ts";
import { sizeWords } from "../bots/file-words.ts";
import { atStart } from "../format.ts";

/** Why nothing ran on the computer in use, by what is known of it (`useAway`). */
export type Away = Record<MissedWhy | "unknown", string>;

/** A routine in a notice or a question, with its bot: two bots can have one of the same name. */
export const ofBot = (name: string, bot: string) => `“${name}” for ${bot}`;

/** What a pause, a resume or a delete says in the view's notice, as Settle does, and its Undo. */
export const ROUTINE_SAID = {
  paused: (name: string, bot: string) => `Paused ${ofBot(name, bot)}`,
  resumed: (name: string, bot: string) => `Resumed ${ofBot(name, bot)}`,
  deleted: (name: string, bot: string) => `Deleted ${ofBot(name, bot)}`,
  /** Said once Undo has put it back, as the engine confirmed. */
  putBack: (name: string, bot: string) => `Put back ${ofBot(name, bot)}`,
  /** Undo of a delete an engine turned out not to know: only on an unexpected answer. */
  cantRestore: (name: string, bot: string) => `This engine can't bring back ${ofBot(name, bot)}.`,
  /** Undo of a delete after it was purged, an hour on. */
  gone: (name: string, bot: string) => `Couldn't put back ${ofBot(name, bot)}: it's gone for good.`,
} as const;

/** Two names are the same where a person would read them so. */
export const nameKey = (name: string) => name.normalize("NFC").toLowerCase();

/** A file's name; where another of `files` shares it, with its size, and its place if that is the same. */
export function fileLabel(file: RoutineFile, files: readonly RoutineFile[]): string {
  const same = files.filter((each) => nameKey(each.name) === nameKey(file.name));
  if (same.length < 2) return file.name;
  const size = sizeWords(file.size);
  const alike = same.filter((each) => sizeWords(each.size) === size);
  return alike.length < 2
    ? `${file.name} (${size})`
    : `${file.name} (${size}, ${alike.indexOf(file) + 1} of ${alike.length})`;
}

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
  loading: "Loading files…",
  unread: "Couldn't read the files.",
  /** Beside that, for a routine that is already made. */
  asTheyAre: "If you save now, they stay as they are and no new ones are added.",
  /** Read, but of a version made since the editor opened. */
  changed: "The files show with the new version.",
  /** A save that would have to know them. */
  readFirst: "Read the files again, or leave them out.",
  readBefore: "Read the files again before you save.",
  leaveOut: "Leave them out",
  /** Why it doesn't run, on its page, before the names are read. */
  someLost: (count: number) =>
    count === 1
      ? "A file is missing. This routine won't run until you choose it again."
      : `${count} files are missing. This routine won't run until you choose them again.`,
  /** The file chosen isn't where it was any more. */
  moved: (name: string) => `${name} couldn't be read. It may have moved.`,
  /** Why it doesn't run, on its page. */
  lost: (files: readonly RoutineFile[]) => {
    const names = files.filter((file) => file.lost).map((file) => fileLabel(file, files));
    return names.length === 1
      ? `${names[0]} is missing. This routine won't run until you choose it again.`
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)} are missing. This routine won't run until you choose them again.`;
  },
} as const;

/** The notice's way back. */
export const UNDO = "Undo";

/** On a failed run's page, the ways to its chat and to the chat of the run Run now started there. */
export const RUN_CHATS = {
  failed: "Open failed run's chat",
  started: "Open new run's chat",
} as const;

/** Beside those, how the new run went, as its record says it. */
export const newRunWords = (outcome: string) => `New run: ${outcome}`;

/** What a missed run's line says of its routine before Run now (`RunReview.tsx`). */
export const RUN_REVIEW = {
  label: (name: string) => `What Run now runs: ${name}`,
  checking: "Checking what this routine says now…",
  failed: (error: string) => `Couldn't check this routine: ${error}`,
  changed: "This routine changed. Review it before you run it.",
  held: "Review this routine before you run it.",
  refused: "This routine changed, so the run didn't start.",
  reveal: "Review",
  /** No routine came back: it was deleted, or the read didn't go through. */
  unread: "This routine couldn't be read.",
  notNow: "This routine can't be run from here now.",
  tooLong: "This routine is too long to show in full, so it can't be run from here.",
  /** The engine gave no guard: the chat it runs in is archived or gone. */
  noGuard: "Clawtrate couldn't confirm that this routine can run here.",
  /** An engine from before it gave any, on that computer. */
  older: (computer: string) =>
    `The engine on ${computer} needs an update to run this routine from here.`,
  /** The files its run is given, by name. */
  files: (names: string) => `Files: ${names}`,
  newChat: (bot: string) => `Runs in a new chat with ${bot}`,
  firstChat: (bot: string) => `Runs in its own chat with ${bot}, made at its first run`,
  thisChat: (bot: string) => `Runs in this chat with ${bot}`,
  namedChat: (chat: string, bot: string) => `Runs in “${chat}” with ${bot}`,
  unlistedChat: (bot: string) => `Runs in a chat with ${bot} that isn't listed here`,
  phone: " and tells your phone",
  once: (enabled: boolean) =>
    enabled
      ? "Runs the saved routine once and leaves its schedule as it is."
      : "Runs the saved routine once, leaves its schedule as it is and keeps it paused.",
} as const;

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
  routine: Pick<Routine, "schedule">,
  /** On the engine, the machine the routine runs on. */
  on?: string,
): { text: string; written: boolean } {
  const words = scheduleWords(routine.schedule);
  const zone = zoneWords(routine.schedule, on);
  return { text: zone ? `${words.text}, ${zone}` : words.text, written: words.written };
}

/** The zone a routine's times are said in: its own, else the viewer's. */
export const zoneOf = (routine: Pick<Routine, "schedule">) =>
  routineZone(routine.schedule) ?? viewerZone();

/** "today at 8:00 AM", "Dec 15 at 8:00 AM", in `tz`. */
export const whenAt = (ms: number, now: number, tz: string) =>
  when(ms, now, tz).replace(/ (\d{1,2}:\d{2}(?:\s[AP]M)?)$/u, " at $1");

/** `whenAt` in the routine's zone, named where it isn't the viewer's. */
export function ownWhen(ms: number, now: number, routine: Routine): string {
  return [whenAt(ms, now, zoneOf(routine)), otherZone(routine)].filter(Boolean).join(" ");
}

/** Two runs of a routine with one time of day are at least this far apart, as the clocks change. */
const RUNS_APART_MS = 23 * 60 * 60_000;

/**
 * A one-time routine turns off after a miss. Pausing a repeating one hides its old miss.
 * The engine names one time it was due and when it found nothing had run since. Where another run
 * could have been due in between, both times are said, and no other time is made up.
 * `away`: why nothing ran, as the line in its chat says it.
 */
export function missedWords(routine: Routine, now: number, away?: Away): string | null {
  if (!routine.enabled && routine.schedule.kind !== "at") return null;
  // The engine distinguishes a disconnected computer from two using the same connection.
  if (routine.lastSkip === "away")
    return routine.lastError ? `Last run skipped. ${routine.lastError}` : "Last run skipped.";
  if (routine.lastSkip !== "missed") return null;
  // An engine from before it kept the time names none.
  const { lastDueAt: due, lastRunAt: found, schedule } = routine;
  const why = away ? `: ${away[routine.lastMissed ?? "unknown"]}.` : ".";
  if (due === undefined) return `Missed its last run${why}`;
  const onceADay = schedule.kind !== "cron" || !scheduleWords(schedule).written;
  if (found === null || found <= due || (onceADay && found - due < RUNS_APART_MS))
    return `Didn't run ${ownWhen(due, now, routine)}${why}`;
  return `Didn't run between ${whenAt(due, now, zoneOf(routine))} and ${ownWhen(found, now, routine)}${why}`;
}

/**
 * When a routine runs next, for a list or a sentence that says no schedule: "tomorrow at 8:15 AM",
 * and whose time it is where that isn't the viewer's. Null for one with no next run.
 */
export function dueWords(
  routine: Pick<Routine, "schedule" | "nextRunAt">,
  now: number,
): string | null {
  if (routine.nextRunAt === null) return null;
  const tz = zoneOf(routine);
  const due = whenAt(routine.nextRunAt, now, tz);
  return viewersZone(tz) ? due : `${due} ${zoneCity(tz)} time`;
}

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

/**
 * Why the engine holds a routine made for a bot team's chat, by its kind alone: its row says `why`,
 * and its page `next` too, where the run it stopped recorded no words of its own.
 */
export const TEAM_HOLD = {
  team: {
    why: "The team or its chat changed.",
    next: "Check the original team chat before running this routine again.",
  },
  "team-lost": {
    why: "Its original team chat is gone or couldn't be confirmed.",
    next: "Make a new routine in the team chat you want.",
  },
} as const;

/** What the page of a routine says that landed off with its bot, from another computer. */
export const CAME_OFF =
  "It came here turned off with its bot. Check its chat before you turn it on.";

/** Which of those a routine is held for; null for one that is on, or paused for anything else. */
export const teamHold = ({ enabled, pausedReason }: Routine): keyof typeof TEAM_HOLD | null =>
  !enabled && (pausedReason === "team" || pausedReason === "team-lost") ? pausedReason : null;

/**
 * What a held routine's page says: the engine's own words for the run it stopped. That run started
 * no turn, so the words of any other last run are never given as why it is paused.
 */
export function teamHoldWords(routine: Routine, hold: keyof typeof TEAM_HOLD): string {
  const { why, next } = TEAM_HOLD[hold];
  const stopped = routine.lastStatus === "error" && routine.lastFailure === "not-started";
  return `Paused. ${(stopped && routine.lastError) || `${why} ${next}`}`;
}

/**
 * A one-time routine whose time has passed: nothing is left to resume, so it isn't called paused.
 * One the engine holds for its team keeps the words of that.
 */
export const isOver = (routine: Routine, now: number): boolean =>
  !routine.enabled &&
  routine.schedule.kind === "at" &&
  routine.schedule.at !== null &&
  Date.parse(routine.schedule.at) <= now &&
  teamHold(routine) === null;

/** What the page of a paused routine says, and its editor in place of a next run. */
export const PAUSED = "Paused. It won't run until resumed.";

export function runTimeWords(
  routine: Routine,
  at: number,
  now: number,
  say: (ms: number, now: number, tz: string) => string = fullWhen,
): string {
  const timeZone = zoneOf(routine);
  const time = say(at, now, timeZone);
  // An hourly routine can run twice at the same wall time when the clocks go back.
  const other = at === routine.skipAt ? routine.nextRunAt : routine.skipAt;
  if (other == null || say(other, now, timeZone) !== time) return time;
  const offset = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "shortOffset" })
    .formatToParts(at)
    .find((part) => part.type === "timeZoneName");
  return offset ? `${time} (${offset.value})` : time;
}

/** `fullWhen` with "at" before the time. */
const fullAt = (ms: number, now: number, tz: string) =>
  fullWhen(ms, now, tz).replace(/, (?=[^,]+$)/u, " at ");

/** Skip and Undo show each time on the viewer's own day, just as the editor does. */
function withLocalTime(routine: Routine, at: number, time: string): string {
  const zone = zoneOf(routine);
  return viewersZone(zone) ? time : `${time} (${yourTime(at, zone)})`;
}

export const skipMenuTime = (routine: Routine, at: number, now: number) =>
  withLocalTime(routine, at, runTimeWords(routine, at, now));

/** "Tomorrow at 9:00 AM", "Fri Jan 1 at 9:00 AM": how the editor says a next and a skipped run. */
export function previewTime(routine: Routine, at: number, now: number): string {
  const time = runTimeWords(routine, at, now, (...when) =>
    fullAt(...when).replace(/^(Today|Tomorrow|Yesterday), .*(?= at )/u, "$1"),
  );
  return withLocalTime(routine, at, time);
}

/** "today at 9:00 AM", "Wed Dec 30 at 9:00 AM": the skipped run in a list row and its menu. */
export function skippedTime(routine: Routine, at: number, now: number): string {
  const time = runTimeWords(routine, at, now, (...when) =>
    fullAt(...when)
      .replace(/^Today, .*(?= at )/u, "today")
      .replace(/^(?:Tomorrow|Yesterday), /u, ""),
  );
  return withLocalTime(routine, at, time);
}

/** The next time the gateway reported, in the routine's zone. */
export function nextRunWords(routine: Routine, now: number): string {
  if (isOver(routine, now)) return "None scheduled";
  if (!routine.enabled) return "None while paused";
  if (routine.nextRunAt !== null) return runTimeWords(routine, routine.nextRunAt, now);
  return routine.schedule.kind === "at" && routine.lastRunAt !== null
    ? "None: it ran once and is done"
    : "None scheduled";
}

/** The time zone note below Next run in the routine's detail. */
export function nextRunZoneWords(
  routine: Routine,
  _now: number,
  on?: string,
  at = routine.enabled ? routine.nextRunAt : null,
): string | null {
  if (at === null) return null;
  const tz = routineZone(routine.schedule);
  if (!tz)
    return routine.schedule.kind === "cron"
      ? `Your time. The schedule itself runs in ${on ?? "the gateway"}'s time zone.`
      : "Your time";
  // Both clocks can say “today 9:00 AM” on opposite sides of the date line.
  return offsetAt(at, tz) === offsetAt(at, viewerZone())
    ? `${zoneCity(tz)} time`
    : yourTime(at, tz);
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

/** The delete confirmation's last sentence (F-352), in the viewer's own time, as its runs are. */
export function deleteLastRunLine(routine: Routine, now: number): string {
  return routine.lastRunAt === null
    ? "It hasn't run yet."
    : `Its last run was ${whenAt(routine.lastRunAt, now, viewerZone())}.`;
}
