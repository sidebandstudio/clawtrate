// A bot's own skills where its agent's program looks for them, `.claude/skills/` and
// `.agents/skills/` in the bot's folder. A skill in the bot's `skills/` gets a link
// `<place>/<name> -> ../../skills/<name>` in both places; a skill the agent wrote as a folder of
// its own in one place gets a link in the other, `-> ../../<that place>/<name>`.
//
// This module makes folders and links, and does nothing else to the file system. It never
// removes, renames, moves or overwrites anything. What touches the disk is two calls: `mkdirSync`
// for a place's folder that is missing, and `symlinkSync` for a link where nothing is at that name.
// Both fail when something is already there. Node has no calls relative to an open folder, so the
// bot's agent can swap a folder on the way for a link between a check and the call; then the worst
// either can do is leave, in some other folder, an empty folder or a link to `../../skills/<name>`
// or `../../<place>/<name>` from there. It cannot delete, move or change anything that exists,
// but for what Windows allows below. A test reads this file for any other call.
//
// Windows. A link there needs Developer Mode or an administrator, so the link made is a junction,
// which any account may make. A junction holds the whole path its target resolves to. libuv makes
// one in three steps, each by path: a new folder, the junction set on that folder, and the folder
// removed when setting it fails. So while a place's links are made, each folder of the place below
// the bot's own is held open sharing nothing, checked to be the folder `walk` saw. None of them,
// and no folder above them, can then be renamed or removed, so every step lands in the place and
// no junction is left elsewhere. The agent can still remove the new folder between two steps and
// put an entry of its own at that name. If that entry is an empty folder or a junction, it becomes
// the engine's junction; a link to a folder is removed, not what it points at; anything else stays.
// While a place is held, no other program can list or rename it or a folder above it. A place that
// another program has open gets no links that time and is said as a `place`.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  opendirSync,
  openSync,
  readlinkSync,
  symlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  BotError,
  codeOf,
  confirmFolders,
  entryAt,
  isDeviceName,
  PLAIN_NAME,
  walk,
  type Folder,
} from "./files.ts";

/** The two places, inside a bot's folder, where the agents' programs look for its skills. */
export const SKILL_PLACES = [
  [".claude", "skills"],
  [".agents", "skills"],
] as const;

/**
 * A place, or `skills/`, is read up to this many entries. Past it, a place gets no links and one
 * `place` line, and only the entries read are looked at; only the first this many skills of
 * `skills/` are linked.
 */
export const PLACE_ENTRIES_MAX = 1000;

/** Why something in a place was left as it was. */
export type LeftReason = "in-the-way" | "place";

/**
 * Something the engine left as it was: something that is not the link it would make, at a name it
 * would make one or at another case or form of that name (`in-the-way`), or a place that could not
 * be made, listed or written (`place`, no name). `path` is where in the bot's folder; `key` tells
 * that entry from a later one at the same path.
 */
export interface LeftSkill {
  reason: LeftReason;
  name: string | null;
  path: string;
  key: string;
}

/**
 * The file-system calls a test can stand in for: making a link, and listing at most `max` names
 * of a folder, in the order the system gives them.
 */
export interface SkillCalls {
  link: (target: string, path: string) => void;
  list: (path: string, max: number) => string[];
}

/** At most `max` names of the folder at `path`, read one at a time and no more. */
function listUpTo(path: string, max: number): string[] {
  const names: string[] = [];
  const folder = opendirSync(path);
  try {
    for (let entry = folder.readSync(); entry !== null && names.length < max;) {
      names.push(entry.name);
      if (names.length < max) entry = folder.readSync();
    }
  } finally {
    folder.closeSync();
  }
  return names;
}

const SYSTEM_CALLS: SkillCalls = {
  link: (target, path) =>
    process.platform === "win32"
      ? symlinkSync(target, path, "junction")
      : symlinkSync(target, path),
  list: listUpTo,
};

