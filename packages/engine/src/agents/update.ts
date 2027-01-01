// Updating an agent's program that is there but too old for a bot, in place, by the way its copy
// came. How it came is read from where its file is. Only for a copy from npm is something started:
// npm itself, asked whether the person lets it run scripts (`runsScripts`). Three ways are known:
// its maker's own script, which an install runs too; the program's own command for it; and npm,
// told the folder the copy is in, so that an npm which would choose another folder puts nothing
// beside it. A copy from anywhere else (Homebrew, pnpm, bun, another tool's own folders) is the
// person's to update: with the line given for it, or where none would do, with the version to
// update it to.
import { constants } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, win32 } from "node:path";
import {
  ASKS_FIRST_FROM,
  CODEX_ASKS_FROM,
  isFrom,
  isProgram,
  isQualified,
  majorOf,
  programOnPath,
  type ProgramLaunch,
} from "@clawtrate/agents";
import type { BotAgent } from "../wire/frames.ts";
import {
  INSTALLERS,
  inScope,
  installPath,
  SYSTEM_PATH,
  type InstallerSpec,
  type InstallLock,
} from "./install.ts";
import { installLine, OPENCODE_VERSION, variable, WINGET_CLAUDE } from "./installers.ts";
import type { WindowsPrograms } from "./windows-sign-in.ts";

/** How one agent's program can be updated here. */
interface UpdateSpec {
  readonly program: string;
  /**
   * The version it goes to, the one an install puts there; or, with `from`, a first number, whose
   * newest version it goes to. The program's own update (`own`) isn't held to it.
   */
  readonly version: string;
  /** The oldest version every bot runs on, where any later one within `version` will do. */
  readonly from?: string;
  /**
   * Where its maker's script puts it, under the person's home: the program itself, or `versions`,
   * a folder for each version, with a link to the one in use at `link`.
   */
  readonly installed: string | { readonly versions: string; readonly link: string };
  /** What the program itself is run with to update what that script put there, where it can. */
  readonly own?: readonly string[];
  /** Its npm package, and whether that has a script of its own that has to run. */
  readonly package: string;
  readonly scripts: boolean;
  /** Its maker's line for a person to run, and theirs for pnpm and bun, where they give one. */
  readonly line: string;
  readonly others?: { readonly pnpm: string; readonly bun: string };
  /** Its maker's own Homebrew tap, whose formula stays within the first number of `version`. */
  readonly tap?: string;
  /** The names Homebrew itself has it under, as programs with no formula (`casks`). */
  readonly casks?: readonly string[];
  /** Its own chats of a version before this one aren't shown by `version`. */
  readonly chatsFrom?: string;
}

/** The agents the engine can update: a kind with none here is offered no update. */
export const UPDATES: Readonly<Partial<Record<BotAgent, UpdateSpec>>> = {
  opencode: {
    program: "opencode",
    version: OPENCODE_VERSION,
    installed: ".opencode/bin/opencode",
    package: "opencode-ai",
    scripts: true,
    line: installLine("opencode", "darwin")!,
    tap: "anomalyco/tap",
    // Chats were files until then. 1.15.13 was the last to take them over.
    chatsFrom: "1.2.0",
  },
  // Its own command keeps to the channel, the lowest and the highest version the person or their
  // company chose, which the script doesn't.
  claude: {
    program: "claude",
    version: "2",
    from: ASKS_FIRST_FROM,
    installed: { versions: ".local/share/claude/versions", link: ".local/bin/claude" },
    own: ["update"],
    package: "@anthropic-ai/claude-code",
    scripts: true,
    line: installLine("claude", "darwin")!,
    casks: ["claude-code", "claude-code@latest"],
  },
  codex: {
    program: "codex",
    version: "0",
    from: CODEX_ASKS_FROM,
    installed: { versions: ".codex/packages/standalone/releases", link: ".local/bin/codex" },
    package: "@openai/codex",
    scripts: false,
    line: installLine("codex", "darwin")!,
    others: { pnpm: "pnpm add -g @openai/codex@0", bun: "bun install -g @openai/codex@0" },
    casks: ["codex"],
  },
};

/** How the program itself updates a copy: what is run, and the person's own say in it. */
interface OwnUpdate {
  readonly program: string;
  readonly args: readonly string[];
  /** The variables of a session's environment that it goes by. */
  readonly settings: Readonly<Record<string, string>>;
}

