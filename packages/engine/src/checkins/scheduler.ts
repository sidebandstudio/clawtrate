import type { EngineRecord } from "../record.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";

/** How often `start()` looks for runs that are due. */
export const TICK_MS = 5000;

/** The time and the timers the scheduler uses; tests pass one they move by hand. */
export interface SchedulerClock {
  now(): number;
  /** Calls `fn` after `ms`; what it returns cancels that. */
  after(ms: number, fn: () => void): () => void;
}

/** An interrupted check has no result. A routine without files need not wait. */
export type CheckFiles = (
  id: string,
  stop: AbortSignal,
) => string[] | Promise<string[] | undefined>;

export interface CheckInScheduler {
  /** Fires due check-ins and counts those sent now. While running, later sends yield to other work. */
  tick(): number;
  start(): void;
  stop(): void;
  /** The last error a tick threw; the next tick tries again. */
  readonly lastError: unknown;
}

/**
 * The id a run is committed under: made from the check-in and its slot, so a tick that runs twice,
 * or two engines on one record, decide it once. Its prefix is one no client may use.
 */
export const fireCommandId = (checkInId: string, slot: number): string =>
  `${REPORT_ID_PREFIX}checkin:${checkInId}:${slot}`;

/** The id a purge is committed under, so it is decided once; its prefix is one no client may use. */
export const purgeCommandId = (checkInId: string): string =>
  `${REPORT_ID_PREFIX}checkin-purge:${checkInId}`;

interface Due {
  id: string;
  botId: string;
  nextRunAt: number;
}

