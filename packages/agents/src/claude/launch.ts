// How Claude Code is started. Everything about the start is in this one file, so it can be changed
// in one place if the rules for running Claude Code change. Claude Code is driven through
// Anthropic's Agent SDK (`@anthropic-ai/claude-agent-sdk`, pinned to one version in package.json),
// whose `query` starts the program with these options:
// - pathToClaudeCodeExecutable: always the person's own installed `claude`, never the program
//   that ships inside the SDK's package (those are not even installed). An explicit path must be
//   absolute: the program starts in the bot's folder, which the bot's agent can write. On Windows
//   the path found is always a program, never npm's or pnpm's launcher (`findClaude`).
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
// - hooks: when asking or for a bot with rules, one in-process hook before each tool is used and
//   before a skill's shell command runs (`PreToolUse`, `PreSkillShellCommand`), which refuses what
//   the bot's rules deny and a change to the bot's own settings files before any permission rule
//   or mode decides (`Asks.beforeTool`). Claude Code calls it in every mode, bypassing included,
//   and for a sub-agent's tools too.
// - stderr: read only to recognise known failures; never passed on.
// - includePartialMessages: the reply's text arrives as it is written.
// - perTaskStopAffordance: a Stop asks for each task to end by Claude Code's id (`stopTask`), so an
//   interrupt ends only the turn and leaves alone a command an earlier turn started. A Claude Code
//   that doesn't know it ends every task with the turn, as before.
// - resume: the conversation to carry on, when there is one; otherwise Claude Code starts one.
// - model, effort: only when the turn names them; Claude Code judges them.
// - settings: the flag-tier `fastMode`, false unless the turn asks for fast, so the person's own
//   setting of it does not run a bot faster and costlier unasked. A later turn's other model,
//   effort or speed is applied to the live session with `setModel` and `applyFlagSettings`. In a
//   session that asks every time, or asks first about a tool Claude Code asks about,
//   `disableAllHooks` too: the hooks and mods set up in Claude Code don't run there, so only the
//   person's answer counts. So it is in Ask before changes where the bot's folder isn't plain
//   (`strict`, see `plain.ts`), and the tool servers the folder brings stay off there
//   (`disabledMcpjsonServers`). The hooks above still do, as an administrator's do. Whenever a bot
//   asks, one of ours that fails blocks the call (`onFailure`). A session that
//   asks every time has CLAUDE_CODE_DISABLE_CRON in its environment, so nothing Claude Code's own
//   scheduler was given earlier in the conversation comes due there.
//   For a bot that asks, or whose rules refuse commands, `disableSkillShellExecution` on a version
//   older than `SKILL_COMMANDS_FROM`, or on one not known: a skill's text says in a command's place
//   that it isn't run. From there on the hook answers for each of them.
// - managedSettings: for a bot that asks where the person's hooks run, what their plugins bring as
//   code of its own stays out (`WITHOUT_MODS`), as it does with `disableAllHooks`.
// - env: when asking or for a bot with rules, CLAUDE_CODE_DISABLE_FILE_MENTIONS too: the bot opens
//   a file a message names with its own tools. Every Claude Code a bot runs on knows it.
// - A session kept to the bot's folder (`ownFolderOnly`) has more left out: the person's settings,
//   the instructions of the folders above, Claude Code's own memory, connectors, every tool server
//   but the bot's (`strictMcpConfig`), a running editor and every skill but the bot's own
//   (`ownSkills`). Prompts go as written, so an `@path` in one is never read, nor a `/command` run;
//   one in a skill's text or arguments is only named, as it is whenever a bot asks. Claude
//   Code itself refuses a file outside the folder (`blockReadsOutsideWorkingDirectories`), beside
//   the hook above. The bot waits for each of its helpers and commands, as a turn ends without what
//   still runs in the background (`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`). Of Claude Code's own
//   tools it is given those of `KEPT_TOOLS` alone (`tools`), and each first frame has to say it has
//   no other (`startedKept`).
// - mcpServers with mcpServersDelivery "initialize": the bot's tool server, sent in the start
//   request over Claude Code's standard input, so its token is never in the program's arguments
//   or environment, and the first prompt waits until Claude Code has taken the server. Its
//   `timeout` is this server's alone: a call that waits for a person outlasts Claude Code's own.
//
// A session that answers from what it is given alone (`answersOnly`) is started by options of its
// own (`limitedQueryOptions`), which leave out all of the above that gives a bot something to act
// with or tells it of the person. What they leave out is asked for twice where Claude Code has two
// ways, and its first frame has to say it has none of it (`startedLimited`).
//
// A task's name is asked of the same `claude` in one print-mode call (`claudeNameCall`), run
// directly rather than through the SDK: the session's environment as given, the small model at
// standard speed (`fastMode` false in its settings), no tools (`--tools ""`), no hooks, no slash
// commands, no tool servers (`--strict-mcp-config` with none given, left out where a managed
// tool-server file already decides them and would make Claude Code refuse it), nothing saved (`--no-session-persistence`, left out on a version that
// refuses it), JSON output, the prompt on stdin.

