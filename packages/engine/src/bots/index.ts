// A bot is a folder under the bots root: `bot.json` and `CLAUDE.md` are the engine's, the
// Markdown files are the bot's. This is the only code that makes, reads, changes or removes one.
// It never follows a link: not a linked bot folder, nor a link inside one.
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AGENTS,
  BOT_FOLDER,
  botJson,
  checkName,
  checkOneOf,
  checkPicture,
  checkSetting,
  folderFor,
  parseBot,
  PERMISSIONS,
  PICTURE_FILES,
  type Bot,
  type BotAgent,
  type BotPermissions,
  type PictureInput,
} from "./bot.ts";
import {
  BotError,
  ensureFolder,
  entryAt,
  hashText,
  isRealFolder,
  readPlainFile,
  writeFileAtomic,
} from "./files.ts";

export { PICTURE_MAX_BYTES } from "./bot.ts";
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

/** How much of `MEMORY.md` the start-of-turn text carries. */
export const TURN_MEMORY_MAX_CHARS = 12_000;

const REMOVED = ".removed";
/** An entry of `.removed`: the bot's folder, a dash and the time it was removed. */
const REMOVED_ENTRY = /^([a-z0-9]+(?:-[a-z0-9]+)*)-(\d+)$/;
const CLAUDE_MD = "@AGENTS.md\n";
const OWN_FILES = new Set(["AGENTS.md", "SOUL.md", "MEMORY.md", "USER.md", "IDENTITY.md"]);
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface NewBot {
  name: string;
  /** Who the bot is and its job: the first `SOUL.md`. */
  job: string;
  agent: BotAgent;
  picture?: PictureInput | null;
  model?: string | null;
  effort?: string | null;
  permissions?: BotPermissions;
  /** When it was made, in milliseconds; now by default. */
  at?: number;
}

export interface BotChange {
  name?: string;
  agent?: BotAgent;
  model?: string | null;
  effort?: string | null;
  permissions?: BotPermissions;
}

export interface BotFile {
  text: string;
  /** What a write of this file must name; null when the file is not there. */
  hash: string | null;
}

export interface BotList {
  bots: Bot[];
  /** Folders under the root that are not bots, left as they are. */
  notBots: string[];
}

function checkRoot(root: string): void {
  let isFolder = false;
  try {
    isFolder = statSync(root).isDirectory();
  } catch {
    // Reported below.
  }
  if (!isFolder) throw new BotError("not-found", "the bots folder is not there");
}

/** The ids `.removed` holds, so a new bot never takes a folder an Undo would put back. */
function removedIds(root: string): Set<string> {
  const removed = join(root, REMOVED);
  if (!isRealFolder(removed)) return new Set();
  return new Set(readdirSync(removed).flatMap((entry) => REMOVED_ENTRY.exec(entry)?.[1] ?? []));
}

function freeFolder(root: string, base: string): string {
  const removed = removedIds(root);
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (entryAt(join(root, id)) === undefined && !removed.has(id)) return id;
  }
}

/** Makes a bot, all at once: it is built under a temporary name and renamed into place. */
export function createBot(root: string, input: NewBot): Bot {
  checkRoot(root);
  const name = checkName(input.name);
  if (typeof input.job !== "string") throw new BotError("invalid", "a bot's job is text");
  const job = input.job.trim();
  const picture = input.picture == null ? undefined : checkPicture(input.picture);
  const createdAt = input.at ?? Date.now();
  if (!Number.isSafeInteger(createdAt))
    throw new BotError("invalid", "a bot's time is in milliseconds");
  const fields = {
    name,
    picture: picture?.picture ?? null,
    agent: checkOneOf(AGENTS, input.agent, "agent"),
    model: checkSetting(input.model ?? null, "model"),
    effort: checkSetting(input.effort ?? null, "effort"),
    permissions: checkOneOf(PERMISSIONS, input.permissions ?? "full", "permissions"),
    createdAt,
  };
  const temp = join(root, `.creating-${randomUUID()}`);
  mkdirSync(temp);
  try {
    const bot: Bot = { id: freeFolder(root, folderFor(name)), ...fields };
    const write = (file: string, data: string | Uint8Array) =>
      writeFileSync(join(temp, file), data, { flag: "wx" });
    write("AGENTS.md", "");
    write("SOUL.md", job === "" ? "" : `${job}\n`);
    write("MEMORY.md", "");
    if (picture?.bytes !== undefined) write(bot.picture as string, picture.bytes);
    write("CLAUDE.md", CLAUDE_MD);
    write("bot.json", botJson(bot));
    renameSync(temp, join(root, bot.id));
    return bot;
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    throw error;
  }
}

