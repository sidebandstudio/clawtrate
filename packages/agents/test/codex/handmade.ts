// The hand-made recordings: cases no real recording has, written here against the protocol's own
// types so a frame cannot drift from the real shape. The .ndjson files are written from these
// (`node packages/agents/test/codex/handmade.ts`), and a test checks they still match.

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { InitializeParams } from "../../src/codex/protocol/InitializeParams.ts";
import type { InitializeResponse } from "../../src/codex/protocol/InitializeResponse.ts";
import type { AccountRateLimitsUpdatedNotification } from "../../src/codex/protocol/v2/AccountRateLimitsUpdatedNotification.ts";
import type { AgentMessageDeltaNotification } from "../../src/codex/protocol/v2/AgentMessageDeltaNotification.ts";
import type { CommandExecutionRequestApprovalParams } from "../../src/codex/protocol/v2/CommandExecutionRequestApprovalParams.ts";
import type { CommandExecutionRequestApprovalResponse } from "../../src/codex/protocol/v2/CommandExecutionRequestApprovalResponse.ts";
import type { PlanType } from "../../src/codex/protocol/PlanType.ts";
import type { RateLimitWindow } from "../../src/codex/protocol/v2/RateLimitWindow.ts";
import type { ErrorNotification } from "../../src/codex/protocol/v2/ErrorNotification.ts";
import type { FileChangeRequestApprovalParams } from "../../src/codex/protocol/v2/FileChangeRequestApprovalParams.ts";
import type { FileChangeRequestApprovalResponse } from "../../src/codex/protocol/v2/FileChangeRequestApprovalResponse.ts";
import type { ItemCompletedNotification } from "../../src/codex/protocol/v2/ItemCompletedNotification.ts";
import type { ItemStartedNotification } from "../../src/codex/protocol/v2/ItemStartedNotification.ts";
import type { ServerRequestResolvedNotification } from "../../src/codex/protocol/v2/ServerRequestResolvedNotification.ts";
import type { Thread } from "../../src/codex/protocol/v2/Thread.ts";
import type { ThreadItem } from "../../src/codex/protocol/v2/ThreadItem.ts";
import type { ThreadResumeParams } from "../../src/codex/protocol/v2/ThreadResumeParams.ts";
import type { ThreadStartParams } from "../../src/codex/protocol/v2/ThreadStartParams.ts";
import type { ThreadStartedNotification } from "../../src/codex/protocol/v2/ThreadStartedNotification.ts";
import type { ThreadStartResponse } from "../../src/codex/protocol/v2/ThreadStartResponse.ts";
import type { Turn } from "../../src/codex/protocol/v2/Turn.ts";
import type { TurnCompletedNotification } from "../../src/codex/protocol/v2/TurnCompletedNotification.ts";
import type { TurnError } from "../../src/codex/protocol/v2/TurnError.ts";
import type { TurnStartedNotification } from "../../src/codex/protocol/v2/TurnStartedNotification.ts";
import type { TurnStartParams } from "../../src/codex/protocol/v2/TurnStartParams.ts";
import type { TurnStartResponse } from "../../src/codex/protocol/v2/TurnStartResponse.ts";

/** Our requests, by method: what we send and what Codex answers. */
interface Calls {
  initialize: [InitializeParams, InitializeResponse];
  "thread/start": [ThreadStartParams, ThreadStartResponse];
  "thread/resume": [ThreadResumeParams, ThreadStartResponse];
  "turn/start": [TurnStartParams, TurnStartResponse];
}
/**
 * Two notifications the vendored protocol has no type for, shaped from what Codex sends: a
 * warning's words, and a tool server's start status by its name.
 */
interface WarningNotification {
  message: string;
}
interface McpServerStartupStatusNotification {
  threadId?: string | null;
  name: string;
  status: "starting" | "ready" | "failed";
  error?: string | null;
}
interface Notifications {
  warning: WarningNotification;
  "mcpServer/startupStatus/updated": McpServerStartupStatusNotification;
  "thread/started": ThreadStartedNotification;
  "turn/started": TurnStartedNotification;
  "turn/completed": TurnCompletedNotification;
  "item/started": ItemStartedNotification;
  "item/completed": ItemCompletedNotification;
  "item/agentMessage/delta": AgentMessageDeltaNotification;
  "account/rateLimits/updated": AccountRateLimitsUpdatedNotification;
  error: ErrorNotification;
  "serverRequest/resolved": ServerRequestResolvedNotification;
}
/** Codex's requests, by method: what it asks and what we answer. */
interface Requests {
  "item/commandExecution/requestApproval": [
    CommandExecutionRequestApprovalParams,
    CommandExecutionRequestApprovalResponse,
  ];
  "item/fileChange/requestApproval": [
    FileChangeRequestApprovalParams,
    FileChangeRequestApprovalResponse,
  ];
}

