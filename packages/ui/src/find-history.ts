import type { BridgeCommand, Transcript, TranscriptItem } from "@clawtrate/core";
import { goesUp, seekOn, type SeekWay, type Way } from "./read-back.ts";
import { codeExcerpt } from "./work/code-lines.ts";
import { foldAccents } from "./work/fold-case.ts";

export { findHistory } from "./history-page.ts";

/**
 * Where the search for a message of this time goes on in a chat that doesn't show it, after `way`:
 * it begins above all that is shown when it is older, else in the gap there is (`seekOn`). Null once
 * the whole way was read, or none leads there.
 */
export function searchWay(
  page: Pick<Transcript, "hasMore" | "startsInRun" | "earlierLimit" | "readsBack" | "gapBefore"> & {
    items: readonly Pick<TranscriptItem, "timestamp">[];
  },
  timestamp: number | null,
  way?: SeekWay,
): SeekWay | null {
  const now = { gap: page.gapBefore !== undefined, up: goesUp(page) };
  if (way !== undefined) return seekOn(now, way);
  const oldest = page.items.find((item) => item.timestamp !== null)?.timestamp ?? null;
  const older = timestamp !== null && oldest !== null && timestamp < oldest;
  return seekOn(now, older && now.up ? "up" : "newest");
}

/** Scrolling, following a quote and Find can all reach the same page together. */
export function earlierReader(key: string | null, send: (command: BridgeCommand) => Promise<void>) {
  const pending = new Map<Way | undefined, Promise<void>>();
  return (way?: Way) => {
    if (key === null) return Promise.resolve();
    let read = pending.get(way);
    if (read === undefined) {
      read = send({ type: "loadEarlier", key, ...(way && { way }) }).finally(() => {
        pending.delete(way);
      });
      pending.set(way, read);
    }
    return read;
  };
}

/**
 * One read for this query and first row. A new first row or the end of history cancels the wait,
 * as does changing the query or leaving Find. The command can finish before the host publishes its
 * state. Give the page time to arrive, but never loop on a read that made no progress.
 */
export function searchEarlier(read: () => Promise<void>, failed: () => void) {
  let cancelled = false;
  let timer = setTimeout(() => {
    void read().then(
      () => {
        if (!cancelled) timer = setTimeout(failed, 1500);
      },
      () => {
        if (!cancelled) failed();
      },
    );
  }, 150);
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}

/** How often `needle` is in the lines of a block of code that are still behind Show all. */
export function foldedMatches(text: string, needle: string): number {
  const query = foldAccents(needle);
  if (!query) return 0;
  // The cut is between two lines, and no match runs from one into the next.
  const hidden = foldAccents(text.slice(codeExcerpt(text, false).source.length));
  let count = 0;
  for (let at = hidden.indexOf(query); at >= 0; at = hidden.indexOf(query, at + query.length))
    count++;
  return count;
}

/** Keep the same occurrence in the same message when older matches are inserted ahead of it. */
function row(range: Range) {
  const element = range.startContainer.parentElement?.closest<HTMLElement>(
    "[data-message], [data-item]",
  );
  return element?.dataset.message ?? element?.dataset.item;
}

export function matchPlace(matches: Range[], index: number) {
  const match = matches[index];
  const id = match && row(match);
  if (!id) return null;
  let n = 0;
  while (n < index && row(matches[index - n - 1]!) === id) n++;
  return { id, n };
}

export function matchIndex(matches: Range[], place: ReturnType<typeof matchPlace>) {
  if (place) {
    const first = matches.findIndex((match) => row(match) === place.id);
    if (first >= 0) {
      const match = matches[first + place.n];
      return match && row(match) === place.id ? first + place.n : first;
    }
  }
  return 0;
}
