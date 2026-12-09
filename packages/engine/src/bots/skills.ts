// A bot's own skills where its agent's program looks for them. The bot's `skills/` folder is the
// one source: before a session opens, each skill there (a folder holding a `SKILL.md`) gets an
// entry in `.claude/skills/` and in `.agents/skills/`, a link to `../../skills/<name>`, or, where
// the system refuses to make a link, a copy holding the engine's mark. After a turn, a skill the
// agent made in one of those places as a folder of its own is moved into `skills/` and linked.
//
// Nothing outside the bot's folder is read or written, and nothing in `.claude/` or `.agents/` but
// the entries of the `skills/` folder in each. No link is followed: a link is read as a link, and
// every folder on the way is checked as `files.ts` checks one, with the same limits.
import { mkdirSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  BotError,
  codeOf,
  confirmFolders,
  entryAt,
  isDeviceName,
  PLAIN_NAME,
  randomName,
  readBytes,
  readFile,
  walk,
  writeNewFile,
  type Folder,
} from "./files.ts";

/** The two places, inside a bot's folder, where the agents' programs look for its skills. */
export const SKILL_PLACES = [
  [".claude", "skills"],
  [".agents", "skills"],
] as const;
/** The file inside a copy of a skill that marks it as the engine's, holding the copied skill's hash. */
export const SKILL_COPY_MARK = ".clawtrate-copy";
/** One skill the agent made is moved into `skills/` only up to this many bytes of files... */
export const SKILL_MAX_BYTES = 8 * 1024 * 1024;
/** ...and this many files and folders. A copy of a skill holds no more either. */
export const SKILL_MAX_ENTRIES = 1000;
/** All of a bot's skills, with one that would be moved in, add up to at most this many bytes. */
export const BOT_SKILLS_MAX_BYTES = 64 * 1024 * 1024;