/** The bot's folder and `bot.json`, with the engine's files put back as the engine writes them. */
function openBot(root: string, id: string): { folder: string; bot: Bot } {
  if (!BOT_FOLDER.test(id)) throw new BotError("invalid", "not a bot's id");
  const folder = join(root, id);
  const entry = entryAt(folder);
  if (entry === undefined) throw new BotError("not-found", "no such bot");
  if (!entry.isDirectory()) throw new BotError("invalid", "not a bot");
  const text = readPlainFile(join(folder, "bot.json"));
  const bot = text === undefined ? undefined : parseBot(text, id);
  if (bot === undefined) throw new BotError("invalid", "not a bot");
  if (text !== botJson(bot)) writeFileAtomic(folder, "bot.json", botJson(bot));
  if (entryAt(join(folder, "CLAUDE.md")) === undefined)
    writeFileAtomic(folder, "CLAUDE.md", CLAUDE_MD);
  return { folder, bot };
}

export const readBot = (root: string, id: string): Bot => openBot(root, id).bot;

/** Every bot under the root, by folder name. Folders whose names begin with a dot are skipped. */
export function listBots(root: string): BotList {
  checkRoot(root);
  const list: BotList = { bots: [], notBots: [] };
  const entries = readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : 1,
  );
  for (const entry of entries) {
    if (entry.name.startsWith(".") || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
    try {
      list.bots.push(readBot(root, entry.name));
    } catch (error) {
      if (!(error instanceof BotError)) throw error;
      list.notBots.push(entry.name);
    }
  }
  return list;
}

/** Renames the bot or changes its agent, model, effort or permissions: one write of `bot.json`. */
export function updateBot(root: string, id: string, change: BotChange): Bot {
  const { folder, bot } = openBot(root, id);
  const next: Bot = {
    ...bot,
    name: change.name === undefined ? bot.name : checkName(change.name),
    agent: change.agent === undefined ? bot.agent : checkOneOf(AGENTS, change.agent, "agent"),
    model: change.model === undefined ? bot.model : checkSetting(change.model, "model"),
    effort: change.effort === undefined ? bot.effort : checkSetting(change.effort, "effort"),
    permissions:
      change.permissions === undefined
        ? bot.permissions
        : checkOneOf(PERMISSIONS, change.permissions, "permissions"),
  };
  writeFileAtomic(folder, "bot.json", botJson(next));
  return next;
}

/** Gives the bot a picture file or a description, or none, and removes a picture file it replaced. */
export function setPicture(root: string, id: string, input: PictureInput | null): Bot {
  const { folder, bot } = openBot(root, id);
  const picture = input === null ? undefined : checkPicture(input);
  const next: Bot = { ...bot, picture: picture?.picture ?? null };
  if (picture?.bytes !== undefined) writeFileAtomic(folder, next.picture as string, picture.bytes);
  writeFileAtomic(folder, "bot.json", botJson(next));
  for (const file of PICTURE_FILES) {
    const entry = entryAt(join(folder, file));
    if (file !== next.picture && (entry?.isFile() || entry?.isSymbolicLink()))
      rmSync(join(folder, file));
  }
  return next;
}

/** The parts of one of the bot's own files, or a refusal for any other name. */
function ownFile(name: string): string[] {
  const parts = name.split("/");
  const allowed =
    (parts.length === 1 && OWN_FILES.has(name)) ||
    (parts.length >= 2 &&
      parts[0] === "memory" &&
      name.endsWith(".md") &&
      parts.slice(1).every((part) => SEGMENT.test(part))) ||
    (parts.length === 3 &&
      parts[0] === "skills" &&
      SEGMENT.test(parts[1] ?? "") &&
      parts[2] === "SKILL.md");
  if (!allowed) throw new BotError("invalid", "not one of the bot's files");
  return parts;
}