/** Claude Code's variable that turns off every update of it, by its own command too. */
const NO_UPDATES = "DISABLE_UPDATES";
/** That one, and where Claude Code keeps its settings when not in the person's home. */
const OWN_SETTINGS = ["CLAUDE_CONFIG_DIR", NO_UPDATES];
/** Whether a person's "no updates" counts: a value nobody knows does. */
const isOn = (value: string | undefined): boolean =>
  !/^(?:0|false|no|off)?$/i.test(value?.trim() ?? "");

/** How npm updates a copy: which npm, the folder it is told, and what it installs there. */
interface NpmUpdate {
  readonly npm: string;
  readonly node: string;
  readonly prefix: string;
  readonly package: string;
  /** Whether a script of the package's own has to run. */
  readonly scripts: boolean;
  /** The npm settings that a session's environment has as variables. */
  readonly settings: Readonly<Record<string, string>>;
}

/** Where a copy is read, and how npm is asked there. */
export interface CopyHost {
  /** A session's environment. */
  readonly env: Readonly<Record<string, string>>;
  /** The person's home folder, and the `LANG` of what is started. */
  readonly home: string;
  readonly lang: string;
  /** A folder with nothing of the person's in it. */
  readonly cwd: string;
  /** What a short run printed; undefined when it failed or didn't end in time. */
  readonly ask: (launch: ProgramLaunch) => Promise<string | undefined>;
}

/** The copy of a program that a session would start, and how it is updated. */
export interface Copy {
  /** The version it said. */
  readonly version: string;
  /** Its file as it was read, told apart from what anything puts there since. */
  readonly mark: string;
  /** How the engine updates it; not there for one that is the person's to update. */
  readonly by?: "script" | OwnUpdate | NpmUpdate;
  /** With `by`: what the person had in the program itself isn't shown there once it is updated. */
  readonly losesChats?: true;
  /** What a person runs to update it; not there where nothing known leads to a version for a bot. */
  readonly line?: string;
  /**
   * What a person runs to install this very copy again, over itself, when it doesn't start; not
   * there where how it came isn't known. Never the program's own command.
   */
  readonly again?: string;
  /** From Homebrew's own formula, which has gone on to a version no bot runs on. */
  readonly homebrewAhead?: true;
  /** With none of those three: only the person can update it, to this version. */
  readonly updateTo?: string;
  /** Or to this one or a later. */
  readonly updateFrom?: string;
}

/**
 * The copy of `agent`'s program that a session would start, which said `version`. The engine
 * updates only one of the first number in `UPDATES`. Where the person may not write, or lets npm
 * run no scripts, no command would do either: that has only the version. Undefined for an agent
 * the engine updates none of.
 */
export async function copyOf(
  agent: BotAgent,
  version: string | undefined,
  host: CopyHost,
): Promise<Copy | undefined> {
  const { env, home } = host;
  const spec = UPDATES[agent];
  if (spec === undefined || version === undefined) return undefined;
  const unknown = onlyTo(spec);
  // Turned off on purpose: that is the person's to change, however the copy came.
  if (agent === "claude" && isOn(env[NO_UPDATES])) return { version, mark: "", ...unknown };
  try {
    const program = await programOnPath(spec.program, env);
    if (program === undefined) return { version, mark: "", ...unknown };
    const file = await realpath(program);
    const { ino, size, mtimeMs } = await stat(file);
    const script = await fromScript(program, file, spec, home);
    const seen = [program, file, ino, size, mtimeMs];
    // First of all: Homebrew's own recipe can have npm's folders inside, and they are still Homebrew's.
    const keg = KEG.exec(file)?.[0];
    if (keg !== undefined)
      return { version, mark: JSON.stringify(seen), ...(await fromKeg(keg, spec)) };
    const cask = CASK.exec(file);
    if (cask !== null)
      return { version, mark: JSON.stringify(seen), ...(await fromCask(cask[0], cask[1]!, spec)) };
    const others = script ? undefined : lineOfOthers(program, file, spec);
    if (others !== undefined)
      return { version, mark: JSON.stringify(seen), line: others, again: others };
    const wayOf = async () => {
      if (!script) return npmOf(file, spec, host);
      const { installed, own } = spec;
      const folders =
        typeof installed === "string"
          ? [dirname(file)]
          : spec.program === "codex"
            ? [dirname(join(home, installed.link))]
            : [join(home, installed.versions), dirname(join(home, installed.link))];
      for (const folder of folders) await access(folder, constants.W_OK);
      if (own === undefined) return "script" as const;
      const settings = Object.fromEntries(
        Object.entries(env).filter(([name]) => OWN_SETTINGS.includes(name)),
      );
      return { program, args: own, settings };
    };
    const way = await wayOf().catch(() => undefined);
    const mark = JSON.stringify([...seen, way]);
    if (way === undefined) return { version, mark, ...unknown };
    const line =
      way === "script"
        ? spec.line
        : "npm" in way
          ? ["npm install -g", ...namedForNpm(way)].join(" ")
          : [spec.program, ...way.args].join(" ");
    const again = way === "script" || "npm" in way ? line : spec.line;
    const within = majorOf(version) === majorOf(spec.version);
    const loses = spec.chatsFrom !== undefined && isFrom(version, spec.chatsFrom) === false;
    const byEngine = within && { by: way, ...(loses && { losesChats: true as const }) };
    return { version, mark, ...byEngine, line, again };
  } catch {
    return { version, mark: "", ...unknown };
  }
}

