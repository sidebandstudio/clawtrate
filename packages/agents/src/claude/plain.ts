// Whether a bot's folder is plain: it tells the bot things, and sets nothing up for Claude Code. In
// Ask before changes a bot in a plain folder is asked about as Claude Code asks; in any other each
// call but a read is put to the person (`Asks`). Plain is a short list of what is known. Anything
// else counts as set up: what isn't on it, a link that leads out of the bot's folder, and what
// can't be read. A project's own files are no part of it, only the places Claude Code reads. The
// folders above count too, up to the person's home, which itself is never looked at. A skill still
// being written, with no `SKILL.md` or no end to its header, is `unfinished`: it says nothing yet.
//
// Nothing here is kept from one look to the next, so each look sees what is there then.

import { lstat, open, readdir, readFile, readlink, realpath, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { FOLDER_PARTS, type FolderPart } from "../adapter.ts";
import { homeOf, type Near, near } from "../paths.ts";
import { folderInstructions, givenRules, rulesTogether, type GivenRules } from "./given.ts";

/** What `.claude` may hold: words for the bot, and what Claude Code writes there and doesn't load. */
const PLAIN_ENTRIES: ReadonlySet<string> = new Set([
  "CLAUDE.md",
  "AGENTS.md",
  "worktrees",
  "scheduled_tasks.lock",
  ".DS_Store",
]);
/** The fields of a skill's header that only describe it or say when it is used. */
const SKILL_FIELDS: ReadonlySet<string> = new Set([
  "name",
  "description",
  "when_to_use",
  "argument-hint",
  "arguments",
  "disable-model-invocation",
  "user-invocable",
  "disallowed-tools",
  "model",
  "effort",
  "context",
  "paths",
  "metadata",
  "license",
  "compatibility",
  "version",
  "author",
  "homepage",
  "tags",
]);
const RULE_FIELDS: ReadonlySet<string> = new Set(["paths"]);
/** The most of a text that is read for its header, and the most entries one look takes. */
const TEXT_MAX_BYTES = 1024 * 1024;
const ENTRIES_MAX = 10_000;

/** The entry at `path` itself, no link followed; undefined when there is none. */
const entryAt = async (path: string) =>
  lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });

/** Where `path` leads; itself while there is nothing there. */
const leadsTo = async (path: string): Promise<string> =>
  realpath(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return path;
    throw error;
  });

const isWithin = (folder: string, path: string): boolean => {
  const rest = relative(folder, path);
  return rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
};

/** What a look at the bot's folder finds. */
export type FolderLook = "plain" | "unfinished" | "set-up";

const isMark = (line: string) => /^---[ \t]*$/u.test(line);

/**
 * Whether a text's header, the lines between its first two `---`, names only `fields`; undefined
 * for one with no end. Read by its lines alone: each starts a field that is on the list, goes on
 * with the one before, or is empty.
 */
