// The subscriptions' limits as the screens read a gateway's providers' limits: one entry a
// subscription, from the engine's latest shell. The state keeps the fields core's type names; the
// `readUsageLimits` answer has what the engine has beyond them too.
import {
  initialUsage,
  MAX_LIMIT_PROVIDERS,
  MAX_LIMIT_WINDOWS,
  type ClawtrateState,
  type LimitWindow,
  type ProviderLimit,
  type ProviderLimits,
} from "@clawtrate/core";
import { isOffered, type ShellBot, type ShellSubscription } from "@clawtrate/engine/wire";
import { accountIdOf, AGENT_NAMES } from "./accounts.ts";

/** A window, with how long it is: what the engine has beyond what the screens read. */
export type SubscriptionWindow = LimitWindow & { windowMinutes: number | null };

/** A subscription's limits, with what the engine has beyond what the screens read. */
export type SubscriptionLimit = ProviderLimit & {
  windows: SubscriptionWindow[];
  account: string;
  subscription: string;
  plan: string | null;
  seenAt: number | null;
  /** Set while a turn on it last stopped on a usage limit; `until` when that limit resets. */
  out: { until: number | null } | null;
};

export type SubscriptionLimits = ProviderLimits & { providers: SubscriptionLimit[] };

/** How long the windows are that an agent names without saying (Claude Code's). */
const ID_MINUTES: Readonly<Record<string, number>> = { five_hour: 300, seven_day: 10080 };
/** The model a window is of, when only its id says (Claude Code's). */
const ID_NAMES: Readonly<Record<string, string>> = {
  seven_day_opus: "Opus",
  seven_day_sonnet: "Sonnet",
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

/**
 * Whether how much of each subscription is used is this person's to see: with a team, a Member's
 * shell has no limits (null, as before a session reported any) and marks every bot `cantStartMain`.
 */
export const toldLimits = (bots: readonly Pick<ShellBot, "cantStartMain">[]): boolean =>
  !bots.some((bot) => bot.cantStartMain === true);

function limitOf(subscription: ShellSubscription, told: boolean): SubscriptionLimit {
  const { limits } = subscription;
  const windows: SubscriptionWindow[] = [];
  // A window is kept only with a percentage the agent gave.
  for (const window of limits?.windows ?? []) {
    if (window.usedPercent === undefined) continue;
    const resetAt = window.resetsAt === undefined ? NaN : Date.parse(window.resetsAt);
    const minutes = Object.hasOwn(ID_MINUTES, window.id) ? ID_MINUTES[window.id] : undefined;
    const name = Object.hasOwn(ID_NAMES, window.id) ? ID_NAMES[window.id] : undefined;
    // Its own time, else the subscription's, as an older record keeps it, marked as such.
    const readAt = window.recordedAt ?? limits?.seenAt;
    windows.push({
      label: window.name ?? name ?? labelOf(window.windowMinutes ?? minutes),
      usedPercent: Math.max(0, Math.min(100, window.usedPercent)),
      resetAt: Number.isFinite(resetAt) ? resetAt : null,
      ...(readAt === undefined ? {} : { readAt }),
      ...(window.recordedAt === undefined ? { readAtShared: true as const } : {}),
      windowMinutes: window.windowMinutes ?? null,
    });
  }
  return {
    provider: subscription.agent,
    displayName: subscription.isDefault ? AGENT_NAMES[subscription.agent] : subscription.name,
    windows: windows.slice(0, MAX_LIMIT_WINDOWS),
    error: null,
    account: accountIdOf(subscription),
    ...(limits?.none ? { none: true as const } : {}),
    ...(limits?.ended ? { endedAt: limits.seenAt } : {}),
    ...(limits === null && !told ? { notTold: true as const } : {}),
    subscription: subscription.id,
    plan: limits?.plan ?? null,
    seenAt: limits?.seenAt ?? null,
    out: subscription.out,
  };
}

export function limitsOf(
  subscriptions: readonly ShellSubscription[],
  offers: (agent: unknown) => boolean = isOffered,
  told = true,
): SubscriptionLimits {
  // Only the agents the engine offers: one a newer engine has of another is never listed here.
  const offered = subscriptions.filter((each) => offers(each.agent));
  const providers = offered.slice(0, MAX_LIMIT_PROVIDERS).map((each) => limitOf(each, told));
  // The figures are as of the oldest time any of them was seen. With no figures, the screens say
  // the time of every subscription, so one never read leaves it out (#2211).
  const seen = providers.flatMap((each) => (each.seenAt === null ? [] : [each.seenAt]));
  const covered =
    seen.length === providers.length || providers.some((each) => each.windows.length > 0);
  return {
    status: "ok",
    updatedAt: seen.length === 0 || !covered ? null : Math.min(...seen),
    providers,
    refreshing: false,
  };
}

/** The state's limits from the shell's subscriptions; the same object while they read the same. */
export function foldUsage(
  state: ClawtrateState,
  subscriptions: readonly ShellSubscription[],
  offers: (agent: unknown) => boolean = isOffered,
  told = true,
): ClawtrateState {
  const { providers, ...rest } = limitsOf(subscriptions, offers, told);
  const limits: ProviderLimits = {
    ...rest,
    providers: providers.map(
      ({ provider, displayName, windows, error, account, none, endedAt, notTold }) => ({
        provider,
        displayName,
        windows: windows.map(({ label, usedPercent, resetAt, readAt, readAtShared }) => ({
          label,
          usedPercent,
          resetAt,
          ...(readAt === undefined ? {} : { readAt }),
          ...(readAtShared ? { readAtShared } : {}),
        })),
        error,
        ...(account === undefined ? {} : { account }),
        ...(none ? { none } : {}),
        ...(endedAt === undefined ? {} : { endedAt }),
        ...(notTold ? { notTold } : {}),
      }),
    ),
  };
  const usage = state.usage ?? initialUsage;
  if (JSON.stringify(usage.limits) === JSON.stringify(limits)) return state;
  return { ...state, usage: { ...usage, limits } };
}