/** Claude Code's own update, by the place its maker's installer puts it: that is on no PATH. */
const CLAUDE_UPDATE_ON_WINDOWS = '& "$env:USERPROFILE\\.local\\bin\\claude.exe" update';

/**
 * Its maker's script for Codex, free to ask: over a copy as it used to lay one out, it asks whether
 * to replace it, and told not to ask (`installLine`) it stops there and leaves the old one.
 */
const CODEX_UPDATE_ON_WINDOWS = "irm https://chatgpt.com/codex/install.ps1 | iex";

/**
 * The copy of `agent` whose file is `program`, which said `version`, on Windows, where the engine
 * updates none: with the line for PowerShell that updates this very copy, where its place says how
 * it came. Those places are the maker's installer's, npm's own folder, and for Claude Code the one
 * WinGet keeps it in. npm is told its folder: one from a version manager would put a copy elsewhere.
 * There is no line for one anywhere else, nor where the engine's environment turns Claude Code's
 * updates off or gives Codex's script another folder. Nothing is started, and nothing of the
 * program is opened.
 */
export async function copyOnWindows(
  agent: BotAgent,
  version: string,
  program: string | undefined,
  env: Readonly<Record<string, string>>,
  home: string,
  { realpath: real }: Pick<WindowsPrograms, "realpath">,
): Promise<Copy | undefined> {
  const spec = UPDATES[agent];
  if (spec === undefined || program === undefined) return undefined;
  const at = async (path: string): Promise<string | undefined> =>
    isQualified(path) ? (await real(path).catch(() => undefined))?.toLowerCase() : undefined;
  const file = await at(program);
  if (file === undefined) return undefined;
  const copy = { version, mark: JSON.stringify([file, version]) };
  if (agent === "claude" && isOn(variable(env, NO_UPDATES, true))) return copy;
  const roaming = variable(env, "APPDATA", true) ?? "";
  const profile = variable(env, "USERPROFILE", true) ?? home;
  const local = variable(env, "LOCALAPPDATA", true) ?? win32.join(profile, "AppData", "Local");
  const modules = await at(win32.join(roaming, "npm", "node_modules"));
  const own = win32.join(modules ?? "", ...spec.package.split("/")).toLowerCase();
  if (modules !== undefined && file.startsWith(`${own}\\`)) {
    const [major] = spec.version.split(".");
    const named = namedForNpm({ package: `${spec.package}@${major}`, scripts: spec.scripts });
    const install = 'npm.cmd install -g --prefix "$env:APPDATA\\npm"';
    const line = [install, ...named].join(" ");
    return { ...copy, line, again: line };
  }
  const folder = await at(win32.dirname(program));
  const isIn = async (...names: string[]) =>
    folder !== undefined && folder === (await at(win32.join(...names)));
  if (agent === "claude") {
    if (await isIn(profile, ".local", "bin"))
      return { ...copy, line: CLAUDE_UPDATE_ON_WINDOWS, again: installLine("claude", "win32")! };
    const winget = await at(win32.join(local, "Microsoft", "WinGet", "Packages", WINGET_CLAUDE));
    if (winget !== undefined && file.startsWith(`${winget}\\`))
      return {
        ...copy,
        line: "winget upgrade Anthropic.ClaudeCode",
        // The newest one isn't upgraded, and without `--force` a changed file isn't replaced.
        again: "winget install Anthropic.ClaudeCode --force",
      };
  }
  if (
    agent === "codex" &&
    variable(env, "CODEX_INSTALL_DIR", true) === undefined &&
    (await isIn(local, "Programs", "OpenAI", "Codex", "bin"))
  )
    return { ...copy, line: CODEX_UPDATE_ON_WINDOWS, again: CODEX_UPDATE_ON_WINDOWS };
  return copy;
}

