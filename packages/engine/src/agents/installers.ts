// Each agent's own installer, as its maker publishes it: the one line a person would run by hand
// on each system, shown as text, and the folder that line puts the program in, added to the
// agents' PATH. The engine never runs these network pipelines: it downloads a file first, with
// the limits in `install.ts` (the fetch's hosts, size and deadline, a fixed environment and a
// lock every copy shares). No folder is ever read here.
import { posix, win32 } from "node:path";
import { SIGN_IN_COMMANDS, type KnownAgent } from "../wire/frames.ts";

/** The systems an installer line is given for. */
type InstallSystem = "posix" | "windows";

/**
 * Each known kind's own lines, and who runs them: the engine, with the steps in `install.ts`, or
 * the person, who copies the line and then asks the engine to look again. Every kind has its own,
 * so no kind is ever given another program's line.
 *
 * OpenCode's is the person's, one line on every system, pinned to the major version its adapter
 * is built for: the OpenCode that its general instructions install now is a later major under the
 * same program name, whose routing and ACP behaviour are not assumed. It needs npm where the bot
 * runs. The engine never runs it, so an installed copy is never changed, overwritten or downgraded.
 *
 * Kiro's are the person's too: its maker's own install script for each system, as Kiro's
 * installation page gives them (kiro.dev/docs/getting-started/installation, the CLI tab). The
 * engine never fetches or runs them.
 *
 * GitHub Copilot's is the person's, one line on every system, from its maker's npm package
 * (docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli), pinned to the major version its
 * adapter is built for, as OpenCode's is. It needs npm where the bot runs.
 */
/** OpenCode's line, the same on macOS, Linux and Windows: copied by the person, never run here. */
export const OPENCODE_LINE = "npm install -g opencode-ai@1";

/** Kiro's lines: copied by the person, never run here. */
export const KIRO_LINES: Readonly<Record<InstallSystem, string>> = {
  posix: "curl -fsSL https://cli.kiro.dev/install | bash",
  windows: "irm 'https://cli.kiro.dev/install.ps1' | iex",
};

/** GitHub Copilot's line, the same on every system: copied by the person, never run here. */
export const COPILOT_LINE = "npm install -g @github/copilot@1";

export const WINDOWS_SOURCES = {
  claude: "https://claude.ai/install.ps1",
  codex: "https://chatgpt.com/codex/install.ps1",
};

/** The exact invocation in the private folder. The comment identifies the saved file's source. */
export function windowsInstallLine(agent: keyof typeof WINDOWS_SOURCES): string {
  const prefix = agent === "codex" ? "$env:CODEX_NON_INTERACTIVE='1'; " : "";
  return prefix + "& .\\install.ps1 # " + WINDOWS_SOURCES[agent];
}

const INSTALLERS: Readonly<
  Record<KnownAgent, { by: "engine" | "person"; lines: Readonly<Record<InstallSystem, string>> }>
> = {
  claude: {
    by: "engine",
    lines: {
      posix: "curl -fsSL https://claude.ai/install.sh | bash",
      windows: "irm " + WINDOWS_SOURCES.claude + " | iex",
    },
  },
  codex: {
    by: "engine",
    lines: {
      // CODEX_NON_INTERACTIVE skips the script's question at its end.
      posix: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
      windows: "$env:CODEX_NON_INTERACTIVE='1'; irm " + WINDOWS_SOURCES.codex + " | iex",
    },
  },
  opencode: {
    by: "person",
    lines: { posix: OPENCODE_LINE, windows: OPENCODE_LINE },
  },
  kiro: { by: "person", lines: KIRO_LINES },
  copilot: { by: "person", lines: { posix: COPILOT_LINE, windows: COPILOT_LINE } },
};

/**
 * Who starts each known kind's sign-in: the engine, as a plain child with no terminal, or the
 * person, in a terminal of their own. OpenCode's sign-in asks its questions in the terminal it
 * runs in, which a program the engine starts never has, so the person runs it and then asks the
 * engine to look again. Kiro's opens a browser, or shows a code in its terminal where it can't,
 * so it is the person's too, as is GitHub Copilot's, which does the same.
 */
