// What Codex's notifications mean for the running turn.

import type { AgentEvent, NoticeEvent, TokensUsed } from "../adapter.ts";
import { lessTokens, usageCount } from "../usage.ts";
import { tryingAgain } from "./failure.ts";
import { workItem } from "./items.ts";
import type { AccountRateLimitsUpdatedNotification } from "./protocol/v2/AccountRateLimitsUpdatedNotification.ts";
import type { AgentMessageDeltaNotification } from "./protocol/v2/AgentMessageDeltaNotification.ts";
import type { ErrorNotification } from "./protocol/v2/ErrorNotification.ts";
import type { FileUpdateChange } from "./protocol/v2/FileUpdateChange.ts";
import type { ItemCompletedNotification } from "./protocol/v2/ItemCompletedNotification.ts";
import type { RateLimitSnapshot } from "./protocol/v2/RateLimitSnapshot.ts";
import type { ServerRequestResolvedNotification } from "./protocol/v2/ServerRequestResolvedNotification.ts";
import type { ThreadItem } from "./protocol/v2/ThreadItem.ts";
import type { ThreadTokenUsageUpdatedNotification } from "./protocol/v2/ThreadTokenUsageUpdatedNotification.ts";
import type { TokenUsageBreakdown } from "./protocol/v2/TokenUsageBreakdown.ts";
import type { TurnCompletedNotification } from "./protocol/v2/TurnCompletedNotification.ts";
import type { TurnError } from "./protocol/v2/TurnError.ts";
import type { TurnStatus } from "./protocol/v2/TurnStatus.ts";
import type { RpcId } from "./rpc.ts";
import type { Turn } from "./turn.ts";

/** What Codex last said its conversation used in all, whatever turn it named; not there before it did. */
export interface ConversationUsed {
  total?: TokensUsed;
}

export interface NotificationEffect {
  readonly events?: readonly AgentEvent[];
  /** What Codex said of itself, with a turn or without. */
  readonly notices?: readonly AgentEvent[];
  /** Codex said the turn started. */
  readonly started?: boolean;
  readonly ended?: { readonly status: TurnStatus; readonly error: TurnError | null };
  readonly limits?: RateLimitSnapshot;
  /** A request of Codex's that no longer waits for an answer. */
  readonly resolvedRequest?: RpcId;
}

