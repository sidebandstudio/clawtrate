// A look at what a bot goes by in its own folder, to tell later what changed of it (`changes.ts`):
// its job, its memory, its skills, the files it was given, every place an agent's program loads from
// the folder it works in (`LOADED_FILES`, `LOADED_FOLDERS`), the scripts its settings there run, and
// the instructions in the folders further down (`LOADED_BELOW`). Read only, and no text is kept: a
// file is told apart by a hash of its bytes, a large one by its size and time, and a link by where
// it leads, never followed.
import { opendirSync, readlinkSync, type Dirent, type Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  LOADED_BELOW,
  LOADED_FILES,
  LOADED_FOLDERS,
  loadedAs,
  runsFrom,
  wordsRun,
  writtenByProgram,
} from "@clawtrate/agents";
import type { ChangedPart } from "../wire/frames.ts";
import {
  codeOf,
  entryAt,
  folderSeen,
  hashText,
  idAt,
  isUnfinishedName,
  readSteadyBytes,
  type Folder,
} from "./files.ts";
import { BOT_COPY_MAX_BYTES, CLAUDE_MD } from "./index.ts";
import { LEFTOVERS, SKILL_LISTED_MAX, sumOf } from "./skill-files.ts";
import { isEngineSkillEntry, listUpTo, SKILL_PLACES } from "./skills.ts";

/** A file's state, and what tells whether it is as it was when only one of two looks could read it. */
interface FileState {
  state: string;
  /** Its size and times; absent for a link, or a file that couldn't be looked up. */
  seen?: string;
  /** It couldn't be read, so its state isn't that of its bytes. */
  unread?: true;
  /** What is at or below this path couldn't be looked at, so nothing is known of it. */
  hidden?: true;
}

/** A file in a look: its part, by its key, and its state. */
export interface OwnFile extends FileState {
  part: string;
}

/** What one look found. */
export interface OwnFiles {
  /** Each file, by path. */
  files: ReadonlyMap<string, OwnFile>;
  /** Where the look ended as the folder holds too much: nothing at or below these was seen whole. */
  unseen: readonly string[];
  /** Places that couldn't be looked at, and are here as an earlier look knew them (`changes.ts`). */
  filled?: readonly string[];
}

/** The state of a folder, or of a place that couldn't be looked at, which counts as none (`stateOf`). */
const FOLDER = "folder";
/** The state of what is there and is neither a link nor a file that could be looked up. */
export const UNREAD = "unread";
/** The state of a `CLAUDE.md` that is as the engine wrote it, which counts as none (`stateOf`). */
const ENGINES = "engine";
/** A file over this many bytes is told apart by its size and the time it last changed. */
const READ_MAX_BYTES = 1024 * 1024;
/** How far a file that `CLAUDE.md` pulls in may pull in others: as Claude Code goes. */
const PULL_DEPTH = 4;
/** The files whose `@` lines pull others in. */
const PULLS = ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md"];

export const keyOf = ({ what, name }: ChangedPart): string => `${what}\n${name ?? ""}`;
export const partOf = (key: string): ChangedPart => {
  const at = key.indexOf("\n");
  const name = key.slice(at + 1);
  return { what: key.slice(0, at) as ChangedPart["what"], ...(name !== "" && { name }) };
};

/**
 * Where a look goes, in this order, so a large folder never hides what is small: the single files,
 * what the bot remembers and was given, what `CLAUDE.md` pulls in, then its program's folders and,
 * last, its skills.
 */