/** What a copy has that only the person can update. */
const onlyTo = ({ version, from }: UpdateSpec): Pick<Copy, "updateTo" | "updateFrom"> =>
  from === undefined ? { updateTo: version } : { updateFrom: from };

/** Whether its maker's script put the program found as `program`, really `file`, where it is. */
async function fromScript(
  program: string,
  file: string,
  { installed, program: kind }: UpdateSpec,
  home: string,
): Promise<boolean> {
  if (typeof installed === "string") return file === join(await realpath(home), installed);
  const { versions, link } = installed;
  // Recognize the standalone executable by its resolved path. Never probe the Codex home.
  if (kind === "codex") {
    const root = await realpath(home);
    return (
      file.startsWith(join(root, versions) + "/") &&
      (await realpath(dirname(program))) === join(root, dirname(link))
    );
  }
  const [folder, links] = await Promise.all(
    [versions, dirname(link)].map((each) => realpath(join(home, each)).catch(() => undefined)),
  );
  // A link of the person's own to one version stays on that one, whatever is updated.
  return (
    folder !== undefined &&
    file.startsWith(`${folder}/`) &&
    (await realpath(dirname(program))) === links
  );
}

/** The folder Homebrew keeps a program with no formula in, and its name there. */
const CASK = /^.*\/Caskroom\/([^/]+)(?=\/)/;

/** How a person updates a copy Homebrew put in the folder `at` as `name`, by its receipt's tap. */
async function fromCask(
  at: string,
  name: string,
  spec: UpdateSpec,
): Promise<Pick<Copy, "line" | "again" | "updateTo" | "updateFrom">> {
  const own = (await tapOf(join(at, ".metadata"))) === "homebrew/cask";
  if (!own || spec.casks?.includes(name) !== true) return onlyTo(spec);
  return { line: `brew upgrade --cask ${name}`, again: `brew reinstall --cask ${name}` };
}

/** The tap that the receipt in `folder` names. */
async function tapOf(folder: string): Promise<unknown> {
  const receipt = await readFile(join(folder, "INSTALL_RECEIPT.json"), "utf8")
    .then((text): { source?: { tap?: unknown } } | null => JSON.parse(text))
    .catch(() => null);
  return receipt?.source?.tap;
}

/** The folder Homebrew keeps one version of a formula in, at the start of a file's path. */
const KEG = /^.*\/Cellar\/[^/]+\/[^/]+(?=\/)/;

/**
 * How a person updates a copy Homebrew put in `keg`, by the tap its receipt names. The maker's own
 * tap has its formula by its whole name; Homebrew takes no version, so it is that tap's newest.
 * The formula of that name that is Homebrew's own has gone on to the next first number, so there
 * is no line for a copy from there. How any other tap's is updated isn't known.
 */
async function fromKeg(
  keg: string,
  spec: UpdateSpec,
): Promise<Pick<Copy, "line" | "homebrewAhead" | "updateTo" | "updateFrom">> {
  const tap = spec.tap === undefined ? undefined : await tapOf(keg);
  if (tap === undefined) return onlyTo(spec);
  if (tap === "homebrew/core") return { homebrewAhead: true };
  if (tap === spec.tap) return { line: `brew upgrade ${tap}/${spec.program}` };
  return onlyTo(spec);
}

/**
 * What a person runs to update a copy that pnpm or bun put there: the maker's line for that, where
 * they give one. Else, as it would still be found first, it goes before the maker's own line, in the
 * same one. Undefined for any other copy.
 */
