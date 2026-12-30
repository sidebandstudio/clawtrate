// Skills a bot learns as it works. Its own skills (`listBotFiles`: `skills/<name>/SKILL.md`, or one
// its agent wrote as a folder of its own where its program looks) are read whole, every file
// (`skill-files.ts`), as a turn begins and again as it ends. An app save updates only what it wrote
// in the starting copy. A change gets a line in the task (`skill-learned`) with Undo. What the
// changed files of a changed skill were before is kept in the record (`skill_changes`), never sent.
// A skill's folder that lost its `SKILL.md` and still has files is read too, so a turn that takes the
// file away, or puts it back, changed the skill and made none. When both places the agents' programs
// look hold a real folder of one skill, each copy is read and compared on its own; one line tells of
// those a turn changed, and its Undo puts back each of them (one row of the record each).
//
// Undo (`bot.skill.undo`) archives and never deletes: a new skill's folder moves to
// `archive/skills/<name>-<time>` and the engine's links to it go from where the agents' programs
// look; a changed skill gets back every file the turn changed or removed, and each file that takes
// the place of, or that the turn added, goes to the same path in `archive/skills/<name>-<time>/`.
// Undo is refused once any file of the skill changed again. A new skill moves in one step at any
// size: one not known whole is held to its listing instead (`LISTED`). A change Undo could not bring
// back whole, such as one to a skill too large to read, gets its line with `noUndo`: this app offers
// none there, and one from before it is refused.
import { nameInWords } from "@clawtrate/core";
import { renameSync, rmdirSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import {
  asMessage,
  BotError,
  confirmFolders,
  entryAt,
  readSteadyBytes,
  walk,
  writeFile,
} from "./files.ts";
import {
  isOther,
  mainSum,
  readSkillFiles,
  skillHash,
  sumOf,
  type NotWhole,
  type Room,
  type SeenFiles,
  type SkillFiles,
} from "./skill-files.ts";
import {
  folded,
  isEngineSkillEntry,
  isSkillName,
  listUpTo,
  PLACE_ENTRIES_MAX,
  SKILL_PLACES,
} from "./skills.ts";
import {
  BOT_COPY_MAX_BYTES,
  BOT_FILE_MAX_BYTES,
  listBotFiles,
  readBotFile,
  SKILL_MAX_BYTES,
} from "./index.ts";
import type { Decider, Payload, Projector, Reader } from "../types.ts";

/** Why Undo is refused when the skill is not as the turn left it. */
export const SKILL_CHANGED_SINCE =
  "That skill changed after this, so Undo would lose the newer text. It was left as it is.";
/** Why Undo is refused for a change already undone, or one the record no longer has. */
export const SKILL_NOTHING_TO_UNDO = "There is nothing to undo.";
/** Why Undo is refused for a skill, or a change to one, past a limit. */
export const SKILL_TOO_LARGE_TO_UNDO = "That skill is too large to undo.";
/** Why Undo is refused for a change to something the engine never opens, such as a link. */
export const SKILL_CANT_UNDO = "That change can't be undone.";

/** The files and folders of a bot's skills that are listed, all together. */
export const SKILLS_LISTED_MAX = 20_000;
/** The files and folders of a bot's skills that are read, all together. */
export const SKILLS_FILES_MAX = 2000;
/** The most the record keeps of one change, in bytes: as much as the largest `SKILL.md`. */
export const SKILL_CHANGE_MAX_BYTES = BOT_FILE_MAX_BYTES;

/** All of a skill's files as read, with one hash of them. */
interface WholeSkill extends SkillFiles {
  hash: string;
  /** The bytes of each file small enough for the record to keep. */
  bytes: Map<string, Uint8Array>;
}

/** A skill as seen: its `SKILL.md`, in the bot's folder, its listing's hash and its files (`SeenFiles`). */
export interface SeenSkill {
  path: string;
  listed: string | null;
  listedAll: boolean;
  /** Its `SKILL.md`'s `sum`; null for a folder that has none, which is no skill now. */
  main: string | null;
  whole: WholeSkill | NotWhole;
  /**
   * Its copy in the other place the agents' programs look, when that is a real folder of its own;
   * null for one not known now.
   */
  second?: SeenSkill | null;
}

/**
 * A skill a turn made or changed; `before` is what a changed one's files were (`Before`), as JSON.
 * With `copies`, the turn changed each of the skill's copies as each says, `change` is the line's and
 * the rest is the first copy's.
 */
export interface LearnedSkill extends SkillChange {
  name: string;
  copies?: SkillChange[];
}

/** What a turn did to one copy of a skill, as one row of the record keeps it. */
export interface SkillChange {
  path: string;
  change: "made" | "changed";
  /**
   * `WHOLE` and the hash of the whole skill, `LISTED` and its listing's for a made one not known
   * whole, or `NO_UNDO` and why there is none; from an engine before that, the hash of its
   * `SKILL.md`'s text.
   */
  hash: string;
  /** From an engine before whole skills, the earlier text of its `SKILL.md`. */
  before: string | null;
  /** Undo could not bring all of it back, so there is none. */
  noUndo?: true;
}

/** What a turn changed in a skill, each path from the skill's folder. */
interface Before {
  files: {
    path: string;
    /** The file as it was; null for one the turn added. */
    was: { sum: string; mode: number; base64: string } | null;
    /** Its `sum` as the turn left it; null for one the turn removed. */
    left: string | null;
  }[];
  /** The folders the turn added, and those it removed. */
  added: string[];
  removed: string[];
}

const WHOLE = "whole:";
/**
 * This misses what a listing does: a file written since that kept its id, size and time. It moves to
 * the archive with the rest.
 */
const LISTED = "listed:";
const NO_UNDO = "no-undo:";
const SKILL_FILE = /^(?:skills|\.claude\/skills|\.agents\/skills)\/([^/]+)\/SKILL\.md$/;

/**
 * The bot's own skills now, by name; the first place that has one, as `listBotFiles` orders them,
 * else a folder of one that lost its `SKILL.md`. Null for one not known at all now, such as one that
 * changed as it was read. A skill with a real folder in both places the agents' programs look has the
 * other as its `second`. Every first copy with a `SKILL.md` is read before anything else.
 */
export function readSkills(root: string, id: string): Map<string, SeenSkill | null> {
  const folder = join(root, id);
  const found = new Map<string, string[]>();
  const add = (name: string, path: string) => found.set(name, [...(found.get(name) ?? []), path]);
  for (const { name: path } of listBotFiles(root, id)) {
    const name = SKILL_FILE.exec(path)?.[1];
    if (name !== undefined) add(name, path);
  }
  const bare = new Set<string>();
  for (const [name, path] of withoutMain(folder)) {
    add(name, path);
    bare.add(path);
  }
  const seen = new Map<string, SeenSkill | null>();
  const room = { listed: SKILLS_LISTED_MAX, files: SKILLS_FILES_MAX, bytes: BOT_COPY_MAX_BYTES };
  const sorted = [...found].sort(([a], [b]) => (a < b ? -1 : 1));
  const later: (() => void)[] = [];
  for (const [name, [first, second]] of sorted) {
    const firstCopy = () => {
      const copy = readCopy(folder, first!, room);
      if (!isEmpty(copy)) seen.set(name, copy);
    };
    if (bare.has(first!)) later.push(firstCopy);
    else firstCopy();
    // Only the two places the agents' programs look have a skill twice.
    if (second === undefined || !isPlaced(first!) || !isPlaced(second)) continue;
    later.push(() => {
      const skill = seen.get(name);
      if (!skill) return;
      const copy = readCopy(folder, second, room);
      if (!isEmpty(copy)) skill.second = copy;
    });
  }
  for (const each of later) each();
  return seen;
}

const isPlaced = (path: string): boolean => path.startsWith(".");
/** A folder with no `SKILL.md` and no files left is no skill's: gone. */
const isEmpty = (copy: SeenSkill | null): boolean =>
  copy?.main === null && typeof copy.whole === "object" && copy.whole.files.size === 0;

/** One copy of a skill, by the path its `SKILL.md` has or would have; null when it is not known. */
function readCopy(folder: string, path: string, room: Room): SeenSkill | null {
  try {
    const skill = walk(folder, path.split("/").slice(0, -1), false);
    if (skill === undefined) return null;
    const bare = entryAt(join(skill.at(-1)!.path, "SKILL.md")) === undefined;
    const bytes = new Map<string, Uint8Array>();
    let files: SeenFiles;
    try {
      files = readSkillFiles(skill, room, (file, data) => {
        if (data.length <= SKILL_CHANGE_MAX_BYTES) bytes.set(file, data);
      });
    } catch {
      files = { listed: null, listedAll: false, whole: "other" }; // It changed as it was listed.
    }
    const { whole, ...listing } = files;
    if (typeof whole === "string") {
      return { path, ...listing, main: bare ? null : mainSum(skill), whole };
    }
    const main = whole.files.get("SKILL.md")?.sum ?? null;
    if ((main === null) !== bare) return null; // Its `SKILL.md` came or went as it was read.
    return { path, ...listing, main, whole: { ...whole, bytes, hash: hashOf(whole) } };
  } catch {
    return null; // Gone or replaced as it was read: not known, so never this turn's.
  }
}

/**
 * Each real folder with a name of a skill where one is kept, `skills/` and the places the agents'
 * programs look, that holds no `SKILL.md`: by its name and the path its `SKILL.md` would have. None in
 * a place at a name of a folder in `skills/`, in any case or form, which is in the way there.
 */
function withoutMain(folder: string): [name: string, path: string][] {
  const found: [string, string][] = [];
  const own = new Set<string>();
  for (const place of [["skills"], ...SKILL_PLACES]) {
    let at: string;
    let names: string[];
    try {
      const folders = walk(folder, place, false);
      if (folders === undefined) continue;
      at = folders.at(-1)!.path;
      names = listUpTo(at, PLACE_ENTRIES_MAX);
    } catch {
      continue; // Can't be read: nothing in it is known.
    }
    for (const name of names) {
      try {
        if (!isSkillName(name) || entryAt(join(at, name))?.isDirectory() !== true) continue;
        if (place.length === 1) own.add(folded(name));
        else if (own.has(folded(name))) continue;
        if (entryAt(join(at, name, "SKILL.md")) !== undefined) continue;
        found.push([name, [...place, name, "SKILL.md"].join("/")]);
      } catch {
        // Can't be looked at: not known.
      }
    }
  }
  return found;
}

const sumsOf = (files: SkillFiles["files"]): Map<string, string> =>
  new Map([...files].map(([path, { sum }]) => [path, sum]));
const hashOf = ({ files }: SkillFiles): string => WHOLE + skillHash(sumsOf(files));

/**
 * A person saved just SKILL.md. Keep the turn's other files and their old bytes, including
 * the absence of any the turn added. Take the text from the save, even if the bot has already
 * written again. The listing includes the old file's inode and can no longer be compared.
 */
export function withSavedMain(
  name: string,
  before: SeenSkill | null | undefined,
  text: string,
  now: SeenSkill | null | undefined,
): SeenSkill | null {
  if (before === null) return null;
  const path = `skills/${name}/SKILL.md`;
  const was = before?.path === path ? before : undefined;
  const data = Buffer.from(text);
  const main = sumOf(data, 0); // writeBotFile creates a file with no execute bits.
  const base = { ...was, path, main, listed: null, listedAll: false };
  if (typeof was?.whole === "string") return { ...base, whole: was.whole };
  const files = new Map(was?.whole.files);
  const folders = was?.whole.folders ?? new Set<string>();
  const bytes = new Map(was?.whole.bytes);
  const seen = now?.path === path && typeof now.whole !== "string" ? now.whole : undefined;
  const saved = seen?.files.get("SKILL.md");
  files.set("SKILL.md", { sum: main, mode: saved?.sum === main ? saved.mode : 0o600 });
  bytes.set("SKILL.md", data);
  const hash = hashOf({ files, folders });
  return { ...base, whole: { files, folders, bytes, hash } };
}

/** What Undo needs to bring `was` back from `now`, or why it could not bring it all back. */
function beforeOf(was: WholeSkill, now: WholeSkill): Before | NotWhole {
  const files: Before["files"] = [];
  let kept = 0;
  for (const path of new Set([...was.files.keys(), ...now.files.keys()])) {
    const [old, left] = [was.files.get(path), now.files.get(path)];
    if (old?.sum === left?.sum) continue;
    if (left !== undefined && isOther(left)) return "other";
    if (old === undefined) {
      files.push({ path, was: null, left: left!.sum });
      continue;
    }
    if (isOther(old) || now.folders.has(path)) return "other";
    const bytes = was.bytes.get(path);
    kept += bytes?.length ?? 0;
    if (bytes === undefined || kept > SKILL_CHANGE_MAX_BYTES) return "large";
    const base64 = Buffer.from(bytes).toString("base64");
    files.push({ path, was: { sum: old.sum, mode: old.mode, base64 }, left: left?.sum ?? null });
  }
  const added = [...now.folders].filter((path) => !was.folders.has(path));
  const removed = [...was.folders].filter((path) => !now.folders.has(path));
  return { files, added, removed };
}

/** What a skill as seen is told apart by, with none of its text; `hash` is null when not known whole. */
interface SkillMark {
  hash: string | null;
  listed: string | null;
  main: string | null;
  /** Its `second` that is a skill, if any. */
  second?: SkillMark | null;
}

/** A bot's skills by name, as told apart later; null for one not known at all. */
export type SkillMarks = ReadonlyMap<string, SkillMark | null>;

const markOf = ({ listed, main, whole }: SeenSkill): SkillMark => ({
  hash: typeof whole === "string" ? null : whole.hash,
  listed,
  main,
});

/** A skill's mark with its second copy's; a copy with no `SKILL.md` is no skill to a program. */
const withSecond = (skill: SeenSkill): SkillMark => {
  const { second } = skill;
  if (second === undefined || second?.main === null) return markOf(skill);
  return { ...markOf(skill), second: second && markOf(second) };
};

export const skillMarks = (seen: ReadonlyMap<string, SeenSkill | null>): SkillMarks =>
  new Map(
    [...seen].flatMap(([name, skill]): [string, SkillMark | null][] =>
      skill?.main === null ? [] : [[name, skill && withSecond(skill)]],
    ),
  );

/**
 * Whether a skill changed between two looks: by its files where both know them, else by its
 * `SKILL.md` and, where both have one, its listing.
 */
const isChanged = (was: SkillMark, now: SkillMark): boolean => {
  if (was.hash !== null && now.hash !== null) return was.hash !== now.hash;
  const listed = was.listed !== null && now.listed !== null;
  return was.main !== now.main || (listed && was.listed !== now.listed);
};

/** Whether a skill, or its second copy, was added, removed or changed, as `skillsChanged` tells. */
const markChanged = (
  old: SkillMark | null | undefined,
  mark: SkillMark | null | undefined,
): boolean => {
  if (old === undefined || mark === undefined) return old !== mark;
  if (mark === null) return false;
  if (old === null || (old.listed === null && mark.listed !== null)) return true;
  return isChanged(old, mark) || markChanged(old.second, mark.second);
};

/**
 * Whether any skill, or a copy of one, was added, removed or changed since `was`. What is not known
 * now is not taken as changed: the next look tells. What was not known then is, once it is.
 */
export function skillsChanged(was: SkillMarks, now: SkillMarks): boolean {
  if (was.size !== now.size) return true;
  return [...now].some(([name, mark]) => markChanged(was.get(name), mark));
}

/**
 * What a turn made or changed, from the skills as it began and as it ended, each with what Undo needs
 * or `noUndo`. One it removed is not, nor one not known at either end, nor a folder with no
 * `SKILL.md` at either end. A skill with one copy at each end is that copy, wherever it is; else each
 * copy is compared with the one in its place, and one the turn added to a skill is archived by Undo.
 * A copy removed is not said.
 */
export function learnedSkills(
  before: ReadonlyMap<string, SeenSkill | null>,
  after: ReadonlyMap<string, SeenSkill | null>,
): LearnedSkill[] {
  return [...after].flatMap(([name, now]): LearnedSkill[] => {
    const was = before.get(name);
    if (now === null || was === null) return [];
    const [olds, nows] = [was === undefined ? [] : copiesOf(was), copiesOf(now)];
    // A copy not known at either end could be any of them.
    const unsure = was?.second === null || now.second === null;
    const copies = nows.flatMap((copy) => {
      const old =
        olds.length === 1 && nows.length === 1
          ? olds[0]
          : olds.find((each) => each.path === copy.path);
      if (old === undefined && unsure) return [];
      const change = copyChange(old, copy);
      return change === undefined ? [] : [change];
    });
    const [first] = copies;
    if (first === undefined) return [];
    const change = was === undefined ? "made" : "changed";
    if (copies.length === 1 && first.change === change) return [{ name, ...first }];
    const noUndo = copies.some((copy) => copy.noUndo === true);
    return [{ name, ...first, change, ...(noUndo && { noUndo }), copies }];
  });
}

const copiesOf = (skill: SeenSkill): SeenSkill[] =>
  skill.second ? [skill, skill.second] : [skill];

/** What a turn did to one copy of a skill, from `was`, none when it is new, to `now`. */
function copyChange(was: SeenSkill | undefined, now: SeenSkill): SkillChange | undefined {
  if (now.main === null && (was === undefined || was.main === null)) return undefined;
  if (was !== undefined && !isChanged(markOf(was), markOf(now))) return undefined;
  const learned = { path: now.path, change: was === undefined ? "made" : "changed" } as const;
  const without = (why: NotWhole): SkillChange => ({
    ...learned,
    hash: NO_UNDO + why,
    before: null,
    noUndo: true,
  });
  if (was === undefined && typeof now.whole === "string" && now.listedAll) {
    return { ...learned, hash: LISTED + now.listed, before: null };
  }
  if (was?.whole === "large" || now.whole === "large") return without("large");
  if (was?.whole === "other" || now.whole === "other") return without("other");
  const { hash } = now.whole;
  if (was === undefined) return { ...learned, hash, before: null };
  const kept = beforeOf(was.whole, now.whole);
  if (typeof kept === "string") return without(kept);
  return { ...learned, hash, before: JSON.stringify(kept) };
}

/** The parts of a skill's file in the bot's folder, or a refusal for any other path. */
function partsOf(name: string, path: string): string[] {
  const parts = path.split("/");
  if (SKILL_FILE.exec(path)?.[1] !== name || !isSkillName(name)) {
    throw new BotError("invalid", "not a skill's file");
  }
  return parts;
}

const changedSince = () => new BotError("invalid", asMessage(SKILL_CHANGED_SINCE));

/**
 * Undoes `change` in the bot's folder at `at`: archives a made skill, or puts a changed one's
 * earlier files back and archives what they replace; each of its `copies`, when it has them, each
 * archived a millisecond after the one before. Refused, with nothing changed, unless each is as the
 * turn left it, or as an Undo of this change that was cut short left it.
 */
export function undoLearned(root: string, id: string, change: LearnedSkill, at: number): void {
  const { name, copies = [change] } = change;
  // Copies to archive go last: one whose files are only partly back can be undone again, one that
  // has moved away can't.
  const undos = [...copies]
    .sort((a, b) => Number(a.before === null) - Number(b.before === null))
    .map((copy, index) => undoOf(root, id, { ...copy, name }, at + index));
  for (const undo of undos) undo();
}

/** Keep the full name and time. Use one letter for the copy when the longest suffix won't fit. */
export function archiveKey(name: string, at: number, suffix = ""): string {
  const stem = `${name}-${Math.floor(at)}`;
  return stem + (Buffer.byteLength(stem) + "-claude".length > 255 ? suffix.slice(1, 2) : suffix);
}

/** Two installations of the same name. Only take the second if we can compare every file. */
export function installedCopies(
  root: string,
  id: string,
  shown: LearnedSkill,
  other: string,
  at: number,
) {
  const folder = join(root, id);
  const whole = (path: string) => readWhole(folder, partsOf(shown.name, path).slice(0, -1));
  let matching: string | undefined;
  try {
    const a = whole(shown.path);
    const b = whole(other);
    if (
      a.hash === b.hash &&
      ![...a.files.values(), ...b.files.values()].some(isOther) &&
      a.folders.size === b.folders.size &&
      [...a.folders].every((path) => b.folders.has(path))
    )
      matching = a.hash;
  } catch {
    // An unreadable copy is never known to match.
  }
  const suffix = matching ? "-both" : "-claude";
  const archived = archiveKey(shown.name, at, suffix);
  if (!matching) return { archived, move: undoOf(root, id, shown, at, suffix) };
  // Check both before moving either, and check the whole folder again at each move.
  if (readBotFile(root, id, shown.path).hash !== shown.hash) throw changedSince();
  const first = undoOf(root, id, { ...shown, hash: matching }, at, suffix);
  const second = undoOf(root, id, { ...shown, path: other, hash: matching }, at, "-other");
  return {
    archived,
    move() {
      first();
      try {
        second();
      } catch (error) {
        const back = join(folder, ...shown.path.split("/").slice(0, -1));
        if (!entryAt(back)) renameSync(join(folder, "archive", "skills", archived), back);
        throw error;
      }
    },
  };
}

/** What undoes one copy's change once every copy was checked; refused now when it can't be. */
function undoOf(
  root: string,
  id: string,
  change: LearnedSkill,
  at: number,
  suffix = "",
): () => void {
  if (change.hash.startsWith(NO_UNDO)) {
    const large = change.hash === `${NO_UNDO}large`;
    throw new BotError("invalid", asMessage(large ? SKILL_TOO_LARGE_TO_UNDO : SKILL_CANT_UNDO));
  }
  const parts = partsOf(change.name, change.path);
  const folder = join(root, id);
  const kept = archiveKey(change.name, at, suffix);
  const whole = change.hash.startsWith(WHOLE);
  const unchanged = () => {
    const hash = whole
      ? readWhole(folder, parts.slice(0, -1)).hash
      : change.hash.startsWith(LISTED)
        ? listedNow(folder, parts.slice(0, -1))
        : readBotFile(root, id, change.path).hash;
    if (hash !== change.hash) throw changedSince();
  };
  if (whole && change.before !== null) {
    return putBack(folder, parts.slice(0, -1), kept, change.hash, JSON.parse(change.before));
  }
  unchanged();
  const archive = walk(folder, ["archive", "skills"], true)!;
  if (entryAt(join(archive.at(-1)!.path, kept)) !== undefined) throw justArchived();
  const skill = walk(folder, parts.slice(0, -1), false);
  if (skill === undefined) throw changedSince();
  const { before } = change;
  if (before === null) {
    return () => {
      unchanged();
      renameSync(skill.at(-1)!.path, join(archive.at(-1)!.path, kept));
      unlinkSkill(folder, change.name);
    };
  }
  return () => {
    // A change an engine before whole skills kept: the text of its `SKILL.md`.
    const replaced = readBotFile(root, id, change.path).text;
    writeFile(walk(folder, ["archive", "skills", kept], true)!, "SKILL.md", replaced);
    writeFile(skill, "SKILL.md", before, unchanged);
  };
}

/** The links the engine made to a skill that left, where the agents' programs look, go with it. */
export function unlinkSkill(folder: string, name: string): void {
  // A matching Windows junction may belong to the person. Leave it pointing at the
  // absent skill. Restoring the skill makes the junction work again.
  if (process.platform === "win32") return;
  for (const place of SKILL_PLACES) {
    const at = join(folder, ...place);
    if (isEngineSkillEntry(at, place, name)) unlinkSync(join(at, name));
  }
}

const justArchived = () => new BotError("invalid", "that skill was just archived");

/**
 * The skill in the bot's `folder` at `parts` as it is now, or the refusal of one that changed. An
 * Undo cut short may have left files of both ends of the turn in it, so there is room for both.
 */
function readWhole(folder: string, parts: string[]): SkillFiles & { hash: string } {
  try {
    const skill = walk(folder, parts, false);
    const read = skill && readSkillFiles(skill, undefined, undefined, 2).whole;
    if (typeof read === "object") return { ...read, hash: hashOf(read) };
  } catch {
    // Not as the turn left it: that could be read whole.
  }
  throw changedSince();
}

/** The skill in the bot's `folder` at `parts` by its listing now, or the refusal of one that changed. */
function listedNow(folder: string, parts: string[]): string {
  try {
    const skill = walk(folder, parts, false);
    // No room for bytes, so none are read.
    const seen = skill && readSkillFiles(skill, { listed: Infinity, files: 0, bytes: 0 });
    if (seen?.listedAll === true) return LISTED + seen.listed;
  } catch {
    // Not as the turn left it: that could be listed.
  }
  throw changedSince();
}

/**
 * What puts back what the skill at `parts` was before a turn, refused now when it can't. It goes a
 * file at a time, each at once: first a copy of every file that will be replaced goes to
 * `archive/skills/<kept>/`, then the files the turn added move there, then the earlier files take
 * their places. So wherever this is cut short, each file is as it was or as the turn left it, and
 * whatever the turn left that is gone from the skill is in the archive. The same change can then be
 * undone again: a file already back is taken as done.
 */
function putBack(
  folder: string,
  parts: string[],
  kept: string,
  hash: string,
  before: Before,
): () => void {
  const now = readWhole(folder, parts);
  const sums = sumsOf(now.files);
  const due = before.files.filter(
    (file) => (sums.get(file.path) ?? null) !== (file.was?.sum ?? null),
  );
  const asLeft = new Map(sums);
  for (const file of before.files) {
    if (due.includes(file)) continue;
    if (file.left === null) asLeft.delete(file.path);
    else asLeft.set(file.path, file.left);
  }
  if (WHOLE + skillHash(asLeft) !== hash) throw changedSince();
  // A folder made since at the name of a file that comes back.
  if (due.some((file) => file.was !== null && now.folders.has(file.path))) throw changedSince();
  if (entryAt(join(folder, "archive", "skills", kept)) !== undefined) throw justArchived();
  return () => putBackNow(folder, parts, kept, before, due);
}

/** Puts back the files `due`, as `putBack` says. */
function putBackNow(
  folder: string,
  parts: string[],
  kept: string,
  before: Before,
  due: Before["files"],
): void {
  const below = (top: string[], path: string, make: boolean) =>
    walk(folder, [...top, ...path.split("/").slice(0, -1)], make);
  const archived = ["archive", "skills", kept];
  /** The bytes of the file `path`, which is still as the turn left it. */
  const asTurnLeft = (path: string, sum: string): { bytes: Uint8Array; mode: number } => {
    const at = below(parts, path, false);
    const entry = at && entryAt(join(at.at(-1)!.path, basename(path)));
    const bytes = entry && readSteadyBytes(at, basename(path), SKILL_MAX_BYTES);
    if (bytes === undefined || sumOf(bytes, entry!.mode) !== sum) throw changedSince();
    return { bytes, mode: entry!.mode & 0o777 };
  };
  for (const { path, was, left: sum } of due) {
    if (was === null || sum === null) continue;
    const { bytes, mode } = asTurnLeft(path, sum);
    writeFile(below(archived, path, true)!, basename(path), bytes, undefined, mode);
  }
  for (const { path, was, left: sum } of due) {
    if (was !== null) continue;
    const to = below(archived, path, true)!;
    asTurnLeft(path, sum!);
    const from = below(parts, path, false)!;
    renameSync(join(from.at(-1)!.path, basename(path)), join(to.at(-1)!.path, basename(path)));
    confirmFolders([...from, ...to]);
  }
  // Deepest first. One that holds something else, such as a program's leftovers, stays.
  for (const path of [...before.added].sort().reverse()) {
    try {
      const at = below(parts, path, false);
      if (at !== undefined) rmdirSync(join(at.at(-1)!.path, basename(path)));
    } catch {
      // Not empty, or already gone.
    }
  }
  for (const { path, was, left: sum } of due) {
    if (was === null) continue;
    const at = below(parts, path, true)!;
    const unchanged = () => {
      if (sum !== null) asTurnLeft(path, sum);
      else if (entryAt(join(at.at(-1)!.path, basename(path))) !== undefined) throw changedSince();
    };
    const bytes = Buffer.from(was.base64, "base64");
    writeFile(at, basename(path), bytes, unchanged, was.mode);
  }
  for (const path of before.removed) walk(folder, [...parts, ...path.split("/")], true);
}

const text = (payload: Payload, key: string): string | undefined => {
  const value = payload[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** What a line says of a learned skill, as the task's text holds it. */
export const learnedText = (name: string, change: "made" | "changed"): string =>
  change === "made"
    ? `Learned a skill: ${nameInWords(name)}`
    : `Updated the skill ${nameInWords(name)}`;

export const LEARNED_DECIDERS: Record<string, Decider> = {
  /**
   * The runner's, at a turn's end: a skill the turn made or changed, said in a line in its task; with
   * `copies`, each copy it changed has its own row.
   */
  "turn.skill.learned"(state, command, newId) {
    const { payload } = command;
    const [taskId, turnId, botId, name] = ["taskId", "turnId", "botId", "name"].map((key) =>
      text(payload, key),
    );
    const { change } = payload;
    const task = taskId === undefined ? undefined : state.task(taskId);
    const listed = Array.isArray(payload.copies) ? (payload.copies as unknown[]) : [payload];
    const copies = listed.flatMap((each) => {
      const copy = typeof each === "object" && each !== null ? (each as Payload) : {};
      const [path, hash] = [text(copy, "path"), text(copy, "hash")];
      const { change, before } = copy;
      const noUndo = copy.noUndo === true;
      const valid =
        path !== undefined &&
        SKILL_FILE.exec(path)?.[1] === name &&
        hash !== undefined &&
        ((change === "made" && before === null) ||
          (change === "changed" && (noUndo ? before === null : typeof before === "string")));
      return valid ? [{ path, change, hash, before, noUndo }] : [];
    });
    const valid =
      task !== undefined &&
      task.botId === botId &&
      turnId !== undefined &&
      name !== undefined &&
      isSkillName(name) &&
      (change === "made" || change === "changed") &&
      copies.length === listed.length &&
      copies.length >= 1 &&
      copies.length <= SKILL_PLACES.length &&
      new Set(copies.map((copy) => copy.path)).size === copies.length;
    if (!valid) return { events: [], effects: [] };
    const changeIds = copies.map(() => newId());
    const messageId = newId();
    const noUndo = copies.some((copy) => copy.noUndo);
    const line = {
      ...{ kind: "skill-learned", botId, turnId, changeId: changeIds[0], name, change },
      undone: false,
      // An app from before this offers Undo all the same, and it is refused.
      ...(noUndo && { noUndo }),
    };
    return {
      events: [
        // No task: what it keeps, the earlier text among it, is never sent to an app.
        ...copies.map(({ path, change, hash, before }, index) => ({
          kind: "skill.learned",
          payload: {
            ...{ changeId: changeIds[index], botId, taskId, turnId, messageId, name, path, change },
            ...{ hash, before },
          },
        })),
        {
          kind: "message.sent",
          taskId: task.id,
          payload: {
            messageId,
            role: "system",
            text: learnedText(name, change),
            status: "whole",
            ordinal: (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1,
            line,
          },
        },
      ],
      effects: [],
    };
  },

  /** The engine's, once `bot.skill.undo` archived the change: its line says so. */
  "skill.undo"(state, command) {
    const { changeId, messageId } = command.payload;
    const message = typeof messageId === "string" ? state.message(messageId) : undefined;
    const line = message?.line;
    if (line?.kind !== "skill-learned" || line.changeId !== changeId || line.undone) {
      return { refused: SKILL_NOTHING_TO_UNDO };
    }
    return {
      events: [{ kind: "skill.undone", taskId: message!.taskId, payload: { changeId, messageId } }],
      effects: [],
    };
  },
};

export const LEARNED_PROJECTORS: Record<string, Projector> = {
  "skill.learned"(db, event) {
    const p = event.payload;
    db.prepare(
      `INSERT INTO skill_changes (id, bot_id, task_id, turn_id, message_id, name, path, change,
         hash, before_text, changed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      String(p.changeId),
      String(p.botId),
      String(p.taskId),
      String(p.turnId),
      String(p.messageId),
      String(p.name),
      String(p.path),
      String(p.change),
      String(p.hash),
      typeof p.before === "string" ? p.before : null,
      event.occurredAt,
    );
  },
  "skill.undone"(db, event) {
    db.prepare(
      "UPDATE messages SET line_json = json_set(line_json, '$.undone', json('true')) WHERE id = ?",
    ).run(String(event.payload.messageId));
    // Each copy's row of the line, which has one row but for copies.
    db.prepare("UPDATE skill_changes SET undone = 1 WHERE message_id = ?").run(
      String(event.payload.messageId),
    );
    db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  },
};

export const LEARNED_READERS: Record<string, Reader> = {
  /** One learned skill's change as the record keeps it, with each copy's of its line, while it can be undone. */
  "skill.change"(db, payload) {
    const row = db
      .prepare("SELECT * FROM skill_changes WHERE id = ? AND undone = 0")
      .get(String(payload.changeId));
    if (row === undefined) return { refused: SKILL_NOTHING_TO_UNDO };
    const rows = db
      .prepare("SELECT * FROM skill_changes WHERE message_id = ? ORDER BY rowid")
      .all(String(row.message_id));
    const changeOf = (row: Record<string, unknown>): SkillChange => ({
      path: String(row.path),
      change: String(row.change) as LearnedSkill["change"],
      hash: String(row.hash),
      before: row.before_text == null ? null : String(row.before_text),
    });
    const change: LearnedSkill = { name: String(row.name), ...changeOf(row) };
    return {
      value: {
        botId: String(row.bot_id),
        taskId: String(row.task_id),
        messageId: String(row.message_id),
        change: rows.length > 1 ? { ...change, copies: rows.map(changeOf) } : change,
      },
    };
  },
};
