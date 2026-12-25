// Whether a bot's folder is plain: it tells the bot things, and sets nothing up for Claude Code. In
// Ask before changes a bot in a plain folder is asked about as Claude Code asks; in any other each
// call but a read is put to the person (`Asks`). Plain is a short list of what is known. Anything
// else counts as set up: what isn't on it, a link that leads out of the bot's folder, and what
// can't be read. A project's own files are no part of it, only the places Claude Code reads. The
// folders above count too, up to the person's home, which itself is never looked at. A skill still
// being written, with no `SKILL.md` or no end to its header, is `unfinished`: it says nothing yet.
//
// Nothing here is kept from one look to the next, so each look sees what is there then.

import { lstat, open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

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
const ENTRIES_MAX = 2000;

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

/** A skill's folder: its `SKILL.md`, and no plugin's own description beside it. */
async function skillIsPlain(path: string, look: Look): Promise<boolean> {
  const real = await inside(path, look);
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

/** Whether Claude Code finds nothing set up in this one folder. */
async function folderIsPlain(folder: string, look: Look): Promise<boolean> {
  if ((await entryAt(join(folder, ".mcp.json"))) !== undefined) return false;
  const git = await entryAt(join(folder, ".git"));
  // One that leads to another checkout: Claude Code reads settings there too.
  if (git !== undefined && !git.isDirectory()) return false;
  if (git !== undefined && (await entryAt(join(folder, ".git", "commondir"))) !== undefined)
    return false;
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
  const home = (process.platform === "win32" ? env.USERPROFILE : env.HOME) || homedir();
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
/** The other names Claude Code gives settings and a helper's fields: only these are ever told to the person. */
export const TOLD_SETTINGS: ReadonlySet<string> = new Set([
  "agent",
  "alwaysThinkingEnabled",
  "apiKeyHelper",
  "autoMemoryDirectory",
  "autoMemoryEnabled",
  "autoMode",
  "autoUpdatesChannel",
  "availableModels",
  "awsAuthRefresh",
  "awsCredentialExport",
  "claudeMdExcludes",
  "companyAnnouncements",
  "defaultShell",
  "disableAutoMode",
  "effort",
  "enabledPlugins",
  "env",
  "extraKnownMarketplaces",
  "fallbackModel",
  "fastMode",
  "fileSuggestion",
  "forceLoginMethod",
  "forceLoginOrgUUID",
  "gcpAuthRefresh",
  "includeGitInstructions",
  "isolation",
  "maxTurns",
  "mcpServers",
  "memory",
  "modelOverrides",
  "otelHeadersHelper",
  "plansDirectory",
  "pluginConfigs",
  "processWrapper",
  "proxyAuthHelper",
  "respectGitignore",
  "sandbox",
  "showThinkingSummaries",
  "skillOverrides",
  "skills",
  "skipAutoPermissionPrompt",
  "skipDangerousModePermissionPrompt",
  "skipWebFetchPreflight",
  "spinnerTipsEnabled",
  "spinnerTipsOverride",
  "spinnerVerbs",
  "subagentStatusLine",
  "teammateMode",
  "worktree",
]);

/** The places of a folder's settings, as the person is told them. */
export const SETTINGS_PLACES = [
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".claude/agents",
  ".claude/skills",
  ".mcp.json",
] as const;
export type SettingsPlace = (typeof SETTINGS_PLACES)[number];

/** Why a folder's settings keep a bot that asks before changes from running. */
export type SettingsRefusal =
  /** The look took too long, or which folders it takes in can't be told. */
  | "unchecked"
  | {
      readonly place: SettingsPlace;
      /** `unread`: it can't be read for certain. Otherwise how many settings aren't allowed. */
      readonly count: number | "unread";
      /** Those of them in `TOLD_SETTINGS`. */
      readonly names: readonly string[];
    };

/** The sentence for it, `whose` being the bot's name. */
export function settingsRefusalText(whose: string, refusal: SettingsRefusal): string {
  const folder = `${whose[0]!.toUpperCase()}${whose.slice(1)}'s folder`;
  if (refusal === "unchecked")
    return `${folder} can't be checked right now. Try again, or turn off Ask before changes.`;
  const { place, count, names } = refusal;
  if (count === "unread")
    return `A settings file in ${whose}'s folder can't be read (${place}). Fix or remove it, then try again.`;
  const [first, second] = names;
  const shown = names.slice(0, 2);
  const more = count - shown.length;
  const list =
    first === undefined
      ? ""
      : more > 0
        ? `${shown.join(", ")} and ${more} more `
        : `${second === undefined ? first : `${first} and ${second}`} `;
  return count === 1
    ? `${folder} has a setting that Ask before changes doesn't allow (${list}in ${place}). Take it out, or turn off Ask before changes.`
    : `${folder} has settings that Ask before changes doesn't allow (${list}in ${place}). Take them out, or turn off Ask before changes.`;
}

/** The refusal another computer's engine sent, checked again: undefined for what is none. */
export function settingsRefusalOf(given: unknown): SettingsRefusal | undefined {
  if (given === "unchecked") return given;
  const { place, count, names } = (given ?? {}) as Record<string, unknown>;
  const known = SETTINGS_PLACES.find((each) => each === place);
  const counts = count === "unread" || (Number.isSafeInteger(count) && (count as number) > 0);
  if (known === undefined || !counts || !Array.isArray(names)) return undefined;
  const told = [...new Set(names)].filter((name) => TOLD_SETTINGS.has(name));
  const most = count === "unread" ? 0 : (count as number);
  return { place: known, count: count as number | "unread", names: told.slice(0, most) };
}

/** The bot asks before changes, and its folder's settings can't be held to the person's answers. */
export class FolderSettingsError extends Error {
  override readonly name = "FolderSettingsError";
  readonly refusal: SettingsRefusal;

  constructor(refusal: SettingsRefusal) {
    super(settingsRefusalText("this bot", refusal));
    this.refusal = refusal;
  }
}

/** Throws for the settings `names` that aren't on the list `held`. */
function onlyHeld(names: readonly string[], held: ReadonlySet<string>, place: SettingsPlace) {
  const other = [...new Set(names)].filter((name) => !held.has(name));
  if (other.length === 0) return;
  const told = other.filter((name) => TOLD_SETTINGS.has(name));
  throw new FolderSettingsError({ place, count: other.length, names: told });
}

/** What `read` finds at `place`; anything it throws means that the place can't be read. */
async function readAt<T>(place: SettingsPlace, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof FolderSettingsError) throw error;
    throw new FolderSettingsError({ place, count: "unread", names: [] });
  }
}

/** The members of the JSON object in the file at `path`; undefined when there is no file. */
async function membersAt(path: string): Promise<Record<string, unknown> | undefined> {
  if ((await entryAt(path)) === undefined) return undefined;
  const entry = await stat(path);
  if (!entry.isFile() || entry.size > TEXT_MAX_BYTES) throw new Error("no text");
  const given: unknown = JSON.parse(await readFile(path, "utf8"));
  if (typeof given !== "object" || given === null || Array.isArray(given))
    throw new Error("no object");
  return given as Record<string, unknown>;
}

/** The names of the fields in a text's header; throws for one whose names can't be told. */
function headerNames(text: string): string[] {
  const names: string[] = [];
  const any = { has: (name: string) => (names.push(name), true) } as unknown as ReadonlySet<string>;
  if (headerNamesOnly(text, any) !== true) throw new Error("no header");
  return names;
}

/** What `path` leads to, and nothing for a link that leads nowhere. */
const ledTo = async (path: string) =>
  stat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });

