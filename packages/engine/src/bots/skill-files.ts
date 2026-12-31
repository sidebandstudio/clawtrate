// A whole skill, as every file in its folder: what the engine compares to know that a skill changed,
// and what Undo of a changed skill puts back. Read only: the listing is `lstat`s of real folders seen
// one below the other (`files.ts`), and a file's bytes are read only once the whole skill is known to
// be within the limits.
//
// A skill past the limits is known by its listing alone (`listed`): each file's path, id, size, the
// time its bytes last changed and who may run it, never its bytes. That misses a change that keeps a
// file's id, size and time, and one past the first `SKILL_LISTED_MAX` entries, the top folders
// first. It takes a file written again with the same bytes for a changed one. It never takes a skill
// nothing wrote to for a changed one: the time a file's name, links or labels last changed, which a
// look at it from another program can move, is left out.
//
// A link, a file with another name elsewhere (a hard link), a pipe, or a file with a name Windows
// takes for a device or too long to write again is never opened. It counts as what its own entry
// says (`isOther`), so a change to it is seen, but nothing can put it back. What is in a folder that
// can't be read is not seen.
import { constants, type Stats } from "node:fs";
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
  seeFolder,
  type Folder,
} from "./files.ts";
import { BOT_COPY_DEPTH_MAX, BOT_COPY_FILES_MAX, SKILL_MAX_BYTES } from "./index.ts";
import { listUpTo } from "./skills.ts";

/**
 * What a program or the system leaves in a folder by itself and makes again from the other files, by
 * the name of the file or folder. A person never writes one, so it is no change to a skill, and Undo
 * leaves it where it is. Installed packages and `.git` are not here: no other file brings them back.
 */
