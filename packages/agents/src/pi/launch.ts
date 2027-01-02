// How pi is found and started, and which of its versions a bot runs on, as pi's own documentation
// and source describe them (pi.dev/docs: cli, rpc, sessions, security, windows; its package
// @earendil-works/pi-coding-agent). No run of a real pi settled any of it: a stand-in program
// (`test/pi/fake-pi.mjs`) has its shape for the checks.
//
// - pi is a Node program. npm links `pi` to its package's `dist/bundle/cli.js`; on Windows it
//   writes a `pi.cmd` that starts that script with Node. Its own installer can instead write a
//   launcher of its own, which starts another Node program that starts pi.
// - `pi --version` prints the version alone. Its package was `@mariozechner/pi-coding-agent` up to
//   0.73, which is no longer updated.
// - Its settings, sign-ins and conversations are in `~/.pi/agent`, or the folder
//   `PI_CODING_AGENT_DIR` names. Nothing here reads in it.

import { win32 } from "node:path";
import type { OpenSessionInput, ProgramLaunch } from "../adapter.ts";
import { isFrom } from "../acp/protocol.ts";
import { THIS_HOST, windowsCommand, type LaunchHost } from "../codex/launch.ts";
import {
  endsWith,
  isProgram,
  isQualified,
  launchedFile,
  programNeedsLine,
  programOnPath,
  THESE_FILES,
  windowsPathFolders,
  type ProgramNeeds,
  type WindowsFiles,
} from "../find.ts";

/** pi's name in a message. */
export const PI_NAME = "pi";
/** Its program's name on the PATH. */
export const PI_PROGRAM = "pi";
/** The variable pi reads the folder of its settings, sign-ins and conversations from. */
export const PI_HOME_VARIABLE = "PI_CODING_AGENT_DIR";
/** The first version a bot runs on. */
export const PI_FIRST = "1.5.1";
/** The first version of its current package; one before it is of the old one. */
export const PI_PACKAGE_FIRST = "0.74.0";
/** The first numbers of a version this adapter was written for; a later one is not run. */
export const PI_MAJORS: readonly number[] = [1];
/** What the person reads of a pi of its old package. */
export const PI_OLD_PACKAGE_LINE =
  "This pi comes from its old package, which no longer updates. Install @earendil-works/pi-coding-agent to use this bot.";

/** pi's script below `node_modules`, the one npm's and pnpm's `pi.cmd` start with Node. */
const PI_SCRIPT = [
  "node_modules",
  "@earendil-works",
  "pi-coding-agent",
  "dist",
  "bundle",
  "cli.js",
];

/**
 * The thinking levels pi takes by name (`--thinking`, `set_thinking_level`). A model offers some of
 * them, as pi lists them for it.
 */