export const isSkillName = (name: string): boolean => PLAIN_NAME.test(name) && !isDeviceName(name);

/** A name as a file system that ignores case or normalises Unicode may take it. */
const folded = (name: string): string => name.normalize("NFKC").toLowerCase();

const keyOf = (entry: { dev: number; ino: number }): string => `${entry.dev}:${entry.ino}`;
const last = (folders: readonly Folder[]): string => (folders.at(-1) as Folder).path;
const otherPlace = (place: readonly string[]): readonly string[] =>
  SKILL_PLACES.find((each) => each[0] !== place[0]) as readonly string[];

/** What the link for the skill `name` points at, from a place: the bot's own, or the other place's. */
const targetOf = (name: string, from: readonly string[] | "bot"): string =>
  from === "bot" ? `../../skills/${name}` : `../../${from.join("/")}/${name}`;

/**
 * What reading the link to `target` that the engine makes in the place at `at` gives: the target
 * as written, or on Windows, where it is a junction, the whole path the target resolves to.
 */
const asRead = (at: string, target: string): string =>
  process.platform === "win32" ? resolve(at, target) : target;

/**
 * Whether the entry `name` of a place (`place`, its parts in the bot's folder, at the path `at`) is
 * a link the engine makes there: to the bot's skill of that name, or to the other place's.
 */
export function isEngineSkillEntry(at: string, place: readonly string[], name: string): boolean {
  const path = join(at, name);
  try {
    if (entryAt(path)?.isSymbolicLink() !== true) return false;
    const target = readlinkSync(path);
    return (
      target === asRead(at, targetOf(name, "bot")) ||
      target === asRead(at, targetOf(name, otherPlace(place)))
    );
  } catch {
    return false; // Gone since it was seen.
  }
}

/** The folders `walk` gives for `parts`, or undefined when one is missing or not a real folder. */
function folderAt(folder: string, parts: readonly string[]): Folder[] | undefined {
  try {
    return walk(folder, parts, false);
  } catch {
    return undefined;
  }
}

/**
 * The names in a folder that `walk` gave, as the listing gives them, the folder checked after: up to
 * `PLACE_ENTRIES_MAX`, and whether there were more.
 */
function namesIn(folders: Folder[], calls: SkillCalls): { names: string[]; more: boolean } {
  const names = calls.list(last(folders), PLACE_ENTRIES_MAX + 1);
  confirmFolders(folders);
  const more = names.length > PLACE_ENTRIES_MAX;
  return { names: more ? names.slice(0, PLACE_ENTRIES_MAX) : names, more };
}

/**
 * A real folder holding a plain `SKILL.md` with one name; undefined when it is not, null when it
 * cannot be read.
 */
function skillFolder(at: string, name: string): { dev: number; ino: number } | undefined | null {
  try {
    const entry = entryAt(join(at, name));
    if (entry?.isDirectory() !== true) return undefined;
    const file = entryAt(join(at, name, "SKILL.md"));
    return file?.isFile() === true && file.nlink === 1 ? entry : undefined;
  } catch {
    return null;
  }
}

/** What a folder holds of skills: their names, and whether it was read whole. */
interface Found {
  skills: string[];
  /** Read, and no more than `PLACE_ENTRIES_MAX` entries. */
  whole: boolean;
}

/**
 * The skills with plain names found as real folders in the folder at `parts`. An entry that cannot
 * be read is skipped, and said in `left` when given; a folder that cannot be read has none.
 */
function skillsIn(
  folder: string,
  parts: readonly string[],
  calls: SkillCalls,
  left?: LeftSkill[],
): Found {
  let folders: Folder[] | undefined;
  let listed: { names: string[]; more: boolean };
  try {
    folders = folderAt(folder, parts);
    if (folders === undefined) return { skills: [], whole: true };
    listed = namesIn(folders, calls);
  } catch {
    return { skills: [], whole: false };
  }
  const at = last(folders);
  const skills: string[] = [];
  for (const name of listed.names) {
    const found = isSkillName(name) ? skillFolder(at, name) : undefined;
    if (found) skills.push(name);
    if (found === null && left !== undefined) {
      left.push({ reason: "in-the-way", name, path: [...parts, name].join("/"), key: "unread" });
    }
  }
  return { skills, whole: !listed.more };
}

