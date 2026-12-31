// How Codex is started. Nothing else in the adapter decides it.

import { existsSync, realpathSync } from "node:fs";
import { win32 } from "node:path";
import type { AskOnceInput, NameTaskInput, OpenSessionInput } from "../adapter.ts";
import { askPrompt } from "../ask.ts";
import {
  isProgram,
  programOnPath,
  ProgramNotFoundError,
  THESE_FILES,
  untilStopped,
  windowsPathFolders,
  type WindowsFiles,
} from "../find.ts";
import { namePrompt, type ProgramCall } from "../name.ts";
import { type BotRules, canTurnOff, isAboutServer, ownSettingsOnly, ruleKind } from "../rules.ts";
import { TOOL_CALL_LIMIT_MS, TOOL_SERVER_NAME } from "../engine-tools.ts";
import { CODEX_STANDARD_TIER } from "./models.ts";
import type { PlanType } from "./protocol/PlanType.ts";
import { askSettings } from "./ask-plan.ts";
import { type Asking, hookTraces } from "./asking.ts";
import { HOOK_SERVER_TOKEN_VARIABLE } from "./hook-server.ts";
import { codexOnWindows, type CodexProgram } from "./windows.ts";

export type { CodexProgram } from "./windows.ts";

/** The variable that carries the tool server's token to Codex, so it never sits on a command line. */
export const TOOL_SERVER_TOKEN_VARIABLE = "CLAWTRATE_TOOL_SERVER_TOKEN";

export interface CodexLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  /** The arguments are already quoted for `cmd.exe`. */
  readonly windowsVerbatimArguments?: true;
  /** Its error output is read too, for the lines `hookTraces` asks for. */
  readonly traces?: true;
}

export interface LaunchHost {
  readonly platform: NodeJS.Platform;
  readonly exists: (path: string) => boolean;
}

export const THIS_HOST: LaunchHost = { platform: process.platform, exists: existsSync };

/** What finding and starting Codex reads of the computer: its system, its processor and its files. */
export interface CodexHost {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  /** Read only on Windows. */
  readonly files: WindowsFiles;
}

export const THIS_CODEX_HOST: CodexHost = {
  platform: process.platform,
  arch: process.arch,
  files: THESE_FILES,
};

/** How long the look for Codex may take before a sign-in with a code is given up. */
export const CODEX_FIND_MS = 10_000;

/** What a turn on a computer with no Codex ends with. */
export const CODEX_NOT_INSTALLED = "Codex is not installed: there is no `codex` on the PATH";

/** The variable Codex reads its home folder from: its settings, sign-in and conversations. */
export const CODEX_HOME_VARIABLE = "CODEX_HOME";

/** The environment with Codex's home set to `home`, when there is one; every Codex start uses it. */
export function codexEnv(
  env: Readonly<Record<string, string>>,
  home: string | undefined,
): Record<string, string> {
  return home === undefined ? { ...env } : { ...env, [CODEX_HOME_VARIABLE]: home };
}

/**
 * The `codex` a session would start, as the system would find it: `codexPath`, or the first on the
 * session's PATH; undefined when there is none. On Windows, always a program to start directly, and
 * what Codex's own launcher would say of it (`codexOnWindows`). It rejects as soon as `signal`
 * aborts, since a folder on a share that is gone may never answer.
 */
export async function findCodexProgram(
  env: Readonly<Record<string, string>>,
  codexPath?: string,
  host: CodexHost = THIS_CODEX_HOST,
  signal?: AbortSignal,
): Promise<CodexProgram | undefined> {
  return untilStopped(signal, async () => {
    if (host.platform === "win32")
      return codexOnWindows(env, codexPath, host.arch, host.files, signal);
    const path =
      codexPath === undefined
        ? await programOnPath("codex", env)
        : (await isProgram(codexPath))
          ? codexPath
          : undefined;
    return path === undefined ? undefined : { path };
  });
}

