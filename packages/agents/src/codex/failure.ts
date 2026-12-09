// How a failed Codex turn is told: a usage limit with its reset time, not being signed in, or the rest.

import type { AgentLimits, LimitWindow, TurnFailure } from "../adapter.ts";
import type { CodexErrorInfo } from "./protocol/v2/CodexErrorInfo.ts";
import type { RateLimitSnapshot } from "./protocol/v2/RateLimitSnapshot.ts";
import type { TurnError } from "./protocol/v2/TurnError.ts";
import { RpcError } from "./rpc.ts";

export function turnFailure(
  error: TurnError | null,
  limits: RateLimitSnapshot | null,
): TurnFailure {
  const message = error?.additionalDetails?.trim() || error?.message;
  const said = message ? { message } : {};
  const info = error?.codexErrorInfo ?? null;
  if (info === "unauthorized") return { kind: "not_signed_in", ...said };
  if (info === "modelNotFound") return { kind: "model_refused" };
  if (info === "usageLimitExceeded" || info === "rateLimitExceeded" || httpStatus(info) === 429) {
    const resetsAt = limitResetsAt(limits);
    return { kind: "usage_limit", ...(resetsAt ? { resetsAt } : {}), ...said };
  }
  return { kind: "other", ...said };
}

/**
 * Whether Codex refused a turn's start for its model, effort or speed: a request it calls invalid
 * that names one of them. Only that is read of its words; they are not passed on.
 */
export function refusedChoice(error: unknown): boolean {
  return (
    error instanceof RpcError &&
    (error.code === -32600 || error.code === -32602) &&
    /\b(model|effort|service ?tier|servicetier)\b/i.test(error.message)
  );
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

/** A time in seconds since the epoch as ISO 8601; undefined for what is not a time. */
export function isoFromSeconds(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const time = new Date(value * 1000);
  return Number.isNaN(time.getTime()) ? undefined : time.toISOString();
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
    const { usedPercent, windowDurationMins: windowMinutes } = window;
    const resetsAt = isoFromSeconds(window.resetsAt);
    windows.push({
      id,
      ...(Number.isFinite(usedPercent) ? { usedPercent } : {}),
      ...(resetsAt === undefined ? {} : { resetsAt }),
      ...(windowMinutes == null ? {} : { windowMinutes }),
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
