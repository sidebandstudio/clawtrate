// Puts the skills bots share in the folder of each bot they are on for, as the bot's run starts and
// before its program gets any input. A copy is a skill of the bot's own `skills/`, like any other.
//
// The order, for a skill at another version than the bot's copy: the row says which version is on its
// way; the copy is built whole beside the old one under a temporary name; the old one moves aside; the
// new one is renamed into its place; the row says it's there. So wherever that is cut short the folder
// holds the old skill, the new one or none, and the bot's next run finishes it. Each skill is one step
// that nothing else in the engine comes between; other work goes on between two skills.
//
// What the bot or a person changed is never overwritten or deleted. A copy is compared whole, every
// file, before it is touched, and once more after it moved aside, when no write by its name can reach
// it. One that isn't the version it was given stays where it is while the skill is on, and moves to
// the bot's archive once it is off or deleted. A skill of the bot's own under a shared skill's name,
// in any case, in `skills/` or where the agents' programs look, keeps the name.
//
// Nothing here fails a run: why a copy isn't as it should be is kept for the bot (`libraryLeftKey`).
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  asMessage,
  BotError,
  codeOf,
  confirmFolders,
  entryAt,
  flushFolder,
  hashText,
  inTurns,
  isUnfinishedName,
  walk,
  writeNewFile,
  type Folder,
} from "../bots/files.ts";
import { BOT_COPY_MAX_BYTES, linkBotSkills, readBotFile } from "../bots/index.ts";
import { SKILLS_FILES_MAX, SKILLS_LISTED_MAX, unlinkSkill } from "../bots/learned.ts";
import {
  NO_REMOVED_SKILL,
  removeSkill,
  restoreSkill,
  skillBackTaken,
} from "../bots/skill-edits.ts";
import { isOther, readSkillFiles, type Room } from "../bots/skill-files.ts";
import { splitSkill } from "../bots/skill-file.ts";
import {
  agentSkillFiles,
  folded,
  isEngineSkillEntry,
  isSkillName,
  SKILL_PLACES,
} from "../bots/skills.ts";
import type { EngineRecord } from "../record.ts";
import type { FileStore } from "../tools/files.ts";
import type { From } from "../turns/speaker.ts";
import { versionHash, type BotCopy, type CopyRan, type LibraryRows } from "./rows.ts";

/** Once a run's start has taken this long over copies, the rest wait for the bot's next run. */
export const LIBRARY_PLACE_MAX_MS = 2_000;

export const libraryCopyTaken = (name: string): string =>
  `This bot has a skill of its own named ${name}, so the shared one wasn't copied. The shared one comes once the bot's own is renamed or removed.`;
export const LIBRARY_COPY_DISK_FULL =
  "This computer's disk is full, so this skill couldn't be copied to the bot. The bot's next run tries again.";
export const LIBRARY_COPY_UNWRITABLE =
  "The bot's skills folder couldn't be changed, so its copy of this skill was left as it was. The bot's next run tries again.";
export const LIBRARY_COPY_NAME =
  "This skill has a file or folder name this computer can't use, so it wasn't copied to the bot.";
export const LIBRARY_COPY_CHANGING =
  "The bot's copy of this skill was changing as its run started, so it was left as it was. The bot's next run tries again.";
export const LIBRARY_COPY_MISSING =
  "Some of this skill's files are missing, so it wasn't copied to the bot.";
export const LIBRARY_COPY_LATER =
  "Copying took too long, so this skill comes with a later run of the bot.";

/** Why a copy was left as it was, as a person's sentence. */
class CopyLeft extends Error {}

function whyLeft(error: unknown): string {
  if (error instanceof CopyLeft) return error.message;
  const code = codeOf(error);
  if (code === "ENOSPC" || code === "EDQUOT") return LIBRARY_COPY_DISK_FULL;
  if (code === "ENAMETOOLONG" || code === "EINVAL") return LIBRARY_COPY_NAME;
  return LIBRARY_COPY_UNWRITABLE;
}

/**
 * What the bot's `skills/` holds at a name: nothing, a folder with no file of a skill in it, a skill
 * by its files' `versionHash`, something no version is (`changed`), or what can't be told now.
 */
type Held = "none" | "empty" | "changed" | "unknown" | { hash: string };

/** How much one read of the library looks at in the bots' folders: listings, and files read whole. */
export interface LookRoom {
  listed: Room;
  read: Room;
}
/** How many skills a look remembers, so the next one lists them and reads only what changed. */
const LOOKS_MAX = 5_000;