type Entry = Record<string, unknown>;
const MODEL = "gpt-6-luna";
const AT = 1790300000000;
let clock = AT;
const later = () => (clock += 50);

const call = <M extends keyof Calls>(id: number, method: M, params: Calls[M][0]): Entry => ({
  type: "expect_outbound",
  label: method,
  frame: { id, method, params },
});
const answer = <M extends keyof Calls>(id: number, method: M, result: Calls[M][1]): Entry => ({
  type: "emit_inbound",
  label: method,
  frame: { id, result },
});
const refuse = (id: number, method: keyof Calls, code: number, message: string): Entry => ({
  type: "emit_inbound",
  label: method,
  frame: { id, error: { code, message } },
});
const note = <M extends keyof Notifications>(method: M, params: Notifications[M]): Entry => ({
  type: "emit_inbound",
  label: method,
  frame: { method, params, emittedAtMs: later() },
});
const ask = <M extends keyof Requests>(id: number, method: M, params: Requests[M][0]): Entry => ({
  type: "emit_inbound",
  label: method,
  frame: { method, id, params },
});
const reply = <M extends keyof Requests>(id: number, method: M, result: Requests[M][1]): Entry => ({
  type: "expect_outbound",
  label: method,
  frame: { id, result },
});
const exit = (status: "success" | "error", error?: unknown): Entry =>
  error === undefined ? { type: "runtime_exit", status } : { type: "runtime_exit", status, error };

const thread = (id: string): Thread => ({
  id,
  sessionId: id,
  forkedFromId: null,
  parentThreadId: null,
  preview: "",
  ephemeral: false,
  section: null,
  sectionEnteredAt: null,
  projectId: null,
  historyMode: "paginated",
  modelProvider: "openai",
  model: MODEL,
  reasoningEffort: null,
  createdAt: AT / 1000,
  updatedAt: AT / 1000,
  recencyAt: AT / 1000,
  status: { type: "idle" },
  path: `<codex-home>/sessions/${id}.jsonl`,
  cwd: "<workspace>",
  cliVersion: "0.171.0",
  originator: "clawtrate_desktop",
  source: "vscode",
  threadSource: null,
  agentNickname: null,
  agentRole: null,
  gitInfo: null,
  name: null,
  turns: [],
});
const threadAnswer = (id: string): ThreadStartResponse => ({
  thread: thread(id),
  model: MODEL,
  modelProvider: "openai",
  serviceTier: null,
  disabledPluginIds: [],
  cwd: "<workspace>",
  instructionSources: [],
  approvalPolicy: "never",
  approvalsReviewer: "user",
  sandbox: { type: "dangerFullAccess" },
  reasoningEffort: null,
});
const turn = (id: string, status: Turn["status"], error: TurnError | null = null): Turn => ({
  id,
  rootTurnId: id,
  items: [],
  itemsView: "notLoaded",
  status,
  error,
  startedAt: status === "inProgress" ? null : AT / 1000,
  completedAt: status === "inProgress" ? null : AT / 1000 + 2,
  durationMs: status === "inProgress" ? null : 2000,
});
const message = (id: string, text: string): ThreadItem => ({
  type: "agentMessage",
  id,
  text,
  phase: "final_answer",
  moderation: null,
  memoryCitation: null,
  delivery: null,
  questions: null,
});
const threadConfig = {
  "tools.update_plan.enabled": true,
  mcp_optional_startup_grace_ms: 10000,
  "features.concurrent_reasoning_summaries": true,
};

const READ_ONLY = { type: "readOnly", networkAccess: false } as const;
const FULL = { type: "dangerFullAccess" } as const;

function opening(threadId: string): Entry[] {
  return [
    call(1, "initialize", {
      clientInfo: { name: "Clawtrate", title: "Clawtrate", version: "0.0.44" },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        optOutNotificationMethods: ["turn/diff/updated"],
      },
    }),
    answer(1, "initialize", {
      userAgent: "clawtrate_desktop/0.171.0",
      codexHome: "<codex-home>",
      platformFamily: "unix",
      platformOs: "macos",
    }),
    { type: "expect_outbound", label: "initialized", frame: { method: "initialized" } },
    call(2, "thread/start", { config: threadConfig, cwd: "<workspace>", model: MODEL }),
    answer(2, "thread/start", threadAnswer(threadId)),
  ];
}

