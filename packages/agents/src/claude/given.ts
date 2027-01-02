// What a bot that asks before changes is given of its folder's settings when Claude Code is started
// without them (`heldFolder`, `plain.ts`): the rules in them that forbid or ask, and the folder's
// own instructions, which Claude Code then doesn't read by itself.

import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { near } from "../paths.ts";

/** The rules of a settings file that forbid a call or have it asked about, in Claude Code's words. */
export interface GivenRules {
  readonly deny: readonly string[];
  readonly ask: readonly string[];
}

/** Claude Code's tools whose rule names a path; any other's says something else after its name. */
const PATH_TOOLS = /^(?:Read|Edit|MultiEdit|Write|NotebookRead|NotebookEdit|Glob|Grep|LS|Cd)$/iu;

/** `folder` as the start of a rule's path from the disk's root, each character for itself. */
function fromRoot(folder: string): string {
  const at =
    sep === "\\"
      ? folder.replace(/^([a-z]):/iu, (_all, disk: string) => `/${disk}`).replaceAll(sep, "/")
      : folder;
  return at.replaceAll(/[\\*?[\]]/gu, "\\$&");
}

/**
 * `rule` as it reads in settings of ours. In a folder's settings a path with one `/` starts where
 * the bot works; in ours it would start elsewhere, so it is written from the disk's root, once for
 * each of `folders`. Throws for one that can't be told for certain.
 */
function givenRule(rule: unknown, folders: readonly string[]): string[] {
  const parts = typeof rule === "string" ? /^([^\s()]+)(?:\(([\s\S]*)\))?$/u.exec(rule) : null;
  if (parts === null) throw new Error("no rule");
  const [whole, tool, path] = parts as unknown as [string, string, string | undefined];
  if (path === undefined || !PATH_TOOLS.test(tool)) return [whole];
  if (path !== path.trim()) throw new Error("no path");
  if (!/^\/(?!\/)/u.test(path)) return [whole];
  return folders.map((folder) => `${tool}(/${posix.join(fromRoot(folder), path)})`);
}

/**
 * The rules in a settings file's `permissions`, its paths taken from each of `folders`. Throws for
 * what can't be read for certain.
 */
export function givenRules(permissions: unknown, folders: readonly string[]): GivenRules {
  const given = permissions === undefined ? {} : permissions;
  if (typeof given !== "object" || given === null || Array.isArray(given))
    throw new Error("no permissions");
  const { deny = [], ask = [] } = given as { deny?: unknown; ask?: unknown };
  if (!Array.isArray(deny) || !Array.isArray(ask)) throw new Error("no list");
  const all = (rules: unknown[]) => rules.flatMap((rule) => givenRule(rule, folders));
  return { deny: all(deny), ask: all(ask) };
}

/**
 * The rules of several files in one list each. An exception (`!`) is for the rules before it in its
 * own file alone: with rules from more than one file none is given, and what it left out counts.
 */
