// How Codex is started. Nothing else in the adapter decides it.

import { win32 } from "node:path";
import type { AskOnceInput, NameTaskInput, OpenSessionInput } from "../adapter.ts";
import { askPrompt } from "../ask.ts";
import {
  isAt,
  isPackage,
  isProgram,
  isWithin,
  packageManifest,
  programOnPath,
  ProgramNotFoundError,
  THIS_HOST,
  windowsFind,
  type FoundProgram,
  type LaunchHost,
  type WindowsPackage,
} from "../find.ts";
import { namePrompt, type ProgramCall } from "../name.ts";
import { CODEX_STANDARD_TIER } from "./models.ts";
import type { PlanType } from "./protocol/PlanType.ts";

export { THIS_HOST, type FoundProgram, type LaunchHost };

/** The variable that carries the tool server's token to Codex, so it never sits on a command line. */
export const TOOL_SERVER_TOKEN_VARIABLE = "CLAWTRATE_TOOL_SERVER_TOKEN";

export interface CodexLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

/**
 * Each Windows processor's tag, as Codex publishes its program for it, and the folder its program
 * is in. Codex names that processor's package `@openai/codex-<tag>`.
 */
const CODEX_WINDOWS_TARGETS: Readonly<Record<string, readonly [string, string]>> = {
  x64: ["win32-x64", "x86_64-pc-windows-msvc"],
  arm64: ["win32-arm64", "aarch64-pc-windows-msvc"],
};

/** Where a package's `vendor` folder holds Codex's program: today's, then 0.100.0's. */
const CODEX_PROGRAM_FOLDERS = ["bin", "codex"];

/** Codex's own package, as its folders from `node_modules`. */
const CODEX_NAME = ["node_modules", "@openai", "codex"];

/** Whether `list` is `[value]`, and nothing more. */
const isOnly = (list: unknown, value: string): boolean =>
  Array.isArray(list) && list.length === 1 && list[0] === value;

/**
 * Whether `folder`, the package Codex's script finds for this processor as `@openai/codex-<tag>`,
 * is the one Codex's own package, in `codex`, names: `npm:@openai/codex@<version>-<tag>`. npm puts
 * it in a folder of that name; pnpm in a folder of Codex's own name, and links the name to it.
 * Either way Codex's manifest declares exactly that, for its own version, and that package's
 * manifest names `@openai/codex` at that version, for `win32` on this processor alone, so a package
 * an earlier or interrupted install left is none. Codex's manifest is read first, so no other is
 * read unless it declares one.
 */
function isCodexPlatform(
  folder: string,
  codex: string,
  [tag, arch]: readonly [string, string],
  host: LaunchHost,
): boolean {
  const name = `codex-${tag}`;
  if (
    !isPackage(folder, ["node_modules", "@openai", name], host) &&
    !isPackage(folder, CODEX_NAME, host)
  )
    return false;
  if (!isPackage(codex, CODEX_NAME, host)) return false;
  const own = packageManifest(codex, host);
  if (own?.name !== "@openai/codex" || typeof own.version !== "string") return false;
  const version = `${own.version}-${tag}`;
  const declared = own.optionalDependencies;
  if (
    typeof declared !== "object" ||
    declared === null ||
    (declared as Record<string, unknown>)[`@openai/${name}`] !== `npm:@openai/codex@${version}`
  )
    return false;
  const platform = packageManifest(folder, host);
  return (
    platform?.name === "@openai/codex" &&
    platform.version === version &&
    isOnly(platform.os, "win32") &&
    isOnly(platform.cpu, arch)
  );
}

/**
 * Codex's npm package: its launchers start `bin\codex.js`, which starts the program in this
 * processor's package, found as Node finds a package from that script's real folder, or else in
 * its own `vendor` folder. Either package is the one Codex's names where the file system resolves
 * it (`isCodexPlatform`, `isPackage`), never another a link leads to, and the processor's is inside
 * the launcher's fences before its manifest, or Codex's, is read. The program is in one of
 * `CODEX_PROGRAM_FOLDERS` there, in that very place (`isAt`), and is none when both hold one, as
 * no install lays out.
 */
const CODEX_PACKAGE: WindowsPackage = {
  entry: [...CODEX_NAME, "bin", "codex.js"],
  script: true,
  program: (entry, host, inFences) => {
    const arch = host.arch ?? process.arch;
    const target = CODEX_WINDOWS_TARGETS[arch];
    if (target === undefined) return undefined;
    const [tag, triple] = target;
    const programIn = (folder: string): string | undefined => {
      const places = CODEX_PROGRAM_FOLDERS.map((each) => ["vendor", triple, each, "codex.exe"]);
      const found = places.filter((names) => host.exists(win32.join(folder, ...names)));
      if (found.length !== 1) return undefined;
      const program = win32.join(folder, ...found[0]!);
      return isWithin(folder, program, host) && isAt(folder, found[0]!, program, host)
        ? program
        : undefined;
    };
    const scripts = win32.dirname(entry);
    const codex = win32.dirname(scripts);
    for (let folder = scripts; ; folder = win32.dirname(folder)) {
      const platform = win32.join(folder, "node_modules", "@openai", `codex-${tag}`);
      if (
        win32.basename(folder).toLowerCase() !== "node_modules" &&
        host.exists(win32.join(platform, "package.json"))
      )
        return inFences(platform) && isCodexPlatform(platform, codex, [tag, arch], host)
          ? programIn(platform)
          : undefined;
      if (win32.dirname(folder) === folder)
        return isPackage(codex, CODEX_NAME, host) ? programIn(codex) : undefined;
    }
  },
};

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
 * What Codex's launcher script (`bin/codex.js`, as 0.177.3 publishes it) takes out of the
 * environment before it starts Codex's program on Windows: its package's folder and the four
 * package managers' marks, which it then sets again, and a terminal's resume tokens, which only a
 * program that takes the script's place may keep.
 */
