// Where a folder deleted for good goes: the person's Trash, where the system has one the engine
// can move it into with one rename, else nowhere: it is deleted. A bot's folder can hold the
// person's own files, so it is kept there as long as they keep it.
import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { codeOf } from "./files.ts";

/**
 * The person's Trash as their system has it: the engine's real start names this computer's,
 * a test a temporary folder of its own.
 */
export interface TrashPlace {
  platform: NodeJS.Platform;
  /** The person's home folder: macOS's Trash is its `.Trash`. */
  home: string;
  /** Its `XDG_DATA_HOME`, where a Linux Trash is when it is set to a full path. */
  env: Readonly<Record<string, string | undefined>>;
}

/** Where a folder went: into the Trash, or deleted. */
export type FolderGone = "trash" | "deleted";

/** How many names a folder may take in the Trash: its own, then `‹name› 2` and on, as Finder. */
export const TRASH_NAME_TRIES = 100;

const trashNames = function* (name: string): Generator<string> {
  yield name;
  for (let n = 2; n <= TRASH_NAME_TRIES; n += 1) yield `${name} ${n}`;
  // Every number taken: one last name with the time, so a full Trash still keeps the folder.
  yield `${name} ${Date.now()}`;
};

/** A real folder, never a link to one. */
const isFolder = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Something is there. A look the system refuses says nothing, and the rename is tried. */
const taken = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * A rename refused only because its name was taken: the next name is tried. `ENOTDIR` and
 * `EISDIR` are a file of that name, which a Trash the engine may not look into (macOS without Full
 * Disk Access) hides from the look before the rename.
 */
const nameTaken = (error: unknown): boolean => {
  const code = codeOf(error);
  return code === "EEXIST" || code === "ENOTEMPTY" || code === "ENOTDIR" || code === "EISDIR";
};

/** Into `~/.Trash` with one rename. False when there is none or the rename fails. */
function toMacTrash(path: string, name: string, place: TrashPlace): boolean {
  const trash = join(place.home, ".Trash");
  if (!isFolder(trash)) return false;
  for (const each of trashNames(name)) {
    const to = join(trash, each);
    if (taken(to)) continue;
    try {
      renameSync(path, to);
      return true;
    } catch (error) {
      if (!nameTaken(error)) return false;
    }
  }
  return false;
}

/** The freedesktop Trash's folder: `$XDG_DATA_HOME/Trash`, by default `~/.local/share/Trash`. */
export function freedesktopTrash(place: TrashPlace): string {
  const data = place.env.XDG_DATA_HOME;
  return join(
    data !== undefined && isAbsolute(data) ? data : join(place.home, ".local", "share"),
    "Trash",
  );
}

const two = (n: number): string => String(n).padStart(2, "0");

/** Local time as a `.trashinfo` has it: `YYYY-MM-DDThh:mm:ss`. */
export const trashInfoDate = (at: Date): string =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}` +
  `T${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;

/**
 * Into the freedesktop Trash, only where its `files/` and `info/` already are: a new
 * `info/‹name›.trashinfo`, then the folder renamed to `files/‹name›`. A rename that fails takes
 * its `.trashinfo` back. False when nothing was moved.
 */
function toFreedesktopTrash(path: string, name: string, place: TrashPlace, at: Date): boolean {
  const trash = freedesktopTrash(place);
  const files = join(trash, "files");
  const info = join(trash, "info");
  if (!isFolder(files) || !isFolder(info)) return false;
  let text: string;
  try {
    // Each part of the full path percent-encoded, its slashes kept.
    const full = resolve(path).split("/").map(encodeURIComponent).join("/");
    text = `[Trash Info]\nPath=${full}\nDeletionDate=${trashInfoDate(at)}\n`;
  } catch {
    return false;
  }
  for (const each of trashNames(name)) {
    if (taken(join(files, each))) continue;
    const infoFile = join(info, `${each}.trashinfo`);
    let fd: number;
    try {
      fd = openSync(infoFile, "wx", 0o600);
    } catch (error) {
      if (codeOf(error) === "EEXIST") continue;
      return false;
    }
    try {
      try {
        writeFileSync(fd, text);
      } finally {
        closeSync(fd);
      }
      renameSync(path, join(files, each));
      return true;
    } catch (error) {
      rmSync(infoFile, { force: true });
      if (!nameTaken(error)) return false;
    }
  }
  return false;
}

/** Whether there is a Trash a folder can go into. Its move there can still fail. */
export const hasTrash = (place: TrashPlace | undefined): boolean =>
  place?.platform === "darwin"
    ? isFolder(join(place.home, ".Trash"))
    : place?.platform === "linux" &&
      ["files", "info"].every((each) => isFolder(join(freedesktopTrash(place), each)));

/**
 * Moves the folder at `path` to the person's Trash in `place`, under `name` (the folder's own by
 * default) or that name and a number when it is taken; where there is no Trash, or the move
 * fails, deletes it. Says which. A folder is moved whole or not at all.
 */
export function trashFolder(
  path: string,
  options: { place?: TrashPlace; name?: string; at?: Date; settingsLast?: boolean } = {},
): FolderGone {
  const { place, name = basename(path), at = new Date() } = options;
  const moved =
    place?.platform === "darwin"
      ? toMacTrash(path, name, place)
      : place?.platform === "linux"
        ? toFreedesktopTrash(path, name, place, at)
        : false;
  if (moved) return "trash";
  if (options.settingsLast) {
    // Without a folder birth time, a later try still needs the settings to prove ownership.
    for (const entry of readdirSync(path)) {
      if (entry !== "bot.json") rmSync(join(path, entry), { recursive: true });
    }
    unlinkSync(join(path, "bot.json"));
    rmdirSync(path);
  } else rmSync(path, { recursive: true });
  return "deleted";
}