export function createCheckInScheduler(options: {
  record: EngineRecord;
  clock: SchedulerClock;
  /**
   * Looks at the bot's folder again before its routine fires: a folder gone marks the bot missing,
   * and one put back since it was found missing runs the routine instead of failing it.
   */
  recheckBot?: (botId: string, signal: AbortSignal) => void | Promise<void | "unchecked">;
  /**
   * The name of the machine the bot works on when that isn't connected now, or when `two` computers
   * have connected on its join; else undefined.
   */
  away?: (botId: string) => { away: string; two?: true } | undefined;
  /** Whether the turn does nothing but wait for an answer, and may end for its routine's next run. */
  mayEnd?: (turnId: string) => boolean;
  /** The ids of the routine's files whose bytes are gone, of those not known to be. */
  lostFiles?: CheckFiles;
  /** When the computer started: Clawtrate was closed for a run due since then, before `start()`. */
  bootedAt?: number;
}): CheckInScheduler {
  const { record, clock, recheckBot, away, mayEnd, lostFiles, bootedAt } = options;
  let cancel: (() => void) | undefined;
  let lastError: unknown;
  /** The last time the computer slept: two ticks came much further apart than `TICK_MS`. */
  let lastSleep: { from: number; to: number } | undefined;
  /** When this began to look: nothing of Clawtrate's ran a routine due before it. */
  let startedAt: number | undefined;

  const checking = new Map<string, AbortController>();
  const retry = new Map<string, number>();

  // Manual ticks count synchronous sends. The running engine lets the socket answer between
  // them, including when one folder scan releases many routines together.
  const pending: (() => void)[] = [];
  let next: NodeJS.Immediate | undefined;
  const drain = () => {
    next = undefined;
    while (pending.length) {
      try {
        pending.shift()!();
      } catch (error) {
        lastError = error;
      }
      if (cancel && pending.length) {
        next = setImmediate(drain);
        return;
      }
    }
  };
  const afterScan = (run: () => void) => {
    pending.push(run);
    if (cancel) next ??= setImmediate(drain);
    else drain();
  };

  const fire = (
    item: Due,
    at: number,
    slept: typeof lastSleep,
    checked?: { changeId: string | undefined; lost: string[]; startedAt: number },
  ): number => {
    const { id, botId, nextRunAt: slot } = item;
    // Waiting must neither spend the grace period nor fire a future slot after a clock rollback.
    const now = Math.min(at, clock.now());
    if (slot > now) return 0;
    const ready = record.view((state) => {
      const current = state.checkIn(id);
      if (!current?.enabled || current.nextRunAt !== slot) return;
      // Files can change without moving the slot, even after the scan finished.
      if (checked && current.changeId !== checked.changeId) return;
      // A one-time routine waits rather than spending its only run on a missing folder.
      if (current.schedule.kind === "once" && state.bot(botId)?.failure === "missing") return;
      return current;
    });
    if (!ready) return 0;
    const payload = { checkInId: id, slot };
    const last = record.view((state) => state.lastSentRun(id)?.turnId) ?? undefined;
    const key = fireCommandId(id, slot);
    if (checking.has(key)) return 0;
    const scan = new AbortController();
    const lost = checked?.lost ?? lostFiles?.(id, scan.signal) ?? [];
    if (!Array.isArray(lost)) {
      const { changeId } = ready;
      checking.set(key, scan);
      void lost.then((ids) => {
        if (scan.signal.aborted) return;
        checking.delete(key);
        // A computer can sleep through several runs while the file is being read.
        if (!ids) return;
        const finishedAt = clock.now();
        afterScan(() => fire(item, finishedAt, slept, { changeId, lost: ids, startedAt: now }));
      });
      return 0;
    }
    const fired = record.commit({
      id: key,
      kind: "checkin.fire",
      payload: {
        ...payload,
        ...(checked && { scanAt: checked.startedAt }),
        ...away?.(botId),
        ...(last !== undefined && mayEnd?.(last) && { ends: last }),
        ...(slept && { slept }),
        ...(startedAt !== undefined &&
          bootedAt !== undefined && { began: { bootedAt, startedAt } }),
        ...(lost.length > 0 && { lost }),
      },
      at: now,
    });
    if (!fired.committed) {
      // That slot was decided before (the clock went back, say): move past it, so it cannot
      // hold the check-in still.
      const advance = `${fireCommandId(id, slot)}:advance:${now}`;
      record.commit({ id: advance, kind: "checkin.advance", payload, at: now });
      return 0;
    }
    // The missed runs it records come before the one it fires.
    const ran = fired.events.findLast((event) => event.kind === "checkin.ran");
    return (ran?.payload.run as { status?: string } | undefined)?.status === "sent" ? 1 : 0;
  };

  const tick = (): number => {
    if (pending.length) return 0;
    const now = clock.now();
    const slept = lastSleep;
    for (const [slot, at] of retry) if (now >= at) retry.delete(slot);
    const answer = record.readers()["checkins.due"]?.({ now });
    const due = answer !== undefined && "value" in answer ? (answer.value as Due[]) : [];
    let sent = 0;
    const check = (item: Due) => {
      const { botId } = item;
      if (checking.has(botId)) return;
      // A one-time routine stays due while its folder is missing. Don't start another
      // Windows scan every five seconds for the same slot. Check again can still recover it.
      const slot = fireCommandId(item.id, item.nextRunAt);
      if (retry.has(slot) && record.view((s) => s.bot(botId)?.failure === "missing")) return;
      retry.delete(slot);
      const scan = new AbortController();
      const checked = recheckBot?.(botId, scan.signal);
      if (!checked) {
        sent += fire(item, now, slept);
        return;
      }
      // Only this bot waits. Its other routines share the scan, even across ticks.
      checking.set(botId, scan);
      void checked
        .then(() => {
          if (scan.signal.aborted) return;
          const ready = due.filter((each) => each.botId === botId);
          const at = clock.now();
          const missing = record.view((s) => s.bot(botId)?.failure === "missing");
          for (const each of ready) {
            afterScan(() => {
              if (each === ready.at(-1)) checking.delete(botId);
              fire(each, at, slept);
              if (missing && record.view((s) => s.checkIn(each.id)?.schedule.kind === "once"))
                retry.set(fireCommandId(each.id, each.nextRunAt), at + 10 * 60_000);
            });
          }
        })
        .catch((error: unknown) => {
          if (scan.signal.aborted) return;
          checking.delete(botId);
          lastError = error;
        });
    };
    for (const item of due) pending.push(() => check(item));
    drain();
    // Routines the person deleted more than an hour ago go for good, with their runs.
    const purgeable = record.readers()["checkins.purgeable"]?.({ now });
    for (const id of purgeable !== undefined && "value" in purgeable
      ? (purgeable.value as string[])
      : []) {
      try {
        record.commit({
          id: purgeCommandId(id),
          kind: "checkin.purge",
          payload: { checkInId: id },
          at: now,
        });
      } catch (error) {
        lastError = error;
      }
    }
    return sent;
  };

  const loop = (): void => {
    const from = clock.now();
    cancel = clock.after(TICK_MS, () => {
      const to = clock.now();
      if (to - from >= 2 * TICK_MS) lastSleep = { from, to };
      try {
        tick();
      } catch (error) {
        lastError = error;
      }
      if (cancel !== undefined) loop();
    });
  };

  return {
    tick,
    start() {
      if (cancel !== undefined) return;
      startedAt = clock.now();
      loop();
    },
    stop() {
      cancel?.();
      cancel = undefined;
      clearImmediate(next);
      next = undefined;
      pending.length = 0;
      for (const scan of checking.values()) scan.abort();
      checking.clear();
      retry.clear();
    },
    get lastError() {
      return lastError;
    },
  };
}