/** A skill of a bot's own, no copy of a shared one. */
export interface OwnSkill {
  botId: string;
  name: string;
  /** In the bot's `skills/`: it can be shared, and changed from an app. */
  editable: boolean;
  /** Null when it can't be read. */
  description: string | null;
  /** One hash of every file, alike for skills alike in all of them; null when it isn't known. */
  hash: string | null;
}

const ASIDE = /^\.old-(.+)\.[0-9a-f-]{36}\.tmp$/;
/** A name the engine alone gives: `old` for a copy moved aside, not yet compared again. */
const tempName = (what: "new" | "old" | "gone", name: string): string =>
  `.${what}-${name}.${randomUUID()}.tmp`;

export interface LibraryCopies {
  /** Whether the bot has a skill of its own by the name, none that is a copy of a shared one. */
  hasOwn(botId: string, name: string): boolean;
  lookRoom(): LookRoom;
  /**
   * Whether the bot's copy was changed since it was given: null when that can't be told now, or not
   * within `room`.
   */
  isChanged(botId: string, copy: Pick<BotCopy, "has" | "placing">, room: LookRoom): boolean | null;
  /** The bot's own skills, one a step. */
  own(botId: string, room: LookRoom): Generator<void, OwnSkill[]>;
  /**
   * Before the run `turnId` of the bot opens its session: each shared skill put, updated or taken out,
   * and what the run begins with kept. With another run of the bot going (`beside`), only the latter.
   * Undefined, with nothing looked at, for a bot no shared skill concerns.
   */
  place(botId: string, turnId: string, beside: boolean): Promise<void> | undefined;
  /**
   * An app's Remove of the bot's skill `name`, when it is a shared one's copy: off for the bot, and out
   * of its folder, a changed copy to its archive. Answers what `restore` takes, or undefined.
   */
  remove(botId: string, name: string, at: number, from?: From): string | undefined;
  /** Undoes that: on again, or a changed copy back as the bot's own. Answers its name, or undefined. */
  restore(botId: string, archived: string, at: number, from?: From): string | undefined;
  /** The bot's `skills/<name>` went to its archive as `archived` by Undo: off for it, if shared. */
  undone(botId: string, name: string, archived: string, at: number, from?: From): void;
  close(): void;
}

