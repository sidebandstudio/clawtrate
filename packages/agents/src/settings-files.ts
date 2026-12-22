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

/** `path` with the user's home in place of its spelling at the start (`~`, `$HOME`). */
const atHome = (path: string, home: string | undefined): string =>
  home === undefined ? path : path.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/u, () => home);

/** `path` read from `cwd`, kept as written (`..`, `.` and links are for `systemPath`). */
export function fromFolder(cwd: string, path: string, home?: string): string {
  const at = atHome(path, home);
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
  readonly #files: readonly string[];
  readonly #userHome: string | undefined;
  readonly #working: boolean;
  /** Each listed place's path as written and as resolved, `/` between its parts, with the place. */
  #spelled: readonly (readonly [string, string])[] = [];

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
    this.#working = workFiles.length > 0;
    this.#names = new Set(this.#files.map((file) => folded(basename(file))));
    this.refresh();
  }

  get folder(): string {
    return this.#folder;
  }

  get working(): boolean {
    return this.#working;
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
    this.#spelled = this.#places.flatMap((place, index) =>
      [this.#files[index]!, place].map((path) => [slashed(path).normalize("NFC"), place] as const),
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
   * Whether a write granted at `path`, read from the bot's folder, would reach a listed place: the
   * path is one, or is the bot's folder or a folder above it.
   */
  covers(path: string): boolean {
    if (this.path(path)) return true;
    const at = systemPath(normalize(fromFolder(this.#folder, path, this.#userHome)), this.#look);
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
   * naming it is not caught: it is put to the person as any command is. A working computer's check
   * reads more of each word (`#reaches`).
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
      if (this.#working) return this.#workCommand(command, cwds, look);
      for (const word of commandWords(command)) {
        for (const cwd of new Set(cwds)) {
          if (this.#named(fromFolder(cwd, word, this.#userHome), look)) return "named";
        }
      }
      return "none";
    } catch (error) {
      if (error === SPENT) return "unchecked";
      throw error;
    }
  }

  /**
   * A working computer's check of a command: each word read from each folder the command may run
   * in, the starting ones and each a word like `cd`, `env -C` or `--chdir` names. A folder named by
   * `..`, `-`, a variable or a pattern could be any folder, and so could the folder of a name
   * with `..` once the command changes folder: such a name is matched by its end alone.
   */
  #workCommand(command: string, cwds: readonly string[], look: Lookups): CommandCheck {
    const words = shellWords(command);
    const folders = new Set(cwds);
    let anywhere = false;
    let moves = false;
    for (const [at, [first = ""]] of words.entries()) {
      let targets: readonly string[] | undefined;
      if (/^(?:cd|chdir|pushd|sl|set-location|push-location)$/iu.test(first)) {
        // With nothing after it, `cd` goes to the user's home.
        if (this.#userHome !== undefined) folders.add(this.#userHome);
        let next = at + 1;
        while (/^-./u.test(words[next]?.[0] ?? "")) next += 1;
        targets = words[next];
      } else if (/^(?:-C|--chdir|--directory)$/u.test(first)) targets = words[at + 1];
      else if (/^--(?:chdir|directory)=/u.test(first))
        targets = [first.slice(first.indexOf("=") + 1)];
      else continue;
      moves = true;
      for (const target of targets ?? []) {
        const unknown =
          target === "-" ||
          /(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(target) ||
          /[*?[{]/u.test(target) ||
          FILLED.test(atHome(target, this.#userHome));
        if (unknown || folders.size >= MOST_FOLDERS) anywhere = true;
        else
          for (const folder of [...folders])
            folders.add(fromFolder(folder, target, this.#userHome));
      }
    }
    for (const spellings of words) {
      // Windows takes `\` between a path's parts, as it takes `/`.
      for (const spelling of new Set(spellings.flatMap((each) => [each, slashed(each)]))) {
        for (const word of braces(spelling)) {
          const climbs = moves && /(?:^|\/)\.\.(?:\/|$)/u.test(slashed(word));
          const found = this.#reaches(word, folders, anywhere || climbs, look);
          if (found !== "none") return found;
        }
      }
    }
    return "none";
  }

  /**
   * Whether one word of a working computer's command could reach a listed place, from any of
   * `folders`, or from `anywhere` for a relative one. A plain word is looked up (`#named`). A
   * pattern can match only a place that exists, and only as the shell matches. A variable could
   * hold any text: a word with one reaches a listed place when the folder written before it is one,
   * or when the text after it ends one's path. A bare variable is read where it is set.
   */
  #reaches(
    word: string,
    folders: ReadonlySet<string>,
    anywhere: boolean,
    look: Lookups,
  ): CommandCheck {
    const spelled = atHome(word, this.#userHome);
    const filled = [...spelled.matchAll(new RegExp(FILLED, "gu"))];
    if (filled.length > 0) {
      const before = spelled.slice(0, filled[0]!.index);
      const folder = before.slice(0, Math.max(before.lastIndexOf("/"), 0));
      const found = folder === "" ? "none" : this.#reaches(folder, folders, anywhere, look);
      if (found !== "none") return found;
      const last = filled.at(-1)!;
      const tail = spelled.slice(last.index + last[0].length).replace(/^(?:\/\.\.?(?=\/|$))+/u, "");
      return /[^/.]/u.test(tail) &&
        this.#matches(`.*${patternSource(tail)}`, /[*?[]/u.test(tail) ? look : undefined)
        ? "unchecked"
        : "none";
    }
    for (const folder of folders) {
      const path = fromFolder(folder, word, this.#userHome);
      const parts = slashed(normalize(path)).split("/");
      const wild = parts.findIndex((part) => /[*?[]/u.test(part));
      if (wild === -1) {
        if (this.#named(path, look)) return "named";
        continue;
      }
      const above = slashed(systemPath(parts.slice(0, wild).join("/") || "/", look));
      const source =
        escaped(above.replace(/\/$/u, "")) + patternSource(`/${parts.slice(wild).join("/")}`);
      if (this.#matches(source, look)) return "unchecked";
    }
    if (!anywhere || isAbsolute(spelled)) return "none";
    const rest = slashed(normalize(spelled)).replace(/^(?:\.\.?\/)+/u, "");
    // `.` and `..` name a folder, never one of the files.
    if (/^\.{0,2}$/u.test(rest)) return "none";
    return this.#matches(`.*${patternSource(`/${rest}`)}`, /[*?[]/u.test(rest) ? look : undefined)
      ? "unchecked"
      : "none";
  }

  /**
   * Whether the pattern `source` matches a listed place's path; with `look`, one that exists now,
   * as a wildcard matches only a name that exists.
   */
  #matches(source: string, look?: Lookups): boolean {
    let pattern: RegExp;
    try {
      pattern = new RegExp(`^${source.normalize("NFC")}$`, "iu");
    } catch {
      return true;
    }
    return this.#spelled.some(
      ([path, place]) =>
        pattern.test(path) && (look === undefined || look.entry(place) !== undefined),
    );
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
export const commandWords = (command: string): string[] => [...new Set(shellWords(command).flat())];

/** The words of `commandWords` in order, each with its spellings, then each quoted part's. */
function shellWords(command: string, depth = 0): string[][] {
  const words: string[][] = [];
  const quotedParts: string[] = [];
  let word = "";
  let raw = "";
  let quote: string | null = null;
  let quoted = "";
  const end = () => {
    const spellings = new Set<string>();
    for (const each of [word, raw]) {
      if (each === "") continue;
      spellings.add(each);
      const value = each.slice(each.indexOf("=") + 1);
      if (each.includes("=") && value !== "") spellings.add(value);
    }
    if (spellings.size > 0) words.push([...spellings]);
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
    for (const part of quotedParts) words.push(...shellWords(part, depth + 1));
  }
  return words;
}

/** The most folders a working computer's command is read from before it could be in any. */
const MOST_FOLDERS = 32;

/**
 * What the shell fills in as a command runs: a variable, a command's output, Windows' `%NAME%`,
 * and a leading `~` when the user's home isn't known.
 */
const FILLED = /^~(?=\/|$)|\$(?:\{[^}]*\}|\([^)]*\)|env:\w+|\w+|[!#$*?@-])|`[^`]*`|%\w+%/u;

const slashed = (path: string): string => path.replaceAll("\\", "/");

const escaped = (text: string): string => text.replace(/[$()*+.?[\\\]^{|}]/gu, "\\$&");

/** The most `*` a pattern is matched by; one with more is taken to match anything. */
const MOST_STARS = 3;

/**
 * A shell pattern as a regular expression's source: `*`, `?` and `[…]` match within one name,
 * never its leading `.`, and `**\/` any folders between. Each `*` a regular expression backtracks
 * over multiplies its cost, so past `MOST_STARS` it is not tried.
 */
function patternSource(text: string): string {
  let source = "";
  let stars = 0;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] as string;
    const close = char === "[" ? text.indexOf("]", at + 2) : -1;
    if (char === "*" && text.startsWith("**/", at)) {
      source += "(?:[^/]*/)*";
      stars += 1;
      at += 2;
      continue;
    }
    if (char !== "*" && char !== "?" && close === -1) {
      source += escaped(char);
      continue;
    }
    if (text[at - 1] === "/") source += "(?!\\.)";
    if (char === "*") {
      source += "[^/]*";
      stars += 1;
      while (text[at + 1] === "*") at += 1;
    } else if (char === "?") source += "[^/]";
    else {
      const inside = text.slice(at + 1, close).replace(/^!/u, "^");
      source += `[${inside.replace(/[[\\\]]/gu, "\\$&")}]`;
      at = close;
    }
  }
  return stars > MOST_STARS ? ".*" : source;
}

/** At most this many spellings a word's braces give; past them a group is read as `*`. */
const MOST_BRACED = 64;

/** A word with each brace group (`{a,b}`, `{1..9}`) spelled out, as the shell does first. */
function braces(word: string, most = MOST_BRACED): string[] {
  const group = /\{([^{}]*(?:,|\.\.)[^{}]*)\}/u.exec(word);
  if (group === null) return [word];
  const [whole, inside = ""] = group;
  const options = inside.includes(",") ? inside.split(",") : ["*"];
  if (options.length > most) return braces(word.replace(whole, "*"), most);
  return options.flatMap((option) =>
    braces(
      word.replace(whole, () => option),
      Math.floor(most / options.length),
    ),
  );
}
