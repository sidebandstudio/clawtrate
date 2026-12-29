import type { LimitWindow } from "@clawtrate/core";

/** Round the figure the program reported first, so the two displayed shares add to 100. */
export const percentUsed = (used: number) => Math.round(used);
export const percentLeft = (used: number) => Math.min(100, Math.max(0, 100 - percentUsed(used)));

export const hasReset = (window: LimitWindow, now: number) =>
  window.resetAt !== null && window.resetAt <= now;

export const LIMIT_STALE_MS = 6 * 3_600_000;

/** Usage accepts a reading exactly six hours old. Wake at the first instant beyond that. */
export const staleAt = (window: LimitWindow) =>
  window.readAt === undefined ? null : window.readAt + LIMIT_STALE_MS + 1;

export function tooOld(window: LimitWindow, now: number): boolean {
  const at = staleAt(window);
  return at !== null && at <= now;
}
