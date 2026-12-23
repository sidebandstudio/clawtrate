// A look at what a bot goes by in its own folder, to tell later what changed of it (`changes.ts`):
// its job, its memory, its skills, the files it was given, and every place an agent's program loads
// from the folder it works in (`LOADED_FILES`, `LOADED_FOLDERS`). Read only, and no text is kept: a
// file is told apart by a hash of its bytes, a large one by its size and time, and a link by where
// it leads, never followed.
import { readlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { LOADED_FILES, LOADED_FOLDERS, loadedAs, writtenByProgram } from "@clawtrate/agents";
import type { ChangedPart } from "../wire/frames.ts";
import { entryAt, isUnfinishedName, readSteadyBytes, type Folder } from "./files.ts";
import { BOT_COPY_MAX_BYTES, CLAUDE_MD } from "./index.ts";
import { LEFTOVERS, SKILL_LISTED_MAX, sumOf } from "./skill-files.ts";
import { isEngineSkillEntry, listUpTo, SKILL_PLACES } from "./skills.ts";

/** What one look found. */
export interface OwnFiles {
  /** Each file's part, by its key, and its state, by path. */
  files: ReadonlyMap<string, { part: string; state: string }>;
  /** Where the look ended as the folder holds too much: nothing at or below these was seen whole. */
  unseen: readonly string[];
}

/** A file over this many bytes is told apart by its size and the time it last changed. */
const READ_MAX_BYTES = 1024 * 1024;
/** How far a file that `CLAUDE.md` pulls in may pull in others: as Claude Code goes. */
const PULL_DEPTH = 4;
/** The files whose `@` lines pull others in. */
const PULLS = ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md"];

export const keyOf = ({ what, name }: ChangedPart): string => `${what}\n${name ?? ""}`;
export const partOf = (key: string): ChangedPart => {
  const at = key.indexOf("\n");
  const name = key.slice(at + 1);
  return { what: key.slice(0, at) as ChangedPart["what"], ...(name !== "" && { name }) };
};

/**
 * Where a look goes, in this order, so a large folder never hides what is small: the single files,
 * what the bot remembers and was given, what `CLAUDE.md` pulls in, then its program's folders and,
 * last, its skills.
 */
const PLACES = [
  ...LOADED_FILES,
  "SOUL.md",
  "IDENTITY.md",
  "MEMORY.md",
  "USER.md",
  "memory",
  "references",
];
const LAST_PLACES = [...LOADED_FOLDERS, "skills"];
/** Before the path of a pulled-in file, which is no place of its own. */
const PULLED = "@";

/** The part a path in the bot's folder is of; none for one that is no part of what it goes by. */
function partAt(path: string): ChangedPart | undefined {
  if (path === "SOUL.md" || path === "IDENTITY.md") return { what: "job" };
  if (path === "MEMORY.md" || path === "USER.md" || /^memory\/.*\.md$/.test(path))
    return { what: "memory" };
  const [top, second, third] = path.split("/");
  if (top === "references")
    return second === undefined || third !== undefined ? undefined : { what: "file", name: second };
  // Its folders are asked for only where a link stands in the place of one.
  if (top === "skills" && second !== undefined) return { what: "skill", name: second };
  if (path === "skills" || path === "memory") return { what: "instructions" };
  return loadedAs(path);
}

/**
 * The bot's own files as they are now. One that can't be read never ends the look. It holds up the
 * engine, so it goes through at most `SKILL_LISTED_MAX` files and folders and reads at most
 * `BOT_COPY_MAX_BYTES`, and ends at the first thing that is more.
 */
export function ownFiles(root: string, botId: string): OwnFiles {
  const home = join(root, botId);
  const top = foldersTo([], [home])!;
  const files = new Map<string, { part: string; state: string }>();
  const unseen: string[] = [];
  const left = { entries: SKILL_LISTED_MAX, bytes: BOT_COPY_MAX_BYTES };
  let full = false;
  /** Takes from what the look has left; false from the first time it isn't enough. */
  const takes = (entries: number, bytes: number): boolean => {
    full ||= entries > left.entries || bytes > left.bytes;
    if (full) return false;
    left.entries -= entries;
    left.bytes -= bytes;
    return true;
  };

  /** Looks at the entry `name` in the last of `at`, and at all below it. */
  const look = (at: readonly Folder[], name: string, below: string): void => {
    const path = below === "" ? name : `${below}/${name}`;
    // A task's own notes are that task's alone.
    if (path === "memory/tasks" || writtenByProgram(path)) return;
    if (LEFTOVERS.has(name) || isUnfinishedName(name)) return;
    const place = SKILL_PLACES.find((each) => each.join("/") === below);
    if (place && isEngineSkillEntry(at.at(-1)!.path, place, name)) return;
    const file = join(at.at(-1)!.path, name);
    const part = partAt(path);
    let state = "unread";
    try {
      const entry = entryAt(file);
      if (entry === undefined) return;
      if (!takes(1, 0)) return void unseen.push(path);
      if (entry.isDirectory()) {
        const names = listUpTo(file, left.entries + 1).sort();
        // Which names a cut list holds is chance, so none of them is looked at.
        if (names.length > left.entries) {
          takes(names.length, 0);
          return void unseen.push(path);
        }
        const inside = [...at, { path: file, dev: entry.dev, ino: entry.ino }];
        for (const each of names) look(inside, each, path);
        return;
      }
      state = `${entry.size}:${entry.mtimeMs}`;
      if (entry.isSymbolicLink()) state = `link:${readlinkSync(file)}`;
      else if (part && entry.isFile() && entry.size <= READ_MAX_BYTES) {
        if (!takes(0, entry.size)) return void unseen.push(path);
        const bytes = readSteadyBytes(at, name, READ_MAX_BYTES)!;
        if (path === "CLAUDE.md" && Buffer.from(bytes).toString() === CLAUDE_MD) return;
        state = sumOf(bytes, entry.mode);
      }
    } catch {
      // It can't be read, or is being written now.
    }
    if (part !== undefined) files.set(path, { part: keyOf(part), state });
  };

  for (const name of PLACES) look(top, name, "");
  for (const [path, state] of pulledIn(top, takes))
    if (partAt(path) === undefined)
      files.set(`${PULLED}/${path}`, { part: keyOf({ what: "instructions" }), state });
  if (full) unseen.push(PULLED);
  for (const name of LAST_PLACES) look(top, name, "");
  return { files, unseen };
}

/** The real folders down through `names` from the last of `top`; none when one is missing or a link. */
function foldersTo(top: readonly Folder[], names: readonly string[]): Folder[] | undefined {
  const folders = [...top];
  for (const name of names) {
    const path = join(folders.at(-1)?.path ?? "", name);
    const entry = entryAt(path);
    if (!entry?.isDirectory()) return undefined;
    folders.push({ path, dev: entry.dev, ino: entry.ino });
  }
  return folders;
}

/**
 * The state of each file of the bot's folder that its `CLAUDE.md` pulls in with an `@` line, and of
 * those they pull in, by path from the folder. Not one in code, as Claude Code reads none there, and
 * none outside. It ends where `takes` says there is no more to take.
 */
function pulledIn(
  top: readonly Folder[],
  takes: (entries: number, bytes: number) => boolean,
): Map<string, string> {
  const home = top[0]!.path;
  const found = new Map<string, string>();
  const asked = new Set<string>();
  const follow = (path: string, depth: number): boolean => {
    asked.add(path);
    if (!takes(1, 0)) return false;
    const names = path.split("/");
    const name = names.pop()!;
    let text: string;
    try {
      const folders = foldersTo(top, names);
      const entry = folders && entryAt(join(folders.at(-1)!.path, name));
      if (!entry?.isFile()) return true;
      found.set(path, `${entry.size}:${entry.mtimeMs}`);
      if (entry.size > READ_MAX_BYTES) return true; // Too large to be read as instructions.
      if (!takes(0, entry.size)) return false;
      const bytes = readSteadyBytes(folders!, name, READ_MAX_BYTES)!;
      found.set(path, sumOf(bytes, entry.mode));
      text = Buffer.from(bytes).toString();
    } catch {
      return true;
    }
    if (depth === 0) return true;
    const prose = text.replace(/^(```|~~~)[^]*?^\1/gm, "").replace(/`[^`\n]*`/g, "");
    for (const [, named] of prose.matchAll(/(?:^|\s)@((?:\\ |\S)+)/g)) {
      const inside = relative(home, resolve(home, dirname(path), named!.replaceAll("\\ ", " ")));
      if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) continue;
      const next = inside.split(sep).join("/");
      if (!asked.has(next) && !follow(next, depth - 1)) return false;
    }
    return true;
  };
  for (const path of PULLS) if (!follow(path, PULL_DEPTH)) break;
  return found;
}
