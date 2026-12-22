// A bot's own settings files: the files in its folder that decide what it may do without asking.
// In asks-first mode the bot may not change one: both adapters refuse such a write before it would
// be put to the person, who is told nothing, and the bot is told `OWN_SETTINGS_REFUSAL`. A file is
// one of them by where it really is, not by how a path spells it (`systemPath` in `paths.ts`).

import { basename, dirname, isAbsolute, join, normalize, sep } from "node:path";
import { type Lookups, SYSTEM_LOOKUPS, sameEntry, systemPath } from "./paths.ts";

/** What the bot is told when it tries. */
export const OWN_SETTINGS_RULE = "In asks-first mode you can't change your own settings files.";
/** What a refused write or command is answered: the rule, and where a look at one still works. */
export const OWN_SETTINGS_REFUSAL = `${OWN_SETTINGS_RULE} Use your read tool to look at one.`;
export const WORK_SETTINGS_REFUSAL =
  "This computer couldn't rule out a change to its work settings.";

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

/** `path` read from `cwd`, kept as written (`..`, `.` and links are for `systemPath`). */
export function fromFolder(cwd: string, path: string, home?: string): string {
  const at =
    home === undefined ? path : path.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/u, () => home);
  return isAbsolute(at) ? at : `${cwd}${sep}${at}`;
}

/** A command longer than this is not looked into: it is asked about as any command is. */
export const COMMAND_MAX_CHARS = 16_384;

/** The most look-ups one command's check makes; past them it is asked about as any command is. */
export const COMMAND_LOOKUPS = 4_096;

/** What a command's check found: a word naming a listed place, none, or too much to look into. */
export type CommandCheck = "named" | "none" | "unchecked";

/** A name as compared: one Unicode form, one case. */
const folded = (name: string): string => name.normalize("NFC").toLowerCase();

/** Thrown when a command's look-ups run out. */
const SPENT = Symbol("spent");

/**
 * The listed places of one bot's folder, looked up once and checked against paths and commands.
 * The places are looked up again by `refresh`, which each adapter calls at a turn's first check: a
 * command allowed in an earlier turn may have moved a link on the way to one.
 */
export class OwnSettings {
  readonly #folder: string;
  readonly #look: Lookups;
  /** The listed places as `systemPath` gave them, and the bot's folder. */
  #places: readonly string[] = [];
  #home = "";
  /** The file system's ids of the listed places that exist, for a second name of one. */
  #ids = new Set<string>();
  /** The last names of the listed places, folded. */
  readonly #names: ReadonlySet<string>;
  readonly #workNames: ReadonlySet<string>;
  readonly #files: readonly string[];
  readonly #userHome: string | undefined;

  constructor(
    folder: string,
    look: Lookups = SYSTEM_LOOKUPS,
    workFiles: readonly string[] = [],
    userHome?: string,
  ) {
    this.#userHome = userHome;
    this.#folder = folder;
    this.#look = look;
    this.#files = [...OWN_SETTINGS.map((parts) => join(folder, ...parts)), ...workFiles];
    this.#workNames = new Set(workFiles.map((file) => folded(basename(file))));
    this.#names = new Set(this.#files.map((file) => folded(basename(file))));
    this.refresh();
  }

  get folder(): string {
    return this.#folder;
  }

  get working(): boolean {
    return this.#workNames.size > 0;
  }

  refresh(): void {
    this.#home = systemPath(this.#folder, this.#look);
    this.#places = this.#files.map((file) => systemPath(file, this.#look));
    this.#ids = new Set(
      this.#places.flatMap((place) => {
        const entry = this.#look.entry(place);
        return entry === undefined ? [] : [`${entry.dev}:${entry.ino}`];
      }),
    );
  }

  /**
   * Whether `path` from `cwd` reaches a listed place: as resolved (`systemPath`), or as spelled,
   * its `.` and `..` taken from the text, then resolved, as a program that tidies a path first
   * would write it.
   */
  path(given: string, cwd = this.#folder, look: Lookups = this.#look): boolean {
    const path = fromFolder(cwd, given, this.#userHome);
    for (const spelling of new Set([path, normalize(path)])) {
      const at = systemPath(spelling, look);
      if (this.#places.some((place) => sameEntry(at, place, look))) return true;
    }
    return false;
  }

  /**
   * Whether a write granted at `path` would reach a listed place: the path is one, or is the bot's
   * folder or a folder above it.
   */
  covers(path: string): boolean {
    if (this.path(path)) return true;
    const at = systemPath(normalize(path), this.#look);
    for (let up = this.#home; ; up = dirname(up)) {
      if (sameEntry(at, up, this.#look)) return true;
      if (dirname(up) === up) return false;
    }
  }

  /**
   * Whether a command's text names a listed place as a path, each word read from each of `cwds`.
   * Only a word that could be one is looked up whole: its last part is a listed place's last name
   * in any case or Unicode form, or is `.` or `..`, or the entry it names is a link or a second
   * name of a listed file (one look-up). A command over `COMMAND_MAX_CHARS`, or one needing more
   * than `COMMAND_LOOKUPS` look-ups, is not looked into. One that reaches a listed place without
   * naming it is not caught: it is put to the person as any command is.
   */
  command(command: string, cwds: readonly string[]): CommandCheck {
    if (command.length > COMMAND_MAX_CHARS) return "unchecked";
    let used = 0;
    const spend = () => {
      used += 1;
      if (used > COMMAND_LOOKUPS) throw SPENT;
    };
    const look: Lookups = {
      entry: (path) => {
        spend();
        return this.#look.entry(path);
      },
      target: (path) => {
        spend();
        return this.#look.target(path);
      },
    };
    try {
      const words = commandWords(command);
      const folders = new Set(cwds);
      // After a folder change a relative name can no longer be checked from the starting folder.
      const moves = this.working && words.some((word) => /^(?:cd|pushd|popd)$/iu.test(word));
      for (const word of words) {
        if (moves && this.#workNames.has(folded(basename(word)))) return "unchecked";
        for (const cwd of folders) {
          const given = this.working
            ? word.replace(/^\$(?:PWD|\{PWD\})(?=\/|$)/u, () => cwd)
            : word;
          const path = fromFolder(cwd, given, this.#userHome);
          if (this.#named(path, look)) return "named";
          if (
            this.working &&
            /[?*[{]/u.test(basename(word)) &&
            (moves || this.path(dirname(path), cwd, look))
          )
            return "unchecked";
        }
      }
      return "none";
    } catch (error) {
      if (error === SPENT) return "unchecked";
      throw error;
    }
  }

  /** One word's path: looked up whole only when it could be a listed place (see `command`). */
  #named(path: string, look: Lookups): boolean {
    const last = basename(path);
    if (this.#names.has(folded(last)) || last === "." || last === "..")
      return this.path(path, this.#folder, look);
    const entry = look.entry(path);
    if (entry === undefined) return false;
    if (this.#ids.has(`${entry.dev}:${entry.ino}`)) return true;
    return entry.isSymbolicLink() && this.path(path, this.#folder, look);
  }
}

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
