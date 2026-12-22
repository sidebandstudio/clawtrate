// Where a reader was in a conversation, kept while a search result is shown, and given back by its
// way back (`WayBack`): the message at the reading line and how far its top was from that line, or
// null for the latest message. A transcript drawn now takes it at once; one opened
// afterwards opens there, as a kept view of another machine does (`ConnectionState.saved`).

import { turnAtLine } from "./reading-line.ts";

export type ReturnPlace = { item: string; offset: number } | null;

/** Where a transcript's reading line is drawn: just under the band at its top. */
export function readingLine(scroller: HTMLElement): number {
  const inner = scroller.firstElementChild;
  const band = inner ? Number.parseFloat(getComputedStyle(inner).paddingTop) || 0 : 0;
  return scroller.getBoundingClientRect().top + band;
}

/**
 * Where the reader of `scroller` is now: null only at the very end, where the chat follows the
 * latest message. Anywhere above it, however near, is a place, given back as it was.
 */
export function placeIn(scroller: HTMLElement): ReturnPlace {
  const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  if (distance < 1) return null;
  const line = readingLine(scroller);
  const turn = turnAtLine(scroller, line);
  if (!turn?.dataset.item) return null;
  return { item: turn.dataset.item, offset: turn.getBoundingClientRect().top - line };
}

type Taker = (key: string, place: ReturnPlace) => boolean;
const takers = new Set<Taker>();
/** One place at most waits, for the conversation it belongs to. */
let waiting: { key: string; place: ReturnPlace } | null = null;

/** A drawn transcript takes a place for its task: true when it did. */
export function onReturn(take: Taker): () => void {
  takers.add(take);
  return () => takers.delete(take);
}

/** Back to `place` in the task `key`: at once where it is drawn, else when it next opens. */
export function returnTo(key: string, place: ReturnPlace): void {
  for (const take of takers) if (take(key, place)) return void (waiting = null);
  waiting = { key, place };
}

/** The place waiting for the task `key`, if one is; read as its transcript first draws. */
export const waitingFor = (key: string): { place: ReturnPlace } | null =>
  waiting?.key === key ? { place: waiting.place } : null;

/** The place waiting for `key` is taken. */
export function tookReturn(key: string): void {
  if (waiting?.key === key) waiting = null;
}

/** The way back from a search result, over its chat: the chat it was opened from, by name. */
export type WayBack = { label: string; go: () => void };
export const WAY_BACK_WORDS = {
  chat: (name: string) => `Back to ${name}`,
  here: "Back to where you were",
} as const;
