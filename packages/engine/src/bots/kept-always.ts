// What Claude Code kept of "Always allow" in a bot's own folder, before the engine had its own list
// (`allowed.ts`): the texts under `permissions.allow` of `.claude/settings.local.json`. The person
// may have written some of them, and the rest of the file, by hand. So one goes only when a person
// removes it, only the bytes of that one go, and what can't be read for certain is left alone: a
// file with comments, a key given twice, a link, or one its owner can't write.
import { homedir } from "node:os";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { BOT_FILE_MAX_BYTES, type KeptAlways } from "../wire/frames.ts";
import { BotError, entryAt, hashText, readSteadyBytes, walk, writeFile } from "./files.ts";

const FOLDER = ".claude";
const NAME = "settings.local.json";
/** The file's path in the bot's folder. */
export const KEPT_ALWAYS_FILE = `${FOLDER}/${NAME}`;

/** An entry of `permissions.allow`, and where it is in the file's text, its quotes included. */
interface Entry {
  text: string;
  start: number;
  end: number;
}

/** A string, a bracket or comma, or any other value of a text known to be JSON. */
const TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\],]|[^\s"{}[\],:]+/gu;

/** The entries of `permissions.allow` in `text`, or undefined when it can't be read for certain. */
export function allowEntries(text: string): Entry[] | undefined {
  let allow: unknown;
  try {
    const settings = JSON.parse(text) as { permissions?: { allow?: unknown } } | null;
    if (typeof settings !== "object" || settings === null || Array.isArray(settings)) return;
    allow = settings.permissions?.allow ?? [];
  } catch {
    return undefined;
  }
  if (!Array.isArray(allow) || !allow.every((each) => typeof each === "string")) return undefined;
  const entries: Entry[] = [];
  /** What is open at each token, outermost first: an object has `keys`, `key` the one it is at. */
  const open: { keys?: Set<string>; key?: string | undefined }[] = [];
  for (const { 0: token, index } of text.matchAll(TOKEN)) {
    const at = open.at(-1);
    if (token === "{") open.push({ keys: new Set() });
    else if (token === "[") open.push({});
    else if (token === "}" || token === "]") open.pop();
    else if (token === ",") at!.key = undefined;
    else if (at?.keys !== undefined && at.key === undefined) {
      const key = JSON.parse(token) as string;
      if (at.keys.has(key)) return undefined;
      at.keys.add(key);
      at.key = key;
    } else if (open.length === 3 && open[0]!.key === "permissions" && open[1]!.key === "allow") {
      entries.push({ text: JSON.parse(token), start: index, end: index + token.length });
    }
  }
  return isDeepStrictEqual(
    entries.map((each) => each.text),
    allow,
  )
    ? entries
    : undefined;
}

/**
 * `text` without its `index`th entry, the comma beside it and the space between them; every other
 * character stays. Undefined unless the result is the same settings without that entry.
 */
export function withoutEntry(text: string, index: number): string | undefined {
  const entries = allowEntries(text);
  const entry = entries?.[index];
  if (entries === undefined || entry === undefined) return undefined;
  const next = entries[index + 1];
  const start = next === undefined ? (entries[index - 1]?.end ?? entry.start) : entry.start;
  const left = text.slice(0, start) + text.slice(next?.start ?? entry.end);
  const wanted = JSON.parse(text) as { permissions: { allow: string[] } };
  wanted.permissions.allow.splice(index, 1);
  return isDeepStrictEqual(JSON.parse(left), wanted) ? left : undefined;
}

/**
 * Whether a repository above the bot's folder may hold more: Claude Code keeps the file at the root
 * of the repository it works in, unless that is the person's home folder. Only looked for, never
 * opened.
 */
function repositoryAbove(folder: string): boolean {
  const home = realpathSync(homedir());
  const bot = realpathSync(folder);
  for (let at = bot; ; at = dirname(at)) {
    if (entryAt(join(at, ".git")) !== undefined && at !== home) return at !== bot;
    if (dirname(at) === at) return false;
  }
}

/** The file as it is now, in folders seen on the way; undefined when it can't be read for certain. */
function look(folder: string) {
  try {
    const folders = walk(folder, [FOLDER], false);
    const bytes = folders && readSteadyBytes(folders, NAME, BOT_FILE_MAX_BYTES);
    if (folders === undefined || bytes === undefined) {
      return { text: "{}", hash: hashText(""), entries: [] };
    }
    const mode = entryAt(join(folders.at(-1)!.path, NAME))!.mode & 0o777;
    // Not one its owner can't write: a rename would replace it all the same.
    if ((mode & 0o200) === 0) return undefined;
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const entries = allowEntries(text);
    return entries && { text, hash: hashText(bytes), entries, there: { folders, mode } };
  } catch {
    // A link, a file with another name elsewhere, one too large, not UTF-8 or that can't be opened.
    return undefined;
  }
}

/** Whether `path`, just read in the bot's folder, is that file. */
export function isKeptAlwaysFile(folder: string, path: string): boolean {
  try {
    // Exact ids: a Windows file's can be past 2^53, where two files' ids can be one number.
    const kept = lstatSync(join(folder, FOLDER, NAME), { bigint: true });
    const asked = lstatSync(join(folder, path), { bigint: true });
    return kept.ino === asked.ino && kept.dev === asked.dev;
  } catch {
    return false;
  }
}

/** The entries kept in the bot's folder `folder`, or null when they can't be told for certain. */
export function keptAlways(folder: string): KeptAlways | null {
  const found = look(folder);
  if (found === undefined) return null;
  const rules = found.entries.map((each) => each.text);
  try {
    return { rules, hash: found.hash, ...(repositoryAbove(folder) && { more: true as const }) };
  } catch {
    return null;
  }
}

/**
 * Takes the `index`th entry out of the file and answers what is left. The file is held to the `hash`
 * it was listed with, here and once more just before the rename: nothing is written when either
 * look finds another, or can't read it for certain.
 */
export function removeKeptAlways(folder: string, index: number, hash: string): KeptAlways | null {
  const changed = () => new BotError("changed", "the file changed since it was listed");
  const found = look(folder);
  if (found?.there === undefined || found.hash !== hash) throw changed();
  const left = withoutEntry(found.text, index);
  if (left === undefined) throw changed();
  const { folders, mode } = found.there;
  // The second look, as before every write of a bot's file (`files.ts`).
  const unchanged = () => {
    if (look(folder)?.hash !== hash) throw changed();
  };
  writeFile(folders, NAME, left, unchanged, mode);
  return keptAlways(folder);
}
