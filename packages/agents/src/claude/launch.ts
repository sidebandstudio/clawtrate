// How Claude Code is started. Everything about the start is in this one file, so it can be changed
// in one place if the rules for running Claude Code change. Claude Code is driven through
// Anthropic's Agent SDK (`@anthropic-ai/claude-agent-sdk`, pinned to one version in package.json),
// whose `query` starts the program with these options:
// - pathToClaudeCodeExecutable: always the person's own installed `claude`, never the program
//   that ships inside the SDK's package (those are not even installed).
// - cwd: the bot's folder, where Claude Code works.
// - env: the environment the session was opened with, as given. No CLAUDE_CONFIG_DIR is added:
//   Claude Code runs on the person's own settings and sign-in, and nothing here opens them.
// - systemPrompt: Claude Code's own instructions, with the bot's instructions appended.
// - settingSources: the person's, the project's and the local settings, written out rather than
//   left to the SDK's default, so the person's tool servers, skills and plugins load.
// - permissionMode: the bot never asks (bypassPermissions) unless asking is turned on, which is
//   Claude Code's own asking mode (default). Only modes Claude Code enforces itself are offered.
// - canUseTool: installed in every mode, for questions to the person and, when asking, approvals.
// - includePartialMessages: the reply's text arrives as it is written.
// - resume: the conversation to carry on, when there is one; otherwise Claude Code starts one.
// - model, effort: only when the bot names them.
// The bot's tool server is not one of the options: it is handed over once the program has started
// (`addToolServer`), so its token is never in the program's arguments or its environment.

import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import type {
  CanUseTool,
  EffortLevel,
  McpServerConfig,
  McpSetServersResult,
  Options,
  PermissionMode as ClaudeMode,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { OpenSessionInput, PermissionMode, ToolServer } from "../adapter.ts";

/** What the adapter uses of the SDK's `Query`. */
export interface QueryLike extends AsyncIterable<SDKMessage> {
  interrupt(): Promise<unknown>;
  initializationResult(): Promise<unknown>;
  setMcpServers(servers: Record<string, McpServerConfig>): Promise<McpSetServersResult>;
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

/** The `claude` to start: the path given, or else the first `claude` on the session's PATH. */
export async function findClaude(
  env: Readonly<Record<string, string>>,
  explicitPath?: string,
): Promise<string> {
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
    if (await isExecutable(candidate)) return candidate;
  }
  throw new Error(
    explicitPath === undefined
      ? "Claude Code is not installed: there is no `claude` on the PATH"
      : `Claude Code was not found at ${explicitPath}`,
  );
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The options `query` is started with. `resumeSessionId` absent starts a new conversation. */
export function queryOptions(
  input: OpenSessionInput,
  executable: string,
  canUseTool: CanUseTool,
): Options {
  const permissionMode = claudeMode(input.permissionMode);
  if (input.effort !== undefined && !EFFORTS.includes(input.effort)) {
    throw new Error(`Claude Code has no "${input.effort}" effort`);
  }
  return {
    pathToClaudeCodeExecutable: executable,
    cwd: input.cwd,
    env: { ...input.env },
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      ...(input.instructions === "" ? {} : { append: input.instructions }),
    },
    settingSources: ["user", "project", "local"],
    permissionMode,
    ...(permissionMode === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
    canUseTool,
    includePartialMessages: true,
    ...(input.resumeSessionId === undefined ? {} : { resume: input.resumeSessionId }),
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.effort === undefined ? {} : { effort: input.effort as EffortLevel }),
  };
}

/** The name Claude Code knows the bot's tool server by. */
export const TOOL_SERVER_NAME = "clawtrate";

/**
 * Hands the bot's tool server to a started Claude Code, over the SDK's own channel to it rather than
 * the program's arguments. A server Claude Code cannot reach is logged by name and the session
 * carries on without it. Never rejects; logs nothing but the name.
 */
export async function addToolServer(
  query: QueryLike,
  server: ToolServer,
  log: (line: string) => void,
): Promise<void> {
  const servers: Record<string, McpServerConfig> = {
    [TOOL_SERVER_NAME]: {
      type: "http",
      url: server.url,
      headers: { Authorization: `Bearer ${server.bearerToken}` },
    },
  };
  try {
    await query.initializationResult();
    const { errors } = await query.setMcpServers(servers);
    for (const name of Object.keys(errors))
      log(`Claude Code could not reach tool server "${name}"`);
  } catch {
    log(`Claude Code did not take tool server "${TOOL_SERVER_NAME}"`);
  }
}
