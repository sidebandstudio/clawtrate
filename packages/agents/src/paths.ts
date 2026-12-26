// Whether a path lies inside a folder, decided one way for the engine and the adapters: each part
// below the folder is looked at in turn and no link is followed, so a link anywhere on the way,
// the last part included, is not inside, wherever it leads. And where a path leads as the system
// resolves it, links followed, for the checks that go by the real file rather than its spelling.
import { lstatSync, readlinkSync, type Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

/** What is at a path below a folder, looked at without following a link. */
export interface PathFacts {
  /** The plain file's size; null when no plain file is reached. */
  size: number | null;
  /** A link at some part of the way, the last included: the file is not inside the folder. */
  linked: boolean;
}

const NONE: PathFacts = { size: null, linked: false };

/** The entry at `path` itself, never what a link points at; undefined when there is none. */
function entryAt(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * The last entry of `parts` below `folder`, each part looked at in turn and no link followed:
 * `linked` for a link on the way, the last included; undefined when nothing is reached. Throws
 * when a part cannot be looked at for any reason but being absent.
 */
function walkTo(folder: string, parts: readonly string[]): Stats | "linked" | undefined {
  let at = folder;
  for (const [index, part] of parts.entries()) {
    at = join(at, part);
    const entry = entryAt(at);
    if (entry === undefined) return undefined;
    if (entry.isSymbolicLink()) return "linked";
    if (index === parts.length - 1) return entry;
    if (!entry.isDirectory()) return undefined;
  }
  return undefined;
}

/**
 * What is at `parts` below `folder`, each part looked at in turn and no link followed. Throws when
 * a part cannot be looked at for any reason but being absent.
 */
export function pathFacts(folder: string, parts: readonly string[]): PathFacts {
  const entry = walkTo(folder, parts);
  if (entry === "linked") return { size: null, linked: true };
  return entry === undefined ? NONE : { size: entry.isFile() ? entry.size : null, linked: false };
}

/**
 * Whether the absolute `path` is below `folder` as written, with no `.` or `..` part: a file it may
 * make there, which need not exist yet. Links on the way are not followed.
 */
export function isPathInside(folder: string, path: string): boolean {
  if (!isAbsolute(path) || resolve(path) !== path) return false;
  const rest = relative(folder, path);
  return rest !== "" && !isAbsolute(rest) && rest !== ".." && !rest.startsWith(`..${sep}`);
}

/**
 * Whether `path` is a plain file below `folder`, reached as `pathFacts` walks: absolute, written
 * as the system resolves it (no `.` or `..` part, no doubled or trailing separator), no link on
 * the way below the folder, and the file's only name (no hard link to a file elsewhere).
 */
export function isFileInside(folder: string, path: string): boolean {
  if (!isPathInside(folder, path)) return false;
  try {
    const entry = walkTo(folder, relative(folder, path).split(sep));
    return typeof entry === "object" && entry.isFile() && entry.nlink === 1;
  } catch {
    return false;
  }
}

/** What `systemPath` and `sameEntry` look at: the file system by default, a stand-in in a test. */
export interface Lookups {
  /**
   * The entry at `path` itself, never what a link points at; undefined when none can be looked at.
   * Its id is exact: a Windows file's can be past 2^53, where two files' ids can be one number.
   */
  readonly entry: (
    path: string,
  ) => (Pick<Stats, "isSymbolicLink"> & { readonly dev: bigint; readonly ino: bigint }) | undefined;
  /** A link's target, as the link holds it. */
  readonly target: (path: string) => string;
}

export const SYSTEM_LOOKUPS: Lookups = {
  entry: (path) => {
    try {
      return lstatSync(path, { bigint: true });
    } catch {
      return undefined;
    }
  },
  target: (path) => readlinkSync(path),
};

/** The most links `systemPath` follows, as the system stops at its own limit. */
const MAX_LINKS = 40;

/** The parts of `path` after `root`, split at either separator where Windows takes both. */
const partsOf = (path: string, root: string): string[] =>
  path.slice(root.length).split(sep === "\\" ? /[\\/]/u : "/");

/**
 * Where the absolute `path` leads as the system resolves it, without needing it to exist: each part
 * looked at in turn, a link anywhere on the way, the last part included, followed; `.`, an empty
 * part and a doubled separator dropped; `..` taken from where the links before it led. A part
 * that is not there is kept as written, so a file not made yet has its place too.
 */
export function systemPath(path: string, look: Lookups = SYSTEM_LOOKUPS): string {
  let at = parse(path).root;
  const rest = partsOf(path, at);
  let links = 0;
  while (rest.length > 0) {
    const part = rest.shift() as string;
    if (part === "" || part === ".") continue;
    if (part === "..") {
      at = dirname(at);
      continue;
    }
    const next = join(at, part);
    if (links < MAX_LINKS && look.entry(next)?.isSymbolicLink()) {
      links += 1;
      let target: string;
      try {
        target = look.target(next);
      } catch {
        at = next;
        continue;
      }
      const root = parse(target).root;
      if (root !== "") at = root;
      rest.unshift(...partsOf(target, root));
      continue;
    }
    at = next;
  }
  return at;
}

/** `name` with each letter in its other case. */
const otherCase = (name: string): string =>
  [...name]
    .map((char) => (char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase()))
    .join("");

/**
 * Whether the file system at `path` does not tell case apart: the nearest part of it that exists
 * and has a letter is looked up in its other case, and is the same entry.
 */
function ignoresCase(path: string, look: Lookups): boolean {
  for (let at = path; dirname(at) !== at; at = dirname(at)) {
    const name = basename(at);
    const other = otherCase(name);
    if (other === name) continue;
    const here = look.entry(at);
    if (here === undefined) continue;
    const there = look.entry(join(dirname(at), other));
    return there !== undefined && there.dev === here.dev && there.ino === here.ino;
  }
  return false;
}

/**
 * Whether two paths, each as `systemPath` gave it, are one place: the same path in one Unicode
 * form; the same but for case where the file system does not tell case apart; or one entry under
 * two names (a hard link).
 */
export function sameEntry(one: string, other: string, look: Lookups = SYSTEM_LOOKUPS): boolean {
  const [first, second] = [one.normalize("NFC"), other.normalize("NFC")];
  if (first === second) return true;
  if (first.toLowerCase() === second.toLowerCase() && ignoresCase(other, look)) return true;
  const [here, there] = [look.entry(one), look.entry(other)];
  return (
    here !== undefined && there !== undefined && here.dev === there.dev && here.ino === there.ino
  );
}

/** Whether `path`, read from `from`, may lead out of `folder`. */
export function leadsOut(folder: string, from: string, path: string): boolean {
  const root = systemPath(folder);
  return (
    path.startsWith("~") ||
    [resolve(from, path), isAbsolute(path) ? path : `${from}${sep}${path}`].some((each) => {
      const to = systemPath(each);
      // Compared as the system does: on Windows a drive or a folder in another case is the same.
      return relative(root, to) !== "" && !isPathInside(root, to);
    })
  );
}