const CODEX_LAUNCHER_CLEARS = [
  "CODEX_MANAGED_PACKAGE_ROOT",
  "CODEX_MANAGED_BY_NPM",
  "CODEX_MANAGED_BY_BUN",
  "CODEX_MANAGED_BY_PNPM",
  "CODEX_MANAGED_BY_VITE_PLUS",
  "OSC7577_TOKEN",
  "PROGRAM_RESUME_TOKEN",
];
/** The mark that script sets to `1` for the package manager that installed Codex. */
const CODEX_MANAGED_BY = { npm: "CODEX_MANAGED_BY_NPM", pnpm: "CODEX_MANAGED_BY_PNPM" } as const;

/**
 * `env` as Codex's launcher script hands it to Codex's program on Windows, for a program that
 * npm's or pnpm's launcher led to: without any name the script clears, in any case, then with
 * `CODEX_MANAGED_PACKAGE_ROOT`, Codex's package as the file system resolves it, and the mark of
 * the manager that wrote the launcher. Codex reads them to tell how it was installed and how it is
 * updated. A program found as itself, and any program elsewhere, gets `env` as it is.
 */
export function codexProgramEnv(
  env: Readonly<Record<string, string>>,
  codex: FoundProgram,
): Record<string, string> {
  const { launcher } = codex;
  if (launcher === undefined) return { ...env };
  const kept = Object.entries(env).filter(
    ([name]) => !CODEX_LAUNCHER_CLEARS.includes(name.toUpperCase()),
  );
  return {
    ...Object.fromEntries(kept),
    CODEX_MANAGED_PACKAGE_ROOT: launcher.root,
    [CODEX_MANAGED_BY[launcher.manager]]: "1",
  };
}

/** What a start of `codex` runs with: Codex's home (`codexEnv`), then its launcher's (`codexProgramEnv`). */
function startEnv(
  input: { readonly env: Readonly<Record<string, string>>; readonly home?: string },
  codex: FoundProgram,
): Record<string, string> {
  return codexProgramEnv(codexEnv(input.env, input.home), codex);
}

/**
 * The `codex` a session would start, as the system would find it: `codexPath`, or the first on the
 * session's PATH; on Windows, the program it is or its launcher leads to, with that launcher
 * (`windowsFind`), and `codexPath` only as a path naming its drive or share, never looked for on
 * the PATH. Undefined when there is none.
 */
export async function findCodexProgram(
  env: Readonly<Record<string, string>>,
  codexPath?: string,
  host: LaunchHost = THIS_HOST,
): Promise<FoundProgram | undefined> {
  if (host.platform === "win32")
    return windowsFind(codexPath ?? "codex", env, host, CODEX_PACKAGE, codexPath !== undefined);
  const command =
    codexPath === undefined
      ? await programOnPath("codex", env)
      : (await isProgram(codexPath))
        ? codexPath
        : undefined;
  return command === undefined ? undefined : { command };
}

/** The program `findCodexProgram` finds. */
export async function findCodex(
  env: Readonly<Record<string, string>>,
  codexPath?: string,
  host: LaunchHost = THIS_HOST,
): Promise<string | undefined> {
  return (await findCodexProgram(env, codexPath, host))?.command;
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
 * with its launcher's environment (`codexProgramEnv`).
 */
export function codexProgramLaunch(
  codex: FoundProgram,
  args: readonly string[],
  input: {
    readonly env: Readonly<Record<string, string>>;
    readonly home?: string;
    readonly cwd: string;
  },
): CodexLaunch {
  return { command: codex.command, args, cwd: input.cwd, env: startEnv(input, codex) };
}

/**
 * `codex app-server` started as `codex`: the program `codexSessionLaunch` found, with its
 * launcher's environment (`codexProgramEnv`), or the name a recording's transport is given. In the
 * session's folder, with the session's environment. Codex's home is set only when the session
 * names one; otherwise it runs on the person's own settings.
 */
export function codexLaunch(
  input: OpenSessionInput,
  codex: string | FoundProgram = "codex",
): CodexLaunch {
  const found = typeof codex === "string" ? { command: codex } : codex;
  const args = ["app-server"];
  const env = startEnv(input, found);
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
    // When asking, Codex puts every approval of a tool call as the elicitation that names its
    // server, tool and input (its default, which a person's settings can turn off), so the
    // adapter can tell the engine's own tools and say what each call wants to do.
    if (input.permissionMode === "ask") args.push("-c", "features.tool_call_mcp_elicitation=true");
  }
  return { command: found.command, args, cwd: input.cwd, env };
}