export const LEFTOVERS = new Set([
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

/** The `sum` of the skill's `SKILL.md`, by its entry when it can't be read. */
export function mainSum(skill: readonly Folder[]): string {
  const entry = entryAt(join(skill.at(-1)!.path, "SKILL.md"));
  if (entry === undefined) throw new BotError("changed", "the skill changed while it was read");
  try {
    return sumOf(readSteadyBytes(skill, "SKILL.md", SKILL_MAX_BYTES)!, entry.mode);
  } catch {
    return `other:${listedAs(entry)}`;
  }
}

/** Whether what was read is no plain file the engine opens. */
export const isOther = (file: SkillFile): boolean => file.sum.startsWith("other:");

/** One hash of a whole skill, from the path and `sum` of each of its files. */
export const skillHash = (sums: Iterable<readonly [path: string, sum: string]>): string =>
  hashText(JSON.stringify([...sums].sort(([a], [b]) => (a < b ? -1 : 1))));

/** A skill is listed up to this many files and folders, the top folders first. */
export const SKILL_LISTED_MAX = 5_000;
/** A folder is listed up to this many names past the limit, for those that don't count. */
const SPARE_NAMES = 32;

/** How much more is listed and read of a bot's skills, all together. */
export interface Room {
  listed: number;
  files: number;
  bytes: number;
}

/**
 * Why a skill's files are not known whole: it is past a limit (`large`), or something in it could not
 * be followed or read (`other`).
 */
export type NotWhole = "large" | "other";

/**
 * A skill as seen: a hash of its listing, none when there was no room to list it; whether every file
 * and folder in it is in that listing; and its files when they are known whole.
 */
export interface SeenFiles {
  listed: string | null;
  listedAll: boolean;
  whole: SkillFiles | NotWhole;
}

/** An entry as its listing says it, no bytes read. */
const listedAs = ({ ino, size, mtimeMs, mode }: Stats): string =>
  `${ino}:${size}:${mtimeMs}:${mode & RUNS}`;

/**
 * Every file of the skill whose folder is the last of `skill`, each handed to `read` with its bytes.
 * Past `BOT_COPY_FILES_MAX` files and folders, `SKILL_MAX_BYTES` in all, `BOT_COPY_DEPTH_MAX`
 * folders deep or what is left in `room`, which it takes from, no file is read and only its listing
 * is known. `times` as many files and bytes are read for an Undo cut short, which leaves files of
 * both ends of a turn. Fails when it changed while it was listed.
 */
export function readSkillFiles(
  skill: readonly Folder[],
  room: Room = { listed: Infinity, files: Infinity, bytes: Infinity },
  read: (path: string, bytes: Uint8Array) => void = () => {},
  times = 1,
): SeenFiles {
  const files = new Map<string, SkillFile>();
  const folders = new Set<string>();
  const rows: [path: string, listed: string][] = [];
  const plain: { at: readonly Folder[]; name: string; path: string; size: number }[] = [];
  const maxFiles = Math.min(BOT_COPY_FILES_MAX * times, room.files);
  const maxBytes = Math.min(SKILL_MAX_BYTES * times, room.bytes);
  let bytes = 0;
  let [large, blind, cut] = [false, false, false];
  /** Lists one folder; false once the skill's limit is reached. */
  const list = (at: readonly Folder[], below: string): boolean => {
    const folder = at.at(-1)!.path;
    const most = SKILL_LISTED_MAX + SPARE_NAMES;
    let names: string[];
    try {
      names = listUpTo(folder, most);
    } catch {
      confirmFolders(at);
      blind = true; // There, and it can't be read: the skill is known by the rest of its listing.
      return true;
    }
    confirmFolders(at);
    for (const name of names.sort()) {
      if (LEFTOVERS.has(name) || isUnfinishedName(name)) continue;
      if (rows.length === SKILL_LISTED_MAX) return false;
      if (room.listed === 0) return false;
      room.listed -= 1;
      const path = below + name;
      let entry: Stats | undefined;
      try {
        entry = entryAt(join(folder, name));
      } catch {
        blind = true; // Its folder gives names and nothing more.
        continue;
      }
      if (entry === undefined) throw new BotError("changed", "the skill changed while it was read");
      const { dev, ino, size, mode } = entry;
      const writable = !isDeviceName(name) && Buffer.byteLength(name) <= PLAIN_NAME_MAX_BYTES;
      if (entry.isDirectory()) {
        rows.push([`${path}/`, ""]);
        folders.add(path);
        // One the engine could not make again is not looked into.
        if (writable) {
          const child = seeFolder(join(folder, name));
          if (!child || child.dev !== dev || child.ino !== ino)
            throw new BotError("changed", "the skill changed while it was read");
          next.push([[...at, child], `${path}/`]);
        } else blind = true;
      } else {
        rows.push([path, listedAs(entry)]);
        const opens = writable && entry.isFile() && entry.nlink === 1;
        if (opens) {
          bytes += size;
          plain.push({ at, name, path, size });
        }
        files.set(path, { sum: opens ? "" : `other:${listedAs(entry)}`, mode: mode & 0o777 });
      }
    }
    return names.length < most;
  };
  // The folders of one depth before those below them.
  let next: [at: readonly Folder[], below: string][] = [[skill, ""]];
  for (let depth = 0; next.length > 0; depth++) {
    const now = next;
    next = [];
    large ||= depth > BOT_COPY_DEPTH_MAX;
    if (!now.every(([at, below]) => list(at, below))) {
      large = cut = true;
      break;
    }
  }
  large ||= rows.length > maxFiles || bytes > maxBytes;
  if (cut && room.listed === 0) return { listed: null, listedAll: false, whole: "large" };
  const seen = { listed: skillHash(rows), listedAll: !cut && !blind };
  if (large || blind) return { ...seen, whole: large ? "large" : "other" };
  try {
    for (const { at, name, path, size } of plain) {
      const file = files.get(path)!;
      const data = readSteadyBytes(at, name, size);
      if (data === undefined) return { ...seen, whole: "other" };
      file.sum = sumOf(data, file.mode);
      read(path, data);
    }
  } catch {
    return { ...seen, whole: "other" }; // One that can't be read, or that changed as it was.
  }
  room.files -= rows.length;
  room.bytes -= bytes;
  return { ...seen, whole: { files, folders } };
}
