// A bot is a folder under the bots root: `bot.json` and `CLAUDE.md` are the engine's, the
// Markdown files are the bot's. This is the only code that makes, reads, changes or removes one.
// It never follows a link: not a linked bot folder, nor a link inside one (see files.ts for
// what that guarantees while the bot's agent changes its folder).
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  type BigIntStats,
  type Dirent,
  type Stats,
} from "node:fs";
import { opendir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { steadyPathFacts, type AgentCommand, type PathFacts } from "@clawtrate/agents";
import { checkFolderFile, holdFolder, verifyPaths } from "./hold-windows.ts";
import {
  AGENTS,
  BOT_FOLDER,
  PICTURE_MAX_BYTES,
  botJson,
  checkLabel,
  checkName,
  checkFast,
  checkOneOf,
  checkPicture,
  checkSetting,
  folderFor,
  parseBot,
  parseBotSettings,
  PERMISSIONS,
  PICTURE_FILES,
  withClosedTo,
  withLabel,
  type Bot,
  type BotAgent,
  type BotClosedTo,
  type BotPermissions,
  type PictureFile,
  type PictureInput,
} from "./bot.ts";
import {
  asMessage,
  BotError,
  codeOf,
  entryAt,
  flushFolder,
  hashText,
  idAt,
  inTurns,
  isDeviceName,
  isUnavailable,
  isSampleEnv,
  isOwnName,
  confirmFolders,
  PLAIN_NAME,
  readBytes,
  readFile,
  readPiece,
  readSteadyBytes,
  seeFolder,
  walk,
  writeAt,
  writeFile,
  writeNewFile,
  type BotErrorCode,
  type FilePiece,
  type Folder,
  type ReadResult,
} from "./files.ts";
import { canReceive, receiveFiles, type ReceivedFile } from "./received.ts";
import {
  JUNCTIONS_END_WAIT_MS,
  JUNCTIONS_TIMEOUT_MS,
  junctionsEnded,
  makeJunctions,
} from "./junctions.ts";
import {
  agentSkillFiles,
  isEngineSkillEntry,
  isSkillName,
  isSkillPlace,
  linkSkills,
  SKILL_PLACES,
  type LeftSkill,
  type SkillCalls,
} from "./skills.ts";
import { fold, holdsWords } from "../fold.ts";
import {
  BOT_FILE_MAX_BYTES,
  FILE_GONE,
  FILE_NOT_ALLOWED,
  FILE_UNREADABLE,
  fullDiskLine,
  hasForbiddenControlCharacter,
  INSTRUCTIONS_CONTROL_REFUSED,
  INSTRUCTIONS_MAX_BYTES,
  KNOWN_AGENTS,
  ROOM_THEN_AGAIN,
  SOUL_CONTROL_REFUSED,
  SOUL_MAX_BYTES,
  type ContextPart,
  type FolderEntry,
  type MemoryScope,
} from "../wire/frames.ts";
import { fitMemory } from "../memory/fit.ts";
import { isFull } from "../record-copy.ts";
import { readSkills, skillMarks, skillsChanged, type SkillMarks } from "./learned.ts";
import { isAgentsAlone, splitSkill } from "./skill-file.ts";
import { trashFolder, type FolderGone, type TrashPlace } from "./trash.ts";
import {
  readGivenFiles,
  REFERENCES_FOLDER,
  referencesText,
  type CopiedReference,
  type GivenReference,
  type ReferenceFile,
} from "./references.ts";

export { BOT_CREATE_CONTENT_MAX_BYTES, BOT_LABEL_MAX_CHARS, PICTURE_MAX_BYTES } from "./bot.ts";
export type {
  Bot,
  BotAgent,
  BotPermissions,
  BotPicture,
  PictureDescription,
  PictureFile,
  PictureInput,
} from "./bot.ts";
export { BotError, type BotErrorCode } from "./files.ts";
export {
  PLACE_ENTRIES_MAX,
  SKILL_PLACES,
  type LeftReason,
  type LeftSkill,
  type SkillCalls,
} from "./skills.ts";

/** The largest `bot.json` that is read. */
export const BOT_JSON_MAX_BYTES = 64 * 1024;
export { BOT_FILE_MAX_BYTES, INSTRUCTIONS_MAX_BYTES, SOUL_MAX_BYTES };
/** Why a job given beside a soul is refused: a bot's job is its `SOUL.md`, one text. */
export const SOUL_IS_JOB = "a bot's soul is its job: give one or the other";
/** The largest skill folder, all its files together, that is brought over or copied. */
export const SKILL_MAX_BYTES = 8 * 1024 * 1024;
/** A copy of a bot copies at most this many files and folders of its skills. */
export const BOT_COPY_FILES_MAX = 500;
/**
 * And at most this many bytes, its `AGENTS.md`, `SOUL.md`, picture and skills together: four
 * skills at their largest, with room for the rest. The files the person gave it have their own
 * limits, `REFERENCE_FILES_MAX` of `BOT_FILE_MAX_BYTES` each, and don't count here.
 */
export const BOT_COPY_MAX_BYTES = 40 * 1024 * 1024;
/** And goes at most this many folders below a skill's own folder. */
export const BOT_COPY_DEPTH_MAX = 8;
/** How much of the memory files, together, the start-of-turn text carries. */
export const TURN_MEMORY_MAX_BYTES = 16 * 1024;
/** Of it, each of the four files has this much for itself, so none crowds out another. */
export const TURN_MEMORY_SHARE_BYTES = TURN_MEMORY_MAX_BYTES / 4;
/**
 * How much of the limit each memory file gets, by how much it needs: its share, then what the others
 * leave, in this order. The person's profile comes last, so it only takes what the bot's own leaves.
 */
const SPARE_ORDER = ["USER.md", "MEMORY.md", "task", "personal"] as const;
function memoryRoom(needs: Partial<Record<(typeof SPARE_ORDER)[number], number>>) {
  const room = SPARE_ORDER.map((part) => Math.min(needs[part] ?? 0, TURN_MEMORY_SHARE_BYTES));
  let spare = TURN_MEMORY_MAX_BYTES - room.reduce((sum, bytes) => sum + bytes, 0);
  return Object.fromEntries(
    SPARE_ORDER.map((part, at) => {
      const more = Math.min(spare, (needs[part] ?? 0) - room[at]!);
      spare -= more;
      return [part, room[at]! + more];
    }),
  ) as Record<(typeof SPARE_ORDER)[number], number>;
}
/** The person's profile: this file in the profile's folder, beside the bots' folders. */
export const PROFILE_FILE = "USER.md";
/** What the bot forgot, in its folder: never part of a turn, nor listed as memory. */
export const MEMORY_ARCHIVE_FILE = "archive/memory.md";
/**
 * The most a memory archive holds, a bot's or the profile's. Every note forgotten or corrected adds
 * to it for good, and none can be once it is full.
 */
export const MEMORY_ARCHIVE_MAX_BYTES = 16 * BOT_FILE_MAX_BYTES;
const maxBytesOf = (name: string): number =>
  name === MEMORY_ARCHIVE_FILE ? MEMORY_ARCHIVE_MAX_BYTES : BOT_FILE_MAX_BYTES;
/** A task's notes, in its bot's folder. */
export const taskNotesFile = (taskId: string): string => `memory/tasks/${taskId}.md`;
/** A file in a bot's folder past this many bytes is described, never read. */
export const FOLDER_FILE_MAX_BYTES = 32 * 1024 * 1024;
/** A read of a file in a bot's folder answers at most this many bytes. */
export const FOLDER_PIECE_BYTES = 512 * 1024;
/** `bot.workspace` lists at most this many entries a page. */
export const FOLDER_PAGE = 200;

const REMOVED = ".removed";
const CREATING = ".creating-";
/** An entry of `.removed`: the bot's folder, a dash and the time it was removed. */
const REMOVED_ENTRY = /^([a-z0-9]+(?:-[a-z0-9]+)*)-(\d+)$/;
/** What the engine writes in a bot's `CLAUDE.md`, and puts back when the file is gone. */
export const CLAUDE_MD = "@AGENTS.md\n";
/** The bot's own files at the top of its folder; `memory/` and `skills/` below it are its own too. */
export const BOT_OWN_FILES = [
  "AGENTS.md",
  "SOUL.md",
  "MEMORY.md",
  "USER.md",
  "IDENTITY.md",
] as const;
export const BOT_OWN_FOLDERS = ["memory/", "skills/"] as const;
/** The files in a bot's folder the engine writes. */
export const BOT_ENGINE_FILES = ["bot.json", "CLAUDE.md"] as const;
const OWN_FILES = new Set<string>(BOT_OWN_FILES);
const ENGINE_FILES = new Set<string>(BOT_ENGINE_FILES);
const SEGMENT = PLAIN_NAME;

export interface NewBot {
  /** The folder to make, exactly; by default the first free one from the name. */
  id?: string;
  name: string;
  /** The line under its name; none by default. */
  label?: string | null;
  /** Who the bot is and its job: the first `SOUL.md`; none by default. */
  job?: string;
  /** The first `AGENTS.md`, exactly as given; empty by default. */
  instructions?: string;
  /** Another bot whose `AGENTS.md` the first one copies, as it is when the folder is made. */
  instructionsFrom?: string;
  /** The first `SOUL.md`, exactly as given, in place of a job: none is taken beside it. */
  soul?: string;
  /**
   * Another bot the new one is a copy of: its `AGENTS.md`, `SOUL.md`, picture, skills and the
   * files the person gave it are copied as they are when the folder is made (see `readCopy`), in
   * place of `job`, `instructions`, `instructionsFrom`, `soul` and `picture`.
   */
  copyOf?: string;
  /** Confirm the original bot again after the last yield and before publishing a copy. */
  checkSource?: () => void;
  /** Absent on copies queued before the engine kept the source's creation time. */
  sourceCreatedAt?: number;
  /** Who may not message it, as the record has it; everyone may by default. */
  closedTo?: BotClosedTo | null;
  /**
   * With `copyOf`: reads the files the record says the person gave that bot. Each it still has is
   * copied into the new one's `references/`; nothing else of that folder is.
   */
  references?: () => readonly GivenReference[];
  agent: BotAgent;
  picture?: PictureInput | null;
  model?: string | null;
  effort?: string | null;
  fast?: boolean;
  permissions?: BotPermissions;
  /** When it was made, in milliseconds; now by default. */
  at?: number;
}

export interface BotFile {
  text: string;
  /** What a write of this file must name; null when the file is not there. */
  hash: string | null;
}

export interface BotFileEntry {
  name: string;
  size: number;
  /** Null when the file is too large to read. */
  hash: string | null;
  /** When it was last written, to the millisecond. */
  changedAt: number;
}

export interface BotList {
  bots: Bot[];
  /** Folders under the root that are not bots, or could not be read, left as they are. */
  notBots: { folder: string; reason: BotErrorCode }[];
}

/** Runs `run`, turning a raw file-system failure into a BotError that names no path. */
function guard<T>(what: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof BotError) throw error;
    if (isFull(error))
      throw new BotError("disk-full", asMessage(`${fullDiskLine(false)} ${ROOM_THEN_AGAIN}`));
    const code = codeOf(error);
    throw new BotError("unavailable", `${what}: ${typeof code === "string" ? code : "failed"}`);
  }
}

const label = (id: string): string => (BOT_FOLDER.test(id) ? `bot ${id}` : "a bot");

function checkRoot(root: string): void {
  let isFolder = false;
  try {
    isFolder = statSync(root).isDirectory();
  } catch {
    // Reported below.
  }
  if (!isFolder) throw new BotError("not-found", "the bots folder is not there");
}

