// A bot's rules checked against one tool call, as the agent program names the tool and gives its
// input: the check Claude Code's hook answers with, and the scripted agent plays.

import { lstatSync } from "node:fs";
import { isAbsolute, join, normalize, relative } from "node:path";
import { systemPath } from "./paths.ts";
import {
  type Blocked,
  type BotRules,
  denyingRule,
  denyRule,
  refusedWords,
  resourceRule,
} from "./rules.ts";
import { fromFolder } from "./settings-files.ts";

/**
 * Claude Code's tools that write a file, by the input that names it: `Write`, `Edit` and
 * `NotebookEdit` of the SDK's `BUILTIN_TOOL_NAMES`, and `MultiEdit` of earlier versions. A tool
 * that runs a command (`Bash`, `PowerShell`, `Monitor`) is read by its `command`.
 */
export const WRITE_TOOLS: ReadonlyMap<string, string> = new Map([
  ["Write", "file_path"],
  ["Edit", "file_path"],
  ["MultiEdit", "file_path"],
  ["NotebookEdit", "notebook_path"],
]);

/** The most characters of a `writeOnly` rule's list a row names. */
const RULE_LIST_CHARS = 120;

/** The rule of a `writeOnly` list, as a row names it. */
export function writeOnlyRule(writeOnly: readonly string[]): string {
  const listed = writeOnly.join(", ");
  if (listed === "") return "no file changes";
  return `only ${listed.length > RULE_LIST_CHARS ? `${listed.slice(0, RULE_LIST_CHARS)}…` : listed}`;
}

/**
 * What the bot's rules refuse of a call of `tool` with `input`, and by which rule, or none.
 * `folder` is the bot's; `cwd`, where a relative path is read from (the folder when not given).
 */
export function ruleRefusal(
  rules: BotRules,
  folder: string,
  tool: string,
  input: Readonly<Record<string, unknown>>,
  cwd: string = folder,
): Blocked | undefined {
  const pattern = denyingRule(rules.deny, tool, input) ?? resourceRule(rules.deny, tool, input);
  if (pattern !== undefined) return { what: refusedWords(pattern, tool), rule: denyRule(pattern) };
  const key = WRITE_TOOLS.get(tool);
  if (rules.writeOnly === undefined || key === undefined) return undefined;
  const rule = writeOnlyRule(rules.writeOnly);
  const path = input[key];
  if (typeof path !== "string" || path === "") return { what: "changing files", rule };
  const place = writePlace(folder, rules.writeOnly, fromFolder(cwd, path));
  if (place.allowed) return undefined;
  const what =
    place.inFolder === undefined
      ? "changing a file outside its folder"
      : `changing ${place.inFolder}`;
  return { what, rule };
}

/**
 * Whether a write at the absolute `path` stays within `writeOnly`, read from `folder`: every
 * spelling of it (as written, and with its `.` and `..` taken from the text) leads, links followed,
 * to a listed path or below one, a listed path itself leading to a place in the folder; and it is
 * no second name of a file elsewhere. `inFolder`, its path in the folder when it is in it.
 */
function writePlace(
  folder: string,
  writeOnly: readonly string[],
  path: string,
): { allowed: boolean; inFolder?: string } {
  const home = systemPath(folder);
  const places = writeOnly
    .map((entry) => systemPath(join(folder, entry)))
    .filter((place) => within(home, place));
  const ats = [...new Set([path, normalize(path)])].map((spelling) => systemPath(spelling));
  const first = ats[0] as string;
  const inFolder = within(home, first) ? relative(home, first) : undefined;
  const allowed =
    ats.every((at) => places.some((place) => within(place, at))) && !hardLinked(first);
  return { allowed, ...(inFolder === undefined || inFolder === "" ? {} : { inFolder }) };
}

/**
 * Whether `child` is `parent` or below it, both as `systemPath` gives them, in one Unicode form.
 * shortcut: case is told apart even where the file system does not, so a write spelled in another
 * case is refused; compare by entry (`sameEntry`) if that ever refuses a real write.
 */
function within(parent: string, child: string): boolean {
  const rest = relative(parent.normalize("NFC"), child.normalize("NFC"));
  return rest === "" || (!isAbsolute(rest) && !rest.startsWith(".."));
}

/** A file with more than one name: writing it changes the file at the other name too. */
function hardLinked(path: string): boolean {
  try {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    return entry !== undefined && entry.isFile() && entry.nlink > 1;
  } catch {
    return true;
  }
}
