// What a person set on an interactive page, kept per result: the page's localStorage, which its
// worker reports whole after each handler that changed it (packages/engine/pages/worker.js). The
// page is given its own result's values back each time it starts, so a switch turned on stays on
// in the expanded view and back, and when the page is met again after its frame was removed
// (another conversation, the page scrolled away, a routine run left). Then it has what had arrived
// by the time the frame went: a change it was still handling is lost. What a handler writes in one
// go arrives together; one that awaits or sets a timer between its writes can be left in between,
// as in a browser. A page left after it stopped starts over. A new version begins with the values
// of the one before it, also when it was made while the page was away, and those are let go once it
// has started; Restart page lets go of both. Another result, even one from the same source, starts
// with none. A page never names the result it writes to or reads: the host does.
//
// They are kept in this window's memory, and across a reload of it (#3925): written to its session
// storage as it unloads, and taken out again as it loads. While the window runs nothing is there,
// so a duplicated tab, which copies the storage, copies none, and what doesn't fit leaves nothing
// older to come back. Quitting the app or a new window starts every page over.

/** The most a page keeps, keys and values together, in UTF-8 bytes. */
export const MAX_PAGE_VALUE_BYTES = 32 * 1024;
/** The most keys a page keeps, as its worker allows. */
export const MAX_PAGE_VALUE_KEYS = 1000;
/** The most results whose values are kept; the one used longest ago goes first. */
export const MAX_PAGE_RESULTS = 64;

export type PageValues = [string, string][];

/** One result's name in the store: its conversation and its file. */
export const pageResult = (taskKey: string, artifactId: string) => taskKey + "\n" + artifactId;

/**
 * The check of a page's values (#3918): at most `MAX_PAGE_VALUE_KEYS` keys and
 * `MAX_PAGE_VALUE_BYTES` of UTF-8, keys and values together, each entry exactly a key and a value
 * of text. Anything else is null and changes nothing. It is written the same in the page's worker
 * and display (packages/engine/pages/), and packages/ui/test/page-values.test.ts holds the three
 * to one table of cases.
 */
export function pageValuesOf(pairs: unknown): PageValues | null {
  if (!Array.isArray(pairs) || pairs.length > MAX_PAGE_VALUE_KEYS) return null;
  const encoder = new TextEncoder();
  let bytes = 0;
  const values: PageValues = [];
  for (const pair of pairs as unknown[]) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    if (typeof pair[0] !== "string" || typeof pair[1] !== "string") return null;
    bytes += encoder.encode(pair[0]).length + encoder.encode(pair[1]).length;
    if (bytes > MAX_PAGE_VALUE_BYTES) return null;
    values.push([pair[0], pair[1]]);
  }
  return values;
}

/** In the order each was last used: given to its page as it started, or written by it. */
const results = new Map<string, PageValues>();
/** Those whose page has stopped: what was set may be why, so it isn't kept past the page's frame. */
const stopped = new Set<string>();

/** Makes `result` the one used last. */
function touch(result: string, values: PageValues) {
  results.delete(result);
  results.set(result, values);
  while (results.size > MAX_PAGE_RESULTS) results.delete(results.keys().next().value!);
}

/** The values last kept for `result`, or none. Its page starting with them counts as use. */
export function pageValues(result: string): PageValues {
  const values = results.get(result);
  if (values === undefined) return [];
  touch(result, values);
  return values;
}

/** Keeps `pairs` as `result`'s values, when they are a page's values. */
export function keepPageValues(result: string, pairs: unknown): void {
  const values = pageValuesOf(pairs);
  if (values === null) return;
  if (values.length > 0) touch(result, values);
  else results.delete(result);
}

/** Forgets what was set on `result`: it was restarted, it stopped, or a new version replaced it. */
export function forgetPageValues(result: string): void {
  results.delete(result);
  stopped.delete(result);
}

/** Says whether `result`'s page has stopped, or has started since. */
export function pageStopped(result: string, now: boolean): void {
  if (now) stopped.add(result);
  else stopped.delete(result);
}

/** The frame of `result` was removed: its values stay, unless its page had stopped. */
export function leavePageValues(result: string): void {
  if (stopped.has(result)) forgetPageValues(result);
}

const STORED = "clawtrate.page-values";

/** Writes the values to the session storage. When all don't fit, half are left out each time. */
function storeAll(): void {
  try {
    sessionStorage.removeItem(STORED);
  } catch {
    return;
  }
  // The results used last are at the end.
  let entries = [...results].filter(([result]) => !stopped.has(result));
  for (; entries.length > 0; entries = entries.slice(Math.ceil(entries.length / 2)))
    try {
      sessionStorage.setItem(STORED, JSON.stringify(entries));
      return;
    } catch {
      // Too much for the storage: without the half used longest ago, then.
    }
}

/** Takes out what the last load of this window left. Only a reload keeps it. */
function takeStored(): void {
  try {
    const stored = sessionStorage.getItem(STORED);
    if (stored === null) return;
    sessionStorage.removeItem(STORED);
    const [load] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    if (load?.type !== "reload") return;
    const entries: unknown = JSON.parse(stored);
    if (!Array.isArray(entries)) return;
    for (const entry of entries as unknown[])
      if (Array.isArray(entry) && typeof entry[0] === "string") keepPageValues(entry[0], entry[1]);
  } catch {
    // No storage, or not what was written: every page starts over.
  }
}

if (typeof addEventListener === "function") {
  takeStored();
  addEventListener("pagehide", storeAll);
  // Shown again without a load, the window still has them in its memory.
  addEventListener("pageshow", ({ persisted }) => {
    if (persisted) takeStored();
  });
}
