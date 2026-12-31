import { utf8Length } from "./encoding.ts";

/** What a page sets in its `localStorage`: each a key and a value of text. */
export type PageValues = [string, string][];
/** The most a page keeps, keys and values together, in UTF-8 bytes. */
export const MAX_PAGE_VALUE_BYTES = 32 * 1024;
/** The most keys a page keeps, as its worker allows. */
export const MAX_PAGE_VALUE_KEYS = 1000;

/**
 * The check of a page's values (#3918): at most `MAX_PAGE_VALUE_KEYS` keys and
 * `MAX_PAGE_VALUE_BYTES` of UTF-8, keys and values together, each entry exactly a key and a value
 * of text. Anything else is null and changes nothing. It is written the same in the page's worker
 * and display (packages/engine/pages/), and packages/ui/test/page-values.test.ts holds the three
 * to one table of cases.
 */
export function pageValuesOf(pairs: unknown): PageValues | null {
  if (!Array.isArray(pairs) || pairs.length > MAX_PAGE_VALUE_KEYS) return null;
  let bytes = 0;
  const values: PageValues = [];
  for (const pair of pairs as unknown[]) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    if (typeof pair[0] !== "string" || typeof pair[1] !== "string") return null;
    bytes += utf8Length(pair[0]) + utf8Length(pair[1]);
    if (bytes > MAX_PAGE_VALUE_BYTES) return null;
    values.push([pair[0], pair[1]]);
  }
  return values;
}

export const APP_VALUES_BAD = "A page keeps at most 32 KB of text.";

export const PAGE_FULL =
  "Your last change was not saved. This page is full. Delete something in it first.";

export const PAGE_CHANGED = "Your last change wasn’t saved because this page changed elsewhere.";

export const PAGE_REFRESH = {
  text: "Another device changed this page.",
  more: "What you typed and didn't save goes when you refresh.",
  button: "Refresh",
};

/** The same offer over typed words or a choice that the refresh drops. */
export const PAGE_REFRESH_DROPS = {
  text: "This page changed on another device.",
  more: "Refreshing drops what you typed here.",
};

export const PAGE_ENGINE_UPDATE = "Update the engine to save changes to this page.";

export const PAGE_UPDATE = "Update Clawtrate on this device to save changes to this page.";

export type PageWrite = { was: PageValues; set: PageValues };

/** Missing from set means removed, missing from was means new. A conflict refuses the whole edit. */
export function mergePageValues(
  current: PageValues,
  was: PageValues,
  set: PageValues,
): PageValues | { refused: string } {
  const result = new Map(current);
  const before = new Map(was);
  const after = new Map(set);
  const keys = new Set([...before.keys(), ...after.keys()]);
  let concurrent = false;
  const parsed = new Map<string, unknown>();
  for (const key of keys) {
    const base = before.get(key);
    const mine = after.get(key);
    const theirs = result.get(key);
    if (base === mine) continue;
    if (base !== theirs) concurrent = true;
    if (mine === theirs) continue;
    if (base === theirs) {
      if (mine === undefined) result.delete(key);
      else result.set(key, mine);
    } else {
      if (base === undefined || mine === undefined || theirs === undefined)
        return { refused: PAGE_CHANGED };
      try {
        const merged = merge(parse(base, parsed), parse(mine, parsed), parse(theirs, parsed));
        result.set(key, JSON.stringify(merged));
      } catch {
        return { refused: PAGE_CHANGED };
      }
    }
  }
  // A missing source and a new destination mean the same item was moved or deleted elsewhere.
  if (concurrent && set.some(([, text]) => mayHaveItems(text))) {
    const old = listItems(keys, before, parsed);
    const next = listItems(keys, after, parsed);
    const saved = listItems(keys, new Map(current), parsed);
    const arriving = new Set<unknown>();
    for (const [path, id] of next) if (!old.has(path) && !saved.has(path)) arriving.add(id);
    for (const [path, id] of old)
      if (arriving.has(id) && !next.has(path) && !saved.has(path)) return { refused: PAGE_CHANGED };
  }
  return pageValuesOf([...result]) ?? { refused: APP_VALUES_BAD };
}

const mayHaveItems = (text: string) =>
  text.includes("[") && (text.includes('"id"') || text.includes("\\u"));