/**
 * The folders of a place, made where missing by `mkdirSync`, which fails when anything is there,
 * then seen through `walk`, which refuses a link on the way.
 */
function makePlace(folder: string, place: readonly string[]): Folder[] {
  for (const [index, part] of place.entries()) {
    // The folders above it are seen as real folders first, so it is never made through a link.
    const above = walk(folder, place.slice(0, index), false);
    if (above === undefined) throw new BotError("invalid", "a folder changed while it was made");
    const at = join(last(above), part);
    if (entryAt(at) !== undefined) continue;
    try {
      mkdirSync(at);
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
  }
  return walk(folder, place, false) as Folder[];
}

/**
 * On Windows, holds each folder of a place below the bot's own open, sharing nothing, until the
 * answer is called (see the top of this file). Each must be the very folder `walk` saw: the open
 * folder's id and the id of the folder at its path compared whole, then each path checked against
 * the walk. Elsewhere it holds nothing.
 */
function holdPlace(folders: readonly Folder[]): () => void {
  const held: number[] = [];
  const release = () => {
    for (const fd of held.splice(0).reverse()) closeSync(fd);
  };
  if (process.platform !== "win32") return release;
  try {
    for (const { path } of folders.slice(1)) {
      // 0x10000000 is libuv's UV_FS_O_EXLOCK, an open that shares nothing; Node does not name it.
      held.push(openSync(path, constants.O_RDONLY | 0x10000000));
      const opened = fstatSync(held.at(-1) as number, { bigint: true });
      const there = lstatSync(path, { bigint: true });
      if (!there.isDirectory() || there.dev !== opened.dev || there.ino !== opened.ino) {
        throw new BotError("invalid", "a folder changed while it was in use");
      }
    }
    confirmFolders(folders);
  } catch (error) {
    release();
    throw error;
  }
  return release;
}

/** An entry looked at without following it, or undefined when it cannot be. */
function seen(path: string): ReturnType<typeof entryAt> {
  try {
    return entryAt(path);
  } catch {
    return undefined;
  }
}

/** A place that could not be used, keyed by the deepest entry found on its way. */
function placeLeft(folder: string, place: readonly string[]): LeftSkill {
  const first = seen(join(folder, place[0] as string));
  const found = (first?.isDirectory() ? seen(join(folder, ...place)) : undefined) ?? first;
  return {
    reason: "place",
    name: null,
    path: place.join("/"),
    key: found === undefined ? "none" : `${keyOf(found)}:${found.mode}`,
  };
}

/**
 * Makes in one place the links it lacks: `wanted` maps each name to its link's target. A link or
 * anything else at a name, or at another case or form of it, is left as it is; what is not the link
 * wanted is said in `left`.
 */
function linkPlace(
  folder: string,
  place: readonly string[],
  wanted: ReadonlyMap<string, string>,
  calls: SkillCalls,
  left: LeftSkill[],
): void {
  const where = place.join("/");
  if (wanted.size === 0) return;
  const folders = makePlace(folder, place);
  const at = last(folders);
  const byFold = new Map([...wanted.keys()].map((name) => [folded(name), name]));
  const taken = new Set<string>();
  const inTheWay = (name: string, entry: { dev: number; ino: number } | undefined) =>
    left.push({
      reason: "in-the-way",
      name,
      path: `${where}/${name}`,
      key: entry === undefined ? "listed" : keyOf(entry),
    });
  const listed = namesIn(folders, calls);
  // Past the bound, the place gets no links: what is beyond the names read is not known.
  if (listed.more) throw new BotError("too-large", "too many entries in the place");
  for (const name of listed.names) {
    taken.add(folded(name));
    const target = wanted.get(name);
    const entry = entryAt(join(at, name));
    if (target === undefined) {
      // Another case or form of a name a link goes at is a clash on every system, whatever an
      // `lstat` of it finds where case is ignored (the entry with the link's name) or kept.
      if (byFold.has(folded(name))) inTheWay(name, entry);
      continue; // Any other name is the agent's own.
    }
    if (entry === undefined) continue; // Gone since it was listed.
    const linked = entry.isSymbolicLink() && readlinkSync(join(at, name)) === asRead(at, target);
    if (!linked) inTheWay(name, entry);
  }
  // On a system that ignores case, another case of the name is the same entry: left to its owner.
  const missing = [...wanted].filter(([name]) => !taken.has(folded(name)));
  if (missing.length === 0) return;
  const release = holdPlace(folders);
  try {
    for (const [name, target] of missing) {
      const path = join(at, name);
      try {
        confirmFolders(folders);
        calls.link(target, path);
        confirmFolders(folders);
      } catch (error) {
        // Anything else (a refused link, a place that changed) stops the place.
        if (codeOf(error) !== "EEXIST") throw error;
        // A name the file system takes as another one there (`claß` and `class`, say).
        const entry = entryAt(path);
        if (entry !== undefined) inTheWay(name, entry);
      }
    }
  } finally {
    release();
  }
}

/**
 * Makes, in each place on its own, the links the bot's skills need: each skill of `skills/`, and
 * each skill the agent wrote as a folder of its own in the other place. Answers what it left as it
 * was; a place that cannot be made, listed or written (where the system makes no links, too) is
 * answered whole. `given` stands in for some of the system's calls.
 */
export function linkSkills(folder: string, given: Partial<SkillCalls> = {}): LeftSkill[] {
  const calls: SkillCalls = { ...SYSTEM_CALLS, ...given };
  const own = skillsIn(folder, ["skills"], calls).skills;
  const ownFolded = new Set(own.map(folded));
  const left: LeftSkill[] = [];
  // Each place read once: the agent's own skills there, each unreadable entry said.
  const found = new Map(SKILL_PLACES.map((place) => [place, skillsIn(folder, place, calls, left)]));
  for (const place of SKILL_PLACES) {
    const here = found.get(place) as Found;
    if (!here.whole) {
      left.push(placeLeft(folder, place));
      continue;
    }
    const wanted = new Map(own.map((name) => [name, targetOf(name, "bot")]));
    const other = otherPlace(place);
    for (const name of (found.get(other as (typeof SKILL_PLACES)[number]) as Found).skills) {
      if (!ownFolded.has(folded(name))) wanted.set(name, targetOf(name, other));
    }
    // The agent's own skill folders in this place are not linked over.
    for (const name of here.skills) {
      if (!ownFolded.has(folded(name))) wanted.delete(name);
    }
    try {
      linkPlace(folder, place, wanted, calls, left);
    } catch {
      left.push(placeLeft(folder, place));
    }
  }
  return left;
}

/**
 * The skills the agent wrote as folders of their own in either place, as the bot's own files name
 * them: `<place>/<name>/SKILL.md`; none at a name of the bot's own skills, in any case or form.
 */
export function agentSkillFiles(folder: string): string[] {
  // A folder at a name of the bot's skills, in any case or form, is in the way: not the agent's skill.
  const own = new Set(skillsIn(folder, ["skills"], SYSTEM_CALLS).skills.map(folded));
  return SKILL_PLACES.flatMap((place) =>
    skillsIn(folder, place, SYSTEM_CALLS)
      .skills.filter((name) => !own.has(folded(name)))
      .map((name) => [...place, name, "SKILL.md"].join("/")),
  );
}

/** Whether a path in the bot's folder, by its parts, is one of the two places. */
export const isSkillPlace = (parts: readonly string[]): boolean =>
  SKILL_PLACES.some(
    (place) => place.length === parts.length && place.every((part, i) => part === parts[i]),
  );