/** The path of the `codex` a session would start (`findCodexProgram`); undefined when there is none. */
export async function findCodex(
  env: Readonly<Record<string, string>>,
  codexPath?: string,
  host: CodexHost = THIS_CODEX_HOST,
): Promise<string | undefined> {
  return (await findCodexProgram(env, codexPath, host))?.path;
}

/**
 * The `codex` to start now, the one `findCodexProgram` finds. With none, Codex is not installed,
 * and no bare name is ever started: Windows would look for it in the program's own folder first.
 */
export async function codexToStart(
  env: Readonly<Record<string, string>>,
  codexPath?: string,
  host: CodexHost = THIS_CODEX_HOST,
  signal?: AbortSignal,
): Promise<CodexProgram> {
  const found = await findCodexProgram(env, codexPath, host, signal);
  if (found === undefined) throw new ProgramNotFoundError(CODEX_NOT_INSTALLED);
  return found;
}

/** The variables that say which package manager installed Codex; its launcher sets one of them. */
const CODEX_MANAGED_BY = [
  "CODEX_MANAGED_BY_NPM",
  "CODEX_MANAGED_BY_BUN",
  "CODEX_MANAGED_BY_PNPM",
  "CODEX_MANAGED_BY_VITE_PLUS",
];

/**
 * The environment a start of `codex` gets: `codexEnv`, and, when npm's or pnpm's launcher led to
 * the program, what that launcher (`bin/codex.js`, as 0.180.0 has it) does on Windows before it
 * starts it: it names its package's real folder (`CODEX_MANAGED_PACKAGE_ROOT`), sets the one
 * variable of its package manager, and drops the two it hands on only where it replaces itself
 * with the program. Codex reads these to tell how it was installed.
 */
export function codexStartEnv(
  codex: CodexProgram,
  env: Readonly<Record<string, string>>,
  home: string | undefined,
): Record<string, string> {
  const started = codexEnv(env, home);
  if (codex.managed === undefined) return started;
  started.CODEX_MANAGED_PACKAGE_ROOT = codex.managed.root;
  for (const name of CODEX_MANAGED_BY) delete started[name];
  started[codex.managed.by === "pnpm" ? "CODEX_MANAGED_BY_PNPM" : "CODEX_MANAGED_BY_NPM"] = "1";
  delete started.OSC7577_TOKEN;
  delete started.PROGRAM_RESUME_TOKEN;
  return started;
}

/** The plans' short names the protocol names (its `PlanType`), less `unknown`: any other is not passed on. */
export const CODEX_PLANS: readonly string[] = [
  "free",
  "go",
  "plus",
  "pro",
  "prolite",
  "promax",
  "team",
  "self_serve_business_prolite",
  "self_serve_business_usage_based",
  "business",
  "ent26",
  "enterprise_cbp_automation",
  "enterprise_cbp_usage_based",
  "enterprise",
  "edu",
  "edu_plus",
  "edu_pro",
  "sci",
  "sci_plus",
] satisfies Exclude<PlanType, "unknown">[];

/** Codex's own sign-in, with no flags. */
export const CODEX_SIGN_IN: readonly string[] = ["login"];

/**
 * `codex` found by `findCodexProgram` with these arguments, in `cwd`, on `home` when one is named,
 * started directly (`codexStartEnv`).
 */
export function codexProgramLaunch(
  codex: CodexProgram,
  args: readonly string[],
  input: {
    readonly env: Readonly<Record<string, string>>;
    readonly home?: string;
    readonly cwd: string;
  },
): CodexLaunch {
  return {
    command: codex.path,
    args,
    cwd: input.cwd,
    env: codexStartEnv(codex, input.env, input.home),
  };
}

/**
 * The settings that hold a bot's rules on Codex, each one Codex reads at start, as its tool-less
 * calls already pass them (`CODEX_NO_TOOLS`, `noExtensions`): `shell` turns off both kinds of its
 * shell and its code runner; `web`, its web search; `mcp__<server>` turns off the server it is about
 * (`isAboutServer`), by that server's own name, when it is one of `listed` (the person's enabled
 * servers, as `codex mcp list` gave them) or the engine's own. Codex takes that setting for no other
 * server, and nothing else is held on Codex (`RULES_ENFORCED`): the adapter refuses a session given
 * more. `toolsOff` has, for a server of `listed`, every tool of it to turn off: Codex takes one list,
 * so the person's own are in it too.
 */