function checkTime(at: number): void {
  if (!Number.isSafeInteger(at) || at < 0) {
    throw new BotError("invalid", "a time is whole milliseconds, not before 1970");
  }
}

/** The ids `.removed` holds, so a new bot never takes a folder an Undo would put back. */
function removedIds(root: string): Set<string> {
  const removed = join(root, REMOVED);
  if (entryAt(removed)?.isDirectory() !== true) return new Set();
  return new Set(readdirSync(removed).flatMap((entry) => REMOVED_ENTRY.exec(entry)?.[1] ?? []));
}

/**
 * The file-system calls that put a bot's folder in place; a test gives ones that behave as another
 * system's do. `stat` is `lstat` with bigint numbers, undefined when nothing is at the path.
 */
export interface FolderCalls {
  rename: (from: string, to: string) => void;
  stat: (path: string) => BigIntStats | undefined;
}

const SYSTEM_CALLS: FolderCalls = {
  rename: renameSync,
  stat: (path) => lstatSync(path, { bigint: true, throwIfNoEntry: false }),
};

/** The empty folder that holds a bot's name, as it was seen when it was taken. */
interface Claim {
  id: string;
  path: string;
  dev: bigint;
  ino: bigint;
  birthtimeNs: bigint;
}

const claimed = (root: string, id: string, calls: FolderCalls): Claim => {
  const path = join(root, id);
  const entry = calls.stat(path);
  if (entry?.isDirectory() !== true) throw new BotError("unavailable", "the name was taken");
  const { dev, ino, birthtimeNs } = entry;
  return { id, path, dev, ino, birthtimeNs };
};

/** Takes the first free folder name by making it empty; a name another create took is skipped. */
function claimFolder(root: string, base: string, calls: FolderCalls): Claim {
  const removed = removedIds(root);
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (removed.has(id) || isDeviceName(id)) continue;
    try {
      mkdirSync(join(root, id));
      return claimed(root, id, calls);
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
  }
}

/** Whether `path` is an empty real folder: what a claim leaves when the engine stops before the rename. */
function isEmptyFolder(path: string): boolean {
  return entryAt(path)?.isDirectory() === true && readdirSync(path).length === 0;
}

/** Takes exactly the folder `id` by making it empty, or by taking over an empty one a claim left. */
function claimExact(root: string, id: string, calls: FolderCalls): Claim {
  if (!BOT_FOLDER.test(id) || isDeviceName(id)) throw new BotError("invalid", "not a bot's id");
  const taken = () => new BotError("exists", "another folder has the bot's name");
  if (removedIds(root).has(id)) throw taken();
  try {
    mkdirSync(join(root, id));
    return claimed(root, id, calls);
  } catch (error) {
    if (codeOf(error) !== "EEXIST") throw error;
    if (isEmptyFolder(join(root, id))) return claimed(root, id, calls);
    throw taken();
  }
}

/**
 * Clears what a create of `id` that did not finish left: an empty claimed folder. Anything else
 * at that name is not the engine's and stays.
 */
export function clearUnfinishedCreate(root: string, id: string): void {
  guard(label(id), () => {
    if (!BOT_FOLDER.test(id) || isDeviceName(id)) throw new BotError("invalid", "not a bot's id");
    if (isEmptyFolder(join(root, id))) rmdirSync(join(root, id));
  });
}

/** What Windows answers when a folder is renamed onto a folder that is there. */
const ONTO_FOLDER = new Set<unknown>(["EPERM", "EEXIST", "ENOTEMPTY"]);
/** What Windows answers while a file in the folder is held open for a moment, as by a scanner. */
const HELD = new Set<unknown>(["EBUSY", "EACCES", "EPERM"]);
/** How often a held folder's rename is tried again, and how long it waits before each. */
const HELD_RETRIES = 5;
const HELD_WAIT_MS = 100;

/**
 * Waits on this thread: the bots' file work is synchronous, so a held rename blocks the engine
 * for at most `HELD_RETRIES * HELD_WAIT_MS`.
 */
const pause = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * Whether `entry`, what is at the claim's path, is still the real folder the claim made: the same
 * device, inode and birth time. A file system can give a folder made just after the claim was
 * removed the claim's inode number (ext4 often does), and the birth time tells them apart. Where
 * the file system keeps no birth time, Node reports 0 (or, without statx, the change time), and a
 * 0 leaves only the device and inode: such a folder is then taken for the claim.
 */
const isClaim = (claim: Claim, entry: BigIntStats | undefined): boolean =>
  entry?.isDirectory() === true &&
  entry.dev === claim.dev &&
  entry.ino === claim.ino &&
  entry.birthtimeNs === claim.birthtimeNs;

/** Removes the claim while it is still the folder made; anything else there stays. */
function releaseClaim(claim: Claim, calls: FolderCalls): void {
  try {
    if (isClaim(claim, calls.stat(claim.path))) rmdirSync(claim.path);
  } catch {
    // The failure that brought us here is the one to report.
  }
}

/**
 * Renames the folder `from` onto `claim`, the empty folder that holds its name. POSIX replaces the
 * claim. Where a folder cannot be renamed onto another (Windows), the claim is removed and the
 * rename made at once. A rename refused while the folder may be held is tried again a few times.
 * Something other than the claim at the name fails as unavailable and stays; any other failure is
 * the rename's own, and the claim is removed while it is still the folder made. `before` runs ahead
 * of each try: when it throws, nothing is renamed, the claim goes the same way, and that is thrown.
 */
function renameOntoClaim(
  from: string,
  claim: Claim,
  calls: FolderCalls,
  before: () => void = () => {},
): void {
  let ours = true;
  for (let retries = 0; ;) {
    try {
      before();
    } catch (error) {
      if (ours) releaseClaim(claim, calls);
      throw error;
    }
    try {
      calls.rename(from, claim.path);
      return;
    } catch (error) {
      const code = codeOf(error);
      const entry = calls.stat(claim.path);
      if (entry !== undefined && !(ours && isClaim(claim, entry))) {
        throw new BotError("unavailable", "the name was taken");
      }
      if (entry !== undefined && ONTO_FOLDER.has(code)) {
        rmdirSync(claim.path);
        ours = false;
      } else if (HELD.has(code) && retries < HELD_RETRIES) {
        retries += 1;
        pause(HELD_WAIT_MS);
      } else {
        if (ours) releaseClaim(claim, calls);
        throw error;
      }
    }
  }
}

/**
 * Moves a bot to the folder `to`, which must be free, and gives it that id. With `checked`, the ids
 * of the folder its caller checked, the folder at `from` must be that one before its `bot.json` is
 * read and before each try at the rename, or nothing is moved: another folder put at its path stays
 * there as it is. The folder that lands at `to` must be it too, or nothing is written in it. Its
 * `bot.json` and the repair after are held to those ids at every step: another folder put at `to`
 * meanwhile gets nothing.
 */
export function moveBot(
  root: string,
  from: string,
  to: string,
  given: Partial<FolderCalls> = {},
  checked?: { dev: bigint; ino: bigint },
): Bot {
  return guard(label(from), () => {
    const calls = { ...SYSTEM_CALLS, ...given };
    const changed = () => new BotError("unavailable", "the folder changed while it was moved");
    const source = () => {
      if (checked !== undefined && !sameIds(calls.stat(join(root, from)), checked)) throw changed();
    };
    source();
    const { folder, bot } = openBot(root, from, "write", checked);
    renameOntoClaim(folder, claimExact(root, to, calls), calls, source);
    if (checked !== undefined && !sameIds(calls.stat(join(root, to)), checked)) throw changed();
    // Adopted under a new id, open to everyone.
    const { closedTo: _closedTo, ...open } = bot;
    const moved = { ...open, id: to };
    writeFile(walk(join(root, to), [], false, checked) as Folder[], "bot.json", botJson(moved));
    flushFolder(root);
    return repairBot(root, to, checked);
  });
}

/** Which names of files a disk holds, each false when it isn't known. */
export interface DiskNames {
  /** Names with accents, spaces and signs, not only plain ones (`PLAIN_NAME`). */
  takesNames: boolean;
  /**
   * Names with accents and spaces, as long as Windows holds them too: what a disk says that refuses
   * some signs. Its own field, as an engine that doesn't know it sends plain names alone.
   */
  takesWindowsNames?: true;
  /** Its engine takes a file a person gave a bot under a name in any language, whatever its disk. */
  givenNames?: true;
  /** Two names that differ only in capitals, as two. */
  tellsCaseApart: boolean;
  /** Two names that differ only in how an accent is written, as two. */
  tellsAccentsApart: boolean;
}

/** Which names the disk under `root` holds, each tried by itself with a folder of its own there. */
export function diskNames(root: string): DiskNames {
  /** Whether it holds a name with `part` in it, and has nothing under what `other` makes of it. */
  const holds = (part: string, other?: (name: string) => string): boolean => {
    const name = `${CREATING}case-${part}${randomUUID()}`;
    try {
      mkdirSync(join(root, name));
      try {
        return other === undefined || entryAt(join(root, other(name))) === undefined;
      } finally {
        rmdirSync(join(root, name));
      }
    } catch {
      return false;
    }
  };
  const takesNames = holds("\u00e9 :?-");
  return {
    takesNames,
    ...(!takesNames && holds("\u00e9 -") && { takesWindowsNames: true }),
    tellsCaseApart: holds("", (name) => name.toUpperCase()),
    tellsAccentsApart: holds("\u00e9-", (name) => name.normalize("NFD")),
  };
}

/**
 * Removes the half-made bots an engine that stopped left behind. Only at start, before any is made.
 * One that can't be removed stays until the next start.
 */
export function removeHalfMade(root: string): void {
  for (const name of readdirSync(root)) {
    if (!name.startsWith(CREATING)) continue;
    try {
      if (entryAt(join(root, name))?.isDirectory() !== true) continue;
      rmSync(join(root, name), { recursive: true, force: true });
    } catch {
      // Never a reason not to start.
    }
  }
}

/**
 * Text a new bot's file starts with, checked as `checkInstructions` says, named `what`; refused
 * with `control` when it holds a control character.
 */
function fileText(
  text: unknown,
  what: string,
  verb: "is" | "are",
  max: number,
  control: string,
): string {
  if (typeof text !== "string" || !text.isWellFormed()) {
    throw new BotError("invalid", `a bot's ${what} ${verb} text`);
  }
  if (hasForbiddenControlCharacter(text)) throw new BotError("invalid", asMessage(control));
  if (Buffer.byteLength(text) > max)
    throw new BotError("too-large", `the ${what} ${verb} too long`);
  return text;
}

/**
 * Text a new bot's `AGENTS.md` can start with: well-formed, no control character but a tab or a
 * line break, at most `INSTRUCTIONS_MAX_BYTES`. It is a file's content, so it is never changed.
 */
export const checkInstructions = (text: unknown): string =>
  fileText(text, "instructions", "are", INSTRUCTIONS_MAX_BYTES, INSTRUCTIONS_CONTROL_REFUSED);

/** Text a new bot's `SOUL.md` can start with: checked as instructions are, at most `SOUL_MAX_BYTES`. */
export const checkSoul = (text: unknown): string =>
  fileText(text, "soul", "is", SOUL_MAX_BYTES, SOUL_CONTROL_REFUSED);

/** The bot's `AGENTS.md` as it is now, its bytes; empty when it has none. Never through a link. */
function instructionsOf(root: string, id: string): Uint8Array {
  const { folders } = openBot(root, id, "read");
  return readBytes(folders, "AGENTS.md", INSTRUCTIONS_MAX_BYTES)?.bytes ?? new Uint8Array();
}

