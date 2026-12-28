// Puts a skill an import copies into a bot's `skills/`, whole or not at all: it is built beside the
// others under a temporary name, and renamed into its place once every file is there. A bot's skill
// that already has the name gives way only when the new one has every file of it, the same byte for
// byte, as one an earlier import didn't finish. It moves aside, is compared again there, where no
// write by its name can reach it, and goes once the new one is in its place. Any other stays as it
// is: nobody can tell who changed it.
//
// So wherever this is cut short, the bot has the old skill or the new one whole, in its place or
// under a name of the import's own, and `tidyImported` puts that right. The two names share an id:
// while the new skill still has its own, it isn't in its place, and the old one belongs there. Once
// it is, the old one is only a rest to remove, and is never put back.
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import {
  codeOf,
  confirmFolders,
  entryAt,
  flushFolder,
  idAt,
  isDeviceName,
  seeFolder,
  walk,
  writeNewFile,
  type Folder,
} from "../bots/files.ts";
import { isOther, readSkillFiles } from "../bots/skill-files.ts";

/** The ids of the bot's folder, as its caller checked it. */
type Whole = NonNullable<Folder["whole"]>;

/** A name the import alone gives; no list of a bot's skills or files shows it. */
const tempName = (what: "new" | "old", name: string, id: string): string =>
  `.import-${what}-${name}.${id}.tmp`;