export function codexRuleArgs(
  rules: BotRules | undefined,
  listed: readonly string[],
  engineServer: boolean,
  toolsOff: ToolsOff = new Map(),
): string[] {
  if (rules === undefined) return [];
  const known = [...listed, ...(engineServer ? [TOOL_SERVER_NAME] : [])];
  const settings = rules.deny.flatMap((pattern) => {
    const kind = ruleKind(pattern);
    if (kind === "shell")
      return ["features.shell_tool=false", "features.unified_exec=false", "features.js_repl=false"];
    if (kind === "web")
      return [
        'web_search="disabled"',
        "tools.web_search=false",
        "features.web_search_request=false",
      ];
    if (kind !== "server") return [];
    // The name of one that can be turned off holds no `.` or `=`, so it can be a flag's key.
    return known
      .filter((name) => isAboutServer(pattern, name) && canTurnOff(name, known))
      .map((name) => `mcp_servers.${name}.enabled=false`);
  });
  for (const [name, tools] of toolsOff)
    settings.push(`mcp_servers.${name}.disabled_tools=${JSON.stringify(tools)}`);
  return settings.flatMap((setting) => ["-c", setting]);
}

/** The tools to turn off, by the tool server they are on. */
export type ToolsOff = ReadonlyMap<string, readonly string[]>;

/**
 * For a bot with rules or that asks before changes (`ownSettingsOnly`), the settings that keep
 * Codex to the person's own, hooks included: the bot's folder is untrusted for this start alone,
 * and no folder above it is searched.
 * Codex looks a folder up by its real path first, then as it is written.
 */
function codexFolderArgs({
  rules,
  cwd,
  permissionMode,
}: Pick<OpenSessionInput, "rules" | "cwd"> & Partial<OpenSessionInput>): string[] {
  if (!ownSettingsOnly("codex", rules, permissionMode === "ask")) return [];
  const real = existsSync(cwd) ? realpathSync.native(cwd) : cwd;
  const folders = [...new Set([real, cwd])].map(
    (folder) => `${JSON.stringify(folder)}={trust_level="untrusted"}`,
  );
  return ["-c", `projects={${folders.join(",")}}`, "-c", "project_root_markers=[]"];
}

/**
 * `codex app-server`, the `codex` to start (`codexToStart`), in the session's folder, with the
 * session's environment. Codex's home is set only when the session names one; otherwise it runs
 * on the person's own settings. With rules, `listed` is the person's enabled tool servers. A bot
 * that asks before changes has `asking`: Clawtrate's own hook before each command.
 */
export function codexLaunch(
  input: OpenSessionInput,
  codex: CodexProgram,
  listed: readonly string[] = [],
  toolsOff?: ToolsOff,
  asking?: Pick<Asking, "plan" | "url" | "token">,
): CodexLaunch {
  const args = ["app-server"];
  const env = codexStartEnv(codex, input.env, input.home);
  if (asking) {
    args.push(...askSettings(asking.plan, asking.url));
    env[HOOK_SERVER_TOKEN_VARIABLE] = asking.token;
    if (asking.plan.traces) {
      const traces = hookTraces(env.RUST_LOG);
      // The commands the agent runs keep what the person had.
      for (const name of Object.keys(traces))
        args.push("-c", `shell_environment_policy.set.${name}=${JSON.stringify(env[name] ?? "")}`);
      Object.assign(env, traces);
    }
  }
  if (input.toolServer) {
    // `-c` values are TOML; a JSON string is a valid TOML string.
    args.push(
      "-c",
      `mcp_servers.clawtrate.url=${JSON.stringify(input.toolServer.url)}`,
      "-c",
      `mcp_servers.clawtrate.bearer_token_env_var=${JSON.stringify(TOOL_SERVER_TOKEN_VARIABLE)}`,
      // This server's limit alone: a call that waits for a person outlasts Codex's own.
      "-c",
      `mcp_servers.clawtrate.tool_timeout_sec=${TOOL_CALL_LIMIT_MS / 1000}`,
      // Commands the agent runs inherit Codex's environment; this empties the token for them.
      // Codex adds a `-c` key to its table (`set`), so the person's own settings stay as they
      // are; an `exclude` list would replace theirs, and `filters` cannot sit beside one.
      "-c",
      `shell_environment_policy.set.${TOOL_SERVER_TOKEN_VARIABLE}=""`,
    );
    env[TOOL_SERVER_TOKEN_VARIABLE] = input.toolServer.bearerToken;
    // When asking, Codex puts every approval of a tool call as the elicitation that names its
    // server, tool and input (its default, which a person's settings can turn off), so the
    // adapter can tell the engine's own tools and say what each call wants to do.
    if (input.permissionMode === "ask") args.push("-c", "features.tool_call_mcp_elicitation=true");
  }
  // After the engine's server, so a rule can turn it off too.
  args.push(...codexRuleArgs(input.rules, listed, input.toolServer !== undefined, toolsOff));
  args.push(...codexFolderArgs(input));
  return {
    command: codex.path,
    args,
    cwd: input.cwd,
    env,
    ...(asking?.plan.traces && { traces: true }),
  };
}

