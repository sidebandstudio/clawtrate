// Updating an agent's program that is there but too old for a bot, in place, by the way its copy
// came. How it came is read from where its file is. Only for a copy from npm is something started:
// npm itself, asked whether the person lets it run scripts (`runsScripts`). Two ways are known: its
// maker's own script, which an install runs too, and npm, told the folder the copy is in, so that
// an npm which would choose another folder puts nothing beside it. A copy from anywhere else
// (Homebrew, pnpm, bun, another tool's own folders) is the person's to update: with the line given
// for it, or where none would do, with the version to update it to.
import { constants } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isFrom, isProgram, majorOf, programOnPath, type ProgramLaunch } from "@clawtrate/agents";
import type { BotAgent } from "../wire/frames.ts";
import { inScope, lockArgs, SYSTEM_PATH, type InstallLock, type Scoped } from "./install.ts";
import { OPENCODE_LINES, OPENCODE_VERSION } from "./installers.ts";

/** How one agent's program can be updated here. */
interface UpdateSpec {
  readonly program: string;
  /** The version it goes to, the one an install puts there. */
  readonly version: string;
  /** Where its maker's script puts it, under the person's home. */
  readonly installed: string;
  /** Its npm package. */
  readonly package: string;
  /** Its maker's line for a person to run. */
  readonly line: string;
  /** Its maker's own Homebrew tap, whose formula stays within the first number of `version`. */
  readonly tap: string;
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
    line: OPENCODE_LINES.posix,
    tap: "anomalyco/tap",
    // Chats were files until then. 1.15.13 was the last to take them over.
    chatsFrom: "1.2.0",
  },
};

/** How npm updates a copy: which npm, the folder it is told, and what it installs there. */
interface NpmUpdate {
  readonly npm: string;
  readonly node: string;
  readonly prefix: string;
  readonly package: string;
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
  readonly by?: "script" | NpmUpdate;
  /** With `by`: what the person had in the program itself isn't shown there once it is updated. */
  readonly losesChats?: true;
  /** What a person runs to update it; not there where nothing known leads to a version for a bot. */
  readonly line?: string;
  /** From Homebrew's own formula, which has gone on to a version no bot runs on. */
  readonly homebrewAhead?: true;
  /** With none of those three: only the person can update it, to this version. */
  readonly updateTo?: string;
}

/**
 * The copy of `agent`'s program that a session would start, which said `version`. The engine
 * updates it only within its first number. Where the person may not write, or lets npm run no
 * scripts, no command would do either: that has only the version. Undefined for an agent the
 * engine updates none of.
 */
export async function copyOf(
  agent: BotAgent,
  version: string | undefined,
  host: CopyHost,
): Promise<Copy | undefined> {
  const { env, home } = host;
  const spec = UPDATES[agent];
  if (spec === undefined || version === undefined) return undefined;
  const unknown = { updateTo: spec.version };
  try {
    const program = await programOnPath(spec.program, env);
    if (program === undefined) return { version, mark: "", ...unknown };
    const file = await realpath(program);
    const { ino, size, mtimeMs } = await stat(file);
    const script = file === join(await realpath(home), spec.installed);
    const seen = [program, file, ino, size, mtimeMs];
    // First of all: Homebrew's own recipe can have npm's folders inside, and they are still Homebrew's.
    const keg = KEG.exec(file)?.[0];
    if (keg !== undefined)
      return { version, mark: JSON.stringify(seen), ...(await fromKeg(keg, spec)) };
    const others = script ? undefined : lineOfOthers(program, file, spec);
    if (others !== undefined) return { version, mark: JSON.stringify(seen), line: others };
    const wayOf = async () => {
      if (!script) return npmOf(file, spec, host);
      await access(dirname(file), constants.W_OK);
      return "script" as const;
    };
    const way = await wayOf().catch(() => undefined);
    const mark = JSON.stringify([...seen, way]);
    if (way === undefined) return { version, mark, ...unknown };
    const line =
      way === "script" ? spec.line : ["npm install -g", ...namedForNpm(way.package)].join(" ");
    const within = majorOf(version) === majorOf(spec.version);
    const loses = spec.chatsFrom !== undefined && isFrom(version, spec.chatsFrom) === false;
    const byEngine = within && { by: way, ...(loses && { losesChats: true as const }) };
    return { version, mark, ...byEngine, line };
  } catch {
    return { version, mark: "", ...unknown };
  }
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
): Promise<Pick<Copy, "line" | "homebrewAhead" | "updateTo">> {
  const receipt = await readFile(join(keg, "INSTALL_RECEIPT.json"), "utf8")
    .then((text): { source?: { tap?: unknown } } | null => JSON.parse(text))
    .catch(() => null);
  const tap = receipt?.source?.tap;
  if (tap === "homebrew/core") return { homebrewAhead: true };
  if (tap === spec.tap) return { line: `brew upgrade ${tap}/${spec.program}` };
  return { updateTo: spec.version };
}

/**
 * What a person runs to update a copy that pnpm or bun put there. It would still be found first, so
 * it goes before the maker's line, in the same one, which names the version. Undefined for any
 * other copy.
 */
function lineOfOthers(program: string, file: string, spec: UpdateSpec): string | undefined {
  if (file.includes("/.bun/")) return `bun remove -g ${spec.package} && ${spec.line}`;
  if (`${program}${file}`.includes("/pnpm/"))
    return `pnpm remove -g ${spec.package} && ${spec.line}`;
  return undefined;
}

/**
 * `named`, a package at one version, for npm to install with its own scripts: OpenCode's puts its
 * program in place, and npm 12 runs those of no package that isn't named so. An older npm that
 * doesn't know it warns and goes on.
 */
const namedForNpm = (named: string): string[] => [`--allow-scripts=${named}`, named];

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
 * `<prefix>/bin`, the person may write there and npm may run its scripts. The npm is the one in the
 * prefix, else the first on the PATH, and never a stand-in for it, such as a version manager's,
 * which can install elsewhere.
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
  const update = { npm, node, prefix, package: `${spec.package}@${spec.version}`, settings };
  return (await runsScripts(update, host)) ? update : undefined;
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
  const at = named.lastIndexOf("@");
  const [name, version] = [named.slice(0, at), named.slice(at + 1)];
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
  scoped: Scoped = false,
): ProgramLaunch =>
  inScope(lock, scoped, {
    command: lock.tool,
    args: [
      ...lockArgs(lock, lockFile),
      update.npm,
      "install",
      "-g",
      "--prefix",
      update.prefix,
      ...namedForNpm(update.package),
    ],
    env: npmEnv(update, home, lang),
    cwd: dirname(lockFile),
  });