import { access } from "node:fs/promises";
import { isAbsolute, sep } from "node:path";
import type {
  CanUseTool,
  EffortLevel,
  HookCallback,
  HookInput,
  HookJSONOutput,
  ModelInfo,
  Options,
  PermissionResult,
  PermissionMode as ClaudeMode,
  Query,
  SDKControlInitializeResponse,
  SDKControlInterruptResponse,
  SDKMessage,
  SDKSystemMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  AskOnceAnswer,
  AskOnceInput,
  NameTaskInput,
  OpenSessionInput,
  PermissionMode,
  ToolServer,
} from "../adapter.ts";
import { askPrompt } from "../ask.ts";
import {
  isProgram,
  programOnPath,
  ProgramNotFoundError,
  THESE_FILES,
  windowsProgramOnPath,
  type WindowsFiles,
} from "../find.ts";
import { NAME_INSTRUCTIONS, namePrompt, type ProgramCall } from "../name.ts";
import { ENGINE_TICKET_ARGUMENT, TOOL_CALL_LIMIT_MS, TOOL_SERVER_NAME } from "../engine-tools.ts";
import { heldByEngine, SHELL_TOOLS } from "../rules.ts";
import { foldersAbove, KEPT_TOOLS, ownSkills } from "./asks.ts";
import type { FolderSetup } from "./plain.ts";

/**
 * Whether each call of the engine's own tool carries the engine's ticket from Claude Code, put in
 * its input by a hook before the tool is used, so the engine marks the call as its own while it
 * runs. A run of the real Claude Code showed the changed input reaches the tool server, and the
 * call as recorded keeps no ticket.
 */
export const CLAUDE_ENGINE_TICKETS = true;

/**
 * A call of the engine's own tool the person allowed, with its ticket: the one the hook put in its
 * input, else one made now for the call's item. However Claude Code orders its hook and its question,
 * an allowed call reaches the engine with its ticket. Any other answer, or tool, as it was.
 */
export function allowedWithTicket(
  server: ToolServer | undefined,
  turnId: string | null,
  toolName: string,
  toolUseID: string,
  result: PermissionResult,
  within?: string,
): PermissionResult {
  if (result.behavior !== "allow" || turnId === null || !server?.ticket) return result;
  const prefix = `mcp__${TOOL_SERVER_NAME}__`;
  const tool = toolName.startsWith(prefix) ? toolName.slice(prefix.length) : "";
  if (tool === "" || tool.includes("__")) return result;
  const input = result.updatedInput ?? {};
  if (ENGINE_TICKET_ARGUMENT in input) return result;
  return {
    ...result,
    updatedInput: { ...input, [ENGINE_TICKET_ARGUMENT]: server.ticket(turnId, toolUseID, within) },
  };
}

/**
 * The hook's answer that gives a call of the engine's own tool its ticket, for the item Claude Code
 * names it by (its `tool_use_id`); nothing for any other tool, another server's included.
 */
