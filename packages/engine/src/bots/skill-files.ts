// A whole skill, as every file in its folder: what the engine compares to know that a skill changed,
// and what Undo of a changed skill puts back. Read only: the listing is `lstat`s of real folders seen
// one below the other (`files.ts`), and a file's bytes are read only once the whole skill is known to
// be within the limits, so one too large costs its listing and no more.
//
// A link, a file with another name elsewhere (a hard link), a pipe, or a file with a name Windows
// takes for a device or too long to write again is never opened. It counts as what its own entry
// says (`isOther`), so a change to it is seen, but nothing can put it back.
import { constants } from "node:fs";
import { join } from "node:path";
import {
  BotError,
  confirmFolders,
  entryAt,
  hashText,
  isDeviceName,
  isUnfinishedName,
  PLAIN_NAME_MAX_BYTES,
  readSteadyBytes,
  type Folder,
} from "./files.ts";
import { BOT_COPY_DEPTH_MAX, BOT_COPY_FILES_MAX, SKILL_MAX_BYTES } from "./index.ts";
import { listUpTo } from "./skills.ts";

/**
 * What a program or the system leaves in a folder by itself and makes again from the other files, by
 * the name of the file or folder. A person never writes one, so it is no change to a skill, and Undo
 * leaves it where it is. Installed packages and `.git` are not here: no other file brings them back.
 */
const LEFTOVERS = new Set([
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".DS_Store",
  "Thumbs.db",
]);

/** A file of a skill as read. */
export interface SkillFile {
  /** What it is: its bytes' hash and whether it runs, or for `isOther` what its entry says. */
  sum: string;
  /** Its permission bits. */
  mode: number;
}

/** A skill's files and the folders below its own, each by its path from there, `/` between parts. */
export interface SkillFiles {
  files: Map<string, SkillFile>;
  folders: Set<string>;
}

const RUNS = constants.S_IXUSR | constants.S_IXGRP | constants.S_IXOTH;

/** A file as compared: the bytes, and who may run it. Other permission bits are no change. */
export const sumOf = (bytes: Uint8Array, mode: number): string =>
  `${(mode & RUNS).toString(8)}:${hashText(bytes)}`;

/** Whether what was read is no plain file the engine opens. */
export const isOther = (file: SkillFile): boolean => file.sum.startsWith("other:");

/** One hash of a whole skill, from the path and `sum` of each of its files. */
export const skillHash = (sums: Iterable<readonly [path: string, sum: string]>): string =>
  hashText(JSON.stringify([...sums].sort(([a], [b]) => (a < b ? -1 : 1))));

const tooLarge = () => new BotError("too-large", "the skill is too large to follow");

/** A folder is listed up to this many names past the limit, for those that don't count. */
const SPARE_NAMES = 32;

/** How much more is read of a bot's skills, all together. */
export interface Room {
  files: number;
  bytes: number;
}

/**
 * Every file of the skill whose folder is the last of `skill`, each handed to `read` with its bytes.
 * Fails, having read nothing, for a skill past `BOT_COPY_FILES_MAX` files and folders,
 * `SKILL_MAX_BYTES` in all, `BOT_COPY_DEPTH_MAX` folders deep, or `room`, which it takes from; and
 * as changed when it changed while it was read.
 */
export function readSkillFiles(
  skill: readonly Folder[],
  room: Room = { files: Infinity, bytes: Infinity },
  read: (path: string, bytes: Uint8Array) => void = () => {},
): SkillFiles {
  const files = new Map<string, SkillFile>();
  const folders = new Set<string>();
  const plain: { at: readonly Folder[]; name: string; path: string; size: number }[] = [];
  const maxFiles = Math.min(BOT_COPY_FILES_MAX, room.files);
  const maxBytes = Math.min(SKILL_MAX_BYTES, room.bytes);
  let count = 0;
  let bytes = 0;
  const list = (at: readonly Folder[], below: string, depth: number): void => {
    if (depth > BOT_COPY_DEPTH_MAX) throw tooLarge();
    const folder = at.at(-1)!.path;
    const names = listUpTo(folder, maxFiles + SPARE_NAMES);
    confirmFolders(at);
    if (names.length === maxFiles + SPARE_NAMES) throw tooLarge();
    for (const name of names.sort()) {
      if (LEFTOVERS.has(name) || isUnfinishedName(name)) continue;
      count += 1;
      if (count > maxFiles) throw tooLarge();
      const path = below + name;
      const entry = entryAt(join(folder, name));
      if (entry === undefined) throw new BotError("changed", "the skill changed while it was read");
      const { dev, ino, size, mode } = entry;
      const writable = !isDeviceName(name) && Buffer.byteLength(name) <= PLAIN_NAME_MAX_BYTES;
      if (entry.isDirectory()) {
        // What is in a folder the engine could not make again is not known, so neither is the skill.
        if (!writable) throw new BotError("invalid", "a folder's name can't be written");
        folders.add(path);
        list([...at, { path: join(folder, name), dev, ino }], `${path}/`, depth + 1);
      } else if (writable && entry.isFile() && entry.nlink === 1) {
        bytes += size;
        if (bytes > maxBytes) throw tooLarge();
        files.set(path, { sum: "", mode: mode & 0o777 });
        plain.push({ at, name, path, size });
      } else {
        const sum = `other:${ino}:${size}:${entry.mtimeMs}:${entry.ctimeMs}`;
        files.set(path, { sum, mode: mode & 0o777 });
      }
    }
  };
  list(skill, "", 0);
  for (const { at, name, path, size } of plain) {
    const file = files.get(path)!;
    const data = readSteadyBytes(at, name, size);
    if (data === undefined) throw new BotError("changed", "the skill changed while it was read");
    file.sum = sumOf(data, file.mode);
    read(path, data);
  }
  room.files -= count;
  room.bytes -= bytes;
  return { files, folders };
}
