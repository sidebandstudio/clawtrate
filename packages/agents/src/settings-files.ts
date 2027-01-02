// A bot's own settings files: the files in its folder that decide what it may do without asking.
// In asks-first mode the bot may not change one: both adapters refuse such a write before it would
// be put to the person, who is told nothing, and the bot is told `OWN_SETTINGS_REFUSAL`. A file is
// one of them by where it really is, not by how a path spells it (`systemPath` in `paths.ts`).

import { basename, dirname, isAbsolute, join, normalize, parse, sep } from "node:path";
import { readingsOf, sharesIn } from "./other-computers.ts";
import {
  type Lookups,
  type Near,
  near,
  pathReadings,
  remembered,
  SYSTEM_LOOKUPS,
  sameEntry,
  systemPath,
  windowsReadings,
} from "./paths.ts";
import { lookedAtThere, type Reach } from "./there.ts";

/** What the bot is told when it tries. */
export const OWN_SETTINGS_RULE = "In asks-first mode you can't change your own settings files.";
/** What a refused write or command is answered: the rule, and where a look at one still works. */
export const OWN_SETTINGS_REFUSAL = `${OWN_SETTINGS_RULE} Use your read tool to look at one.`;
/** The same where a path is on another computer, and that one didn't answer in time. */
export const SETTINGS_UNKNOWN =
  "The other computer didn't answer in time, so this couldn't be checked for a change to your own settings files. Try it again once that computer answers.";
export const WORK_SETTINGS_REFUSAL =
  "This computer couldn't rule out a change to its work settings.";

/**
 * Each kind, by its place in the bot's folder. One that does not exist yet is listed too: making
 * it is the case. The bot's instructions, soul, memory, skills and commands are its own content,
 * not on the list. Codex's settings are a whole folder (`OWN_SETTINGS_FOLDERS`).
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

/** How a command names the user's home at a path's start, on Windows by its shells' names too. */
const HOME =
  sep === "\\"
    ? /^(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|\$env:USERPROFILE)(?=[\\/]|$)/iu
    : /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/u;

/** `path` with the user's home in place of its name at the start. */
const atHome = (path: string, home: string | undefined): string =>
  home === undefined ? path : path.replace(HOME, () => home);

/**
 * Folders listed whole, by their place in the bot's folder: the folder itself, and everything in
 * it at any depth, whatever it is called, made or not yet.
 */
export const OWN_SETTINGS_FOLDERS: readonly (readonly string[])[] = [
  // Codex's project folder, which Codex loads from a folder it trusts: its `config.toml`, hooks
  // and rules. Nothing in it is the bot's own content: a Codex bot's skills are in
  // `.agents/skills`.
  [".codex"],
];

/**
 * What the agents' programs load from the folder they work in, so what decides how a bot works
 * there: the engine looks at each to say who changed it. Whole folders, as a program may load more
 * from its own tomorrow. From each program's documentation, and here by how the adapters start it:
 *
 * - Claude Code: `CLAUDE.md`, `CLAUDE.local.md` and what they pull in with `@`, `.mcp.json`, and
 *   `.claude/`, its settings, hooks, rules, agents, commands, output styles, workflows and skills.
 * - Codex: `AGENTS.override.md` or `AGENTS.md`, `.agents/` with its skills, and `.codex/`.
 * - Kiro: `AGENTS.md` and `.kiro/`, its steering, settings, hooks, agents and skills.
 * - GitHub Copilot: `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.mcp.json`, `.github/` with its
 *   instructions, settings, hooks, agents, skills and tool servers, and parts of `.claude/` and
 *   `.agents/`.
 * - Antigravity: `AGENTS.md`, `GEMINI.md` and `.agents/` with its rules, skills, agents, plugins,
 *   hooks, tool servers (`mcp_config.json`) and the lists that load more from elsewhere, the same
 *   in `.agent/`, `_agents/` and `_agent/`, and `.gemini/config.json`, which can name a folder of
 *   the person's to load more from.
 * - OpenCode: nothing, as it is started with its folder's setup off (`OPENCODE_NO_FOLDER_SETUP`).
 * - pi: nothing but where it keeps its conversations (`sessionDir` in `.pi/settings.json`), as its
 *   adapter starts it with its folder's own settings off (`--no-approve`) and reading no
 *   `AGENTS.md` (`--no-context-files`). A pi started otherwise also loads `AGENTS.override.md`,
 *   `AGENTS.md` and `CLAUDE.md`, `.pi/`, its settings, tool servers,
 *   extensions, skills, prompts and system prompt, and `.agents/skills`, so they are listed too.
 */