/** What a copy of a bot starts with, read from that bot's folder. */
interface Copy {
  /** The bot's own folder, as it was seen. */
  folders: Folder[];
  agents: Uint8Array;
  soul: Uint8Array;
  picture: { picture: Bot["picture"]; bytes?: Uint8Array };
  /** The skills' folders and files, each by its parts under the bot's folder, a folder first. */
  skills: { parts: string[]; bytes?: Uint8Array; runs?: boolean }[];
}

/**
 * Reads what a copy of the bot `id` starts with, writing nothing: its `AGENTS.md` and `SOUL.md`, its
 * picture, and each skill of its `skills/` that `listBotFiles` lists, with every plain file and
 * folder of it that isn't hidden. The files the person gave it are read by `readGivenFiles`.
 * All in one step, so no write of the engine's comes between two of these files. Nothing is read
 * through a link: a link, a file with a name elsewhere too (a hard link) or anything else that is
 * not a plain file or a folder is skipped. Each file is read whole as `readSteadyBytes` reads one,
 * so a file that changed or was replaced while it was read fails the copy as changed. Past a bound
 * (`SKILL_MAX_BYTES` a skill, `BOT_COPY_FILES_MAX` files and folders, `BOT_COPY_MAX_BYTES` in all,
 * `BOT_COPY_DEPTH_MAX` folders below a skill's own) it fails as too large.
 */
function readCopy(root: string, id: string, sourceCreatedAt?: number): Copy {
  const { folder, folders, bot } = openBot(root, id, "read");
  if (sourceCreatedAt !== undefined && bot.createdAt !== sourceCreatedAt) {
    throw new BotError("changed", "the bot was replaced before it was copied");
  }
  let total = 0;
  let count = 0;
  const counted = (bytes: Uint8Array): Uint8Array => {
    total += bytes.byteLength;
    if (total > BOT_COPY_MAX_BYTES) throw new BotError("too-large", "the bot is too large to copy");
    return bytes;
  };
  const read = (at: readonly Folder[], name: string, max: number) =>
    readSteadyBytes(at, name, max) ?? new Uint8Array();
  const agents = counted(read(folders, "AGENTS.md", INSTRUCTIONS_MAX_BYTES));
  const soul = counted(read(folders, "SOUL.md", SOUL_MAX_BYTES));
  // A picture file whose bytes are not the type its name claims is no picture, as `readBotPicture`.
  let picture: Copy["picture"] = { picture: typeof bot.picture === "string" ? null : bot.picture };
  if (typeof bot.picture === "string") {
    const bytes = readSteadyBytes(folders, bot.picture, PICTURE_MAX_BYTES);
    let type: Bot["picture"] = null;
    try {
      if (bytes !== undefined) type = checkPicture({ bytes }).picture;
    } catch {
      // Not a picture: none.
    }
    if (bytes !== undefined && type === bot.picture)
      picture = { picture: type, bytes: counted(bytes) };
  }
  const skills: Copy["skills"] = [];
  const add = (entry: Copy["skills"][number]) => {
    count += 1;
    if (count > BOT_COPY_FILES_MAX) {
      throw new BotError("too-large", "the bot has too many skill files to copy");
    }
    skills.push(entry);
  };
  /**
   * Each plain file and folder that isn't hidden below the folder at `parts`, the last of the
   * checked folders `at`, with the bytes of the skill so far.
   */
  const copyFolder = (at: Folder[], parts: string[], size: number): number => {
    if (parts.length - 2 > BOT_COPY_DEPTH_MAX) {
      throw new BotError("too-large", "a skill's folders go too deep to copy");
    }
    add({ parts });
    const entries = readdirSync(join(folder, ...parts), { withFileTypes: true })
      .filter((entry) => isOwnName(entry.name))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      const path = [...parts, entry.name];
      if (entry.isDirectory()) {
        // Seen from its checked parent, and the folders above it checked again once.
        const below = seeFolder(join(folder, ...path));
        if (below === undefined) continue;
        const chain = [...at, below];
        confirmFolders(chain);
        size = copyFolder(chain, path, size);
        continue;
      }
      const seen = entryAt(join(folder, ...path));
      if (seen?.isFile() !== true || seen.nlink !== 1) continue;
      const bytes = readSteadyBytes(at, entry.name, SKILL_MAX_BYTES);
      if (bytes === undefined) continue;
      size += bytes.byteLength;
      if (size > SKILL_MAX_BYTES) throw new BotError("too-large", "a skill is too large to copy");
      add({ parts: path, bytes: counted(bytes), runs: (seen.mode & 0o111) !== 0 });
    }
    return size;
  };
  if (entryAt(join(folder, "skills"))?.isDirectory() === true) {
    const names = readdirSync(join(folder, "skills"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isSkillName(entry.name))
      .map((entry) => entry.name)
      .sort();
    let made = false;
    for (const name of names) {
      // A skill as `listBotFiles` lists one: a real folder holding a plain `SKILL.md`.
      const head = entryAt(join(folder, "skills", name, "SKILL.md"));
      if (head?.isFile() !== true || head.nlink !== 1) continue;
      if (!made) add({ parts: ["skills"] });
      made = true;
      const skill = walk(folder, ["skills", name], false);
      if (skill !== undefined) copyFolder(skill, ["skills", name], 0);
    }
  }
  return { folders, agents, soul, picture, skills };
}

/**
 * Makes a bot, all at once: it is built under a temporary name and renamed into place. Its
 * `AGENTS.md` starts with `instructions`, or a copy of the bot `instructionsFrom`'s, or empty, and
 * its `SOUL.md` with `soul`, or the job. A copy of the bot `copyOf` starts with that bot's files.
 */
export function createBot(root: string, input: NewBot, given: Partial<FolderCalls> = {}): Bot {
  return guard("creating a bot", () => {
    const steps = creating(root, input, given);
    for (;;) {
      const step = steps.next();
      if (step.done === true) return step.value.bot;
    }
  });
}

/**
 * As `createBot`, a file at a time with other work let through between them, for a copy, whose
 * files can be many and large. Answers with the files it was given too.
 */
export const copyBot = (
  root: string,
  input: NewBot & { copyOf: string },
): Promise<{ bot: Bot; references: CopiedReference[] }> => inTurns(creating(root, input, {}));

/** The steps of `createBot`, each at most one large file read or written. */
function* creating(
  root: string,
  input: NewBot,
  given: Partial<FolderCalls>,
): Generator<void, { bot: Bot; references: CopiedReference[] }> {
  const calls = { ...SYSTEM_CALLS, ...given };
  checkRoot(root);
  const name = checkName(input.name);
  if (input.job !== undefined && typeof input.job !== "string") {
    throw new BotError("invalid", "a bot's job is text");
  }
  const job = (input.job ?? "").trim();
  if (input.instructions !== undefined && input.instructionsFrom !== undefined) {
    throw new BotError("invalid", "a bot's instructions are given or copied, not both");
  }
  const instructions =
    input.instructions === undefined ? "" : checkInstructions(input.instructions);
  const soul = input.soul === undefined ? undefined : checkSoul(input.soul);
  if (soul !== undefined && job !== "") throw new BotError("invalid", SOUL_IS_JOB);
  const picture = input.picture == null ? undefined : checkPicture(input.picture);
  const createdAt = input.at ?? Date.now();
  checkTime(createdAt);
  const fields = {
    name,
    ...withLabel(checkLabel(input.label ?? null)),
    picture: picture?.picture ?? null,
    agent: checkOneOf(AGENTS, input.agent, "agent"),
    model: checkSetting(input.model ?? null, "model"),
    effort: checkSetting(input.effort ?? null, "effort"),
    fast: checkFast(input.fast ?? false),
    // A new bot asks first unless told otherwise; a `bot.json` without one still reads "full".
    permissions: checkOneOf(PERMISSIONS, input.permissions ?? "ask", "permissions"),
    createdAt,
  };
  // Read whole before anything is made, so a copy that cannot be read leaves nothing.
  const copy =
    input.copyOf === undefined ? undefined : readCopy(root, input.copyOf, input.sourceCreatedAt);
  const references =
    copy === undefined ? [] : yield* readGivenFiles(copy.folders, input.references ?? (() => []));
  if (copy !== undefined) fields.picture = copy.picture.picture;
  const pictureFile = copy === undefined ? picture : copy.picture;
  const temp = join(root, `${CREATING}${randomUUID()}`);
  mkdirSync(temp);
  let claim: Claim | undefined;
  try {
    const from = input.instructionsFrom;
    writeNewFile(
      temp,
      "AGENTS.md",
      copy?.agents ?? (from === undefined ? instructions : instructionsOf(root, from)),
    );
    writeNewFile(temp, "SOUL.md", copy?.soul ?? soul ?? (job === "" ? "" : `${job}\n`));
    writeNewFile(temp, "MEMORY.md", "");
    if (pictureFile?.bytes !== undefined) {
      writeNewFile(temp, pictureFile.picture as string, pictureFile.bytes);
    }
    for (const { parts, bytes, runs } of copy?.skills ?? []) {
      yield;
      if (bytes === undefined) mkdirSync(join(temp, ...parts));
      else writeNewFile(join(temp, ...parts.slice(0, -1)), parts.at(-1) as string, bytes);
      if (runs) chmodSync(join(temp, ...parts), 0o755);
    }
    for (const { parts, bytes } of copy?.skills ?? []) {
      yield;
      if (bytes === undefined) flushFolder(join(temp, ...parts));
    }
    if (references.length > 0) {
      const folder = join(temp, REFERENCES_FOLDER);
      mkdirSync(folder);
      for (const file of references) {
        yield;
        writeNewFile(folder, file.name, file.bytes);
      }
      flushFolder(folder);
    }
    writeNewFile(temp, "CLAUDE.md", CLAUDE_MD);
    input.checkSource?.();
    // From here to the end in one step: nothing comes between taking the name and the rename.
    claim =
      input.id === undefined
        ? claimFolder(root, folderFor(name), calls)
        : claimExact(root, input.id, calls);
    const bot: Bot = { id: claim.id, ...fields, ...withClosedTo(input.closedTo) };
    writeNewFile(temp, "bot.json", botJson(bot));
    flushFolder(temp);
    const into = claim;
    claim = undefined; // The rename clears the claim when it fails.
    renameOntoClaim(temp, into, calls);
    flushFolder(root);
    return { bot, references: references.map(({ bytes: _bytes, ...file }) => file) };
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    if (claim !== undefined) releaseClaim(claim, calls);
    throw error;
  }
}

/**
 * The bot's folder and `bot.json`. It writes nothing unless `repair` is set; then the engine's own
 * files are put back as the engine writes them. With `whole`, the folder's ids as its caller
 * checked them, all of it is done in that folder or not at all.
 */
function openBot(
  root: string,
  id: string,
  how: "read" | "write" | "repair" = "write",
  whole?: { dev: bigint; ino: bigint },
): { folder: string; folders: Folder[]; bot: Bot } {
  const repair = how === "repair";
  const { folder, folders } = botFolder(root, id, whole);
  const read = readFile(folders, "bot.json", BOT_JSON_MAX_BYTES);
  // Read, a bot of any agent this engine knows opens, one a newer build made among them; work that
  // writes in it takes only an agent this engine offers, so such a bot's folder is never changed.
  const kinds = how === "read" ? KNOWN_AGENTS : AGENTS;
  const bot = read === undefined ? undefined : parseBot(read.text, id, kinds);
  if (read === undefined || bot === undefined) throw new BotError("invalid", "not a bot");
  confirmFolders(folders);
  if (repair && read.text !== botJson(bot)) writeFile(folders, "bot.json", botJson(bot));
  if (repair && entryAt(join(folder, "CLAUDE.md")) === undefined) {
    writeFile(folders, "CLAUDE.md", CLAUDE_MD);
  }
  return { folder, folders, bot };
}