export function notificationEffect(
  method: string,
  params: unknown,
  at: {
    readonly threadId: string | null;
    readonly turn: Turn | null;
    /** Codex's ids of the turns that have ended; their late frames belong to no turn. */
    readonly endedTurns: ReadonlySet<string>;
    readonly hide: (text: string) => string;
    /** The engine's tool server's name, when the session has it. */
    readonly engineServer?: string | undefined;
    /** Gives back the engine's receipt on each done call of its tool. */
    readonly receipts?: boolean;
    /** The session's, kept from one turn to the next. */
    readonly used?: ConversationUsed;
  },
): NotificationEffect | null {
  if (method === "account/rateLimits/updated") {
    return { limits: (params as AccountRateLimitsUpdatedNotification).rateLimits };
  }
  if (method === "serverRequest/resolved") {
    return { resolvedRequest: (params as ServerRequestResolvedNotification).requestId };
  }
  if (method === "warning" || method === "mcpServer/startupStatus/updated") {
    const notice = noticeOf(method, params, at);
    return notice === undefined ? null : { notices: [{ type: "notice", notice }] };
  }
  if (method === "thread/tokenUsage/updated") {
    const events = usageEvents(params as ThreadTokenUsageUpdatedNotification, at);
    return events.length === 0 ? null : { events };
  }
  const { turn, threadId } = at;
  if (threadId === null || (params as { threadId?: unknown }).threadId !== threadId) return null;
  if (
    method === "item/completed" &&
    (params as ItemCompletedNotification).item.type === "contextCompaction"
  ) {
    const agentSessionId = threadId;
    return {
      notices: [{ type: "session", status: "ready", agentSessionId, compacted: true }],
      // Its model answered with the summary.
      events:
        turn?.codexId === (params as ItemCompletedNotification).turnId ? answeredAgain(turn) : [],
    };
  }
  if (!turn) return null;
  // Codex's id for the turn comes from turn/start's answer or turn/started, never from a frame
  // that only names a turn: a late frame of the turn before would name that one.
  const ours = (codexTurnId: string) => turn.codexId === codexTurnId;
  switch (method) {
    case "turn/started": {
      const { id } = (params as TurnCompletedNotification).turn;
      if (turn.codexId === null && !at.endedTurns.has(id)) turn.learn(id);
      if (!ours(id)) return null;
      turn.started = true;
      return { started: true };
    }
    case "turn/completed": {
      const { turn: done } = params as TurnCompletedNotification;
      return ours(done.id) ? { ended: { status: done.status, error: done.error } } : null;
    }
    case "error": {
      const { turnId, error, willRetry } = params as ErrorNotification;
      if (!ours(turnId)) return null;
      if (!willRetry) {
        turn.lastError = error;
        return null;
      }
      const trying = tryingAgain(error);
      if (trying === undefined || turn.stopping) return null;
      turn.tryingAgain = true;
      return { events: [{ type: "trying_again", turnId: turn.id, trying }] };
    }
    case "model/rerouted": {
      // The vendored protocol has no type for it. It names no effort, so none is confirmed.
      const { turnId, toModel } = params as { turnId: string; toModel?: unknown };
      if (!ours(turnId)) return null;
      const model = typeof toModel === "string" && toModel.trim() !== "" ? { model: toModel } : {};
      return { events: [{ type: "turn_settings", turnId: turn.id, ...model }] };
    }
    case "item/started":
    case "item/completed": {
      const { item, turnId } = params as ItemCompletedNotification;
      // A change's paths are kept whenever it is seen, even before the turn's id is known, so the
      // request that follows it finds them.
      if (item.type === "fileChange") turn.changes.set(item.id, changedPaths(item.changes));
      if (!ours(turnId)) return null;
      if (item.type === "collabAgentToolCall" || item.type === "subAgentActivity")
        turn.helped = true;
      const completed = method === "item/completed";
      const answers = !completed && !DOES_NOTHING.has(item.type);
      return {
        events: [
          ...(answers ? answeredAgain(turn) : []),
          ...itemEvents(turn, item, completed, at.hide, at.engineServer, at.receipts === true),
        ],
      };
    }
    case "item/agentMessage/delta": {
      const { itemId, turnId, delta } = params as AgentMessageDeltaNotification;
      if (!ours(turnId)) return null;
      const text = (turn.messages.get(itemId) ?? "") + delta;
      turn.messages.set(itemId, text);
      return {
        events: [
          ...answeredAgain(turn),
          { type: "message", turnId: turn.id, id: itemId, text, streaming: true },
        ],
      };
    }
    default:
      return null;
  }
}

/** Ends what `trying_again` said, ahead of the first of what the turn's model answered. */
function answeredAgain(turn: Turn): AgentEvent[] {
  if (!turn.tryingAgain) return [];
  turn.tryingAgain = false;
  return [{ type: "trying_again", turnId: turn.id, trying: null }];
}

/** Its input counts what was read again too. */
const tokensOf = (used: TokenUsageBreakdown): TokensUsed => ({
  read: used.inputTokens - used.cachedInputTokens,
  reread: used.cachedInputTokens,
  written: used.outputTokens,
});

/**
 * The turn's own use so far: its conversation's running total less what it was before the turn.
 * That is the last total Codex said before the turn's first report, in the turn before or as the
 * conversation was resumed. Codex says that total again under a new turn's id when the turn's first
 * call is stopped, refused or cut, so only a total never said before leaves its last call to be
 * taken as the turn's.
 */
