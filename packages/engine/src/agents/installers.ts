// Each agent's own installer, as its maker publishes it: the one line an install runs on each
// system, and the folder that line puts the program in. Only this table names them; the engine
// runs a line and shows it, and adds the folders to the agents' PATH. No folder is ever read here.
import { posix, win32 } from "node:path";
import type { BotAgent } from "../wire/frames.ts";

/** The systems an installer line is given for. */
type InstallSystem = "posix" | "windows";

const INSTALLERS: Readonly<Record<BotAgent, Readonly<Record<InstallSystem, string>>>> = {
  claude: {
    posix: "curl -fsSL https://claude.ai/install.sh | bash",
    windows: "irm https://claude.ai/install.ps1 | iex",
  },
  codex: {
    // CODEX_NON_INTERACTIVE skips the script's question at its end.
    posix: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
    windows: "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex",
  },
};

const systemOf = (platform: NodeJS.Platform): InstallSystem | undefined =>
  platform === "darwin" || platform === "linux"
    ? "posix"
    : platform === "win32"
      ? "windows"
      : undefined;

/** The line an install of `agent` runs on `platform`; none on a system it has no line for. */
export function installLine(agent: BotAgent, platform: NodeJS.Platform): string | undefined {
  const system = systemOf(platform);
  return system === undefined ? undefined : INSTALLERS[agent][system];
}

/** The command a person runs to sign in to `agent`'s program on its own computer, as text. */
export const signInCommand = (agent: BotAgent): string =>
  agent === "claude" ? "claude auth login" : "codex login";

/** The program and arguments that run `line`: no profile and no questions on Windows. */
export function installCall(
  line: string,
  platform: NodeJS.Platform,
): { command: string; args: string[] } {
  return platform === "win32"
    ? {
        command: "powershell.exe",
        args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", line],
      }
    : { command: "/bin/sh", args: ["-c", line] };
}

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
  const profile = variable(env, "USERPROFILE", true) ?? home;
  const local = variable(env, "LOCALAPPDATA", true) ?? win32.join(profile, "AppData", "Local");
  return [
    win32.join(profile, ".local", "bin"),
    win32.join(local, "Programs", "OpenAI", "Codex", "bin"),
  ];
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