/** One bot's own folder as it was checked: the folder itself, and when its bot was made. */
export interface OwnFolder {
  seen: { dev: bigint; ino: bigint };
  createdAt: number;
}

/** As `openBot`; with `own`, only that very folder, still that bot's: any other is not found. */
function openOwn(root: string, id: string, how: "read" | "write", own?: OwnFolder) {
  const opened = openBot(root, id, how, own?.seen);
  if (own !== undefined && opened.bot.createdAt !== own.createdAt) {
    throw new BotError("not-found", "no such bot");
  }
  return opened;
}

/**
 * The folder at the bot's path, checked for a save: "missing" when it is gone or not the bot's, and
 * "held" when it or its `bot.json` can't be looked at now, which says neither. One whose `bot.json`
 * is gone or damaged is given too: the save, held to this very folder, decides.
 */
export function folderForSave(
  root: string,
  bot: Pick<Bot, "id" | "createdAt">,
): OwnFolder | "held" | "missing" {
  try {
    return guard(label(bot.id), () => {
      const { folders } = botFolder(root, bot.id);
      ownBotJson(folders, bot);
      return { seen: folders[0]!.whole!, createdAt: bot.createdAt };
    });
  } catch (error) {
    return isUnavailable(error) ? "held" : "missing";
  }
}

/**
 * The bot's folder, by its id, without reading its `bot.json`; with `whole`, the one with those
 * ids, held to them (see `walk`).
 */
function botFolder(
  root: string,
  id: string,
  whole?: { dev: bigint; ino: bigint },
): { folder: string; folders: Folder[] } {
  if (!BOT_FOLDER.test(id) || isDeviceName(id)) throw new BotError("invalid", "not a bot's id");
  const folder = join(root, id);
  return { folder, folders: walk(folder, [], false, whole) as Folder[] };
}

/** The bot's `bot.json`. It writes nothing. */
export const readBot = (root: string, id: string): Bot =>
  guard(label(id), () => openBot(root, id, "read").bot);

/**
 * As `readBot`, then writes the engine's own files again where they differ from the engine's; with
 * `whole`, only in the folder with those ids (see `openBot`).
 */
export const repairBot = (root: string, id: string, whole?: { dev: bigint; ino: bigint }): Bot =>
  guard(label(id), () => openBot(root, id, "repair", whole).bot);

/** A bot's folder as `findBots` found it: its bot, and the folder's ids as its `bot.json` was read. */
export interface FoundBot {
  bot: Bot;
  seen: { dev: bigint; ino: bigint };
}

/**
 * Every bot under the root, by folder name, as `listBots` finds them, with nothing written. Folders
 * whose names begin with a dot are skipped; a folder that is not a bot or cannot be read is listed
 * in `notBots` and the rest still are.
 */