export function headerNamesOnly(text: string, fields: ReadonlySet<string>): boolean | undefined {
  const all = text.replace(/^\uFEFF/u, "");
  if (!all.trimStart().startsWith("---")) return true;
  const lines = all.split(/\r?\n/u);
  if (!isMark(lines[0]!)) return false;
  const end = lines.findIndex((line, index) => index > 0 && line.startsWith("---"));
  // A line that only some readers end there, or a mark with something behind it.
  if (lines.slice(0, end + 1 || undefined).some((line) => /[\r\u0085\u2028\u2029]/u.test(line)))
    return false;
  if (end === -1) return undefined;
  if (!isMark(lines[end]!)) return false;
  let begun = false;
  return lines.slice(1, end).every((line) => {
    if (/^\s*(?:#.*)?$/u.test(line)) return true;
    const field = /^([A-Za-z][\w-]*):(?:[ \t]|$)/u.exec(line)?.[1];
    if (field === undefined) return begun && /^(?:[ \t]|-(?:[ \t]|$))/u.test(line);
    begun = true;
    return fields.has(field);
  });
}

/**
 * One look at the folders: what it has left to take, the bot's folder no link may lead out of, and
 * whether it came by a skill still being written.
 */
interface Look {
  readonly root: string;
  left: number;
  unfinished: boolean;
}

/** The names in `folder`; throws past what one look takes. */
async function namesIn(folder: string, look: Look): Promise<string[]> {
  const names = await readdir(folder);
  look.left -= names.length;
  if (look.left < 0) throw new Error("too many entries for one look");
  return names;
}

/** Where `path` leads, when that is inside the bot's folder; throws for one that leads nowhere. */
async function inside(path: string, look: Look): Promise<string | undefined> {
  // One on another computer isn't, and isn't looked at.
  if (near(look.root).leads(path) !== undefined) return undefined;
  const real = await realpath(path);
  return isWithin(look.root, real) ? real : undefined;
}

async function textIsPlain(
  path: string,
  fields: ReadonlySet<string>,
  look: Look,
): Promise<boolean | undefined> {
  const real = await inside(path, look);
  if (real === undefined) return false;
  const file = await open(real, "r");
  try {
    const entry = await file.stat();
    if (!entry.isFile() || entry.size > TEXT_MAX_BYTES) return false;
    return headerNamesOnly(await file.readFile("utf8"), fields);
  } finally {
    await file.close();
  }
}

/** Archiving a skill on Windows leaves its junction in place for a later restore. */
async function missingOwnSkill(path: string, look: Look): Promise<boolean> {
  const name = basename(path);
  const skills = join(look.root, "skills");
  if (!(await lstat(path)).isSymbolicLink()) return false;
  const target = await readlink(path);
  // The engine may have reached the bot through a short name or another path to its parent.
  return (
    isAbsolute(target) &&
    basename(target) === name &&
    (await realpath(dirname(path))) === join(look.root, ".claude", "skills") &&
    (await lstat(skills)).isDirectory() &&
    (await realpath(dirname(target))) === skills &&
    (await entryAt(join(skills, name))) === undefined
  );
}

/** A skill's folder: its `SKILL.md`, and no plugin's own description beside it. */
async function skillIsPlain(path: string, look: Look): Promise<boolean> {
  let real: string | undefined;
  try {
    real = await inside(path, look);
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "ENOENT" &&
      (await missingOwnSkill(path, look))
    ) {
      return true;
    }
    throw error;
  }
  if (real === undefined || !(await lstat(real)).isDirectory()) return false;
  const names = await namesIn(real, look);
  if (names.some((name) => /^\.claude/iu.test(name))) return false;
  const texts = names.filter((name) => name.toLowerCase() === "skill.md");
  const plain =
    texts.length === 0
      ? undefined
      : texts.length === 1 && (await textIsPlain(join(real, texts[0]!), SKILL_FIELDS, look));
  look.unfinished ||= plain === undefined;
  return plain ?? true;
}

async function skillsArePlain(path: string, look: Look): Promise<boolean> {
  if (!(await lstat(path)).isDirectory()) return false;
  for (const name of await namesIn(path, look))
    if (name !== ".DS_Store" && !(await skillIsPlain(join(path, name), look))) return false;
  return true;
}

async function rulesArePlain(path: string, look: Look): Promise<boolean> {
  if (!(await lstat(path)).isDirectory()) return false;
  for (const name of await namesIn(path, look)) {
    const at = join(path, name);
    if (name === ".DS_Store") continue;
    const plain = (await lstat(at)).isDirectory()
      ? await rulesArePlain(at, look)
      : (await textIsPlain(at, RULE_FIELDS, look)) === true;
    if (!plain) return false;
  }
  return true;
}

/** Whether this one folder is a checkout that leads to another, as a git worktree does. */
async function leadsToCheckout(folder: string): Promise<boolean> {
  const git = await entryAt(join(folder, ".git"));
  if (git === undefined) return false;
  return !git.isDirectory() || (await entryAt(join(folder, ".git", "commondir"))) !== undefined;
}

/** Whether Claude Code finds nothing set up in this one folder. */
async function folderIsPlain(folder: string, look: Look): Promise<boolean> {
  if ((await entryAt(join(folder, ".mcp.json"))) !== undefined) return false;
  // Claude Code reads settings in the other checkout too.
  if (await leadsToCheckout(folder)) return false;
  const own = join(folder, ".claude");
  const entry = await entryAt(own);
  if (entry === undefined) return true;
  if (!entry.isDirectory()) return false;
  for (const name of await namesIn(own, look)) {
    if (PLAIN_ENTRIES.has(name)) continue;
    const at = join(own, name);
    if (name === "skills" && (await skillsArePlain(at, look))) continue;
    if (name === "rules" && (await rulesArePlain(at, look))) continue;
    return false;
  }
  return true;
}

/** `folder` and those above it, as given and by where it leads, up to the person's home. */
async function upFrom(folder: string, homes: readonly string[]): Promise<Set<string>> {
  const all = new Set<string>();
  for (const start of [folder, await leadsTo(folder)])
    for (let at = start; !homes.includes(at) && dirname(at) !== at; at = dirname(at)) all.add(at);
  return all;
}

/** The person's home in `env`, as given and by where it leads. */
async function homesOf(env: Readonly<Record<string, string>>): Promise<string[]> {
  const home = homeOf(env);
  return [home, await realpath(home).catch(() => home)];
}

/**
 * What the bot's `folder` is, with `cwd`, where a call runs. A look that fails says `set-up`: twice,
 * when what it had just listed was gone, as a file is that takes its name once it is written.
 */
export async function folderLook(
  folder: string,
  env: Readonly<Record<string, string>>,
  cwd: string = folder,
  again = true,
): Promise<FolderLook> {
  try {
    // What another computer has set up isn't looked at.
    if (near(folder).leads(cwd) !== undefined) return "set-up";
    const homes = await homesOf(env);
    const all = new Set<string>();
    for (const start of new Set([folder, cwd]))
      for (const each of await upFrom(start, homes)) all.add(each);
    const look: Look = { root: await leadsTo(folder), left: ENTRIES_MAX, unfinished: false };
    for (const each of all) if (!(await folderIsPlain(each, look))) return "set-up";
    return look.unfinished ? "unfinished" : "plain";
  } catch (error) {
    const gone = (error as NodeJS.ErrnoException).code === "ENOENT";
    return gone && again ? folderLook(folder, env, cwd, false) : "set-up";
  }
}

/** Whether the bot's `folder` or `cwd`, where a call runs, is in a git worktree. */
export async function inWorktree(
  folder: string,
  env: Readonly<Record<string, string>>,
  cwd: string,
): Promise<boolean> {
  if (near(folder).leads(cwd) !== undefined) return false;
  const homes = await homesOf(env);
  for (const start of new Set([folder, cwd]))
    for (const each of await upFrom(start, homes)) if (await leadsToCheckout(each)) return true;
  return false;
}

/**
 * What a settings file of the folder's may name while the bot asks before changes: each was tried on
 * Claude Code itself, held to the person's answers, and neither starts anything nor lets a call run.
 */
const HELD_SETTINGS: ReadonlySet<string> = new Set([
  "$schema",
  "permissions",
  "hooks",
  "disableAllHooks",
  "model",
  "effortLevel",
  "language",
  "outputStyle",
  "attribution",
  "includeCoAuthoredBy",
  "cleanupPeriodDays",
  "statusLine",
  "enableAllProjectMcpServers",
  "enabledMcpjsonServers",
  "disabledMcpjsonServers",
]);
/** The same for the header of a helper's file, whose every call comes to the person as the bot's do. */
const HELD_HELPER_FIELDS: ReadonlySet<string> = new Set([
  "name",
  "description",
  "tools",
  "disallowedTools",
  "model",
  "color",
  "permissionMode",
  "hooks",
]);
/** The settings files of a folder, by what Claude Code calls their source. */
const SETTINGS_FILES = {
  project: ".claude/settings.json",
  local: ".claude/settings.local.json",
} as const;
type Source = keyof typeof SETTINGS_FILES;
type SettingsPlace = (typeof SETTINGS_FILES)[Source];

/**
 * Why a bot that asks before changes can't work in its folder: this settings file can't be read for
 * certain, so what it forbids isn't known, the folder can't be looked at (`unchecked`), or a link
 * takes its settings, or its git data and with it a checkout's settings, to another computer
 * (`elsewhere`, `git-elsewhere`), where nothing is looked at.
 */
export type SettingsRefusal = SettingsPlace | "unchecked" | "elsewhere" | "git-elsewhere";

/** The sentence for it, `whose` being the bot's name. */
export const settingsRefusalText = (whose: string, refusal: SettingsRefusal): string =>
  refusal === "unchecked"
    ? `${whose[0]!.toUpperCase()}${whose.slice(1)}'s folder can't be checked right now. Try again.`
    : refusal === "elsewhere"
      ? `${whose[0]!.toUpperCase()}${whose.slice(1)}'s folder takes its settings from another computer, so Clawtrate can't check them. Put them in the bot's own folder, then try again.`
      : refusal === "git-elsewhere"
        ? `${whose[0]!.toUpperCase()}${whose.slice(1)}'s folder keeps its git data on another computer, so Clawtrate can't check the settings there. Use a folder with its git data on this computer, then try again.`
        : `A settings file in ${whose}'s folder can't be read (${refusal}). Fix or remove it, then try again.`;

/**
 * What a turn ends with when its program can't go on as the bot's folder is now. `again` asks for the
 * message once more: only a person has one to send, not a routine or another bot.
 */
export const folderChangedLine = (again: boolean): string =>
  `This bot's folder changed.${again ? " Send your message once more." : ""}`;

/** The refusal another computer's engine sent, checked again: undefined for what is none. */
export const settingsRefusalOf = (given: unknown): SettingsRefusal | undefined =>
  (["unchecked", "elsewhere", "git-elsewhere", ...Object.values(SETTINGS_FILES)] as const).find(
    (each) => each === given,
  );

/** The bot asks before changes, and its folder's settings can't be held to the person's answers. */
export class FolderSettingsError extends Error {
  override readonly name = "FolderSettingsError";
  readonly refusal: SettingsRefusal;

  constructor(refusal: SettingsRefusal) {
    super(settingsRefusalText("this bot", refusal));
    this.refusal = refusal;
  }
}

/** What `read` finds in a settings file; anything it throws means that the file can't be read. */
async function readAt<T>(place: SettingsPlace, read: () => T | Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    throw new FolderSettingsError(place);
  }
}