export function ticketHookOutput(
  server: ToolServer | undefined,
  turnId: string | null,
  input: HookInput,
  within?: string,
): HookJSONOutput {
  if (input.hook_event_name !== "PreToolUse" || turnId === null || !server?.ticket) return {};
  const prefix = `mcp__${TOOL_SERVER_NAME}__`;
  const tool = input.tool_name.startsWith(prefix) ? input.tool_name.slice(prefix.length) : "";
  if (tool === "" || tool.includes("__")) return {};
  const given = input.tool_input;
  const args = typeof given === "object" && given !== null ? given : {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      updatedInput: {
        ...(args as Record<string, unknown>),
        [ENGINE_TICKET_ARGUMENT]: server.ticket(turnId, input.tool_use_id, within),
      },
    },
  };
}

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
  /** Ends one task Claude Code runs, a helper agent or a background command, by its own id. */
  stopTask?(taskId: string): Promise<void>;
  /** The model for the turns that follow; none is Claude Code's own default. */
  setModel(model?: string): Promise<void>;
  /** Merges into the flag-tier settings of the live session: the effort and the fast mode here. */
  applyFlagSettings(settings: Parameters<Query["applyFlagSettings"]>[0]): Promise<void>;
  supportedModels(): Promise<ModelInfo[]>;
  /** The data behind `/usage`. Experimental, so its answer is read as unknown. */
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?(options: {
    readonly skipBehaviors: true;
  }): Promise<unknown>;
  /** In the SDK's implementation, not in its declared types: the hooks set up in Claude Code. */
  getHooksListing?(): Promise<{
    readonly policy?: { managedOnly?: boolean; policyHookCount?: number; policyUnreadable?: true };
    readonly hooks?: readonly { readonly event?: unknown; readonly runsInBackground?: unknown }[];
  }>;
  /** The same: what the settings of Claude Code come to, all files together. */
  getSettings?(): Promise<{ readonly effective?: { readonly env?: unknown } } | undefined>;
  /**
   * The answer to the start request the SDK sent when the query opened, kept by the SDK: asking
   * for it sends nothing more. Its `commands` are what Claude Code offers by name.
   */
  initializationResult?(): Promise<SDKControlInitializeResponse>;
  mcpServerStatus?: Query["mcpServerStatus"];
  getContextUsage?: Query["getContextUsage"];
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

/** Claude Code's npm package's program, below `node_modules`: its launchers start it directly. */
const CLAUDE_NPM_PROGRAM: readonly string[] = ["@anthropic-ai", "claude-code", "bin", "claude.exe"];

/**
 * The `claude` to start: the absolute path given, or else the first `claude` on the session's PATH
 * that is a file Claude Code could be started from. On Windows that is `claude.exe`, or the program
 * in Claude Code's own package that npm's or pnpm's `claude.cmd` starts (`windowsProgramOnPath`),
 * so the program is always started directly and never through a shell. This is also the program
 * `readClaudeStatus` asks.
 */
export async function findClaude(
  env: Readonly<Record<string, string>>,
  explicitPath?: string,
  platform: NodeJS.Platform = process.platform,
  files: WindowsFiles = THESE_FILES,
): Promise<string> {
  if (explicitPath !== undefined && !isAbsolute(explicitPath)) {
    throw new Error(`Claude Code's path must be absolute, not ${explicitPath}`);
  }
  const found =
    explicitPath !== undefined
      ? (await isProgram(explicitPath))
        ? explicitPath
        : undefined
      : platform === "win32"
        ? await windowsProgramOnPath("claude", CLAUDE_NPM_PROGRAM, env, files)
        : await programOnPath("claude", env);
  if (found !== undefined) return found;
  throw new ProgramNotFoundError(
    explicitPath === undefined
      ? "Claude Code is not installed: there is no `claude` on the PATH"
      : `Claude Code was not found at ${explicitPath}`,
  );
}

/** Claude Code's own sign-in, with no flags. */
export const CLAUDE_SIGN_IN: readonly string[] = ["auth", "login"];