const PLACES = [
  ...LOADED_FILES,
  "SOUL.md",
  "IDENTITY.md",
  "MEMORY.md",
  "USER.md",
  "memory",
  "references",
];
const LAST_PLACES = [...LOADED_FOLDERS, "skills"];
const LOADED_BY_PROGRAM = new Set([...LOADED_FILES, ...LOADED_FOLDERS]);
/** Before the path of a pulled-in file, which is no place of its own. */
const PULLED = "@";
/** Before that of a script the settings run, and before that of instructions further down. */
const RUN = "!";
export const BELOW = "+";
/** What bounds the look for those scripts: the words of settings, and the bytes they are in. */
const RUN_WORDS_MAX = 1_000;
const RUN_TEXT_MAX = 1024 * 1024;
/** A script by its name: one with a known ending, or none. Any other file counts if it can be run. */
const SCRIPT =
  /^[^.]+$|\.(?:sh|bash|zsh|fish|[cm]?[jt]sx?|py|rb|pl|php|lua|ps1|cmd|bat|applescript)$/i;
/** What bounds the look for instructions further down, which is not for the folders told of above. */
const BELOW_DEPTH = 4;
const BELOW_MAX = 2_000;
const NOT_BELOW = new Set([...PLACES, ...LAST_PLACES, "archive"]);

/** The state of a file over `READ_MAX_BYTES`, or of one that couldn't be read. */
const unreadState = ({ size, mtimeMs }: Stats): string => `${size}:${mtimeMs}`;
const seenOf = ({ size, mtimeMs, ctimeMs }: Stats): string => `${size}:${mtimeMs}:${ctimeMs}`;

/**
 * What a file's state counts as; undefined for none, and for one that holds the engine's own text.
 * Of one that couldn't be read all that was seen counts, as a change can leave its size and time.
 */
export const stateOf = (file: OwnFile | undefined): string | undefined => {
  if (file === undefined || file.state === ENGINES || file.state === FOLDER) return undefined;
  return (file.unread && file.seen) || file.state;
};

/**
 * Whether a file is as it was, though only one of the looks could read it. Its bytes can't tell, but
 * its size and times can. Who may run it is in them, as a change of that moves the last one.
 */
export const sameUnread = (was: OwnFile, now: OwnFile): boolean =>
  was.unread !== now.unread && was.seen !== undefined && was.seen === now.seen;

/** Why a path is none, rather than one that can't be looked at now: no file could be there. */
const NO_PATH = new Set(["ENOENT", "ENOTDIR", "ENAMETOOLONG", "EINVAL", "ELOOP"]);
const isNoPath = (error: unknown): boolean =>
  NO_PATH.has(String(codeOf(error))) || codeOf(error) === "ERR_INVALID_ARG_VALUE";

/** What a look goes through, as a later one is told apart from it: the number goes up with how it does. */
export const LOOKED_AT = hashText(
  JSON.stringify([3, PLACES, LAST_PLACES, PULLS, LOADED_BELOW, BELOW_DEPTH, BELOW_MAX]),
);

/** The part a path in the bot's folder is of; none for one that is no part of what it goes by. */
function partAt(path: string): ChangedPart | undefined {
  if (path === "SOUL.md" || path === "IDENTITY.md") return { what: "job" };
  if (path === "MEMORY.md" || path === "USER.md" || /^memory\/.*\.md$/.test(path))
    return { what: "memory" };
  const [top, second, third] = path.split("/");
  if (top === "references")
    return second === undefined || third !== undefined ? undefined : { what: "file", name: second };
  // Its folders are asked for only where a link stands in the place of one.
  if (top === "skills" && second !== undefined) return { what: "skill", name: second };
  if (path === "skills" || path === "memory") return { what: "instructions" };
  return loadedAs(path);
}

/**
 * The bot's own files as they are now. One that can't be read never ends the look. It holds up the
 * engine, so it goes through at most `SKILL_LISTED_MAX` files and folders and reads at most
 * `BOT_COPY_MAX_BYTES`, and ends at the first thing that is more. The folders further down have a
 * bound of their own (`BELOW_MAX`), as they are where the bot works.
 */
