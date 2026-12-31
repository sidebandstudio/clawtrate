// Reading inside a folder without following a link out of it. Roots (the home, a workspace,
// an agent folder) are taken as given; every part below a root is checked with lstat.
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  type BigIntStats,
  type Dirent,
  type Stats,
} from "node:fs";
import { isAbsolute, join, normalize, sep } from "node:path";
import type { GoneReason, OpenClawFile, Skipped } from "./types.ts";
import { withoutGatewayGuides } from "./guides.ts";

export const WHY = {
  link: "a link",
  notFile: "not a file",
  notTaken: "not brought over",
  notMarkdown: "not Markdown",
  outside: "outside the workspace",
  missing: "missing",
  newer: "written by a newer OpenClaw",
  notClosed: "OpenClaw was not closed cleanly; open and close it once",
  notTables: "a view or trigger where a table belongs",
  neverRead: "a folder that is never read",
  unreadable: "could not be read",
  failedCheck: "does not match its hash",
  inDatabase: "already in the database",
  hardLink: "a file with more than one name",
  tooLarge: "over the reader's size limit",
  tooLong: "a line over the reader's length limit",
  tooMany: "over the reader's limit of events in one chat",
  changedWhileRead: "archived or removed while the chat was read",
  writtenWhileRead: "written while the chat was read",
  changed: "replaced while it was read",
  badName: "a name OpenClaw does not allow",
} as const;

export type Found = { path: string; stat: Stats } | { why: string };

/** The entry `rel` names inside `root`, or why it can't be read. */
export function findInside(root: string, rel: string): Found {
  const clean = normalize(rel);
  if (isAbsolute(clean) || clean === ".." || clean.startsWith(`..${sep}`))
    return { why: WHY.outside };
  let path = root;
  let stat: Stats | undefined;
  for (const part of clean.split(sep).filter((each) => each && each !== ".")) {
    path = join(path, part);
    try {
      stat = lstatSync(path, { throwIfNoEntry: false });
    } catch {
      // In a folder this user can't open: one such part never keeps the rest of the home unread.
      return { why: WHY.unreadable };
    }
    if (!stat) return { why: WHY.missing };
    if (stat.isSymbolicLink()) return { why: WHY.link };
  }
  return stat ? { path, stat } : { why: WHY.outside };
}