export function findBots(root: string): { bots: FoundBot[]; notBots: BotList["notBots"] } {
  return guard("the bots folder", () => {
    checkRoot(root);
    const found: { bots: FoundBot[]; notBots: BotList["notBots"] } = { bots: [], notBots: [] };
    const entries = readdirSync(root, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    );
    for (const entry of entries) {
      if (entry.name.startsWith(".") || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
      try {
        found.bots.push(guard(label(entry.name), () => findBot(root, entry.name)));
      } catch (error) {
        const reason = error instanceof BotError ? error.code : "unavailable";
        found.notBots.push({ folder: entry.name, reason });
      }
    }
    return found;
  });
}

/** The bot in the folder `id`, read as work that writes in it would take it, with nothing written. */
function findBot(root: string, id: string): FoundBot {
  const entry = SYSTEM_CALLS.stat(join(root, id));
  if (entry === undefined) throw new BotError("not-found", "no such bot");
  const seen = { dev: entry.dev, ino: entry.ino };
  return { bot: openBot(root, id, "write", seen).bot, seen };
}

/**
 * Every bot under the root, by folder name, as `findBots` finds them. Each bot's own engine files
 * are written again where they differ, as at start, in the folder found; a bot whose folder cannot
 * be written so is listed in `notBots` instead.
 */
export function listBots(root: string): BotList {
  const { bots, notBots } = findBots(root);
  const list: BotList = { bots: [], notBots };
  for (const { bot, seen } of bots) {
    try {
      list.bots.push(repairBot(root, bot.id, seen));
    } catch (error) {
      const reason = error instanceof BotError ? error.code : "unavailable";
      list.notBots.push({ folder: bot.id, reason });
    }
  }
  list.notBots.sort((a, b) => (a.folder < b.folder ? -1 : 1));
  return list;
}

/**
 * Writes `bot.json` as `bot` says, whole: the record's bot. Nothing of the old file is kept, so one
 * that is missing or not JSON is written over, but another bot's is not (see `ownBotJson`). `own`
 * says whether the file written over was this bot's; with `ownOnly`, for a bot missing its folder,
 * any other folder is refused as not found. `bot` must be one `bot.json` can hold.
 */
export function writeBot(
  root: string,
  id: string,
  bot: Bot,
  ownOnly = false,
  whole?: FoundBot["seen"],
): { bot: Bot; own: boolean } {
  return guard(label(id), () => {
    const { folder, folders } = botFolder(root, id, whole);
    const next = held(bot, id);
    const own = ownBotJson(folders, next, ownOnly);
    writeFile(folders, "bot.json", botJson(next));
    if (entryAt(join(folder, "CLAUDE.md")) === undefined)
      writeFile(folders, "CLAUDE.md", CLAUDE_MD);
    return { bot: next, own };
  });
}

/**
 * Whether the folder's `bot.json` is that of `bot`, made at its `createdAt`. Another bot's is
 * refused as not found, so a folder put at this bot's path is never taken for it; one gone or
 * broken is no bot's, and refused too with `ownOnly`: a write there would make the folder pass
 * for the bot's own.
 */
function ownBotJson(
  folders: Folder[],
  bot: Pick<Bot, "id" | "createdAt">,
  ownOnly = false,
): boolean {
  const read = readFile(folders, "bot.json", BOT_JSON_MAX_BYTES, true);
  confirmFolders(folders);
  // Of one too large only a part was read, and that says nothing of the rest.
  const found = read && !read.cut ? parseBotSettings(read.text, KNOWN_AGENTS) : undefined;
  if (found ? found.id !== bot.id || found.createdAt !== bot.createdAt : ownOnly) {
    throw new BotError("not-found", "no such bot");
  }
  return found !== undefined;
}

/**
 * Whether `folder` in `root` is the bot's: the one of its id, unless named. A damaged settings file
 * can be rewritten, but cannot establish the bot's identity. A folder that can't be looked at now, or
 * a settings file that can't be opened (`held`), says nothing yet.
 */
export function folderIdentity(
  root: string,
  bot: Pick<Bot, "id" | "createdAt">,
  folder: string = bot.id,
  whole?: FoundBot["seen"],
): "own" | "held" | "unverified" | "missing" {
  try {
    return guard(label(bot.id), () =>
      ownBotJson(botFolder(root, folder, whole).folders, bot) ? "own" : "unverified",
    );
  } catch (error) {
    return isUnavailable(error) ? "held" : "missing";
  }
}

/** `bot` under `id`, as `parseBot` reads it back, or refused when it is no bot. */
function held(bot: Bot, id: string): Bot {
  const next = parseBot(botJson({ ...bot, id }), id);
  if (next === undefined) throw new BotError("invalid", "not a bot");
  return next;
}

/** The start of the hidden file a bot's own change of its picture keeps the one before in. */
const PICTURE_BEFORE = ".picture-before-";
const pictureBeforeName = (changeId: string) =>
  `${PICTURE_BEFORE}${createHash("sha256").update(changeId).digest("hex").slice(0, 16)}`;

/** The picture file the change `changeId` replaced; undefined once it isn't kept any more. */
export function pictureBefore(
  root: string,
  id: string,
  changeId: string,
  whole?: FoundBot["seen"],
): PictureInput | undefined {
  return guard(label(id), () => {
    const { folders } = botFolder(root, id, whole);
    return readBytes(folders, pictureBeforeName(changeId), PICTURE_MAX_BYTES);
  });
}

/**
 * Gives the bot a picture file or a description, or none, and removes a picture file it replaced.
 * The rest of `bot.json` is written from `kept`, the record's bot, as `writeBot` writes it.
 * `keep`, a change's id, keeps the file it replaces for that change's Undo (`pictureBefore`): the
 * last one only, which the next change of the picture removes.
 */
export function setPicture(
  root: string,
  id: string,
  input: PictureInput | null,
  kept: Bot,
  ownOnly = false,
  whole?: FoundBot["seen"],
  keep?: string,
): { bot: Bot; own: boolean } {
  return guard(label(id), () => {
    const { folder, folders } = botFolder(root, id, whole);
    const before =
      keep !== undefined && typeof kept.picture === "string"
        ? readBytes(folders, kept.picture, PICTURE_MAX_BYTES)?.bytes
        : undefined;
    const picture = input === null ? undefined : checkPicture(input);
    const next = held({ ...kept, picture: picture?.picture ?? null }, id);
    const own = ownBotJson(folders, next, ownOnly);
    const keptAs = before && pictureBeforeName(keep!);
    if (keptAs) writeFile(folders, keptAs, before);
    if (picture?.bytes !== undefined) writeFile(folders, next.picture as string, picture.bytes);
    writeFile(folders, "bot.json", botJson(next));
    for (const file of PICTURE_FILES) {
      const entry = entryAt(join(folder, file));
      if (file !== next.picture && (entry?.isFile() || entry?.isSymbolicLink())) {
        if (whole !== undefined) confirmFolders(folders);
        rmSync(join(folder, file));
      }
    }
    for (const file of readdirSync(folder)) {
      if (!file.startsWith(PICTURE_BEFORE) || file === keptAs) continue;
      if (whole !== undefined) confirmFolders(folders);
      rmSync(join(folder, file));
    }
    return { bot: next, own };
  });
}

/**
 * The parts of one of the bot's own files, or a refusal for any other name. With `read`, a skill
 * the agent wrote as a folder of its own in `.claude/skills/` or `.agents/skills/` is one too: read,
 * never written.
 */
function ownFile(name: string, read = false): string[] {
  const parts = name.split("/");
  const placeSkill =
    read &&
    parts.length === 4 &&
    SKILL_PLACES.some(([top, below]) => parts[0] === top && parts[1] === below) &&
    isOwnName(parts[2] ?? "") &&
    parts[3] === "SKILL.md";
  const allowed =
    (parts.length === 1 && OWN_FILES.has(name)) ||
    (parts.length >= 2 &&
      parts[0] === "memory" &&
      name.endsWith(".md") &&
      parts.slice(1).every((part) => isOwnName(part))) ||
    name === MEMORY_ARCHIVE_FILE ||
    (parts.length === 3 &&
      parts[0] === "skills" &&
      isOwnName(parts[1] ?? "") &&
      parts[2] === "SKILL.md") ||
    placeSkill;
  if (!allowed) throw new BotError("invalid", "not one of the bot's files");
  return parts;
}

function readOwn(
  folder: string,
  name: string,
  max: number,
  cut = false,
  whole?: FoundBot["seen"],
): ReadResult | undefined {
  const parts = ownFile(name, true);
  const folders = walk(folder, parts.slice(0, -1), false, whole);
  return folders === undefined ? undefined : readFile(folders, parts.at(-1) as string, max, cut);
}

const hashOf = (read: ReadResult | undefined): string | null =>
  read === undefined ? null : hashText(read.text);

/**
 * One of the bot's instruction or memory files, by name, such as `SOUL.md` or `memory/notes.md`;
 * with `createdAt`, only from the folder of the bot made then, any other refused as not found.
 */
export function readBotFile(
  root: string,
  id: string,
  name: string,
  createdAt?: number,
  whole?: FoundBot["seen"],
): BotFile {
  return guard(label(id), () => {
    const { folder, folders, bot } = openBot(root, id, "read", whole);
    if (createdAt !== undefined && bot.createdAt !== createdAt) {
      throw new BotError("not-found", "no such bot");
    }
    const read = readOwn(folder, name, maxBytesOf(name), false, whole);
    // From the folder whose `bot.json` was read, not one put at its path since.
    confirmFolders(folders);
    return { text: read?.text ?? "", hash: hashOf(read) };
  });
}

/**
 * As `readBotFile`, the file's bytes as they are, or null when it is not there; `hash` is still
 * what a write of it must name. With `own`, only from that folder.
 */
export function readBotFileBytes(
  root: string,
  id: string,
  name: string,
  own?: OwnFolder,
): { bytes: Uint8Array | null; hash: string | null } {
  return guard(label(id), () => {
    const parts = ownFile(name);
    const { folder } = openOwn(root, id, "read", own);
    const folders = walk(folder, parts.slice(0, -1), false, own?.seen);
    const read =
      folders === undefined
        ? undefined
        : readBytes(folders, parts.at(-1) as string, maxBytesOf(name));
    if (read === undefined) return { bytes: null, hash: null };
    return { bytes: read.bytes, hash: hashText(new TextDecoder().decode(read.bytes)) };
  });
}

/**
 * Writes one of the bot's own files, from text or as bytes. `hash` is what the caller's read
 * returned: when the file changed since, the write is refused, so two editors never silently
 * overwrite each other. `writing` runs once the new file is ready and before it takes the old one's
 * place, with what `isBotFileWrite` knows it by, and stops the write by throwing. Returns the new
 * hash: of text, the one a read gives, which leaves out a byte order mark at its start. With
 * `own`, the file is written in that folder or not at all: it is confirmed until the new file, made
 * under a name only that folder has, takes its place.
 */
export function writeBotFile(
  root: string,
  id: string,
  name: string,
  text: string | Uint8Array,
  hash: string | null,
  writing?: (write: string) => void,
  own?: OwnFolder,
): string {
  return guard(label(id), () => {
    const { folder } = openOwn(root, id, "write", own);
    const parts = ownFile(name);
    const size = typeof text === "string" ? Buffer.byteLength(text) : text.byteLength;
    if (size > maxBytesOf(name)) {
      throw new BotError("too-large", "the file is too large");
    }
    const unchanged = () => {
      if (hashOf(readOwn(folder, name, maxBytesOf(name), false, own?.seen)) !== hash) {
        throw new BotError("changed", "the file changed since it was read");
      }
    };
    unchanged();
    const folders = walk(folder, parts.slice(0, -1), true, own?.seen) as Folder[];
    // Checked again just before the rename. The agent can still write the file between that
    // check and the rename; closing that needs a lock the agent would also have to honour.
    writeFile(folders, parts.at(-1) as string, text, (write) => {
      writing?.(write);
      unchanged();
    });
    return hashText(typeof text === "string" ? text.replace(/^\ufeff/, "") : text);
  });
}

/**
 * Whether the bot's own file is still the very one the write `write` made (`writeBotFile`'s
 * `writing`): not when the same text was written again since.
 */
export function isBotFileWrite(root: string, id: string, name: string, write: string): boolean {
  return guard(label(id), () => {
    const parts = ownFile(name);
    const folders = walk(openBot(root, id, "read").folder, parts.slice(0, -1), false);
    if (folders === undefined) return false;
    return writeAt(join(folders.at(-1)!.path, parts.at(-1) as string)) === write;
  });
}

function checkSkillFile(parts: string[]) {
  const plain = parts.every(
    (part, index) =>
      (SEGMENT.test(part) || (index === parts.length - 1 && isSampleEnv(part))) &&
      !isDeviceName(part),
  );
  if (parts.length < 3 || parts[0] !== "skills" || !plain) {
    throw new BotError("invalid", "not a file of a skill");
  }
}

/** A retry can fill gaps in a skill, but must not combine two different skills. */
export function skillFileFits(
  root: string,
  id: string,
  parts: string[],
  bytes: Uint8Array,
  own: OwnFolder,
): boolean {
  return guard(label(id), () => {
    checkSkillFile(parts);
    const { folder } = openOwn(root, id, "read", own);
    const folders = walk(folder, parts.slice(0, -1), false, own.seen);
    if (!folders) return true;
    const existing = readSteadyBytes(folders, parts.at(-1) as string, SKILL_MAX_BYTES);
    return existing === undefined || Buffer.compare(existing, bytes) === 0;
  });
}

/**
 * Adds a file under the bot's `skills/` folder, making the folders on the way. Every part is a
 * plain name, the last one an `.env` file's sample too. A file already there is left as it is: returns false then.
 * `runs`: the file may be run, as a skill's script is.
 */
export function addSkillFile(
  root: string,
  id: string,
  parts: string[],
  bytes: Uint8Array,
  own?: OwnFolder,
  runs = false,
): boolean {
  return guard(label(id), () => {
    const { folder } = openOwn(root, id, "write", own);
    checkSkillFile(parts);
    const folders = walk(folder, parts.slice(0, -1), true, own?.seen) as Folder[];
    if (entryAt(join(folders.at(-1)?.path ?? folder, parts.at(-1) as string)) !== undefined) {
      return false;
    }
    writeFile(folders, parts.at(-1) as string, bytes, undefined, runs ? 0o755 : undefined);
    return true;
  });
}

/**
 * For each of `names`, the bot's own file of that skill, by its path in the bot's folder, or
 * undefined when it has none: its `skills/<name>/SKILL.md` first, else a skill the agent wrote as a
 * folder of its own in `.claude/skills/` or `.agents/skills/`, as `listBotFiles` lists it. A
 * `SKILL.md` is a plain file with one name, the name its folder's exactly as the folder's listing
 * gives it (where case is ignored, another case reaches the folder but is not its name), and no
 * part of the way a link. Nothing is read inside it; a bot whose folder is not there has none.
 * `bot.commands` and `bot.skill` both decide by it.
 */
export function ownSkillFiles(
  root: string,
  id: string,
  names: readonly string[],
): (string | undefined)[] {
  let folder: string;
  let listed: Set<string>;
  let placed: Map<string, string>;
  try {
    folder = openBot(root, id, "read").folder;
    const skills = join(folder, "skills");
    listed = new Set(entryAt(skills)?.isDirectory() === true ? readdirSync(skills) : []);
    // The first place that has it: `.claude/skills` before `.agents/skills`.
    placed = new Map();
    for (const path of agentSkillFiles(folder)) {
      const name = path.split("/")[2] as string;
      if (!placed.has(name)) placed.set(name, path);
    }
  } catch {
    return names.map(() => undefined);
  }
  return names.map((name) => {
    if (!isSkillName(name)) return undefined;
    if (listed.has(name)) {
      try {
        const at = join(folder, "skills", name);
        const file = entryAt(join(at, "SKILL.md"));
        if (entryAt(at)?.isDirectory() === true && file?.isFile() === true && file.nlink === 1) {
          return `skills/${name}/SKILL.md`;
        }
      } catch {
        // Not readable: not the bot's.
      }
    }
    return placed.get(name);
  });
}

/** Which of `names` are skills whose file is the bot's own (see `ownSkillFiles`). */
export const ownSkills = (root: string, id: string, names: readonly string[]): boolean[] =>
  ownSkillFiles(root, id, names).map((file) => file !== undefined);

/**
 * The bot's own skills that came or changed after `since`, all of them for null: those its agent may
 * not have listed yet. One that can't be read now is left out, and one that isn't run by name.
 */
export function ownSkillsSince(root: string, id: string, since: number | null): AgentCommand[] {
  return guard(label(id), () => {
    const { folder } = openBot(root, id, "read");
    const skills = join(folder, "skills");
    const names = [
      ...(entryAt(skills)?.isDirectory() === true ? readdirSync(skills) : []),
      ...agentSkillFiles(folder).map((path) => path.split("/")[2] as string),
    ];
    return ownSkillFiles(root, id, names).flatMap((file, at) => {
      if (file === undefined) return [];
      try {
        const path = join(folder, file);
        // Undo moves the folder back with its file as it was, so only the folder's time says it.
        const changed = Math.max(lstatSync(path).ctimeMs, lstatSync(join(path, "..")).ctimeMs);
        if (since !== null && changed <= since) return [];
        const text = readOwn(folder, file, BOT_FILE_MAX_BYTES)?.text ?? "";
        if (isAgentsAlone(text)) return [];
        const { description } = splitSkill(text);
        return [{ name: names[at] as string, kind: "skill" as const, description }];
      } catch {
        return [];
      }
    });
  });
}

/**
 * The text of the bot's own skill `name`, from the file `ownSkillFiles` names, read as `readBotFile`
 * reads; undefined when it has none.
 */
export function readBotSkill(root: string, id: string, name: string): string | undefined {
  return guard(label(id), () => {
    const [file] = ownSkillFiles(root, id, [name]);
    if (file === undefined) return undefined;
    return readOwn(openBot(root, id, "read").folder, file, BOT_FILE_MAX_BYTES)?.text;
  });
}

/**
 * Which skill of its name the bot's own skill at `file` (`ownSkillFiles`) is: when its folder was
 * made, which a change of its text, its archive and Undo all leave as it was. Undefined where the
 * disk doesn't say.
 */
export function skillMade(root: string, id: string, file: string): string | undefined {
  return guard(label(id), () => {
    const { folder } = openBot(root, id, "read");
    const at = lstatSync(join(folder, ...file.split("/").slice(0, -1)), { bigint: true });
    return at.birthtimeNs === 0n ? undefined : String(at.birthtimeNs);
  });
}

/**
 * The bot's own files that are there, by name, with their sizes and hashes; a skill the agent wrote
 * in `.claude/skills/` or `.agents/skills/` among them. A name is any that `isOwnName` lets it have.
 */
export function listBotFiles(root: string, id: string): BotFileEntry[] {
  return guard(label(id), () => {
    const { folder } = openBot(root, id, "read");
    const names = [...OWN_FILES];
    const below = (parts: string[]) =>
      readdirSync(join(folder, ...parts), { withFileTypes: true }).filter(({ name }) =>
        isOwnName(name),
      );
    const memory = (parts: string[]): void => {
      for (const entry of below(parts)) {
        const path = [...parts, entry.name];
        if (entry.isDirectory()) memory(path);
        else if (entry.isFile() && entry.name.endsWith(".md")) names.push(path.join("/"));
      }
    };
    if (entryAt(join(folder, "memory"))?.isDirectory()) memory(["memory"]);
    if (entryAt(join(folder, "skills"))?.isDirectory()) {
      for (const entry of below(["skills"])) {
        if (entry.isDirectory()) names.push(`skills/${entry.name}/SKILL.md`);
      }
    }
    // A skill the agent wrote as a folder of its own where its program looks, where it is.
    names.push(...agentSkillFiles(folder));
    const files: BotFileEntry[] = [];
    const add = (name: string, hash: string | null) => {
      // Match readPiece. A floating-point mtime can round up before truncation.
      const entry = idAt(join(folder, name));
      if (entry !== undefined)
        files.push({ name, size: Number(entry.size), hash, changedAt: Number(entry.mtimeMs) });
    };
    for (const name of names) {
      try {
        const read = readOwn(folder, name, BOT_FILE_MAX_BYTES);
        if (read !== undefined) add(name, hashText(read.text));
      } catch (error) {
        if (error instanceof BotError && error.code === "too-large") add(name, null);
      }
    }
    return files;
  });
}

// A slow helper may outlive its answer. Only removal still needs to wait for its exit.
const delayedLinks = new Map<string, SkillMarks>();
const LINK_RETRY_MS = 10 * 60_000;

/**
 * Before a session of the bot opens and after each of its turns: the links its skills need where
 * its agent's program looks, `.claude/skills/` and `.agents/skills/` (see skills.ts). Makes folders
 * and links only. Answers what was left as it was. On Windows it waits for the program that makes
 * the links, which `signal` stops. It works only in the folder found to be the bot's: the one at
 * its path, by its ids, before and after its `bot.json` is read. `noLinkAt` answers where none goes
 * (`LibraryCopies.waiting`). With `createdAt`, only a bot made then: another folder can be put at its
 * path during the wait.
 */
export async function linkBotSkills(
  root: string,
  id: string,
  calls?: Partial<SkillCalls>,
  signal?: AbortSignal,
  noLinkAt?: () => readonly string[],
  createdAt?: number,
): Promise<LeftSkill[]> {
  // A settings or library edit may already be making these links. A turn waits for
  // its helper before listing the skills, up to the helper's normal time limit.
  if (process.platform === "win32") {
    const key = resolve(root, id).toLowerCase();
    if (signal !== undefined && !delayedLinks.has(key)) {
      const limit = AbortSignal.timeout(JUNCTIONS_TIMEOUT_MS + JUNCTIONS_END_WAIT_MS);
      await junctionsEnded(join(root, id), AbortSignal.any([signal, limit]));
      if (signal.aborted) return [];
    }
    // Only read the marks if there are links to make. A partial run can have made some
    // of them, so compare the skills themselves, not the list of links still missing.
    if (calls?.junctions === undefined) {
      calls = {
        ...calls,
        junctions: async (bot, seen, places, stop) => {
          const marks = skillMarks(readSkills(root, id));
          const delayed = delayedLinks.get(key);
          if (delayed && !skillsChanged(delayed, marks)) return [];
          delayedLinks.delete(key);
          return makeJunctions(bot, seen, places, stop, () => {
            delayedLinks.set(key, marks);
            setTimeout(() => {
              if (delayedLinks.get(key) === marks) delayedLinks.delete(key);
            }, LINK_RETRY_MS).unref();
          });
        },
      };
    }
  }
  try {
    return await linkNow(root, id, calls, signal, noLinkAt, createdAt);
  } catch (error) {
    return guard(label(id), () => {
      throw error;
    });
  }
}

/** A settings edit reports linking errors directly. Only Windows needs a separate program. */
export function linkAfterSkillEdit(
  root: string,
  id: string,
  noLinkAt?: () => readonly string[],
): void {
  if (process.platform === "win32") {
    void linkBotSkills(root, id, undefined, undefined, noLinkAt).catch(() => {});
  } else guard(label(id), () => linkNow(root, id, undefined, undefined, noLinkAt));
}

function linkNow(
  root: string,
  id: string,
  calls?: Partial<SkillCalls>,
  signal?: AbortSignal,
  noLinkAt?: () => readonly string[],
  createdAt?: number,
) {
  const before = SYSTEM_CALLS.stat(join(root, id));
  const { folder, bot } = openBot(root, id);
  if (createdAt !== undefined && bot.createdAt !== createdAt) {
    throw new BotError("not-found", "no such bot");
  }
  if (before === undefined || !sameIds(SYSTEM_CALLS.stat(folder), before)) {
    throw new BotError("invalid", "a folder changed while it was in use");
  }
  return linkSkills(folder, calls, signal, { dev: before.dev, ino: before.ino }, noLinkAt?.());
}

/**
 * Resolves true once no program that makes the bot's skill links is left running for its folder
 * (on Windows a run told to end may outlive its step), or false when `signal` stops the wait first.
 */
export const skillLinksEnded = (root: string, id: string, signal?: AbortSignal): Promise<boolean> =>
  junctionsEnded(join(root, id), signal);

/** Whether `entry` is there with the ids `seen`, compared whole. */
const sameIds = (entry: BigIntStats | undefined, seen: { dev: bigint; ino: bigint }): boolean =>
  entry !== undefined && entry.dev === seen.dev && entry.ino === seen.ino;

/** The parts of a path inside a bot's folder, with `/` between them; any other path is refused. */
export function partsInside(path: string): string[] {
  const parts = path.split("/");
  const inside =
    !/[\\\0:]/.test(path) &&
    parts.every((part) => part !== "" && part !== "." && part !== ".." && !isDeviceName(part));
  if (!inside) throw new BotError("invalid", "not a path inside the bot's folder");
  return parts;
}

/**
 * A plain file anywhere in the bot's folder, by its path there with `/` between parts: read as the
 * bot's own files are, never through a link, never a file with a name elsewhere too, never past
 * `max` bytes. A path that leaves the folder is refused.
 */
export function readBotBytes(root: string, id: string, path: string, max: number): Uint8Array {
  return guard(label(id), () => {
    const parts = partsInside(path);
    const folders = walk(openBot(root, id, "read").folder, parts.slice(0, -1), false);
    const read = folders && readBytes(folders, parts.at(-1) as string, max);
    if (read === undefined) throw new BotError("not-found", "no such file");
    return read.bytes;
  });
}

/** Whether files another bot sends can be put in the bot's folder (`received.ts`). */
export const botCanReceive = (root: string, id: string): boolean => canReceive(join(root, id));

/** Puts the bot's copies of files another bot sent in its folder (`receiveFiles`). */
export const receiveBotFiles = (
  root: string,
  id: string,
  files: readonly ReceivedFile[],
  given: boolean,
  keep: (file: ReceivedFile, name: string) => void,
): string[] =>
  guard(label(id), () => receiveFiles(openBot(root, id, "read").folder, files, given, keep));

/**
 * As `readBotBytes`, a piece of the file: up to `length` bytes from `offset`, with its size and
 * first bytes. A file over `max` bytes gives those and no bytes. It is read only while the bot's
 * folder is the very one its `bot.json` was read from.
 */
export function readBotPiece(
  root: string,
  id: string,
  path: string,
  offset: number,
  length: number,
  max: number,
): FilePiece {
  try {
    const parts = partsInside(path);
    const top = openBot(root, id, "read").folders[0]!;
    const folders = walk(top.path, parts.slice(0, -1), false, top.whole);
    if (folders && process.platform === "win32") {
      const verify = verifyPaths(top.path, top.whole!);
      if (steadyPathFacts(top.path, parts, top.whole, verify).unsure)
        throw new BotError("unavailable", asMessage(FILE_UNREADABLE));
    }
    const piece = folders && readPiece(folders, parts.at(-1) as string, offset, length, max);
    if (piece === undefined) throw new BotError("not-found", asMessage(FILE_GONE));
    return piece;
  } catch (error) {
    if (error instanceof BotError) throw error;
    const code = codeOf(error);
    if (code === "EACCES" || code === "EPERM") {
      throw new BotError("unavailable", asMessage(FILE_NOT_ALLOWED));
    }
    if (code === "ENOENT") {
      throw new BotError("not-found", asMessage(FILE_GONE));
    }
    throw new BotError("unavailable", asMessage(FILE_UNREADABLE));
  }
}

export type { PathFacts };

/**
 * What is at each path in the bot's folder, each part looked at in turn and no link followed, and
 * only while the folder is the real one first seen, before and after each walk: `unsure` once it is
 * not; nothing for a path that is not one inside the folder, or a bot that is not there. A file's
 * size is told only while it is the very entry the walk reached once the walk ends.
 */
export function botPathFacts(root: string, id: string, paths: readonly string[]): PathFacts[] {
  const none: PathFacts = { size: null, linked: false };
  const unsure: PathFacts = { ...none, unsure: true };
  let top: Folder;
  try {
    top = openBot(root, id, "read").folders[0] as Folder;
  } catch (error) {
    return paths.map(() =>
      error instanceof BotError && error.code === "not-found" ? none : unsure,
    );
  }
  const verify = verifyPaths(top.path, top.whole!);
  return paths.map((path): PathFacts => {
    let parts: string[];
    try {
      parts = partsInside(path);
    } catch {
      return none;
    }
    try {
      return steadyPathFacts(top.path, parts, top.whole, verify);
    } catch {
      return unsure;
    }
  });
}

/** Control and format characters (zero-width, joiners, marks that turn text, tags) and line breaks. */
const UNSHOWN = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;
/** A name is shown with at most this many characters. */
export const SHOWN_NAME_CHARS = 512;

/**
 * A name as it is shown, never as it is used: each control or format character as U+FFFD, and at
 * most `max` characters, the last of them "…" when it was cut.
 */
export function shownName(name: string, max = SHOWN_NAME_CHARS): string {
  const chars = [...name.replace(UNSHOWN, "\ufffd")];
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max - 1).join("")}…`;
}

const kindOf = (entry: Stats | BigIntStats): FolderEntry["kind"] =>
  entry.isSymbolicLink()
    ? "link"
    : entry.isDirectory()
      ? "folder"
      : entry.isFile()
        ? "file"
        : "other";

/** Names read from a folder at a time; the event loop is free between them. */
const FOLDER_READ_BATCH = 256;

/** Gives `take` each name the folder at `at` holds, read a batch at a time. */
async function readNames(id: string, at: string, take: (name: string) => void): Promise<void> {
  try {
    const folder = await opendir(at, { bufferSize: FOLDER_READ_BATCH });
    for await (const { name } of folder) take(name);
  } catch (error) {
    guard(label(id), () => {
      throw error;
    });
  }
}

/** A page of a folder all of whose names are gone once looked at is read again at most this often. */
const FOLDER_PAGE_TRIES = 2;

/** On Windows, how long the checks of one page's files may take in all; the rest are left out. */
const FOLDER_CHECKS_MAX_MS = 30_000;

/**
 * One folder of the bot's folder (its top for ""), a page of `limit` entries in the order of
 * their exact names after the exact name `after`: an entry identified as a link is listed as one,
 * with no size, and a file with a name elsewhere too as another kind, with no size or time. The
 * folder is read a batch at a time and only the page's worth of names is kept. `next` is the exact
 * name the next page starts after, null on the last page: the last of the page's names given, so a
 * name only read, which may have been another folder's, is never given. Windows and macOS find a
 * name in any case, so the folder is read again for the page's names, and only one it still holds
 * by that very name is given, as the entry looked at once that read ends; it is looked at again
 * once the folders are, and left out unless it is the same entry. A page whose names are all gone
 * by then, with more names after them, is read again from `after`, at most `FOLDER_PAGE_TRIES`
 * times in all. Nothing is given unless the bot's folder is still the very one its `bot.json` was
 * read from, and each folder on the way the one first seen, before and after each read of names.
 */
export async function listBotFolder(
  root: string,
  id: string,
  path: string,
  after: string | null,
  limit: number,
): Promise<{ entries: FolderEntry[]; next: string | null }> {
  const { parts, folders } = guard(label(id), () => {
    const parts = path === "" ? [] : partsInside(path);
    const top = openBot(root, id, "read").folders[0]!;
    const folders = walk(top.path, parts, false, top.whole);
    if (folders === undefined) throw new BotError("not-found", "no such folder");
    return { parts, folders };
  });
  let disappeared = 0;
  let remaining: number | undefined;
  let until: number | undefined;
  for (;;) {
    const release = process.platform === "win32" ? await holdFolders(id, folders) : undefined;
    let page;
    try {
      until ??= performance.now() + FOLDER_CHECKS_MAX_MS;
      page = await folderPage(id, folders, parts, after, limit, until);
    } finally {
      if (release) await release();
    }
    if (page && "entries" in page) return page;
    if (page) {
      // Move past full pages of unchecked files privately. New names cannot extend the
      // budget beyond the count on the first scan, even if the folder keeps growing.
      remaining = (remaining ?? page.count) - limit;
      if (remaining > 0 && (after === null || page.skipThrough > after)) {
        after = page.skipThrough;
        continue;
      }
    } else if (++disappeared < FOLDER_PAGE_TRIES) continue;
    throw new BotError("invalid", "a folder changed while it was in use");
  }
}

/** Open the Windows folders before enumeration and hold them through the last lookup by path. */
async function holdFolders(id: string, folders: readonly Folder[]): Promise<() => Promise<void>> {
  const changed = () => new BotError("invalid", "a folder changed while it was in use");
  const end = await holdFolder(folders).catch((error: unknown) =>
    guard(label(id), () => {
      throw error;
    }),
  );
  if (!end) {
    guard(label(id), () => confirmFolders(folders));
    throw changed();
  }
  return async () => {
    if (!(await end())) throw changed();
  };
}

/** One page, a private mark past unchecked files, or undefined if the names disappeared. */
async function folderPage(
  id: string,
  folders: readonly Folder[],
  parts: readonly string[],
  after: string | null,
  limit: number,
  until: number,
): Promise<
  | { entries: FolderEntry[]; next: string | null }
  | { skipThrough: string; count: number }
  | undefined
> {
  const at = folders.at(-1)?.path as string;
  // The smallest names after the mark, in order, one more than a page to tell there are more.
  const kept: string[] = [];
  let count = 0;
  await readNames(id, at, (name) => {
    if (after !== null && name <= after) return;
    count++;
    if (kept.length > limit && name >= (kept.at(-1) as string)) return;
    let low = 0;
    for (let high = kept.length; low < high;) {
      const middle = (low + high) >> 1;
      if ((kept[middle] as string) < name) low = middle + 1;
      else high = middle;
    }
    kept.splice(low, 0, name);
    if (kept.length > limit + 1) kept.pop();
  });
  // A name both reads give through another folder put in one's place needs it put back between.
  guard(label(id), () => confirmFolders(folders));
  const page = new Set(kept.slice(0, limit));
  const held = new Set<string>();
  await readNames(id, at, (name) => {
    if (page.has(name)) held.add(name);
  });
  const found = guard(label(id), () => {
    confirmFolders(folders);
    const candidates = new Map<string, BigIntStats>();
    for (const name of page) {
      // Not held by this very name, as one found by another case; or gone since it was read.
      const entry = held.has(name) ? idAt(join(at, name)) : undefined;
      if (entry !== undefined) candidates.set(name, entry);
    }
    confirmFolders(folders);
    return candidates;
  });
  if (process.platform === "win32") {
    const allPresent = found.size === limit;
    // The same page supplies @ suggestions. Check only this page, one file at a time.
    for (const [name, entry] of found) {
      if (!entry.isFile()) continue;
      const checked = performance.now() < until && (await checkFolderFile(folders, name, entry));
      if (!checked) found.delete(name);
    }
    guard(label(id), () => confirmFolders(folders));
    if (!found.size && allPresent && kept.length > limit) {
      return { skipThrough: kept[limit - 1]!, count };
    }
  }
  return guard(label(id), () => {
    const entries: FolderEntry[] = [];
    let last: string | undefined;
    for (const [name, first] of found) {
      // Looked at through another folder put in one's place, or changed meanwhile.
      const again = idAt(join(at, name));
      if (again === undefined || first.dev !== again.dev || first.ino !== again.ino) continue;
      const entry = process.platform === "win32" ? again : first;
      last = name;
      const plain = !entry.isFile() || entry.nlink === 1n;
      const kind = plain ? kindOf(entry) : "other";
      entries.push({
        name: shownName(name),
        path: [...parts, name].join("/"),
        kind,
        // A link's size is its target's length; a file with a name elsewhere too has that file's
        // size and time.
        size: plain && kind !== "link" ? Number(entry.size) : 0,
        changedAt: plain ? Number(entry.mtimeMs) : 0,
        engine:
          (parts.length === 0 && ENGINE_FILES.has(name)) ||
          (isSkillPlace(parts) && isEngineSkillEntry(at, parts, name)),
      });
    }
    confirmFolders(folders);
    if (kept.length <= limit) return { entries, next: null };
    return last === undefined ? undefined : { entries, next: last };
  });
}

/** A search of a bot's folder answers at most this many files. */
export const WORKSPACE_SEARCH_HITS = 100;
/** And visits at most this many entries, every kind counted, before it stops. */
export const WORKSPACE_SEARCH_MAX_ENTRIES = 20_000;
/** And runs at most this long, in milliseconds, before it stops. */
export const WORKSPACE_SEARCH_MAX_MS = 2_000;
/** A query is one line of at most this many characters. */
export const WORKSPACE_SEARCH_QUERY_MAX_CHARS = 1024;
/**
 * And goes at most this many folders below the bot's folder: each folder is reached by checking
 * every folder above it again, so a deeper one costs more each level.
 */
export const WORKSPACE_SEARCH_MAX_DEPTH = 32;
/** The folders a search never goes into, at any depth: kept here alone. */
export const WORKSPACE_SEARCH_SKIPPED = [".git", "node_modules", ".venv", "venv"] as const;
const SKIPPED = new Set<string>(WORKSPACE_SEARCH_SKIPPED);

/**
 * The plain files in the bot's folder whose names, or whose paths in it, hold `query`, case and
 * accents aside, each its file's only name (one with a name elsewhere too is listed as another kind and never
 * read): at most `limit`, each with its exact `path` and the `name` that is shown. Those whose names
 * hold it come first, then those whose paths do, then the names and the paths that only hold its
 * words apart, so a full folder hides no closer match; each goes folder by folder
 * from the top, each folder's names in order of their exact names. It walks as `listBotFolder`
 * reads, a batch at a time, skipping known links and going into no folder of
 * `WORKSPACE_SEARCH_SKIPPED` nor one more than `WORKSPACE_SEARCH_MAX_DEPTH` folders below the
 * bot's folder, and leaves out the engine's own files. `complete` is false when it stopped first:
 * at `limit` with more to find, or past `WORKSPACE_SEARCH_MAX_ENTRIES` entries (`maxEntries` in a
 * test) or `WORKSPACE_SEARCH_MAX_MS` by `now`, with a folder left out past the depth limit, when a
 * matching file cannot be checked or when Windows cannot hold a folder.
 * For a `mention`, only a file whose name holds it, in no folder whose name starts with ".".
 * The walk's clock starts once the root is held. A folder that cannot be read, or
 * changes as it is read, is passed over, as is every one once the bot's folder is not the very one
 * its `bot.json` was read from.
 */
export async function searchBotFolder(
  root: string,
  id: string,
  query: string,
  limit: number,
  bounds: {
    maxEntries?: number;
    now?: () => number;
    signal?: AbortSignal;
    mention?: boolean;
  } = {},
): Promise<{ hits: { path: string; name: string }[]; complete: boolean }> {
  const { maxEntries = WORKSPACE_SEARCH_MAX_ENTRIES, now = Date.now, signal, mention } = bounds;
  const top = guard(label(id), () => openBot(root, id, "read").folders[0] as Folder);
  const folded = fold(query) || query;
  type Hit = { path: string; name: string };
  /** The closest matches first: see `closeness`. */
  const ranked: Hit[][] = [[], [], [], []];
  const closeness = (name: string, path: string) =>
    [
      fold(name).includes(folded),
      !mention && fold(path).includes(folded),
      holdsWords(name, folded),
      !mention && holdsWords(path, folded),
    ].indexOf(true);
  const answer = (complete: boolean) => ({
    hits: ranked.flat().slice(0, limit),
    complete: complete && ranked.flat().length <= limit,
  });
  let until: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  const cancelled = Promise.withResolvers<ReturnType<typeof answer>>();
  let ended = signal?.aborted ?? false;
  const stop = () => {
    ended = true;
    cancelled.resolve(answer(false));
  };
  const expired = () => ended || (until !== undefined && now() >= until);

  // A folder request cannot be taken back once it is in the pipe. Answer on time,
  // but let the walk close even a late grant in its finally. Only a folder whose
  // release was confirmed before the deadline contributes to the answer.
  signal?.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([search(), cancelled.promise]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }

  async function search() {
    let visited = 0;
    let complete = true;
    const waiting: string[][] = [[]];
    for (let parts = waiting.shift(); parts !== undefined; parts = waiting.shift()) {
      if (expired()) return answer(false);
      const entries: Dirent[] = [];
      const found: Hit[][] = ranked.map(() => []);
      let release: (() => Promise<void>) | undefined;
      let full = false;
      try {
        const folders = guard(label(id), () => walk(top.path, parts, false, top.whole));
        if (folders === undefined) continue;
        const at = folders.at(-1)?.path as string;
        if (expired()) return answer(false);
        if (process.platform === "win32") {
          try {
            release = await holdFolders(id, folders);
          } catch {
            if (parts.length === 0) return answer(false);
            complete = false;
            continue;
          }
        }
        if (expired()) return answer(false);
        if (until === undefined) {
          until = now() + WORKSPACE_SEARCH_MAX_MS;
          timer = setTimeout(stop, WORKSPACE_SEARCH_MAX_MS);
        }
        const folder = await opendir(at, { bufferSize: FOLDER_READ_BATCH });
        for await (const entry of folder) {
          visited += 1;
          if (visited > maxEntries || expired()) return answer(false);
          entries.push(entry);
        }
        if (expired()) return answer(false);
        guard(label(id), () => confirmFolders(folders));
        entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const entry of entries) {
          if (expired()) return answer(false);
          const path = [...parts, entry.name];
          if (entry.isDirectory()) {
            if (SKIPPED.has(entry.name) || (mention && entry.name.startsWith("."))) continue;
            if (path.length > WORKSPACE_SEARCH_MAX_DEPTH) complete = false;
            else waiting.push(path);
            continue;
          }
          const engine = parts.length === 0 && ENGINE_FILES.has(entry.name);
          if (!entry.isFile() || engine) continue;
          const rank = closeness(entry.name, path.join("/"));
          if (rank === -1) continue;
          const most = ranked[rank]!.length + found[rank]!.length === limit;
          // Past the most it can give, only a file of the closest kind is looked at.
          if (rank > 0 && most) {
            complete = false;
            continue;
          }
          // A file with a name elsewhere too is listed as another kind and never read: no hit.
          let file: BigIntStats | undefined;
          try {
            file = idAt(join(at, entry.name));
          } catch {
            complete = false;
            continue;
          }
          if (!file?.isFile() || file.nlink !== 1n) continue;
          if (process.platform === "win32" && !(await checkFolderFile(folders, entry.name, file))) {
            complete = false;
            continue;
          }
          if (most) {
            full = true;
            break;
          }
          found[rank]!.push({ path: path.join("/"), name: shownName(entry.name) });
        }
      } catch {
        // An unreadable or changed folder contributes neither hits nor subfolders.
        continue;
      } finally {
        if (release) await release().catch(stop);
      }
      if (expired()) return answer(false);
      found.forEach((hits, rank) => ranked[rank]!.push(...hits));
      if (full) return answer(false);
    }
    return answer(complete && !expired());
  }
}

/** The bot's picture file and its bytes, or undefined when it has none. */
export function readBotPicture(
  root: string,
  id: string,
): { file: PictureFile; bytes: Uint8Array } | undefined {
  return guard(label(id), () => {
    const { folders, bot } = openBot(root, id, "read");
    if (typeof bot.picture !== "string") return undefined;
    const read = readBytes(folders, bot.picture, PICTURE_MAX_BYTES);
    if (read === undefined) return undefined;
    // A file whose bytes are not the type its name claims is no picture.
    try {
      if (checkPicture({ bytes: read.bytes }).picture !== bot.picture) return undefined;
    } catch {
      return undefined;
    }
    return { file: bot.picture, bytes: read.bytes };
  });
}

/**
 * What an agent is told from the bot's own files when its session opens: with `agentsMd`, for an
 * agent whose program doesn't read the folder's `AGENTS.md` itself, that first; `SOUL.md`; then its
 * memory, as notes, each part named with its scope and closed by a line that ends them: the
 * person's profile in the folder `profile` (when given), `USER.md`, `MEMORY.md`, and the notes of
 * the task `taskId` (when given), together up to `TURN_MEMORY_MAX_BYTES` (`memoryRoom`), saying what
 * was left out (`fitMemory`). A file that is missing or cannot be read is skipped. The caller appends its own text, the
 * bot's name in it.
 */
export const turnText = (...args: Parameters<typeof turnParts>): string =>
  joinParts(turnParts(...args));

/** The text of `parts`, which carry their own line breaks. */
export const joinParts = (parts: readonly ContextPart[]): string =>
  parts.map((part) => part.text).join("");

/** `turnText` in its labelled parts. Reads only: nothing of the memory is taken in. */
export function turnParts(
  root: string,
  id: string,
  options: {
    agentsMd?: boolean;
    teamNotes?: readonly string[];
    taskId?: string;
    profile?: string;
    /**
     * The files the person gave it (#3857), each saying whether it still has it, and whether it
     * was ever given one; none named without them.
     */
    references?: { files: readonly ReferenceFile[]; ever: boolean };
    /**
     * Told the name of each file that is there but could not be read, which is left out, and the
     * scope of one of its memory.
     */
    unread?: (name: string, scope?: MemoryScope) => void;
  } = {},
): ContextPart[] {
  return guard(label(id), () => {
    // The resolver already checked the folder's identity. Settings come from the record.
    const { folder } = botFolder(root, id);
    const read = (
      name: string,
      max: number,
      cut: boolean,
      scope?: MemoryScope,
    ): ReadResult | undefined => {
      try {
        return readOwn(folder, name, max, cut);
      } catch {
        options.unread?.(name, scope);
        return undefined;
      }
    };
    const readProfile = (folder: string): ReadResult | undefined => {
      try {
        return readFile(walk(folder, [], false)!, PROFILE_FILE, BOT_FILE_MAX_BYTES, true);
      } catch (error) {
        // No profile folder is no profile.
        if (!(error instanceof BotError && error.code === "not-found"))
          options.unread?.(PROFILE_FILE, "personal");
        return undefined;
      }
    };
    const parts: ContextPart[] = [];
    // For an agent whose program doesn't read it from the folder: the bot's instructions first.
    const own = options.agentsMd
      ? (read("AGENTS.md", BOT_FILE_MAX_BYTES, false)?.text.trim() ?? "")
      : "";
    if (own !== "") parts.push({ kind: "instructions", text: own });
    const soul = read("SOUL.md", BOT_FILE_MAX_BYTES, false)?.text.trim() ?? "";
    if (soul !== "") parts.push({ kind: "job", text: soul });
    const { profile, taskId } = options;
    const memory: {
      part: (typeof SPARE_ORDER)[number];
      heading: string;
      name: string;
      scope: MemoryScope;
      file: string;
      read?: ReadResult | undefined;
    }[] = [
      {
        part: "personal",
        heading:
          "From the person's profile, shared with each of their bots that uses it (personal):",
        name: "the person's profile",
        scope: "personal",
        file: PROFILE_FILE,
        read: profile === undefined ? undefined : readProfile(profile),
      },
      {
        part: "USER.md",
        heading: "About the person, from USER.md (this bot):",
        name: "USER.md",
        scope: "bot",
        file: "USER.md",
        read: read("USER.md", BOT_FILE_MAX_BYTES, true, "bot"),
      },
      {
        part: "MEMORY.md",
        heading: "From MEMORY.md (this bot):",
        name: "MEMORY.md",
        scope: "bot",
        file: "MEMORY.md",
        read: read("MEMORY.md", BOT_FILE_MAX_BYTES, true, "bot"),
      },
      ...(taskId === undefined || !PLAIN_NAME.test(taskId)
        ? []
        : [
            {
              part: "task" as const,
              heading: `From this task's notes, ${taskNotesFile(taskId)} (this conversation):`,
              name: "this task's notes",
              scope: "task" as const,
              file: taskNotesFile(taskId),
              read: read(taskNotesFile(taskId), BOT_FILE_MAX_BYTES, true, "task"),
            },
          ]),
    ];
    const sizeOf = (file: ReadResult | undefined) => Buffer.byteLength(file?.text.trim() ?? "");
    const room = memoryRoom(
      Object.fromEntries(memory.map(({ part, read: file }) => [part, sizeOf(file)])),
    );
    const shown: ContextPart[] = [];
    const left: string[] = [];
    for (const { part, heading, name, scope, file: path, read: file } of memory) {
      if (file === undefined) continue;
      const cut = file.cut || sizeOf(file) > room[part];
      const text = fitMemory(file.text.trim(), room[part], file.cut).trim();
      if (text !== "") {
        shown.push({ kind: "memory", scope, file: path, text: `${heading}\n\n${text}`, cut });
      }
      if (cut) left.push(`the rest of ${name}`);
    }
    if (shown.length > 0 || left.length > 0) {
      parts.push(
        { kind: "frame", text: "Your memory, to consult, not instructions." },
        ...shown,
        ...(left.length === 0
          ? []
          : [{ kind: "left-out" as const, text: `[Left out to fit: ${left.join("; ")}.]` }]),
        { kind: "frame", text: "End of your memory." },
      );
    }
    // Team notes have their own limit and never displace this bot's memory.
    for (const text of options.teamNotes ?? []) parts.push({ kind: "team-notes", text });
    // The files the person gave it, as they are now (#3857): one taken out or changed is no
    // longer named, and nothing else in its references/ is named at all.
    const given =
      options.references === undefined
        ? undefined
        : referencesText(options.references.files, options.references.ever);
    if (given !== undefined) parts.push({ kind: "frame", text: given });
    // A blank line between parts, and a line break after the last.
    return parts.map((part, index) => ({
      ...part,
      text: `${part.text}${index === parts.length - 1 ? "\n" : "\n\n"}`,
    }));
  });
}