export function ownFiles(root: string, botId: string): OwnFiles {
  const home = join(root, botId);
  const top = foldersTo([], [home])!;
  const files = new Map<string, OwnFile>();
  const unseen: string[] = [];
  const left = { entries: SKILL_LISTED_MAX, bytes: BOT_COPY_MAX_BYTES };
  let full = false;
  const run = new Set<string>();
  let runText = 0;
  /** Takes from what the look has left; false from the first time it isn't enough. */
  const takes = (entries: number, bytes: number): boolean => {
    full ||= entries > left.entries || bytes > left.bytes;
    if (full) return false;
    left.entries -= entries;
    left.bytes -= bytes;
    return true;
  };

  /** Looks at the entry `name` in the last of `at`, and at all below it. */
  const look = (at: readonly Folder[], name: string, below: string): void => {
    const path = below === "" ? name : `${below}/${name}`;
    // A task's own notes are that task's alone.
    if (path === "memory/tasks" || writtenByProgram(path)) return;
    if (LEFTOVERS.has(name) || isUnfinishedName(name)) return;
    const place = SKILL_PLACES.find((each) => each.join("/") === below);
    const isEngines = () => place && isEngineSkillEntry(at.at(-1)!.path, place, name);
    if (isEngines()) return;
    const file = join(at.at(-1)!.path, name);
    const part = partAt(path);
    // A folder that is none of the parts counts as the instructions, as anything not told apart does.
    const folder = (more: Partial<FileState>) =>
      void files.set(path, {
        part: keyOf(part ?? { what: "instructions" }),
        state: FOLDER,
        ...more,
      });
    let found: FileState = { state: UNREAD };
    let entry: ReturnType<typeof idAt>;
    try {
      entry = idAt(file);
    } catch {
      return folder({ hidden: true });
    }
    if (entry === undefined) return;
    if (!takes(1, 0)) return void unseen.push(path);
    let names: string[] | undefined;
    if (entry.isDirectory())
      try {
        names = listUpTo(file, left.entries + 1).sort();
      } catch {
        // It can't be opened now.
      }
    // On Windows a link of the engine's is a folder first, so what was one may be the link by now.
    if (isEngines()) return;
    if (entry.isDirectory()) {
      const seen = `${entry.mtimeNs}:${entry.ctimeNs}`;
      if (names === undefined) return folder({ seen, hidden: true });
      // Which names a cut list holds is chance, so none of them is looked at.
      if (names.length > left.entries) {
        takes(names.length, 0);
        return void unseen.push(path);
      }
      folder({ seen });
      const inside = [...at, folderSeen(file, entry)];
      for (const each of names) look(inside, each, path);
      return;
    }
    try {
      // Keep the saved fractional timestamp even when the file's bytes cannot be read.
      if (part && !entry.isSymbolicLink()) {
        const stats = entryAt(file);
        if (stats) {
          const large = entry.size > READ_MAX_BYTES;
          found = {
            state: unreadState(stats),
            seen: seenOf(stats),
            ...(!large && { unread: true }),
          };
        }
      }
      if (entry.isSymbolicLink()) found = { state: `link:${readlinkSync(file)}` };
      else if (part && entry.isFile() && entry.size <= READ_MAX_BYTES) {
        if (!takes(0, Number(entry.size))) return void unseen.push(path);
        const bytes = readSteadyBytes(at, name, READ_MAX_BYTES)!;
        const engines = path === "CLAUDE.md" && Buffer.from(bytes).toString() === CLAUDE_MD;
        found = {
          state: engines ? ENGINES : sumOf(bytes, Number(entry.mode)),
          ...(found.seen && { seen: found.seen }),
        };
        // Each word where the program that loads the file looks for it.
        if (part.what === "allowed" && (runText += bytes.length) <= RUN_TEXT_MAX)
          for (const word of wordsRun(Buffer.from(bytes).toString()))
            if (run.add(resolve(home, runsFrom(path), word)).size > RUN_WORDS_MAX) break;
      }
    } catch {
      // It can't be read, or is being written now.
    }
    if (part !== undefined) files.set(path, { part: keyOf(part), ...found });
  };

  for (const name of PLACES) look(top, name, "");
  /** What is told by a place of these can't all be found now. */
  const hide = (place: string, what: ChangedPart["what"]) =>
    void files.set(place, { part: keyOf({ what }), state: FOLDER, hidden: true });
  const pulled = pulledIn(top, takes);
  for (const [path, found] of pulled.found)
    if (partAt(path) === undefined)
      files.set(`${PULLED}/${path}`, { part: keyOf({ what: "instructions" }), ...found });
  if (full) unseen.push(PULLED);
  if (!pulled.all) hide(PULLED, "instructions");
  for (const name of LAST_PLACES) look(top, name, "");

  /**
   * The state of the file at `path`, no place of its own; undefined for none, or no file. Of one
   * that can't be looked up now nothing is known, unless it is no path at all.
   */
  const stateAt = (path: string, counts: (mode: number) => boolean): FileState | undefined => {
    const names = path.split("/");
    const name = names.pop()!;
    let found: FileState | undefined;
    try {
      const folders = foldersTo(top, names);
      const file = folders && join(folders.at(-1)!.path, name);
      const entry = file === undefined ? undefined : entryAt(file);
      if (entry !== undefined) found = { state: UNREAD };
      if (entry?.isSymbolicLink()) return { state: `link:${readlinkSync(file!)}` };
      if (!entry?.isFile() || !counts(entry.mode)) return undefined;
      const seen = seenOf(entry);
      if (entry.size > READ_MAX_BYTES) return { state: unreadState(entry), seen };
      if (!takes(1, entry.size)) return undefined;
      found = { state: unreadState(entry), seen, unread: true };
      return { state: sumOf(readSteadyBytes(folders!, name, READ_MAX_BYTES)!, entry.mode), seen };
    } catch (error) {
      return found ?? (isNoPath(error) ? undefined : { state: FOLDER, hidden: true });
    }
  };
  // What a settings file runs is known only once it is read.
  const unreadSettings = [...files].some(
    ([path, { part, unread, hidden }]) =>
      (unread && partOf(part).what === "allowed") ||
      (hidden && LOADED_BY_PROGRAM.has(path.split("/")[0]!)),
  );
  if (unreadSettings) hide(RUN, "allowed");
  // Looked up only where they are told apart (`changedIn`).
  const runAll = runText <= RUN_TEXT_MAX && run.size <= RUN_WORDS_MAX;
  for (const named of runAll ? [...run].sort() : []) {
    const path = insideOf(home, named);
    if (path === undefined || partAt(path) !== undefined) continue;
    const found = stateAt(path, (mode) => SCRIPT.test(basename(path)) || (mode & 0o111) !== 0);
    // By a hash of its path: a word of a settings file is never kept, whatever it is.
    if (found !== undefined)
      files.set(`${RUN}/${hashText(path)}`, { part: keyOf({ what: "allowed" }), ...found });
  }
  if (full || !runAll) unseen.push(RUN);
  const below = instructionsBelow(home);
  for (const path of below.all ? below.paths : []) {
    const found = stateAt(path, () => true);
    if (found !== undefined)
      files.set(`${BELOW}/${path}`, { part: keyOf({ what: "instructions" }), ...found });
  }
  if (full || !below.all) unseen.push(BELOW);
  for (const path of below.hidden) hide(path === "" ? BELOW : `${BELOW}/${path}`, "instructions");
  return { files, unseen };
}