const SIGNED_IN_BY: Readonly<Record<KnownAgent, "engine" | "person">> = {
  claude: "engine",
  codex: "engine",
  opencode: "person",
  kiro: "person",
  copilot: "person",
};

/** Who starts `agent`'s sign-in: the engine, or the person, who then asks it to look again. */
export const signedInBy = (agent: KnownAgent): "engine" | "person" => SIGNED_IN_BY[agent];

const systemOf = (platform: NodeJS.Platform): InstallSystem | undefined =>
  platform === "darwin" || platform === "linux"
    ? "posix"
    : platform === "win32"
      ? "windows"
      : undefined;

/** The line an install of `agent` runs on `platform`; none on a system it has no line for. */
export function installLine(agent: KnownAgent, platform: NodeJS.Platform): string | undefined {
  const system = systemOf(platform);
  return system === undefined ? undefined : INSTALLERS[agent].lines[system];
}

/** Who runs `agent`'s install line: the engine, or the person, who then asks it to look again. */
export const installedBy = (agent: KnownAgent): "engine" | "person" => INSTALLERS[agent].by;

/** The command a person runs to sign in to `agent`'s program on its own computer, as text. */
export const signInCommand = (agent: KnownAgent): string => SIGN_IN_COMMANDS[agent];

/** A variable's value, read the way the system reads its names; blank is none. */
function variable(
  env: Readonly<Record<string, string>>,
  name: string,
  windows: boolean,
): string | undefined {
  const value = windows
    ? Object.entries(env).findLast(([key]) => key.toUpperCase() === name)?.[1]
    : env[name];
  return value?.trim() || undefined;
}

/** The folders the installers put their programs in, in the table's order, each once. */
export function installerFolders(
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform,
  home: string,
): string[] {
  if (platform !== "win32") return [posix.join(variable(env, "HOME", false) ?? home, ".local/bin")];
  return Object.values(windowsDestinations(env, home).folders);
}

/** Use the same profile and local data folders for setup and the session's PATH. */
export function windowsDestinations(env: Readonly<Record<string, string>>, home: string) {
  const profile = variable(env, "USERPROFILE", true) ?? home;
  const local = variable(env, "LOCALAPPDATA", true) ?? win32.join(profile, "AppData", "Local");
  return {
    profile,
    local,
    folders: {
      claude: win32.join(profile, ".local", "bin"),
      codex: win32.join(local, "Programs", "OpenAI", "Codex", "bin"),
    },
  };
}

/**
 * `env` with the installers' folders after its PATH's own entries, each folder only when the PATH
 * lacks it, so a person's own copy of a program is still found first and one installed while the
 * engine runs is found too. A PATH that is not there stays so; an empty one gets the folders alone.
 */
export function withInstallerFolders(
  env: Record<string, string>,
  platform: NodeJS.Platform,
  home: string,
): Record<string, string> {
  const windows = platform === "win32";
  const key = windows
    ? Object.keys(env).findLast((name) => name.toUpperCase() === "PATH")
    : Object.hasOwn(env, "PATH")
      ? "PATH"
      : undefined;
  if (key === undefined) return env;
  const delimiter = windows ? ";" : ":";
  const normal = (entry: string): string => {
    const trimmed = entry.replace(/[\\/]+$/u, "");
    return windows ? trimmed.toLowerCase() : trimmed;
  };
  const own = env[key]!;
  const present = new Set(own.split(delimiter).map(normal));
  const missing = installerFolders(env, platform, home).filter((folder) => {
    const seen = present.has(normal(folder));
    present.add(normal(folder));
    return !seen;
  });
  if (missing.length === 0) return env;
  return { ...env, [key]: [...(own === "" ? [] : [own]), ...missing].join(delimiter) };
}