/**
 * Claude Code's sign-in with its subscription, for a person at another computer: it prints the
 * page's address, and takes the code that page shows on its standard input.
 */
export const CLAUDE_SIGN_IN_AWAY: readonly string[] = ["auth", "login", "--claudeai"];

/**
 * That sign-in's `BROWSER`: a program that does nothing, so nothing opens on this computer. By its
 * full path, so no other program of that name on the PATH is run with the address.
 */
export const SIGN_IN_BROWSER = "/usr/bin/true";

/** The longest sign-in address taken; a longer line is not one. */
export const SIGN_IN_ADDRESS_MAX_CHARS = 16_384;

const SIGN_IN_HOSTS = /(?:^|\.)(?:claude\.ai|claude\.com|anthropic\.com)$/u;

/**
 * The line, when it is Claude Code's sign-in address: `https://`, no whitespace or control
 * character, at most `SIGN_IN_ADDRESS_MAX_CHARS`, no user, password or port, on one of its three
 * hosts or under one. What is given is the address as it was read here, never the line as printed.
 * Ported from T3 Code's `claudeSignInUrl` (`apps/server/src/provider/ClaudeAuth.ts`, commit
 * c1c461d0; MIT, Copyright (c) 2026 T3 Tools Inc.).
 */
export function claudeSignInAddress(line: string): string | undefined {
  const text = line.trim();
  if (!text.startsWith("https://")) return undefined;
  if (text.length > SIGN_IN_ADDRESS_MAX_CHARS || /[\s\p{Cc}]/u.test(text)) return undefined;
  const url = URL.parse(text);
  return url?.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    SIGN_IN_HOSTS.test(url.hostname) &&
    url.href.length <= SIGN_IN_ADDRESS_MAX_CHARS
    ? url.href
    : undefined;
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
export { TOOL_SERVER_NAME };

export interface QueryCallbacks {
  readonly canUseTool: CanUseTool;
  /** Installed when asking, for a bot with rules or to protect a working computer's settings. */
  readonly beforeTool?: HookCallback;
  /** Called where the program would ask, beside the person's own hooks there. */
  readonly beforeAsking?: HookCallback;
  /** Called once a call has ended or failed, before the program goes on, while the bot asks first. */
  readonly afterTool?: HookCallback;
  /** The hook that gives each call of the engine's tool its ticket; given only with tickets on. */
  readonly ticketTool?: HookCallback;
  readonly stderr: (data: string) => void;
}

/**
 * Leaves out the code of the plugins the person installed ("mods"), as only the person answers here;
 * those plugins' skills, helpers, servers and hooks stay. Claude Code takes this only at an
 * administrator's level, which the program that starts it may give.
 */
const WITHOUT_MODS: NonNullable<Options["managedSettings"]> = {
  pluginConfigs: { "cc-plugin-sec-default@builtin": { options: { allowManagedModsOnly: true } } },
};

/**
 * The session's hooks: the asking hook before each tool and skill command, and the ticket hook on
 * the engine's own tools alone, in every mode; none when neither is given. With `blocks`, a call
 * the asking hook fails on doesn't run.
 */
function hooksOf(
  asking: HookCallback | undefined,
  ticket: HookCallback | undefined,
  blocks: boolean,
  waits: boolean,
  question: HookCallback | undefined,
  after: HookCallback | undefined,
) {
  // The person may take as long for a card there as for any other.
  const asks = asking && {
    hooks: [asking],
    ...(waits && { timeout: TOOL_CALL_LIMIT_MS / 1000 }),
    ...(blocks && { onFailure: "block" as const }),
  };
  const before = [
    ...(asks === undefined ? [] : [asks]),
    ...(ticket === undefined ? [] : [{ matcher: `^mcp__${TOOL_SERVER_NAME}__`, hooks: [ticket] }]),
  ];
  if (before.length === 0) return {};
  return {
    hooks: {
      PreToolUse: before,
      ...(asks === undefined ? {} : { PreSkillShellCommand: [asks] }),
      ...(question && {
        PermissionRequest: [{ hooks: [question], onFailure: "block" as const }],
      }),
      ...(after && {
        PostToolUse: [{ hooks: [after] }],
        PostToolUseFailure: [{ hooks: [after] }],
      }),
    },
  };
}

/** Claude Code reads an `AGENTS.md` too, up the folders, where no `CLAUDE.md` counts. */
const ABOVE = [
  "CLAUDE.md",
  "CLAUDE.local.md",
  ".claude/CLAUDE.md",
  "AGENTS.md",
  ".claude/AGENTS.md",
  ".claude/rules/**",
];

/**
 * The instructions Claude Code would load from the folders above `folder`, as `claudeMdExcludes`
 * takes them: by the folder's path as given and by where it leads.
 */
export function instructionsAbove(folder: string): string[] {
  return foldersAbove(folder).flatMap((path) => {
    const at = (sep === "\\" ? path.replaceAll(sep, "/") : path)
      .replace(/\/$/u, "")
      .replaceAll(/[\\*?[\]{}()!+@|^$]/gu, "\\$&");
    return ABOVE.map((name) => `${at}/${name}`);
  });
}

/** The tools each call of which is put to the person; the engine asks about its own. */
export const connectedAsks = (input: OpenSessionInput): string[] =>
  (input.askFirst ?? []).filter((pattern) => !heldByEngine(pattern));

/**
 * Claude Code's own rules to ask for `askFirst`, by its names: running commands is its shell's
 * tools. The web has none: only the hook sees whether a call goes online, or that the engine
 * doesn't know a tool.
 */
const askRules = (askFirst: readonly string[]): string[] =>
  askFirst.flatMap((pattern) =>
    pattern === "shell" ? [...SHELL_TOOLS] : pattern === "web" ? [] : [pattern],
  );

/**
 * Whether a skill's commands are refused: by the bot's rules, its shell or a tool that runs them, or
 * while it asks before each command, as no card can be put where a skill loads.
 */
const refusesCommands = ({ rules, askFirst }: OpenSessionInput): boolean =>
  askFirst?.includes("shell") === true ||
  rules?.deny.some((pattern) => ["shell", "Bash", "PowerShell"].includes(pattern)) === true;

/** Whether how a session is started goes by the program's version (`skillCommands`). */
export const startsByVersion = (input: OpenSessionInput): boolean =>
  input.answersOnly !== true && (input.permissionMode === "ask" || refusesCommands(input));

/**
 * The options `query` is started with. `resumeSessionId` absent starts a new conversation. `strict`:
 * how it is started in a folder that isn't plain, for a bot that asks (`heldFolder`).
 * `skillCommands`: whether its version is one whose hook answers for a skill's commands.
 */
export function queryOptions(
  input: OpenSessionInput,
  executable: string,
  callbacks: QueryCallbacks,
  strict?: FolderSetup,
  skillCommands = false,
): Options {
  const permissionMode = claudeMode(input.permissionMode);
  const server = input.toolServer;
  const askFirst = connectedAsks(input);
  const append = [input.instructions, strict?.instructions].filter(Boolean).join("\n\n");
  const sources =
    input.ownFolderOnly === true
      ? (["project", "local"] as const)
      : (["user", "project", "local"] as const);
  const { deny = [], ask = [] } = strict?.rules ?? {};
  // Claude Code's own rule to ask, beside the hook's: either alone puts the call to us.
  const asked = [...askRules(askFirst), ...ask];
  // Whether the hooks set up in Claude Code run there.
  const theirHooks = input.asksEveryTime !== true && askFirst.length === 0 && strict === undefined;
  const holds = {
    ...((permissionMode === "default" || input.rules !== undefined) && {
      CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
    }),
    ...(input.asksEveryTime === true && { CLAUDE_CODE_DISABLE_CRON: "1" }),
    ...(input.ownFolderOnly === true && {
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
      CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
      ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    }),
    ...(permissionMode === "default" && { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "0" }),
  };
  return {
    pathToClaudeCodeExecutable: executable,
    cwd: input.cwd,
    env: {
      ...claudeEnv(input.env, input.home),
      CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1",
      ...holds,
    },
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      ...(append === "" ? {} : { append }),
    },
    settingSources: sources.filter(
      (source) => source === "user" || strict?.without.includes(source) !== true,
    ),
    ...(strict !== undefined &&
      strict.skills.length > 0 && {
        plugins: strict.skills.map(({ path }) => ({
          type: "local" as const,
          path,
          skipMcpDiscovery: true,
        })),
      }),
    ...(input.ownFolderOnly === true && {
      verbatimPrompts: true,
      strictMcpConfig: true,
      tools: [...KEPT_TOOLS],
      skills: [...ownSkills(input.cwd), ...(strict?.skills ?? []).flatMap(({ names }) => names)],
    }),
    permissionMode,
    ...(permissionMode === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
    canUseTool: callbacks.canUseTool,
    ...hooksOf(
      permissionMode === "default" ||
        input.rules !== undefined ||
        input.workSettings !== undefined ||
        askFirst.length > 0
        ? callbacks.beforeTool
        : undefined,
      callbacks.ticketTool,
      askFirst.length > 0 || permissionMode === "default",
      permissionMode === "default",
      permissionMode === "default" && theirHooks ? callbacks.beforeAsking : undefined,
      callbacks.afterTool,
    ),
    stderr: callbacks.stderr,
    // It says when each of the person's hooks starts and ends, and what it said.
    ...(permissionMode === "default" &&
      theirHooks && { managedSettings: WITHOUT_MODS, includeHookEvents: true }),
    includePartialMessages: true,
    perTaskStopAffordance: true,
    ...(input.resumeSessionId === undefined ? {} : { resume: input.resumeSessionId }),
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.effort === undefined ? {} : { effort: input.effort as EffortLevel }),
    settings: {
      fastMode: input.fast === true,
      ...(!theirHooks && { disableAllHooks: true }),
      // The same as in its environment, which settings go before.
      ...(permissionMode === "default" && { env: holds }),
      ...((permissionMode === "default" || refusesCommands(input)) &&
        !skillCommands && { disableSkillShellExecution: true }),
      ...(strict !== undefined &&
        strict.servers.length > 0 && { disabledMcpjsonServers: [...strict.servers] }),
      ...(input.ownFolderOnly === true && {
        autoMemoryEnabled: false,
        disableClaudeAiConnectors: true,
        claudeMdExcludes: instructionsAbove(input.cwd),
      }),
      ...((input.ownFolderOnly === true ||
        askFirst.length > 0 ||
        asked.length + deny.length > 0) && {
        permissions: {
          ...((askFirst.length > 0 || asked.length > 0) && { ask: asked }),
          ...(deny.length > 0 && { deny: [...deny] }),
          ...(input.ownFolderOnly === true && {
            blockReadsOutsideWorkingDirectories: true,
            ...(input.filesFolder !== undefined && { blockReadsExemptPaths: [input.filesFolder] }),
          }),
        },
      }),
    },
    ...(server === undefined
      ? {}
      : {
          mcpServers: {
            [TOOL_SERVER_NAME]: {
              type: "http",
              url: server.url,
              headers: { Authorization: `Bearer ${server.bearerToken}` },
              timeout: TOOL_CALL_LIMIT_MS,
            },
          },
          mcpServersDelivery: "initialize",
        }),
  };
}