export const LOADED_FILES: readonly string[] = [
  "AGENTS.md",
  "AGENTS.override.md",
  "CLAUDE.md",
  "CLAUDE.local.md",
  "GEMINI.md",
  ".mcp.json",
];
export const LOADED_FOLDERS: readonly string[] = [
  ".claude",
  ".codex",
  ".agents",
  ".kiro",
  ".github",
  ".pi",
  ".agent",
  "_agents",
  "_agent",
  ".gemini",
];
/** The instructions a program also reads from a folder further down once it works on a file there. */
export const LOADED_BELOW: readonly string[] = ["AGENTS.md", "CLAUDE.md", "CLAUDE.local.md"];

/**
 * Settings, hooks, tool servers and plugins in those folders, the lists that load plugins and
 * workflows from elsewhere, the commands Codex's rules allow, and pi's extensions, which run as part
 * of pi.
 */
const LOADED_SETTINGS =
  /^\.mcp\.json$|^[._][^/]+\/(?:.*\/)?(?:settings(?:\.local)?\.json|config\.toml|mcp\.json|mcp_config\.json|hooks\.json|plugins\.json|workflows\.json)$|^[._][^/]+\/hooks\/|^[._]agents?\/plugins\/|^\.codex\/rules\/|^\.kiro\/settings\/|^\.github\/copilot\/|^\.gemini\/config\.json$|^\.pi\/extensions\//i;
const LOADED_SKILL = /^[._][^/]+\/skills\/([^/]+)(?:\/|$)/;

/**
 * What a path in one of those places holds: what the bot may do without asking, one skill, or its
 * instructions, which anything not told apart counts as. None for a path anywhere else.
 */
