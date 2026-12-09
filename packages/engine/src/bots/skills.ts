// A bot's own skills where its agent's program looks for them. The bot's `skills/` folder is the
// one source: before a session opens, each skill there (a folder holding a `SKILL.md`) gets a link
// `../../skills/<name>` in `.claude/skills/` and in `.agents/skills/`. After a turn, a skill the
// agent made in one of those places as a folder of its own is moved into `skills/` and linked.
//
// What the engine makes here is links, and what it removes is links: an entry an `lstat` just
// called a link, by a call that cannot remove a folder. Anything else in a place is left as it is,
// and what stands where a link should go is reported. Where the system refuses a link, nothing is
// made. Every path is reached through `files.ts`'s checks, and each place is checked again just
// before and just after each write. Node has no calls relative to an open folder, so a place
// swapped for a link and back between those two checks is not seen (see files.ts).
import { createHash } from "node:crypto";
import { readdirSync, readlinkSync, renameSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import {
  BotError,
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
/** A skill the agent made is moved into `skills/` only up to this many bytes of files... */
export const SKILL_MAX_BYTES = 8 * 1024 * 1024;
/** ...and this many files and folders. */
export const SKILL_MAX_ENTRIES = 1000;
/** All of a bot's skills, with one that would be moved in, add up to at most this many bytes. */
export const BOT_SKILLS_MAX_BYTES = 64 * 1024 * 1024;
/** At most this many entries are looked at in a turn's end; the rest wait for the next. */
export const GATHER_ENTRIES = 10_000;

/** Why something in a place was left as it was. */
export type LeftReason = "agent-skill" | "in-the-way" | "place";

/**
 * Something the engine left as it was: a skill the agent made that cannot come into `skills/`
 * (`agent-skill`), something that is not the engine's link where one is wanted or under a name
 * that clashes with a skill's (`in-the-way`), or a place that cannot be made, listed or written
 * (`place`, no name). `path` is where in the bot's folder; `key` tells that entry from a later one
 * at the same path.
 */
export interface LeftSkill {
  reason: LeftReason;
  name: string | null;
  path: string;
  key: string;
}

/** The file-system calls a test can stand in for: making a link, and listing a folder. */
export interface SkillCalls {
  link: (target: string, path: string) => void;
  list: (path: string) => string[];
}

const SYSTEM_CALLS: SkillCalls = {
  link: (target, path) => symlinkSync(target, path),
  list: (path) => readdirSync(path),
};

/**
 * What a gatherer keeps between turns' ends: folders it refused, which it does not walk again
 * until they change, and the sizes of the bot's skills as last measured.
 */
export interface SkillMemory {
  refused: Map<string, string>;
  sizes: Map<string, { stamp: string; bytes: number }>;
}

/** A memory past this many folders forgets them all and starts again. */
const MEMORY_MAX = 10_000;

export const newSkillMemory = (): SkillMemory => ({ refused: new Map(), sizes: new Map() });

/**
 * A name `files.ts` gives what it makes until it is in place. This module makes nothing under such
 * a name; one found in a place was left by an earlier build: a link there is removed, anything else
 * is the agent's and said.
 */
const MADE_HERE = /^\..+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

/** What a skill's link in a place points at: its folder in `skills/`, two folders up. */
export const skillTarget = (name: string): string => `../../skills/${name}`;

export const isSkillName = (name: string): boolean => PLAIN_NAME.test(name) && !isDeviceName(name);

/** A name as a file system that ignores case or normalises Unicode may take it. */
const folded = (name: string): string => name.normalize("NFKC").toLowerCase();

const keyOf = (entry: { dev: number; ino: number }): string => `${entry.dev}:${entry.ino}`;
const stampOf = (entry: { mtimeMs: number; ctimeMs: number }): string =>
  `${entry.mtimeMs}:${entry.ctimeMs}`;
const last = (folders: readonly Folder[]): string => (folders.at(-1) as Folder).path;

/** Whether the entry `name` of a place is the engine's: a link to the bot's skill of that name. */
export function isEngineSkillEntry(place: string, name: string): boolean {
  const path = join(place, name);
  try {
    return entryAt(path)?.isSymbolicLink() === true && readlinkSync(path) === skillTarget(name);
  } catch {
    return false; // Gone since it was seen.
  }
}

/** The names in a folder that `walk` gave, as the listing gives them, the folder checked after. */
function namesIn(folders: Folder[], calls: SkillCalls): string[] {
  const names = calls.list(last(folders));
  confirmFolders(folders);
  return names;
}

/** The bot's skills, each with its folder's stamp: a folder in `skills/` with a plain `SKILL.md`. */
function skillsOf(folder: string, calls: SkillCalls): Map<string, string> {
  let folders: Folder[] | undefined;
  try {
    folders = walk(folder, ["skills"], false);
  } catch (error) {
    if (error instanceof BotError) return new Map(); // `skills` is not a folder: none.
    throw error;
  }
  const skills = new Map<string, string>();
  if (folders === undefined) return skills;
  for (const name of namesIn(folders, calls)) {
    const at = join(last(folders), name);
    const entry = entryAt(at);
    if (isSkillName(name) && entry?.isDirectory() && entryAt(join(at, "SKILL.md"))?.isFile()) {
      skills.set(name, stampOf(entry));
    }
  }
  return skills;
}

/** Thrown when a turn's end has looked at as many entries as it may. */
class OutOfBudget extends Error {}

interface Measure {
  bytes: number;
  entries: number;
  /** Plain files with one name and plain folders only, within one skill's limits. */
  fits: boolean;
}

const past = (size: Measure): boolean =>
  size.bytes > SKILL_MAX_BYTES || size.entries > SKILL_MAX_ENTRIES;

/**
 * What is under `parts` in the bot's folder, no link followed: the bytes of its plain files and how
 * many entries, stopped once past a skill's limits, so it is never under what is there up to them.
 * Each entry looked at takes one from `budget`.
 */
function measure(
  folder: string,
  parts: readonly string[],
  calls: SkillCalls,
  budget: { left: number },
  into: Measure = { bytes: 0, entries: 0, fits: true },
): Measure {
  const folders = walk(folder, parts, false);
  if (folders === undefined) throw new BotError("not-found", "the skill is gone");
  for (const name of namesIn(folders, calls)) {
    if (budget.left <= 0) throw new OutOfBudget();
    budget.left -= 1;
    const entry = entryAt(join(last(folders), name));
    if (entry === undefined) continue;
    into.entries += 1;
    if (entry.isFile()) into.bytes += entry.size;
    if (!(entry.isDirectory() || (entry.isFile() && entry.nlink === 1))) into.fits = false;
    if (!past(into) && entry.isDirectory()) measure(folder, [...parts, name], calls, budget, into);
    if (past(into)) {
      into.fits = false;
      return into;
    }
  }
  return into;
}

/**
 * Removes the link at `path` when an `lstat` says it is one, by a call that removes a link and
 * cannot remove a folder; `name`, when given, is the skill the link must point at.
 */
function removeLink(path: string, name?: string): void {
  try {
    if (entryAt(path)?.isSymbolicLink() !== true) return;
    if (name !== undefined && readlinkSync(path) !== skillTarget(name)) return;
    unlinkSync(path);
  } catch {
    // Gone, or no longer a link: left as it is.
  }
}

/** Makes the link for the skill `name` in the place `folders` leads to, checked before and after. */
function makeLink(folders: Folder[], name: string, calls: SkillCalls): void {
  const path = join(last(folders), name);
  confirmFolders(folders);
  calls.link(skillTarget(name), path);
  try {
    confirmFolders(folders);
  } catch (error) {
    // The place changed while the link was made: the link made goes, wherever it landed.
    removeLink(path, name);
    throw error;
  }
}

/** A place that could not be used, keyed by the deepest entry found on its way. */
function placeLeft(folder: string, place: readonly string[]): LeftSkill {
  const first = entryAt(join(folder, place[0] as string));
  const found = (first?.isDirectory() ? entryAt(join(folder, ...place)) : undefined) ?? first;
  return {
    reason: "place",
    name: null,
    path: place.join("/"),
    key: found === undefined ? "none" : `${keyOf(found)}:${found.mode}`,
  };
}

/** Brings one place in line with the bot's skills; what it leaves as it is goes in `left`. */
function linkPlace(
  folder: string,
  place: readonly string[],
  skills: ReadonlyMap<string, string>,
  calls: SkillCalls,
  left: LeftSkill[],
): void {
  const where = place.join("/");
  const folders = walk(folder, place, skills.size > 0);
  if (folders === undefined) return;
  const at = last(folders);
  const byFold = new Set([...skills.keys()].map(folded));
  const exact = new Set<string>();
  const taken = new Set<string>();
  for (const name of namesIn(folders, calls)) {
    exact.add(name);
    taken.add(folded(name));
    const path = join(at, name);
    const entry = entryAt(path);
    if (entry === undefined) continue;
    const wanted = skills.has(name);
    const clash = !wanted && byFold.has(folded(name));
    const report = () =>
      left.push({ reason: "in-the-way", name, path: `${where}/${name}`, key: keyOf(entry) });
    if (MADE_HERE.test(name)) {
      if (entry.isSymbolicLink()) {
        confirmFolders(folders);
        removeLink(path);
      } else report();
      continue;
    }
    if (entry.isSymbolicLink()) {
      const ours = readlinkSync(path) === skillTarget(name);
      if (ours && wanted) continue;
      confirmFolders(folders);
      if (ours) removeLink(path, name);
      else if (wanted) {
        removeLink(path);
        makeLink(folders, name, calls);
      } else report();
      continue;
    }
    // A real folder holding a skill is the agent's: it comes back, or is said, at a turn's end.
    const agentSkill = entry.isDirectory() && entryAt(join(path, "SKILL.md"))?.isFile() === true;
    if ((wanted || clash) && !agentSkill) report();
  }
  for (const name of skills.keys()) {
    // On a system that ignores case, another case of the name is the same entry: left to its owner.
    if (exact.has(name) || taken.has(folded(name))) continue;
    makeLink(folders, name, calls);
  }
}

/**
 * Makes the bot's skills, in its folder `folder`, what its agent's program finds in both places,
 * each place on its own. It writes only where something differs. Answers what it left as it was;
 * a place that cannot be made, listed or written (a link refused among them) is answered whole.
 */
export function linkSkills(folder: string, calls: SkillCalls = SYSTEM_CALLS): LeftSkill[] {
  const skills = skillsOf(folder, calls);
  const left: LeftSkill[] = [];
  for (const place of SKILL_PLACES) {
    try {
      linkPlace(folder, place, skills, calls, left);
    } catch {
      left.push(placeLeft(folder, place));
    }
  }
  return left;
}

/** Lets other work run between two folders. */
const yieldNow = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** The bytes of the bot's skills: each measured up to a skill's limits, kept until it changes. */
function skillsBytes(
  folder: string,
  skills: ReadonlyMap<string, string>,
  memory: SkillMemory,
  calls: SkillCalls,
  budget: { left: number },
): number {
  let total = 0;
  for (const [name, stamp] of skills) {
    const kept = memory.sizes.get(name);
    let bytes = kept?.stamp === stamp ? kept.bytes : undefined;
    if (bytes === undefined) {
      try {
        bytes = measure(folder, ["skills", name], calls, budget).bytes;
      } catch (error) {
        if (error instanceof OutOfBudget) throw error;
        bytes = 0; // Gone since it was listed.
      }
      memory.sizes.set(name, { stamp, bytes });
    }
    total += bytes;
  }
  return total;
}

/**
 * Moves each skill the agent made as a folder of its own in either place into the bot's
 * `skills/`, then links it in both. One that cannot come (its name is refused or is, in any case,
 * a skill of the bot's already; it holds a link or anything but plain files and folders; it is
 * past a limit) is left where it is, answered, and not looked at again until it changes. It looks
 * at no more than `GATHER_ENTRIES` entries and lets other work run between folders.
 */
export async function gatherSkills(
  folder: string,
  memory: SkillMemory,
  calls: SkillCalls = SYSTEM_CALLS,
): Promise<LeftSkill[]> {
  const skills = skillsOf(folder, calls);
  const byFold = new Set([...skills.keys()].map(folded));
  const left: LeftSkill[] = [];
  const budget = { left: GATHER_ENTRIES };
  if (memory.refused.size > MEMORY_MAX) memory.refused.clear();
  if (memory.sizes.size > MEMORY_MAX) memory.sizes.clear();
  let total: number | undefined;
  let moved = false;
  try {
    for (const place of SKILL_PLACES) {
      let folders: Folder[] | undefined;
      let names: string[];
      try {
        folders = walk(folder, place, false);
        names = folders === undefined ? [] : namesIn(folders, calls);
      } catch {
        left.push(placeLeft(folder, place));
        continue;
      }
      if (folders === undefined) continue;
      for (const name of names) {
        if (budget.left <= 0) throw new OutOfBudget();
        budget.left -= 1;
        const path = join(last(folders), name);
        const entry = entryAt(path);
        if (!entry?.isDirectory() || entryAt(join(path, "SKILL.md"))?.isFile() !== true) continue;
        const key = keyOf(entry);
        if (memory.refused.get(key) === stampOf(entry)) continue;
        const leave = () => {
          memory.refused.set(key, stampOf(entry));
          left.push({ reason: "agent-skill", name, path: `${place.join("/")}/${name}`, key });
        };
        if (!isSkillName(name) || byFold.has(folded(name))) {
          leave();
          continue;
        }
        await yieldNow();
        let size: Measure;
        try {
          size = measure(folder, [...place, name], calls, budget);
          total ??= skillsBytes(folder, skills, memory, calls, budget);
        } catch (error) {
          if (error instanceof OutOfBudget) throw error;
          continue; // Changed while it was looked at: the next turn's end looks again.
        }
        if (!size.fits || total + size.bytes > BOT_SKILLS_MAX_BYTES) {
          leave();
          continue;
        }
        try {
          const into = walk(folder, ["skills"], true) as Folder[];
          const to = join(last(into), name);
          confirmFolders(folders);
          const now = entryAt(path);
          if (entryAt(to) !== undefined || now?.dev !== entry.dev || now.ino !== entry.ino) {
            continue;
          }
          renameSync(path, to);
          confirmFolders(into);
        } catch {
          continue; // The next turn's end tries again.
        }
        byFold.add(folded(name));
        total += size.bytes;
        moved = true;
      }
    }
  } catch (error) {
    if (!(error instanceof OutOfBudget)) throw error;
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

/** A short name for a set of left entries, so the same set is said once. */
export const leftDigest = (left: readonly LeftSkill[]): string =>
  createHash("sha256")
    .update(left.map((each) => `${each.reason}:${each.key}:${each.path}`).join("\n"))
    .digest("hex")
    .slice(0, 32);
