import type { BridgeCommand, Transcript, TranscriptItem } from "@clawtrate/core";

type Page = Pick<
  Transcript,
  "sessionKey" | "status" | "hasMore" | "earlierLimit" | "startsInRun"
> & {
  items: readonly Pick<TranscriptItem, "id" | "role">[];
};

/** A negative result is conclusive only once the start of this chat has arrived. */
export function findHistory(key: string, page: Page | undefined, current: boolean) {
  if (!current || !page || page.sessionKey !== key || page.status !== "ready") return "unavailable";
  if (page.startsInRun || page.earlierLimit) return "limited";
  if (page.hasMore) return "searching";
  // #5905 can page past a large message or run. Its system line stays between the two pages.
  return page.items.some(
    ({ role, id }) =>
      role === "system" &&
      (id.startsWith("too-large-messages:") || id.startsWith("too-large-steps:")),
  )
    ? "limited"
    : "complete";
}

/** Scrolling, following a quote and Find can all reach the same page together. */
export function earlierReader(key: string | null, send: (command: BridgeCommand) => Promise<void>) {
  let pending: Promise<void> | undefined;
  return () => {
    if (key === null) return Promise.resolve();
    pending ??= send({ type: "loadEarlier", key }).finally(() => {
      pending = undefined;
    });
    return pending;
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
