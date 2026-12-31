import { createHash } from "node:crypto";
import type { AgentLimits, LimitWindow, TryingAgain, TurnFailure } from "../adapter.ts";
import type { CodexErrorInfo } from "./protocol/v2/CodexErrorInfo.ts";
import type { RateLimitSnapshot } from "./protocol/v2/RateLimitSnapshot.ts";
import type { TurnError } from "./protocol/v2/TurnError.ts";
import { RpcError } from "./rpc.ts";

/** The id of Codex's default quota; an update that names none is of it. */
export const DEFAULT_QUOTA = "codex";

/**
 * `quotas`: what Codex last said of each of its quotas (`limitId`), each kept apart. `acted`: the
 * turn did something its events don't show (`Turn.acted`). `provider`: whose model the conversation
 * is on, as Codex names them.
 */
export function turnFailure(
  error: TurnError | null,
  quotas: readonly RateLimitSnapshot[],
  acted = false,
  provider?: string,
): TurnFailure {
  const message = error?.additionalDetails?.trim() || error?.message;
  const said = message ? { message } : {};
  const info = error?.codexErrorInfo ?? null;
  if (info === "serverOverloaded") return { kind: "busy", ...said };
  // Codex's own code is for a sign-in it could not renew; a key the service refused is a plain 401.
  // That of a provider of the person's own is no sign-in of Codex's: its words tell them more.
  if (info === "unauthorized" || (httpStatus(info) === 401 && provider === "openai"))
    return { kind: "not_signed_in", ...said };
  if (info === "modelNotFound") return { kind: "model_refused", ...said };
  // Too many requests at once is no plan used up, unless one of its limits is full or none is known.
  const tooMany = info === "rateLimitExceeded" || httpStatus(info) === 429;
  const known = quotas.some((quota) => (quota.primary ?? quota.secondary) != null);
  if (tooMany && known && fullWindows(quotas).length === 0) return { kind: "busy", ...said };
  if (info === "usageLimitExceeded" || tooMany) {
    const resetsAt = limitResetsAt(quotas);
    return { kind: "usage_limit", ...(resetsAt ? { resetsAt } : {}), ...said };
  }
  if (info === "contextWindowExceeded") {
    return { kind: "other", tooLong: true, ...(acted ? { acted: true as const } : {}), ...said };
  }
  return { kind: "other", ...said };
}

/**
 * A retry of Codex's own as the engine may say it: its two numbers, which only its message's end
 * gives ("Reconnecting... 2/5"), and one of the engine's words. Undefined for one without numbers.
 */
export function tryingAgain({ message, codexErrorInfo: info }: TurnError): TryingAgain | undefined {
  const [, attempt, of] = (/ (\d+)\/(\d+)$/.exec(message) ?? []).map(Number);
  if (attempt === undefined || of === undefined) return undefined;
  const status = httpStatus(info);
  if (info === "rateLimitExceeded" || status === 429) return { attempt, of, reason: "rate_limit" };
  if (info === "serverOverloaded") return { attempt, of, reason: "busy" };
  // Codex failed to connect, and with no status there was no answer at all.
  return typeof info === "object" && info !== null && status === null
    ? { attempt, of, reason: "connection" }
    : { attempt, of };
}

/**
 * Whether Codex refused a turn's start for its model, effort or speed: a request it calls invalid
 * that names one of them.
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
  // The default quota keeps the two ids older engines and apps know. Other quotas use the
  // same two names, so distinguish them without forwarding a program's raw id or label.
  const { limitId } = limits;
  const prefix =
    typeof limitId === "string" && limitId !== "" && limitId !== DEFAULT_QUOTA
      ? `window_${createHash("sha256").update(limitId).digest("hex").slice(0, 32)}_`
      : "";
  const windows: LimitWindow[] = [];
  for (const id of ["primary", "secondary"] as const) {
    const window = limits[id];
    if (window == null) continue;
    const { usedPercent, windowDurationMins: windowMinutes } = window;
    const resetsAt = isoFromSeconds(window.resetsAt);
    windows.push({
      id: prefix + id,
      ...(Number.isFinite(usedPercent) ? { usedPercent } : {}),
      ...(resetsAt === undefined ? {} : { resetsAt }),
      ...(windowMinutes == null ? {} : { windowMinutes }),
    });
  }
  if (windows.length === 0 && limits.planType == null) return undefined;
  return { windows, ...(limits.planType == null ? {} : { plan: limits.planType }) };
}

const fullWindows = (quotas: readonly RateLimitSnapshot[]) =>
  quotas
    .flatMap((quota) => [quota.primary, quota.secondary])
    .filter((window) => window != null && window.usedPercent >= 100);

/**
 * When every exhausted window of every quota resets, the latest of them; unknown if one gives no
 * time.
 */
function limitResetsAt(quotas: readonly RateLimitSnapshot[]): string | undefined {
  const windows = fullWindows(quotas);
  if (windows.length === 0 || windows.some((window) => window?.resetsAt == null)) return undefined;
  const latest = Math.max(...windows.map((window) => window!.resetsAt!));
  return isoFromSeconds(latest);
}

function httpStatus(info: CodexErrorInfo | null): number | null {
  if (typeof info !== "object" || info === null) return null;
  const detail = Object.values(info)[0] as { httpStatusCode?: unknown } | undefined;
  return typeof detail?.httpStatusCode === "number" ? detail.httpStatusCode : null;
}
