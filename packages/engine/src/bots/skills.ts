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
// or `../../<place>/<name>` from there. It cannot delete, move or change anything that exists. A
// test reads this file for any other call. Each folder is told by its device and file ids, compared
// whole, as bigints: a file id past 2^53 would be rounded as a number, and two folders taken for one.
//
// Windows. A link there needs Developer Mode or an administrator, so the link made is a junction,
// which any account may make. Node makes one only by path, in steps the agent can come between, so
// on Windows this module makes nothing itself: it reads the places as it does elsewhere, then hands
// what each lacks to `makeJunctions` (junctions.ts), which makes the places' folders and the
// junctions through open folders, each only where nothing is, and changes nothing that is there.
// That runs as a program of its own, which the step waits for without holding the engine up.
// A junction holds the whole path its target resolves to, and that path is how the engine tells its
// own (`asRead`).
//
// A step works in one bot's folder: the one first seen at its path, or the one the caller
// validated (`seen`). Every look confirms that folder by its ids before going further, and the run
// that makes junctions on Windows is handed those ids, so nothing read in one folder is made in
// another put at its path. It is handed each junction's target too, the skill's folder and the
// folders above it, by the ids they were read with, and makes a junction only to that very folder,
// never to a link or another folder put at its path since. On Windows a folder whose ids its volume
// does not keep (0, or a file index of all ones) is refused, as it cannot be told from another.
import {
  type BigIntStats,
  lstatSync,
  mkdirSync,
  opendirSync,
  readlinkSync,
  symlinkSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { BotError, codeOf, isOwnName } from "./files.ts";
import { makeJunctions, type Lacking, type LinkFrom, type Made, type SeenId } from "./junctions.ts";
import { scanPlaces, type LinkRead, type PlaceRead } from "./scan.ts";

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
  /** Working links in a place that still has a warning. Only the runner needs these. */
  linked?: readonly string[];
}

/**
 * The file-system calls a test can stand in for: making a link, listing at most `max` names of a
 * folder, in the order the system gives them, and on Windows making what places lack, which
 * `signal` stops.
 */
export interface SkillCalls {
  /** A changed junction target leaves a place incomplete without a warning for the person. */
  incomplete?(path: string, linked: readonly string[]): void;
  link: (target: string, path: string) => void;
  list: (path: string, max: number) => string[];
  junctions: (
    bot: string,
    id: SeenId,
    places: readonly Lacking[],
    signal?: AbortSignal,
  ) => Promise<readonly Made[]>;
}

/** At most `max` names of the folder at `path`, read one at a time and no more. */
export function listUpTo(path: string, max: number): string[] {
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
  link: (target, path) => symlinkSync(target, path),
  list: listUpTo,
  junctions: makeJunctions,
};

/** Whether a skill already there may have this name: any that `isOwnName` lets it have. */
export const isSkillName = (name: string): boolean => isOwnName(name);

/** A name as a file system that ignores case or normalises Unicode may take it. */
export const folded = (name: string): string => name.normalize("NFKC").toLowerCase();

/** A folder as first seen; later checks compare the folder then at `path` with it. */
interface Folder extends SeenId {
  path: string;
}

/** The entry at `path` itself, never what a link points at; undefined when there is none. */
function entryAt(path: string): BigIntStats | undefined {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
}

// Earlier notices used numeric stat IDs. Keep their spelling only in the saved notice key.
const keyOf = (entry: SeenId): string => `${Number(entry.dev)}:${Number(entry.ino)}`;
const last = (folders: readonly Folder[]): string => (folders.at(-1) as Folder).path;
const otherPlace = (place: readonly string[]): readonly string[] =>
  SKILL_PLACES.find((each) => each[0] !== place[0]) as readonly string[];

/** A file index of all ones: what Windows gives an entry whose volume keeps no 64-bit id for it. */
const NO_FILE_INDEX = 0xffff_ffff_ffff_ffffn;

/** On Windows, whether the ids are ones a volume gives when it keeps none: 0, or all ones. */
export const unkept = (entry: SeenId): boolean =>
  process.platform === "win32" &&
  (entry.dev === 0n || entry.ino === 0n || entry.ino === NO_FILE_INDEX);

/**
 * The real folder at `path`, or undefined when nothing is there. A link or a file is refused, and on
 * Windows a folder whose ids its volume does not keep.
 */
