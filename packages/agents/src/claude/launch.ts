// How Claude Code is started. Everything about the start is in this one file, so it can be changed
// in one place if the rules for running Claude Code change. Claude Code is driven through
// Anthropic's Agent SDK (`@anthropic-ai/claude-agent-sdk`, pinned to one version in package.json),
// whose `query` starts the program with these options:
// - pathToClaudeCodeExecutable: always the person's own installed `claude`, never the program
//   that ships inside the SDK's package (those are not even installed). An explicit path must be
//   absolute: the program starts in the bot's folder, which the bot's agent can write.
// - cwd: the bot's folder, where Claude Code works.
// - env: the environment the session was opened with, plus CLAUDE_CODE_STARTUP_FAILURE_RESULTS,
//   which makes Claude Code report a failed start (such as a conversation to resume that is gone)
//   as a result message rather than only on standard error. CLAUDE_CONFIG_DIR is set only when the
//   session names a home: then Claude Code runs on that folder's settings and sign-in, otherwise
//   on the person's own. Nothing here opens either.
// - systemPrompt: Claude Code's own instructions, with the bot's instructions appended.
// - settingSources: the person's, the project's and the local settings, written out rather than
//   left to the SDK's default, so the person's tool servers, skills and plugins load. Know that
//   `project` and `local` mean the settings files in the bot's own folder apply, and the bot's
//   agent can write that folder: what it writes there applies from its next start.
// - permissionMode: the bot never asks (bypassPermissions) unless asking is turned on, which is
//   Claude Code's own asking mode (default). Only modes Claude Code enforces itself are offered.
// - canUseTool: installed in every mode, for questions to the person and, when asking, approvals.
// - stderr: read only to recognise known failures; never passed on.
// - includePartialMessages: the reply's text arrives as it is written.
// - resume: the conversation to carry on, when there is one; otherwise Claude Code starts one.
// - model, effort: only when the bot names them.
// - mcpServers with mcpServersDelivery "initialize": the bot's tool server, sent in the start
//   request over Claude Code's standard input, so its token is never in the program's arguments
//   or environment, and the first prompt waits until Claude Code has taken the server.
//
// A task's name is asked of the same `claude` in one print-mode call (`claudeNameCall`), run
// directly rather than through the SDK: the session's environment as given, the small model, no
// tools (`--tools ""`), no hooks, no slash commands, no tool servers (`--strict-mcp-config` with
// none given, left out where a managed tool-server file already decides them and would make
// Claude Code refuse it), nothing saved (`--no-session-persistence`, left out on a version that
// refuses it), JSON output, the prompt on stdin.

