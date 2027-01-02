// Each agent's own installer, as its maker publishes it: the one line a person would run by hand
// on each system, shown as text, and the folder that line puts the program in, added to the
// agents' PATH. The engine never runs these lines: on macOS and Linux it does the same steps
// itself, with the limits in `install.ts` (the fetch's hosts, size and deadline, a fixed
// environment and a lock every copy shares). No folder is ever read here.
import { posix, win32 } from "node:path";
import { isQualified } from "@clawtrate/agents";
import { AGENT_NAMES, SIGN_IN_COMMANDS, type KnownAgent } from "../wire/frames.ts";

/** The systems an installer line is given for. */
type InstallSystem = "posix" | "windows";

/**
 * Each known kind's own lines, shown as text. Every kind has its own, so no kind is ever given
 * another program's line. The engine does the same with the steps in `install.ts`.
 *
 * OpenCode's is its maker's own script too (opencode.ai/docs, "Install"), for a version of the
 * major its adapter is built for: the OpenCode that its general instructions install now is a later
 * major under the same program name, whose routing and ACP behaviour are not assumed. On Windows it
 * is the npm package, pinned to that major.
 *
 * Kiro's are its maker's own install script for each system, as Kiro's installation page gives them
 * (kiro.dev/docs/getting-started/installation, the CLI tab).
 *
 * GitHub Copilot's is its maker's own script too, from the same page as its npm package
 * (docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli), so nothing needs npm where the
 * bot runs. On Windows it is the npm package, pinned to the major version its adapter is for.
 *
 * The npm lines name `npm.cmd`: for `npm`, PowerShell takes npm's own `npm.ps1`, which Windows'
 * default policy for scripts blocks. OpenCode's lets its package's install script run, which puts
 * its program in place: npm 12 runs none it isn't told to (`namedForNpm` in `update.ts`).
 *
 * The engine installs one fixed version of these three, `OPENCODE_VERSION`, `KIRO_VERSION` and
 * `COPILOT_VERSION`: the newest that was seen to install and start with no terminal. Kiro's newest can come as a Mac app
 * that its script puts in Applications and opens, and Copilot's as a major its adapter isn't for.
 *
 * pi's are its maker's own install script for each system, as pi's quickstart gives them
 * (pi.dev/docs, "Install pi"). The engine has no steps of its own for it: the line is only shown.
 *
 * Antigravity's are its maker's own install script for each system, as Antigravity's quickstart
 * gives them (antigravity.google/docs/getting-started, the CLI tab). The engine has no steps of its
 * own for it: the line is only shown.
 */
export const OPENCODE_VERSION = "1.19.6";
export const KIRO_VERSION = "3.14.0";
export const COPILOT_VERSION = "v1.0.129";

/** OpenCode's lines. */
export const OPENCODE_LINES: Readonly<Record<InstallSystem, string>> = {
  posix: `curl -fsSL https://opencode.ai/install | bash -s -- --version ${OPENCODE_VERSION}`,
  windows: "npm.cmd install -g --allow-scripts=opencode-ai opencode-ai@1",
};

/** Kiro's lines. */
export const KIRO_LINES: Readonly<Record<InstallSystem, string>> = {
  posix: `curl -fsSL https://cli.kiro.dev/install | bash -s -- --version ${KIRO_VERSION}`,
  windows: "irm 'https://cli.kiro.dev/install.ps1' | iex",
};

/** GitHub Copilot's lines. */
export const COPILOT_LINES: Readonly<Record<InstallSystem, string>> = {
  posix: `curl -fsSL https://gh.io/copilot-install | VERSION=${COPILOT_VERSION} bash`,
  windows: "npm.cmd install -g @github/copilot@1",
};

const LINES: Readonly<Record<KnownAgent, Readonly<Record<InstallSystem, string>>>> = {
  claude: {
    posix: "curl -fsSL https://claude.ai/install.sh | bash",
    windows: "irm https://claude.ai/install.ps1 | iex",
  },
  codex: {
    // CODEX_NON_INTERACTIVE skips the script's question at its end.
    posix: "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
    windows: "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex",
  },
  opencode: OPENCODE_LINES,
  kiro: KIRO_LINES,
  copilot: COPILOT_LINES,
  pi: {
    posix: "curl -fsSL https://pi.dev/install.sh | sh",
    windows: "irm https://pi.dev/install.ps1 | iex",
  },
  antigravity: {
    posix: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    windows: "irm https://antigravity.google/cli/install.ps1 | iex",
  },
};