function seeFolder(path: string): Folder | undefined {
  const entry = entryAt(path);
  if (entry === undefined) return undefined;
  if (!entry.isDirectory()) throw new BotError("invalid", "a folder in the way is not a folder");
  if (unkept(entry)) throw new BotError("invalid", "a folder's volume keeps no id for it");
  return { path, dev: entry.dev, ino: entry.ino };
}

/** The real folder at `path` as `seeFolder` gives it, or undefined when there is none such. */
function topAt(path: string): Folder | undefined {
  try {
    return seeFolder(path);
  } catch {
    return undefined;
  }
}

/** The ids of the real folder at `path` (see `seeFolder`), or undefined when nothing is there. */
export function folderSeen(path: string): SeenId | undefined {
  const folder = seeFolder(path);
  return folder === undefined ? undefined : { dev: folder.dev, ino: folder.ino };
}

/** Throws unless every folder is still the real folder first seen at its path. */
function confirmFolders(folders: readonly Folder[]): void {
  for (const folder of folders) {
    const entry = entryAt(folder.path);
    if (!entry?.isDirectory() || entry.dev !== folder.dev || entry.ino !== folder.ino) {
      throw new BotError("invalid", "a folder changed while it was in use");
    }
  }
}

/**
 * The folders from the bot's folder `top`, still the folder first seen at its path, down through
 * `parts`, each a real folder, all of them seen again after each step; undefined when one is
 * missing. It makes nothing.
 */
function walkSeen(top: Folder, parts: readonly string[]): Folder[] | undefined {
  const folders = [top];
  confirmFolders(folders);
  for (const part of parts) {
    const next = seeFolder(join(last(folders), part));
    if (next === undefined) return undefined;
    folders.push(next);
    confirmFolders(folders);
  }
  return folders;
}

/** Where a link's target is: the bot's `skills/`, or the other place. */
type Source = "bot" | readonly string[];

/** What the link for the skill `name` points at, from a place: the bot's own, or the other place's. */
const targetOf = (name: string, from: Source): string =>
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
export function isEngineSkillEntry(
  at: string,
  place: readonly string[],
  name: string,
  only?: "other",
): boolean {
  const path = join(at, name);
  try {
    if (entryAt(path)?.isSymbolicLink() !== true) return false;
    const target = readlinkSync(path);
    return (
      (only !== "other" && target === asRead(at, targetOf(name, "bot"))) ||
      target === asRead(at, targetOf(name, otherPlace(place)))
    );
  } catch {
    return false; // Gone since it was seen.
  }
}

/** The folders `walkSeen` gives for `parts`, or undefined when one is missing or not a real folder. */
function folderAt(top: Folder, parts: readonly string[]): Folder[] | undefined {
  try {
    return walkSeen(top, parts);
  } catch {
    return undefined;
  }
}

/**
 * The names in a folder that `walkSeen` gave, as the listing gives them, the folder checked after:
 * up to `PLACE_ENTRIES_MAX`, and whether there were more.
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
function skillFolder(at: string, name: string): SeenId | undefined | null {
  try {
    const entry = entryAt(join(at, name));
    if (entry?.isDirectory() !== true) return undefined;
    const file = entryAt(join(at, name, "SKILL.md"));
    return file?.isFile() === true && file.nlink === 1n ? entry : undefined;
  } catch {
    return null;
  }
}

/** What a folder holds of skills: their names, and whether it was read whole. */
interface Found {
  skills: string[];
  /** Read, and no more than `PLACE_ENTRIES_MAX` entries. */
  whole: boolean;
  /** Each skill's folders, as seen: those from the bot's folder down to the skills', then its own. */
  seen: Map<string, readonly SeenId[]>;
}

/**
 * The skills found as real folders in the folder at `parts`. An entry that cannot be read is
 * skipped, and said in `left` when given; a folder that cannot be read has none.
 */
function skillsIn(
  top: Folder,
  parts: readonly string[],
  calls: SkillCalls,
  left?: LeftSkill[],
): Found {
  let folders: Folder[] | undefined;
  let listed: { names: string[]; more: boolean };
  const seen = new Map<string, readonly SeenId[]>();
  try {
    folders = folderAt(top, parts);
    if (folders === undefined) return { skills: [], whole: true, seen };
    listed = namesIn(folders, calls);
  } catch {
    return { skills: [], whole: false, seen };
  }
  const at = last(folders);
  const above = folders.slice(1).map(({ dev, ino }) => ({ dev, ino }));
  const skills: string[] = [];
  for (const name of listed.names) {
    const found = isSkillName(name) ? skillFolder(at, name) : undefined;
    if (found) {
      skills.push(name);
      seen.set(name, [...above, { dev: found.dev, ino: found.ino }]);
    }
    if (found === null && left !== undefined) {
      left.push({ reason: "in-the-way", name, path: [...parts, name].join("/"), key: "unread" });
    }
  }
  return { skills, whole: !listed.more, seen };
}