/** Said to the program for any tool it still tries in a limited session. */
const NO_TOOLS_HERE = "There are no tools here. Answer from what you were given.";

/**
 * The options of a session that answers from what it is given alone (`answersOnly`): no tools of
 * its own or anyone's, no skills, and only the instructions given. None of the settings files here
 * apply, so none of the hooks, plugins and rules in them; what an administrator set still does.
 * Prompts go as written, so an `@path` in one is never read, nor a `/command` run. Nothing is saved.
 * Its answer comes whole, with no part of it before, for the session to look at first.
 */
export function limitedQueryOptions(
  input: OpenSessionInput,
  executable: string,
  stderr: (data: string) => void,
): Options {
  return {
    pathToClaudeCodeExecutable: executable,
    cwd: input.cwd,
    env: {
      ...claudeEnv(input.env, input.home),
      CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1",
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
      CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: "1",
      CLAUDE_CODE_DISABLE_POLICY_SKILLS: "1",
      CLAUDE_CODE_DISABLE_CRON: "1",
      CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
      CLAUDE_CODE_SKIP_PROMPT_HISTORY: "1",
      ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    },
    systemPrompt: input.instructions,
    settingSources: [],
    settings: {
      fastMode: input.fast === true,
      disableAllHooks: true,
      disableBundledSkills: true,
      autoMemoryEnabled: false,
    },
    tools: [],
    skills: [],
    mcpServers: {},
    strictMcpConfig: true,
    permissionMode: "dontAsk",
    canUseTool: async () => ({ behavior: "deny", message: NO_TOOLS_HERE }),
    hooks: {
      PreToolUse: [
        {
          hooks: [
            async () => ({
              hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: "deny",
                permissionDecisionReason: NO_TOOLS_HERE,
              },
            }),
          ],
        },
      ],
    },
    maxTurns: 1,
    verbatimPrompts: true,
    // Nothing shows it: given, so the model isn't asked for one.
    title: "Clawtrate",
    persistSession: false,
    stderr,
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.effort === undefined ? {} : { effort: input.effort as EffortLevel }),
  };
}

