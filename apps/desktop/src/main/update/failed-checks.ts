import type { UpdateTrack } from "@clawtrate/core";
import { parseReleaseDate } from "./feed.ts";

/** How long, and how many times, checks fail before the page says since when. */
export const FAILED_DAY_MS = 24 * 60 * 60 * 1000;
export const FAILED_DAY_CHECKS = 6;

/** The checks that failed since the last one that worked, each time in UTC. */
export interface FailedChecks {
  track: UpdateTrack;
  /** The last check that worked; null where none ever did. */
  worked: string | null;
  first: string;
  last: string;
  count: number;
}

/** What a file says, or null when it makes no sense. */
export function readFailedChecks(value: unknown): FailedChecks | null {
  if (!value || typeof value !== "object") return null;
  const { track, worked, first, last, count } = value as Record<string, unknown>;
  const [from, to] = [parseReleaseDate(first), parseReleaseDate(last)];
  const before = worked === null ? null : parseReleaseDate(worked);
  if ((track !== "stable" && track !== "nightly") || !from || !to || from > to) return null;
  if (before === null && worked !== null) return null;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) return null;
  return { track, worked: before, first: from, last: to, count };
}

/** `was` with one more failure at `at`. A clock set back starts the count again. */
export function anotherFailed(
  was: FailedChecks | null,
  track: UpdateTrack,
  at: string,
  lastCheck: { track: UpdateTrack; readAt: string } | null,
): FailedChecks {
  const same = was?.track === track ? was : null;
  const worked = same ? same.worked : lastCheck?.track === track ? lastCheck.readAt : null;
  return same && same.last <= at
    ? { ...same, last: at, count: same.count + 1 }
    : { track, worked, first: at, last: at, count: 1 };
}

/** Whether they are a full day of failed checks. A computer that was off or asleep made none. */
export function failedForADay({ first, last, count }: FailedChecks): boolean {
  return count >= FAILED_DAY_CHECKS && Date.parse(last) - Date.parse(first) >= FAILED_DAY_MS;
}