/** What a refused link answers: the system or its file system makes none here. */
const NO_LINKS = new Set<unknown>(["EPERM", "EACCES", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);
/** A name `randomName` gave: something being made here, never a skill. */
const MADE_HERE = /^\..*\.[0-9a-f-]{36}\.tmp$/;

/** The calls that make a link; a test gives one that refuses, as a system without links does. */
export interface SkillCalls {
  link: (target: string, path: string) => void;
}

const SYSTEM_CALLS: SkillCalls = { link: (target, path) => symlinkSync(target, path) };

/**
 * An entry in a place, or the place itself (`name` null), that the engine left as it was: `path` is
 * where, inside the bot's folder, with `/` between parts; `key` tells that entry from a later one
 * at the same path.
 */
export interface LeftSkill {
  name: string | null;
  path: string;
  key: string;
}

/** What a skill's link in a place points at: its folder in `skills/`, two folders up. */
export const skillTarget = (name: string): string => `../../skills/${name}`;

export const isSkillName = (name: string): boolean => PLAIN_NAME.test(name) && !isDeviceName(name);

const keyOf = (entry: { dev: number; ino: number }): string => `${entry.dev}:${entry.ino}`;
const last = (folders: readonly Folder[]): string => (folders.at(-1) as Folder).path;

/**
 * Whether the entry `name` of a place is the engine's: a link to the bot's skill of that name, or
 * a folder holding the engine's mark.
 */
export function isEngineSkillEntry(place: string, name: string): boolean {
  const path = join(place, name);
  const entry = entryAt(path);
  try {
    if (entry?.isSymbolicLink()) return readlinkSync(path) === skillTarget(name);
  } catch {
    return false; // Gone since it was seen.
  }
  return entry?.isDirectory() === true && entryAt(join(path, SKILL_COPY_MARK))?.isFile() === true;
}

/** The names in a folder that `walk` gave, read and then checked to be the same folder still. */
function namesIn(folders: Folder[]): string[] {
  const names = readdirSync(last(folders));
  confirmFolders(folders);
  return names;
}

/** The bot's skills: each folder in `skills/` with a plain name that holds a plain `SKILL.md`. */
function ownSkills(folder: string): Set<string> {
  let folders: Folder[] | undefined;
  try {
    folders = walk(folder, ["skills"], false);
  } catch (error) {
    if (error instanceof BotError) return new Set(); // `skills` is not a folder: none.
    throw error;
  }
  if (folders === undefined) return new Set();
  const skills = new Set<string>();
  for (const name of namesIn(folders)) {
    const at = join(last(folders), name);
    if (
      isSkillName(name) &&
      entryAt(at)?.isDirectory() &&
      entryAt(join(at, "SKILL.md"))?.isFile()
    ) {
      skills.add(name);
    }
  }
  return skills;
}

interface Tally {
  bytes: number;
  entries: number;
}

/**
 * Each plain file under `parts` in the bot's folder, by its path below it, handed to `each`. A
 * link, a file with another name elsewhere or anything else that is not a plain file or folder is
 * refused, and so is a skill past `SKILL_MAX_BYTES` or `SKILL_MAX_ENTRIES`.
 */
function eachFile(
  folder: string,
  parts: readonly string[],
  each: (folders: Folder[], name: string, path: string, size: number) => void,
  tally: Tally = { bytes: 0, entries: 0 },
  below: readonly string[] = [],
): Tally {
  const folders = walk(folder, [...parts, ...below], false);
  if (folders === undefined) throw new BotError("not-found", "the skill is gone");
  for (const name of namesIn(folders).sort()) {
    const entry = entryAt(join(last(folders), name));
    if (entry === undefined) continue;
    tally.entries += 1;
    if (entry.isFile() && entry.nlink === 1) tally.bytes += entry.size;
    else if (!entry.isDirectory())
      throw new BotError("invalid", "a skill holds what is not a plain file");
    if (tally.bytes > SKILL_MAX_BYTES || tally.entries > SKILL_MAX_ENTRIES) {
      throw new BotError("too-large", "the skill is too large");
    }
    if (entry.isDirectory()) eachFile(folder, parts, each, tally, [...below, name]);
    else each(folders, name, [...below, name].join("/"), entry.size);
  }
  return tally;
}

/** A hash of a skill's files, their paths and bytes, read as the bot's own files are. */
function skillHash(folder: string, name: string): string {
  const hash = createHash("sha256");
  eachFile(folder, ["skills", name], (folders, file, path) => {
    const read = readBytes(folders, file, SKILL_MAX_BYTES);
    if (read === undefined) throw new BotError("changed", "a file of the skill changed");
    hash.update(`${path}\0${read.bytes.byteLength}\0`).update(read.bytes);
  });
  return hash.digest("hex");
}

/** Copies the bot's skill `name` into `into`, a new folder only this code knows yet, with the mark. */
function copySkill(folder: string, name: string, into: string): void {
  const hash = createHash("sha256");
  mkdirSync(into);
  eachFile(folder, ["skills", name], (folders, file, path) => {
    const read = readBytes(folders, file, SKILL_MAX_BYTES);
    if (read === undefined) throw new BotError("changed", "a file of the skill changed");
    hash.update(`${path}\0${read.bytes.byteLength}\0`).update(read.bytes);
    const parts = path.split("/");
    let at = into;
    for (const part of parts.slice(0, -1)) {
      at = join(at, part);
      if (entryAt(at) === undefined) mkdirSync(at);
    }
    writeNewFile(at, file, read.bytes);
  });
  writeNewFile(into, SKILL_COPY_MARK, hash.digest("hex"));
}

/**
 * Puts the bot's skill `name` in the place `folders` leads to: a link, or a copy where the system
 * refuses a link. It is made under a random name, then renamed into place; what was at its name
 * (a link, or the engine's copy) is moved aside and removed.
 */
function putSkill(folder: string, folders: Folder[], name: string, calls: SkillCalls): void {
  const place = last(folders);
  const temp = join(place, randomName(name));
  try {
    try {
      calls.link(skillTarget(name), temp);
    } catch (error) {
      if (!NO_LINKS.has(codeOf(error))) throw error;
      copySkill(folder, name, temp);
    }
    confirmFolders(folders);
    const path = join(place, name);
    const was = entryAt(path);
    if (was !== undefined) {
      const aside = join(place, randomName(name));
      renameSync(path, aside);
      // What was moved aside is still what was looked at: a link or the engine's copy.
      const moved = entryAt(aside);
      if (moved?.dev !== was.dev || moved.ino !== was.ino) {
        throw new BotError("invalid", "a skill's entry changed while it was replaced");
      }
      rmSync(aside, { recursive: true, force: true });
    }
    confirmFolders(folders);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    throw error;
  }
}

/** Removes an entry of the engine's from a place: what it is is checked again just before. */
function removeEntry(folders: Folder[], name: string, seen: { dev: number; ino: number }): void {
  confirmFolders(folders);
  const path = join(last(folders), name);
  const aside = join(last(folders), randomName(name));
  renameSync(path, aside);
  const moved = entryAt(aside);
  if (moved?.dev !== seen.dev || moved.ino !== seen.ino) {
    renameSync(aside, path);
    return;
  }
  rmSync(aside, { recursive: true, force: true });
}

/** The hash an engine's copy was made from, or undefined when its mark cannot be read. */
function copiedHash(folder: string, place: readonly string[], name: string): string | undefined {
  const folders = walk(folder, [...place, name], false);
  return folders && readFile(folders, SKILL_COPY_MARK, 1024)?.text;
}

/** Brings one place in line with the bot's skills; what it leaves as it is goes in `left`. */
function linkPlace(
  folder: string,
  place: readonly string[],
  skills: ReadonlySet<string>,
  calls: SkillCalls,
  left: LeftSkill[],
): void {
  const where = place.join("/");
  let folders: Folder[] | undefined;
  try {
    folders = walk(folder, place, skills.size > 0);
  } catch (error) {
    if (!(error instanceof BotError)) throw error;
    // A file or a link in the way: nothing is put through it.
    const first = entryAt(join(folder, place[0] as string));
    const inWay = first?.isDirectory() ? entryAt(join(folder, ...place)) : first;
    left.push({ name: null, path: where, key: inWay === undefined ? "" : keyOf(inWay) });
    return;
  }
  if (folders === undefined) return;
  const there = new Set<string>();
  for (const name of namesIn(folders)) {
    if (MADE_HERE.test(name)) continue;
    there.add(name);
    const path = join(last(folders), name);
    const entry = entryAt(path);
    if (entry === undefined) continue;
    const wanted = skills.has(name);
    try {
      if (entry.isSymbolicLink()) {
        const ours = readlinkSync(path) === skillTarget(name);
        if (ours && !wanted) removeEntry(folders, name, entry);
        else if (!ours && wanted) putSkill(folder, folders, name, calls);
        else if (!ours) left.push({ name, path: `${where}/${name}`, key: keyOf(entry) });
      } else if (entry.isDirectory() && isEngineSkillEntry(last(folders), name)) {
        if (!wanted) removeEntry(folders, name, entry);
        else if (copiedHash(folder, place, name) !== skillHash(folder, name)) {
          putSkill(folder, folders, name, calls);
        }
      }
      // Anything else is the agent's own: a skill it made comes back after its turn.
    } catch (error) {
      // A folder that changed under us stops this place; one entry's failure leaves it for next time.
      if (error instanceof BotError && error.code === "invalid") throw error;
    }
  }
  for (const name of skills) {
    if (there.has(name)) continue;
    try {
      putSkill(folder, folders, name, calls);
    } catch (error) {
      if (error instanceof BotError && error.code === "invalid") throw error;
    }
  }
}

/**
 * Makes the bot's skills, in its folder `folder`, what its agent's program finds in both places.
 * It writes only where something differs. Answers what it left as it was.
 */
export function linkSkills(folder: string, calls: SkillCalls = SYSTEM_CALLS): LeftSkill[] {
  const skills = ownSkills(folder);
  const left: LeftSkill[] = [];
  for (const place of SKILL_PLACES) {
    try {
      linkPlace(folder, place, skills, calls, left);
    } catch (error) {
      if (!(error instanceof BotError)) throw error;
    }
  }
  return left;
}

/** The bytes of a skill's plain files, links and the rest left out: for the bot's total. */
function bytesOf(folder: string, name: string): number {
  try {
    return eachFile(folder, ["skills", name], () => {}).bytes;
  } catch {
    return 0;
  }
}

/**
 * Moves each skill the agent made as a folder of its own in either place into the bot's
 * `skills/`, then links it in both. One that cannot come (its name is refused or is a skill of the
 * bot's already, it holds a link or anything but plain files and folders, or it is past a limit)
 * is left where it is and answered.
 */
export function gatherSkills(folder: string, calls: SkillCalls = SYSTEM_CALLS): LeftSkill[] {
  const skills = ownSkills(folder);
  const left: LeftSkill[] = [];
  let total: number | undefined;
  let moved = false;
  for (const place of SKILL_PLACES) {
    let folders: Folder[] | undefined;
    try {
      folders = walk(folder, place, false);
    } catch {
      continue; // Not a folder: said when a session opens.
    }
    if (folders === undefined) continue;
    for (const name of namesIn(folders)) {
      if (MADE_HERE.test(name)) continue;
      const path = join(last(folders), name);
      const entry = entryAt(path);
      if (!entry?.isDirectory() || isEngineSkillEntry(last(folders), name)) continue;
      if (entryAt(join(path, "SKILL.md"))?.isFile() !== true) continue;
      const leave = () =>
        left.push({ name, path: `${place.join("/")}/${name}`, key: keyOf(entry) });
      if (!isSkillName(name) || skills.has(name)) {
        leave();
        continue;
      }
      try {
        const size = eachFile(folder, [...place, name], () => {}).bytes;
        total ??= [...skills].reduce((sum, each) => sum + bytesOf(folder, each), 0);
        if (total + size > BOT_SKILLS_MAX_BYTES) throw new BotError("too-large", "too many skills");
        const into = walk(folder, ["skills"], true) as Folder[];
        const to = join(last(into), name);
        confirmFolders(folders);
        const now = entryAt(path);
        if (entryAt(to) !== undefined || now?.dev !== entry.dev || now.ino !== entry.ino) {
          throw new BotError("changed", "the skill changed while it was moved");
        }
        renameSync(path, to);
        confirmFolders(into);
        skills.add(name);
        total += size;
        moved = true;
      } catch {
        leave();
      }
    }
  }
  // What linking leaves as it is is said when the next session opens.
  if (moved) linkSkills(folder, calls);
  return left;
}

/** Whether a path in the bot's folder, by its parts, is one of the two places. */
export const isSkillPlace = (parts: readonly string[]): boolean =>
  SKILL_PLACES.some(
    (place) => place.length === parts.length && place.every((part, i) => part === parts[i]),
  );