/** The entries of a folder, sorted by name; links are reported by the caller, never followed. */
export function entries(dir: string): Dirent[] {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** The same, or none when the folder can't be listed: who reads a file in it reports that file. */
export function entriesOrNone(dir: string): Dirent[] {
  try {
    return entries(dir);
  } catch {
    return [];
  }
}

export const isDir = (found: Found): found is { path: string; stat: Stats } =>
  "stat" in found && found.stat.isDirectory();

export const isFile = (found: Found): found is { path: string; stat: Stats } =>
  "stat" in found && found.stat.isFile();

/** Which entry this is on its disk: another file or folder put at the same path has another. */
export const entryId = (stat: BigIntStats): string => `${stat.dev}:${stat.ino}`;

/** The id of the folder at `path` itself; undefined when it is a link, a file or gone. */
export function folderId(path: string): string | undefined {
  try {
    const entry = lstatSync(path, { bigint: true });
    return entry.isDirectory() ? entryId(entry) : undefined;
  } catch {
    return undefined;
  }
}

/** A folder as it was found, `root` for one taken as given: it may itself be a link. */
export interface SeenFolder {
  path: string;
  id: string;
  root?: true;
}

/** The folder a reader starts in, as it is now. */
export function rootFolder(path: string): SeenFolder[] {
  const id = rootId(path);
  return id === undefined ? [] : [{ path, id, root: true }];
}

function rootId(path: string): string | undefined {
  try {
    return entryId(statSync(path, { bigint: true }));
  } catch {
    return undefined;
  }
}

/** The folder `path` in the last of `folders`, behind them; undefined when it is no folder now. */
export function andFolder(
  folders: readonly SeenFolder[],
  path: string,
): readonly SeenFolder[] | undefined {
  const id = folderId(path);
  return id === undefined ? undefined : [...folders, { path, id }];
}

/** Whether each folder is still the one that was found. */
export const unchanged = (folders: readonly SeenFolder[]): boolean =>
  folders.every(({ path, id, root }) => (root ? rootId(path) : folderId(path)) === id);

/** The entries of the last of `folders`; undefined when it can't be listed, `whyNoEntries` says why. */
export function entriesOf(folders: readonly SeenFolder[]): Dirent[] | undefined {
  const last = folders.at(-1);
  if (last === undefined) return undefined;
  let found: Dirent[];
  try {
    found = entries(last.path);
  } catch {
    return undefined;
  }
  return unchanged(folders) ? found : undefined;
}

/** Why `entriesOf` gave none: one of `folders` is another by now, or this user can't open the last. */
export const whyNoEntries = (folders: readonly SeenFolder[] | undefined): string =>
  folders?.length && unchanged(folders) ? WHY.unreadable : WHY.changed;

/**
 * Why the open file `opened` is not the plain file at `path`, or undefined when it is. Asked after
 * every open, before a byte is read: a link is not followed, also where the system has no
 * O_NOFOLLOW, and with `id` the file must be the one listed before. A file with more than one name
 * is the last thing it says.
 */
export function whyNotThatFile(path: string, opened: BigIntStats, id?: string): string | undefined {
  let entry: BigIntStats;
  try {
    entry = lstatSync(path, { bigint: true });
  } catch {
    return WHY.changed;
  }
  if (entry.isSymbolicLink()) return WHY.link;
  if (!opened.isFile()) return WHY.notFile;
  const now = entryId(opened);
  if (entryId(entry) !== now || (id !== undefined && id !== now)) return WHY.changed;
  return opened.nlink === 1n ? undefined : WHY.hardLink;
}

/** How every file is opened: never through a link, and without waiting on a pipe. */
export const OPEN_PLAIN = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/**
 * A file's facts: path, size and hash, never its contents. Read from one descriptor opened
 * without following a link, or why it is not read: a file with more than one name is refused, and
 * one in a folder that is no longer the one of `folders` it was found in.
 */
export function fileFacts(
  name: string,
  path: string,
  folders: readonly SeenFolder[],
): OpenClawFile | { why: string } {
  let fd: number;
  try {
    fd = openSync(path, OPEN_PLAIN);
  } catch (error) {
    if (!unchanged(folders)) return { why: WHY.changed };
    const code = (error as NodeJS.ErrnoException).code;
    return { why: code === "ENOENT" ? WHY.missing : code === "ELOOP" ? WHY.link : WHY.unreadable };
  }
  try {
    const stat = fstatSync(fd, { bigint: true });
    const why = unchanged(folders) ? whyNotThatFile(path, stat) : WHY.changed;
    if (why !== undefined) return { why };
    const bytes = readFileSync(fd);
    const copy = withoutGatewayGuides(name, bytes);
    return {
      name,
      path,
      id: entryId(stat),
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      ...(copy !== bytes && { copySha256: createHash("sha256").update(copy).digest("hex") }),
    };
  } finally {
    closeSync(fd);
  }
}

/**
 * Reads a small text file at `rel` inside `root`, or undefined when it isn't a plain file, can't be
 * opened or is in a folder that is no longer the one of `folders`.
 */
export function readText(
  root: string,
  rel: string,
  maxBytes: number,
  folders: readonly SeenFolder[] = [],
  strict = false,
): string | undefined {
  const found = findInside(root, rel);
  if (!isFile(found) || found.stat.size > maxBytes || (strict && found.stat.nlink !== 1))
    return undefined;
  let fd: number;
  try {
    fd = openSync(found.path, OPEN_PLAIN);
  } catch {
    return undefined;
  }
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!unchanged(folders)) return undefined;
    const why = whyNotThatFile(found.path, opened);
    if (!strict)
      return why === undefined || why === WHY.hardLink ? readFileSync(fd, "utf8") : undefined;
    // A project preview only takes plain UTF-8, even if the file grew after the first look.
    if (why !== undefined || opened.size > maxBytes) return undefined;
    const bytes = Buffer.alloc(maxBytes + 1);
    let size = 0;
    while (size <= maxBytes) {
      const count = readSync(fd, bytes, size, bytes.length - size, null);
      if (!count) return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size));
      size += count;
    }
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/** What a file that was found and then not read is counted under, by why. */
export const goneReason = (why: string): GoneReason | "filesUnreadable" =>
  why === WHY.unreadable
    ? "filesUnreadable"
    : why === WHY.missing
      ? "filesVanished"
      : "filesChanged";

/** Records `found` as skipped when it exists but can't be read; a missing entry is not reported. */
export function skipUnlessMissing(
  skipped: Skipped[],
  what: string,
  where: string,
  found: Found,
): void {
  if ("why" in found && found.why !== WHY.missing) skipped.push({ what, where, why: found.why });
}