/** Whether `look` finds only what can be held to the person's answers; not what it can't read. */
async function isHeld(look: () => Promise<boolean>): Promise<boolean> {
  try {
    return await look();
  } catch (error) {
    if (error instanceof FolderSettingsError) throw error;
    return false;
  }
}

/** Throws for a `path` on another computer, or that a link takes there: nothing is looked at there. */
function stays(path: string, here: Near): void {
  if (here.leads(path) !== undefined) throw new Error("on another computer");
}

/** The members of the JSON object in the file at `path`; undefined when there is no file. */
async function membersAt(path: string, here: Near): Promise<Record<string, unknown> | undefined> {
  stays(path, here);
  if ((await entryAt(path)) === undefined) return undefined;
  const entry = await stat(path);
  if (!entry.isFile() || entry.size > TEXT_MAX_BYTES) throw new Error("no text");
  const given: unknown = JSON.parse(await readFile(path, "utf8"));
  if (typeof given !== "object" || given === null || Array.isArray(given))
    throw new Error("no object");
  return given as Record<string, unknown>;
}

/** What `path` leads to, and nothing for a link that leads nowhere. */
const ledTo = async (path: string, here: Near) => {
  stays(path, here);
  return stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
};

/** What one look at a folder's settings has left to take, and its look-ups on this computer. */
interface Left {
  entries: number;
  readonly here: Near;
}

