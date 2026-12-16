// Reading inside a folder without following a link out of it. Roots (the home, a workspace,
// an agent folder) are taken as given where they lead when first seen, and each read below one
// checks it still leads there; every part below a root is checked with lstat.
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
  readlinkSync,
  realpathSync,
  statSync,
  type BigIntStats,
  type Dirent,
} from "node:fs";
import { isAbsolute, join, normalize, parse, resolve, sep } from "node:path";
import type { OpenClawFile, RootSeen, Skipped } from "./types.ts";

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
  badName: "a name OpenClaw does not allow",
  notLocal: "on a network share or a device",
  unsure: "not shown to be outside the folders that are never read",
} as const;

type Entry = { path: string; stat: BigIntStats; fileId: string };
export type Found = Entry | { why: string };

/** The entry `rel` names inside `root`, or why it can't be read. */
export function findInside(root: string, rel: string, seen?: RootSeen): Found {
  const clean = normalize(rel);
  if (isAbsolute(clean) || clean === ".." || clean.startsWith(`..${sep}`))
    return { why: WHY.outside };
  let path = root;
  let entry: Entry | undefined;
  const parts = clean.split(sep).filter((each) => each && each !== ".");
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!stat) return { why: WHY.missing };
    if (stat.isSymbolicLink()) return { why: WHY.link };
    entry = { path, stat, fileId: `${stat.dev}:${stat.ino}` };
    if (seen?.child?.path === path && (stat.ino === 0n || entry.fileId !== seen.child.id))
      return { why: WHY.outside };
    // A protected folder can itself point into an approved workspace. Stop at its boundary, by the
    // id this look gave, which a short name or another case shares, or by its place below the
    // root. Nothing is resolved: a link put here since this look could lead to a network share.
    if (seen?.sealed?.length) {
      if (stat.ino === 0n) return { why: WHY.unsure };
      const place = join(seen.real, ...parts.slice(0, index + 1));
      const fileId = entry.fileId;
      if (seen.sealed.some((folder) => folder.id === fileId || within(place, folder.path)))
        return { why: WHY.neverRead };
    }
  }
  return entry ?? { why: WHY.outside };
}

/** The entries of a folder, sorted by name; links are reported by the caller, never followed. */
export function entries(dir: string): Dirent[] {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
}

export const isDir = (found: Found): found is Entry => "stat" in found && found.stat.isDirectory();

export const isFile = (found: Found): found is Entry => "stat" in found && found.stat.isFile();

/**
 * Whether `path` is `folder` or inside it, a separator after `folder` deciding: `C:\work2` is not
 * inside `C:\work`. A root such as `C:\` or `/` already ends in one.
 */
export const within = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);

/**
 * Whether the entry `name` in the folder `dir` is the one the system finds there by `reserved`.
 * Windows, and a Mac by default, ignore letter case in most folders, where `.DREAMS` is `.dreams`;
 * in a folder where case counts, as on Linux, it is another entry. So a name that differs from
 * `reserved` only in case is compared by what the system finds at each name, by its volume and
 * file id. One that can't be told apart is taken as `reserved`.
 */
export function isEntry(dir: string, name: string, reserved: string): boolean {
  if (name === reserved) return true;
  if (name.toUpperCase() !== reserved.toUpperCase()) return false;
  try {
    const at = lstatSync(join(dir, reserved), { bigint: true, throwIfNoEntry: false });
    if (at === undefined) return false;
    const entry = lstatSync(join(dir, name), { bigint: true, throwIfNoEntry: false });
    return entry === undefined || at.ino === 0n || (at.ino === entry.ino && at.dev === entry.dev);
  } catch {
    return true;
  }
}

/** Whether the entry `name` in the folder `dir` is one of `reserved` (`isEntry`). */
export const isOneOf = (dir: string, name: string, reserved: Iterable<string>): boolean =>
  [...reserved].some((each) => isEntry(dir, name, each));

/**
 * `path` as it is on the disk. On Windows, as the system spells it: Node's own realpath keeps a
 * short (8.3) name and the letter case it is given, and either can name the same folder.
 */
export const realPath = (path: string): string =>
  process.platform === "win32" ? realpathSync.native(path) : realpathSync(path);