export function rulesTogether(files: readonly GivenRules[]): GivenRules {
  const some = files.filter(({ deny, ask }) => deny.length + ask.length > 0);
  const kept = (rule: string) => some.length < 2 || !/^[^(]+\(!/u.test(rule);
  const one = (kind: "deny" | "ask") => [...new Set(some.flatMap((each) => each[kind]))];
  return some.length < 2
    ? (some[0] ?? { deny: [], ask: [] })
    : { deny: one("deny").filter(kept), ask: one("ask").filter(kept) };
}

/** The most the folder's instructions hold; a file that doesn't fit is named, for the bot to read. */
const INSTRUCTIONS_MAX_CHARS = 200_000;

const INSTRUCTIONS_INTRO =
  "# This folder's instructions\n\nThe files below belong to the folder you work in. Follow them. Where one names a file as `@path`, read that file when you need it.";

/** The most of a file that is read. */
const TEXT_MAX_BYTES = 1024 * 1024;

/**
 * The text of the file at `path`, null for one too long to read; none when there is none, or it
 * leads out of `folder`.
 */
async function textAt(folder: string, path: string): Promise<string | null | undefined> {
  try {
    // One on another computer leads out, and isn't looked at.
    if (near(folder).leads(path) !== undefined) return undefined;
    const [root, real] = await Promise.all([realpath(folder), realpath(path)]);
    const rest = relative(root, real);
    if (isAbsolute(rest) || rest.split(sep)[0] === "..") return undefined;
    const entry = await stat(real);
    if (!entry.isFile()) return undefined;
    if (entry.size > TEXT_MAX_BYTES) return null;
    return await readFile(real, "utf8");
  } catch {
    return undefined;
  }
}

/** The names in a folder, none when it can't be read; throws past what one look takes. */
type NamesIn = (path: string) => Promise<readonly string[]>;

/** The texts in the folder `path` of rules and those in it, by name. */
async function rulesIn(path: string, namesIn: NamesIn): Promise<string[]> {
  const found: string[] = [];
  for (const name of (await namesIn(path)).toSorted()) {
    const at = join(path, name);
    const entry = await lstat(at).catch(() => undefined);
    if (entry?.isDirectory()) found.push(...(await rulesIn(at, namesIn)));
    else if (name.endsWith(".md")) found.push(at);
  }
  return found;
}

/** A rule's text without its header, after a line that says for which files it is, when it does. */
function ruleText(text: string): string {
  const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(text);
  if (header === null) return text;
  const paths = /^paths:([^\n]*(?:\r?\n(?:[ \t]+|-)[^\n]*)*)/mu.exec(header[1]!)?.[1];
  const named = (paths ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim().replace(/^-\s*/u, ""))
    .filter((line) => line !== "");
  const rest = text.slice(header[0].length).trimStart();
  return named.length === 0 ? rest : `Only for files that match ${named.join(", ")}:\n\n${rest}`;
}

/**
 * The instructions in `folders`, from the one furthest up to the bot's own, as Claude Code reads
 * them: `shared` those of the project, and `local` the person's own there. An `AGENTS.md` counts
 * where no folder has a `CLAUDE.md`, and where one names it. A file that doesn't fit is named.
 */
export async function folderInstructions(
  folders: readonly string[],
  shared: boolean,
  local: boolean,
  namesIn: NamesIn,
): Promise<string> {
  const files: { path: string; text: string | null }[] = [];
  let claude = false;
  const agents: typeof files = [];
  for (const folder of folders) {
    const add = async (name: string, to = files) => {
      const path = join(folder, name);
      const text = await textAt(folder, path);
      if (text === undefined) return false;
      let whole = text;
      // Each once, however often it is named: it is put in at all of those places together.
      const names = new Map<string, string>();
      for (const [named, file] of (text ?? "").matchAll(
        /(?<=^|\s)@((?:\.{1,2}\/)*AGENTS\.md)(?=\s|$)/gu,
      ))
        names.set(named, file!);
      for (const [named, file] of names) {
        const beside = await textAt(folder, resolve(dirname(path), file));
        if (typeof beside === "string") whole = whole!.replaceAll(named, () => beside);
      }
      to.push({ path, text: whole });
      return true;
    };
    if (shared) {
      for (const name of ["CLAUDE.md", join(".claude", "CLAUDE.md")])
        claude = (await add(name)) || claude;
      for (const name of ["AGENTS.md", join(".claude", "AGENTS.md")]) await add(name, agents);
      for (const path of await rulesIn(join(folder, ".claude", "rules"), namesIn)) {
        const text = await textAt(folder, path);
        if (text !== undefined) files.push({ path, text: text === null ? null : ruleText(text) });
      }
    }
    const own = await textAt(folder, join(folder, "CLAUDE.local.md"));
    claude ||= own !== undefined;
    if (local && own !== undefined)
      files.push({ path: join(folder, "CLAUDE.local.md"), text: own });
  }
  let left = INSTRUCTIONS_MAX_CHARS;
  const parts = [...(claude ? [] : agents), ...files]
    .filter(({ text }) => text?.trim() !== "")
    .map(({ path, text }) => {
      const fits = text !== null && text.length <= left;
      if (fits) left -= text.length;
      return `## ${path}\n\n${fits ? text.trim() : "It is too long to stand here. Read it before you start."}`;
    });
  return parts.length === 0 ? "" : [INSTRUCTIONS_INTRO, ...parts].join("\n\n");
}
