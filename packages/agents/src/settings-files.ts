// A bot's own settings files: the files in its folder that decide what it may do without asking.
// In asks-first mode the bot may not change one: both adapters refuse such a write before it would
// be put to the person, who is told nothing, and the bot is told `OWN_SETTINGS_REFUSAL`. A file is
// one of them by where it really is, not by how a path spells it (`systemPath` in `paths.ts`).

import { isAbsolute, join, sep } from "node:path";
import { type Lookups, SYSTEM_LOOKUPS, sameEntry, systemPath } from "./paths.ts";

/** What the bot is told when it tries. */
export const OWN_SETTINGS_REFUSAL = "In asks-first mode you can't change your own settings files.";

/**
 * Each kind, by its place in the bot's folder. One that does not exist yet is listed too: making
 * it is the case. The bot's instructions, soul, memory, skills and commands are its own content,
 * not on the list. Codex has none: its protocol (`codex/protocol/`) names no settings file it reads
 * from the folder it works in, and the adapter gives it none.
 */
export const OWN_SETTINGS: readonly (readonly string[])[] = [
  // The engine's file of the bot, at the top of its folder: the engine reads the bot from it, so a
  // change there must not come back as the bot's settings.
  ["bot.json"],
  // Claude Code's project and local settings, loaded from the folder it works in because the
  // adapter passes `project` and `local` among its setting sources (`claude/launch.ts`): rules that
  // allow without asking, hooks that run commands, tool servers, from the bot's next start.
  [".claude", "settings.json"],
  [".claude", "settings.local.json"],
  // Claude Code's project tool servers, which it starts: read from that folder, as the adapter
  // does not pass `strictMcpConfig`.
  [".mcp.json"],
  // The folder of Claude Code's two settings files: moving or replacing it replaces them. What
  // else is in it (the bot's linked skills) is not on the list.
  [".claude"],
];

/** A check of absolute paths against the listed files of the bot in `folder`. */
export function ownSettings(
  folder: string,
  look: Lookups = SYSTEM_LOOKUPS,
): (path: string) => boolean {
  const places = OWN_SETTINGS.map((parts) => systemPath(join(folder, ...parts), look));
  return (path) => {
    const at = systemPath(path, look);
    return places.some((place) => sameEntry(at, place, look));
  };
}

/** `path` read from `cwd`, kept as written (`..`, `.` and links are for `systemPath`). */
export const fromFolder = (cwd: string, path: string): string =>
  isAbsolute(path) ? path : `${cwd}${sep}${path}`;

/** Where a word ends in a command, outside quotes. */
const BREAK = /[\s;|&<>()`]/u;

/** How deep quoted text is read again as a command, as in `sh -c '…'`. */
const QUOTED_DEPTH = 2;

/**
 * The words of a command's text that could name a path: split at spaces and the shell's
 * operators, quotes taken off and escapes applied (each word also as written with its backslashes,
 * for a Windows path), the part after a word's first `=`, and the words of each quoted part read
 * again as a command. Nothing is expanded or understood: a word is only a spelling to look up.
 */
export function commandWords(command: string, depth = 0): string[] {
  const words = new Set<string>();
  const quotedParts: string[] = [];
  let word = "";
  let raw = "";
  let quote: string | null = null;
  let quoted = "";
  const end = () => {
    for (const each of [word, raw]) {
      if (each === "") continue;
      words.add(each);
      const value = each.slice(each.indexOf("=") + 1);
      if (each.includes("=") && value !== "") words.add(value);
    }
    word = "";
    raw = "";
  };
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at] as string;
    const next = command[at + 1];
    if (quote !== null) {
      if (char === quote) {
        quote = null;
        quotedParts.push(quoted);
        quoted = "";
        continue;
      }
      raw += char;
      if (char === "\\" && quote === '"' && next !== undefined && /["\\$`]/u.test(next)) {
        at += 1;
        raw += next;
        word += next;
        quoted += next;
        continue;
      }
      word += char;
      quoted += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === "\\" && next !== undefined) {
      at += 1;
      raw += char + next;
      word += next;
      continue;
    }
    if (BREAK.test(char)) {
      end();
      continue;
    }
    word += char;
    raw += char;
  }
  if (quote !== null) quotedParts.push(quoted);
  end();
  if (depth < QUOTED_DEPTH) {
    for (const part of quotedParts)
      for (const each of commandWords(part, depth + 1)) words.add(each);
  }
  return [...words];
}

/**
 * Whether a command's text names one of the bot's own settings files or its settings folder as a
 * path, each word read from `cwd`, the folder the command runs in. A command that reaches one
 * without naming it is not caught here: it is put to the person as any command is.
 */
export function namesOwnSettings(
  command: string,
  cwd: string,
  folder: string,
  look: Lookups = SYSTEM_LOOKUPS,
): boolean {
  const listed = ownSettings(folder, look);
  return commandWords(command).some((word) => listed(fromFolder(cwd, word)));
}