/** The names in the folder `path`, none when it isn't there; `unchecked` past what one look takes. */
async function namesAt(path: string, left: Left): Promise<string[]> {
  if ((await ledTo(path, left.here)) === undefined) return [];
  const names = await readdir(path);
  left.entries -= names.length;
  if (left.entries < 0) throw new FolderSettingsError("unchecked");
  return names;
}

/** Whether each helper's file in and below the folder `path` names only `HELD_HELPER_FIELDS`. */
async function helpersAreHeld(path: string, left: Left): Promise<boolean> {
  for (const name of await namesAt(path, left)) {
    const at = join(path, name);
    const entry = await ledTo(at, left.here);
    if (entry?.isDirectory()) {
      if (!(await helpersAreHeld(at, left))) return false;
    } else if (entry !== undefined && /\.md$/iu.test(name)) {
      if (!entry.isFile() || entry.size > TEXT_MAX_BYTES) return false;
      if (headerNamesOnly(await readFile(at, "utf8"), HELD_HELPER_FIELDS) !== true) return false;
    }
  }
  return true;
}

/** Whether a text lies in or below the folder `path`. */
async function holdsText(path: string, left: Left): Promise<boolean> {
  for (const name of await namesAt(path, left)) {
    if (/\.md$/iu.test(name)) return true;
    const at = join(path, name);
    if ((await lstat(at)).isDirectory() && (await holdsText(at, left))) return true;
  }
  return false;
}