function startTurn(
  id: number,
  threadId: string,
  turnId: string,
  text: string,
  policy: Pick<TurnStartParams, "approvalPolicy" | "sandboxPolicy">,
): Entry[] {
  return [
    call(id, "turn/start", {
      threadId,
      input: [{ type: "text", text, text_elements: [] }],
      cwd: "<workspace>",
      ...policy,
      approvalsReviewer: "user",
      summary: "auto",
      model: MODEL,
    }),
    answer(id, "turn/start", { turn: turn(turnId, "inProgress") }),
    note("turn/started", { threadId, turn: turn(turnId, "inProgress") }),
  ];
}

const ids = (n: number) => ({
  threadId: `019a0000-0000-7000-8000-00000000000${n}`,
  turnId: `019a0000-0000-7000-8000-0000000000a${n}`,
});

function fileChangeDeclined(): Entry[] {
  const { threadId, turnId } = ids(1);
  const both = { threadId, turnId };
  const change = (status: "inProgress" | "declined"): ThreadItem => ({
    type: "fileChange",
    id: "patch-1",
    changes: [{ path: "<workspace>/notes.txt", kind: { type: "add" }, diff: "hello\n" }],
    status,
  });
  return [
    ...opening(threadId),
    ...startTurn(3, threadId, turnId, "Write hello to notes.txt.", {
      approvalPolicy: "on-request",
      sandboxPolicy: READ_ONLY,
    }),
    note("item/started", { item: change("inProgress"), ...both, startedAtMs: later() }),
    ask(0, "item/fileChange/requestApproval", {
      ...both,
      itemId: "patch-1",
      startedAtMs: later(),
      reason: null,
      grantRoot: null,
    }),
    reply(0, "item/fileChange/requestApproval", { decision: "decline" }),
    note("serverRequest/resolved", { threadId, requestId: 0 }),
    note("item/completed", { item: change("declined"), ...both, completedAtMs: later() }),
    note("item/started", { item: message("msg-1", ""), ...both, startedAtMs: later() }),
    note("item/completed", {
      item: message("msg-1", "The change was declined, so notes.txt is unchanged."),
      ...both,
      completedAtMs: later(),
    }),
    note("turn/completed", { threadId, turn: turn(turnId, "completed") }),
    exit("success"),
  ];
}

function usageLimit(): Entry[] {
  const { threadId, turnId } = ids(2);
  const both = { threadId, turnId };
  const limit: TurnError = {
    message: "You've hit your usage limit.",
    codexErrorInfo: "usageLimitExceeded",
    additionalDetails: null,
    misalignment: null,
  };
  const window = (usedPercent: number, windowDurationMins: number, resetsAt: number) => ({
    usedPercent,
    windowDurationMins,
    resetsAt,
  });
  return [
    ...opening(threadId),
    ...startTurn(3, threadId, turnId, "Summarise the notes.", {
      approvalPolicy: "never",
      sandboxPolicy: FULL,
    }),
    note("item/started", { item: message("msg-1", ""), ...both, startedAtMs: later() }),
    note("item/agentMessage/delta", { ...both, itemId: "msg-1", delta: "Reading" }),
    note("account/rateLimits/updated", {
      rateLimits: {
        limitId: "codex",
        limitName: null,
        normalModelSlug: null,
        primary: window(100, 300, 1790310000),
        secondary: window(41, 10080, 1790900000),
        credits: null,
        individualLimit: null,
        spendControlReached: null,
        planType: "plus",
        rateLimitReachedType: "rate_limit_reached",
      },
    }),
    note("error", { error: limit, willRetry: false, ...both }),
    note("turn/completed", { threadId, turn: turn(turnId, "failed", limit) }),
    exit("success"),
  ];
}

