// What a person set on an interactive page, kept per result while its frame lives: the page's
// localStorage, which its worker reports with each change (packages/engine/pages/worker.js). The
// page is given its own result's values back each time it starts within that frame, so a switch
// turned on stays on when the frame moves into the expanded view and back. When the frame is
// removed (another conversation, the page scrolled away, a routine run left), its values go with
// it, and coming back starts the page over: nothing is half kept, so a return never depends on
// timing. Another result, even one from the same source, starts with none. A page never names the
// result it writes to or reads: the host does.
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

/** Forgets what was set on `result`: the person restarted the page, or its frame was removed. */
export function forgetPageValues(result: string): void {
  results.delete(result);
}

const STORED = "clawtrate.page-values";

/** Writes the values to the session storage: the results used last, when all don't fit. */
function storeAll(): void {
  try {
    sessionStorage.removeItem(STORED);
  } catch {
    return;
  }
  const entries = [...results];
  for (let from = 0; from < entries.length; from++)
    try {
      sessionStorage.setItem(STORED, JSON.stringify(entries.slice(from)));
      return;
    } catch {
      // Too much for the storage: without the one used longest ago, then.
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
