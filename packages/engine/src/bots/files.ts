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
// The Windows Files readers also hold the folder chain and the file through the read. For
// operations that only check names, Node has no calls relative to an open folder (openat and
// the like). A link put in place of a folder and taken out again
// between two checks, with the same folder put back, is not seen: in that window a read can
// return a file from outside (only if the link is in place both at the open and at the check
// after it), and a make or a rename can land outside, where an empty folder or file may be left.
// A write held to a hash is checked just before its rename; the agent can still write the file
// between that check and the rename, which only a lock the agent also honours would close.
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
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmdirSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { holdPath } from "./hold-windows.ts";
import type { BotErrorCode } from "../wire/frames.ts";

export type { BotErrorCode };

/** A refusal's sentence as a BotError's message, which `sentence` in `record.ts` turns back into it. */
export const asMessage = (sentence: string): string =>
  `${sentence.charAt(0).toLowerCase()}${sentence.slice(1, -1)}`;

export class BotError extends Error {
  readonly code: BotErrorCode;

  constructor(code: BotErrorCode, message: string) {
    super(message);
    this.name = "BotError";
    this.code = code;
  }
}

export const codeOf = (error: unknown): unknown => (error as { code?: unknown }).code;

const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
/** Whether Windows takes this name for a device, with or without an extension. */
export const isDeviceName = (name: string): boolean => DEVICE_NAME.test(name);

/** A plain name for a part of a path below a bot's own folders, such as a skill's. */
export const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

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
  dev: bigint;
  ino: bigint;
}

const same = (seen: { dev: bigint; ino: bigint }, entry: BigIntStats | undefined): boolean =>
  entry !== undefined && entry.dev === seen.dev && entry.ino === seen.ino;

const lastOf = (folders: readonly Folder[]): Folder => folders[folders.length - 1] as Folder;

/** The real folder at `path`, or undefined when nothing is there. A link or a file is refused. */
export function seeFolder(path: string): Folder | undefined {
  const entry = idAt(path);
  if (entry === undefined) return undefined;
  if (!entry.isDirectory()) throw new BotError("invalid", "a folder in the way is not a folder");
  return { path, dev: entry.dev, ino: entry.ino };
}

/** Throws unless every folder is still the real folder first seen at its path. */
function confirm(folders: readonly Folder[]): void {
  for (const folder of folders) {
    const entry = idAt(folder.path);
    if (!entry?.isDirectory() || !same(folder, entry)) {
      throw new BotError("invalid", "a folder changed while it was in use");
    }
  }
}

/** Throws unless every folder is still the real folder first seen at its path. */
export const confirmFolders = (folders: readonly Folder[]): void => confirm(folders);

const randomName = (name: string): string => `.${name}.${randomUUID()}.tmp`;

/** Removes what this code made at its random name, only while that entry is still the one made. */
function removeIfMade(path: string, made: BigIntStats | undefined, remove: (path: string) => void) {
  try {
    if (made !== undefined && same(made, idAt(path))) remove(path);
  } catch {
    // The failure that brought us here is the one to report.
  }
}

/** Flushes a folder's list of names, so a rename into it survives a power cut. */
export function flushFolder(path: string): void {
  if (process.platform === "win32") return;
  const fd = openSync(path, constants.O_RDONLY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * The folders from `base` down through `names`, each a real folder. A missing one is made when
 * `make` is set (under a random name, checked, then renamed into place); otherwise the walk stops
 * and returns undefined. `base` is a path, or a folder as first seen, which must still be the
 * real folder at its path.
 */
export function walk(
  base: string | Folder,
  names: readonly string[],
  make: boolean,
): Folder[] | undefined {
  const top = typeof base === "string" ? seeFolder(base) : base;
  if (top === undefined) throw new BotError("not-found", "no such bot");
  const folders = [top];
  if (typeof base !== "string") confirm(folders);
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
    return folder;
  } catch (error) {
    removeIfMade(temp, made, rmdirSync);
    throw error;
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
 */
function withPlainFile<T>(
  folders: readonly Folder[],
  name: string,
  use: (fd: number, opened: BigIntStats) => T,
  hold = false,
): T | undefined {
  const path = join(lastOf(folders).path, name);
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
    throw error;
  }
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n) throw new BotError("invalid", "not a plain file");
    if (held && !same(held, opened)) throw new BotError("invalid", "the file changed");
    confirm(folders);
    if (!same(opened, idAt(path))) throw new BotError("invalid", "the file changed");
    return use(fd, opened);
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
 * As `readBytes`, all of the file, and checked once more after the read: when its size or the time
 * it last changed moved while it was read, the read fails as changed rather than give a file half
 * old and half new.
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
    if (after.size !== opened.size || after.mtimeNs !== opened.mtimeNs) {
      throw new BotError("changed", "the file changed while it was read");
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

export interface FilePiece {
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
      return {
        size,
        changedAt: Number(opened.mtimeMs),
        head: readAt(fd, 0, Math.min(HEAD_BYTES, size)),
        bytes: size > max ? undefined : readAt(fd, from, Math.min(length, size - from)),
      };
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
 * renamed over it, then the folder flushed. `beforeRename` runs just before the rename and can
 * refuse by throwing. Something there that is not a plain file is refused.
 */
export function writeFile(
  folders: readonly Folder[],
  name: string,
  data: string | Uint8Array,
  beforeRename?: () => void,
): void {
  const parent = lastOf(folders).path;
  const target = join(parent, name);
  const entry = entryAt(target);
  if (entry !== undefined && !entry.isFile()) throw new BotError("invalid", "not a plain file");
  const temp = join(parent, randomName(name));
  let made: BigIntStats | undefined;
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
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    beforeRename?.();
    confirm(folders);
    try {
      renameSync(temp, target);
    } catch (error) {
      // A rename that found no file at the random name went through a folder that changed.
      confirm(folders);
      throw error;
    }
    confirm(folders);
  } catch (error) {
    removeIfMade(temp, made, unlinkSync);
    throw error;
  }
  flushFolder(parent);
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

export const hashText = (text: string | Uint8Array): string =>
  createHash("sha256").update(text).digest("hex");
