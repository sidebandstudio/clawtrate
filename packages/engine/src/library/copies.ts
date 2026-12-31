// Puts the skills bots share in the folder of each bot they are on for, as the bot's run starts and
// before its program gets any input. A copy is a skill of the bot's own `skills/`, like any other.
//
// The order, for a skill at another version than the bot's copy: the row says which version is on its
// way; the copy is built whole beside the old one under a temporary name; the old one moves aside; the
// new one is renamed into its place; the row says it's there. So wherever that is cut short the folder
// holds the old skill, the new one or none, and the bot's next run finishes it. Other work of the
// engine goes on between two skills and, as a copy is built, between two of its files. All else of a
// skill is one step, which looks at everything anew once the copy is built (`settling`).
//
// What the bot or a person changed is never overwritten or deleted. A copy is compared whole, every
// file, before it is touched, and once more after it moved aside, when no write by its name can reach
// it. One that isn't the version it was given stays where it is while the skill is on, and moves to
// the bot's archive once it is off or deleted. A skill of the bot's own under a shared skill's name,
// in any case, in `skills/` or where the agents' programs look, keeps the name, unless a person said
// it gives way (`OwnMove`): then it stands aside in the archive while the shared one is on.
//
// Nothing here fails a run: why a copy isn't as it should be is kept for the bot (`libraryLeftKey`).
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from "node:fs";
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
  seeFolder,
  walk,
  writeNewFile,
  type Folder,
} from "../bots/files.ts";
import { keepShared } from "../bots/changes.ts";
import { BOT_COPY_MAX_BYTES, linkAfterSkillEdit, readBotFile } from "../bots/index.ts";
import { notOwnFolder } from "../bots/own-folder.ts";
import { SKILLS_FILES_MAX, SKILLS_LISTED_MAX, unlinkSkill } from "../bots/learned.ts";
import {
  NO_REMOVED_SKILL,
  removeSkill,
  restoreSkill,
  skillBackTaken,
  skillToArchive,
  type ListedSkillRemoval,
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
import type { BotAgent } from "../wire/frames.ts";
import {
  agreedNow,
  comingBack,
  givesWay,
  staysAside,
  versionHash,
  type BotCopy,
  type CopyRan,
  type CopyVersion,
  type LibraryRows,
  type OwnAside,
  type OwnMove,
} from "./rows.ts";
import { linkTo, sameId, type SeenLink } from "./shared-link.ts";

/** Once a run's start has taken this long over copies, the rest wait for the bot's next run. */
export const LIBRARY_PLACE_MAX_MS = 2_000;

// These are read in an app, on any computer: "the bot's computer" is the one this engine runs on.
const nameTaken = "This bot has its own skill with this name.";
export const LIBRARY_COPY_TAKEN = `${nameTaken} Rename or remove it to get the shared one.`;
export const LIBRARY_COPY_DISK_FULL =
  "The bot's computer has no disk space left, so this skill wasn't copied. The next run tries again.";
export const LIBRARY_COPY_UNWRITABLE =
  "Clawtrate can't write to this bot's skills folder, so this skill isn't up to date there. The next run tries again.";
const stillUsable =
  "Clawtrate couldn't remove this skill from the bot's folder, so the bot can still use it. The next run tries again.";
const removalFailed =
  "Clawtrate couldn't remove this skill from the bot's folder, so the bot may still be able to use it. The next run tries again.";
export const LIBRARY_COPY_NAME =
  "A file or folder in this skill has a name the bot's computer can't use, so it wasn't copied.";
export const LIBRARY_COPY_CHANGING =
  "This bot's copy was being changed as its run started, so it was left alone. The next run tries again.";
export const LIBRARY_COPY_MISSING = "Some of this skill's files are missing, so it wasn't copied.";
/** Kept, and not told: nothing is wrong, and the app says "From its next run". */
export const LIBRARY_COPY_LATER =
  "Copying took too long, so this skill comes with a later run of the bot.";

/** What a reason about one of the bot's own that waits begins with, whichever of these it is. */
const ownIsKept = "The bot's own skill is still in its archive";
export const isOwnReason = (why: string): boolean => why.startsWith(ownIsKept);
/** Why one of the bot's own is still in its archive: each path is where it goes back to, or in its way. */
export const libraryOwnWaits = (...paths: string[]): string =>
  `${ownIsKept}, because something else is at ${paths.join(" and at ")} in the bot's folder. Move or delete ${paths.length > 1 ? "them" : "that"}, and the bot's next run puts the skill back.`;
/** The same where another shared skill has the name, `name`: its copy is none of the person's to move. */
export const libraryOwnShared = (name: string): string =>
  `${ownIsKept}, because a shared skill named ${name} is on for this bot. Turn that one off for the bot or rename it, and the bot's next run tries to put the bot's own back.`;
/** The same where a rename doesn't move that copy, as the bot changed it, or it can't be compared. */
export const libraryOwnCopy = (name: string): string =>
  `${ownIsKept}, because the bot's copy of the shared skill named ${name} is in its place. Turn that one off for the bot, and the bot's next run tries to put the bot's own back.`;
/** The same to a person who may not change the bot: no path of its folder. */
export const LIBRARY_OWN_KEPT = `${ownIsKept}.`;
/** The same with nothing in its way any more, or where only the move had failed. */
export const LIBRARY_OWN_NEXT_RUN = `${ownIsKept}. The bot's next run tries to put it back.`;

const notUpToDate = "This skill isn't up to date for this bot";
const notRemoved = "This skill couldn't be removed";
/** Why a skill waits, in short, for a person who may not change the bot. */
export const inShort = (why: string): string => {
  if (why === LIBRARY_COPY_TAKEN) return nameTaken;
  const begins = [ownIsKept, notUpToDate, notRemoved].find((each) =>
    why.startsWith(`${each}, because `),
  );
  return begins === undefined ? why : `${begins}.`;
};

const unchecked = (folder: string): string =>
  `Clawtrate can't check ${folder} in the bot's folder. It may be a file, a link, or a folder that can't be opened. The bot's next run tries again.`;
/** The same where that can't be told: `folder` is the first on the way that can't be checked. */
export const libraryOwnUnchecked = (folder: string): string =>
  `${ownIsKept}, because ${unchecked(folder)}`;
/** Why a skill isn't put under a new name, when none of the bot's own waits for that. */
export const libraryCopyUnchecked = (folder: string): string =>
  `${notUpToDate}, because ${unchecked(folder)}`;

/** Why a skill isn't turned on for a bot: whether it has its own of that name can't be told. */
export const libraryOnUnchecked = (bot: string, folder: string): string =>
  `Clawtrate can't turn this skill on for ${bot} yet, because it can't check ${folder} in the bot's folder. It may be a file, a link, or a folder that can't be opened. Nothing was changed. Try again once Clawtrate can open that folder.`;

/** Why a removed skill isn't brought back now: `folder` can't be checked. */
export const libraryBackUnchecked = (folder: string): string =>
  `Clawtrate can't bring this skill back yet, because it can't check ${folder} in the bot's folder. It may be a file, a link, or a folder that can't be opened. Try again once it can be opened.`;

/** Why a skill that is off is still in the way at `path`, where its copy was. */
export const libraryCopyBlocked = (path: string): string =>
  `${notRemoved}, because something else is at ${path} in the bot's folder. Move or delete that, and the bot's next run tries again.`;

/** Why a copy was left as it was, as a person's sentence. */
class CopyLeft extends Error {}
/** A folder in the bot's whose entries couldn't be listed or looked at, by its path there. */
class Unlisted extends Error {
  readonly code: unknown;
  readonly folder: string;
  constructor(folder: string, cause: unknown) {
    super("a folder couldn't be listed", { cause });
    this.code = codeOf(cause);
    this.folder = folder;
  }
}
/** The engine closed, or the bot left, between two steps: all stays as in a start cut short. */
class Stopped extends Error {}

/** A version built whole beside the bot's skills, at `path`. */
interface Built {
  id: string;
  path: string;
}
/** How the copies of one run's start go on. */
interface Pace {
  /** One was built and put: the first is always finished, however long it takes, or it never comes. */
  brought: boolean;
  /** Whether the others wait for the bot's next run. */
  late(): boolean;
}
/** A junction to the shared copy at `to`, in the place an original of the bot goes back to. */
interface LinkInWay extends SeenLink {
  path: string;
  to: string;
  /** The folders it and the copy are in. */
  folders: Folder[];
  /** The original's place in the bot's folder, and its name in `archive/skills`. */
  at: string;
  as: string;
}
/** What is in the way of one of a bot's own, by their paths in its folder, or why that isn't known. */
interface InWay {
  at: string[];
  shut?: CopyLeft | undefined;
  /** The bot's own copy of the skill it stood aside for stays in its place, and this says so. */
  stays?: string | undefined;
}
/** What a skill waits for: this version, built. */
interface ToBuild {
  build: CopyVersion;
}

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

/** One of a bot's own skills that should be back where it stood and is still in its archive. */
export interface OwnWaiting {
  botId: string;
  /** The shared skill it stood aside for. */
  skillId: string;
  name: string;
  why: string;
  /** The bot's agent program, when it can't see a newer skill of the bot's with this name meanwhile. */
  unseenBy?: BotAgent;
}

const ASIDE = /^\.old-(.+)\.[0-9a-f-]{36}\.tmp$/;
/** A name the engine alone gives: `old` for a copy moved aside, not yet compared again. */
const tempName = (what: "new" | "old" | "gone", name: string): string =>
  `.${what}-${name}.${randomUUID()}.tmp`;

export interface LibraryCopies {
  /**
   * What the bot has of its own at the name of a skill whose current version has this `hash`: nothing,
   * the very same skill, or another one. `changed`: or a copy of the shared skill it changed. A copy
   * of any shared skill is none of its own. `unchecked` is the first folder that couldn't be looked
   * in, when nothing that differs was found elsewhere.
   */
  ownAt(
    botId: string,
    skill: { id?: string; name: string; hash: string },
    changed: boolean,
  ): "same" | "another" | { unchecked: string } | undefined;
  /** What an Undo that leaves the skill on brings the bot at its next run; nothing if it can't. */
  returning(botId: string, copy: BotCopy): { itsCopy?: OwnAside | undefined; keepsName: boolean };
  /** Why the bot's last run didn't bring it the skill, as one sentence, while that still holds. */
  leftWhy(botId: string, copy: BotCopy): string | undefined;
  lookRoom(): LookRoom;
  /**
   * Whether the bot's copy was changed since it was given: null when that can't be told now, or not
   * within `room`.
   */
  isChanged(botId: string, copy: Pick<BotCopy, "has" | "placing">, room: LookRoom): boolean | null;
  /** The bot's own skills, one a step. */
  own(botId: string, room: LookRoom): Generator<void, OwnSkill[]>;
  /**
   * Its own that wait in the archive though nothing keeps them aside, and why, as it is right now: one
   * for each name, also when several stood in different places.
   */
  ownWaiting(botId: string): OwnWaiting[];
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
  remove(
    botId: string,
    name: string,
    at: number,
    from?: From,
    listed?: ListedSkillRemoval,
  ): string | undefined;
  /** Undoes that: on again, or a changed copy back as the bot's own. Answers its name, or undefined. */
  restore(botId: string, archived: string, at: number, from?: From): string | undefined;
  /** The bot's `skills/<name>` went to its archive as `archived` by Undo: off for it, if shared. */
  undone(botId: string, name: string, archived: string, at: number, from?: From): void;
  /**
   * On Windows, where the bot's own skills in the archive go back to, by their paths in its folder. The
   * engine puts no link there meanwhile: it couldn't take it away again (`unlinkSkill`).
   */
  waiting(botId: string): string[];
  /** Whether the bot's `skills/<name>` is a shared skill's copy, or on its way there. */
  isShared(botId: string, name: string): boolean;
  /** Whether that folder of the bot's archive is what `remove` took out of a shared skill's copy. */
  tookOut(botId: string, archived: string): boolean;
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
  /** Whether nothing more is done in the bot's folder: asked after each step other work follows. */
  const isStopped = (botId: string): boolean =>
    closed ||
    !isHere(botId) ||
    record.view((state) => state.bot(botId)?.status) !== "ready" ||
    notOwnFolder(record, botsRoot, botId) !== undefined;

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

  /** Where a bot's skills are kept, each by its parts. */
  const KEPT_IN: readonly (readonly string[])[] = [["skills"], ...SKILL_PLACES];
  /** What the bot has of its own at the name, in any case, in one of these; `Unlisted` when unknown. */
  const takenIn = (
    botId: string,
    place: readonly string[],
    name: string,
    except: readonly string[],
  ): string[] => {
    let at: string;
    try {
      const folders = walk(folderOf(botId), place, false);
      if (folders === undefined) return [];
      at = folders.at(-1)!.path;
    } catch (error) {
      if (place.length === 1) throw error;
      // A link or a file in the way of a place: nothing goes through it.
      if (error instanceof BotError) return [];
      throw new Unlisted(shutOn(botId, place).join("/"), error);
    }
    try {
      return readdirSync(at)
        .filter(
          (each) =>
            folded(each) === folded(name) &&
            (place.length === 1 ? !except.includes(each) : !isEngineSkillEntry(at, place, each)) &&
            // Gone since it was listed, or, when this throws, not known: it may be the engine's own.
            entryAt(join(at, each)) !== undefined,
        )
        .map((each) => [...place, each].join("/"));
    } catch (error) {
      throw new Unlisted(place.join("/"), error);
    }
  };
  /** The same wherever its skills are kept. */
  const takenBy = (botId: string, name: string, except: readonly string[] = []): string[] =>
    KEPT_IN.flatMap((place) => takenIn(botId, place, name, except));
  const isTaken = (botId: string, name: string): boolean => takenBy(botId, name).length > 0;

  /** The engine's links to a skill that left go, unless they lead to another one, as in another case. */
  const unlink = (botId: string, name: string) => {
    if (process.platform === "win32") return; // There they stay: `unlinkSkill`.
    // Only a folder is a skill. A link of that name is none, whatever it leads to.
    if (entryAt(join(folderOf(botId), "skills", name))?.isDirectory() === true) return;
    unlinkSkill(folderOf(botId), name);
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
  /** Whether the bot's archive has `as`. Throws when a folder on the way is a link: nothing goes through it. */
  const isArchived = (botId: string, as: string): boolean => {
    const kept = walk(folderOf(botId), ["archive", "skills"], false);
    return kept !== undefined && entryAt(join(kept.at(-1)!.path, as)) !== undefined;
  };
  /** The same, and true when that can't be told: what may be there still is to go back. */
  const mayBeArchived = (botId: string, as: string): boolean => {
    try {
      return isArchived(botId, as);
    } catch {
      return true;
    }
  };
  const archiveName = (botId: string, name: string, given: readonly string[] = []): string => {
    for (let at = Math.floor(now()); ; at++) {
      const as = `${name}-${at}`;
      if (!given.includes(as) && !isArchived(botId, as)) return as;
    }
  };

  /** `own` with each that gives way as `copy.now` is put, and its name in the archive to be. */
  const givingWay = (botId: string, copy: BotCopy, own: OwnMove, seen: Held): OwnMove => {
    const { has, now: next } = copy;
    // A start cut short may have moved some already.
    const entries = own.entries.filter(({ as }) => isArchived(botId, as));
    const add = (at: string, more: { copy?: string } = {}) => {
      const given = entries.map((entry) => entry.as);
      entries.push({ at, as: archiveName(botId, basename(at), given), ...more, last: true });
    };
    if (agreedNow(own, copy)) {
      for (const at of takenBy(botId, next.name, rows.copyNames(botId))) add(at);
    }
    if (seen === "changed") add(`skills/${has!.name}`, { copy: has!.id });
    const had = seen !== "none" && has !== null && folded(has.name) === folded(next.name);
    const places = [...new Set([...own.places, ...entries.map(({ at }) => at)])];
    return { ...own, had: own.had ?? had, entries, places };
  };
  /** Moves one between its place in the bot's folder and the archive, itself and never through a link. */
  const moveOwn = (botId: string, { at, as }: OwnAside, out: boolean) => {
    const place = walk(folderOf(botId), at.split("/").slice(0, -1), true)!;
    const kept = walk(folderOf(botId), ["archive", "skills"], true)!;
    confirmFolders([...place, ...kept]);
    const [here, there] = [join(place.at(-1)!.path, basename(at)), join(kept.at(-1)!.path, as)];
    renameSync(out ? here : there, out ? there : here);
  };
  /** Moves what gives way to the archive; `moved` has what did, also when one can't. */
  const standAside = (botId: string, own: OwnMove, moved: OwnAside[] = []) => {
    for (const entry of own.entries) {
      if (isArchived(botId, entry.as)) continue;
      moveOwn(botId, entry, true);
      moved.push(entry);
      // Before the new one is there, which another case of its name would find.
      unlink(botId, basename(entry.at));
    }
  };
  /**
   * Where the bot has something of the name again that keeps one from where it stood, `made` aside
   * (`at`), or else the folder that couldn't be checked for it (`unknown`) and what is said of that.
   * What another original's place holds under the name stood beside this one: a folder like that
   * keeps back only its own.
   */
  const lookAgain = (
    botId: string,
    own: OwnMove,
    entry: OwnAside,
    made?: string,
  ): { at?: string; all: string[]; unknown?: { folder: string; error: CopyLeft } } => {
    // Those that stood there side by side do again, beside a shared one too.
    const beside = [...own.places, ...rows.copyNames(botId).map((name) => `skills/${name}`)];
    const name = basename(entry.at);
    const all: string[] = [];
    let unknown: { folder: string; error: CopyLeft } | undefined;
    for (const place of KEPT_IN) {
      const folder = place.join("/");
      try {
        const taken = takenIn(botId, place, name, made === undefined ? [] : [made]);
        all.push(
          ...taken.filter((each) => folded(each) === folded(entry.at) || !beside.includes(each)),
        );
      } catch (error) {
        const isOther =
          folder !== dirname(entry.at) &&
          own.places.some((at) => dirname(at) === folder && folded(basename(at)) === folded(name));
        const shut = error instanceof Unlisted ? error.folder : folder;
        if (!isOther) unknown ??= { folder, error: new CopyLeft(libraryOwnUnchecked(shut)) };
      }
    }
    if (all[0] !== undefined) return { at: all[0], all };
    return unknown === undefined ? { all } : { all, unknown };
  };
  /** `lookAgain`'s `at`; throws what is said when it isn't known. */
  const takenAgain = (...look: Parameters<typeof lookAgain>): string | undefined => {
    const { at, unknown } = lookAgain(...look);
    if (unknown !== undefined) throw unknown.error;
    return at;
  };
  /**
   * The junction where an original stood, in the folders `place`, when it leads to the bot's unchanged
   * copy of the shared skill, by that folder's ids. Taken while the copy is still there.
   */
  const linkInWay = (
    botId: string,
    copy: BotCopy,
    place: Folder[],
    { at, as }: OwnAside,
  ): LinkInWay | undefined => {
    const path = join(place.at(-1)!.path, basename(at));
    const skills = walk(folderOf(botId), ["skills"], false);
    if (copy.has === null || skills === undefined) return undefined;
    const to = join(skills.at(-1)!.path, copy.has.name);
    const link = linkTo(path, to);
    const seen = link && held(botId, copy.has.name);
    // A changed copy goes to the archive, so it isn't removed.
    if (!link || (seen !== "empty" && !isOneOf(seen!, givenOf(copy)))) return undefined;
    return { ...link, path, to, folders: [...place, ...skills], at, as };
  };
  /** Takes that junction away, never what it leads to, if all of it is still as first seen. */
  const takeLink = (botId: string, { path, to, folders, as, link, folder }: LinkInWay): boolean => {
    try {
      if (!isArchived(botId, as)) return false;
      confirmFolders(folders);
      const now = linkTo(path, to);
      if (!now || !sameId(now.link, link) || !sameId(now.folder, folder)) return false;
      // Removes a junction too, and never a file or a folder with anything in it, should one have been
      // put there this very instant.
      rmdirSync(path);
      return true;
    } catch {
      return false;
    }
  };
  /**
   * The folders down to an original's place where an agent's program looks, when anything is there.
   * Throws what is said of it when that can't be told.
   */
  const standing = (botId: string, { at }: OwnAside): Folder[] | undefined => {
    const parts = at.split("/").slice(0, -1);
    if (parts.length === 1) return undefined;
    try {
      const place = walk(folderOf(botId), parts, false);
      return place && entryAt(join(place.at(-1)!.path, basename(at))) ? place : undefined;
    } catch {
      throw new CopyLeft(libraryOwnUnchecked(shutOn(botId, parts).join("/")));
    }
  };
  /** The first folder on the way `parts` that is none, or that can't be opened. */
  const shutOn = (botId: string, parts: readonly string[]): readonly string[] => {
    for (let count = 1; count <= parts.length; count++) {
      const path = join(folderOf(botId), ...parts.slice(0, count));
      try {
        seeFolder(path);
      } catch (error) {
        if (error instanceof BotError || count === 1) return parts.slice(0, count);
        // What can't even be looked at is in a folder that can't be opened. Windows may refuse the
        // look for the one inside too.
        const isOpen = process.platform === "win32" && canList(dirname(path));
        return parts.slice(0, isOpen ? count : count - 1);
      }
    }
    return parts;
  };
  const canList = (path: string): boolean => {
    try {
      readdirSync(path);
      return true;
    } catch {
      return false;
    }
  };
  /**
   * What keeps an original from its place: what the bot has of the name again (`at`), what stands in
   * the place itself, in the folders `place`, or why either isn't known. A junction there looks like the
   * engine's own link to `takenIn`, but Windows keeps it. Elsewhere the engine takes its links away.
   */
  const wayBack = (
    ...look: Parameters<typeof lookAgain>
  ): { at?: string | undefined; place?: Folder[] | undefined; unknown?: CopyLeft | undefined } => {
    const [botId, , entry] = look;
    const { at, unknown } = lookAgain(...look);
    // Something else in its own place is told by that alone.
    if (at !== undefined && dirname(at) === dirname(entry.at)) return { at };
    // For another folder it only waits, so its own is looked at all the same.
    if (unknown?.folder === dirname(entry.at)) return { at, unknown: unknown.error };
    try {
      const place = standing(botId, entry);
      return {
        ...{ at, unknown: unknown?.error },
        place: process.platform === "win32" ? place : undefined,
      };
    } catch (error) {
      if (!(error instanceof CopyLeft)) throw error;
      return { at, unknown: error };
    }
  };
  /** Those in the archive that go back as the skill is now. Off, a changed copy is where one goes. */
  const waitingOf = (botId: string, own: OwnMove, copy: BotCopy): OwnAside[] =>
    own.entries.filter(
      (entry) =>
        (copy.on || entry.copy === undefined) &&
        !staysAside(own, entry, copy) &&
        mayBeArchived(botId, entry.as),
    );
  /**
   * Looks at every destination before any of them is touched: why one can't be gone back to, a taken
   * one before one that can't be checked, and with the shared copy `going` in this step the junctions
   * to it, the `links` that make room.
   */
  const checkReturns = (
    botId: string,
    own: OwnMove,
    copy: BotCopy,
    going = false,
  ): { links: LinkInWay[]; why?: string | undefined } => {
    const links: LinkInWay[] = [];
    let taken: string | undefined;
    let unknown: string | undefined;
    for (const entry of waitingOf(botId, own, copy)) {
      try {
        const way = wayBack(botId, own, entry, copy.has?.name);
        unknown ??= way.unknown?.message;
        // Its own junction goes now, while it can still be told, also when it waits for another folder:
        // the person has only what is there to move.
        const link = going && way.place ? linkInWay(botId, copy, way.place, entry) : undefined;
        if (link !== undefined) links.push(link);
        taken ??= way.at ?? (way.place && !link ? entry.at : undefined);
      } catch (error) {
        unknown ??= whyLeft(error);
      }
    }
    return { links, why: taken === undefined ? unknown : takenWhy(botId, copy.skillId, taken) };
  };
  /** The other shared skill whose copy is at `at`, or on Windows the engine's link to that copy. */
  const sharedAt = (botId: string, skillId: string, at: string): BotCopy | undefined => {
    const folder = folderOf(botId);
    return rows
      .copyIds(botId)
      .filter((id) => id !== skillId)
      .map((id) => rows.copy(id, botId))
      .find(({ has }) => {
        if (has === null) return false;
        const copy = `skills/${has.name}`;
        return folded(at) === folded(copy)
          ? entryAt(join(folder, at))?.isDirectory() === true
          : linkTo(join(folder, at), join(folder, copy)) !== undefined;
      });
  };
  /** What is said where another shared skill's copy is in the way: on, or going at the next run. */
  const sharedWhy = (botId: string, { on, has, now: next }: BotCopy): string => {
    if (!on) return LIBRARY_OWN_NEXT_RUN;
    let changed = true;
    try {
      changed = isChangedCopy(botId, has);
    } catch {
      // Turned off it goes, changed or not.
    }
    if (changed) return libraryOwnCopy(next.name);
    return folded(has!.name) === folded(next.name)
      ? libraryOwnShared(next.name)
      : LIBRARY_OWN_NEXT_RUN;
  };
  /** Why an original isn't back while something is at `at`. */
  const takenWhy = (botId: string, skillId: string, at: string): string => {
    const other = sharedAt(botId, skillId, at);
    if (other !== undefined) return sharedWhy(botId, other);
    return staysAt(botId, rows.copy(skillId, botId), at) ?? libraryOwnWaits(at);
  };
  /**
   * What is said when the skill's own copy is at `at` and a run leaves it there: under its old name
   * after a rename, as the bot changed it.
   */
  const staysAt = (botId: string, copy: BotCopy, at: string): string | undefined => {
    const { on, has, now: next, skillId } = copy;
    if (!on || has === null || folded(at) !== folded(`skills/${has.name}`)) return undefined;
    if (folded(has.name) === folded(next.name) || givesWay(rows.owns(botId)[skillId], copy))
      return undefined;
    try {
      if (entryAt(join(folderOf(botId), at))?.isDirectory() !== true) return undefined;
      return isChangedCopy(botId, has) ? libraryOwnCopy(next.name) : undefined;
    } catch {
      return undefined; // The run says that itself.
    }
  };
  /** `LibraryCopies.ownWaiting`. */
  const ownWaiting = (botId: string): OwnWaiting[] =>
    Object.entries(rows.owns(botId)).flatMap(([skillId, own]) => {
      const copy = rows.copy(skillId, botId);
      const names = new Map<string, { inWay: InWay[]; unseenBy?: BotAgent | undefined }>();
      for (const entry of waitingOf(botId, own, copy)) {
        try {
          if (!isArchived(botId, entry.as)) continue;
          const inWay = inWayOf(botId, own, copy, entry);
          if (inWay === undefined) continue;
          const name = basename(entry.at);
          const known = names.get(name) ?? { inWay: [] };
          known.inWay.push(inWay);
          known.unseenBy ??= unseenBy(botId, entry);
          names.set(name, known);
        } catch {
          // Its archive can't be looked at now.
        }
      }
      return [...names].map(([name, { inWay, unseenBy: agent }]) => {
        const why = whyWaiting(botId, skillId, inWay);
        return { botId, skillId, name, why, ...(agent && { unseenBy: agent }) };
      });
    });
  /** Why originals of one name wait, in one sentence for all of them. */
  const whyWaiting = (botId: string, skillId: string, each: readonly InWay[]): string => {
    const all = [...new Set(each.flatMap(({ at }) => at))];
    const shared = all
      .flatMap((at) => sharedAt(botId, skillId, at) ?? [])
      .map((other) => sharedWhy(botId, other));
    // Nothing a person moves brings it back while that one is on.
    const stays =
      each.find((one) => one.stays !== undefined)?.stays ??
      shared.find((why) => why !== LIBRARY_OWN_NEXT_RUN);
    if (stays !== undefined) return stays;
    const theirs = all.filter((at) => sharedAt(botId, skillId, at) === undefined);
    // The engine's own link is named only when nothing else is in the way.
    const named = theirs.filter((at) => !isOwnLink(botId, at));
    if (theirs.length > 0) return libraryOwnWaits(...(named.length > 0 ? named : theirs));
    return each.find(({ shut }) => shut !== undefined)?.shut?.message ?? LIBRARY_OWN_NEXT_RUN;
  };
  const isOwnLink = (botId: string, at: string): boolean => {
    const place = at.split("/").slice(0, -1);
    return (
      place.length > 1 && isEngineSkillEntry(join(folderOf(botId), ...place), place, basename(at))
    );
  };
  /**
   * What is in an original's way now, or can't be looked at. Undefined while it only waits for the
   * bot's next run, which takes the shared copy away first, unless that one stays (`staysAt`).
   */
  const inWayOf = (
    botId: string,
    own: OwnMove,
    copy: BotCopy,
    entry: OwnAside,
  ): InWay | undefined => {
    const { has } = copy;
    const windows = process.platform === "win32";
    const { all: inWay, unknown } = lookAgain(botId, own, entry, has?.name);
    let shut = unknown?.error;
    let unseen: CopyLeft | undefined;
    if (windows && has !== null) {
      // What isn't a folder in the shared copy's place stops the run there (`settle`).
      try {
        const skills = walk(folderOf(botId), ["skills"], false);
        const there = skills && entryAt(join(skills.at(-1)!.path, has.name));
        if (there && !there.isDirectory()) inWay.unshift(`skills/${has.name}`);
      } catch {
        unseen = new CopyLeft(libraryOwnUnchecked("skills"));
      }
    }
    try {
      const place = standing(botId, entry);
      // The engine takes its own link away, on Windows only the one to the copy that goes.
      // Whether it leads to that copy isn't known while `skills` can't be looked in.
      const isUnknown = unseen !== undefined && isOwnLink(botId, entry.at);
      if (windows && place && !isUnknown)
        if (!isGoing(botId, copy, own) || !linkInWay(botId, copy, place, entry))
          inWay.push(entry.at);
    } catch (error) {
      // Only the look at the shared copy, in `skills`, has no words of its own.
      if (error instanceof CopyLeft) shut = error;
      else unseen ??= new CopyLeft(libraryOwnUnchecked("skills"));
    }
    shut ??= unseen;
    const stays = staysAt(botId, copy, entry.at);
    const waits = has !== null && folded(has.name) === folded(basename(entry.at));
    return waits && inWay.length === 0 && shut === undefined && stays === undefined
      ? undefined
      : { at: inWay, shut, stays };
  };
  /**
   * The bot's agent program, when that is the one that looks where `at` is and finds no newer one
   * there. Undefined when that can't be told.
   */
  const unseenBy = (botId: string, entry: OwnAside): BotAgent | undefined => {
    try {
      return cantSee(botId, entry);
    } catch {
      return undefined;
    }
  };
  const cantSee = (botId: string, { at }: OwnAside): BotAgent | undefined => {
    const agent = record.view((state) => state.bot(botId)?.agent);
    const place = agent === "claude" ? SKILL_PLACES[0] : SKILL_PLACES[1];
    if ((agent !== "claude" && agent !== "codex") || dirname(at) !== place.join("/"))
      return undefined;
    const name = basename(at);
    const skills = walk(folderOf(botId), ["skills"], false);
    const newer = skills && join(skills.at(-1)!.path, name);
    if (!newer || rows.copyNames(botId).includes(name)) return undefined;
    if (entryAt(newer)?.isDirectory() !== true || !entryAt(join(newer, "SKILL.md")))
      return undefined;
    const folders = walk(folderOf(botId), place, false);
    const looked = folders?.at(-1)!.path;
    // Elsewhere the engine puts its link there as the next run begins.
    if (looked === undefined || !entryAt(join(looked, name)))
      return process.platform === "win32" ? agent : undefined;
    const isLinked = isEngineSkillEntry(looked, place, name) || linkTo(join(looked, name), newer);
    return isLinked ? undefined : agent;
  };
  /** `LibraryCopies.waiting`. */
  const waiting = (botId: string): string[] =>
    process.platform !== "win32"
      ? []
      : Object.entries(rows.owns(botId)).flatMap(([skillId, own]) =>
          waitingOf(botId, own, rows.copy(skillId, botId)).map(({ at }) => at),
        );
  /**
   * What an Undo that leaves the skill on brings at the bot's next run: `itsCopy`, the copy it had
   * changed, once its place is free; `keepsName`, one of its own at the shared one's name, which had
   * no shared one beside it.
   */
  const returning = (botId: string, copy: BotCopy, own = rows.owns(botId)[copy.skillId]) => {
    const back = copy.on ? comingBack(own).filter(({ as }) => isArchived(botId, as)) : [];
    const [itsCopy] = back.filter(
      (entry) =>
        entry.copy !== undefined && takenAgain(botId, own!, entry, copy.has?.name) === undefined,
    );
    const keepsName =
      own?.had === false &&
      back.some(
        (entry) => entry.copy === undefined && folded(basename(entry.at)) === folded(copy.now.name),
      );
    // The shared one it had since makes room: for its changed copy, or its own of that name. A copy
    // of another name is in nobody's way.
    const inWay =
      itsCopy !== undefined ||
      (keepsName && copy.has !== null && folded(copy.has.name) === folded(copy.now.name));
    return { itsCopy, keepsName, inWay };
  };
  /** Whether the bot's unchanged copy leaves its place in this step: off, or for another name too. */
  const isGoing = (botId: string, copy: BotCopy, own: OwnMove): boolean => {
    if (!copy.on) return true;
    const { keepsName, inWay } = returning(botId, copy, own);
    const renamed = copy.has !== null && folded(copy.has.name) !== folded(copy.now.name);
    return inWay || (!keepsName && renamed);
  };
  /**
   * Puts back what no longer stands aside, each by its own name and exactly where it was; one whose
   * name the bot has taken again waits in the archive until it is free, and one that can't be moved,
   * for an Undo too, until the next run; the others go back all the same. What isn't in the archive is
   * back already, from a start cut short, or never left. On Windows a link still in a place stays.
   */
  const giveBack = (botId: string, skillId: string) => {
    const own = rows.owns(botId)[skillId];
    if (own === undefined) return;
    const copy = rows.copy(skillId, botId);
    // Off, a changed copy is where one goes.
    let left = own.entries.filter(
      ({ as, copy: was }) => isArchived(botId, as) && (copy.on || was === undefined),
    );
    let taken: string | undefined;
    const failed: { at: string; error: unknown }[] = [];
    // Its changed copy first: its row is there already (`settleCopy`), and it stood there last.
    for (const entry of left.toSorted((a, b) => Number(!a.copy) - Number(!b.copy))) {
      if (staysAside(own, entry, copy)) continue;
      // So where that one couldn't go back, none before it takes its place.
      if (failed.some(({ at }) => folded(at) === folded(entry.at))) continue;
      const name = basename(entry.at);
      try {
        const way = wayBack(botId, own, entry);
        if (way.at !== undefined || way.place !== undefined) {
          taken = way.at ?? entry.at;
          continue;
        }
        if (way.unknown !== undefined) throw way.unknown;
        // The engine's links of that name, made again as the run goes on: one may stand in its place,
        // or lead to a skill that has gone.
        unlinkSkill(folderOf(botId), name);
        moveOwn(botId, entry, false);
        left = left.filter((each) => each !== entry);
      } catch (error) {
        failed.push({ at: entry.at, error });
      }
    }
    // What a person agreed to and this run couldn't do is for the next one.
    const isToDo = own.move === "out" && copy.on;
    const isBack = comingBack(own).some((entry) => left.includes(entry));
    const move = isToDo ? "out" : isBack ? "back" : "away";
    const next = { ...own, move, entries: left } as const;
    rows.setOwn(skillId, botId, isToDo || left.length > 0 ? next : undefined);
    // A taken place is told first: the person can free it. Then one that couldn't be checked.
    if (taken !== undefined) throw new CopyLeft(takenWhy(botId, skillId, taken));
    if (failed.length > 0)
      throw (failed.find(({ error }) => error instanceof CopyLeft) ?? failed[0]!).error;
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

  /**
   * Builds the version whole in `skills/` under a temporary name, a file a step. Between two steps the
   * bot may go, and its folder with what was built: then nothing is written where it was.
   */
  function* build(
    botId: string,
    { id, name, hash }: CopyVersion,
    pace: Pace,
  ): Generator<void, Built> {
    const skills = skillsOf(botId);
    const path = join(skills.at(-1)!.path, tempName("new", name));
    function* others(): Generator<void, void> {
      yield;
      if (isStopped(botId)) throw new Stopped();
      try {
        confirmFolders(skills.slice(0, 1));
      } catch {
        throw new Stopped(); // Moved to the deleted bots, which the record says only then.
      }
      if (pace.late()) throw new CopyLeft(LIBRARY_COPY_LATER);
      confirmFolders(built);
    }
    let built = skills;
    try {
      mkdirSync(path);
      built = [...skills, seeFolder(path)!];
      confirmFolders(built);
      const folders = new Set([path]);
      const kept = rows.files(id);
      for (const file of kept) {
        // Each folder is made by itself: with `recursive`, the bot's own would be made again.
        let folder = path;
        for (const part of file.path.split("/").slice(0, -1)) {
          folder = join(folder, part);
          if (seeFolder(folder) === undefined) mkdirSync(folder);
          folders.add(folder);
        }
        let bytes: Uint8Array;
        try {
          bytes = store.read(file.hash, 0, file.size);
        } catch {
          throw new CopyLeft(LIBRARY_COPY_MISSING);
        }
        if (hashText(bytes) !== file.hash) throw new CopyLeft(LIBRARY_COPY_MISSING);
        writeNewFile(folder, basename(file.path), bytes);
        if (file.executable) chmodSync(join(folder, basename(file.path)), 0o755);
        yield* others();
      }
      if (kept.length === 0) throw new CopyLeft(LIBRARY_COPY_MISSING);
      for (const folder of folders) {
        flushFolder(folder);
        yield* others();
      }
      // As it reads back: a system may take a name for a device, or keep it as another one.
      if (!isOneOf(held(botId, basename(path)), [hash])) throw new CopyLeft(LIBRARY_COPY_NAME);
      return { id, path };
    } catch (error) {
      remove(path);
      throw error;
    }
  }

  /**
   * Takes away the junctions to the copy that goes next: first, as none can be told from another once
   * it has gone. An Undo stops at one that can't go; anything else goes on, and only that one stays.
   */
  const takeLinks = (botId: string, skillId: string, links: readonly LinkInWay[]) => {
    const undoing = rows.owns(botId)[skillId]?.move === "back";
    for (const link of links) {
      if (takeLink(botId, link) || !undoing) continue;
      // Looked at anew: the junction, or what took its place, still stands there or it has all changed.
      const stands = isArchived(botId, link.as) && standing(botId, link) !== undefined;
      throw new CopyLeft(stands ? libraryOwnWaits(link.at) : LIBRARY_COPY_CHANGING);
    }
  };
  /**
   * Puts the skill's current version in place of `old`, the bot's unchanged copy, if any, and of what
   * gives way (`own`), if a person said so. The junctions `links` to `old` go before it. Without it
   * `built`, answers what to build first, with the rows as a start cut short there leaves them.
   */
  const put = (
    botId: string,
    copy: BotCopy,
    old: string | undefined,
    own: OwnMove | undefined,
    built: Built | undefined,
    links: readonly LinkInWay[],
  ): boolean | ToBuild => {
    const { skillId, now: next } = copy;
    // In its own copy's place it takes nobody's name.
    const stays = (at: string) => own?.entries.some((entry) => entry.at === at) !== true;
    if (old !== next.name && takenBy(botId, next.name, old ? [old] : []).some(stays))
      throw new CopyLeft(LIBRARY_COPY_TAKEN);
    // First: what stands at the name is known for the bot's own from here on (`settle`).
    if (own !== undefined) rows.setOwn(skillId, botId, own);
    rows.placing(skillId, botId, next.id);
    if (built?.id !== next.id) return { build: next };
    const skills = skillsOf(botId);
    const at = skills.at(-1)!.path;
    let gone: string | undefined;
    const moved: OwnAside[] = [];
    try {
      if (old !== undefined) {
        takeLinks(botId, skillId, links);
        gone = moveAside(botId, skills, old, givenOf(copy));
        if (gone === undefined) {
          rows.placing(skillId, botId, null);
          return false;
        }
      }
      try {
        if (own !== undefined) standAside(botId, own, moved);
        confirmFolders(skills);
        renameSync(built.path, join(at, next.name));
      } catch (error) {
        // The bot runs with what it had.
        if (gone !== undefined) renameSync(gone, join(at, old!));
        gone = undefined;
        for (const entry of moved.reverse()) moveOwn(botId, entry, false);
        throw error;
      }
      confirmFolders(skills);
      flushFolder(at);
      // Its row's name: a start cut short may have moved the old one aside already.
      if (copy.has !== null && copy.has.name !== next.name) unlink(botId, copy.has.name);
      rows.placed(skillId, botId, next.id);
      return true;
    } finally {
      if (gone !== undefined) remove(gone);
    }
  };

  /** Takes a skill that is off or deleted out of the bot's folder, after the junctions `links` to it. */
  const takeOut = (
    botId: string,
    copy: BotCopy,
    name: string,
    seen: Held,
    links: readonly LinkInWay[],
  ): boolean => {
    const { skillId } = copy;
    const skills = skillsOf(botId);
    if (seen === "changed") {
      const as = archiveName(botId, name);
      rows.archiving(skillId, botId, as);
      archive(botId, skills, name, as);
    } else if (seen !== "none") {
      takeLinks(botId, skillId, links);
      const gone = moveAside(botId, skills, name, givenOf(copy));
      if (gone === undefined) return false;
      remove(gone);
    }
    unlink(botId, name);
    rows.gone(skillId, botId);
    return true;
  };

  /** What keeps the shared one out holds back none of its own that no longer stands aside. */
  const leftOut = (botId: string, skillId: string): void => {
    if (rows.owns(botId)[skillId]?.move !== "away") return;
    // First: where no copy is now, its own isn't taken for one.
    asItIs(botId, skillId, true);
    try {
      giveBack(botId, skillId);
    } catch {
      // The first reason is the one to tell.
    }
  };

  /** Whether one of its own that would go back as the skill is now is in the archive, for sure. */
  const isHeldBack = (botId: string, skillId: string): boolean => {
    const own = rows.owns(botId)[skillId];
    if (own === undefined) return false;
    try {
      const waits = waitingOf(botId, own, rows.copy(skillId, botId));
      return waits.some(({ as }) => isArchived(botId, as));
    } catch {
      return false;
    }
  };

  /**
   * One skill as it should be in the bot's folder, with what stood aside for it, and what is there; or
   * the version to build before that, when `built` isn't it.
   */
  const settle = (
    botId: string,
    skillId: string,
    late: boolean,
    room: Room,
    built: Built | undefined,
  ): CopyRan | ToBuild => {
    let copy = rows.copy(skillId, botId);
    let own = rows.owns(botId)[skillId];
    if (copy.placing !== null) {
      const at = `skills/${copy.placing.name}`;
      // Its own, the same in every file, may still stand there.
      const still = own?.entries.some((entry) => entry.at === at && !isArchived(botId, entry.as));
      // A start cut short had renamed it into place.
      if (!still && isOneOf(held(botId, copy.placing.name), [copy.placing.hash])) {
        if (copy.has !== null && copy.has.name !== copy.placing.name) unlink(botId, copy.has.name);
        rows.placed(skillId, botId, copy.placing.id);
      } else rows.placing(skillId, botId, null);
      copy = rows.copy(skillId, botId);
      own = rows.owns(botId)[skillId];
    }
    // Only after recognizing a copy already installed can we tell which names are occupied.
    const undone = comingBack(own);
    const windows = process.platform === "win32";
    if (windows && copy.has !== null && (!copy.on || own !== undefined)) {
      // Never take a junction or a loose file in the shared copy's place for that copy.
      const skills = walk(folderOf(botId), ["skills"], false);
      const entry = skills && entryAt(join(skills.at(-1)!.path, copy.has.name));
      if (entry && !entry.isDirectory())
        throw new CopyLeft(
          own
            ? libraryOwnWaits(`skills/${copy.has.name}`)
            : libraryCopyBlocked(`skills/${copy.has.name}`),
        );
    }
    let links: LinkInWay[] = [];
    // Nothing of an Undo is done while the bot's archive can't be looked at, which this throws for.
    const undoing = own?.move === "back";
    for (const { as } of undoing ? own!.entries : []) isArchived(botId, as);
    if (windows && own) {
      // Nor while one of its places is taken or can't be checked. Anything else goes on without.
      try {
        const found = checkReturns(botId, own, copy, isGoing(botId, copy, own));
        if (undoing && found.why !== undefined) throw new CopyLeft(found.why);
        links = found.links;
      } catch (error) {
        if (undoing) throw error;
      }
    }
    // Undone before a run moved any, or a start cut short had put them back.
    if (copy.on && own?.move === "back" && !undone.some(({ as }) => isArchived(botId, as)))
      giveBack(botId, skillId);
    let ran: CopyRan | ToBuild;
    try {
      ran = settleCopy(botId, copy, late, room, built, links);
    } catch (error) {
      if (copy.on) leftOut(botId, skillId);
      if (!(error instanceof Unlisted)) throw error;
      // A name that couldn't be checked keeps what is here, and with it the originals aside.
      const why = isHeldBack(botId, skillId) ? libraryOwnUnchecked : libraryCopyUnchecked;
      throw new CopyLeft(why(error.folder));
    }
    if ("build" in ran) return ran;
    giveBack(botId, skillId);
    const { on } = rows.copy(skillId, botId);
    // Undone with the skill still on: its own keeps the name again.
    if (on && ran.versionId === null && undone.length > 0) throw new CopyLeft(LIBRARY_COPY_TAKEN);
    return ran;
  };
  const settleCopy = (
    botId: string,
    copy: BotCopy,
    late: boolean,
    room: Room,
    built: Built | undefined,
    links: readonly LinkInWay[],
  ): CopyRan | ToBuild => {
    const { skillId } = copy;
    const own = rows.owns(botId)[skillId];
    const { now: next, on } = copy;
    const current = copy.has?.id === next.id;
    let seen: Held =
      copy.has === null ? "none" : held(botId, copy.has.name, on && current ? room : undefined);
    // The current version, whatever its row says: the same files under a later one, or newer than
    // its row, as beside a record put back from an older copy.
    const isNext = on && copy.has?.name === next.name && isOneOf(seen, [next.hash]);
    if (isNext) copy = { ...copy, has: next };
    const { has } = copy;
    if (typeof seen === "object" && !isOneOf(seen, givenOf(copy))) seen = "changed";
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
      else if (!takeOut(botId, copy, has.name, seen, links))
        throw new CopyLeft(LIBRARY_COPY_CHANGING);
      return { skillId, versionId: null, changed: null };
    }
    const { itsCopy, keepsName, inWay } = returning(botId, copy, own);
    if (itsCopy !== undefined || keepsName) {
      if (has !== null && inWay && !takeOut(botId, copy, has.name, seen, links)) {
        throw new CopyLeft(LIBRARY_COPY_CHANGING);
      }
      if (itsCopy !== undefined) {
        rows.placed(skillId, botId, itsCopy.copy!);
        return { skillId, versionId: itsCopy.copy!, changed: true };
      }
      if (!inWay && has !== null && seen !== "none") return there(seen === "changed");
      return { skillId, versionId: null, changed: null };
    }
    const giving =
      own !== undefined && givesWay(own, copy) ? givingWay(botId, copy, own, seen) : undefined;
    if (seen === "changed") {
      if (giving === undefined) return there(true);
      if (late) throw new CopyLeft(LIBRARY_COPY_LATER);
      const done = put(botId, copy, undefined, giving, built, links);
      return typeof done === "object" ? done : { skillId, versionId: next.id, changed: false };
    }
    if (isNext) {
      if (giving !== undefined) {
        rows.setOwn(skillId, botId, giving);
        standAside(botId, giving);
      }
      if (!current || giving !== undefined) rows.placed(skillId, botId, next.id);
      return there(false);
    }
    if (late) throw new CopyLeft(LIBRARY_COPY_LATER);
    const done = put(botId, copy, seen === "none" ? undefined : has!.name, giving, built, links);
    if (typeof done === "object") return done;
    if (!done) return there(true);
    return { skillId, versionId: next.id, changed: false };
  };

  /**
   * `settle`, with the version it needs built between two steps of it. Anything may have changed
   * meanwhile, so the second looks at all of it again, and asks for another version if it is that now.
   */
  function* settling(
    botId: string,
    skillId: string,
    pace: Pace,
    room: Room,
  ): Generator<void, CopyRan> {
    const had = { ...room };
    let built: Built | undefined;
    try {
      for (;;) {
        // Looked at twice, it takes from the room once.
        Object.assign(room, had);
        const done = settle(botId, skillId, built === undefined && pace.late(), room, built);
        if (!("build" in done)) {
          pace.brought ||= built !== undefined && done.versionId === built.id;
          return done;
        }
        if (built !== undefined) remove(built.path);
        try {
          built = yield* build(botId, done.build, pace);
        } catch (error) {
          built = undefined;
          if (!(error instanceof Stopped)) leftOut(botId, skillId);
          throw error;
        }
      }
    } finally {
      if (built !== undefined) remove(built.path);
    }
  }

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
    const pace: Pace = {
      brought: false,
      late: () => pace.brought && performance.now() - began > LIBRARY_PLACE_MAX_MS,
    };
    if (!beside) {
      try {
        tidy(botId);
      } catch {
        // Looked for again at the bot's next run.
      }
    }
    for (const skillId of rows.copyIds(botId)) {
      if (beside) ran.push(asItIs(botId, skillId, false, room));
      else {
        try {
          ran.push(yield* settling(botId, skillId, pace, room));
        } catch (error) {
          if (error instanceof Stopped) return;
          // By version: what is wrong with one says nothing of the next, also one edited since.
          const copy = rows.copy(skillId, botId);
          const held = asItIs(botId, skillId, true);
          left.set(copy.now.id, whyLeft(error));
          if (!copy.on && held.versionId !== null) {
            const undo = rows.owns(botId)[skillId]?.move === "back";
            left.set(
              skillId,
              undo ? whyLeft(error) : held.changed === false ? stillUsable : removalFailed,
            );
          }
          ran.push(held);
        }
      }
      yield;
      if (isStopped(botId)) return;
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

  const isChangedCopy = (botId: string, has: CopyVersion | null): boolean => {
    const seen = has === null ? "none" : held(botId, has.name);
    return seen !== "none" && seen !== "empty" && !isOneOf(seen, [has!.hash]);
  };

  return {
    ownAt(botId, { id, name, hash }, changed) {
      try {
        const own: string[] = [];
        let unchecked: string | undefined;
        // Each by itself: what one folder has is known also when another can't be looked in.
        for (const place of KEPT_IN) {
          try {
            own.push(...takenIn(botId, place, name, rows.copyNames(botId)));
          } catch (error) {
            // The bot's folder is gone.
            if (error instanceof BotError && error.code === "not-found") return undefined;
            unchecked ??= error instanceof Unlisted ? error.folder : place.join("/");
          }
        }
        const same = (at: string) =>
          isOneOf(held(botId, basename(at), undefined, at.split("/").slice(0, -1)), [hash]);
        if (!own.every(same)) return "another";
        if (id !== undefined) {
          // Undone, and not back yet.
          const back = comingBack(rows.owns(botId)[id]);
          const { has } = rows.copy(id, botId);
          const isBack = back.some((entry) => changed || entry.copy === undefined);
          if (own.length === 0 && isBack) return "another";
          try {
            if (own.length === 0 && changed && isChangedCopy(botId, has)) return "another";
          } catch {
            unchecked ??= "skills"; // Where the copy is.
          }
        }
        if (unchecked !== undefined) return { unchecked };
        return own.length > 0 ? "same" : undefined;
      } catch (error) {
        // It changed as it was looked at: the bot's next run says so.
        if (error instanceof BotError) return undefined;
        throw error;
      }
    },
    returning(botId, copy) {
      try {
        return returning(botId, copy);
      } catch {
        return { keepsName: false }; // Its folder can't be looked at.
      }
    },
    leftWhy(botId, copy) {
      const why = rows.leftFor(botId)[copy.now.id];
      if (why === undefined) return undefined;
      try {
        // Its own of that name keeps it out, whatever did as the run started; unless it gives way.
        const gives = givesWay(rows.owns(botId)[copy.skillId], copy);
        const own = takenBy(botId, copy.now.name, rows.copyNames(botId));
        if (!gives && own.length > 0) return LIBRARY_COPY_TAKEN;
      } catch {
        // Its folder can't be looked at.
      }
      return why === LIBRARY_COPY_TAKEN || why === LIBRARY_COPY_LATER ? undefined : why;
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
      // Asked in the step that looks in the folder: a run may put or take one between two steps.
      const isOwn = (path: string): boolean => {
        const name = basename(path);
        if (path.startsWith("skills/") && rows.copyNames(botId).includes(name)) return false;
        // What a person agreed gives way is on its way out.
        return !Object.entries(rows.owns(botId)).some(([skillId, own]) => {
          const copy = rows.copy(skillId, botId);
          return givesWay(own, copy) && agreedNow(own, copy) && folded(own.name) === folded(name);
        });
      };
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
        // A loose file or a link is no skill.
        if (!isOwn(path) || entryAt(join(folderOf(botId), path))?.isDirectory() !== true) continue;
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
        if (isStopped(botId)) return;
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
    ownWaiting,
    remove(botId, name, at, from, listed) {
      const copy = rows
        .copyIds(botId)
        .map((skillId) => rows.copy(skillId, botId))
        .find(({ has, placing }) => (has ?? placing)?.name === name);
      if (copy === undefined) return undefined;
      const seen = held(botId, name);
      // Nothing there to remove: refused as any skill the bot hasn't got.
      if (seen === "none" || seen === "empty") return undefined;
      const given = givenOf(copy);
      let gone: string | undefined;
      if (isOneOf(seen, given)) {
        if (listed) skillToArchive(botsRoot, botId, name, listed);
        gone = moveAside(botId, skillsOf(botId), name, given);
      }
      let archived = `${name}-${Math.floor(at)}`;
      if (gone === undefined) archived = removeSkill(botsRoot, botId, name, at, listed);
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
      /** What `look` answers, or a refusal that names the folder it couldn't look in. */
      const orRefuse = (look: () => boolean, parts: string[]): boolean => {
        try {
          return look();
        } catch (error) {
          const shut = error instanceof Unlisted ? error.folder : shutOn(botId, parts).join("/");
          throw new BotError("invalid", asMessage(libraryBackUnchecked(shut)));
        }
      };
      if (orRefuse(() => isArchived(botId, archived), ["archive", "skills"])) {
        const name = restoreSkill(botsRoot, botId, archived, () => waiting(botId));
        rows.backAsOwn(skillId, botId);
        return name;
      }
      const { deleted, name } = rows.skill(skillId) as { deleted: boolean; name: string };
      if (deleted || !isHere(botId)) throw new BotError("invalid", asMessage(NO_REMOVED_SKILL));
      if (orRefuse(() => isTaken(botId, name), ["skills"]))
        throw new BotError("invalid", asMessage(skillBackTaken(name)));
      keepShared(record, rows, () => rows.switchBot(skillId, botId, true, from, at), { from, at });
      // A run that is going would be told it learned it: the bot's next one gets it then.
      const running = record.view((state) =>
        state
          .unfinishedTurns()
          .some((turn) => turn.status === "running" && state.task(turn.taskId)?.botId === botId),
      );
      if (running) return name;
      try {
        // At once, as the app's answer waits for it.
        const steps = settling(botId, skillId, { brought: false, late: () => false }, newRoom());
        while (steps.next().done !== true);
        linkAfterSkillEdit(botsRoot, botId, () => waiting(botId));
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
    waiting,
    isShared: (botId, name) => rows.copyNames(botId).includes(name),
    tookOut: (botId, archived) => rows.takenOutAs(botId, archived) !== undefined,
    close: () => (closed = true),
  };
}