function limitsAtOpen(): Entry[] {
  const { threadId, turnId } = ids(4);
  const both = { threadId, turnId };
  const limits = (
    primary: RateLimitWindow | null,
    secondary: RateLimitWindow | null,
    planType: PlanType | null,
  ): AccountRateLimitsUpdatedNotification => ({
    rateLimits: {
      limitId: null,
      limitName: null,
      normalModelSlug: null,
      primary,
      secondary,
      credits: null,
      individualLimit: null,
      spendControlReached: null,
      planType,
      rateLimitReachedType: null,
    },
  });
  const open = opening(threadId);
  return [
    ...open.slice(0, -1),
    // Before the conversation is started: nobody is listening yet.
    note(
      "account/rateLimits/updated",
      limits(
        { usedPercent: 20, windowDurationMins: 300, resetsAt: 1790310000 },
        { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1790900000 },
        "plus",
      ),
    ),
    open.at(-1)!,
    ...startTurn(3, threadId, turnId, "Say hi.", { approvalPolicy: "never", sandboxPolicy: FULL }),
    // Sparse: one window, no plan.
    note(
      "account/rateLimits/updated",
      limits({ usedPercent: 30, windowDurationMins: 300, resetsAt: 1790310000 }, null, null),
    ),
    // Says nothing.
    note("account/rateLimits/updated", limits(null, null, null)),
    note("item/completed", { item: message("msg-1", "Hi."), ...both, completedAtMs: later() }),
    note("turn/completed", { threadId, turn: turn(turnId, "completed") }),
    exit("success"),
  ];
}

const commandItem = (id: string, command: string, output: string | null): ThreadItem => ({
  type: "commandExecution",
  id,
  pluginId: null,
  scriptPath: null,
  command,
  cwd: "<workspace>",
  processId: null,
  source: "agent",
  status: output === null ? "inProgress" : "completed",
  commandActions: [],
  aggregatedOutput: output,
  exitCode: output === null ? null : 0,
  durationMs: output === null ? null : 40,
});

function processEnded(): Entry[] {
  const { threadId, turnId } = ids(3);
  const both = { threadId, turnId };
  // The command names the test's made-up tool server token.
  const command = "curl -H 'Authorization: Bearer tok-hand-made-secret' http://127.0.0.1:4100/ping";
  return [
    ...opening(threadId),
    ...startTurn(3, threadId, turnId, "Check the tool server answers.", {
      approvalPolicy: "on-request",
      sandboxPolicy: READ_ONLY,
    }),
    note("item/started", {
      item: commandItem("exec-1", command, null),
      ...both,
      startedAtMs: later(),
    }),
    note("item/started", { item: message("msg-1", ""), ...both, startedAtMs: later() }),
    note("item/agentMessage/delta", { ...both, itemId: "msg-1", delta: "Asking first" }),
    ask(0, "item/commandExecution/requestApproval", {
      kind: "command",
      ...both,
      itemId: "exec-1",
      startedAtMs: later(),
      environmentId: "local",
      reason: "Reach the local tool server?",
      command,
      cwd: "<workspace>",
    }),
    exit("error", { code: 1, signal: null }),
  ];
}

/**
 * A sentence said while a command runs, under the command's own id, and the same sentence again as
 * the answer when the turn ends (#4745).
 */
function saidTwice(): Entry[] {
  const { threadId, turnId } = ids(9);
  const both = { threadId, turnId };
  const words = "The tests pass.";
  const said = (id: string, text: string, phase: "commentary" | "final_answer"): ThreadItem => ({
    type: "agentMessage",
    id,
    text,
    phase,
    moderation: null,
    memoryCitation: null,
    delivery: null,
    questions: null,
  });
  return [
    ...opening(threadId),
    ...startTurn(3, threadId, turnId, "Run the tests.", {
      approvalPolicy: "never",
      sandboxPolicy: FULL,
    }),
    note("item/started", {
      item: commandItem("call-1", "npm test", null),
      ...both,
      startedAtMs: later(),
    }),
    note("item/started", { item: said("call-1", "", "commentary"), ...both, startedAtMs: later() }),
    note("item/completed", {
      item: said("call-1", words, "commentary"),
      ...both,
      completedAtMs: later(),
    }),
    note("item/completed", {
      item: commandItem("call-1", "npm test", "12 passed\n"),
      ...both,
      completedAtMs: later(),
    }),
    note("item/started", {
      item: said("msg-2", "", "final_answer"),
      ...both,
      startedAtMs: later(),
    }),
    note("item/agentMessage/delta", { ...both, itemId: "msg-2", delta: "The tests " }),
    note("item/agentMessage/delta", { ...both, itemId: "msg-2", delta: "pass." }),
    note("item/completed", {
      item: said("msg-2", words, "final_answer"),
      ...both,
      completedAtMs: later(),
    }),
    note("turn/completed", { threadId, turn: turn(turnId, "completed") }),
    exit("success"),
  ];
}