/**
 * The folders of a place, made where missing by `mkdirSync`, which fails when anything is there,
 * then seen through `walkSeen`, which refuses a link on the way.
 */
function makePlace(top: Folder, place: readonly string[]): Folder[] {
  for (const [index, part] of place.entries()) {
    // The folders above it are seen as real folders first, so it is never made through a link.
    const above = walkSeen(top, place.slice(0, index));
    if (above === undefined) throw new BotError("invalid", "a folder changed while it was made");
    const at = join(last(above), part);
    if (entryAt(at) !== undefined) continue;
    try {
      mkdirSync(at);
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
  }
  return walkSeen(top, place) as Folder[];
}

/** An entry looked at without following it, or undefined when it cannot be. */
function seen(path: string): BigIntStats | undefined {
  try {
    return entryAt(path);
  } catch {
    return undefined;
  }
}

/** What the link at `path` holds, or undefined when it cannot be read. */
function readTarget(path: string): string | undefined {
  try {
    return readlinkSync(path);
  } catch {
    return undefined;
  }
}

/** A place that could not be used, keyed by the deepest entry found on its way. */
function placeLeft(
  folder: string,
  place: readonly string[],
  linked: readonly string[] = [],
): LeftSkill {
  const first = seen(join(folder, place[0] as string));
  const found = (first?.isDirectory() ? seen(join(folder, ...place)) : undefined) ?? first;
  return {
    reason: "place",
    name: null,
    path: place.join("/"),
    ...(linked.length && { linked }),
    key: found === undefined ? "none" : `${keyOf(found)}:${found.mode}`,
  };
}

/** Says in `left` that the entry `name` of the place `where` is in the way. */
const inTheWay = (left: LeftSkill[], where: string, name: string, entry: SeenId | undefined) =>
  left.push({
    reason: "in-the-way",
    name,
    path: `${where}/${name}`,
    key: entry === undefined ? "listed" : keyOf(entry),
  });

/**
 * What of `wanted` (each name and where its link's target is) nothing in the place at `at` holds,
 * by its `names` as listed. A link or anything else at a name, or at another case or form of it,
 * is left as it is; what is not the link wanted is said in `left`.
 */
function lacking(
  place: readonly string[],
  at: string,
  wanted: ReadonlyMap<string, Source>,
  names: readonly string[],
  left: LeftSkill[],
  linked: string[],
): [string, Source][] {
  const where = place.join("/");
  const byFold = new Map([...wanted.keys()].map((name) => [folded(name), name]));
  const taken = new Set<string>();
  for (const name of names) {
    taken.add(folded(name));
    const from = wanted.get(name);
    const entry = entryAt(join(at, name));
    if (from === undefined) {
      // Another case or form of a name a link goes at is a clash on every system, whatever an
      // `lstat` of it finds where case is ignored (the entry with the link's name) or kept.
      if (byFold.has(folded(name))) inTheWay(left, where, name, entry);
      continue; // Any other name is the agent's own.
    }
    if (entry === undefined) continue; // Gone since it was listed.
    const target = asRead(at, targetOf(name, from));
    const correct = entry.isSymbolicLink() && readlinkSync(join(at, name)) === target;
    if (correct) linked.push(name);
    else inTheWay(left, where, name, entry);
  }
  // On a system that ignores case, another case of the name is the same entry: left to its owner.
  return [...wanted].filter(([name]) => !taken.has(folded(name)));
}

/** Makes in one place, by its path, the links it lacks (not on Windows: see `planPlace`). */
function linkPlace(
  top: Folder,
  place: readonly string[],
  wanted: ReadonlyMap<string, Source>,
  calls: SkillCalls,
  left: LeftSkill[],
  linked: string[],
): void {
  if (wanted.size === 0) return;
  const folders = makePlace(top, place);
  const at = last(folders);
  const listed = namesIn(folders, calls);
  // Past the bound, the place gets no links: what is beyond the names read is not known.
  if (listed.more) throw new BotError("too-large", "too many entries in the place");
  for (const [name, from] of lacking(place, at, wanted, listed.names, left, linked)) {
    const path = join(at, name);
    try {
      confirmFolders(folders);
      calls.link(targetOf(name, from), path);
      confirmFolders(folders);
      linked.push(name);
    } catch (error) {
      // Anything else (a refused link, a place that changed) stops the place.
      if (codeOf(error) !== "EEXIST") throw error;
      // A name the file system takes as another one there (`claß` and `class`, say).
      const entry = entryAt(path);
      if (entry !== undefined) inTheWay(left, place.join("/"), name, entry);
    }
  }
}

/** What a place lacks on Windows, where it is in the bot's folder, and each link's source. */
interface Planned {
  place: readonly string[];
  at: string;
  lacking: Lacking;
  linked: string[];
  from: ReadonlyMap<string, Source>;
}

/**
 * On Windows, reads a place as `linkPlace` does, making nothing: its folders as they are, each a
 * real folder seen by its ids, up to the first that is missing, and when it is whole, its entries.
 * Answers what it lacks, each link with the folders on the way to its target as `seen` gives them,
 * or undefined when it lacks nothing.
 */
function planPlace(
  top: Folder,
  place: readonly string[],
  wanted: ReadonlyMap<string, Source>,
  seen: (name: string, from: Source) => readonly SeenId[],
  calls: SkillCalls,
  left: LeftSkill[],
  linked: string[],
): Planned | undefined {
  if (wanted.size === 0) return undefined;
  const folders = walkSeen(top, []) as Folder[];
  for (const part of place) {
    const next = seeFolder(join(last(folders), part));
    if (next === undefined) break;
    folders.push(next);
    confirmFolders(folders);
  }
  let missing = [...wanted];
  if (folders.length > place.length) {
    const listed = namesIn(folders, calls);
    if (listed.more) throw new BotError("too-large", "too many entries in the place");
    missing = lacking(place, last(folders), wanted, listed.names, left, linked);
  }
  if (missing.length === 0) return undefined;
  const seenIds = place.map((_, index) => {
    const seenFolder = folders[index + 1];
    return seenFolder === undefined ? null : { dev: seenFolder.dev, ino: seenFolder.ino };
  });
  const links = missing.map(([name, from]) => ({
    name,
    from: (from === "bot" ? "skills" : from.join("\\")) as LinkFrom,
    source: seen(name, from),
  }));
  return {
    place,
    at: join(top.path, ...place),
    lacking: { parts: place, seen: seenIds, links },
    linked,
    from: new Map(missing),
  };
}

/**
 * On Windows, makes what the places of `planned` lack, through `makeJunctions`, at once, in the
 * bot's folder `top`, the one the places were read in, which the run is handed by its ids. A name
 * something but the link wanted was at by then is said in the way; a place that stopped, or a run
 * that failed or was stopped, is said as a `place`.
 */
async function makePlanned(
  top: Folder,
  planned: readonly Planned[],
  calls: SkillCalls,
  left: LeftSkill[],
  signal?: AbortSignal,
): Promise<void> {
  let made: readonly Made[] = [];
  try {
    confirmFolders([top]);
    const lacking = planned.map((each) => each.lacking);
    made = await calls.junctions(
      resolve(top.path),
      { dev: top.dev, ino: top.ino },
      lacking,
      signal,
    );
  } catch {
    // The bot's folder changed, or the run failed: each place is said.
  }
  planned.forEach((each, index) => {
    const result = made[index];
    for (const name of result?.taken ?? []) {
      // Something put at the name since the place was read, or at a name the system takes as it.
      const path = join(each.at, name);
      const entry = seen(path);
      const target = asRead(each.at, targetOf(name, each.from.get(name) ?? "bot"));
      if (entry === undefined) continue;
      if (entry.isSymbolicLink() && readTarget(path) === target) {
        each.linked.push(name);
        continue;
      }
      inTheWay(left, each.place.join("/"), name, entry);
    }
    if (result === undefined || result.stopped) {
      left.push(placeLeft(top.path, each.place, [...each.linked, ...(result?.made ?? [])]));
    } else if (result.made.length + result.taken.length < each.lacking.links.length) {
      // The helper answered every request. Any link neither made nor taken had a changed target.
      calls.incomplete?.(each.place.join("/"), [...each.linked, ...result.made]);
    }
  });
}

/**
 * Makes, in each place on its own, the links the bot's skills need: each skill of `skills/`, and
 * each skill the agent wrote as a folder of its own in the other place. Answers what it left as it
 * was; a place that cannot be made, listed or written (where the system makes no links, too) is
 * answered whole. `given` stands in for some of the system's calls. On Windows it waits for what
 * makes the junctions, which `signal` stops; elsewhere it answers once its calls are done. It works
 * in the folder first seen at `folder`, which must be the one `seen` when given; when there is none
 * such, each place is answered whole. `noLinkAt` are the paths, `/` between their parts, where no link
 * goes: a skill the bot had there comes back to them.
 */
export function linkSkills(
  folder: string,
  given: Partial<SkillCalls> = {},
  signal?: AbortSignal,
  seen?: SeenId,
  noLinkAt: readonly string[] = [],
): LeftSkill[] | Promise<LeftSkill[]> {
  const calls: SkillCalls = { ...SYSTEM_CALLS, ...given };
  const top = topAt(folder);
  if (top === undefined || (seen !== undefined && (top.dev !== seen.dev || top.ino !== seen.ino))) {
    return SKILL_PLACES.map((place) => placeLeft(folder, place));
  }
  const mine = skillsIn(top, ["skills"], calls);
  const own = mine.skills;
  const ownFolded = new Set(own.map(folded));
  const waiting = new Set(noLinkAt.map(folded));
  const left: LeftSkill[] = [];
  // Each place read once: the agent's own skills there, each unreadable entry said.
  const found = new Map(SKILL_PLACES.map((place) => [place, skillsIn(top, place, calls, left)]));
  // On Windows, each link's target as it was read, which the run takes it to be.
  const seenOf = (name: string, from: Source): readonly SeenId[] => {
    const read = from === "bot" ? mine : found.get(from as (typeof SKILL_PLACES)[number]);
    return read?.seen.get(name) ?? [];
  };
  // On Windows, what each place lacks is made after both are read, in one go.
  const planned: Planned[] = [];
  for (const place of SKILL_PLACES) {
    const here = found.get(place) as Found;
    if (!here.whole) {
      left.push(placeLeft(folder, place));
      continue;
    }
    const wanted = new Map<string, Source>(own.map((name) => [name, "bot"]));
    const other = otherPlace(place);
    for (const name of (found.get(other as (typeof SKILL_PLACES)[number]) as Found).skills) {
      if (!ownFolded.has(folded(name))) wanted.set(name, other);
    }
    // The agent's own skill folders in this place are not linked over.
    for (const name of here.skills) {
      if (!ownFolded.has(folded(name))) wanted.delete(name);
    }
    for (const name of [...wanted.keys()]) {
      if (waiting.has(folded([...place, name].join("/")))) wanted.delete(name);
    }
    const linked: string[] = [];
    try {
      if (process.platform !== "win32") linkPlace(top, place, wanted, calls, left, linked);
      else {
        const plan = planPlace(top, place, wanted, seenOf, calls, left, linked);
        if (plan !== undefined) planned.push(plan);
      }
    } catch {
      left.push(placeLeft(folder, place, linked));
    }
  }
  if (planned.length === 0) return left;
  return makePlanned(top, planned, calls, left, signal).then(() => left);
}

/**
 * The skills the agent wrote as folders of their own in either place, as the bot's own files name
 * them: `<place>/<name>/SKILL.md`; none at a name of the bot's own skills, in any case or form.
 */
export function agentSkillFiles(folder: string): string[] {
  const top = topAt(folder);
  if (top === undefined) return [];
  // A folder at a name of the bot's skills, in any case or form, is in the way: not the agent's skill.
  const own = new Set(skillsIn(top, ["skills"], SYSTEM_CALLS).skills.map(folded));
  return SKILL_PLACES.flatMap((place) =>
    skillsIn(top, place, SYSTEM_CALLS)
      .skills.filter((name) => !own.has(folded(name)))
      .map((name) => [...place, name, "SKILL.md"].join("/")),
  );
}

/** Whether a path in the bot's folder, by its parts, is one of the two places. */
export const isSkillPlace = (parts: readonly string[]): boolean =>
  SKILL_PLACES.some(
    (place) => place.length === parts.length && place.every((part, i) => part === parts[i]),
  );

/**
 * On Windows, whether a bot folder found at start can carry, once adopted, a link out of itself in
 * one of its places, or whether that cannot be told. A place's folder that is a link counts, and so
 * does a link in a place unless its target leads inside the folder (`leadsInside`): a relative one
 * that never leaves it on the way, not even to come back in by its name, and for a folder adopted
 * where it is, a whole path inside it. A folder `moving` to another id keeps no whole path: a
 * junction holds its target's whole path, so the engine's own would lead to the folder's old path,
 * where another bot can come to be. A place that cannot be read whole counts, and so does a folder
 * that is not the one `seen`. The places are read through open folders, each held while they are
 * read, with no link followed and nothing written (`scanPlaces`, scan.ts), so no folder put in the
 * place of one, or of a folder above it, can turn the read to another.
 */
export async function carriesLinksOut(
  folder: string,
  moving: boolean,
  seen?: SeenId,
  signal?: AbortSignal,
): Promise<boolean> {
  return (await skillLinkCheck(folder, moving, seen, signal)) !== "safe";
}

/** Check again can tell an incomplete scan apart from a link known to lead out. */
export async function skillLinkCheck(
  folder: string,
  moving: boolean,
  seen?: SeenId,
  signal?: AbortSignal,
): Promise<"safe" | "unsafe" | "unchecked"> {
  const home = resolve(folder);
  const top = topAt(home);
  if (top === undefined || (seen !== undefined && (top.dev !== seen.dev || top.ino !== seen.ino))) {
    return "unchecked";
  }
  const read = await scanPlaces(home, top, SKILL_PLACES, PLACE_ENTRIES_MAX + 1, signal);
  if (read === undefined || read.some(({ state }) => state === "bad" || state === "more")) {
    return "unchecked";
  }
  return judged(home, moving, read) ? "unsafe" : "safe";
}

/** Whether the places of the folder `home`, as they were read, carry a link out of it. */
function judged(home: string, moving: boolean, read: readonly PlaceRead[]): boolean {
  return SKILL_PLACES.some((place, index) => {
    const found = read[index];
    if (found?.state === "none") return false;
    if (found?.state !== "read") return true;
    return found.links.some((link) => !leadsInside(home, place, link, moving));
  });
}

/** A reparse tag's mark that the reparse point names another path: a junction or a link. */
const NAME_SURROGATE = 0x2000_0000;
const MOUNT_POINT = 0xa000_0003;
const SYMLINK = 0xa000_000c;

/**
 * What Node's `readlinkSync` gives for a link with the reparse tag `tag` and the target `held`, as
 * Windows holds it (libuv's own rules), or undefined when it gives none: a junction's must be a
 * drive's path, and only `\??\` before it is taken off.
 */
function readAs(tag: number, held: string): string | undefined {
  const drive = /^\\\?\?\\[A-Za-z]:(\\|$)/.test(held);
  if (tag === MOUNT_POINT) return drive ? held.slice(4) : undefined;
  if (tag !== SYMLINK) return undefined;
  if (drive) return held.slice(4);
  return /^\\\?\?\\UNC\\/i.test(held) ? `\\${held.slice(7)}` : held;
}

/**
 * Whether the link `link`, read in the place `place` of the folder `home`, leads inside it with no
 * link on the way. A reparse point that names no other path is no link. A relative target is
 * followed step by step from the place, and one step out of the folder fails it; a whole path must
 * be spelled as `home` and a path inside it, and a folder `moving` keeps none. The parts inside
 * must be the ones the scan walked; then each, as far as anything is there, must be a real folder
 * or file, not a link, and a name Windows would take as another (a trailing dot or space) fails it.
 */
function leadsInside(
  home: string,
  place: readonly string[],
  link: LinkRead,
  moving: boolean,
): boolean {
  if ((link.tag & NAME_SURROGATE) === 0) return true;
  const target = link.target === null ? undefined : readAs(link.tag, link.target);
  if (target === undefined) return false;
  // A colon but a drive's: a drive-relative path, a stream, a device.
  if (target.slice(/^[A-Za-z]:\\/.test(target) ? 2 : 0).includes(":")) return false;
  let inside: string[];
  if (isAbsolute(target)) {
    if (moving || target !== resolve(target) || !target.startsWith(`${home}\\`)) return false;
    inside = target.slice(home.length + 1).split("\\");
  } else {
    inside = [...place];
    for (const step of target.split(/[\\/]/)) {
      if (step === "" || step === ".") continue;
      if (step !== "..") inside.push(step);
      else if (inside.pop() === undefined) return false;
    }
  }
  // The scan took the target to name other parts: what it walked is not this path.
  if (link.parts === null || link.parts.join("\\") !== inside.join("\\")) return false;
  for (const [index, step] of inside.entries()) {
    if (step === "" || /[. ]$/.test(step)) return false;
    const kind = link.kinds[index];
    // Nothing there: what lies beyond is not there either.
    if (kind === undefined || kind === "none") return true;
    if (kind !== "dir" && kind !== "file") return false;
  }
  return true;
}