export function loadedAs(
  path: string,
): { what: "allowed" | "instructions" | "memory" } | { what: "skill"; name: string } | undefined {
  if (!LOADED_FILES.includes(path) && !LOADED_FOLDERS.includes(path.split("/")[0]!))
    return undefined;
  const skill = LOADED_SKILL.exec(path)?.[1];
  if (skill !== undefined) return { what: "skill", name: skill };
  if (LOADED_SETTINGS.test(path)) return { what: "allowed" };
  // What Claude Code's own agents remember, which they write as they work.
  if (/^\.claude\/agent-memory(?:-local)?\//.test(path)) return { what: "memory" };
  return { what: "instructions" };
}

/**
 * What a program writes in those folders by itself while it works, and doesn't load: the checkouts
 * Claude Code makes for its worktrees, by its documentation, and the lock its scheduler takes.
 */
export const writtenByProgram = (path: string): boolean =>
  path === ".claude/worktrees" || path === ".claude/scheduled_tasks.lock";

/**
 * What a settings file has a program run: the text beside such a name, in JSON or TOML. Every value
 * found is taken, ended or not, so no part of the text is gone through twice.
 */
const RUN_BY_SETTINGS =
  /\b(?:command|args|bash|powershell|notify|script|\w+Helper)["']?\s*[:=]\s*("(?:[^"\\]|\\.){0,2000}|'[^']{0,2000}|\[[^\]]{0,2000})/g;
/** The folder the program works in, as a command names it, up to the next part of the path. */
const WORK_FOLDER = /\$\{?(?:CLAUDE_PROJECT_DIR|PWD)\}?(?:\\?["'])?\//g;

/** The words of what a settings file's text has a program run, any of which may name a script. */
export function* wordsRun(text: string): Generator<string> {
  for (const [, value] of text.matchAll(RUN_BY_SETTINGS))
    for (const word of value!.replace(WORK_FOLDER, "./").split(/[\s"'`=,;:()[\]{}|&<>\\]+/))
      if (word !== "") yield word;
}

/**
 * Antigravity's hooks, in its own folders and their plugins: it runs a command they name from the
 * folder of that `hooks.json` (antigravity.google/docs/hooks).
 */
const HOOKS_IN_OWN_FOLDER = /^[._]agents?\/(?:.*\/)?hooks\.json$/i;

/**
 * The folder, in the bot's, from which the program that loads the settings file at `path` runs
 * what it names: that file's own folder for one that says so, the bot's folder ("") for the rest.
 */
export const runsFrom = (path: string): string =>
  HOOKS_IN_OWN_FOLDER.test(path) ? path.slice(0, path.lastIndexOf("/")) : "";

/** `path` read from `cwd`, kept as written (`..`, `.` and links are for `systemPath`). */
export function fromFolder(cwd: string, path: string, home?: string): string {
  const at = atHome(path, home);
  return isAbsolute(at) ? at : `${cwd}${sep}${at}`;
}

/**
 * A command longer than this is not looked into: it is asked about as any command is, and refused
 * for a bot with rules that doesn't ask.
 */
export const COMMAND_MAX_CHARS = 16_384;

/** The most look-ups one command's check makes; past them it is one too long to look into. */
export const COMMAND_LOOKUPS = 4_096;
/**
 * The same for a bot that doesn't ask, which is refused what is past it. A command that writes an
 * ordinary file of 12 KB takes up to 6,200, each word read from two folders, and up to 19,500 on
 * Windows, where a word can be read in more ways. The slowest command known takes about 0.09 ms a
 * look-up there, nearly two seconds in all: more would hold the engine up.
 */
export const COMMAND_LOOKUPS_UNASKED = sep === "\\" ? 20_480 : 8_192;

/**
 * How much longer than the bot's own folder a path may be to be followed part by part: each part
 * costs look-ups. Linux opens no path past 4,096 characters and a Mac none past 1,024. Windows opens
 * longer ones than 512, but no ordinary spelling is that long, and a command full of them would hold
 * the engine up.
 */
const PATH_MAX_CHARS = sep === "\\" ? 512 : process.platform === "darwin" ? 1_024 : 4_096;

/** What a command's check found: a word naming a listed place, none, or too much to look into. */
export type CommandCheck = "named" | "none" | "unchecked";

/**
 * One thing a bot would do that could reach its settings files, read from each of `cwds`. `grant`:
 * whatever is in the path as well.
 */
export type Reaching = (
  | { readonly path: string; readonly grant?: true }
  | { readonly command: string }
) & {
  readonly cwds: readonly string[];
};

/** A name as compared: one Unicode form, one case. */
const folded = (name: string): string => name.normalize("NFC").toLowerCase();

/** The look-ups of a check that may take a place on another computer for a listed one by its name. */
type Looks = Lookups & { readonly byName?: (path: string) => boolean };

/** What the check finds of a call, and the `other` computers it would reach, by name. */
export interface Reached {
  readonly found: CommandCheck;
  /** "" for a place with no computer's name. */
  readonly other: readonly string[];
  /** Those of `other` that a path or a link leads to; the rest are read out of a command's text. */
  readonly sure: readonly string[];
}

/** The folders of the agents' settings: what a command names below one there is looked at. */
const SETTINGS_FOLDERS: readonly string[] = [".claude", ".codex"];

/** The names of a path's parts after its root, as Windows compares them. */
const namesOf = (path: string): string[] =>
  slashed(path)
    .split("/")
    .filter(Boolean)
    .map((part) => folded(part.replace(/:.*$/su, "").replace(/[. ]+$/u, "") || part));

/** Whether `part` is `name`, or may be the short name Windows gives it (`SETTIN~1.JSO`). */
const isNameOf = (part: string, name: string): boolean =>
  part === name ||
  (/^[^~.]{1,6}~\d+(?:\.[^.]{0,3})?$/u.test(part) &&
    name.replace(/^\.+/u, "").startsWith(part.replace(/~.*$/su, "").slice(0, 2)));

/** Thrown when a command's look-ups run out. */
const SPENT = Symbol("spent");

/** The parts of the absolute `path` after its root. */
const partsOf = (path: string): string[] =>
  path.slice(parse(path).root.length).split(sep).filter(Boolean);

/**
 * Whether the absolute `path` is `folder` or in it: its first parts, as many as the folder has, are
 * the folder (`sameEntry`). Both are spelled alike: as `systemPath` gave them, or both as written.
 */
function within(path: string, folder: string, look: Lookups): boolean {
  const depth = partsOf(folder).length;
  const parts = partsOf(path);
  if (parts.length < depth) return false;
  return sameEntry(join(parse(path).root, ...parts.slice(0, depth)), folder, look);
}

/**
 * `path` spelled from `place`'s own start: where it, or a folder above it, is by the file system's
 * id the nearest entry at or above `place` that exists, what is below that is kept and what leads
 * to it is written as in `place`. Any other path is given back as it is.
 */
function spelledAs(path: string, place: string, look: Lookups): string {
  let known = place;
  let there = look.entry(known);
  while (there === undefined && dirname(known) !== known) {
    known = dirname(known);
    there = look.entry(known);
  }
  if (there === undefined) return path;
  for (let up = path; ; up = dirname(up)) {
    const here = look.entry(up);
    if (here !== undefined && here.dev === there.dev && here.ino === there.ino)
      return join(known, path.slice(up.length));
    if (dirname(up) === up) return path;
  }
}

/** A listed folder's place: as `systemPath` gave it, and as written from the bot's folder. */
interface Whole {
  readonly place: string;
  readonly written: string;
}

/** `look`, with `SPENT` thrown at the look-up past the `most` that may be made. */
function bounded(look: Lookups, most: number): Lookups {
  let used = 0;
  const spend = () => {
    used += 1;
    if (used > most) throw SPENT;
  };
  return {
    ...look,
    entry: (path) => {
      spend();
      return look.entry(path);
    },
    target: (path) => {
      spend();
      return look.target(path);
    },
  };
}

/**
 * The listed places of one bot's folder, looked up once and checked against paths and commands.
 * The places are looked up again by `refresh`, which each adapter calls at a turn's first check: a
 * command allowed in an earlier turn may have moved a link on the way to one. Nothing on another
 * computer than the folder's is looked at (`near`), but by `checkThere`.
 */
export class OwnSettings {
  readonly #folder: string;
  readonly #look: Lookups;
  /** The folders listed whole. */
  readonly #wholeParts: readonly (readonly string[])[];
  /** The listed places as `systemPath` gave them, and the bot's folder. */
  #places: readonly string[] = [];
  /** The folders listed whole, each as resolved and as written. */
  #wholes: readonly Whole[] = [];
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
  /** The last command read for other computers: a call is checked in the hook and before its card. */
  #read: { command: string; shares: string[]; words: string[] } | undefined;

  /**
   * `folders`, the folders listed whole: `OWN_SETTINGS_FOLDERS`, or none for a check that keeps
   * to the listed files.
   */
  constructor(
    folder: string,
    look: Lookups = SYSTEM_LOOKUPS,
    workFiles: readonly string[] = [],
    userHome?: string,
    folders: readonly (readonly string[])[] = OWN_SETTINGS_FOLDERS,
  ) {
    this.#userHome = userHome;
    this.#folder = folder;
    this.#look = look;
    this.#wholeParts = folders;
    this.#files = [...OWN_SETTINGS.map((parts) => join(folder, ...parts)), ...workFiles];
    this.#working = workFiles.length > 0;
    this.#names = new Set([
      ...this.#files.map((file) => folded(basename(file))),
      ...folders.map((parts) => folded(parts.at(-1) as string)),
    ]);
    this.refresh();
  }

  get folder(): string {
    return this.#folder;
  }

  get working(): boolean {
    return this.#working;
  }

  /** The look-ups of one check, `far` those on other computers. */
  #near(look: Lookups = this.#look, far?: Lookups): Near {
    return near(this.#folder, look, far);
  }

  refresh(): void {
    const look = this.#near();
    this.#home = systemPath(this.#folder, look);
    this.#places = this.#files.map((file) => systemPath(file, look));
    this.#wholes = this.#wholeParts.map((parts) => {
      const written = join(this.#folder, ...parts);
      return { place: systemPath(written, look), written };
    });
    this.#ids = new Set(
      [...this.#places, ...this.#wholes.map(({ place }) => place)].flatMap((place) => {
        const entry = look.entry(place);
        return entry === undefined ? [] : [`${entry.dev}:${entry.ino}`];
      }),
    );
    this.#spelled = this.#places.flatMap((place, index) =>
      [this.#files[index]!, place].map((path) => [slashed(path).normalize("NFC"), place] as const),
    );
  }

  /**
   * Whether `path` from `cwd` reaches a listed place, or is a folder listed whole or in one: as
   * resolved (`systemPath`), or as spelled, its `.` and `..` taken from the text, then resolved, as
   * a program that tidies a path first would write it. In a folder listed whole also as spelled
   * alone, links not followed, so a link in it to a file elsewhere is in it too. A folder on the
   * way counts by the file system's id as well as by name (`spelledAs`). On Windows it holds for
   * every place the path can mean there (`pathReadings`). One that starts with a name of the user's
   * home (`~`) is read there and as written. A reading over `PATH_MAX_CHARS` is left out.
   */
  path(given: string, cwd = this.#folder, look: Looks = this.#near()): boolean {
    const longest = Math.max(this.#folder.length, this.#home.length) + PATH_MAX_CHARS;
    const readings = this.#homed(given)
      .flatMap((path) => pathReadings(path, cwd))
      .filter((reading) => reading.length <= longest);
    for (const reading of readings) {
      const at = systemPath(reading, look);
      if (look.byName?.(at) === true) return true;
      if (this.#places.some((place) => sameEntry(spelledAs(at, place, look), place, look)))
        return true;
      if (this.#wholes.some(({ place }) => within(spelledAs(at, place, look), place, look)))
        return true;
    }
    const tidied = readings.filter((reading) => normalize(reading) === reading);
    return this.#wholes.some(({ written }) =>
      tidied.some((reading) => within(spelledAs(reading, written, look), written, look)),
    );
  }

  /**
   * Whether a write granted at `path`, read from the bot's folder, would reach a listed place: the
   * path is one, or is the bot's folder or a folder above it.
   */
  covers(path: string, look: Looks = this.#near()): boolean {
    if (this.path(path, this.#folder, look)) return true;
    const ats = [
      normalize(fromFolder(this.#folder, path, this.#userHome)),
      ...windowsReadings(atHome(path, this.#userHome), this.#folder),
    ].map((reading) => systemPath(reading, look));
    for (let up = this.#home; ; up = dirname(up)) {
      if (ats.some((at) => sameEntry(at, up, look))) return true;
      if (dirname(up) === up) return false;
    }
  }

  /**
   * Whether a command's text names a listed place as a path, each word read from each of `cwds`.
   * Only a word that could be one is looked up whole: its last part is a listed place's last name
   * in any case or Unicode form, or is `.` or `..`, or the entry it names is a link or a second
   * name of a listed file (one look-up). With folders listed whole, also a word of more than one
   * part, and every word read from a folder listed whole or in one, as any name may be in it. Each
   * path is looked at once in a command, so a word costs about as many look-ups as it has parts. A
   * command over `COMMAND_MAX_CHARS`, or one needing more than `COMMAND_LOOKUPS` look-ups, is not
   * looked into; for a bot that doesn't ask the bound is `COMMAND_LOOKUPS_UNASKED`. One that
   * reaches a listed place without naming it is not caught: it is put to the person as any command
   * is, or runs for a bot that doesn't ask. A working computer's check reads more of each word
   * (`#reaches`).
   */
  command(command: string, cwds: readonly string[], look: Looks = this.#nearIn()): CommandCheck {
    if (command.length > COMMAND_MAX_CHARS) return "unchecked";
    try {
      if (this.#working) return this.#workCommand(command, cwds, look);
      const folders = new Set(cwds);
      const inWhole = this.#inWhole(folders, look);
      for (const word of commandWords(command)) {
        for (const cwd of folders) {
          if (this.#wordNames(word, cwd, inWhole, look)) return "named";
        }
      }
      return "none";
    } catch (error) {
      if (error === SPENT) return "unchecked";
      throw error;
    }
  }

  /** The look-ups of one command's check, no more than it may make on this computer. */
  #nearIn(look: Lookups = this.#look, far?: Lookups): Near {
    const most = this.#wholes.length === 0 ? COMMAND_LOOKUPS_UNASKED : COMMAND_LOOKUPS;
    return this.#near(bounded(look, most), far);
  }

  /**
   * What the check finds of a path to write or a command, and the other computers it would reach.
   * Nothing there is looked at.
   */
  check(what: Reaching): Reached {
    if ("path" in what) {
      const look = this.#near();
      const other = what.cwds
        .flatMap((cwd) => this.#homed(what.path).map((path) => pathReadings(path, cwd)))
        .flatMap(look.others);
      const names = [...new Set(other)];
      return { found: this.#found(what, look), other: names, sure: names };
    }
    const look = this.#nearIn();
    const found = this.#found(what, look);
    // One too long to look into is asked about, or refused, as it is.
    if (!WINDOWS || what.command.length > COMMAND_MAX_CHARS) return { found, other: [], sure: [] };
    const { other, leads } = this.#near();
    if (this.#read?.command !== what.command) {
      const texts = readingsOf(what.command);
      this.#read = {
        command: what.command,
        shares: texts.flatMap((text) => sharesIn(commandWords(text, "kept"))),
        words: texts.flatMap((text) => commandWords(text)),
      };
    }
    const words = [
      ...this.#read.shares,
      // However its slashes are written, one that ends as a listed place does is a path.
      ...this.#read.words
        .filter((word) => this.#endsListed(namesOf(word).slice(2)))
        .flatMap((word) => pathReadings(word, this.#folder)),
    ];
    const links = what.cwds.flatMap((cwd) => leads(cwd) ?? []);
    const sure = [...new Set([...links, ...look.met])];
    const named = words.flatMap((word) => other(word) ?? []);
    return { found, other: [...new Set([...sure, ...named])], sure };
  }

  /** Whether the path with these `names` ends in a listed place's, or in a short one of it. */
  #endsListed(names: readonly string[]): boolean {
    const last = names.at(-1);
    return last !== undefined && [...this.#names].some((name) => isNameOf(last, name));
  }

  /**
   * Whether the whole path with these `names` ends as a listed file's does: one of `.claude`'s only
   * in a folder of that name, as many a program has a `settings.json`.
   */
  #endsAsListed(names: readonly string[]): boolean {
    const [last = "", above = ""] = names.toReversed();
    return this.#files.some((file) => {
      const [folder, name] = namesOf(file).slice(-2);
      return isNameOf(last, name!) && (folder !== ".claude" || isNameOf(above, folder));
    });
  }

  /**
   * Whether a call that asks nobody names a listed place on another computer: by how its path ends,
   * as nothing there is looked at.
   */
  namesThere(what: Reaching): boolean {
    const look = "path" in what ? this.#near() : this.#nearIn();
    const byName = (path: string) =>
      look.other(path) !== undefined && this.#endsAsListed(namesOf(path).slice(1));
    return this.#found(what, { ...look, byName }) !== "none";
  }

  /**
   * The places on other computers that a command names and that may be listed ones: their last name
   * is one's, or they are below a folder of settings.
   */
  #mayBeListed({ command, cwds }: Extract<Reaching, { command: string }>, here: Lookups): string[] {
    const isListed = (path: string) => {
      const names = namesOf(path);
      return (
        this.#endsListed(names) ||
        names.some((part) => SETTINGS_FOLDERS.some((name) => isNameOf(part, name)))
      );
    };
    const look = this.#nearIn(here);
    this.#found({ command, cwds }, look);
    const linked = look.met.size > 0;
    const listed = new Set<string>();
    try {
      for (const cwd of cwds) {
        const all = look.leads(cwd) !== undefined && isListed(cwd);
        for (const word of commandWords(command)) {
          if (!all && !linked && !isListed(word)) continue;
          for (const path of this.#homed(word).flatMap((each) => pathReadings(each, cwd))) {
            const at = look.other(path) === undefined ? systemPath(path, look) : path;
            if (look.other(at) !== undefined && (isListed(at) || isListed(word))) listed.add(at);
          }
        }
      }
    } catch (error) {
      if (error !== SPENT) throw error;
    }
    return [...listed];
  }

  #found(what: Reaching, look: Looks): CommandCheck {
    if ("command" in what) return this.command(what.command, what.cwds, look);
    const reaches = (cwd: string) =>
      what.grant ? this.covers(fromFolder(cwd, what.path), look) : this.path(what.path, cwd, look);
    return what.cwds.some(reaches) ? "named" : "none";
  }

  /**
   * What the check finds with the computers named in `other` looked at too, as the person's yes to
   * the call allows; "silent" when one of them didn't answer in time. Of a command only a place that
   * may be a listed one by its name (`#mayBeListed`): any other word may be no path at all, and the
   * yes is enough for it.
   */
  async checkThere(
    what: Reaching,
    other: readonly string[],
    reach?: Reach,
  ): Promise<CommandCheck | "silent"> {
    const here = remembered(this.#look);
    const { other: named } = this.#near();
    const listed = "path" in what ? [] : this.#mayBeListed(what, here);
    if ("command" in what && listed.length === 0) return "none";
    return lookedAtThere(
      (far) => {
        const look = this.#near(here, far);
        if ("path" in what) return this.#found(what, look);
        return listed.some((path) => this.path(path, this.#folder, look)) ? "named" : "none";
      },
      (path) => other.find((name) => name === (named(path) ?? "")),
      reach,
    );
  }

  /**
   * A working computer's check of a command: each word read from each folder the command may run
   * in, the starting ones and each a word like `cd`, `env -C` or `--chdir` names. A folder named by
   * `..`, `-`, a variable or a pattern could be any folder, and so could the folder of a name
   * with `..` once the command changes folder: such a name is matched by its end alone.
   */
  #workCommand(command: string, cwds: readonly string[], look: Looks): CommandCheck {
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
    const inWhole = this.#inWhole(folders, look);
    for (const spellings of words) {
      // Windows takes `\` between a path's parts, as it takes `/`.
      for (const spelling of new Set(spellings.flatMap((each) => [each, slashed(each)]))) {
        for (const word of braces(spelling)) {
          // `$PWD` is the folder the command is in; once that could be any, it is any text too.
          const placed = PWD.test(word)
            ? [...folders].map((at) => word.replace(PWD, () => at))
            : [];
          for (const each of placed.length === 0 || anywhere ? [word, ...placed] : placed) {
            const climbs = moves && /(?:^|\/)\.\.(?:\/|$)/u.test(slashed(each));
            const found = this.#reaches(each, folders, inWhole, anywhere || climbs, look);
            if (found !== "none") return found;
          }
        }
      }
    }
    return "none";
  }

  /**
   * Whether one word of a working computer's command could reach a listed place, from any of
   * `folders`, or from `anywhere` for a relative one. A plain word is looked up (`#wordNames`). A
   * pattern can match only a place that exists, and only as the shell matches. A variable could
   * hold any text: a word with one reaches a listed place when the folder written before it is one,
   * or when the text after it ends one's path. A bare variable is read where it is set.
   */
  #reaches(
    word: string,
    folders: ReadonlySet<string>,
    inWhole: ReadonlySet<string>,
    anywhere: boolean,
    look: Looks,
  ): CommandCheck {
    const spelled = atHome(word, this.#userHome);
    const filled = [...spelled.matchAll(new RegExp(FILLED, "gu"))];
    if (filled.length > 0) {
      const before = spelled.slice(0, filled[0]!.index);
      const folder = before.slice(0, Math.max(before.lastIndexOf("/"), 0));
      const found =
        folder === "" ? "none" : this.#reaches(folder, folders, inWhole, anywhere, look);
      if (found !== "none") return found;
      const last = filled.at(-1)!;
      const tail = spelled
        .slice(last.index + last[0].length)
        .replace(/^.*\/\.\.(?=\/|$)/u, "")
        .replace(/^(?:\/\.(?=\/|$))+/u, "");
      return /[^/.]/u.test(tail) &&
        this.#matches(`.*${patternSource(tail)}`, /[*?[]/u.test(tail) ? look : undefined)
        ? "unchecked"
        : "none";
    }
    for (const folder of folders) {
      if (this.#wordNames(word, folder, inWhole, look)) return "named";
      const parts = slashed(normalize(fromFolder(folder, word, this.#userHome))).split("/");
      const wild = parts.findIndex((part) => /[*?[]/u.test(part));
      if (wild === -1) continue;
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

  /**
   * Whether `word` read from `cwd` names a listed place. A word of more than one part, or one read
   * in a folder listed whole, is checked whole, as any name may be in such a folder.
   */
  #wordNames(word: string, cwd: string, inWhole: ReadonlySet<string>, look: Looks): boolean {
    if ((this.#wholes.length > 0 && PARTED.test(word)) || inWhole.has(cwd))
      return this.path(word, cwd, look);
    const paths = this.#homed(word).flatMap((path) => [
      fromFolder(cwd, path),
      ...windowsReadings(path, cwd),
    ]);
    return [...new Set(paths)].some((path) => this.#named(path, look));
  }

  /** `path` as written and, where it starts with a name of the user's home, from there. */
  #homed(path: string): string[] {
    return [...new Set([path, atHome(path.trim(), this.#userHome)])];
  }

  /** Those of `folders` that are a folder listed whole or in one, each looked at once. */
  #inWhole(folders: ReadonlySet<string>, look: Looks): ReadonlySet<string> {
    if (this.#wholes.length === 0) return new Set();
    return new Set([...folders].filter((cwd) => this.path(cwd, cwd, look)));
  }

  /** One word's path: looked up whole only when it could be a listed place (see `command`). */
  #named(path: string, look: Looks): boolean {
    if (look.byName?.(path) === true) return true;
    const last = basename(path);
    if (this.#names.has(folded(last)) || last === "." || last === "..")
      return this.path(path, this.#folder, look);
    const entry = look.entry(path);
    if (entry === undefined) return false;
    if (this.#ids.has(`${entry.dev}:${entry.ino}`)) return true;
    return entry.isSymbolicLink() && this.path(path, this.#folder, look);
  }
}

const WINDOWS = sep === "\\";

/** A word of more than one part: it holds a separator, where Windows takes both. */
const PARTED = WINDOWS ? /[\\/]/u : /\//u;

/** Where a word ends in a command, outside quotes. */
const BREAK = /[\s;|&<>()`]/u;

/** How deep quoted text is read again as a command, as in `sh -c '…'`. */
const QUOTED_DEPTH = 2;

/** The option in front of the path it is given, as in `-Path:notes.txt`. */
const OPTION = /^[-/]{1,2}[\w-]+:(?=.)/su;

/** Stands for a `\` while a command is read, so that it escapes nothing. */
const KEPT = "\u{f8ff}";

/** What Windows' shells escape with, and a `^` that joins two lines. */
const ESCAPES = /\^\r?\n|[`^]/gu;

/**
 * The words of a command's text that could name a path: split at spaces and the shell's
 * operators, quotes taken off and escapes applied (each word also as written with its backslashes,
 * for a Windows path), the part after a word's first `=`, and the words of each quoted part read
 * again as a command. On Windows also what follows an option's `:`, each part of a word parted at
 * its commas, braces and `+`, and the words without the `^` or the backtick its shells escape with,
 * a `^` joining two lines. And read once more with each `\` as part of a path, as its shells take
 * it, so a folder's last `\` holds neither the space nor the quote behind it; there a quote behind a
 * backtick is no quote. Nothing is expanded or understood: a word is only a spelling to look up.
 * `slashes`: each `\` stays one in every reading, where it matters which slash a word is written with.
 */
export function commandWords(command: string, slashes: "any" | "kept" = "any"): string[] {
  const words = shellWords(command).flat();
  if (!WINDOWS) return [...new Set(words)];
  const kept = slashes === "kept";
  const same = kept ? (word: string) => word : slashed;
  const plain = (kept ? command.replaceAll("\\", KEPT) : slashed(command)).replace(/`["']/gu, "");
  const readings = [plain, plain.replace(ESCAPES, "")];
  // Not with the slashes kept: what one shell escapes with a `^`, no other does with a `\`.
  if (!kept) readings.unshift(command.replace(ESCAPES, ""));
  // What each reading adds comes after the words before it, so it takes no look-up from them. One
  // that differs in its slashes alone is the same path.
  const known = new Set(words.map(same));
  for (const read of [...new Set(readings)].flatMap((each) => shellWords(each).flat())) {
    const word = kept ? read.replaceAll(KEPT, "\\") : read;
    if (known.has(same(word))) continue;
    known.add(same(word));
    words.push(word);
  }
  const listed = words.flatMap((word) => [word, ...word.split(",")]);
  const braced = listed.flatMap((word) => word.split(/[{}]/u));
  const added = [...listed, ...braced].flatMap((word) => word.split("+"));
  // The parts at braces and `+` come last, so they take no look-up from a word before them.
  const more = [...listed, ...braced, ...added].filter(Boolean);
  return [...new Set(more.flatMap((each) => [each, each.replace(OPTION, "")]))];
}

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

const PWD = /^\$(?:PWD|\{PWD\})(?=\/|$)/u;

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