/** The effort a task's name is asked at when no list says the model's lowest. */
export const CODEX_NAME_EFFORT = "low";
/**
 * The light families a task's name is asked of, as words in a model's id: Codex's list says no
 * size or price, so the first model of the list whose id holds one of these is taken.
 */
export const CODEX_LIGHT_FAMILIES: readonly string[] = ["luna", "mini", "nano"];

/**
 * The model and effort a task's name is asked of: the first model of the program's list, in its
 * order, whose id holds one of `CODEX_LIGHT_FAMILIES`; when none does or no list was read, the
 * bot's own model (the program's default when it has none). At the lowest effort that model
 * lists, its first; `CODEX_NAME_EFFORT` when no list says it, and none when the model lists none.
 */
export function codexNameModel(input: Pick<NameTaskInput, "model" | "models">): {
  model?: string;
  effort?: string;
} {
  const { models, model } = input;
  const light = models?.find((each) =>
    CODEX_LIGHT_FAMILIES.some((family) => each.id.toLowerCase().includes(family)),
  );
  const chosen = light?.id ?? model;
  if (models === undefined)
    return { ...(chosen === undefined ? {} : { model: chosen }), effort: CODEX_NAME_EFFORT };
  const entry = models.find((each) => (chosen === undefined ? each.isDefault : each.id === chosen));
  const effort = entry === undefined ? CODEX_NAME_EFFORT : entry.efforts[0];
  return {
    ...(chosen === undefined ? {} : { model: chosen }),
    ...(effort === undefined ? {} : { effort }),
  };
}
/** How long listing the person's tool servers may take before the name call goes on without. */
export const CODEX_TOOL_SERVER_LIST_MS = 10_000;

/** Plugins, apps and connectors bring tool servers of their own; these keep them off. */
const NO_PLUGINS = [
  "-c",
  "features.connectors=false",
  "-c",
  "features.plugins=false",
  "-c",
  "features.apps=false",
];

/** Where a one-call program runs, and with what. */
type CallPlace = Pick<NameTaskInput, "env" | "home" | "cwd" | "rules">;

/** `codex` with `args`, the `codex` to start (`codexToStart`). */
function codexCall(
  args: readonly string[],
  input: CallPlace,
  stdin: string,
  codex: CodexProgram,
): ProgramCall {
  const env = codexStartEnv(codex, input.env, input.home);
  return { command: codex.path, args, cwd: input.cwd, env, stdin };
}

/**
 * `codex mcp list --json`: the tool servers the person has set up, read before a name call; with
 * `every`, each one Codex has, whatever brought it.
 */
export function codexToolServerList(
  input: CallPlace,
  codex: CodexProgram,
  every = false,
): ProgramCall {
  const args = [...(every ? [] : NO_PLUGINS), ...codexFolderArgs(input), "mcp", "list", "--json"];
  return codexCall(args, input, "", codex);
}

