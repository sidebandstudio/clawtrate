// How Codex is started. Nothing else in the adapter decides it.

import { existsSync } from "node:fs";
import { win32 } from "node:path";
import type { OpenSessionInput } from "../adapter.ts";

/** The variable that carries the tool server's token to Codex, so it never sits on a command line. */
export const TOOL_SERVER_TOKEN_VARIABLE = "CLAWTRATE_TOOL_SERVER_TOKEN";

export interface CodexLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  /** The arguments are already quoted for `cmd.exe`. */
  readonly windowsVerbatimArguments?: true;
}

export interface LaunchHost {
  readonly platform: NodeJS.Platform;
  readonly exists: (path: string) => boolean;
}

const THIS_HOST: LaunchHost = { platform: process.platform, exists: existsSync };

/** The variable Codex reads its home folder from: its settings, sign-in and conversations. */
export const CODEX_HOME_VARIABLE = "CODEX_HOME";

/**
 * `codex app-server` from the person's PATH (or `codexPath`), in the session's folder, with the
 * session's environment. Codex's home is set only when the session names one; otherwise it runs
 * on the person's own settings.
 */
export function codexLaunch(
  input: OpenSessionInput,
  codexPath?: string,
  host: LaunchHost = THIS_HOST,
): CodexLaunch {
  const args = ["app-server"];
  const env: Record<string, string> = { ...input.env };
  if (input.home !== undefined) env[CODEX_HOME_VARIABLE] = input.home;
  if (input.toolServer) {
    // `-c` values are TOML; a JSON string is a valid TOML string.
    args.push(
      "-c",
      `mcp_servers.clawtrate.url=${JSON.stringify(input.toolServer.url)}`,
      "-c",
      `mcp_servers.clawtrate.bearer_token_env_var=${JSON.stringify(TOOL_SERVER_TOKEN_VARIABLE)}`,
      // Commands the agent runs inherit Codex's environment; this empties the token for them.
      // Codex adds a `-c` key to its table (`set`), so the person's own settings stay as they
      // are; an `exclude` list would replace theirs, and `filters` cannot sit beside one.
      "-c",
      `shell_environment_policy.set.${TOOL_SERVER_TOKEN_VARIABLE}=""`,
    );
    env[TOOL_SERVER_TOKEN_VARIABLE] = input.toolServer.bearerToken;
  }
  const command = codexPath ?? "codex";
  if (host.platform !== "win32") return { command, args, cwd: input.cwd, env };
  return {
    ...windowsCommand(resolveOnWindows(command, env, host), args, env),
    cwd: input.cwd,
    env,
  };
}

/** Refuses a NUL byte, which the program could not be given, naming where it is but never it. */
export function refuseNul(launch: CodexLaunch): void {
  for (const [name, value] of Object.entries(launch.env)) {
    if (name.includes("\0") || value.includes("\0")) {
      throw new Error(`the environment variable ${name.replaceAll("\0", "")} holds a NUL byte`);
    }
  }
  if (launch.args.some((arg) => arg.includes("\0")))
    throw new Error("an argument holds a NUL byte");
  if (launch.command.includes("\0") || launch.cwd.includes("\0")) {
    throw new Error("the program or its folder holds a NUL byte");
  }
}

/** Windows finds only `.exe` and `.com` without a shell; npm installs Codex as `codex.cmd`. */
export function resolveOnWindows(
  command: string,
  env: Readonly<Record<string, string>>,
  host: LaunchHost,
): string {
  const variable = (name: string) =>
    Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1];
  const extensions = (variable("PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  const named = win32.extname(command) === "" ? extensions : ["", ...extensions];
  const folders =
    command.includes("\\") || command.includes("/")
      ? [""]
      : (variable("PATH") ?? "").split(";").filter(Boolean);
  for (const folder of folders) {
    for (const extension of named) {
      const candidate = folder ? win32.join(folder, command + extension) : command + extension;
      if (host.exists(candidate)) return candidate;
    }
  }
  return command;
}

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
// npm's `.cmd` shims hand their arguments to `cmd.exe` a second time.
const NPM_SHIM = /(node_modules[\\/]\.bin|[\\/]npm)[\\/][^\\/]+\.cmd$/i;

/**
 * A `.cmd` or `.bat` runs through `cmd.exe /d /s /c`, each argument quoted on its own. The
 * quoting is ported from cross-spawn 7.0.6 (lib/util/escape.js, lib/parse.js; MIT).
 */
function windowsCommand(
  resolved: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
): Pick<CodexLaunch, "command" | "args" | "windowsVerbatimArguments"> {
  if (!/\.(cmd|bat)$/i.test(resolved)) return { command: resolved, args };
  const twice = NPM_SHIM.test(resolved);
  const quoted = args.map((arg) => {
    let escaped = arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"').replace(/(?=(\\+?)?)\1$/, "$1$1");
    escaped = `"${escaped}"`.replace(CMD_META, "^$1");
    return twice ? escaped.replace(CMD_META, "^$1") : escaped;
  });
  const line = [win32.normalize(resolved).replace(CMD_META, "^$1"), ...quoted].join(" ");
  const shell = Object.entries(env).find(([key]) => key.toUpperCase() === "COMSPEC")?.[1];
  return {
    command: shell ?? "cmd.exe",
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}
