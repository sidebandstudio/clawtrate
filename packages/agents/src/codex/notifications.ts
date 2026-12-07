// What Codex's notifications mean for the running turn.

import type { AgentEvent } from "../adapter.ts";
import { workItem } from "./items.ts";
import type { AccountRateLimitsUpdatedNotification } from "./protocol/v2/AccountRateLimitsUpdatedNotification.ts";
import type { AgentMessageDeltaNotification } from "./protocol/v2/AgentMessageDeltaNotification.ts";
import type { ErrorNotification } from "./protocol/v2/ErrorNotification.ts";
import type { ItemCompletedNotification } from "./protocol/v2/ItemCompletedNotification.ts";
import type { RateLimitSnapshot } from "./protocol/v2/RateLimitSnapshot.ts";
import type { ServerRequestResolvedNotification } from "./protocol/v2/ServerRequestResolvedNotification.ts";
import type { ThreadItem } from "./protocol/v2/ThreadItem.ts";
import type { TurnCompletedNotification } from "./protocol/v2/TurnCompletedNotification.ts";
import type { TurnError } from "./protocol/v2/TurnError.ts";
import type { TurnStatus } from "./protocol/v2/TurnStatus.ts";
import type { RpcId } from "./rpc.ts";
import type { Turn } from "./turn.ts";

export interface NotificationEffect {
  readonly events?: readonly AgentEvent[];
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
  },
): NotificationEffect | null {
  if (method === "account/rateLimits/updated") {
    return { limits: (params as AccountRateLimitsUpdatedNotification).rateLimits };
  }
  if (method === "serverRequest/resolved") {
    return { resolvedRequest: (params as ServerRequestResolvedNotification).requestId };
  }
  const { turn } = at;
  if (!turn || (params as { threadId?: unknown }).threadId !== at.threadId) return null;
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
      if (ours(turnId) && !willRetry) turn.lastError = error;
      return null;
    }
    case "item/started":
    case "item/completed": {
      const { item, turnId } = params as ItemCompletedNotification;
      if (!ours(turnId)) return null;
      return { events: itemEvents(turn, item, method === "item/completed", at.hide) };
    }
    case "item/agentMessage/delta": {
      const { itemId, turnId, delta } = params as AgentMessageDeltaNotification;
      if (!ours(turnId)) return null;
      const text = (turn.messages.get(itemId) ?? "") + delta;
      turn.messages.set(itemId, text);
      return { events: [{ type: "message", turnId: turn.id, id: itemId, text, streaming: true }] };
    }
    default:
      return null;
  }
}

function itemEvents(
  turn: Turn,
  item: ThreadItem,
  completed: boolean,
  hide: (text: string) => string,
): AgentEvent[] {
  if (item.type === "agentMessage") {
    const text = completed ? item.text : (turn.messages.get(item.id) ?? item.text);
    if (completed) turn.messages.delete(item.id);
    else turn.messages.set(item.id, text);
    return [{ type: "message", turnId: turn.id, id: item.id, text, streaming: !completed }];
  }
  const view = workItem(item, completed, hide);
  return view ? [{ type: "work_item", turnId: turn.id, id: item.id, ...view }] : [];
}