/**
 * Whether the program's first frame says it started with nothing `limitedQueryOptions` leaves out.
 * Claude Code has parts of its own it lists as plugins and skills whatever it is asked, more in
 * some versions: those alone may be there, each skill marked as its own in `commands`, the start
 * request's answer. With no tools, nothing can open one.
 */
export function startedLimited(
  init: SDKSystemMessage,
  commands: readonly { readonly name: string; readonly builtin?: boolean }[],
): boolean {
  const own = new Set(commands.filter(({ builtin }) => builtin === true).map(({ name }) => name));
  const none = (list: unknown) => Array.isArray(list) && list.length === 0;
  const all = <T>(list: readonly T[], is: (entry: T) => boolean) =>
    Array.isArray(list) && list.every(is);
  // The SDK's types leave out where a plugin is from.
  const plugins: readonly { path: string; source?: string }[] = init.plugins;
  return (
    none(init.tools) &&
    none(init.mcp_servers) &&
    all(init.skills, (name) => own.has(name)) &&
    all(plugins, ({ path, source }) => path === "builtin" && !!source?.endsWith("@builtin")) &&
    init.permissionMode === "dontAsk"
  );
}

/**
 * Whether the program's first frame says it started with no tool but those of `KEPT_TOOLS` and the
 * engine's own, those of the tool server named `engine`. It may have fewer.
 */
