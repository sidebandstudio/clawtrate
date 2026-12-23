// Transcript stamps and the copy for empty, loading and failed states.

import { daysAgo } from "../../../../packages/ui/src/format.ts";
import { CONNECT_WORDS } from "./connect-words.ts";

/** More than this between two messages puts a stamp between them. */
export const STAMP_GAP_MS = 10 * 60_000;

/**
 * Whether a centred stamp goes before a message at `at`: before the first
 * message, and wherever more than ten minutes pass or the day changes.
 * `previous` is the time of the last message with a time.
 */
export function stampBefore(previous: number | null, at: number | null): boolean {
  return (
    at !== null &&
    (previous === null || at - previous > STAMP_GAP_MS || daysAgo(previous, at) !== 0)
  );
}

export const CONVERSATION_WORDS = {
  waitingTitle: "Waiting for the gateway",
  waitingBody: "This conversation loads when the connection returns.",
  loadFailed: "Could not load this conversation",
  /** A task whose history loaded empty while its live updates didn't start: the desktop's title. */
  liveNotStarted: "Live updates didn't start",
  tryAgain: "Try again",
  /** Try again while its read is under way: the app's words for a retry in progress. */
  retrying: CONNECT_WORDS.retrying,
  emptyTitle: "Nothing here yet",
  refreshFailed: "Couldn't refresh this conversation. Showing what was loaded before.",
  loading: "Loading conversation",
  /** A message the gateway truncated when it stored it: the desktop's words for a truncated result. */
  truncated: "Truncated by the gateway. The rest was not sent.",
  /** A message this client cut to its bound: the gateway sent it whole. */
  shortened: "Shortened here. Some of this message is missing from this view.",
  /** The task has older messages than this chat keeps or could read. */
  earlier: "Only part of this task's history is loaded here, so earlier messages may be missing.",
  /** At the top while the page before what is shown is read: the desktop's words. */
  loadingEarlier: "Loading earlier messages…",
  jumpToLatest: "Jump to latest",
  noChat: "Pick a task or start one",
  /** Where the computer shows what waits from Slack or Discord: its card isn't on the phone yet. */
  serviceWaits: "This waits for your answer. Open Clawtrate on your computer.",
} as const;

/** A task with no messages yet, on a connection that reads. */
export function emptyBody(botName: string, main = false): string {
  if (main) return `Ask ${botName} anything, or to put work in a task.`;
  return `Messages between you and ${botName} in this task will appear here.`;
}

/** A task opens at its latest message, unless a search result or card it was opened from points elsewhere. */
export function opensAtLatest(at: unknown, arrive: unknown): boolean {
  return !at && !arrive;
}