/**
 * `path` as the system spells it (`realPath`), or as given when it can't be resolved. Resolving
 * follows every link on the way, so pass only a path known to stay local (`staysLocal`).
 */
export function realOrGiven(path: string): string {
  try {
    return realPath(path);
  } catch {
    return path;
  }
}

const linkError = (path: string) =>
  Object.assign(new Error(`${path} is a link`), { code: "ELOOP" });

/**
 * Opens `path` to read without following a link at its last part, or throws as `openSync` does,
 * with ELOOP for a link. Windows has no O_NOFOLLOW and its open follows a link, so there the file
 * opened must be the one `lstat` found at the path just before, not a link, by its volume and
 * file id: a link put in its place since is never read.
 */
export function openNoFollow(path: string): number {
  if (constants.O_NOFOLLOW !== undefined)
    return openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const found = lstatSync(path, { bigint: true });
  if (found.isSymbolicLink()) throw linkError(path);
  // A volume that gives no file id can't show that the file opened is this one.
  if (found.ino === 0n) throw new Error(`${path} has no file id`);
  const fd = openSync(path, constants.O_RDONLY);
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (opened.ino === found.ino && opened.dev === found.dev) return fd;
    throw linkError(path);
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** A path from a drive by its letter, as Windows spells one. */
const DRIVE_PATH = /^[A-Za-z]:[\\/]/;

/** Two separators first, in any mix: a network share or a device, however the rest reads. */
const SHARE_START = /^[\\/]{2}/;

/** The most links Windows follows on one path. */
const MAX_LINKS = 63;

/**
 * `path` as Windows reads it, resolved, when that is from a drive by its letter; undefined for a
 * network share or a device (`\\server\share`, `\\?\`, `\\.\`, with either separator). Its text is
 * checked before it is resolved, since resolving turns an incomplete prefix such as `\\server`,
 * `//./` or `//?/` into a drive's path. Only the text is looked at: a letter mapped to a share
 * passes. Pass what this returns to the system, never `path`. Elsewhere, `path` as given.
 */
export function localPath(path: string): string | undefined {
  if (process.platform !== "win32") return path;
  if (SHARE_START.test(path)) return undefined;
  const resolved = resolve(path);
  return DRIVE_PATH.test(resolved) ? resolved : undefined;
}

/**
 * Where `path` leads, when it and where each link on the way to it leads are local (`localPath`):
 * on Windows, its local spelling with each link on the way replaced by where it leads. Windows
 * follows a link to a share, so there each part is looked at with lstat and each link's target
 * read, never followed: a link to a share is refused before the system goes there. A target with a
 * root that is not a drive's, which may name a device, is refused too. A part that is not there
 * ends the look, as nothing past it is opened. Undefined when a part can't be looked at.
 * Elsewhere, `path` as given.
 */
export function localTarget(path: string): string | undefined {
  const start = localPath(path);
  if (start === undefined || process.platform !== "win32") return start;
  try {
    let pending = start;
    for (let links = 0; links <= MAX_LINKS; links += 1) {
      const { root } = parse(pending);
      const parts = pending.slice(root.length).split(sep).filter(Boolean);
      let at = root;
      let next: string | undefined;
      for (const [index, part] of parts.entries()) {
        const here = join(at, part);
        const stat = lstatSync(here, { throwIfNoEntry: false });
        if (stat === undefined) return pending;
        if (stat.isSymbolicLink()) {
          const target = readlinkSync(here);
          if (!DRIVE_PATH.test(target) && parse(target).root !== "") return undefined;
          next = resolve(at, target, ...parts.slice(index + 1));
          break;
        }
        at = here;
      }
      if (next === undefined) return pending;
      pending = next;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** Whether `path` and where each link on the way to it leads are local (`localTarget`). */
export const staysLocal = (path: string): boolean => localTarget(path) !== undefined;

/**
 * Where the folder at `path` leads now (`RootSeen`), or undefined when it is not a folder, can't
 * be resolved, or a link on the way leads to a network share or a device. Each link on the way is
 * looked at before anything is resolved, and one that leaves the computer is never followed
 * (`staysLocal`).
 */
export function seeRoot(path: string): RootSeen | undefined {
  if (!staysLocal(path)) return undefined;
  try {
    const real = realPath(path);
    const stat = statSync(real, { bigint: true });
    return stat.isDirectory() ? { real, id: `${stat.dev}:${stat.ino}` } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the folder at `path` still leads where the reader saw it (`seeRoot`). A link put in its
 * place, or in place of a folder above it, since then leads elsewhere; one that leads off the
 * computer is refused before it is followed. A link that was there then and still leads to the
 * same folder is kept.
 */
export function stillLeads(path: string, seen: RootSeen | undefined): boolean {
  if (seen === undefined) return false;
  const now = seeRoot(path);
  return now?.real === seen.real && now.id === seen.id;
}

/**
 * The folder `rel` inside `root` with its volume and file id, while `root` still leads where it
 * was seen (`stillLeads`) and no part below it is a link (`findInside`); `rel` "" is `root` itself.
 * Otherwise why not, or the entry found there when it is not a folder.
 */
function folderInside(
  root: string,
  seen: RootSeen,
  rel: string,
): { path: string; id: string } | Found {
  if (!stillLeads(root, seen)) return { why: WHY.outside };
  if (normalize(rel) === ".") return { path: root, id: seen.id };
  const found = findInside(root, rel, seen);
  if (!isDir(found)) return found;
  const stat = lstatSync(found.path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return { why: WHY.missing };
  // A link put in its place since the walk.
  if (!stat.isDirectory()) return { why: WHY.link };
  return { path: found.path, id: `${stat.dev}:${stat.ino}` };
}

/**
 * The entries of the folder `rel` inside `root`, a folder seen as `seen` (`entries`); otherwise why
 * they are not listed, or the entry found there when it is not a folder. The folder is looked at
 * before the listing and again after (`folderInside`), and must be the same folder by its volume
 * and file id both times: a link put in place of `root`, or of a folder below it, lists another
 * folder. A vanished folder counts as missing. Other listing errors still throw.
 */
export function listInside(root: string, seen: RootSeen, rel: string): Dirent[] | Found {
  const before = folderInside(root, seen, rel);
  if (!("id" in before)) return before;
  let listed: Dirent[];
  try {
    listed = entries(before.path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { why: WHY.missing };
    throw error;
  }
  const after = folderInside(root, seen, rel);
  if (!("id" in after)) return after;
  return after.id === before.id ? listed : { why: WHY.link };
}

/**
 * Where the folder `rel` inside `root` leads (`seeRoot`), when it is `root`'s own: found below
 * `root` before it is resolved, and again once resolved (`folderInside`), as the same folder by
 * its volume and file id both times, inside where `root` leads. Nothing at `rel` is resolved or
 * looked at through a link until `root` still leads where it was seen and no part below it is a
 * link. A link put in its place, or in place of a folder on the way, since the reader listed or
 * looked at it would lead out of `root`, and every read below it after. Otherwise why not.
 */
export function seeInside(root: string, seen: RootSeen, rel: string): RootSeen | { why: string } {
  const before = folderInside(root, seen, rel);
  if (!("id" in before)) return { why: "why" in before ? before.why : WHY.missing };
  const now = seeRoot(before.path);
  const after = folderInside(root, seen, rel);
  if (!("id" in after)) return { why: "why" in after ? after.why : WHY.missing };
  if (now === undefined) return { why: WHY.missing };
  return now.id === before.id && after.id === before.id && within(now.real, seen.real)
    ? now
    : { why: WHY.link };
}

/**
 * Why the file `rel` inside `root` is not the one open as `opened`, looked at again with it open,
 * or undefined when it is: `root` must still lead where it was seen, no part below it may be a
 * link, and the file there must be the open one by its volume and file id. The open follows a link
 * put in place of `root`, or of a folder below it, since the first look, out of it.
 */
function whyNotOpened(
  root: string,
  seen: RootSeen,
  rel: string,
  opened: BigIntStats,
): string | undefined {
  if (!stillLeads(root, seen)) return WHY.outside;
  const now = findInside(root, rel, seen);
  if (!isFile(now)) return "why" in now ? now.why : WHY.notFile;
  return now.stat.ino === opened.ino && now.stat.dev === opened.dev ? undefined : WHY.link;
}

/**
 * Opens the plain file `rel` inside `root`, a folder seen as `seen`, with at most `max` bytes as
 * first looked at, or says why not; with its size once open. `root` must still lead where it was
 * seen before anything below it is looked at, since a link in its place may lead to a network
 * share; the file is opened without following a link (`openNoFollow`), must have one name, and
 * must still be the file at `rel` once open (`whyNotOpened`). Throws as `openSync` does when it
 * can't be opened, with ELOOP for a link, and closes the descriptor when anything after the open
 * fails.
 */
export function openChecked(
  root: string,
  seen: RootSeen,
  rel: string,
  max: number,
): { fd: number; path: string; size: number } | { why: string } {
  if (!stillLeads(root, seen)) return { why: WHY.outside };
  const found = findInside(root, rel, seen);
  if (!isFile(found)) return { why: "why" in found ? found.why : WHY.notFile };
  if (found.stat.size > max) return { why: WHY.tooLarge };
  const fd = openNoFollow(found.path);
  try {
    const opened = fstatSync(fd, { bigint: true });
    const why = !opened.isFile()
      ? WHY.notFile
      : opened.nlink !== 1n
        ? WHY.hardLink
        : whyNotOpened(root, seen, rel, opened);
    if (why === undefined) return { fd, path: found.path, size: Number(opened.size) };
    closeSync(fd);
    return { why };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/**
 * A file's facts: path, size and hash, never its contents, for the file `rel` inside `root`, a
 * folder seen as `seen`. Read from one descriptor that is still that file once open
 * (`openChecked`), or why it is not read: a file with more than one name is refused.
 */
export function fileFacts(
  name: string,
  root: string,
  seen: RootSeen,
  rel: string,
): OpenClawFile | { why: string } {
  let open: ReturnType<typeof openChecked>;
  try {
    open = openChecked(root, seen, rel, Number.POSITIVE_INFINITY);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { why: code === "ENOENT" ? WHY.missing : code === "ELOOP" ? WHY.link : WHY.unreadable };
  }
  if ("why" in open) return open;
  try {
    const bytes = readFileSync(open.fd);
    return {
      name,
      path: open.path,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } finally {
    closeSync(open.fd);
  }
}

/** The most bytes one read of a small file asks for. */
const CHUNK_BYTES = 64 * 1024;

/**
 * The bytes of the open file `fd` from its start, or undefined when it holds more than `max`: the
 * limit holds as the bytes are read, however the file has grown since it was looked at.
 */
export function readUpTo(fd: number, max: number): Buffer | undefined {
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, max + 1 - size));
    const read = readSync(fd, chunk, 0, chunk.length, size);
    if (read === 0) return Buffer.concat(chunks, size);
    chunks.push(chunk.subarray(0, read));
    size += read;
    if (size > max) return undefined;
  }
}

/**
 * The bytes of the plain file `rel` inside `root`, a folder seen as `seen`, at most `max`, or why
 * they are not read. They are read through one descriptor that is still that file once open
 * (`openChecked`): a file with more than one name, or one a link took the place of, or `root` or
 * a folder below it, is refused. Throws as `openSync` and `readSync` do when the file can't be
 * opened or read, and closes the descriptor either way.
 */
export function readInside(
  root: string,
  seen: RootSeen,
  rel: string,
  max: number,
): Buffer | { why: string } {
  let open: ReturnType<typeof openChecked>;
  try {
    open = openChecked(root, seen, rel, max);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") return { why: WHY.link };
    throw error;
  }
  if ("why" in open) return open;
  try {
    return readUpTo(open.fd, max) ?? { why: WHY.tooLarge };
  } finally {
    closeSync(open.fd);
  }
}

/** Reads a small text file at `rel` inside `root` (`readInside`), or undefined when it isn't a plain file. */
export function readText(
  root: string,
  seen: RootSeen,
  rel: string,
  maxBytes: number,
): string | undefined {
  const read = readInside(root, seen, rel, maxBytes);
  return "why" in read ? undefined : read.toString("utf8");
}

/** Records `found` as skipped when it exists but can't be read; a missing entry is not reported. */
export function skipUnlessMissing(
  skipped: Skipped[],
  what: string,
  where: string,
  found: Found,
): void {
  if ("why" in found && found.why !== WHY.missing) skipped.push({ what, where, why: found.why });
}