/** Whether no command in or below the folder `path` is on another computer. */
async function commandsAreHere(path: string, left: Left): Promise<boolean> {
  if (sep !== "\\") return true;
  for (const name of await namesAt(path, left)) {
    const at = join(path, name);
    stays(at, left.here);
    if ((await lstat(at)).isDirectory()) await commandsAreHere(at, left);
  }
  return true;
}

/** Whether no skill in the folder `path` is a plugin: one can bring what no list here holds. */
async function noPlugins(path: string, left: Left): Promise<boolean> {
  const isPlugins = (name: string) => /^\.claude/iu.test(name);
  const names = await namesAt(path, left);
  if (names.some(isPlugins)) return false;
  for (const name of names) {
    const at = join(path, name);
    if (!(await ledTo(at, left.here))?.isDirectory()) continue;
    if ((await namesAt(at, left)).some(isPlugins)) return false;
    stays(join(at, "SKILL.md"), left.here);
  }
  return true;
}

/** What a folder given as a plugin brings besides its `SKILL.md`, and Claude Code would take up. */
const PLUGIN_PARTS: ReadonlySet<string> = new Set([
  ".mcp.json",
  ".lsp.json",
  "settings.json",
  "hooks",
  "skills",
  "bin",
  "monitors",
  "workflows",
  "output-styles",
  "themes",
]);

/** A skill of the folder's, given to Claude Code as a plugin that holds it alone. */
export interface GivenSkill {
  readonly path: string;
  /** Claude Code's names for it: by its folder's, and by its header's when that is another. */
  readonly names: readonly string[];
}

