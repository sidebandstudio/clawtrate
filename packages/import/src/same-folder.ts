// Whether two paths are one folder, as the disk says: a folder can have several names, and a disk
// may take capitals for small letters. Paths equal as text are one without a look.
import { lstatSync, realpathSync } from "node:fs";
import { dirname, parse } from "node:path";

/** What a disk that keeps no number for an entry gives in its place: 0, or all ones, which Node reads as -1. */
const NO_NUMBER = new Set([0n, -1n, 0xffff_ffff_ffff_ffffn]);

/** What the disk knows the entry at `path` by; undefined when it isn't there or has no number. */
function idOf(path: string): string | undefined {
  try {
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    return stat === undefined || NO_NUMBER.has(stat.ino) ? undefined : `${stat.dev}:${stat.ino}`;
  } catch {
    return undefined;
  }
}

/** `path` as Windows itself names it; its drive alone where Windows can't. */
function nameOf(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return parse(path).root.toLowerCase();
  }
}

/**
 * Whether `a` and `b` are one folder. A link is not the folder it leads to. On Windows a drive
 * copied whole to another has the same numbers, so there both must have one name too.
 */
export function sameFolder(a: string, b: string): boolean {
  if (a === b) return true;
  const id = idOf(a);
  if (id === undefined || id !== idOf(b)) return false;
  return process.platform !== "win32" || nameOf(a) === nameOf(b);
}

/**
 * Folders by their paths and by the disk's numbers for them, each looked up once. For folders to
 * stay out of: one with the same numbers on a copied drive counts as one of them.
 */
export type Folders = ReadonlySet<string>;
export const foldersOf = (paths: readonly string[]): Folders =>
  new Set(paths.flatMap((path) => [path, idOf(path) ?? path]));

export const isOneOf = (path: string, folders: Folders): boolean =>
  folders.has(path) || folders.has(idOf(path) ?? path);

/** Whether `path`, with no link in it, is one of `folders` or inside one. */
export function isWithin(path: string, folders: Folders): boolean {
  for (let at = path; ; at = dirname(at)) {
    if (isOneOf(at, folders)) return true;
    if (dirname(at) === at) return false;
  }
}

const folded = (path: string) => path.normalize("NFC").toLowerCase();
/** Whether `a` and `b` differ in nothing but their capitals. */
export const sameButCapitals = (a: string, b: string): boolean => folded(a) === folded(b);

/**
 * Whether a home already found at `a` is the one at `b`: on Windows by any of its names, elsewhere
 * when they differ only in capitals and the disk ignores those.
 */
export const sameHome = (a: string, b: string): boolean =>
  a === b || ((process.platform === "win32" || sameButCapitals(a, b)) && sameFolder(a, b));