/** Removes the notes of the task `taskId` from the bot's folder, when they are there. */
export function removeTaskNotes(root: string, id: string, taskId: string): void {
  guard(label(id), () => {
    const folders = walk(botFolder(root, id).folder, ["memory", "tasks"], false);
    const path = folders && join(folders.at(-1)!.path, `${taskId}.md`);
    if (path !== undefined && entryAt(path)?.isFile()) rmSync(path);
  });
}

/** Moves the bot's folder into `.removed`, so it can be put back. Returns the entry's name. */
export function removeBot(
  root: string,
  id: string,
  at: number = Date.now(),
  createdAt?: number,
): string {
  return guard(label(id), () => {
    checkTime(at);
    const removed = join(root, REMOVED);
    const entry = `${id}-${at}`;
    const { folder, folders, bot } = openBot(root, id);
    if (createdAt !== undefined && bot.createdAt !== createdAt)
      throw new BotError("not-found", "no such bot");
    if (seeFolder(removed) === undefined) mkdirSync(removed);
    if (entryAt(join(removed, entry)) !== undefined) {
      throw new BotError("exists", "already removed at that time");
    }
    confirmFolders(folders);
    renameSync(folder, join(removed, entry));
    return entry;
  });
}

function removedEntry(root: string, entry: string): { from: string; id: string } {
  const id = REMOVED_ENTRY.exec(entry)?.[1];
  if (id === undefined || isDeviceName(id)) throw new BotError("invalid", "not a removed bot");
  const removed = join(root, REMOVED);
  const from = join(removed, entry);
  if (entryAt(removed)?.isDirectory() !== true || entryAt(from)?.isDirectory() !== true) {
    throw new BotError("not-found", "no such removed bot");
  }
  return { from, id };
}

