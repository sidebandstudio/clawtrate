// What a routine action the host didn't send says, by its reason (`RoutineWrite` `not-sent`).
// A moved target (`changed`) and another gateway at the same address (`gateway`) are both a
// connection that changed since the screen was opened; only `admin` is about access.

import type { RoutineKeep, RoutineRestore, RoutineWrite, WeekLimitRefused } from "@clawtrate/core";
import { ROUTINE_SAID } from "./words.ts";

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
  word: "pause" | "resume" | "skip this run" | "undo the skip",
  result: RoutineWrite,
): string | null {
  switch (result.status) {
    case "saved":
      return null;
    case "unknown":
      return `Not confirmed. ${result.error}`;
    case "refused":
      return `Couldn't ${word}: ${result.error}`;
    case "deleted":
      return `Couldn't ${word}: it was deleted.`;
    case "not-sent":
      return `Couldn't ${word}: ${notSentNote(result.reason)}`;
    case "conflict":
      return `Couldn't ${word}: it changed meanwhile.`;
  }
}

/** Keeping a routine nobody reads as it is, in the view's notice; null once it is kept. */
export function keepNote(name: string, result: RoutineKeep): string | null {
  switch (result.status) {
    case "kept":
      return null;
    case "unknown":
      return `Not confirmed. ${result.error}`;
    case "refused":
      return `Couldn't keep “${name}”: ${result.error}`;
    case "not-sent":
      return `Couldn't keep “${name}”: ${notSentNote(result.reason)}`;
  }
}

/** How the last Run now went, under the page's header. */
export type RunNote =
  | { status: "starting" }
  | { status: "already" }
  /** `week`: refused at its bot's weekly limit. */
  | { status: "failed"; error: string; week?: WeekLimitRefused }
  /** Sent and never settled: whether a run started isn't known. */
  | { status: "unknown"; error: string };

export function runNoteWords(note: RunNote, paused: boolean): string {
  switch (note.status) {
    case "starting":
      return paused ? "Starting a run. It stays paused." : "Starting…";
    case "already":
      return "It's already running.";
    case "failed":
      return `Couldn't start a run: ${note.error}`;
    case "unknown":
      return `Not confirmed. ${note.error}`;
  }
}

/** Undo of a delete that didn't put it back, in the view's notice; null once it was put back. */
export function restoreNote(name: string, result: RoutineRestore): string | null {
  switch (result.status) {
    case "restored":
      return null;
    case "unsupported":
      return ROUTINE_SAID.cantRestore;
    case "gone":
      return ROUTINE_SAID.gone(name);
    case "conflict":
      return `Couldn't put back “${name}”: it changed meanwhile.`;
    case "unknown":
      return `Not confirmed. ${result.error}`;
    case "refused":
      return `Couldn't put back “${name}”: ${result.error}`;
    case "not-sent":
      return `Couldn't put back “${name}”: ${notSentNote(result.reason)}`;
  }
}
