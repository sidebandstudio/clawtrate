// File work for bot folders. A bot's own agent can change anything inside its folder at any
// moment, links included, so nothing here acts on a path it checked earlier without checking
// again.
//
// What this gives. The bot's folder itself (under the bots root) is trusted to stay put; what is
// under it is not. Each folder on the way down is seen once as a real folder (device and inode,
// exact, never a link) and checked to be that same folder again after every open, make and rename. The
// last part of a path is opened with O_NOFOLLOW and O_NONBLOCK, and the file opened must be a
// plain file with one link (no hard link to a file elsewhere) that is the very file now at its
// path. Anything made here (a new file, a new folder) gets a random name until it has been
// checked, is flushed before it is renamed into place, and is removed on failure only while the
// entry at its random name is still the one made.
//
// A Windows preview holds the folder chain and the file open through the read. For
// operations that only check names, Node has no calls relative to an open folder (openat and
// the like). A link put in place of a folder and taken out again
// between two checks, with the same folder put back, is not seen: in that window a read can
// return a file from outside (only if the link is in place both at the open and at the check
// after it), and a make or a rename can land outside, where an empty folder or file may be left.
// A write held to a hash is checked just before its rename; the agent can still write the file
// between that check and the rename, which only a lock the agent also honours would close.
//
// `openInside`, for a file sent to another computer. Linux holds each folder open while it looks;
// macOS and Windows check it again when the file is read.
//
// Windows. There is no O_NOFOLLOW, so a link put in place of the last part between its check and
// its open is opened, then refused by the check after the open. A junction counts as a link.
// Folders are not flushed after a rename. Device names (CON, NUL, COM1 and the rest) are refused
// in every part of a path on every platform.
import { createHash, randomUUID } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmdirSync,
  statSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { holdPath } from "./hold-windows.ts";
import { FILE_CHANGED_DURING_READ, type BotErrorCode } from "../wire/frames.ts";

export type { BotErrorCode };

/** A refusal's sentence as a BotError's message, which `sentence` in `record.ts` turns back into it. */
export const asMessage = (sentence: string): string =>
  `${sentence.charAt(0).toLowerCase()}${sentence.slice(1, -1)}`;

export const FILE_HELD = "Another program has this file open. Close it and try again.";
export const FILE_MAY_BE_HELD =
  "Another program may have this file open. Close it and try again, or check your permission to edit it.";
export const SETTINGS_UNVERIFIED =
  "Clawtrate couldn't verify this bot's settings. Close any program using them and try again.";

export class BotError extends Error {
  readonly code: BotErrorCode;
  /** The name of the bot's file it is about, for a copy that fails to say which. */
  readonly file: string | undefined;

  constructor(code: BotErrorCode, message: string, file?: string) {
    super(message);
    this.name = "BotError";
    this.code = code;
    this.file = file;
  }
}

export const codeOf = (error: unknown): unknown => (error as { code?: unknown }).code;

/** Whether the bot's file could not be read or written now, which says nothing of what it holds. */
export const isUnavailable = (error: unknown): boolean =>
  error instanceof BotError && (error.code === "unavailable" || error.code === "disk-full");

const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
/** Whether Windows takes this name for a device, with or without an extension. */
export const isDeviceName = (name: string): boolean => DEVICE_NAME.test(name);

/** A plain name for a part of a path below a bot's own folders, such as a skill's. */
export const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/**
 * The longest plain name the engine gives, writes or makes, in bytes (one a character, as a plain
 * name is ASCII): what it writes beside it first, `randomName`'s dot, dot, id and `.tmp`, 42 bytes
 * more, still fits the 255 bytes most file systems allow a name. A longer name already there is
 * still listed and read.
 */
export const PLAIN_NAME_MAX_BYTES = 200;
/** A plain name short enough to be given, written or made (`PLAIN_NAME_MAX_BYTES`). */
export const isNewPlainName = (name: string): boolean =>
  PLAIN_NAME.test(name) && Buffer.byteLength(name) <= PLAIN_NAME_MAX_BYTES;

/** An `.env` file's sample, with its values left out: the one hidden name a skill's file may have. */
export const isSampleEnv = (name: string): boolean =>
  /^\.env\.(?:example|sample|template|dist)$/.test(name);