function lineOfOthers(program: string, file: string, spec: UpdateSpec): string | undefined {
  if (file.includes("/.bun/"))
    return spec.others?.bun ?? `bun remove -g ${spec.package} && ${spec.line}`;
  if (`${program}${file}`.includes("/pnpm/"))
    return spec.others?.pnpm ?? `pnpm remove -g ${spec.package} && ${spec.line}`;
  return undefined;
}

/** A package's name and what stands after it, its version or only a first number. */
const partsOf = (named: string): [name: string, version: string] => {
  const at = named.lastIndexOf("@");
  return [named.slice(0, at), named.slice(at + 1)];
};

/**
 * The package for npm to install, with its own scripts where it has any that count: OpenCode's puts
 * its program in place, and npm 12 runs those of no package that isn't named so. It is named at its
 * version; where that is only a first number, by its name alone, as npm takes no range there. An
 * older npm that doesn't know it warns and goes on.
 */
function namedForNpm({ package: named, scripts }: Pick<NpmUpdate, "package" | "scripts">) {
  if (!scripts) return [named];
  const [name, version] = partsOf(named);
  return [`--allow-scripts=${version.includes(".") ? named : name}`, named];
}

/**
 * The folder npm was told when it put the copy at `file` in its `lib/node_modules`. One with the
 * package's name in it is another tool's, made for that one version, where npm's own line would put
 * a copy elsewhere: undefined, as for a file npm didn't put there.
 */
function npmPrefixOf(file: string, spec: UpdateSpec): string | undefined {
  const at = file.lastIndexOf(`/lib/node_modules/${spec.package}/`);
  const prefix = file.slice(0, Math.max(at, 0));
  return prefix === "" || prefix.includes(spec.package) ? undefined : prefix;
}

/**
 * How npm updates the copy at `file`, when npm put it there, with npm's own link to it in
 * `<prefix>/bin`, the person may write there and npm may run the scripts it needs. The npm is the
 * one in the prefix, else the first on the PATH, and never a stand-in for it, such as a version
 * manager's, which can install elsewhere.
 */
async function npmOf(
  file: string,
  spec: UpdateSpec,
  host: CopyHost,
): Promise<NpmUpdate | undefined> {
  const { env } = host;
  const prefix = npmPrefixOf(file, spec);
  if (prefix === undefined) return undefined;
  if ((await realpath(join(prefix, "bin", spec.program))) !== file) return undefined;
  const modules = join(prefix, "lib/node_modules");
  for (const folder of [join(prefix, "bin"), modules, join(modules, spec.package)])
    await access(folder, constants.W_OK);
  const first = async (name: string, folder: string) =>
    (await isProgram(join(folder, name))) ? join(folder, name) : programOnPath(name, env);
  const npm = await first("npm", join(prefix, "bin"));
  if (npm === undefined || !(await realpath(npm)).endsWith("/npm/bin/npm-cli.js")) return undefined;
  const node = await first("node", dirname(npm));
  if (node === undefined || `${dirname(node)}${dirname(npm)}`.includes(":")) return undefined;
  const settings = Object.fromEntries(
    Object.entries(env).filter(([name]) => /^npm_config_/i.test(name)),
  );
  const { scripts } = spec;
  const named = `${spec.package}@${spec.version}`;
  const update = { npm, node, prefix, package: named, scripts, settings };
  return !scripts || (await runsScripts(update, host)) ? update : undefined;
}

/** npm's settings that keep scripts from running. npm 12 has the last two, and so do some of 11. */
const SCRIPT_SETTINGS = ["ignore-scripts", "allow-scripts", "strict-allow-scripts"];

/**
 * Whether npm may run the update's scripts, as npm says itself: it reads every place where the
 * person can set that. Asked for the folder the copy is in and for npm's own, as each has a file of
 * settings. No answer counts as no.
 */
async function runsScripts(update: NpmUpdate, host: CopyHost): Promise<boolean> {
  const ask = (...folder: string[]) =>
    host.ask({
      command: update.npm,
      args: ["config", "get", ...SCRIPT_SETTINGS, "-g", ...folder],
      env: npmEnv(update, host.home, host.lang),
      cwd: host.cwd,
    });
  const said = await Promise.all([ask("--prefix", update.prefix), ask()]);
  return said.every((each) => each !== undefined && allows(each, update.package));
}