/** `path` from the folder `home`; undefined for one outside it, or the folder itself. */
function insideOf(home: string, path: string): string | undefined {
  const inside = relative(home, path);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) return undefined;
  return inside.split(sep).join("/");
}

/**
 * The paths of the instructions in the folders below `home`, the nearest first, and whether all was
 * gone through. What has to be opened counts twice, as that is what takes time. No link is followed.
 * `hidden`: the folders that couldn't be opened.
 */
function instructionsBelow(home: string): { paths: string[]; all: boolean; hidden: string[] } {
  const paths: string[] = [];
  const hidden: string[] = [];
  let left = BELOW_MAX;
  let level = [""];
  for (let depth = 0; depth <= BELOW_DEPTH; depth += 1) {
    const next: string[] = [];
    for (const at of level) {
      let names: Dirent[];
      try {
        names = entriesUpTo(join(home, at), left + 1);
      } catch (error) {
        if (!isNoPath(error)) hidden.push(at);
        continue;
      }
      if (names.length > left) return { paths, all: false, hidden };
      left -= names.length;
      for (const entry of names) {
        const path = at === "" ? entry.name : `${at}/${entry.name}`;
        if (!entry.isDirectory()) {
          if (at !== "" && LOADED_BELOW.includes(entry.name)) {
            paths.push(path);
            left -= 1;
          }
        } else if (
          !entry.name.startsWith(".") &&
          entry.name !== "node_modules" &&
          !NOT_BELOW.has(path)
        ) {
          next.push(path);
          left -= 1;
        }
      }
      if (left < 0) return { paths, all: false, hidden };
    }
    level = next.sort();
  }
  return { paths, all: true, hidden };
}

