// How a failed Codex turn is told: a usage limit with its reset time, not being signed in, or the rest.

import type { TurnFailure } from "../adapter.ts";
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