/**
 * Whether npm's answer lets the scripts of `named` run. That npm 12 runs those of no package it
 * wasn't told of is its default and nobody's setting: `allow-scripts` is empty then. A list of the
 * person's own has to have the package, at any version or at this one. Without a list,
 * `strict-allow-scripts` says that they want to look at each package first.
 */
function allows(said: string, named: string): boolean {
  // npm before 7 answers the first name alone, and knows none of the others.
  if (said.trim() === "false") return true;
  const values = new Map(
    said.split("\n").map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, Math.max(at, 0)), line.slice(at + 1).trim()] as const;
    }),
  );
  // An npm that doesn't know a setting says `undefined`.
  const [ignore, list, strict] = SCRIPT_SETTINGS.map((name) => values.get(name));
  if (ignore !== "false" || list === undefined) return false;
  if (list === "" || list === "undefined") return strict === "false" || strict === "undefined";
  const [name, version] = partsOf(named);
  return list.split(",").some((each) => {
    const entry = each.trim();
    if (!entry.startsWith(`${name}@`)) return entry === name;
    const versions = entry.slice(name.length + 1).split("||");
    return versions.some((one) => one.trim() === "*" || one.trim() === version);
  });
}

/**
 * What npm runs with, asked or updating: the person's home and the npm settings they have as
 * variables, so that their own settings count, and a `PATH` of node's folder, npm's and the
 * system's.
 */
const npmEnv = (update: NpmUpdate, home: string, lang: string): Record<string, string> => ({
  ...update.settings,
  HOME: home,
  LANG: lang,
  PATH: `${dirname(update.node)}:${dirname(update.npm)}:${SYSTEM_PATH}`,
  npm_config_audit: "false",
  npm_config_fund: "false",
  npm_config_update_notifier: "false",
});

/**
 * The start of npm's update under `lockFile`: `npm install -g --prefix <the copy's own folder>
 * <package>@<version>`. Which scripts it runs is npm's to say: npm 12 runs those of the package
 * named for it alone, npm before 12 those of everything it installs there, and with scripts turned
 * off neither runs any. `scoped`, it runs in a scope of its own.
 */
export const npmLaunch = (
  lock: InstallLock,
  lockFile: string,
  update: NpmUpdate,
  home: string,
  lang: string,
  scoped = false,
): ProgramLaunch =>
  inScope(lock, scoped, {
    command: lock.tool,
    args: [
      ...lock.flags,
      lockFile,
      update.npm,
      "install",
      "-g",
      "--prefix",
      update.prefix,
      ...namedForNpm(update),
    ],
    env: npmEnv(update, home, lang),
    cwd: dirname(lockFile),
  });

/**
 * The start of the program's own update of itself under `lockFile`: with the person's home, the
 * `PATH` an install has and what they set for it, and nothing of a bot's or of a chat. `scoped`, it
 * runs in a scope of its own.
 */
export const ownLaunch = (
  lock: InstallLock,
  lockFile: string,
  { program, args, settings }: OwnUpdate,
  home: string,
  lang: string,
  scoped = false,
): ProgramLaunch =>
  inScope(lock, scoped, {
    command: lock.tool,
    args: [...lock.flags, lockFile, program, ...args],
    env: { ...settings, HOME: home, LANG: lang, PATH: installPath(home) },
    cwd: dirname(lockFile),
  });

/** Where the maker of Codex says which version its script installs. */
const CODEX_NEWEST = "https://releases.openai.com/codex/channels/latest";

/**
 * Where to read which version `agent`'s script would install, for one whose script takes no first
 * number to stay within. Undefined for any other.
 */
export const newestAt = (agent: BotAgent): InstallerSpec | undefined =>
  agent === "codex"
    ? { ...INSTALLERS.codex!, url: CODEX_NEWEST, hosts: [new URL(CODEX_NEWEST).host] }
    : undefined;

/** Whether what was read there names a version within the first number `agent` is updated in. */
export function staysWithin(agent: BotAgent, answer: Uint8Array): boolean {
  try {
    const { tag_name: tag } = JSON.parse(new TextDecoder().decode(answer)) as {
      tag_name?: unknown;
    };
    const version = /^rust-v(\d\S*)$/.exec(String(tag))?.[1];
    return version !== undefined && majorOf(version) === majorOf(UPDATES[agent]!.version);
  } catch {
    return false;
  }
}
