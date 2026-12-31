import type { ProviderLimits } from "@clawtrate/core";
import { useEffect, useMemo, useState } from "react";
import { staleAt } from "./limit-reading.ts";

/** The longest a timer can wait: past it, it fires at once. */
export const MAX_WAIT_MS = 2 ** 31 - 1;

/** The earliest of `resets` still after `now`; null with none, a limit given no time "for now". */
export function nextReset(
  resets: readonly (number | null | undefined)[],
  now: number,
): number | null {
  const ahead = resets.filter((at): at is number => typeof at === "number" && at > now);
  return ahead.length === 0 ? null : Math.min(...ahead);
}

/** A clock as `wakeAt` reads it: the time, and a wait that can be stopped. */
export type WakeClock = { now(): number; after(ms: number, fn: () => void): () => void };

const timers: WakeClock = {
  now: () => Date.now(),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * Calls `wake` once `at` has come, never before: each wait no longer than a timer can hold, and
 * the time read again whenever one ends, so a far reset or a timer that fires early waits on.
 * Returns the way to stop it.
 */
export function wakeAt(at: number, wake: () => void, clock: WakeClock = timers): () => void {
  let stop = () => {};
  let stopped = false;
  const arm = () => {
    if (stopped) return;
    const wait = at - clock.now();
    if (wait <= 0) return wake();
    stop = clock.after(Math.min(wait, MAX_WAIT_MS), arm);
  };
  arm();
  return () => {
    stopped = true;
    stop();
  };
}

/**
 * Now, every 30 seconds and again the moment the earliest of `resets` still ahead comes, so a
 * used-up card ends at its reset rather than at the next tick. A changed reset waits for the new
 * one; with none, nothing waits. Nothing is written when it wakes.
 */
export function useNowUntil(resets: readonly (number | null | undefined)[]): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const next = nextReset(resets, now);
  useEffect(() => (next === null ? undefined : wakeAt(next, () => setNow(Date.now()))), [next]);
  return now;
}

/** A shared report time can age a figure out, but is never the window's own timestamp. */
export function usePlanReadings(report: ProviderLimits | undefined) {
  const limits = useMemo(() => {
    if (!report || report.updatedAt === null) return report;
    const { updatedAt } = report;
    return {
      ...report,
      providers: report.providers.map((provider) => ({
        ...provider,
        windows: provider.windows.map((window) =>
          window.readAt === undefined
            ? { ...window, readAt: updatedAt, readAtShared: true as const }
            : window,
        ),
      })),
    };
  }, [report]);
  const now = useNowUntil(
    limits?.providers.flatMap((each) =>
      each.windows.flatMap((window) => [window.resetAt, staleAt(window)]),
    ) ?? [],
  );
  return { limits, now };
}
