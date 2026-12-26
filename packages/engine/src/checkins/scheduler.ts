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
  /** Starts due checks and returns how many runs it sent synchronously. */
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
  recheckBot?: (botId: string) => void;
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

  const fire = ({ id, botId, nextRunAt: slot }: Due, now: number, prepared = false) => {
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
      if (current() && now >= due.nextRunAt && fire(due, now, ready)) return id;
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

  const tick = (): number => {
    const now = clock.now();
    const answer = record.readers()["checkins.due"]?.({ now });
    const due = answer !== undefined && "value" in answer ? (answer.value as Due[]) : [];
    let sent = 0;
    for (const item of due) {
      const { id, botId } = item;
      if (preparing.has(fireCommandId(id, item.nextRunAt))) continue;
      try {
        recheckBot?.(botId);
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
        } else if (fire(item, now)) sent++;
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
    cancel = clock.after(TICK_MS, () => {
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
    },
    get lastError() {
      return lastError;
    },
  };
}