/** A late frame of a finished turn arrives after the next turn was asked for, before its answer. */
function lateItem(): Entry[] {
  const { threadId, turnId } = ids(4);
  const second = "019a0000-0000-7000-8000-0000000000b4";
  return [
    ...opening(threadId),
    ...startTurn(3, threadId, turnId, "List the files.", {
      approvalPolicy: "never",
      sandboxPolicy: FULL,
    }),
    note("item/started", {
      item: commandItem("exec-1", "ls", null),
      threadId,
      turnId,
      startedAtMs: later(),
    }),
    note("turn/completed", { threadId, turn: turn(turnId, "completed") }),
    call(4, "turn/start", {
      threadId,
      input: [{ type: "text", text: "Now say done.", text_elements: [] }],
      cwd: "<workspace>",
      approvalPolicy: "never",
      sandboxPolicy: FULL,
      approvalsReviewer: "user",
      summary: "auto",
      model: MODEL,
    }),
    note("item/completed", {
      item: commandItem("exec-1", "ls", "notes.txt\n"),
      threadId,
      turnId,
      completedAtMs: later(),
    }),
    answer(4, "turn/start", { turn: turn(second, "inProgress") }),
    note("turn/started", { threadId, turn: turn(second, "inProgress") }),
    note("item/started", {
      item: message("msg-2", ""),
      threadId,
      turnId: second,
      startedAtMs: later(),
    }),
    note("item/completed", {
      item: message("msg-2", "done"),
      threadId,
      turnId: second,
      completedAtMs: later(),
    }),
    note("turn/completed", { threadId, turn: turn(second, "completed") }),
    exit("success"),
  ];
}

/** Resuming a conversation Codex no longer has. */
function resumeGone(): Entry[] {
  const gone = "019a0000-0000-7000-8000-00000000dead";
  const fresh = ids(5).threadId;
  const params = { config: threadConfig, cwd: "<workspace>", model: MODEL };
  return [
    ...opening(fresh).slice(0, 3),
    call(2, "thread/resume", { ...params, threadId: gone, excludeTurns: true }),
    refuse(2, "thread/resume", -32600, `thread not found: ${gone}`),
    call(3, "thread/start", params),
    answer(3, "thread/start", threadAnswer(fresh)),
    note("thread/started", { thread: thread(fresh) }),
    exit("success"),
  ];
}

/** Secrets in streamed text, split across two pieces, and in a command's output. */
function secretsInOutput(): Entry[] {
  const { threadId, turnId } = ids(6);
  const both = { threadId, turnId };
  return [
    ...opening(threadId),
    ...startTurn(3, threadId, turnId, "Show the key.", {
      approvalPolicy: "never",
      sandboxPolicy: FULL,
    }),
    note("item/started", {
      item: commandItem("exec-1", "cat key.txt", null),
      ...both,
      startedAtMs: later(),
    }),
    note("item/completed", {
      item: commandItem("exec-1", "cat key.txt", "first line\nsk-test-1234\n"),
      ...both,
      completedAtMs: later(),
    }),
    note("item/started", { item: message("msg-1", ""), ...both, startedAtMs: later() }),
    note("item/agentMessage/delta", { ...both, itemId: "msg-1", delta: "The key is sk-te" }),
    note("item/agentMessage/delta", { ...both, itemId: "msg-1", delta: "st-1234, and pin-42." }),
    note("item/completed", {
      item: message("msg-1", "The key is sk-test-1234, and pin-42."),
      ...both,
      completedAtMs: later(),
    }),
    note("turn/completed", { threadId, turn: turn(turnId, "completed") }),
    exit("success"),
  ];
}

function fileChanges(): Entry[] {
  const { threadId, turnId } = ids(7);
  const both = { threadId, turnId };
  const change = (status: "inProgress" | "completed"): ThreadItem => ({
    type: "fileChange",
    id: "patch-1",
    changes: [
      { path: "<workspace>/notes.txt", kind: { type: "add" }, diff: "hello\n" },
      { path: "<workspace>/plan.md", kind: { type: "update", move_path: null }, diff: "-a\n+b\n" },
      { path: "<workspace>/old.txt", kind: { type: "delete" }, diff: "" },
      {
        path: "<workspace>/draft.md",
        kind: { type: "update", move_path: "<workspace>/final.md" },
        diff: "",
      },
      { path: "/elsewhere/outside.txt", kind: { type: "update", move_path: null }, diff: "+c\n" },
    ],
    status,
  });
  return [
    ...opening(threadId),
    ...startTurn(3, threadId, turnId, "Tidy the notes.", {
      approvalPolicy: "never",
      sandboxPolicy: FULL,
    }),
    note("item/started", { item: change("inProgress"), ...both, startedAtMs: later() }),
    note("item/completed", { item: change("completed"), ...both, completedAtMs: later() }),
    note("turn/completed", { threadId, turn: turn(turnId, "completed") }),
    exit("success"),
  ];
}