export const startedKept = (init: SDKSystemMessage, engine: string | undefined): boolean =>
  Array.isArray(init.tools) &&
  init.tools.every(
    (tool) => KEPT_TOOLS.has(tool) || (engine !== undefined && tool.startsWith(`mcp__${engine}__`)),
  );

/**
 * The options of the query a look opens only to ask for the models: Claude Code's own and the
 * person's settings, so their list is the one a session gets, with no hooks, tools, tool servers
 * or saved conversation. Its prompt never gives a message, so nothing reaches a model.
 */
export function modelsQueryOptions(
  input: {
    readonly env: Readonly<Record<string, string>>;
    readonly home?: string;
    readonly cwd: string;
  },
  executable: string,
  managedToolServers: boolean,
): Options {
  return {
    pathToClaudeCodeExecutable: executable,
    cwd: input.cwd,
    env: {
      ...claudeEnv(input.env, input.home),
      ENABLE_CLAUDEAI_MCP_SERVERS: "false",
      CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
    },
    settingSources: ["user", "project", "local"],
    settings: { disableAllHooks: true },
    persistSession: false,
    allowedTools: [],
    mcpServers: {},
    ...(managedToolServers ? {} : { strictMcpConfig: true }),
    stderr: () => {},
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
  return claudePrintCall(input, executable, options, CLAUDE_NAME_MODEL, namePrompt(input.text));
}

/**
 * One print-mode call of `executable` that answers a question, as `claudeNameCall` asks for a
 * name, on the model the person chose: no tools (`--tools ""` takes every built-in one, files,
 * commands and the web), no tool server, no hooks, no slash commands, nothing saved.
 */
export function claudeAskCall(
  input: AskOnceInput,
  executable: string,
  options: { readonly managedToolServers: boolean; readonly saveless: boolean },
): ProgramCall {
  const prompt = askPrompt(input.prompt, input.schema, input.images);
  const stdin = input.images
    ? JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [
            { type: "text", text: prompt },
            ...input.images.map((data) => ({
              type: "image",
              source: { type: "base64", media_type: "image/png", data },
            })),
          ],
        },
      }) + "\n"
    : prompt;
  return claudePrintCall(input, executable, options, input.model, stdin);
}