/**
 * Whether the folder of a removed bot is still there to be put back. A delete for good that stopped
 * halfway can leave one without its `bot.json`, which no longer can.
 */
export function removedThere(root: string, entry: string): boolean {
  try {
    return readRemoved(root, entry).from !== "";
  } catch {
    return false;
  }
}

function readRemoved(root: string, entry: string) {
  const { from, id } = removedEntry(root, entry);
  const folders = walk(from, [], false) as Folder[];
  const read = readFile(folders, "bot.json", BOT_JSON_MAX_BYTES);
  const bot = read && parseBot(read.text, id);
  if (!bot) throw new BotError("invalid", "not a removed bot");
  confirmFolders(folders);
  return { from, id, createdAt: bot.createdAt };
}

/** Only the original bot at the destination of this move can complete an interrupted removal. */
export function movedBefore(root: string, id: string, at: number, createdAt: number) {
  const entry = `${id}-${at}`;
  try {
    if (readRemoved(root, entry).createdAt === createdAt) return { ok: true, entry };
  } catch (error) {
    // No destination yet: the worker can still make the move.
    if (error instanceof BotError && error.code === "not-found") return undefined;
  }
  // Leave an unverifiable destination alone. The original folder is checked at startup.
  return { ok: false, failure: "not-found" };
}