function listItems(keys: Set<string>, values: Map<string, string>, parsed: Map<string, unknown>) {
  const items = new Map<string, unknown>();
  const pending: [string, unknown][] = [];
  for (const key of keys) {
    const text = values.get(key);
    if (!text || !mayHaveItems(text)) continue;
    try {
      pending.push([JSON.stringify(key), parsed.get(text) ?? JSON.parse(text)]);
    } catch {
      // Plain text can also contain brackets and "id".
    }
  }
  while (pending.length) {
    const [path, value] = pending.pop()!;
    if (Array.isArray(value)) {
      for (const [index, item] of value.entries()) {
        const id = object(item) ? item.id : undefined;
        if (typeof id === "string" || Number.isSafeInteger(id)) {
          const here = path + "#" + JSON.stringify(id);
          items.set(here, id);
          pending.push([here, item]);
        } else pending.push([path + "[" + index + "]", item]);
      }
    } else if (object(value)) {
      for (const key in value)
        if (typeof value[key] === "object")
          pending.push([path + "." + JSON.stringify(key), value[key]]);
    }
  }
  return items;
}

// Treat JSON as plain text if writing it back would change even an untouched value.
function parse(text: string, parsed: Map<string, unknown>): unknown {
  const value: unknown = JSON.parse(text);
  if (JSON.stringify(value) !== text) throw new Error(PAGE_CHANGED);
  parsed.set(text, value);
  return value;
}

const startsWith = (ids: unknown[], prefix: unknown[]) => prefix.every((id, i) => ids[i] === id);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function merge(base: unknown, mine: unknown, theirs: unknown, depth = 0): unknown {
  if (depth > 64) throw new Error(PAGE_CHANGED);
  if (same(base, mine) || same(mine, theirs)) return theirs;
  if (same(base, theirs)) return mine;
  if (object(base) && object(mine) && object(theirs)) {
    const keys = new Set([...Object.keys(theirs), ...Object.keys(mine)]);
    const field = (o: Record<string, unknown>, k: string) =>
      Object.hasOwn(o, k) ? o[k] : undefined;
    return Object.fromEntries(
      [...keys].map((k) => [k, merge(field(base, k), field(mine, k), field(theirs, k), depth + 1)]),
    );
  }
  if (Array.isArray(base) && Array.isArray(mine) && Array.isArray(theirs)) {
    if (
      [base, mine, theirs].some((list) =>
        list.some((item) => object(item) && Object.hasOwn(item, "id")),
      )
    ) {
      const byId = (items: unknown[]) => {
        const result = new Map<unknown, unknown>();
        for (const item of items) {
          const id = object(item) ? item.id : undefined;
          if ((typeof id !== "string" && !Number.isSafeInteger(id)) || result.has(id))
            throw new Error(PAGE_CHANGED);
          result.set(id, item);
        }
        return result;
      };
      const old = byId(base);
      const left = byId(mine);
      const right = byId(theirs);
      const merged = new Map<unknown, unknown>();
      for (const id of new Set([...left.keys(), ...right.keys()])) {
        if (!old.has(id) && left.has(id) && right.has(id)) throw new Error(PAGE_CHANGED);
        const value = merge(old.get(id), left.get(id), right.get(id), depth + 1);
        if (value !== undefined) merged.set(id, value);
      }
      const kept = [...old.keys()].filter((id) => merged.has(id));
      const a = [...left.keys()].filter((id) => merged.has(id));
      const b = [...right.keys()].filter((id) => merged.has(id));
      // Keep a single reorder or insertion in place. Concurrent appends keep saved items first.
      if (same(b, kept)) return a.map((id) => merged.get(id));
      if (same(a, kept) || same(a, b)) return b.map((id) => merged.get(id));
      if (!startsWith(a, kept) || !startsWith(b, kept)) throw new Error(PAGE_CHANGED);
      return [...b, ...a.slice(kept.length)].map((id) => merged.get(id));
    }
    if (base.length === mine.length && base.length === theirs.length) {
      // A tick belongs to its position. Any other repeated value could be a moved item.
      const ticks = [base, mine, theirs].every((list) =>
        list.every((item) => item === null || typeof item === "boolean"),
      );
      if (!ticks) {
        const original = new Set(base.map((item) => JSON.stringify(item)));
        for (const list of [mine, theirs])
          if (list.some((item, i) => !same(item, base[i]) && original.has(JSON.stringify(item))))
            throw new Error(PAGE_CHANGED);
      }
      return base.map((item, i) => {
        // Without an id, merging fields could put a tick on a different item after a swap.
        if (same(item, mine[i]) || same(mine[i], theirs[i])) return theirs[i];
        if (same(item, theirs[i])) return mine[i];
        throw new Error(PAGE_CHANGED);
      });
    }
  }
  throw new Error(PAGE_CHANGED);
}