/**
 * A session's `codexLaunch` of the `codex` `findCodexProgram` finds. It is looked for once, and
 * the very program found is started, with its launcher's environment: never a bare name, which
 * Windows would look for in the bot's folder first. None found throws `ProgramNotFoundError`.
 */
export async function codexSessionLaunch(
  input: OpenSessionInput,
  codexPath?: string,
  host: LaunchHost = THIS_HOST,
): Promise<CodexLaunch> {
  const codex = await findCodexProgram(input.env, codexPath, host);
  if (codex === undefined)
    throw new ProgramNotFoundError("Codex is not installed: there is no `codex` on the PATH");
  return codexLaunch(input, codex);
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
type CallPlace = Pick<NameTaskInput, "env" | "home" | "cwd">;

/**
 * The `codex` a question or task name starts, from the person's PATH (or `codexPath`, on Windows a path
 * naming its drive or share), as this host starts it. On Windows the program `windowsFind` finds,
 * with the launcher that led to it, never a bare name, which Windows would look for in the bot's
 * folder first; none found throws `ProgramNotFoundError`. Looked for once, so the list and the
 * one-call program start the very same program, with the same environment.
 */
export function codexNameProgram(
  input: NameTaskInput | AskOnceInput,
  codexPath?: string,
  host: LaunchHost = THIS_HOST,
): FoundProgram {
  const named = codexPath ?? "codex";
  if (host.platform !== "win32") return { command: named };
  const env = codexEnv(input.env, input.home);
  const program = windowsFind(named, env, host, CODEX_PACKAGE, codexPath !== undefined);
  if (program === undefined)
    throw new ProgramNotFoundError("Codex is not installed: there is no `codex` on the PATH");
  return program;
}

/**
 * `codex` with `args`: the `codexNameProgram` given, as it is, never looked for again, with its
 * launcher's environment.
 */
function codexCall(
  args: readonly string[],
  input: CallPlace,
  stdin: string,
  codex: FoundProgram,
): ProgramCall {
  return { command: codex.command, args, cwd: input.cwd, env: startEnv(input, codex), stdin };
}

/** `codex mcp list --json`: the tool servers the person has set up, read before a name call. */
export function codexToolServerList(input: CallPlace, codex: FoundProgram): ProgramCall {
  return codexCall([...NO_PLUGINS, "mcp", "list", "--json"], input, "", codex);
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
 * its last message on stdout: from `codex` (`codexNameProgram`, which the list starts too) and the
 * environment a session uses, the model and
 * effort `codexNameModel` picks from the list (a fixed one may not run on their sign-in) at
 * standard speed, so a model whose own default tier is the faster one does not run in it, nothing
 * saved (`--ephemeral`), a
 * read-only sandbox, and no hooks, plugins, apps or connectors. No tool server is given to it, and
 * each of the person's own, `toolServers`, is turned off by name for this call: in one table
 * (which adds to theirs, never replaces it), and again one flag each for a name a flag can hold.
 */
export function codexNameCall(
  input: NameTaskInput,
  codex: FoundProgram,
  toolServers: readonly string[] = [],
): ProgramCall {
  const args = codexExecArgs(toolServers, codexNameModel(input), []);
  return codexCall(args, input, namePrompt(input.text), codex);
}

/**
 * Codex's own tools, each turned off by its setting for a question: its shell (both kinds), its
 * freeform patch tool, image viewing, web search, its other agents and its code runner. The
 * read-only sandbox holds what is left: nothing is written. Only settings a released Codex loads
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
].flatMap((setting) => ["-c", setting]);

/**
 * One `codex exec` that answers a question, as `codexNameCall` asks for a name, on the model the
 * person chose at the requested effort or its own default. Each tool is off (`CODEX_NO_TOOLS`)
 * on top of the read-only sandbox: it answers from the prompt and any attached previews.
 */
export function codexAskCall(
  input: AskOnceInput,
  codex: FoundProgram,
  toolServers: readonly string[] = [],
): ProgramCall {
  const args = codexExecArgs(toolServers, input, [
    "--json",
    ...CODEX_NO_TOOLS,
    "-c",
    "features.image_generation=false",
    ...(input.images ?? []).flatMap((_, index) => ["--image", previewName(index)]),
  ]);
  return codexCall(args, input, askPrompt(input.prompt, input.schema, input.images), codex);
}

/** Relative to the engine's private, temporary question folder. */
export const previewName = (index: number) => "preview-" + (index + 1) + ".png";

const NO_HOOKS = ["-c", "features.codex_hooks=false", "-c", "features.hooks=false"];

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

/** `codex app-server` for one illustration: the `codexNameProgram` given, never looked for again. */
export function imageLaunch(input: AskOnceInput, codex: FoundProgram, toolServers: string[]) {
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
