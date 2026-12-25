// What a long chat keeps between draws, so a draw while a reply streams makes again only what
// changed (#55): an item's rows, a row scrubbed of the credentials this device holds, and a row
// as drawn. Each is kept under the object it was made from, for as long as that object lives and
// what else it was made from (`deps`) is the same; a scrubbed row only for the generation of the
// credentials it was scrubbed with (`generationOf`): a new generation empties the whole cache, so
// nothing a newer credential would hide is shown again, nor kept. A kept row is handed what it
// acts in as one object that reads the chat now (`createCurrent`), and nothing once the chat's
// transcript is gone. Pure but for `useCurrent`, so the unit tests cover it.

import { useEffect, useState } from "react";

const same = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((each, i) => Object.is(each, b[i]));

/** A cache of values made from objects, each kept while its object lives and its `deps` hold. */
type Kept<K extends object, V> = (
  key: K,
  generation: unknown,
  deps: readonly unknown[],
  make: () => V,
) => V;

export function createKept<K extends object, V>(): Kept<K, V> {
  let at: unknown = undefined;
  let kept = new WeakMap<K, { deps: readonly unknown[]; value: V }>();
  return (key, generation, deps, make) => {
    if (!Object.is(generation, at)) {
      at = generation;
      kept = new WeakMap();
    }
    const found = kept.get(key);
    if (found && same(found.deps, deps)) return found.value;
    const value = make();
    kept.set(key, { deps, value });
    return value;
  };
}

/** The last value made, kept while its `deps` hold. */
export function createLast<V>(): (deps: readonly unknown[], make: () => V) => V {
  const key = {};
  const kept = createKept<object, V>();
  return (deps, make) => kept(key, null, deps, make);
}

/**
 * One object for as long as it is kept, whose fields read the value it was last given: what the
 * chat hands a row it keeps from draw to draw, so the row reads the chat's last draw, whenever it
 * reads, and holds nothing of an earlier one. Each value given has the fields the first had.
 * Given null, it lets go of the last value: its fields read nothing until the next.
 */
export function createCurrent<V extends object>(): { (value: V): V; (value: null): null } {
  let now: V | null = null;
  let shown: V | null = null;
  return ((value: V | null) => {
    now = value;
    if (!value) return null;
    if (!shown) {
      shown = {} as V;
      for (const key of Object.keys(value) as (keyof V)[])
        Object.defineProperty(shown, key, { enumerable: true, get: () => now?.[key] });
    }
    return shown;
  }) as { (value: V): V; (value: null): null };
}

/**
 * `createCurrent` for a component: null while there is nothing to read. The last value is let go
 * once the rows it was handed to have cleaned up, after the draw with nothing to read.
 */
export function useCurrent<V extends object>(value: V | null): V | null {
  const [current] = useState(() => createCurrent<V>());
  const gone = value === null;
  useEffect(() => {
    if (gone) current(null);
  }, [gone, current]);
  return value && current(value);
}

/** Two rows that draw the same: one object, or of one kind with the same fields. */
function sameRow(a: object, b: object): boolean {
  if (a === b) return true;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const fields = Object.keys(x);
  return (
    fields.length === Object.keys(y).length && fields.every((key) => Object.is(x[key], y[key]))
  );
}

/**
 * Each row as the last draw drew it, by its key: drawn again only when the row or its `deps`
 * changed: React draws nothing again under an element it is handed again. Each draw of the chat
 * starts a frame, the function this returns, which keeps only the rows it drew, so a row gone from
 * the chat is let go.
 */
export function createDrawn<V>(): () => (
  key: string,
  row: object,
  deps: readonly unknown[],
  draw: () => V,
) => V {
  type Drawn = { row: object; deps: readonly unknown[]; value: V };
  let drawn = new Map<string, Drawn>();
  return () => {
    const last = drawn;
    drawn = new Map();
    return (key, row, deps, draw) => {
      const found = last.get(key);
      const kept =
        found && sameRow(found.row, row) && same(found.deps, deps)
          ? found
          : { row, deps, value: draw() };
      drawn.set(key, kept);
      return kept.value;
    };
  };
}

/**
 * Like `createDrawn`, but keeps cached entries across lazy virtualized renders until pruned by
 * `keep(keys)` or `clear()`, so offscreen rows aren't built eagerly while removed rows still release.
 */
export function createKeyedDrawn<V>(): {
  draw: (key: string, row: object, deps: readonly unknown[], make: () => V) => V;
  keep: (keys: ReadonlySet<string>) => void;
  clear: () => void;
} {
  type Drawn = { row: object; deps: readonly unknown[]; value: V };
  const drawn = new Map<string, Drawn>();
  return {
    draw(key, row, deps, make) {
      const found = drawn.get(key);
      const kept =
        found && sameRow(found.row, row) && same(found.deps, deps)
          ? found
          : { row, deps, value: make() };
      drawn.set(key, kept);
      return kept.value;
    },
    keep(keys) {
      for (const key of drawn.keys()) if (!keys.has(key)) drawn.delete(key);
    },
    clear() {
      drawn.clear();
    },
  };
}