/** The names in the folder `path`, none when it isn't there; throws past what one look takes. */
async function namesAt(path: string, left: { entries: number }): Promise<string[]> {
  if ((await ledTo(path)) === undefined) return [];
  const names = await readdir(path);
  left.entries -= names.length;
  if (left.entries < 0) throw new Error("too many entries for one look");
  return names;
}

/** Holds each helper's file in and below the folder `path` to `HELD_HELPER_FIELDS`. */
async function helpersAreHeld(path: string, left: { entries: number }): Promise<void> {
  for (const name of await namesAt(path, left)) {
    const at = join(path, name);
    const entry = await ledTo(at);
    if (entry?.isDirectory()) await helpersAreHeld(at, left);
    else if (entry !== undefined && /\.md$/iu.test(name)) {
      if (!entry.isFile() || entry.size > TEXT_MAX_BYTES) throw new Error("no text");
      onlyHeld(headerNames(await readFile(at, "utf8")), HELD_HELPER_FIELDS, ".claude/agents");
    }
  }
}

/** Throws for a skill that is a plugin: it can bring what no list here holds. */
async function noPlugins(path: string, left: { entries: number }): Promise<void> {
  const isPlugins = (name: string) => /^\.claude/iu.test(name);
  const names = await namesAt(path, left);
  let found = names.some(isPlugins);
  for (const name of names) {
    const at = join(path, name);
    if ((await ledTo(at))?.isDirectory()) found ||= (await namesAt(at, left)).some(isPlugins);
  }
  if (found) throw new FolderSettingsError({ place: ".claude/skills", count: 1, names: [] });
}

