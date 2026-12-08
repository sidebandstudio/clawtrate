// The subscriptions' limits as the screens read a gateway's providers' limits: one entry a
// subscription, from the engine's latest shell.
import {
  MAX_LIMIT_PROVIDERS,
  MAX_LIMIT_WINDOWS,
  type LimitWindow,
  type ProviderLimit,
  type ProviderLimits,
} from "@clawtrate/core";
import type { BotAgent, ShellSubscription } from "@clawtrate/engine/wire";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";

/** Before the engine's first shell there is nothing to say of its subscriptions. */
export const NO_SUBSCRIPTIONS_YET = "The engine hasn't sent its subscriptions yet.";

/** A default subscription is called by its agent's name. */
const AGENT_NAMES: Readonly<Record<BotAgent, string>> = { codex: "Codex", claude: "Claude Code" };

/** A window, with how long it is: what the engine has beyond what the screens read. */
export type SubscriptionWindow = LimitWindow & { windowMinutes: number | null };

/** A subscription's limits, with what the engine has beyond what the screens read. */
export type SubscriptionLimit = ProviderLimit & {
  windows: SubscriptionWindow[];
  subscription: string;
  plan: string | null;
  seenAt: number | null;
  /** Set while a turn on it last stopped on a usage limit; `until` when that limit resets. */
  out: { until: number | null } | null;
};

/** A window's name from its length: "5-hour", "Weekly". */
function labelOf(minutes: number | undefined): string {
  if (minutes === undefined || minutes <= 0) return "Limit";
  if (minutes === 1440) return "Daily";
  if (minutes === 10080) return "Weekly";
  if (minutes % 1440 === 0) return `${minutes / 1440}-day`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  return `${minutes}-minute`;
}

function limitOf(subscription: ShellSubscription): SubscriptionLimit {
  const { limits } = subscription;
  const windows: SubscriptionWindow[] = [];
  // A window is kept only with a percentage the agent gave.
  for (const window of limits?.windows ?? []) {
    if (window.usedPercent === undefined) continue;
    const resetAt = window.resetsAt === undefined ? NaN : Date.parse(window.resetsAt);
    windows.push({
      label: labelOf(window.windowMinutes),
      usedPercent: Math.max(0, Math.min(100, window.usedPercent)),
      resetAt: Number.isFinite(resetAt) ? resetAt : null,
      windowMinutes: window.windowMinutes ?? null,
    });
  }
  return {
    provider: subscription.agent,
    displayName: subscription.isDefault ? AGENT_NAMES[subscription.agent] : subscription.name,
    windows: windows.slice(0, MAX_LIMIT_WINDOWS),
    error: null,
    subscription: subscription.id,
    plan: limits?.plan ?? null,
    seenAt: limits?.seenAt ?? null,
    out: subscription.out,
  };
}

export const USAGE_COMMANDS = {
  async readUsageLimits(command, { client }): Promise<ProviderLimits> {
    heldTo(client, command.stamp);
    const subscriptions = client.subscriptions();
    if (subscriptions === null) throw new Error(NO_SUBSCRIPTIONS_YET);
    const providers = subscriptions.slice(0, MAX_LIMIT_PROVIDERS).map(limitOf);
    // The figures are as of the oldest time any of them was seen.
    const seen = providers.flatMap((each) => (each.seenAt === null ? [] : [each.seenAt]));
    return {
      status: "ok",
      updatedAt: seen.length === 0 ? null : Math.min(...seen),
      providers,
      refreshing: false,
    };
  },
} satisfies Handlers;