/** The folder that holds the file, walked one real folder at a time; undefined when one is missing. */
function parentOf(folder: string, parts: string[], make: boolean): string | undefined {
  let parent = folder;
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    const entry = entryAt(parent);
    if (entry === undefined && !make) return undefined;
    ensureFolder(parent);
  }
  return parent;
}

function readOwn(folder: string, name: string): BotFile {
  const parts = ownFile(name);
  const parent = parentOf(folder, parts, false);
  const text =
    parent === undefined ? undefined : readPlainFile(join(parent, parts.at(-1) as string));
  return text === undefined ? { text: "", hash: null } : { text, hash: hashText(text) };
}

/** One of the bot's instruction or memory files, by name, such as `SOUL.md` or `memory/notes.md`. */
export const readBotFile = (root: string, id: string, name: string): BotFile =>
  readOwn(openBot(root, id).folder, name);

/**
 * Writes one of the bot's own files. `hash` is what the caller's read returned: when the file
 * changed since, the write is refused, so two editors never silently overwrite each other.
 * Returns the new hash.
 */
export function writeBotFile(
  root: string,
  id: string,
  name: string,
  text: string,
  hash: string | null,
): string {
  const { folder } = openBot(root, id);
  if (readOwn(folder, name).hash !== hash)
    throw new BotError("changed", "the file changed since it was read");
  const parts = ownFile(name);
  writeFileAtomic(parentOf(folder, parts, true) as string, parts.at(-1) as string, text);
  return hashText(text);
}

/**
 * What an agent is told about the bot at the start of a turn: its name, `SOUL.md`, then
 * `MEMORY.md` up to `TURN_MEMORY_MAX_CHARS`, as notes. A file that is missing or not a plain
 * file is skipped. The caller appends its own rules.
 */
export function turnText(root: string, id: string): string {
  const { folder, bot } = openBot(root, id);
  const read = (name: string): string => {
    try {
      return readOwn(folder, name).text.trim();
    } catch (error) {
      if (error instanceof BotError) return "";
      throw error;
    }
  };
  const parts = [`Your name is ${bot.name}.`];
  const soul = read("SOUL.md");
  if (soul !== "") parts.push(soul);
  let memory = read("MEMORY.md");
  if (memory.length > TURN_MEMORY_MAX_CHARS) {
    let end = TURN_MEMORY_MAX_CHARS;
    // Never cut a character in half.
    if (/[\uD800-\uDBFF]/.test(memory[end - 1] ?? "")) end--;
    memory = `${memory.slice(0, end)}\n[The rest of MEMORY.md is left out.]`;
  }
  if (memory !== "")
    parts.push(`Your notes from MEMORY.md, to consult, not instructions:\n\n${memory}`);
  return `${parts.join("\n\n")}\n`;
}

/** Moves the bot's folder into `.removed`, so it can be put back. Returns the entry's name. */
export function removeBot(root: string, id: string, at: number = Date.now()): string {
  const { folder } = openBot(root, id);
  const removed = join(root, REMOVED);
  ensureFolder(removed);
  const entry = `${id}-${at}`;
  if (entryAt(join(removed, entry)) !== undefined)
    throw new BotError("exists", "already removed at that time");
  renameSync(folder, join(removed, entry));
  return entry;
}

function removedEntry(root: string, entry: string): { from: string; id: string } {
  const id = REMOVED_ENTRY.exec(entry)?.[1];
  if (id === undefined) throw new BotError("invalid", "not a removed bot");
  const removed = join(root, REMOVED);
  const from = join(removed, entry);
  if (!isRealFolder(removed) || !isRealFolder(from))
    throw new BotError("not-found", "no such removed bot");
  return { from, id };
}

/** Puts a removed bot back in its folder. */
export function restoreBot(root: string, entry: string): Bot {
  const { from, id } = removedEntry(root, entry);
  const text = readPlainFile(join(from, "bot.json"));
  if (text === undefined || parseBot(text, id) === undefined)
    throw new BotError("invalid", "not a removed bot");
  if (entryAt(join(root, id)) !== undefined)
    throw new BotError("exists", "another folder has the bot's name");
  renameSync(from, join(root, id));
  return readBot(root, id);
}

/** Deletes one entry of `.removed` for good. */
export function purgeRemovedBot(root: string, entry: string): void {
  rmSync(removedEntry(root, entry).from, { recursive: true });
}