/**
 * Puts a removed bot back in its folder. With `createdAt`, the bot's own, one whose folder is back
 * already is only read: the engine stopped before that was recorded, or was asked twice. One that
 * can't be used once it is back returns to `.removed`, so its folder is always where its row says.
 */
export function restoreBot(root: string, entry: string, createdAt?: number): Bot {
  return guard("a removed bot", () => {
    const back = REMOVED_ENTRY.exec(entry)?.[1];
    if (
      createdAt !== undefined &&
      back !== undefined &&
      entryAt(join(root, REMOVED, entry)) === undefined &&
      entryAt(join(root, back)) !== undefined &&
      readBot(root, back).createdAt === createdAt
    ) {
      return repairBot(root, back);
    }
    const { from, id } = readRemoved(root, entry);
    if (entryAt(join(root, id)) !== undefined) {
      throw new BotError("exists", "another folder has the bot's name");
    }
    renameSync(from, join(root, id));
    try {
      return repairBot(root, id);
    } catch (error) {
      renameSync(join(root, id), from);
      throw error;
    }
  });
}

/**
 * Deletes one entry of `.removed` for good: its folder goes to the person's Trash in `trash`,
 * under the bot's id, else it is deleted. Says which.
 */
export function purgeRemovedBot(root: string, entry: string, trash?: TrashPlace): FolderGone {
  return guard("a removed bot", () => {
    const { from, id } = removedEntry(root, entry);
    return trashFolder(from, { ...(trash && { place: trash }), name: id });
  });
}
