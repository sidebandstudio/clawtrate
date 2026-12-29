import type { PageValues } from "./apps.ts";

export const PAGE_CHANGED = "Your last change wasn’t saved because this page changed elsewhere.";

export const PAGE_UPDATE = "Update Clawtrate on this device to save changes to this page.";

export type PageWrite = { was: PageValues; set: PageValues };

/** Missing from set means removed, missing from was means new. A conflict refuses the whole edit. */
export function mergePageValues(
  current: PageValues,
  was: PageValues,
  set: PageValues,
): PageValues | null {
  const result = new Map(current);
  const before = new Map(was);
  const after = new Map(set);
  if (before.size !== was.length || after.size !== set.length) return null;
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const base = before.get(key);
    const mine = after.get(key);
    const theirs = result.get(key);
    if (base === mine || mine === theirs) continue;
    if (base === theirs) {
      if (mine === undefined) result.delete(key);
      else result.set(key, mine);
    } else {
      if (base === undefined || mine === undefined || theirs === undefined) return null;
      try {
        const merged = merge(parse(base), parse(mine), parse(theirs));
        result.set(key, JSON.stringify(merged));
      } catch {
        return null;
      }
    }
  }
  return [...result];
}

// A round trip through JSON must not round an identifier or turn an overflow into null.
function parse(text: string): unknown {
  return JSON.parse(text, (_, value: unknown) => {
    if (
      typeof value === "number" &&
      (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
    )
      throw new Error(PAGE_CHANGED);
    return value;
  });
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
        const value = merge(old.get(id), left.get(id), right.get(id), depth + 1);
        if (value !== undefined) merged.set(id, value);
      }
      const kept = [...old.keys()].filter((id) => merged.has(id));
      const a = [...left.keys()].filter((id) => merged.has(id));
      const b = [...right.keys()].filter((id) => merged.has(id));
      // Keep a single reorder or insertion in place. Concurrent appends keep saved items first.
      if (same(b, kept)) return a.map((id) => merged.get(id));
      if (same(a, kept) || same(a, b)) return b.map((id) => merged.get(id));
      if (
        !startsWith(a, kept) ||
        !startsWith(b, kept) ||
        !same(
          a.filter((id) => right.has(id)),
          b.filter((id) => left.has(id)),
        )
      )
        throw new Error(PAGE_CHANGED);
      return [...new Set([...b, ...a])].map((id) => merged.get(id));
    }
    if (base.length === mine.length && base.length === theirs.length)
      return base.map((item, i) => {
        // Without an id, merging fields could put a tick on a different item after a swap.
        if (same(item, mine[i]) || same(mine[i], theirs[i])) return theirs[i];
        if (same(item, theirs[i])) return mine[i];
        throw new Error(PAGE_CHANGED);
      });
  }
  throw new Error(PAGE_CHANGED);
}