function usageEvents(
  { threadId, turnId, tokenUsage }: ThreadTokenUsageUpdatedNotification,
  at: { threadId: string | null; turn: Turn | null; used?: ConversationUsed },
): AgentEvent[] {
  // One said as the conversation is resumed can come before its id is known: it can be no other's.
  if (at.threadId !== null && threadId !== at.threadId) return [];
  const total = tokensOf(tokenUsage.total);
  const before = at.used?.total ?? lessTokens(total, tokensOf(tokenUsage.last));
  if (at.used) at.used.total = total;
  const { turn } = at;
  if (turn === null || turn.codexId !== turnId) return [];
  turn.usedBefore ??= before;
  const count = usageCount({ tokens: lessTokens(total, turn.usedBefore) });
  if (count === undefined) return [];
  const part = turn.helped ? { covers: "part" as const } : {};
  return [{ type: "usage", turnId: turn.id, of: "turn", count, ...part }];
}

/** The paths a file change names, moves' new paths included. */
export const changedPaths = (changes: readonly FileUpdateChange[]): string[] =>
  changes.flatMap(({ path, kind }) =>
    kind.type === "update" && kind.move_path !== null ? [path, kind.move_path] : [path],
  );

function itemEvents(
  turn: Turn,
  item: ThreadItem,
  completed: boolean,
  hide: (text: string) => string,
  engineServer: string | undefined,
  receipts: boolean,
): AgentEvent[] {
  if (item.type === "agentMessage") {
    const text = completed ? item.text : (turn.messages.get(item.id) ?? item.text);
    if (completed) turn.messages.delete(item.id);
    else turn.messages.set(item.id, text);
    return [
      {
        type: "message",
        turnId: turn.id,
        id: item.id,
        text,
        streaming: !completed,
        ...(completed && item.phase && { phase: item.phase }),
      },
    ];
  }
  const view = workItem(item, completed, hide, engineServer, receipts);
  if (view) return [{ type: "work_item", turnId: turn.id, id: item.id, ...view }];
  if (!DOES_NOTHING.has(item.type)) turn.acted = true;
  return [];
}

/**
 * The items not shown that do nothing: what Codex was given, and its shortening of its own
 * conversation. Any other one may have done something, a sub-agent's work or a type newer than this
 * app, so the harmless are named here, never the others.
 */
const DOES_NOTHING: ReadonlySet<string> = new Set([
  "userMessage",
  "hookPrompt",
  "contextCompaction",
] satisfies ThreadItem["type"][]);

/**
 * How Codex's warning begins when a feature still under development is on. The adapter turns one
 * on in every conversation (`features.concurrent_reasoning_summaries` in `conversation.ts`), so
 * Codex says it at every session's start: about a setting the person did not choose, asking them
 * to change their own config file. It is dropped.
 */
export const OWN_SETTING_WARNING = "Under-development features enabled";

/**
 * A warning's words, the name of a tool server Codex says failed to start, or that the server it
 * has under the engine's tool server's name is ready; undefined for any other status and for
 * another conversation's. The vendored protocol has neither type: a warning is read as
 * `{ message }`, a status as `{ threadId?, name, status, error? }`.
 */
function noticeOf(
  method: string,
  params: unknown,
  at: {
    readonly threadId: string | null;
    readonly hide: (text: string) => string;
    readonly engineServer?: string | undefined;
  },
): NoticeEvent["notice"] | undefined {
  if (typeof params !== "object" || params === null) return undefined;
  const { threadId, message, name, status } = params as Record<string, unknown>;
  if (typeof threadId === "string" && at.threadId !== null && threadId !== at.threadId) {
    return undefined;
  }
  if (method === "warning") {
    return typeof message === "string" &&
      message.trim() !== "" &&
      !message.startsWith(OWN_SETTING_WARNING)
      ? { kind: "warning", text: at.hide(message) }
      : undefined;
  }
  if (status === "ready" && at.engineServer !== undefined && name === at.engineServer) {
    return { kind: "engine_tools_ready" };
  }
  return status === "failed" && typeof name === "string" && name !== ""
    ? { kind: "tool_server_failed", name: at.hide(name) }
    : undefined;
}
