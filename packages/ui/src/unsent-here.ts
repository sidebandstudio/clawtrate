// What a restart would lose: files added to a composer and passages chosen with "Ask about this"
// live only in this window's memory. A draft's words are kept (Composer.tsx), so they are not here.

import { useSyncExternalStore } from "react";
import { heldQuoteCount, onQuotes } from "./quotes.ts";

/** Files waiting in each shown composer, by its draft's key. */
const files = new Map<string, number>();
const listeners = new Set<() => void>();

/** A composer's files not yet sent; zero when it is cleared or leaves the screen. */
export function holdFiles(key: string, count: number): void {
  if ((files.get(key) ?? 0) === count) return;
  if (count) files.set(key, count);
  else files.delete(key);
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