export const PI_THINKING_LEVELS: readonly string[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/** A conversation's id as pi takes it (`--session-id`): its own check of one, as its source has it. */
const SESSION_ID = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/u;
/** A provider's name, and a model's id after it: no space, control character or leading "-". */
const PROVIDER = /^[A-Za-z0-9][\w.@-]*$/u;
// eslint-disable-next-line no-control-regex
const MODEL_ID = /^[^\s\u0000-\u001f\u007f-][^\s\u0000-\u001f\u007f]*$/u;

/** Whether pi takes `id` as a conversation's id. */
export const isPiSessionId = (id: string): boolean => id.length <= 256 && SESSION_ID.test(id);

/**
 * A model as pi names it, `provider/id`, split at its first "/": undefined for anything else, as
 * one that pi would read as an option or a pattern of models.
 */
export function piModelOf(
  model: string,
): { readonly provider: string; readonly modelId: string } | undefined {
  const at = model.indexOf("/");
  if (at <= 0) return undefined;
  const provider = model.slice(0, at);
  const modelId = model.slice(at + 1);
  return PROVIDER.test(provider) && MODEL_ID.test(modelId) ? { provider, modelId } : undefined;
}

/** What a version said by `pi --version` can't run, and the line for the person; none when it runs. */
export function piCannot(
  version: string,
): { readonly needs: ProgramNeeds; readonly line: string } | undefined {
  const runs = isFrom(version, PI_FIRST);
  if (runs === undefined) return { needs: "version", line: programNeedsLine(PI_NAME, "version") };
  if (runs) return undefined;
  const current = isFrom(version, PI_PACKAGE_FIRST);
  return { needs: "runs", line: current ? programNeedsLine(PI_NAME, "runs") : PI_OLD_PACKAGE_LINE };
}

/** pi as a start takes it: the program started, and pi's script when that program is Node. */
export interface PiProgram {
  readonly path: string;
  /** pi's own script, the first argument Node is given, when a launcher of npm's led to it. */
  readonly script?: string;
}

/**
 * The pi a session starts: `programPath` alone when it is given, or the first on the session's
 * PATH. On Windows only a folder that names its drive or share is looked in, never the current one
 * or a bot's: `pi.exe` as it is, else `pi.cmd`. When that is npm's or pnpm's launcher of pi's own
 * script, Node is started with the script, so a stop ends pi and not `cmd.exe`: the Node beside the
 * launcher, as the launcher would take it, else the first on the PATH. Any other launcher is
 * started as it is, and a stop ends everything it started.
 */
export async function findPi(
  env: Readonly<Record<string, string>>,
  programPath?: string,
  host: LaunchHost = THIS_HOST,
  files: WindowsFiles = THESE_FILES,
): Promise<PiProgram | undefined> {
  if (host.platform !== "win32") {
    if (programPath !== undefined)
      return (await isProgram(programPath)) ? { path: programPath } : undefined;
    const found = await programOnPath(PI_PROGRAM, env);
    return found === undefined ? undefined : { path: found };
  }
  if (programPath !== undefined) {
    if (!isQualified(programPath) || !(await files.isFile(programPath))) return undefined;
    return (await nodeAndScript(programPath, env, files)) ?? { path: programPath };
  }
  for (const folder of windowsPathFolders(env)) {
    const direct = win32.join(folder, `${PI_PROGRAM}.exe`);
    if (await files.isFile(direct)) return { path: direct };
    const launcher = win32.join(folder, `${PI_PROGRAM}.cmd`);
    if (await files.isFile(launcher))
      return (await nodeAndScript(launcher, env, files)) ?? { path: launcher };
  }
  return undefined;
}

/** Node and pi's script, where `launcher` is npm's or pnpm's `pi.cmd`; undefined for any other. */
async function nodeAndScript(
  launcher: string,
  env: Readonly<Record<string, string>>,
  files: WindowsFiles,
): Promise<PiProgram | undefined> {
  if (!/\.cmd$/iu.test(launcher)) return undefined;
  const script = await launchedFile(launcher, "script", files);
  if (script === undefined || !endsWith(script.real, PI_SCRIPT)) return undefined;
  for (const folder of [win32.dirname(launcher), ...windowsPathFolders(env)]) {
    const node = win32.join(folder, "node.exe");
    if (await files.isFile(node)) return { path: node, script: script.real };
  }
  return undefined;
}

/**
 * `program` started with `args` in the session's folder with the session's environment, and the
 * folder `home` through pi's own variable. A launcher runs through `cmd.exe`, each argument quoted.
 */
export function piLaunch(
  program: PiProgram,
  args: readonly string[],
  input: Pick<OpenSessionInput, "cwd" | "env" | "home">,
  host: LaunchHost = THIS_HOST,
): ProgramLaunch {
  const env: Record<string, string> = { ...input.env };
  if (input.home !== undefined) env[PI_HOME_VARIABLE] = input.home;
  for (const [name, value] of Object.entries(env)) {
    if (name.includes("\0") || value.includes("\0"))
      throw new Error(`the environment variable ${name.replaceAll("\0", "")} holds a NUL byte`);
  }
  if (args.some((arg) => arg.includes("\0"))) throw new Error("an argument holds a NUL byte");
  if (program.path.includes("\0") || input.cwd.includes("\0"))
    throw new Error("the program or its folder holds a NUL byte");
  const all = program.script === undefined ? args : [program.script, ...args];
  if (host.platform !== "win32") return { command: program.path, args: all, cwd: input.cwd, env };
  return { ...windowsCommand(program.path, all, env), cwd: input.cwd, env };
}

/** What a session's start says, beside the conversation's id. */
export interface PiStart {
  /** The conversation pi opens, or begins under that id when it has none. */
  readonly sessionId: string;
  /** `provider/id`, as `piModelOf` takes it. */
  readonly model?: string;
  /** One of `PI_THINKING_LEVELS`. */
  readonly effort?: string;
  /** The file of the bot's instructions, which pi adds to its own. */
  readonly instructions?: string;
  /** The extension that gives pi the engine's tools (`PI_TOOLS_EXTENSION`). */
  readonly tools?: string;
}

/**
 * pi's own MCP support, by the name it loads it under (`builtInExtensions` in pi's
 * `packages/coding-agent/src/extensions/index.ts`, the same from 1.5.1 to 1.12.0). It connects the
 * tool servers registered with it. Named with `--extension`, it loads whatever pi's settings say
 * (`package-manager.ts`): only `--no-mcp` would stop it, and a session never passes that.
 */
export const PI_MCP_EXTENSION = "builtin:mcp";

/**
 * A session's arguments: pi on its standard input and output, with none of the folder's own pi
 * settings, extensions, tool servers, skills or prompts (`--no-approve`), and none of the
 * `AGENTS.md` or `CLAUDE.md` files of the folder, the folders above it or pi's own
 * (`--no-context-files`): pi takes only the first of them in a folder, so the engine hands it the
 * bot's instructions instead (`instructions`), in the conversation of
 * `sessionId`. A model or a level that pi would not read as one is left out, and the turn says so.
 * With the engine's tools none of the person's own extensions load (`--no-extensions`), as pi gives
 * each extension every registered tool server, the key to the engine's included
 * (`pi.getMcpServers()`). Of pi's own only its MCP support loads then, by name, beside the
 * engine's: a name pi doesn't know would stop it starting.
 */
export function piSessionArgs(start: PiStart): string[] {
  const model = start.model === undefined ? undefined : piModelOf(start.model);
  const effort =
    start.effort !== undefined && PI_THINKING_LEVELS.includes(start.effort)
      ? start.effort
      : undefined;
  return [
    "--mode",
    "rpc",
    "--no-approve",
    "--no-context-files",
    "--session-id",
    start.sessionId,
    ...(model === undefined ? [] : ["--model", `${model.provider}/${model.modelId}`]),
    ...(effort === undefined ? [] : ["--thinking", effort]),
    ...(start.instructions === undefined ? [] : ["--append-system-prompt", start.instructions]),
    ...(start.tools === undefined
      ? []
      : ["--no-extensions", "--extension", PI_MCP_EXTENSION, "--extension", start.tools]),
  ];
}

/**
 * A look's run of pi over RPC: as a session's, but saving nothing and starting none of the
 * person's own tool servers.
 */
export const PI_LOOK_ARGS: readonly string[] = [
  "--mode",
  "rpc",
  "--no-approve",
  "--no-session",
  "--no-mcp",
];

/** pi's own list of the models it can run, which says when there is none. */
export const PI_LIST_ARGS: readonly string[] = ["--no-approve", "--no-mcp", "--list-models"];

/** What pi's list says first when it can run no model: no provider is signed in. */
const NO_MODELS = "No models available";

/** Whether pi's list (`PI_LIST_ARGS`) says it can run no model; nothing else of it is read. */
export function listsNoModels(stdout: string): boolean {
  const first = stdout
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line !== "");
  return first !== undefined && first.startsWith(NO_MODELS);
}

/**
 * pi's own check of one provider's sign-in, which never renews one, prints none and reads nothing
 * of the project: only whether it is ready.
 */
export const piAuthCheckArgs = (provider: string): readonly string[] => [
  "auth",
  "check",
  "--provider",
  provider,
  "--json",
  "--no-refresh",
];

/**
 * Whether pi's check (`piAuthCheckArgs`) says the provider has no sign-in: true only for its own
 * `not_ready` for want of one; undefined for anything else.
 */
export function signedOutBy(stdout: string): boolean | undefined {
  let said: unknown;
  try {
    said = JSON.parse(stdout.trim());
  } catch {
    return undefined;
  }
  if (typeof said !== "object" || said === null) return undefined;
  const { status, reason } = said as Record<string, unknown>;
  if (status === "ready") return false;
  const missing = reason === "credentials_not_configured" || reason === "credential_not_available";
  return status === "not_ready" && missing ? true : undefined;
}