/**
 * What Codex says of itself while the conversation starts, before anyone listens: the warning the
 * adapter's own setting makes it say, another warning, and tool servers' start statuses; then a
 * tool server of another conversation during the turn.
 */
function programNotices(): Entry[] {
  const { threadId, turnId } = ids(8);
  const both = { threadId, turnId };
  const open = opening(threadId);
  const server = (name: string, status: McpServerStartupStatusNotification["status"]) =>
    note("mcpServer/startupStatus/updated", { threadId, name, status, error: null });
  return [
    ...open.slice(0, -1),
    // The warning the adapter's own setting makes Codex say, which is dropped, and another.
    note("warning", {
      message:
        "Under-development features enabled: concurrent_reasoning_summaries. To suppress this " +
        "warning, set `suppress_unstable_features_warning = true` in /srv/person/settings/config.toml.",
    }),
    note("warning", {
      message: "The model in /srv/person/settings/config.toml is not offered; using the default.",
    }),
    open.at(-1)!,
    server("clawtrate", "starting"),
    server("docs", "starting"),
    server("clawtrate", "ready"),
    note("mcpServer/startupStatus/updated", {
      threadId,
      name: "docs",
      status: "failed",
      error: "connection refused",
    }),
    ...startTurn(3, threadId, turnId, "Say hi.", { approvalPolicy: "never", sandboxPolicy: FULL }),
    note("mcpServer/startupStatus/updated", {
      threadId: "019a0000-0000-7000-8000-0000000000ff",
      name: "elsewhere",
      status: "failed",
    }),
    note("item/completed", { item: message("msg-1", "Hi."), ...both, completedAtMs: later() }),
    note("turn/completed", { threadId, turn: turn(turnId, "completed") }),
    exit("success"),
  ];
}

export const HAND_MADE: Record<
  string,
  { readonly description: string; readonly entries: () => Entry[] }
> = {
  file_change_declined: {
    description: "A file change asked for under on-request approvals, declined by the person.",
    entries: fileChangeDeclined,
  },
  usage_limit: {
    description:
      "A turn that stops on the account's usage limit, with the limit's reset time known.",
    entries: usageLimit,
  },
  process_ended: {
    description: "The process ends in the middle of a turn, with a command waiting for approval.",
    entries: processEnded,
  },
  late_item: {
    description: "A late item of a finished turn arrives after the next turn was asked for.",
    entries: lateItem,
  },
  resume_gone: {
    description: "A resume of a conversation Codex no longer has, then a new conversation.",
    entries: resumeGone,
  },
  limits_at_open: {
    description:
      "Limits sent while the conversation starts, then a sparse update and an empty one.",
    entries: limitsAtOpen,
  },
  file_changes: {
    description:
      "One patch that makes, changes, removes and moves files, one of them outside the folder.",
    entries: fileChanges,
  },
  secrets_in_output: {
    description: "Secrets in a command's output and in streamed text split across two pieces.",
    entries: secretsInOutput,
  },
  said_twice: {
    description:
      "A sentence said while a command runs, under the command's id, and again as the answer.",
    entries: saidTwice,
  },
  program_notices: {
    description:
      "Warnings and tool servers' start statuses, before anyone listens and during a turn.",
    entries: programNotices,
  },
};

/** A hand-made recording as its .ndjson file holds it. */
export function handMadeText(scenario: string): string {
  const made = HAND_MADE[scenario]!;
  clock = AT;
  const header = {
    type: "transcript_start",
    provider: "codex",
    protocol: "codex.app-server",
    version: "0.171.0",
    scenario,
    metadata: { handMade: true, description: made.description, model: MODEL },
  };
  return [header, ...made.entries()].map((line) => `${JSON.stringify(line)}\n`).join("");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const scenario of Object.keys(HAND_MADE)) {
    const file = new URL(`../recordings/${scenario}/codex_transcript.ndjson`, import.meta.url);
    writeFileSync(file, handMadeText(scenario));
  }
}