/** `codex mcp get --json`: the person's settings of their tool server `name`. */
export function codexToolServerSettings(
  input: CallPlace,
  name: string,
  codex: CodexProgram,
): ProgramCall {
  const args = [...NO_PLUGINS, ...codexFolderArgs(input), "mcp", "get", name, "--json"];
  return codexCall(args, input, "", codex);
}

/** The tools those settings turn off; throws when they don't say, as a Codex that can't would not. */
export function disabledTools(stdout: string): string[] {
  const { disabled_tools: tools } = JSON.parse(stdout) as { disabled_tools?: unknown };
  if (tools === null) return [];
  if (Array.isArray(tools) && tools.every((each) => typeof each === "string")) return tools;
  throw new Error("Could not read the tools turned off");
}

/** Whether `stdout` is that list, each server with its name and whether it is enabled. */
export function isToolServerList(stdout: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return false;
  }
  return (
    Array.isArray(parsed) &&
    parsed.every((server: unknown) => {
      const { name, enabled } = (server ?? {}) as Record<string, unknown>;
      return typeof name === "string" && typeof enabled === "boolean";
    })
  );
}

/** The names of the enabled servers in that list; none when it cannot be read. */
export function enabledToolServers(stdout: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((server: unknown) => {
    if (typeof server !== "object" || server === null) return [];
    const { name, enabled } = server as Record<string, unknown>;
    return typeof name === "string" && name !== "" && enabled === true ? [name] : [];
  });
}

/**
 * One `codex exec` that answers with a task's name, with the prompt on stdin and the answer as
 * its last message on stdout: from the same `codex` and environment a session uses, the model and
 * effort `codexNameModel` picks from the list (a fixed one may not run on their sign-in) at
 * standard speed, so a model whose own default tier is the faster one does not run in it, nothing
 * saved (`--ephemeral`), a read-only sandbox, and no tools (`CODEX_NO_TOOLS`), hooks, plugins,
 * apps or connectors. No tool server is given to it, and each of the person's own,
 * `toolServers`, is turned off by name for this call: in one table (which adds to theirs, never
 * replaces it), and again one flag each for a name a flag can hold.
 */
export function codexNameCall(
  input: NameTaskInput,
  toolServers: readonly string[],
  codex: CodexProgram,
): ProgramCall {
  const args = codexExecArgs(toolServers, codexNameModel(input), [
    ...codexFolderArgs(input),
    ...CODEX_NO_TOOLS,
  ]);
  return codexCall(args, input, namePrompt(input.text), codex);
}

/**
 * Codex's own tools, each turned off by its setting for a question or a name: its shell (both
 * kinds), its freeform patch tool, image viewing and making, web search, its other agents and its
 * code runner.
 * The read-only sandbox holds what is left: nothing is written. Only settings a released Codex loads
 * are here: it refuses the whole call for one it rejects (`include_apply_patch_tool`,
 * `features.view_image_tool` and `tools.view_image`, as a signed-in Codex showed), and a question
 * must never run without them.
 */
export const CODEX_NO_TOOLS: readonly string[] = [
  "features.shell_tool=false",
  "features.unified_exec=false",
  "features.apply_patch_freeform=false",
  "features.view_image=false",
  'web_search="disabled"',
  "tools.web_search=false",
  "features.web_search_request=false",
  "features.multi_agent=false",
  "features.collab=false",
  "features.js_repl=false",
  "features.image_generation=false",
].flatMap((setting) => ["-c", setting]);

/**
 * One `codex exec` that answers a question, as `codexNameCall` asks for a name, on the model the
 * person chose at the requested effort or its own default. Each tool is off (`CODEX_NO_TOOLS`)
 * on top of the read-only sandbox: it answers from the prompt and any attached previews.
 */