export function createCopies(options: {
  record: EngineRecord;
  rows: LibraryRows;
  botsRoot: string;
  store: Pick<FileStore, "read">;
  now: () => number;
}): LibraryCopies {
  const { record, rows, botsRoot, store, now } = options;
  let closed = false;
  /** The last start's work on each bot's folder still going: the next waits for it. */
  const going = new Map<string, Promise<void>>();
  const folderOf = (botId: string) => join(botsRoot, botId);
  const isHere = (botId: string) => record.view((state) => state.bot(botId)?.worksOn) === null;

  const held = (
    botId: string,
    name: string,
    room?: Room,
    place: readonly string[] = ["skills"],
  ): Held => {
    const skills = walk(folderOf(botId), place, false);
    // As the listing gives it: where case is ignored, another case's folder is another skill.
    if (skills === undefined || !readdirSync(skills.at(-1)!.path).includes(name)) return "none";
    if (entryAt(join(skills.at(-1)!.path, name))?.isDirectory() !== true) return "changed";
    try {
      const { whole } = readSkillFiles(walk(folderOf(botId), [...place, name], false)!, room);
      // Past the room there is for a look with nothing to do, it isn't known.
      if (whole === "large" && room !== undefined) return "unknown";
      if (typeof whole === "string") return "changed";
      if (whole.files.size === 0) return "empty";
      const files = [...whole.files];
      if (files.some(([, file]) => isOther(file))) return "changed";
      return {
        hash: versionHash(
          files.map(([path, { sum, mode }]) => ({
            path,
            hash: sum.slice(sum.indexOf(":") + 1),
            size: 0,
            executable: (mode & 0o111) !== 0,
          })),
        ),
      };
    } catch {
      return "unknown"; // It changed as it was listed.
    }
  };
  const isOneOf = (seen: Held, hashes: readonly string[]): boolean =>
    typeof seen === "object" && hashes.includes(seen.hash);
  /** What an unchanged copy is: the version the bot was given, or the one on its way. */
  const givenOf = ({ has, placing }: Pick<BotCopy, "has" | "placing">): string[] =>
    [has, placing].flatMap((version) => (version === null ? [] : [version.hash]));

  /** Whether the bot has something of its own at the name, in any case, wherever its skills are kept. */
  const isTaken = (botId: string, name: string, except: readonly string[] = []): boolean => {
    const folder = folderOf(botId);
    return [["skills"], ...SKILL_PLACES].some((place) => {
      let at: string;
      try {
        const folders = walk(folder, place, false);
        if (folders === undefined) return false;
        at = folders.at(-1)!.path;
      } catch (error) {
        if (place.length === 1) throw error;
        return false; // A link in the way of a place: nothing goes through it.
      }
      return readdirSync(at).some(
        (each) =>
          folded(each) === folded(name) &&
          (place.length === 1 ? !except.includes(each) : !isEngineSkillEntry(at, place, each)),
      );
    });
  };

  /** The engine's links to a skill that left go, unless they lead to another one, as in another case. */
  const unlink = (botId: string, name: string) => {
    if (!existsSync(join(folderOf(botId), "skills", name))) unlinkSkill(folderOf(botId), name);
  };
  const skillsOf = (botId: string): Folder[] => walk(folderOf(botId), ["skills"], true)!;
  const remove = (path: string) => {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch {
      // Held open by a program: the bot's next run looks again.
    }
  };
  /** Moves the entry `from` of `skills/` to the bot's archive, itself and never what a link points at. */
  const archive = (botId: string, skills: Folder[], from: string, as: string) => {
    const to = walk(folderOf(botId), ["archive", "skills"], true)!;
    confirmFolders([...skills, ...to]);
    renameSync(join(skills.at(-1)!.path, from), join(to.at(-1)!.path, as));
  };
  const archiveName = (botId: string, name: string): string => {
    for (let at = Math.floor(now()); ; at++) {
      const as = `${name}-${at}`;
      if (entryAt(join(folderOf(botId), "archive", "skills", as)) === undefined) return as;
    }
  };
  /**
   * Moves an unchanged copy out of the way, compared once more there, where nothing finds it by its
   * name. Answers where it is, or undefined with it back in its place when it changed meanwhile.
   */
  const moveAside = (botId: string, skills: Folder[], name: string, given: string[]) => {
    const at = skills.at(-1)!.path;
    const aside = tempName("old", name);
    confirmFolders(skills);
    renameSync(join(at, name), join(at, aside));
    const seen = held(botId, aside);
    if (seen !== "empty" && !isOneOf(seen, given)) {
      renameSync(join(at, aside), join(at, name));
      return undefined;
    }
    const gone = join(at, tempName("gone", name));
    renameSync(join(at, aside), gone);
    return gone;
  };
  /** What a start cut short left beside the skills. A copy moved aside that isn't any version is kept. */
  const tidy = (botId: string) => {
    const skills = walk(folderOf(botId), ["skills"], false);
    if (skills === undefined) return;
    const at = skills.at(-1)!.path;
    for (const name of readdirSync(at)) {
      if (!isUnfinishedName(name) || !/^\.(new|old|gone)-/.test(name)) continue;
      const own = ASIDE.exec(name)?.[1];
      const seen = own === undefined ? "empty" : held(botId, name);
      if (seen === "unknown") continue;
      if (seen === "empty" || (typeof seen === "object" && rows.isVersion(seen.hash))) {
        remove(join(at, name));
      } else archive(botId, skills, name, archiveName(botId, own!));
    }
  };

  /** Builds the version whole in `skills/` under a temporary name, and answers its path. */
  const build = (botId: string, skills: Folder[], { id, name, hash }: BotCopy["now"]): string => {
    const temp = join(skills.at(-1)!.path, tempName("new", name));
    try {
      mkdirSync(temp);
      confirmFolders(skills);
      const folders = new Set([temp]);
      const kept = rows.files(id);
      for (const file of kept) {
        const path = join(temp, ...file.path.split("/"));
        for (let up = dirname(path); !folders.has(up); up = dirname(up)) folders.add(up);
        mkdirSync(dirname(path), { recursive: true });
        let bytes: Uint8Array;
        try {
          bytes = store.read(file.hash, 0, file.size);
        } catch {
          throw new CopyLeft(LIBRARY_COPY_MISSING);
        }
        if (hashText(bytes) !== file.hash) throw new CopyLeft(LIBRARY_COPY_MISSING);
        writeNewFile(dirname(path), basename(path), bytes);
        if (file.executable) chmodSync(path, 0o755);
      }
      if (kept.length === 0) throw new CopyLeft(LIBRARY_COPY_MISSING);
      for (const folder of folders) flushFolder(folder);
      // As it reads back: a system may take a name for a device, or keep it as another one.
      if (!isOneOf(held(botId, basename(temp)), [hash])) throw new CopyLeft(LIBRARY_COPY_NAME);
      return temp;
    } catch (error) {
      remove(temp);
      throw error;
    }
  };

  /** Puts the skill's current version in place of `old`, the bot's unchanged copy, if any. */
  const put = (botId: string, copy: BotCopy, old: string | undefined): boolean => {
    const { skillId, now: next } = copy;
    // In its own copy's place it takes nobody's name.
    if (old !== next.name && isTaken(botId, next.name, old ? [old] : []))
      throw new CopyLeft(libraryCopyTaken(next.name));
    rows.placing(skillId, botId, next.id);
    const skills = skillsOf(botId);
    const at = skills.at(-1)!.path;
    const temp = build(botId, skills, next);
    let gone: string | undefined;
    try {
      if (old !== undefined) {
        gone = moveAside(botId, skills, old, givenOf(copy));
        if (gone === undefined) {
          rows.placing(skillId, botId, null);
          return false;
        }
      }
      try {
        confirmFolders(skills);
        renameSync(temp, join(at, next.name));
      } catch (error) {
        // The bot runs with what it had.
        if (gone !== undefined) renameSync(gone, join(at, old!));
        gone = undefined;
        throw error;
      }
      confirmFolders(skills);
      flushFolder(at);
      // Its row's name: a start cut short may have moved the old one aside already.
      if (copy.has !== null && copy.has.name !== next.name) unlink(botId, copy.has.name);
      rows.placed(skillId, botId, next.id);
      return true;
    } finally {
      remove(temp);
      if (gone !== undefined) remove(gone);
    }
  };

  /** Takes a skill that is off or deleted out of the bot's folder. */
  const takeOut = (botId: string, copy: BotCopy, name: string, seen: Held): boolean => {
    const { skillId } = copy;
    const skills = skillsOf(botId);
    if (seen === "changed") {
      const as = archiveName(botId, name);
      rows.archiving(skillId, botId, as);
      archive(botId, skills, name, as);
    } else if (seen !== "none") {
      const gone = moveAside(botId, skills, name, givenOf(copy));
      if (gone === undefined) return false;
      remove(gone);
    }
    unlink(botId, name);
    rows.gone(skillId, botId);
    return true;
  };

  /** One skill as it should be in the bot's folder, and what is there then. */
  const settle = (botId: string, skillId: string, late: boolean, room: Room): CopyRan => {
    let copy = rows.copy(skillId, botId);
    if (copy.placing !== null) {
      // A start cut short had renamed it into place.
      if (isOneOf(held(botId, copy.placing.name), [copy.placing.hash])) {
        if (copy.has !== null && copy.has.name !== copy.placing.name) unlink(botId, copy.has.name);
        rows.placed(skillId, botId, copy.placing.id);
      } else rows.placing(skillId, botId, null);
      copy = rows.copy(skillId, botId);
    }
    const { has, now: next, on } = copy;
    const current = has?.id === next.id;
    let seen = has === null ? "none" : held(botId, has.name, on && current ? room : undefined);
    if (typeof seen === "object" && !isOneOf(seen, givenOf(copy))) {
      // Newer than its row says, as beside a record put back from an older copy.
      if (on && has!.name === next.name && isOneOf(seen, [next.hash])) {
        rows.placed(skillId, botId, next.id);
        return { skillId, versionId: next.id, changed: false };
      }
      seen = "changed";
    }
    const there = (changed: boolean | null): CopyRan => ({
      skillId,
      versionId: has!.id,
      changed,
    });
    if (seen === "unknown") {
      if (on && current) return there(null);
      throw new CopyLeft(LIBRARY_COPY_CHANGING);
    }
    if (!on) {
      if (has === null) rows.gone(skillId, botId);
      else if (!takeOut(botId, copy, has.name, seen)) throw new CopyLeft(LIBRARY_COPY_CHANGING);
      return { skillId, versionId: null, changed: null };
    }
    if (seen === "changed") return there(true);
    if (typeof seen === "object") {
      if (current) return there(false);
      if (next.hash === has!.hash && next.name === has!.name) {
        rows.placed(skillId, botId, next.id); // The same files under a later version.
        return { skillId, versionId: next.id, changed: false };
      }
    }
    if (late) throw new CopyLeft(LIBRARY_COPY_LATER);
    if (!put(botId, copy, seen === "none" ? undefined : has!.name)) return there(true);
    return { skillId, versionId: next.id, changed: false };
  };

  /** What the bot's folder holds of a skill, left as it is; its row says so after one that `failed`. */
  const asItIs = (botId: string, skillId: string, failed: boolean, room?: Room): CopyRan => {
    const { has } = rows.copy(skillId, botId);
    let seen: Held;
    try {
      seen = has === null ? "none" : held(botId, has.name, room);
      if (failed && has !== null && seen === "none") unlink(botId, has.name);
    } catch {
      seen = "unknown"; // Its `skills/` can't be looked at.
    }
    if (failed) {
      if (seen === "none") rows.gone(skillId, botId);
      else rows.placing(skillId, botId, null);
    }
    if (has === null || seen === "none") return { skillId, versionId: null, changed: null };
    const changed = seen === "unknown" ? null : !isOneOf(seen, [has.hash]);
    return { skillId, versionId: has.id, changed };
  };

  const newRoom = (): Room => ({
    listed: SKILLS_LISTED_MAX,
    files: SKILLS_FILES_MAX,
    bytes: BOT_COPY_MAX_BYTES,
  });

  function* placing(botId: string, turnId: string, beside: boolean): Generator<void, void> {
    const began = performance.now();
    const ran: CopyRan[] = [];
    const left = new Map<string, string>();
    const room = newRoom();
    if (!beside) {
      try {
        tidy(botId);
      } catch {
        // Looked for again at the bot's next run.
      }
    }
    for (const skillId of rows.copyIds(botId)) {
      const late = performance.now() - began > LIBRARY_PLACE_MAX_MS;
      if (beside) ran.push(asItIs(botId, skillId, false, room));
      else {
        try {
          ran.push(settle(botId, skillId, late, room));
        } catch (error) {
          left.set(skillId, whyLeft(error));
          ran.push(asItIs(botId, skillId, true));
        }
      }
      yield;
      if (closed) return;
    }
    rows.ran(botId, turnId, now(), ran, beside ? undefined : left);
  }

  /** What a look found at `<bot>/<place>/<name>`, for as long as its listing stays the same. */
  const looks = new Map<string, { listed: string; seen: Held; description?: string | null }>();
  /**
   * `held` for a read of the library: a skill listed as it was last time isn't read again. That misses
   * a file written since that kept its id, size and time, so nothing is changed by what this says.
   */
  const look = (botId: string, place: readonly string[], name: string, room: LookRoom) => {
    const key = [botId, ...place, name].join("/");
    let listed: string | null = null;
    try {
      const folders = walk(folderOf(botId), [...place, name], false);
      if (folders === undefined) return { listed: "", seen: "none" as Held };
      const all = readSkillFiles(folders, room.listed);
      listed = all.listedAll ? all.listed : null;
    } catch {
      // Not there as a folder, or it changed as it was listed.
    }
    const last = looks.get(key);
    if (listed !== null && last?.listed === listed) return last;
    let seen: Held;
    try {
      seen = held(botId, name, room.read, place);
    } catch {
      seen = "unknown";
    }
    const found = { listed: listed ?? "", seen };
    looks.delete(key);
    if (listed !== null && seen !== "unknown") {
      if (looks.size >= LOOKS_MAX) looks.clear();
      looks.set(key, found);
    }
    return found;
  };

  return {
    hasOwn(botId, name) {
      try {
        return isTaken(botId, name, rows.copyNames(botId));
      } catch (error) {
        // No folder, or a link in its place: the bot's next run says so.
        if (error instanceof BotError) return false;
        throw error;
      }
    },
    lookRoom: () => ({
      listed: { listed: SKILLS_LISTED_MAX, files: 0, bytes: 0 },
      read: newRoom(),
    }),
    isChanged(botId, copy, room) {
      const name = (copy.has ?? copy.placing)!.name;
      const { seen } = look(botId, ["skills"], name, room);
      if (seen === "unknown") return null;
      return seen === "changed" || (typeof seen === "object" && !isOneOf(seen, givenOf(copy)));
    },
    *own(botId, room) {
      const found: OwnSkill[] = [];
      let paths: string[];
      try {
        const skills = walk(folderOf(botId), ["skills"], false);
        const names = skills === undefined ? [] : readdirSync(skills.at(-1)!.path).sort();
        paths = [
          ...names.filter(isSkillName).map((name) => `skills/${name}`),
          ...agentSkillFiles(folderOf(botId)).map((path) => dirname(path)),
        ];
      } catch {
        return found; // No folder now, or a link in its place.
      }
      for (const path of paths) {
        const name = basename(path);
        // Asked in the step that looks in the folder: a run may put or take one between two steps.
        if (path.startsWith("skills/") && rows.copyNames(botId).includes(name)) continue;
        // A loose file or a link is no skill.
        if (entryAt(join(folderOf(botId), path))?.isDirectory() !== true) continue;
        const at = look(botId, path.split("/").slice(0, -1), name, room) as {
          seen: Held;
          description?: string | null;
        };
        if (at.description === undefined) {
          try {
            const { hash, text } = readBotFile(botsRoot, botId, `${path}/SKILL.md`);
            if (hash === null) continue; // A folder without one is no skill.
            at.description = splitSkill(text).description;
          } catch {
            at.description = null;
          }
        }
        found.push({
          ...{ botId, name, editable: path.startsWith("skills/"), description: at.description },
          hash: typeof at.seen === "object" ? at.seen.hash : null,
        });
        yield;
      }
      return found;
    },
    place(botId, turnId, beside) {
      const earlier = going.get(botId);
      if (earlier === undefined && rows.copyIds(botId).length === 0) {
        if (!beside && rows.hasLeft(botId)) rows.ran(botId, turnId, now(), [], new Map());
        return undefined;
      }
      const work = (async () => {
        await earlier;
        if (closed || !isHere(botId)) return;
        await inTurns(placing(botId, turnId, beside));
      })()
        // The run goes on with what the folder holds.
        .catch(() => {})
        .finally(() => {
          if (going.get(botId) === work) going.delete(botId);
        });
      going.set(botId, work);
      return work;
    },
    remove(botId, name, at, from) {
      const copy = rows
        .copyIds(botId)
        .map((skillId) => rows.copy(skillId, botId))
        .find(({ has, placing }) => (has ?? placing)?.name === name);
      if (copy === undefined) return undefined;
      const seen = held(botId, name);
      // Nothing there to remove: refused as any skill the bot hasn't got.
      if (seen === "none" || seen === "empty") return undefined;
      const given = givenOf(copy);
      const gone = isOneOf(seen, given)
        ? moveAside(botId, skillsOf(botId), name, given)
        : undefined;
      let archived = `${name}-${Math.floor(at)}`;
      if (gone === undefined) archived = removeSkill(botsRoot, botId, name, at);
      else {
        unlink(botId, name);
        remove(gone);
      }
      rows.takenOut(copy.skillId, botId, archived, from, at);
      return archived;
    },
    restore(botId, archived, at, from) {
      const skillId = rows.takenOutAs(botId, archived);
      if (skillId === undefined) return undefined;
      if (entryAt(join(folderOf(botId), "archive", "skills", archived)) !== undefined) {
        const name = restoreSkill(botsRoot, botId, archived);
        rows.backAsOwn(skillId, botId);
        return name;
      }
      const { deleted, name } = rows.skill(skillId) as { deleted: boolean; name: string };
      if (deleted || !isHere(botId)) throw new BotError("invalid", asMessage(NO_REMOVED_SKILL));
      if (isTaken(botId, name)) throw new BotError("invalid", asMessage(skillBackTaken(name)));
      rows.switchBot(skillId, botId, true, from, at);
      // A run that is going would be told it learned it: the bot's next one gets it then.
      const running = record.view((state) =>
        state
          .unfinishedTurns()
          .some((turn) => turn.status === "running" && state.task(turn.taskId)?.botId === botId),
      );
      if (running) return name;
      try {
        settle(botId, skillId, false, newRoom());
        linkBotSkills(botsRoot, botId);
      } catch {
        asItIs(botId, skillId, true); // On, and the bot's next run says why it isn't there.
      }
      return name;
    },
    undone(botId, name, archived, at, from) {
      for (const skillId of rows.copyIds(botId)) {
        if (rows.copy(skillId, botId).has?.name !== name) continue;
        rows.takenOut(skillId, botId, archived, from, at);
      }
    },
    close: () => (closed = true),
  };
}