const OWN = /^\.import-(new|old)-(.+)\.([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.tmp$/;

/** The folders in `at` under the import's own names, `isWaiting` for an old skill to put back. */
function ownIn(
  at: string,
): { path: string; isNew: boolean; name: string; id: string; isWaiting: boolean }[] {
  const found = readdirSync(at).flatMap((entry) => {
    const [, what, name, id] = OWN.exec(entry) ?? [];
    const path = join(at, entry);
    return name !== undefined && id !== undefined && entryAt(path)?.isDirectory() === true
      ? [{ path, isNew: what === "new", name, id }]
      : [];
  });
  const unplaced = new Set(found.filter(({ isNew }) => isNew).map(({ id }) => id));
  return found.map((each) => ({ ...each, isWaiting: !each.isNew && unplaced.has(each.id) }));
}

/** How many times as many files as a skill Undo keeps are compared, so most skills can be. */
const COMPARED = 10;

/**
 * Whether every file and folder of the skill `a` is in the skill `b` too, the same byte for byte. It
 * fails when a folder on the way is another by now, as that says nothing about either skill.
 */
function isWithin(skills: readonly Folder[], a: string, b: string): boolean {
  const is = compared(skills, a, b);
  confirmFolders(skills);
  return is;
}

function compared(skills: readonly Folder[], a: string, b: string): boolean {
  const read = (name: string) => {
    const folder = seeFolder(join(skills.at(-1)!.path, name));
    const { whole } = readSkillFiles([...skills, folder!], undefined, undefined, COMPARED);
    return typeof whole === "string" ? undefined : whole;
  };
  try {
    const [mine, other] = [read(a), read(b)];
    if (mine === undefined || other === undefined) return false;
    return (
      [...mine.files].every(
        ([path, file]) => !isOther(file) && other.files.get(path)?.sum === file.sum,
      ) && [...mine.folders].every((path) => other.folders.has(path))
    );
  } catch {
    return false; // It changed as it was read, or it is no folder.
  }
}

/**
 * Its files are in no other place, or no longer needed. One held open, or in a folder that is another
 * by now, is left for the next tidy.
 */
function remove(skills: readonly Folder[], path: string): void {
  try {
    confirmFolders(skills);
    rmSync(path, { recursive: true, force: true });
  } catch {
    // The next tidy looks again.
  }
}

/** Does `work`, which can fail with nothing lost. */
function quietly(work: () => void): void {
  try {
    work();
  } catch {
    // What comes next does without it.
  }
}

/** The files are there without it; only their surviving a power cut is unsure. */
const flush = (path: string): void => quietly(() => flushFolder(path));

/** Moves the bot's own skill at `path` to its archive, when another has its name in `skills/`. */
function toArchive(bot: string, path: string, name: string, now: number, whole?: Whole): void {
  const archive = walk(bot, ["archive", "skills"], true, whole)!;
  const at = archive.at(-1)!.path;
  let time = Math.floor(now);
  while (entryAt(join(at, `${name}-${time}`)) !== undefined) time += 1;
  confirmFolders(archive);
  renameSync(path, join(at, `${name}-${time}`));
}

export interface NewSkill {
  /**
   * Adds a file by its path in the skill. "taken": the disk takes its name, or a folder's on the way,
   * for one already there. "unfit": the system keeps the name for a device.
   */
  add(parts: readonly string[], bytes: Uint8Array): "added" | "taken" | "unfit";
  /**
   * Puts the skill in its place. "same": the bot had all of it; "kept": it has another one. After a
   * failure it can be tried again.
   */
  place(): "placed" | "same" | "kept";
}

/**
 * Starts a skill for the bot whose folder is `bot`, the one with the ids `whole`, to have the name
 * `name`. Every step is held to that folder. What isn't put in its place goes with the next
 * `tidyImported`.
 */
export function newSkill(bot: string, name: string, whole: Whole): NewSkill {
  const skills = walk(bot, ["skills"], true, whole)!;
  const at = skills.at(-1)!.path;
  const id = randomUUID();
  const temp = tempName("new", name, id);
  const path = join(at, temp);
  mkdirSync(path);
  const own = [...skills, seeFolder(path)!];
  const folders = new Set([path]);
  return {
    add(parts, bytes) {
      if (parts.some(isDeviceName)) return "unfit";
      let folder = path;
      for (const part of parts.slice(0, -1)) {
        folder = join(folder, part);
        confirmFolders(own);
        const entry = entryAt(folder);
        if (entry === undefined) mkdirSync(folder);
        else if (!entry.isDirectory()) return "taken";
        folders.add(folder);
      }
      confirmFolders(own);
      try {
        writeNewFile(folder, basename(parts.at(-1)!), bytes);
      } catch (error) {
        if (codeOf(error) === "EEXIST") return "taken";
        throw error;
      }
      return "added";
    },

    place() {
      confirmFolders(own);
      for (const folder of folders) flush(folder);
      const place = join(at, name);
      // The bot's own, moved aside by a try before this one or by an import that ended there.
      for (const old of ownIn(at)) {
        if (!old.isWaiting || old.name.toLowerCase() !== name.toLowerCase()) continue;
        if (entryAt(join(at, old.name)) !== undefined) return "kept";
        confirmFolders(skills);
        renameSync(old.path, join(at, old.name));
      }
      if (entryAt(place) === undefined) {
        renameSync(path, place);
        flush(at);
        return "placed";
      }
      const had = idAt(place);
      // As the listing gives it: where case is ignored, another case's folder is another skill.
      if (!readdirSync(at).includes(name) || !isWithin(skills, name, temp)) return "kept";
      if (isWithin(skills, temp, name)) return "same";
      const aside = tempName("old", name, id);
      const old = join(at, aside);
      renameSync(place, old);
      let isPlaced = false;
      try {
        // Another may have come to its place since the last look: what was moved is then that one.
        const moved = idAt(old);
        if (moved?.dev === had?.dev && moved?.ino === had?.ino && isWithin(skills, aside, temp)) {
          renameSync(path, place);
          isPlaced = true;
        }
      } finally {
        if (!isPlaced && entryAt(old) !== undefined) {
          // The new one beside it is what tells a tidy that it goes back. Where that isn't, as in
          // another folder that came to the bot's path, an empty one says so while no move works.
          const isAlone = entryAt(path) === undefined;
          if (isAlone) quietly(() => mkdirSync(path));
          if (entryAt(place) === undefined) renameSync(old, place);
          else if (isAlone) toArchive(bot, old, name, Date.now());
          if (isAlone) quietly(() => rmdirSync(path));
        }
      }
      confirmFolders(skills);
      if (!isPlaced) return "kept";
      flush(at);
      remove(skills, old);
      return "placed";
    },
  };
}

/**
 * Puts right what an import left in the `skills/` of the bot whose folder is `bot`, by the import's
 * own names alone: a skill moved aside goes back to its place, or to the bot's archive when another
 * took it meanwhile; one whose new skill is in its place goes, and so does one not finished. Only in
 * the folder with the ids `whole`.
 */
export function tidyImported(bot: string, now: number, whole: Whole): void {
  const skills = walk(bot, ["skills"], false, whole);
  if (skills === undefined) return;
  const at = skills.at(-1)!.path;
  const own = ownIn(at);
  // First, as the new skill beside it is what says that it goes back. One that can't go now keeps
  // it, and holds up none of the others.
  const stays = new Set<string>();
  let failure: { error: unknown } | undefined;
  for (const { path, name, id } of own.filter(({ isWaiting }) => isWaiting)) {
    try {
      confirmFolders(skills);
      if (entryAt(join(at, name)) === undefined) renameSync(path, join(at, name));
      else toArchive(bot, path, name, now, whole);
    } catch (error) {
      stays.add(id);
      failure ??= { error };
    }
  }
  for (const { path, id, isWaiting } of own) if (!isWaiting && !stays.has(id)) remove(skills, path);
  if (failure) throw failure.error;
}