export function codexAskCall(
  input: AskOnceInput,
  toolServers: readonly string[],
  codex: CodexProgram,
): ProgramCall {
  const args = codexExecArgs(toolServers, input, [
    "--json",
    ...CODEX_NO_TOOLS,
    // Codex sends the prompt and reply to this command independently of hooks.
    ...(input.skillSample ? ["-c", "notify=[]"] : []),
    ...(input.images ?? []).flatMap((_, index) => ["--image", previewName(index)]),
  ]);
  return codexCall(args, input, askPrompt(input.prompt, input.schema, input.images), codex);
}

/** Relative to the engine's private, temporary question folder. */
export const previewName = (index: number) => "preview-" + (index + 1) + ".png";

/** `notify`, the person's program for the end of a turn, is no hook to Codex: it has its own setting. */
const NO_HOOKS = [
  "-c",
  "features.codex_hooks=false",
  "-c",
  "features.hooks=false",
  "-c",
  "notify=[]",
];

/** Keep the same tool servers and plugins off on both kinds of question. */
function noExtensions(toolServers: readonly string[]) {
  const table = toolServers.map((name) => `${JSON.stringify(name)}={enabled=false}`).join(",");
  return [
    ...(toolServers.length === 0 ? [] : ["-c", `mcp_servers={${table}}`]),
    ...NO_PLUGINS,
    // A flag's key is split at each dot and its first "=".
    ...toolServers
      .filter((name) => !name.includes(".") && !name.includes("="))
      .flatMap((name) => ["-c", `mcp_servers.${name}.enabled=false`]),
  ];
}

export function imageEnvironment(env: Readonly<Record<string, string>>) {
  // Only what the program needs to find its installation, subscription home and temp directory.
  const keys = new Set([
    "PATH",
    "HOME",
    "CODEX_HOME",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "SYSTEMROOT",
    "COMSPEC",
    "PATHEXT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
  ]);
  return Object.fromEntries(
    Object.keys(env)
      .filter((name) => keys.has(name.toUpperCase()))
      .map((name) => [name, env[name]!]),
  );
}

export function imageLaunch(input: AskOnceInput, toolServers: string[], codex: CodexProgram) {
  return codexProgramLaunch(
    codex,
    [
      "app-server",
      ...noExtensions(toolServers),
      ...NO_HOOKS,
      ...CODEX_NO_TOOLS,
      "-c",
      'model_provider="openai"',
      "-c",
      "features.image_generation=true",
    ],
    input,
  );
}

/** `codex exec`'s arguments for one call, with `extra` settings ahead of the prompt's `-`. */
function codexExecArgs(
  toolServers: readonly string[],
  { model, effort }: { model?: string; effort?: string },
  extra: readonly string[],
): string[] {
  return [
    "exec",
    ...noExtensions(toolServers),
    "--ephemeral",
    "--skip-git-repo-check",
    "-s",
    "read-only",
    ...(model === undefined ? [] : ["-c", `model=${JSON.stringify(model)}`]),
    ...(effort === undefined ? [] : ["-c", `model_reasoning_effort=${JSON.stringify(effort)}`]),
    "-c",
    `service_tier="${CODEX_STANDARD_TIER}"`,
    ...NO_HOOKS,
    ...extra,
    "-",
  ];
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

/**
 * Windows finds only `.exe` and `.com` without a shell; npm installs a program as `<name>.cmd`. For
 * the ACP agents' programs alone: Codex is found by `codexOnWindows`. This looks in the same PATH
 * folders (`windowsPathFolders`), and gives back `command` as it is when nothing is found.
 */
export function resolveOnWindows(
  command: string,
  env: Readonly<Record<string, string>>,
  host: LaunchHost,
): string {
  const variable = (name: string) =>
    Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1];
  const extensions = (variable("PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  const named = win32.extname(command) === "" ? extensions : ["", ...extensions];
  const folders = command.includes("\\") || command.includes("/") ? [""] : windowsPathFolders(env);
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
 * A `.cmd` or `.bat` runs through `cmd.exe /d /s /c`, each argument quoted on its own; for the ACP
 * agents' programs alone. The quoting is ported from cross-spawn 7.0.6 (lib/util/escape.js,
 * lib/parse.js; MIT).
 */
export function windowsCommand(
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
