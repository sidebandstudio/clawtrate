// Looks at paths on another computer once the person said yes to a call that goes there. One that is
// off or slow holds a look-up for as long as Windows waits for it, so each runs beside the engine,
// one at a time for each computer, and a check that isn't done in time ends without its answer.

import { lstat, readlink } from "node:fs/promises";
import type { Lookups } from "./paths.ts";

/** What is at a path there, and where it leads if it is a link. */
interface There {
  readonly entry: ReturnType<Lookups["entry"]>;
  readonly target?: string | undefined;
  readonly missing?: boolean;
}
export interface Reach {
  readonly look: (path: string) => Promise<There>;
  /** How long one check may take in all. */
  readonly ms: number;
}

export const SYSTEM_REACH: Reach = {
  look: async (path) => {
    let entry;
    try {
      entry = await lstat(path, { bigint: true });
    } catch (error) {
      return { entry: undefined, missing: (error as NodeJS.ErrnoException).code === "ENOENT" };
    }
    const target = entry?.isSymbolicLink()
      ? await readlink(path).catch(() => undefined)
      : undefined;
    return { entry, target };
  },
  ms: 10_000,
};

/** A look at this computer's own disks, whose folders can be on one that is off too. */
export const HERE_REACH: Reach = { look: SYSTEM_REACH.look, ms: 1_000 };
/** The name such look-ups go by: no computer has it. */
const HERE = "\0here";

/** The last look-up on each computer: one that is off holds one of Node's few threads, never more. */
const last = new Map<string, Promise<unknown>>();

/** Runs `look` once the look-ups before it on the computer `name` are over. */
function inTurn<T>(name: string, look: () => T | Promise<T>): Promise<T> {
  const looked = (last.get(name) ?? Promise.resolve()).then(look);
  const over = looked
    .catch(() => {})
    .then(() => {
      if (last.get(name) === over) last.delete(name);
    });
  last.set(name, over);
  return looked;
}

/**
 * What `check` finds with look-ups on other computers too, `on` naming the one a path is on where it
 * may be looked at; "silent" when they didn't all answer in time. It is run again with what was
 * looked up until it needs no more.
 */
export async function lookedAtThere<T>(
  check: (far: Lookups) => T,
  on: (path: string) => string | undefined,
  { look, ms }: Reach = SYSTEM_REACH,
): Promise<T | "silent"> {
  const known = new Map<string, There>();
  let wanted = new Map<string, string>();
  const at = (path: string): There | undefined => {
    const name = known.has(path) ? undefined : on(path);
    if (name !== undefined) wanted.set(path, name);
    return known.get(path);
  };
  const far: Lookups = {
    entry: (path) => at(path)?.entry,
    missing: (path) => known.get(path)?.missing === true,
    target: (path) => {
      const target = at(path)?.target;
      if (target === undefined) throw new Error("no target");
      return target;
    },
  };
  let over = false;
  const { promise: late, resolve } = Promise.withResolvers<"silent">();
  const limit = setTimeout(() => {
    over = true;
    resolve("silent");
  }, ms);
  try {
    for (;;) {
      wanted = new Map();
      const found = check(far);
      if (wanted.size === 0) return found;
      for (const [path, name] of wanted) {
        const looked = inTurn(name, () => (over ? undefined : look(path)));
        const there = await Promise.race([looked, late]);
        if (there === "silent" || there === undefined) return "silent";
        known.set(path, there);
      }
    }
  } finally {
    clearTimeout(limit);
  }
}

/**
 * As `lookedAtThere`, for paths that aren't on another computer: nothing but the look itself waits on
 * a disk that doesn't answer, and that no longer than `reach` says.
 */
export const lookedAtHere = <T>(check: (look: Lookups) => T, reach: Reach = HERE_REACH) =>
  lookedAtThere(check, () => HERE, reach);