/** At most `max` entries of the folder at `path`, read one at a time and no more. */
function entriesUpTo(path: string, max: number): Dirent[] {
  const entries: Dirent[] = [];
  const folder = opendirSync(path);
  try {
    for (let entry = folder.readSync(); entry !== null; entry = folder.readSync()) {
      entries.push(entry);
      if (entries.length === max) break;
    }
  } finally {
    folder.closeSync();
  }
  return entries;
}

/** The real folders down through `names` from the last of `top`; none when one is missing or a link. */
function foldersTo(top: readonly Folder[], names: readonly string[]): Folder[] | undefined {
  const folders = [...top];
  for (const name of names) {
    const path = join(folders.at(-1)?.path ?? "", name);
    const entry = idAt(path);
    if (!entry?.isDirectory()) return undefined;
    folders.push(folderSeen(path, entry));
  }
  return folders;
}

/**
 * The state of each file of the bot's folder that its `CLAUDE.md` pulls in with an `@` line, and of
 * those they pull in, by path from the folder. Not one in code, as Claude Code reads none there, and
 * none outside. It ends where `takes` says there is no more to take. `all`: each of them could be
 * read, so no file that one names is missing.
 */
function pulledIn(
  top: readonly Folder[],
  takes: (entries: number, bytes: number) => boolean,
): { found: Map<string, FileState>; all: boolean } {
  const home = top[0]!.path;
  const found = new Map<string, FileState>();
  let all = true;
  const asked = new Set<string>();
  const follow = (path: string, depth: number): boolean => {
    asked.add(path);
    if (!takes(1, 0)) return false;
    const names = path.split("/");
    const name = names.pop()!;
    let text: string;
    try {
      const folders = foldersTo(top, names);
      const entry = folders && entryAt(join(folders.at(-1)!.path, name));
      if (!entry?.isFile()) return true;
      const seen = seenOf(entry);
      found.set(path, { state: unreadState(entry), seen });
      if (entry.size > READ_MAX_BYTES) return true; // Too large to be read as instructions.
      if (!takes(0, entry.size)) return false;
      found.set(path, { state: unreadState(entry), seen, unread: true });
      const bytes = readSteadyBytes(folders!, name, READ_MAX_BYTES)!;
      found.set(path, { state: sumOf(bytes, entry.mode), seen });
      text = Buffer.from(bytes).toString();
    } catch (error) {
      all &&= isNoPath(error);
      return true;
    }
    if (depth === 0) return true;
    const prose = text.replace(/^(```|~~~)[^]*?^\1/gm, "").replace(/`[^`\n]*`/g, "");
    for (const [, named] of prose.matchAll(/(?:^|\s)@((?:\\ |\S)+)/g)) {
      const next = insideOf(home, resolve(home, dirname(path), named!.replaceAll("\\ ", " ")));
      if (next === undefined) continue;
      if (!asked.has(next) && !follow(next, depth - 1)) return false;
    }
    return true;
  };
  for (const path of PULLS) if (!follow(path, PULL_DEPTH)) break;
  return { found, all };
}
