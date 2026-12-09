// Whether a path lies inside a folder, decided one way for the engine and the adapters: each part
// below the folder is looked at in turn and no link is followed, so a link anywhere on the way,
// the last part included, is not inside, wherever it leads.
import { lstatSync, type Stats } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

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
 * Whether `path` is a plain file below `folder`, reached as `pathFacts` walks: absolute, written
 * as the system resolves it (no `.` or `..` part, no doubled or trailing separator), no link on
 * the way below the folder, and the file's only name (no hard link to a file elsewhere).
 */
export function isFileInside(folder: string, path: string): boolean {
  if (!isAbsolute(path) || resolve(path) !== path) return false;
  const rest = relative(folder, path);
  if (rest === "" || isAbsolute(rest) || rest === ".." || rest.startsWith(`..${sep}`)) return false;
  try {
    const entry = walkTo(folder, rest.split(sep));
    return typeof entry === "object" && entry.isFile() && entry.nlink === 1;
  } catch {
    return false;
  }
}
