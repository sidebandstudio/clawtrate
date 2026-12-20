// What a person set on an interactive page, kept per result: the page's localStorage, which its
// worker reports after each change (packages/engine/pages/worker.js). The page is given its own
// result's values back each time it starts, so a switch turned on stays on when the page is
// expanded, closed, scrolled away, met again after another conversation, or drawn again after a
// reload of the app. Another result, even one from the same source, starts with none. A page
// never names the result it writes to or reads: the host does.
//
// They are kept for the app's window: in memory, and in the window's session storage so a reload
// finds them. Quitting the app, or a new window, starts every page over.

/** The most a page keeps, keys and values together, as its worker allows. */
export const MAX_PAGE_VALUE_CHARS = 32 * 1024;
/** The most results whose values are kept; the one set longest ago goes first. */
export const MAX_PAGE_RESULTS = 64;
/** Where the window's session storage holds them. */
const SESSION_KEY = "clawtrate.page-values";

export type PageValues = [string, string][];

/** One result's name in the store: its conversation and its file. */
export const pageResult = (taskKey: string, artifactId: string) => taskKey + "\n" + artifactId;

/** Pairs of text within the limit, or null: anything else is not a page's values. */
export function pageValuesOf(pairs: unknown): PageValues | null {
  if (!Array.isArray(pairs)) return null;
  let count = 0;
  const values: PageValues = [];
  for (const pair of pairs) {
    if (!Array.isArray(pair) || typeof pair[0] !== "string" || typeof pair[1] !== "string")
      return null;
    count += pair[0].length + pair[1].length;
    if (count > MAX_PAGE_VALUE_CHARS) return null;
    values.push([pair[0], pair[1]]);
  }
  return values;
}

/** Read once, from the window's session storage; in the order each was last set. */
let results: Map<string, PageValues> | null = null;
function store(): Map<string, PageValues> {
  if (results) return results;
  results = new Map();
  try {
    const saved: unknown = JSON.parse(globalThis.sessionStorage?.getItem(SESSION_KEY) ?? "[]");
    if (Array.isArray(saved))
      for (const entry of saved.slice(-MAX_PAGE_RESULTS)) {
        const values = Array.isArray(entry) ? pageValuesOf(entry[1]) : null;
        if (values && typeof entry[0] === "string") results.set(entry[0], values);
      }
  } catch {
    // Unreadable, or no storage: every page starts with nothing set.
  }
  return results;
}

let saving: ReturnType<typeof setTimeout> | undefined;
/** Written shortly after a change, and at once when the window goes. */
function save() {
  clearTimeout(saving);
  saving = undefined;
  try {
    globalThis.sessionStorage?.setItem(SESSION_KEY, JSON.stringify([...store()]));
  } catch {
    // Full or refused: kept in memory for this window only.
  }
}
if (typeof window !== "undefined") window.addEventListener("pagehide", save);

/** The values last kept for `result`, or none. */
export function pageValues(result: string): PageValues {
  return store().get(result) ?? [];
}

/** Keeps `pairs` as `result`'s values, when they are a page's values. */
export function keepPageValues(result: string, pairs: unknown): void {
  const values = pageValuesOf(pairs);
  if (values === null) return;
  const all = store();
  all.delete(result);
  if (values.length > 0) all.set(result, values);
  while (all.size > MAX_PAGE_RESULTS) all.delete(all.keys().next().value!);
  saving ??= setTimeout(save, 250);
}

/** Forgets what was set on `result`: the person restarted the page. */
export function forgetPageValues(result: string): void {
  if (store().delete(result)) saving ??= setTimeout(save, 250);
}