/**
 * Whether a file or a folder below a bot's own folders may have this name: one part of a path, in
 * any language, that isn't hidden and has no separator and no control character, and that Windows
 * doesn't take for a device. On Windows it is also one that names that file alone, as it is written.
 */
export const isOwnName = (name: string, platform: NodeJS.Platform = process.platform): boolean =>
  name !== "" &&
  !/^\.|[/\\\p{Cc}\p{Cs}\p{Zl}\p{Zp}\uFFFD]/u.test(name) &&
  !isDeviceName(name) &&
  (platform !== "win32" ||
    !(/[<>:"|?*]|[. ]$|~\d/.test(name) || isDeviceName(name.replace(/ +(?=\.|$)/, ""))));

/** The entry at `path` itself, never what a link points at; undefined when there is none. */
export function entryAt(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * As `entryAt`, with exact numbers, for telling one entry from another: as numbers, two inodes
 * past 2^53 may round to the same one.
 */
export function idAt(path: string): BigIntStats | undefined {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
}

/** A folder as first seen; later checks compare the folder then at `path` with it. */
export interface Folder {
  path: string;
  dev: number;
  ino: number;
  /** Its ids whole, when its caller checked them: later checks compare these, not the numbers. */
  whole?: { dev: bigint; ino: bigint };
  /** The walk that found it made it. */
  made?: true;
}

const same = (seen: { dev: bigint; ino: bigint }, entry: BigIntStats | undefined): boolean =>
  entry !== undefined && entry.dev === seen.dev && entry.ino === seen.ino;

/** Whether the real folder at `path` has the ids `whole`, compared whole, as bigints. */
function hasIds(path: string, whole: { dev: bigint; ino: bigint }): boolean {
  const entry = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return entry?.isDirectory() === true && entry.dev === whole.dev && entry.ino === whole.ino;
}

const lastOf = (folders: readonly Folder[]): Folder => folders[folders.length - 1] as Folder;

/** The real folder at `path`, or undefined when nothing is there. A link or a file is refused. */
export function seeFolder(path: string): Folder | undefined {
  const entry = idAt(path);
  if (entry === undefined) return undefined;
  if (!entry.isDirectory()) throw new BotError("invalid", "a folder in the way is not a folder");
  return folderSeen(path, entry);
}

/** Keep the exact IDs from the walk alongside the numbers older callers use. */
export function folderSeen(path: string, { dev, ino }: NonNullable<Folder["whole"]>): Folder {
  return { path, dev: Number(dev), ino: Number(ino), whole: { dev, ino } };
}

/** Throws unless every folder is still the real folder first seen at its path. */
function confirm(folders: readonly Folder[]): void {
  for (const folder of folders) {
    if (folder.whole !== undefined) {
      if (hasIds(folder.path, folder.whole)) continue;
      throw new BotError("invalid", "a folder changed while it was in use");
    }
    const entry = entryAt(folder.path);
    if (!entry?.isDirectory() || entry.dev !== folder.dev || entry.ino !== folder.ino) {
      throw new BotError("invalid", "a folder changed while it was in use");
    }
  }
}

/** Throws unless every folder is still the real folder first seen at its path. */
export const confirmFolders = (folders: readonly Folder[]): void => confirm(folders);

/**
 * Which write a file is from: every write here makes a new file, so a later write of the same text
 * is another file, and an edit in place moves the time it last changed. Moving it into place moves
 * neither.
 */
const writeOf = (file: BigIntStats): string => `${file.ino}:${file.mtimeNs}`;

/** The write (`writeOf`) the plain file at `path` is from; undefined when none is there. */
export function writeAt(path: string): string | undefined {
  const entry = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return entry?.isFile() === true ? writeOf(entry) : undefined;
}

const randomName = (name: string): string => `.${name}.${randomUUID()}.tmp`;
/** Whether a name is one `randomName` gave: what a write or a make that was cut short left. */
export const isUnfinishedName = (name: string): boolean =>
  /^\..+\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/.test(name);

/** Removes what this code made at its random name, only while that entry is still the one made. */
function removeIfMade(path: string, made: BigIntStats | undefined, remove: (path: string) => void) {
  try {
    if (made !== undefined && same(made, idAt(path))) remove(path);
  } catch {
    // The failure that brought us here is the one to report.
  }
}

/**
 * Flushes a folder's list of names, so a rename into it survives a power cut. Only the folder
 * itself is opened, never through a link, and without waiting: a link (to a folder or anything
 * else), a pipe, a file or anything else put in its place fails at once, unopened.
 */
export function flushFolder(path: string): void {
  if (process.platform === "win32") return;
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * The folders from `base` down through `names`, each a real folder. A missing one is made when
 * `make` is set (under a random name, checked, then renamed into place); otherwise the walk stops
 * and returns undefined. With `whole`, the ids its caller checked, `base` must be that folder, and
 * every check after holds it to them, compared whole: work given these folders is done in that
 * folder or not at all.
 */
export function walk(
  base: string,
  names: readonly string[],
  make: boolean,
  whole?: { dev: bigint; ino: bigint },
): Folder[] | undefined {
  const top = whole === undefined ? seeFolder(base) : folderSeen(base, whole);
  if (top === undefined) throw new BotError("not-found", "no such bot");
  const folders = [top];
  if (whole !== undefined) confirm(folders);
  for (const name of names) {
    const path = join(lastOf(folders).path, name);
    let folder = seeFolder(path);
    if (folder === undefined) {
      if (!make) return undefined;
      folder = makeFolder(folders, name);
    }
    folders.push(folder);
    confirm(folders);
  }
  return folders;
}

function makeFolder(folders: readonly Folder[], name: string): Folder {
  const parent = lastOf(folders).path;
  const temp = join(parent, randomName(name));
  let made: BigIntStats | undefined;
  try {
    mkdirSync(temp);
    made = lstatSync(temp, { bigint: true });
    confirm(folders);
    renameSync(temp, join(parent, name));
    confirm(folders);
    const folder = seeFolder(join(parent, name));
    if (folder === undefined || !same(made, idAt(folder.path))) {
      throw new BotError("invalid", "a folder changed while it was made");
    }
    return { ...folder, made: true };
  } catch (error) {
    removeIfMade(temp, made, rmdirSync);
    throw error;
  }
}

/** Whether `folder`, as it was seen, is what is at its path. */
export const isFolderAt = ({ path, whole }: Folder): boolean =>
  whole !== undefined && hasIds(path, whole);

/** Removes a folder a failed save made, unless it holds anything. Whether it is still there. */
export function staysMade(folder: Folder): boolean {
  try {
    if (!isFolderAt(folder)) return false;
    rmdirSync(folder.path);
    return false;
  } catch {
    // The failure that brought us here is the one to report.
    return true;
  }
}

export interface ReadResult {
  text: string;
  /** Whether the file was longer than what was read. */
  cut: boolean;
}

/**
 * Opens the plain file `name` in the last of `folders` and runs `use` on it, or answers undefined
 * when it is not there. A link, a device, a pipe or a file with another name elsewhere is refused.
 * `at`: another way to the last folder than its path (`heldFolder`).
 */
function withPlainFile<T>(
  folders: readonly Folder[],
  name: string,
  use: (fd: number, opened: BigIntStats) => T,
  hold = false,
  at = lastOf(folders).path,
): T | undefined {
  const path = join(at, name);
  const entry = idAt(path);
  if (entry === undefined) return undefined;
  // A hard link is refused before it is opened, as Windows may refuse to open one while its other
  // name is open; the file opened is checked again.
  if (!entry.isFile() || entry.nlink !== 1n) throw new BotError("invalid", "not a plain file");
  if (!hold || process.platform !== "win32") return openPlainFile(folders, path, use);
  const end = holdPath(folders, { name, entry });
  if (!end) {
    confirm(folders);
    throw new BotError("invalid", "the file changed");
  }
  let result;
  let held;
  try {
    result = openPlainFile(folders, path, use, entry);
  } finally {
    held = end();
  }
  if (!held) throw new BotError("invalid", "the file changed");
  return result;
}

function openPlainFile<T>(
  folders: readonly Folder[],
  path: string,
  use: (fd: number, opened: BigIntStats) => T,
  held?: BigIntStats,
): T | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    if (codeOf(error) === "ELOOP") throw new BotError("invalid", "not a plain file");
    if (codeOf(error) === "EBUSY") throw new BotError("unavailable", asMessage(FILE_HELD));
    throw error;
  }
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n) throw new BotError("invalid", "not a plain file");
    if (held && !same(held, opened)) throw new BotError("invalid", "the file changed");
    confirm(folders);
    if (!same(opened, idAt(path))) throw new BotError("invalid", "the file changed");
    const result = use(fd, opened);
    if (held) {
      const after = fstatSync(fd, { bigint: true });
      if (after.nlink !== 1n || after.size !== opened.size || after.mtimeNs !== opened.mtimeNs)
        throw new BotError("invalid", "the file changed");
    }
    return result;
  } finally {
    closeSync(fd);
  }
}

/** Up to `length` bytes of the open file from `offset`. */
function readAt(fd: number, offset: number, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let done = 0;
  while (done < length) {
    const read = readSync(fd, bytes, done, length - done, offset + done);
    if (read === 0) break;
    done += read;
  }
  return bytes.subarray(0, done);
}

/**
 * A way to the last of `folders` other than its path, and what lets go of it. Linux looks each up in
 * the one before it, which it holds open. macOS finds each by its number, under `/.vol`. Undefined
 * on a system or a disk with neither, such as Windows.
 */
function heldFolder(
  folders: readonly Folder[],
  names: readonly string[],
): { at: string; letGo(): void } | undefined {
  const open: number[] = [];
  const letGo = () => open.splice(0).forEach((fd) => closeSync(fd));
  const hold = (path: string, folder: NonNullable<Folder["whole"]>): string => {
    if (process.platform !== "linux") return `/.vol/${folder.dev}/${folder.ino}`;
    const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    open.push(fd);
    if (!same(folder, fstatSync(fd, { bigint: true }))) {
      throw new BotError("invalid", "a folder changed while it was in use");
    }
    return `/proc/self/fd/${fd}`;
  };
  if (process.platform !== "linux" && process.platform !== "darwin") return undefined;
  try {
    let at = hold(folders[0]!.path, folders[0]!.whole!);
    // Followed: on Linux it is a link to the open folder.
    if (!same(folders[0]!.whole!, statSync(at, { bigint: true, throwIfNoEntry: false })))
      return (letGo(), undefined);
    for (const [index, name] of names.entries()) {
      const folder = folders[index + 1]!.whole!;
      const path = join(at, name);
      const entry = idAt(path);
      if (!entry?.isDirectory() || !same(folder, entry)) {
        throw new BotError("invalid", "a folder changed while it was in use");
      }
      at = hold(path, folder);
    }
    return { at, letGo };
  } catch (error) {
    letGo();
    throw error;
  }
}

/** An open file, as `openInside` gives it. */
export interface OpenedInside {
  readonly size: number;
  /** Which write the file is from: the same file, not written since, has the same one. */
  readonly write: string;
  /** Up to `length` bytes from `offset`. */
  read(offset: number, length: number): Uint8Array;
}

/**
 * Runs `use` on the open plain file at `names` below `base`, checked as `readBytes` checks it; or
 * answers undefined when it is not there. Its folder is reached as `heldFolder` says, or else by its
 * path. A file written while it was read is refused as changed.
 */
export function openInside<T>(
  base: string,
  names: readonly string[],
  use: (opened: OpenedInside) => T,
): T | undefined {
  const above = names.slice(0, -1);
  const folders = walk(base, above, false);
  if (folders === undefined) return undefined;
  const held = heldFolder(folders, above);
  const name = names.at(-1)!;
  const writeNow = (fd: number) => writeOf(fstatSync(fd, { bigint: true }));
  const run = (fd: number, opened: BigIntStats): T => {
    const size = Number(opened.size);
    const write = writeOf(opened);
    const used = use({ size, write, read: (offset, length) => readAt(fd, offset, length) });
    if (writeNow(fd) !== write || fstatSync(fd).size !== size) {
      throw new BotError("changed", "the file changed while it was read", name);
    }
    return used;
  };
  try {
    return withPlainFile(folders, name, run, false, held?.at);
  } finally {
    held?.letGo();
  }
}

/**
 * As `readBytes`, all of the file, and checked once more after the read: when its size or the time
 * it last changed moved while it was read, or its name no longer leads to it, the read fails as
 * changed rather than give a file half old and half new, or one that was replaced or deleted.
 */
export function readSteadyBytes(
  folders: readonly Folder[],
  name: string,
  max: number,
): Uint8Array | undefined {
  return withPlainFile(folders, name, (fd, opened) => {
    if (opened.size > max) throw new BotError("too-large", "the file is too large");
    const bytes = readAt(fd, 0, Number(opened.size));
    const after = fstatSync(fd, { bigint: true });
    const there = same(opened, idAt(join(lastOf(folders).path, name)));
    if (!there || after.size !== opened.size || after.mtimeNs !== opened.mtimeNs) {
      throw new BotError("changed", "the file changed while it was read", name);
    }
    return bytes;
  });
}

/** As `readFile`, the bytes as they are. */
export function readBytes(
  folders: readonly Folder[],
  name: string,
  max: number,
  cut = false,
): { bytes: Uint8Array; cut: boolean } | undefined {
  return withPlainFile(folders, name, (fd, opened) => {
    const size = Number(opened.size);
    if (size > max && !cut) throw new BotError("too-large", "the file is too large");
    const bytes = readAt(fd, 0, Math.min(size, max));
    return { bytes, cut: size > bytes.length };
  });
}

/** Compare writes without sending the host's file identifiers to the app. */
const pieceVersion = (file: BigIntStats) =>
  hashText(`${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`);

export interface FilePiece {
  version: string;
  size: number;
  /** When the file last changed, in milliseconds since the epoch. */
  changedAt: number;
  /** Its first bytes, which say a picture's type. */
  head: Uint8Array;
  /** Up to `length` bytes from `offset`; undefined for a file over `max` bytes. */
  bytes: Uint8Array | undefined;
}

/** How many of a file's first bytes `FilePiece.head` holds. */
const HEAD_BYTES = 16;

/**
 * A piece of the plain file `name` in the last of `folders`, checked as `readBytes` checks it, or
 * undefined when it is not there. A file over `max` bytes gives its facts and no bytes.
 */
export function readPiece(
  folders: readonly Folder[],
  name: string,
  offset: number,
  length: number,
  max: number,
): FilePiece | undefined {
  return withPlainFile(
    folders,
    name,
    (fd, opened) => {
      const size = Number(opened.size);
      const from = Math.min(offset, size);
      const version = pieceVersion(opened);
      const head = readAt(fd, 0, Math.min(HEAD_BYTES, size));
      const count = Math.min(length, size - from);
      const bytes = size > max ? undefined : readAt(fd, from, count);
      if (
        (bytes && bytes.length !== count) ||
        version !== pieceVersion(fstatSync(fd, { bigint: true })) ||
        !same(opened, idAt(join(lastOf(folders).path, name)))
      )
        throw new BotError("unavailable", asMessage(FILE_CHANGED_DURING_READ), name);
      return { size, changedAt: Number(opened.mtimeMs), version, head, bytes };
    },
    true,
  );
}

/**
 * The plain file `name` in the last of `folders`, or undefined when it is not there. A link, a
 * device, a pipe or a file with another name elsewhere is refused. A file over `max` bytes is
 * refused, or with `cut` only its first `max` bytes are read.
 */
export function readFile(
  folders: readonly Folder[],
  name: string,
  max: number,
  cut = false,
): ReadResult | undefined {
  const read = readBytes(folders, name, max, cut);
  if (read === undefined) return undefined;
  // Streaming keeps a character cut in half out of the text.
  return { text: new TextDecoder().decode(read.bytes, { stream: read.cut }), cut: read.cut };
}

/**
 * Replaces the file `name` in the last of `folders` with `data`: a new file beside it, flushed,
 * renamed over it, then the folder flushed. `beforeRename` runs just before the rename, with the
 * write (`writeOf`) the file will be from, and can refuse by throwing. Something there that is not
 * a plain file is refused. `mode`: the new file's permission bits, the system's own without it.
 * With `onlyNew`, publish the flushed file only if its name is free. A final check before
 * renaming alone would still let us replace a file the bot created after that check.
 */
export function writeFile(
  folders: readonly Folder[],
  name: string,
  data: string | Uint8Array,
  beforeRename?: ((write: string) => void) | { onlyNew: string; check: () => void },
  mode?: number,
): void {
  const parent = lastOf(folders).path;
  const target = join(parent, name);
  const entry = entryAt(target);
  if (entry !== undefined && !entry.isFile()) throw new BotError("invalid", "not a plain file");
  const temp = join(parent, randomName(name));
  let made: BigIntStats | undefined;
  let write: string;
  try {
    const fd = openSync(
      temp,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o666,
    );
    try {
      made = fstatSync(fd, { bigint: true });
      confirm(folders);
      if (!same(made, idAt(temp))) throw new BotError("invalid", "a folder changed");
      writeFileSync(fd, data);
      if (mode !== undefined) fchmodSync(fd, mode);
      fsyncSync(fd);
      write = writeOf(fstatSync(fd, { bigint: true }));
    } finally {
      closeSync(fd);
    }
    const fresh = typeof beforeRename === "object" ? beforeRename : undefined;
    if (typeof beforeRename === "function") beforeRename(write);
    else fresh?.check();
    confirm(folders);
    if (fresh && !same(made, idAt(temp))) throw new BotError("invalid", "a file changed");
    try {
      if (fresh) linkSync(temp, target);
      else renameSync(temp, target);
    } catch (error) {
      // A missing temporary file can mean a folder changed.
      confirm(folders);
      const code = codeOf(error);
      if (fresh && code === "EEXIST") throw new BotError("exists", asMessage(fresh.onlyNew));
      if (
        fresh &&
        ["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM", "EXDEV", "EMLINK"].includes(String(code))
      )
        throw new BotError(
          "unavailable",
          "this disk doesn't allow the link needed to add a file safely",
        );
      // A new file can be held too: a program that looks at each new file has it open.
      if (!fresh) {
        if (code === "EBUSY") throw new BotError("unavailable", asMessage(FILE_HELD));
        if (code === "EACCES" || code === "EPERM") {
          throw new BotError("unavailable", asMessage(FILE_MAY_BE_HELD));
        }
      }
      throw error;
    }
    confirm(folders);
    if (fresh) {
      if (!same(made, idAt(target)) || !same(made, idAt(temp)))
        throw new BotError("invalid", "a file changed");
      unlinkSync(temp);
    }
  } catch (error) {
    removeIfMade(temp, made, unlinkSync);
    throw error;
  }
  // The file is in place: a folder that can't be flushed leaves only its surviving a power cut
  // unsure, so the write still stands.
  try {
    flushFolder(parent);
  } catch {
    // Nothing to undo.
  }
}

/**
 * Opens a new file `name` in the last of `folders`, for its owner alone, to be written a part at a
 * time: `confirmNewFile` before each. Refused when anything has the name.
 */
export function openNewFile(folders: readonly Folder[], name: string): number {
  const fd = openSync(
    join(lastOf(folders).path, name),
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    confirmNewFile(folders, name, fd);
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  return fd;
}

/** Throws unless the open file is still the plain file `name` there, with no other name. */
export function confirmNewFile(folders: readonly Folder[], name: string, fd: number): void {
  confirm(folders);
  const opened = fstatSync(fd, { bigint: true });
  if (opened.nlink !== 1n || !same(opened, idAt(join(lastOf(folders).path, name)))) {
    throw new BotError("invalid", "the file changed");
  }
}

/** Writes a new file in a folder only this code knows yet, flushed. */
export function writeNewFile(folder: string, name: string, data: string | Uint8Array): void {
  const fd = openSync(
    join(folder, name),
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o666,
  );
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Does `steps` one in each turn of the event loop, so other work goes on between them. */
export async function inTurns<T>(steps: Generator<void, T>): Promise<T> {
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

export const hashText = (text: string | Uint8Array): string =>
  createHash("sha256").update(text).digest("hex");
