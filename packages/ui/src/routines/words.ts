import type { Routine } from "@clawtrate/core";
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

/** The delete confirmation's last sentence (F-352). */
export function deleteLastRunLine(routine: Routine, now: number): string {
  return routine.lastRunAt === null
    ? "It hasn't run yet."
    : `Its last run was ${when(routine.lastRunAt, now, routine.schedule.tz ?? viewerZone()).replace(/ (\d{1,2}:\d{2}\s[AP]M)$/u, " at $1")}.`;
}