/** Who starts a kind's sign-in, and how: see `SIGNED_IN_BY`. */
type SignedInBy = "engine" | "code" | "person";

/**
 * Who starts each known kind's sign-in: the engine, as a plain child with no terminal whose page
 * opens on its computer (`engine`), or only by a page and a short code, on its computer too
 * (`code`); or the person, in a terminal of their own. OpenCode's sign-in asks its questions in the
 * terminal it runs in, which a program the engine starts never has, so the person runs it and then
 * asks the engine to look again. pi's needs a terminal too, and signs in to one provider of models
 * at a time. Antigravity's is the person's too, until a sign-in of it started by the engine has
 * been tried on the real program.
 */
const SIGNED_IN_BY: Readonly<Record<KnownAgent, SignedInBy>> = {
  claude: "engine",
  codex: "engine",
  opencode: "person",
  kiro: "code",
  copilot: "engine",
  pi: "person",
  antigravity: "person",
};

/** Who starts `agent`'s sign-in, the engine or the person, who then asks it to look again. */
export const signedInBy = (agent: KnownAgent): SignedInBy => SIGNED_IN_BY[agent];

/**
 * A turn's line when its agent refused it for want of a sign-in. pi signs in to each provider of
 * models apart, so it can be ready in Settings with the bot's own provider signed out: its line names
 * that provider and the whole command for it, as `platform` runs it.
 */
export const signInNeededLine = (
  agent: KnownAgent,
  choice?: string,
  platform: NodeJS.Platform = process.platform,
): string => {
  const provider = agent === "pi" ? providerOf(choice) : undefined;
  if (provider !== undefined)
    return `pi isn't signed in to ${provider}. To sign in, run ${providerSignInCommand(provider, platform)} in a terminal.`;
  return `${AGENT_NAMES[agent]} isn't signed in.`;
};

/** The provider of a pi model, `provider/id`, when its name is one a command can carry as it is. */
const providerOf = (choice: string | undefined): string | undefined => {
  const at = choice?.indexOf("/") ?? -1;
  const provider = choice?.slice(0, at);
  return at > 0 && provider !== undefined && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(provider)
    ? provider
    : undefined;
};

/** The same for a turn of `bot` that ran without the person's plugins, which can bring a sign-in. */
export const signInWithoutPluginsLine = (agent: KnownAgent, bot: string): string =>
  `${AGENT_NAMES[agent]} has no sign-in ${bot} can use. Sign-ins that come from a plugin don't ` +
  `work while ${bot} asks before changes. Let ${bot} run on something else.`;

const systemOf = (platform: NodeJS.Platform): InstallSystem | undefined =>
  platform === "darwin" || platform === "linux"
    ? "posix"
    : platform === "win32"
      ? "windows"
      : undefined;

/** The line an install of `agent` runs on `platform`; none on a system it has no line for. */
export function installLine(agent: KnownAgent, platform: NodeJS.Platform): string | undefined {
  const system = systemOf(platform);
  return system === undefined ? undefined : LINES[agent][system];
}

/**
 * The command a person runs to sign in to `agent`'s program on its own computer, as text. On
 * Windows, npm puts a `.ps1` and a `.cmd` beside each other for a program it installs. PowerShell
 * takes the first, which Windows' default policy for scripts blocks, so the line names the other
 * where the look found `program` in `node_modules`. One where Claude Code's installer puts it is
 * named by its place (`claudeByPlace`), as `env`, the agents' environment, says it. Any other didn't
 * come from npm, and Kiro has no npm package: the plain line. Where the copy isn't known, `cmd` takes
 * the `.cmd` or an `.exe`, whichever is there. It would look in the current folder first, which
 * PowerShell never does and which can be a downloaded project's, so it is told not to
 * (`NeedCurrentDirectoryForExePath` in Microsoft's documentation).
 *
 * pi's is `pi` alone: its sign-in names a provider, which no one has chosen yet here, and `/login`
 * in pi's own screen lets the person choose one (`providerSignInCommand` once one is known).
 */
export const signInCommand = (
  agent: KnownAgent,
  platform: NodeJS.Platform,
  program?: string,
  env: Readonly<Record<string, string>> = {},
): string => forSystem(SIGN_IN_COMMANDS[agent], agent, platform, program, env);