import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import type {
  CanUseTool,
  EffortLevel,
  Options,
  PermissionMode as ClaudeMode,
  SDKControlInterruptResponse,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { NameTaskInput, OpenSessionInput, PermissionMode } from "../adapter.ts";
import { namePrompt, type ProgramCall } from "../name.ts";

/** What the adapter uses of the SDK's `Query`. */
export interface QueryLike extends AsyncIterable<SDKMessage> {
  /**
   * `cancelQueued` is in the SDK's implementation (it sends the interrupt's `cancel_queued`) but
   * not in its declared signature; a Claude Code that does not offer it leaves queued messages.
   */
  interrupt(options?: {
    readonly cancelQueued?: boolean;
  }): Promise<SDKControlInterruptResponse | undefined>;
  /** In the SDK's implementation (`cancel_async_message`), not in its declared types. */
  cancelAsyncMessage?(uuid: string): Promise<boolean>;
  close(): void;
}

export interface QueryInput {
  readonly prompt: AsyncIterable<SDKUserMessage>;
  readonly options: Options;
}

/** The SDK's `query`, or a stand-in for it. */
export type RunQuery = (input: QueryInput) => QueryLike;

/** The SDK's own `query`, loaded only when a session opens, so loading this package never loads it. */
export async function loadQuery(): Promise<RunQuery> {
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  return query;
}

export const CLAUDE_PERMISSION_MODES: readonly PermissionMode[] = ["full-access", "ask"];

function claudeMode(mode: PermissionMode = "full-access"): ClaudeMode {
  if (mode === "full-access") return "bypassPermissions";
  if (mode === "ask") return "default";
  throw new Error(`Claude Code does not offer the "${mode}" permission mode`);
}

const EFFORTS: readonly string[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] satisfies EffortLevel[];

/**
 * The `claude` to start: the absolute path given, or else the first `claude` on the session's PATH
 * that is a file Claude Code could be started from. This is also the program `readClaudeStatus` asks.
 */
export async function findClaude(
  env: Readonly<Record<string, string>>,
  explicitPath?: string,
): Promise<string> {
  if (explicitPath !== undefined && !isAbsolute(explicitPath)) {
    throw new Error(`Claude Code's path must be absolute, not ${explicitPath}`);
  }
  const name = process.platform === "win32" ? "claude.exe" : "claude";
  const path = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";
  const candidates =
    explicitPath === undefined
      ? path
          .split(delimiter)
          .filter((dir) => isAbsolute(dir))
          .map((dir) => join(dir, name))
      : [explicitPath];
  for (const candidate of candidates) {
    if (await isProgram(candidate)) return candidate;
  }
  throw new Error(
    explicitPath === undefined
      ? "Claude Code is not installed: there is no `claude` on the PATH"
      : `Claude Code was not found at ${explicitPath}`,
  );
}

/** A regular file that may be executed: a folder passes `X_OK` too. */
async function isProgram(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The variable Claude Code reads its configuration folder from: its settings and sign-in. */
export const CLAUDE_HOME_VARIABLE = "CLAUDE_CONFIG_DIR";

/** The environment with Claude Code's folder set to `home`, when there is one; every start uses it. */
export function claudeEnv(
  env: Readonly<Record<string, string>>,
  home: string | undefined,
): Record<string, string> {
  return home === undefined ? { ...env } : { ...env, [CLAUDE_HOME_VARIABLE]: home };
}

/** The name Claude Code knows the bot's tool server by. */
export const TOOL_SERVER_NAME = "clawtrate";

export interface QueryCallbacks {
  readonly canUseTool: CanUseTool;
  readonly stderr: (data: string) => void;
}

/** The options `query` is started with. `resumeSessionId` absent starts a new conversation. */
export function queryOptions(
  input: OpenSessionInput,
  executable: string,
  callbacks: QueryCallbacks,
): Options {
  const permissionMode = claudeMode(input.permissionMode);
  if (input.effort !== undefined && !EFFORTS.includes(input.effort)) {
    throw new Error(`Claude Code has no "${input.effort}" effort`);
  }
  const server = input.toolServer;
  return {
    pathToClaudeCodeExecutable: executable,
    cwd: input.cwd,
    env: { ...claudeEnv(input.env, input.home), CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1" },
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      ...(input.instructions === "" ? {} : { append: input.instructions }),
    },
    settingSources: ["user", "project", "local"],
    permissionMode,
    ...(permissionMode === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
    canUseTool: callbacks.canUseTool,
    stderr: callbacks.stderr,
    includePartialMessages: true,
    ...(input.resumeSessionId === undefined ? {} : { resume: input.resumeSessionId }),
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.effort === undefined ? {} : { effort: input.effort as EffortLevel }),
    ...(server === undefined
      ? {}
      : {
          mcpServers: {
            [TOOL_SERVER_NAME]: {
              type: "http",
              url: server.url,
              headers: { Authorization: `Bearer ${server.bearerToken}` },
            },
          },
          mcpServersDelivery: "initialize",
        }),
  };
}

/** The small model a task's name is asked of. */
export const CLAUDE_NAME_MODEL = "claude-haiku-5-5";

/** Where an administrator's tool-server file for every Claude Code on this computer is kept. */
export const MANAGED_TOOL_SERVERS_PATH =
  process.platform === "darwin"
    ? "/Library/Application Support/ClaudeCode/managed-mcp.json"
    : process.platform === "win32"
      ? "C:\\Program Files\\ClaudeCode\\managed-mcp.json"
      : "/etc/claude-code/managed-mcp.json";

/** Whether the file exists; it is never read. */
export async function hasManagedToolServers(path = MANAGED_TOOL_SERVERS_PATH): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

export const NO_SESSION_PERSISTENCE = "--no-session-persistence";
/** What a Claude Code too old for the flag prints on stderr; the call is made again without it. */
export const NO_SESSION_PERSISTENCE_REFUSED = `error: unknown option '${NO_SESSION_PERSISTENCE}'`;

/**
 * One print-mode call of `executable` that answers with a task's name. `managedToolServers`: an
 * administrator's file decides the tool servers, and Claude Code refuses `--strict-mcp-config`
 * beside it. `saveless`: false for a version that refuses `--no-session-persistence`.
 */
export function claudeNameCall(
  input: NameTaskInput,
  executable: string,
  options: { readonly managedToolServers: boolean; readonly saveless: boolean },
): ProgramCall {
  return {
    command: executable,
    args: [
      "-p",
      "--output-format",
      "json",
      "--model",
      CLAUDE_NAME_MODEL,
      "--tools",
      "",
      "--settings",
      JSON.stringify({ disableAllHooks: true }),
      "--disable-slash-commands",
      ...(options.saveless ? [NO_SESSION_PERSISTENCE] : []),
      ...(options.managedToolServers ? [] : ["--strict-mcp-config"]),
      "--permission-mode",
      "dontAsk",
    ],
    cwd: input.cwd,
    env: claudeEnv(input.env, input.home),
    stdin: namePrompt(input.text),
  };
}

/** The reply in a print-mode call's JSON: its result, or nothing when it failed or printed none. */
export function claudeNameOf(stdout: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  // `--verbose` makes it a list of messages that ends with the result.
  const result: unknown = Array.isArray(parsed) ? parsed.at(-1) : parsed;
  if (typeof result !== "object" || result === null) return undefined;
  const { type, is_error: failed, result: text } = result as Record<string, unknown>;
  return type === "result" && failed !== true && typeof text === "string" ? text : undefined;
}
