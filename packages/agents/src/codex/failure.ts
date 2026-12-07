// How a failed Codex turn is told: a usage limit with its reset time, not being signed in, or the rest.

import type { AgentLimits, LimitWindow, TurnFailure } from "../adapter.ts";
import type { CodexErrorInfo } from "./protocol/v2/CodexErrorInfo.ts";
import type { RateLimitSnapshot } from "./protocol/v2/RateLimitSnapshot.ts";
import type { TurnError } from "./protocol/v2/TurnError.ts";

export function turnFailure(
  error: TurnError | null,
  limits: RateLimitSnapshot | null,
): TurnFailure {
  const message = error?.additionalDetails?.trim() || error?.message;
  const said = message ? { message } : {};
  const info = error?.codexErrorInfo ?? null;
  if (info === "unauthorized") return { kind: "not_signed_in", ...said };
  if (info === "usageLimitExceeded" || info === "rateLimitExceeded" || httpStatus(info) === 429) {
    const resetsAt = limitResetsAt(limits);
    return { kind: "usage_limit", ...(resetsAt ? { resetsAt } : {}), ...said };
  }
  return { kind: "other", ...said };
}

/** Folds Codex's sparse rate-limit update into what was known; a missing value keeps the old one. */
export function mergeLimits(
  known: RateLimitSnapshot | null,
  update: RateLimitSnapshot,
): RateLimitSnapshot {
  if (!known) return update;
  const kept = Object.entries(update).filter(([, value]) => value !== null);
  return { ...known, ...Object.fromEntries(kept) };
}

/**
 * Codex's limits as the session reports them: its two windows and its plan, as it gave them;
 * undefined when it gave none of them.
 */
export function codexLimits(limits: RateLimitSnapshot): AgentLimits | undefined {
  const windows: LimitWindow[] = [];
  for (const id of ["primary", "secondary"] as const) {
    const window = limits[id];
    if (window == null) continue;
    windows.push({
      id,
      usedPercent: window.usedPercent,
      ...(window.resetsAt == null
        ? {}
        : { resetsAt: new Date(window.resetsAt * 1000).toISOString() }),
      ...(window.windowDurationMins == null ? {} : { windowMinutes: window.windowDurationMins }),
    });
  }
  if (windows.length === 0 && limits.planType == null) return undefined;
  return { windows, ...(limits.planType == null ? {} : { plan: limits.planType }) };
}

/** When every exhausted window resets, the latest of them; unknown if one gives no time. */
function limitResetsAt(limits: RateLimitSnapshot | null): string | undefined {
  const windows = [limits?.primary, limits?.secondary].filter(
    (window) => window != null && window.usedPercent >= 100,
  );
  if (windows.length === 0 || windows.some((window) => window?.resetsAt == null)) return undefined;
  const latest = Math.max(...windows.map((window) => window!.resetsAt!));
  return new Date(latest * 1000).toISOString();
}

function httpStatus(info: CodexErrorInfo | null): number | null {
  if (typeof info !== "object" || info === null) return null;
  const detail = Object.values(info)[0] as { httpStatusCode?: unknown } | undefined;
  return typeof detail?.httpStatusCode === "number" ? detail.httpStatusCode : null;
}
