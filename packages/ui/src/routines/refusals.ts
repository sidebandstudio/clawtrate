// What a routine action the host didn't send says, by its reason (`RoutineWrite` `not-sent`).
// A moved target (`changed`) and another gateway at the same address (`gateway`) are both a
// connection that changed since the screen was opened; only `admin` is about access.

import type { RoutineKeep, RoutineRestore, RoutineWrite, WeekLimitRefused } from "@clawtrate/core";
import { ofBot, ROUTINE_SAID } from "./words.ts";

/** The engine's refusal when a routine changed after it was shown. */
export const CHANGED_SINCE = "the routine has changed since.";

export type NotSentReason = "admin" | "offline" | "gateway" | "changed";

/** The words after "Couldn't pause: " and the like, in a row's note. */
export function notSentNote(reason: NotSentReason): string {
  return reason === "changed" || reason === "gateway"
    ? "the connection changed since this was opened, so nothing was sent. Look again, then try again."
    : "nothing was sent.";
}

/** The delete confirmation's line. */
export function notSentDelete(reason: NotSentReason): string {
  return reason === "changed" || reason === "gateway"
    ? "The connection changed since this was opened, so nothing was sent. Look again, then try again."
    : "Nothing was sent: this connection can't change routines.";
}

/**
 * A pause's or resume's outcome, under its row; null once saved. One sent and never settled is
 * "Not confirmed", never "Couldn't": it may have landed.
 */
export function switchNote(
  word: "pause" | "resume" | "confirm the team" | "skip this run" | "undo the skip",
  result: RoutineWrite,
  subject?: string,
): string | null {
  const action = subject ? `${word} ${subject}` : word;
  switch (result.status) {
    case "saved":
      return null;
    case "unknown":
      return subject
        ? `Undo for ${subject} not confirmed. ${result.error}`
        : `Not confirmed. ${result.error}`;
    case "refused":
      return `Couldn't ${action}: ${result.error}`;
    case "deleted":
      return `Couldn't ${action}: it was deleted.`;
    case "not-sent":
      return `Couldn't ${action}: ${notSentNote(result.reason)}`;
    case "conflict":
      return `Couldn't ${action}: it changed meanwhile.`;
  }
}

/** A skip that met another device's change: nothing failed, so it is not in red. */
export const CHANGED_ELSEWHERE =
  "This routine changed on another device. Check the new time first.";

export function skipNote(skip: boolean, result: RoutineWrite): string | null {
  return result.status === "conflict"
    ? CHANGED_ELSEWHERE
    : switchNote(skip ? "skip this run" : "undo the skip", result);
}

/** Keeping a routine nobody reads as it is, in the view's notice; null once it is kept. */
export function keepNote(name: string, bot: string, result: RoutineKeep): string | null {
  switch (result.status) {
    case "kept":
      return null;
    case "unknown":
      return `${ofBot(name, bot)}: Not confirmed. ${result.error}`;
    case "refused":
      return `Couldn't keep ${ofBot(name, bot)}: ${result.error}`;
    case "not-sent":
      return `Couldn't keep ${ofBot(name, bot)}: ${notSentNote(result.reason)}`;
  }
}

/** How the last Run now went, under the page's header. */
export type RunNote =
  | { status: "starting" }
  | { status: "already" }
  /** `week`: refused at its bot's weekly limit. */
  | { status: "failed"; error: string; week?: WeekLimitRefused; runGuard?: string }
  /** Sent and never settled: whether a run started isn't known. */
  | { status: "unknown"; error: string };

export function runNoteWords(note: RunNote, paused: boolean, wait?: string): string {
  switch (note.status) {
    case "starting":
      return paused ? "Starting a run. It stays paused." : "Starting…";
    case "already":
      // The engine also refuses a second start while the first is still queued.
      return wait ?? "Already running";
    case "failed":
      return `Couldn't start a run: ${note.error}`;
    case "unknown":
      return `Not confirmed. ${note.error}`;
  }
}

/** Undo of a delete that didn't put it back, in the view's notice; null once it was put back. */
export function restoreNote(name: string, bot: string, result: RoutineRestore): string | null {
  switch (result.status) {
    case "restored":
      return null;
    case "unsupported":
      return ROUTINE_SAID.cantRestore(name, bot);
    case "gone":
      return ROUTINE_SAID.gone(name, bot);
    case "conflict":
      return `Couldn't put back ${ofBot(name, bot)}: it changed meanwhile.`;
    case "unknown":
      return `Undo for ${ofBot(name, bot)} not confirmed. ${result.error}`;
    case "refused":
      return `Couldn't put back ${ofBot(name, bot)}: ${result.error}`;
    case "not-sent":
      return `Couldn't put back ${ofBot(name, bot)}: ${notSentNote(result.reason)}`;
  }
}
