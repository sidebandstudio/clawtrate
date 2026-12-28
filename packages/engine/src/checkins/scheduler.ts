import type { TurnRunner } from "../turns/runner.ts";
import { MISSED_GRACE_MS } from "./schedule.ts";
import type { EngineRecord } from "../record.ts";
import { REPORT_ID_PREFIX, type Worker } from "../worker.ts";

/** How often `start()` looks for runs that are due. */
export const TICK_MS = 5000;

/** The time and the timers the scheduler uses; tests pass one they move by hand. */
export interface SchedulerClock {
  now(): number;
  /** Calls `fn` after `ms`; what it returns cancels that. */
  after(ms: number, fn: () => void): () => void;
}

export interface CheckInScheduler {
  /** Fires due check-ins and counts those sent now. A folder or brief check may finish later. */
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
  briefs?: { prepare: Worker["prepare"]; prepareBrief: TurnRunner["prepareBrief"] };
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
}): CheckInScheduler {
  const { record, clock, recheckBot, away, mayEnd, briefs } = options;
  let cancel: (() => void) | undefined;
  let lastError: unknown;
  let preparing = new Set<string>();
  /** The last time the computer slept: two ticks came much further apart than `TICK_MS`. */
  let slept: { from: number; to: number } | undefined;

  const fireOne = ({ id, botId, nextRunAt: slot }: Due, now: number, prepared = false) => {
    const payload = { checkInId: id, slot };
    const last = record.view((state) => state.lastSentRun(id)?.turnId) ?? undefined;
    const fired = record.commit({
      id: fireCommandId(id, slot),
      kind: "checkin.fire",
      payload: {
        ...payload,
        ...(prepared && { prepared }),
        ...away?.(botId),
        ...(last !== undefined && mayEnd?.(last) && { ends: last }),
        ...(slept && slot > slept.from && slot <= slept.to && { asleep: true }),
      },
      at: now,
    });
    if (!fired.committed) {
      // That slot was decided before (the clock went back, say): move past it, so it cannot
      // hold the check-in still.
      const advance = `${fireCommandId(id, slot)}:advance:${now}`;
      record.commit({ id: advance, kind: "checkin.advance", payload, at: now });
      return false;
    }
    const ran = fired.events.find((event) => event.kind === "checkin.ran");
    return (ran?.payload.run as { status?: string } | undefined)?.status === "sent";
  };

  // The receipt survives a stop or a deleted chat. Only fire advances the slot.
  const prepare = (due: Due, taskId: string, tickedAt: number) => {
    const pending = preparing;
    const id = fireCommandId(due.id, due.nextRunAt);
    record.commit({
      id: id + ":prepare",
      kind: "checkin.prepare",
      payload: { checkInId: due.id, slot: due.nextRunAt },
      at: tickedAt,
    });
    const current = () => {
      if (pending !== preparing) return false;
      const row = record.view((state) => state.checkIn(due.id));
      return row?.enabled && row.nextRunAt === due.nextRunAt;
    };
    const work = briefs!.prepareBrief(due.botId, taskId, (ready) => {
      const now = clock.now();
      if (current() && now >= due.nextRunAt && fireOne(due, now, ready)) return id;
    });
    pending.add(id);
    briefs!.prepare(taskId, async (start) => {
      try {
        if (current()) await work(start);
      } catch (error) {
        lastError = error;
      } finally {
        pending.delete(id);
      }
    });
  };

  const checking = new Map<string, AbortController>();
  const retry = new Map<string, number>();

  const fire = (due: Due[], now: number): number => {
    let sent = 0;
    for (const item of due) {
      const { id, botId } = item;
      try {
        // A one-time routine waits for its bot's folder, as fired it would spend its only run on
        // a failure; it stays due, so it runs once the bot is ready again.
        const waits = record.view(
          (state) =>
            state.bot(botId)?.failure === "missing" && state.checkIn(id)?.schedule.kind === "once",
        );
        if (waits) continue;
        const brief = briefs && record.view((state) => state.checkIn(id));
        if (
          brief?.deliver?.skipEmpty &&
          now - item.nextRunAt <= MISSED_GRACE_MS &&
          brief.changeId &&
          brief.taskId &&
          brief.target === "one-task" &&
          brief.schedule.kind === "cron" &&
          brief.madeBy === "person" &&
          record.view((state) => state.emptyBrief(brief, now))
        ) {
          prepare(item, brief.taskId, now);
        } else if (fireOne(item, now)) sent++;
      } catch (error) {
        lastError = error;
      }
    }
    return sent;
  };

  const tick = (): number => {
    const now = clock.now();
    for (const [slot, at] of retry) if (now >= at) retry.delete(slot);
    const answer = record.readers()["checkins.due"]?.({ now });
    const due = (answer !== undefined && "value" in answer ? (answer.value as Due[]) : []).filter(
      (item) => !preparing.has(fireCommandId(item.id, item.nextRunAt)),
    );
    let sent = 0;
    for (const item of due) {
      const { botId } = item;
      if (checking.has(botId)) continue;
      // A one-time routine stays due while its folder is missing. Don't start another
      // Windows scan every five seconds for the same slot. Check again can still recover it.
      const slot = fireCommandId(item.id, item.nextRunAt);
      if (retry.has(slot) && record.view((s) => s.bot(botId)?.failure === "missing")) continue;
      retry.delete(slot);
      try {
        const scan = new AbortController();
        const checked = recheckBot?.(botId, scan.signal);
        if (!checked) {
          sent += fire([item], now);
          continue;
        }
        // Only this bot waits. Its other routines share the scan, even across ticks.
        checking.set(botId, scan);
        void checked
          .then(() => {
            if (scan.signal.aborted) return;
            checking.delete(botId);
            const ready = due.filter((each) => each.botId === botId);
            const at = clock.now();
            fire(ready, at);
            if (record.view((s) => s.bot(botId)?.failure === "missing")) {
              for (const each of ready) {
                if (record.view((s) => s.checkIn(each.id)?.schedule.kind === "once"))
                  retry.set(fireCommandId(each.id, each.nextRunAt), at + 10 * 60_000);
              }
            }
          })
          .catch((error: unknown) => {
            if (scan.signal.aborted) return;
            checking.delete(botId);
            lastError = error;
          });
      } catch (error) {
        lastError = error;
      }
    }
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
      if (to - from >= 2 * TICK_MS) slept = { from, to };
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
      if (cancel === undefined) loop();
    },
    stop() {
      preparing = new Set();
      cancel?.();
      cancel = undefined;
      for (const scan of checking.values()) scan.abort();
      checking.clear();
      retry.clear();
    },
    get lastError() {
      return lastError;
    },
  };
}