function claudePrintCall(
  input: NameTaskInput | AskOnceInput,
  executable: string,
  options: { readonly managedToolServers: boolean; readonly saveless: boolean },
  model: string,
  stdin: string,
): ProgramCall {
  const question = "prompt" in input ? input : undefined;
  return {
    command: executable,
    args: [
      "-p",
      ...(question?.images ? ["--input-format", "stream-json"] : []),
      "--output-format",
      ...(question ? ["stream-json", "--verbose", "--include-partial-messages"] : ["json"]),
      "--model",
      model,
      ...(question?.effort === undefined ? [] : ["--effort", question.effort]),
      "--tools",
      "",
      "--settings",
      JSON.stringify({ disableAllHooks: true, fastMode: false }),
      "--disable-slash-commands",
      ...(question ? [] : ["--system-prompt", NAME_INSTRUCTIONS]),
      ...(options.saveless ? [NO_SESSION_PERSISTENCE] : []),
      ...(options.managedToolServers ? [] : ["--strict-mcp-config"]),
      "--permission-mode",
      "dontAsk",
    ],
    cwd: input.cwd,
    env: {
      ...claudeEnv(input.env, input.home),
      CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
      // A name comes from the conversation alone: these files would cost more than the rest of it.
      ...(!question && {
        CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      }),
    },
    stdin,
  };
}

/** Which launch option Claude Code refused, when it names one on standard error. */
export const refusedOption = (stderr: string) => /option '--(model|effort)\b/.exec(stderr)?.[1];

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

/**
 * The result event's stop_reason comes from the Messages API. An API error has its own
 * status, even on subtype "success".
 */
export function claudeAskOf(fields: Record<string, unknown>): AskOnceAnswer {
  const answer =
    fields.is_error !== true && typeof fields.result === "string" ? fields.result : undefined;
  if (answer === undefined && fields.api_error_status != null) {
    switch (fields.api_error_status) {
      case 429:
        return { failure: { kind: "usage_limit" } };
      case 401:
        return { failure: { kind: "not_signed_in" } };
      case 404:
        return { failure: { kind: "model_refused" } };
      default:
        return { failure: { kind: "other" } };
    }
  }
  switch (fields.subtype) {
    case "error_max_turns":
    case "error_max_budget_usd":
    case "error_max_structured_output_retries":
      return { failure: { kind: "program_limit" } };
  }
  if (fields.stop_reason === "refusal" || fields.stop_reason === "max_tokens") {
    const kind = fields.stop_reason === "refusal" ? "declined" : "incomplete";
    return {
      failure: { kind, ...(answer === undefined ? {} : { answerChars: answer.trim().length }) },
    };
  }
  if (answer !== undefined) return { answer };
  return { failure: { kind: fields.is_error === true ? "incomplete" : "other" } };
}