/** pi's sign-in to `provider`, a name `providerOf` let through, as `platform` runs it. */
export const providerSignInCommand = (
  provider: string,
  platform: NodeJS.Platform,
  program?: string,
  env: Readonly<Record<string, string>> = {},
): string =>
  forSystem(`${SIGN_IN_COMMANDS.pi} auth login ${provider}`, "pi", platform, program, env);

const forSystem = (
  command: string,
  agent: KnownAgent,
  platform: NodeJS.Platform,
  program: string | undefined,
  env: Readonly<Record<string, string>>,
): string => {
  if (platform !== "win32" || agent === "kiro") return command;
  if (program === undefined) return `cmd /c "set NoDefaultCurrentDirectoryInExePath=1& ${command}"`;
  const placed = claudeByPlace(program, env);
  if (placed !== undefined) return command.replace(/^claude/u, () => placed);
  return /[\\/]node_modules[\\/]/iu.test(program) ? command.replace(/^\S+/u, "$&.cmd") : command;
};

/** A variable's value, read the way the system reads its names; blank is none. */
export function variable(
  env: Readonly<Record<string, string>>,
  name: string,
  windows: boolean,
): string | undefined {
  const value = windows
    ? Object.entries(env).findLast(([key]) => key.toUpperCase() === name)?.[1]
    : env[name];
  return value?.trim() || undefined;
}

/** How PowerShell starts the Claude Code its maker's installer put there: that is on no PATH. */
export const CLAUDE_BY_PLACE = String.raw`& "$env:USERPROFILE\.local\bin\claude.exe"`;

/**
 * How PowerShell starts the Claude Code at `program`, on Windows, where that is the `claude.exe` its
 * maker's installer puts in the person's own folder; none for any other copy. That installer leaves
 * its folder off the PATH and only says so (code.claude.com/docs/en/troubleshoot-install, "Verify
 * your PATH"), so there PowerShell may not know `claude`. It holds no name of the person's.
 */
export function claudeByPlace(
  program: string,
  env: Readonly<Record<string, string>>,
): string | undefined {
  const profile = variable(env, "USERPROFILE", true);
  if (profile === undefined) return undefined;
  const placed = win32.join(profile, ".local", "bin", "claude.exe");
  return win32.normalize(program).toLowerCase() === placed.toLowerCase()
    ? CLAUDE_BY_PLACE
    : undefined;
}

/**
 * WinGet's folder for Claude Code: its package's id and that of WinGet's own source, as WinGet names
 * it (`GetPortableProductCode` in winget-cli's PortableFlow.cpp). The program there is `claude.exe`.
 */
export const WINGET_CLAUDE = "Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe";

/**
 * The folders the installers put their programs in, in the table's order, each once. On Windows
 * also npm's own folder for programs and Node.js's, which its launchers start: Node.js can come
 * while the engine runs, whose PATH stays as it was. And the one where WinGet links the programs it
 * installs, then the one it keeps Claude Code's in: on an account that may not make links, WinGet
 * puts that one on the PATH instead. Those four are taken only from the variable that names them, and
 * only when it names a drive or a share.
 */
export function installerFolders(
  env: Readonly<Record<string, string>>,
  platform: NodeJS.Platform,
  home: string,
): string[] {
  if (platform !== "win32") {
    const own = variable(env, "HOME", false) ?? home;
    return [posix.join(own, ".local/bin"), posix.join(own, ".opencode/bin")];
  }
  const profile = variable(env, "USERPROFILE", true) ?? home;
  const local = variable(env, "LOCALAPPDATA", true) ?? win32.join(profile, "AppData", "Local");
  const within = (name: string, folder: string): string[] => {
    const root = variable(env, name, true);
    return root !== undefined && isQualified(root) ? [win32.join(root, folder)] : [];
  };
  return [
    win32.join(profile, ".local", "bin"),
    win32.join(local, "Programs", "OpenAI", "Codex", "bin"),
    ...within("APPDATA", "npm"),
    ...within("PROGRAMFILES", "nodejs"),
    ...within("LOCALAPPDATA", "Microsoft\\WinGet\\Links"),
    ...within("LOCALAPPDATA", `Microsoft\\WinGet\\Packages\\${WINGET_CLAUDE}`),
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
