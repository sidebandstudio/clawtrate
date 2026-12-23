// What a restart would lose: files added to a composer and passages chosen with "Ask about this"
// live only in this window's memory. A draft's words are kept (Composer.tsx), so they are not
// counted here; a shown composer's words still keep an update from installing by itself (#4317), and
// so does a dictation under way or a recording that waits for its words.

import { useSyncExternalStore } from "react";
import { heldQuoteCount, onQuotes } from "./quotes.ts";

/** Files waiting in each shown composer, by its draft's key. */
const files = new Map<string, number>();
/** The draft keys of shown composers holding words. */
const words = new Set<string>();
let recording = false;
const listeners = new Set<() => void>();

/** A composer's files not yet sent; zero when it is cleared or leaves the screen. */
export function holdFiles(key: string, count: number): void {
  if ((files.get(key) ?? 0) === count) return;
  if (count) files.set(key, count);
  else files.delete(key);
  for (const listener of [...listeners]) listener();
}

/** A shown composer's words not yet sent; false when it is cleared or leaves the screen. */
export function holdWords(key: string, holds: boolean): void {
  if (words.has(key) === holds) return;
  if (holds) words.add(key);
  else words.delete(key);
  for (const listener of [...listeners]) listener();
}

/** A dictation under way, or a recording that waits, on screen or for a draft that isn't. */
export function holdRecording(holds: boolean): void {
  if (recording === holds) return;
  recording = holds;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const stop = onQuotes(listener);
  return () => {
    listeners.delete(listener);
    stop();
  };
}

const read = () => `${[...files.values()].reduce((a, b) => a + b, 0)}|${heldQuoteCount()}`;

/** How many files and passages a restart would discard, drawn again as they change. */
export function useUnsentHere(): { files: number; passages: number } {
  const [count, passages] = useSyncExternalStore(subscribe, read, read).split("|").map(Number);
  return { files: count!, passages: passages! };
}

/** Tells whether words, files, passages or a recording wait to be sent: now, then each change. */
export function followUnsent(tell: (holds: boolean) => void): () => void {
  let told: boolean | undefined;
  const look = () => {
    const holds = recording || words.size > 0 || files.size > 0 || heldQuoteCount() > 0;
    if (holds !== told) tell((told = holds));
  };
  look();
  return subscribe(look);
}