/** The names of the tool servers a `.mcp.json` brings. */
async function serversAt(path: string): Promise<string[]> {
  const given = (await membersAt(path))?.mcpServers ?? {};
  if (typeof given !== "object") throw new Error("no object");
  return Object.keys(given);
}

/** The checkout whose settings Claude Code reads too, for a `folder` that is a worktree of it. */
async function otherCheckout(folder: string): Promise<string | undefined> {
  const git = join(folder, ".git");
  const entry = await entryAt(git);
  if (entry === undefined) return undefined;
  let own = git;
  if (!entry.isDirectory()) {
    const to = /^gitdir: (.+)$/mu.exec(await readFile(git, "utf8"))?.[1];
    if (to === undefined) throw new Error("no place");
    own = resolve(folder, to.trim());
  }
  if ((await entryAt(join(own, "commondir"))) === undefined) return undefined;
  return dirname(resolve(own, (await readFile(join(own, "commondir"), "utf8")).trim()));
}

/** The bot's `folder`, those above it, and the checkouts they belong to. */
async function foldersOf(folder: string, homes: readonly string[]): Promise<Set<string>> {
  const found = await upFrom(folder, homes);
  for (const each of [...found]) {
    const other = await otherCheckout(each);
    if (other !== undefined && !homes.includes(other)) found.add(other);
  }
  return found;
}

/**
 * Looks at all that Claude Code would load of a bot's folder that isn't plain, and of those above
 * it: throws `FolderSettingsError` for what can't be held to the person's answers, and gives the
 * names of the tool servers the folder brings, which stay off.
 */
export async function heldFolder(
  folder: string,
  env: Readonly<Record<string, string>>,
): Promise<string[]> {
  const servers = new Set<string>();
  const homes = await homesOf(env);
  const all = await foldersOf(folder, homes).catch(() => {
    throw new FolderSettingsError("unchecked");
  });
  const left = { entries: ENTRIES_MAX };
  for (const each of all) {
    for (const place of [".claude/settings.json", ".claude/settings.local.json"] as const)
      onlyHeld(
        Object.keys((await readAt(place, () => membersAt(join(each, place)))) ?? {}),
        HELD_SETTINGS,
        place,
      );
    await readAt(".claude/agents", () => helpersAreHeld(join(each, ".claude", "agents"), left));
    await readAt(".claude/skills", () => noPlugins(join(each, ".claude", "skills"), left));
    for (const name of await readAt(".mcp.json", () => serversAt(join(each, ".mcp.json"))))
      servers.add(name);
  }
  // Claude Code takes one that lies in the person's home for the folder's too. Its other files there
  // are the person's own, and one that can't be read there says nothing of the folder.
  for (const home of homes)
    if (isWithin(home, folder) || isWithin(home, await leadsTo(folder)))
      for (const name of await serversAt(join(home, ".mcp.json")).catch(() => []))
        servers.add(name);
  return [...servers];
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
    return [...folders].some((at) => existsSync(join(at, ".claude", "skills", own, "SKILL.md")));
  } catch {
    return false;
  }
}