/** The most bytes of a skill's text that are read for its header. */
const HEADER_MAX_BYTES = 64 * 1024;
/** The start of the file at `path`, as far as a header goes. */
async function startOf(path: string): Promise<string> {
  if (!(await stat(path)).isFile()) return "";
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(HEADER_MAX_BYTES), 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

/**
 * The name in what follows `name:` on its line, without the gaps and the quotes around it; undefined
 * when it isn't one. The gaps are taken off in code: a pattern would try a long one again and again.
 */
function namedIn(rest: string): string | undefined {
  const isGap = (at: number) => rest[at] === " " || rest[at] === "\t";
  const isQuote = (at: number) => rest[at] === '"' || rest[at] === "'";
  let from = 0;
  let to = rest.length;
  while (from < to && isGap(from)) from += 1;
  while (from < to && isGap(to - 1)) to -= 1;
  const quoted = from < to && isQuote(from);
  if (quoted) from += 1;
  if (from < to && isQuote(to - 1)) to -= 1;
  const name = rest.slice(from, to);
  if (name !== "") return /^[\p{L}\p{N}_. -]+$/u.test(name) ? name : undefined;
  // With no name there, a space beside the one quote, or any without a quote, counts as it.
  const space = quoted ? rest[from] === " " || rest[from - 2] === " " : rest.includes(" ");
  return space && !isQuote(to) ? " " : undefined;
}

/** The first name that a skill's `header`, its text up to its second `---`, gives it. */
function headerName(header: string): string | undefined {
  const start = /^\uFEFF?---[ \t]*\r?\n/mu.exec(header);
  if (start === null) return undefined;
  for (const [, rest] of header
    .slice(start.index + start[0].length)
    .matchAll(/^name:([^\n\r\u2028\u2029]*)/gmu)) {
    const name = namedIn(rest!);
    if (name !== undefined) return name;
  }
  return undefined;
}

/** The skills in the folder `path` that can be given so, and the names of those that can't. */
async function skillsToGive(path: string, left: Left) {
  const given: GivenSkill[] = [];
  const not: { readonly name: string; readonly plugin: boolean }[] = [];
  let plugins = false;
  const { here } = left;
  // What is on another computer is missing.
  const away = here.leads(path) !== undefined;
  for (const name of away ? [] : (await namesAt(path, left)).toSorted()) {
    const at = join(path, name);
    if (name.startsWith(".")) continue;
    if (here.leads(join(at, "SKILL.md")) !== undefined) {
      not.push({ name, plugin: false });
      continue;
    }
    if (!(await ledTo(at, here))?.isDirectory()) continue;
    const parts = (await namesAt(at, left)).map((part) => part.toLowerCase());
    const plugin = parts.includes(".claude-plugin");
    if (plugin) plugins = true;
    if (!parts.includes("skill.md")) continue;
    const alone =
      !parts.some((part) => part.startsWith(".claude") || PLUGIN_PARTS.has(part)) &&
      (await isHeld(() => helpersAreHeld(join(at, "agents"), left))) &&
      (await isHeld(() => commandsAreHere(join(at, "commands"), left)));
    if (!alone) {
      not.push({ name, plugin });
      continue;
    }
    const text = await startOf(join(at, "SKILL.md")).catch(() => "");
    const called = headerName(text.split(/\r?\n---[ \t]*(?:\r?\n|$)/u, 1)[0]!) ?? name;
    given.push({ path: at, names: [...new Set([`${name}:${name}`, `${name}:${called}`])] });
  }
  return { given, not, plugins, away };
}

/** The names of the tool servers a `.mcp.json` brings. */
async function serversAt(path: string, here: Near): Promise<string[]> {
  const given = (await membersAt(path, here))?.mcpServers ?? {};
  if (typeof given !== "object") throw new Error("no object");
  return Object.keys(given);
}

/**
 * The checkout whose settings Claude Code reads too, for a `folder` that is a worktree of it. Throws
 * for one on another computer, named by a file or a link here.
 */
async function otherCheckout(folder: string, here: Near): Promise<string | undefined> {
  const settled = (path: string) => {
    if (here.leads(path) !== undefined) throw new FolderSettingsError("git-elsewhere");
    return path;
  };
  const git = settled(join(folder, ".git"));
  const entry = await entryAt(git);
  if (entry === undefined) return undefined;
  let own = git;
  if (!entry.isDirectory()) {
    const to = /^gitdir: (.+)$/mu.exec(await readFile(git, "utf8"))?.[1];
    if (to === undefined) throw new Error("no place");
    own = resolve(folder, to.trim());
  }
  const common = settled(join(own, "commondir"));
  if ((await entryAt(common)) === undefined) return undefined;
  return settled(dirname(resolve(own, (await readFile(common, "utf8")).trim())));
}

/** The bot's `folder`, those above it, and the checkouts they belong to. */
async function foldersOf(
  folder: string,
  homes: readonly string[],
  here: Near,
): Promise<Set<string>> {
  const found = await upFrom(folder, homes);
  for (const each of [...found]) {
    const other = await otherCheckout(each, here);
    if (other !== undefined && !homes.includes(other)) found.add(other);
  }
  return found;
}

/** How Claude Code is started in a bot's folder that isn't plain, so the person's answers count. */
export interface FolderSetup {
  /** The names of the tool servers the folder brings, which stay off. */
  readonly servers: readonly string[];
  /** The sources of settings it is started without: something in them can't be held to an answer. */
  readonly without: readonly Source[];
  /** What it is given of them instead: the rules that forbid or ask, the skills and instructions. */
  readonly rules: GivenRules;
  readonly skills: readonly GivenSkill[];
  readonly instructions: string;
  /** What else of the folder the bot does without then; none where nothing is left out. */
  readonly missing?: readonly FolderPart[];
  /** Whether some or all of the folder's skills are left out, where any is. */
  readonly skillsOut?: "some" | "all";
  /** The names of those in the bot's own folder that are, plugins among them. */
  readonly leftOut?: readonly string[];
}

/** Of a folder that is plain, or that its program was started in as if it was. */
export const NOTHING_SET: FolderSetup = {
  servers: [],
  without: [],
  rules: { deny: [], ask: [] },
  skills: [],
  instructions: "",
};

/** Whether a program started for `one` can go on for `other`: neither leaves out nor gives else. */
export const startsAlike = (one: FolderSetup, other: FolderSetup): boolean => {
  const told = ({ without, rules, skills }: FolderSetup) =>
    JSON.stringify([without, rules, skills]);
  return told(one) === told(other);
};

/**
 * Looks at all that Claude Code would load of a bot's folder that isn't plain, and of those above
 * it, for how it is to be started there. Throws `FolderSettingsError` when that can't be told.
 * `alone`: nothing of the folders above is given, for a session kept to the bot's own.
 */
export async function heldFolder(
  folder: string,
  env: Readonly<Record<string, string>>,
  alone = false,
): Promise<FolderSetup> {
  const servers = new Set<string>();
  const homes = await homesOf(env);
  const here = near(folder);
  const all = await foldersOf(folder, homes, here).catch((error: unknown) => {
    throw error instanceof FolderSettingsError ? error : new FolderSettingsError("unchecked");
  });
  const left: Left = { entries: ENTRIES_MAX, here };
  const without = new Set<Source>();
  const files: { source: Source; at: string; permissions: unknown }[] = [];
  const looked = new Set<string>();
  const missing = new Set<FolderPart>();
  for (const each of all) {
    // Once each, by whatever way it was come to.
    const to = await leadsTo(each);
    if (looked.has(to)) continue;
    looked.add(to);
    const own = join(each, ".claude");
    for (const source of ["project", "local"] as const) {
      const place = SETTINGS_FILES[source];
      if (here.leads(join(each, place)) !== undefined) throw new FolderSettingsError("elsewhere");
      const given = await readAt(place, () => membersAt(join(each, place), here));
      if (given === undefined) continue;
      if (!Object.keys(given).every((name) => HELD_SETTINGS.has(name))) without.add(source);
      files.push({ source, at: each, permissions: given.permissions });
    }
    const read = await isHeld(async () => {
      for (const name of await serversAt(join(each, ".mcp.json"), here)) servers.add(name);
      return true;
    });
    // What can't be read is missing too, here and below.
    if (!read) missing.add("tools");
    const held =
      read &&
      (await isHeld(() => helpersAreHeld(join(own, "agents"), left))) &&
      (await isHeld(() => noPlugins(join(own, "skills"), left))) &&
      // Claude Code would look at one there as it starts.
      (await isHeld(() => commandsAreHere(join(own, "commands"), { ...left })));
    if (!held) without.add("project");
  }
  // Claude Code takes one that lies in the person's home for the folder's too. Its other files there
  // are the person's own, and one that can't be read there says nothing of the folder.
  const real = await leadsTo(folder);
  for (const home of homes) {
    if (!isWithin(home, folder) && !isWithin(home, real)) continue;
    const at = join(home, ".mcp.json");
    // One on another computer is left out, as one in the folder is.
    if (here.leads(at) === undefined)
      for (const name of await serversAt(at, here).catch(() => [])) servers.add(name);
    else {
      without.add("project");
      missing.add("tools");
    }
  }
  if (without.size === 0) return { ...NOTHING_SET, servers: [...servers] };

  if (servers.size > 0) missing.add("tools");
  const again: Left = { entries: ENTRIES_MAX, here };
  const rules: GivenRules[] = [];
  for (const { source, at, permissions } of files) {
    const place = SETTINGS_FILES[source];
    if (!without.has(source)) continue;
    // Claude Code takes such a path from where the bot works; a file further up may mean its own.
    const from = [...new Set([folder, real, at, await leadsTo(at)])];
    rules.push(await readAt(place, () => givenRules(permissions, from)));
  }
  const nearer = alone ? [real] : [...(await upFrom(real, homes))];
  const skills: GivenSkill[] = [];
  const leftOut: string[] = [];
  let out = false;
  if (without.has("project"))
    for (const each of nearer) {
      for (const [part, kind] of [
        ["helpers", "agents"],
        ["commands", "commands"],
      ] as const) {
        const at = join(each, ".claude", kind);
        if (!(await isHeld(async () => !(await holdsText(at, again))))) missing.add(part);
      }
      const found = await skillsToGive(join(each, ".claude", "skills"), again);
      if (found.plugins) missing.add("plugins");
      if (found.away) out = true;
      // Of two with one name the nearer one counts.
      const has = (name: string) => skills.some(({ path }) => basename(path) === name);
      for (const { name, plugin } of found.not) {
        if (has(name)) continue;
        if (each === real) leftOut.push(name);
        if (!plugin) out = true;
      }
      for (const skill of found.given) if (!has(basename(skill.path))) skills.push(skill);
    }
  const { deny, ask } = rulesTogether(rules);
  // A rule about a skill counts for it under the name it has now, too.
  const named = (list: readonly string[]) =>
    list.flatMap((rule) => {
      const about = /^Skill\((?:skill:)?([^:]*)\)$/u.exec(rule)?.[1];
      return about === undefined
        ? [rule]
        : [rule, ...skills.map(({ path }) => `Skill(${basename(path)}:${about.trim()})`)];
    });
  return {
    servers: [...servers],
    without: [...without].toSorted(),
    rules: { deny: named(deny), ask: named(ask) },
    skills,
    instructions: await folderInstructions(
      nearer.toReversed(),
      without.has("project"),
      without.has("local"),
      async (path) => {
        try {
          return await namesAt(path, again);
        } catch (error) {
          if (error instanceof FolderSettingsError) throw error;
          return [];
        }
      },
    ),
    missing: FOLDER_PARTS.filter((part) => missing.has(part)),
    ...(out && { skillsOut: skills.length > 0 ? "some" : "all" }),
    leftOut,
  };
}

/** The names of the skills in a bot's `folder` that it works without while it asks first. */
export const unusedSkills = async (
  folder: string,
  env: Readonly<Record<string, string>>,
): Promise<readonly string[]> => (await heldFolder(folder, env)).leftOut ?? [];

/** The name in the bot's folder of a skill that Claude Code calls `name`, given as `skills` say. */
export function folderSkillName(name: unknown, skills: readonly GivenSkill[]): unknown {
  const plugin =
    typeof name === "string" ? /^(?=[^:]*:)\s*\/?([^:]+):/u.exec(name)?.[1] : undefined;
  return skills.some(({ path }) => basename(path) === plugin) ? plugin : name;
}

/** Whether `name` is a skill of the bot's folder, or of one above it that `folderLook` takes in. */
export async function isFolderSkill(
  folder: string,
  env: Readonly<Record<string, string>>,
  name: unknown,
): Promise<boolean> {
  if (typeof name !== "string") return false;
  const own = name.trim().replace(/^\//u, "");
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_. -]*$/u.test(own)) return false;
  try {
    const folders = await upFrom(folder, await homesOf(env));
    const { leads } = near(folder);
    return [...folders]
      .map((at) => join(at, ".claude", "skills", own, "SKILL.md"))
      .some((path) => leads(path) === undefined && existsSync(path));
  } catch {
    return false;
  }
}
