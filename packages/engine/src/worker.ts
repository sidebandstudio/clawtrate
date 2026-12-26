import type { DatabaseSync } from "node:sqlite";
import {
  claim,
  hasUnsettled,
  laneHeads,
  laneOf,
  putBack,
  recoverRunning,
  retryOrFail,
  settle,
} from "./effects.ts";
import { transaction } from "./schema.ts";
import type { Command, CommitResult, Effect, Payload } from "./types.ts";

/** What a handler reports; it is committed as a command. */
export interface EffectReport {
  kind: string;
  payload: Payload;
}

/**
 * Runs an effect. `rest` says whether it waits on a person now: while it does, a task's lane takes
 * no place among `MAX_LANES`.
 */
export type EffectHandler = (
  effect: Effect,
  rest?: (resting: boolean) => void,
) => Promise<EffectReport | undefined>;

/** The longest a timer can wait: past it, Node fires at once. */
export const MAX_WAIT_MS = 2 ** 31 - 1;

export interface WorkerOptions {
  /** One an effect kind. An effect with none is marked failed. */
  handlers: Record<string, EffectHandler>;
  now?: () => number;
  /** How the worker waits for a retry; tests pass one that moves their clock. */
  wait?: (ms: number) => Promise<void>;
  /**
   * Effect kinds with a pool of their own: at most this many of a kind run at once, the rest wait
   * in the order they were queued, and none takes a lane from anything else.
   */
  pools?: Readonly<Record<string, number>>;
  /**
   * The task whose turn an effect with no task puts back to work, when it does: an answer, or
   * steering. While that turn waits on a person and every place is taken, the effect stays queued
   * until one frees.
   */
  wakes?: (effect: Effect) => string | undefined;
}

/** A task's lane can decide whether to queue work after setup. Only the committed
 * effect survives a restart. If another effect came first it keeps its place. */
export type Preparation = (
  start: (commandId: string, handler: EffectHandler) => Promise<void>,
) => Promise<void>;

export interface Worker {
  prepare(taskId: string, work: Preparation): void;
  /** Resolves when no effect is pending or running; rejects with a database error that stopped a round. */
  drain(): Promise<void>;
  /** Lets the effects in hand finish, then runs no more. */
  stop(): Promise<void>;
  /** The last database error the worker met; the next wake tries again. */
  readonly lastError: unknown;
}

export interface WorkerHost {
  db: DatabaseSync;
  commitInside(command: Command, alsoInside: (result: CommitResult) => void): void;
  onQueued(wake: () => void): () => void;
}

/**
 * What a handler throws when its work could not be finished because the engine is closing. The
 * effect is put back as it was, its attempt not counted, and runs at the next start.
 */
export class EngineClosingError extends Error {
  constructor() {
    super("The engine is closing.");
    this.name = "EngineClosingError";
  }
}

/** Every report's command id starts with this; a client may not use it. */
export const REPORT_ID_PREFIX = "effect:";
/** The id an effect's report is committed under, so the same effect can never report twice. */
export const reportCommandId = (effectId: string): string => `${REPORT_ID_PREFIX}${effectId}`;
/** After a database error, the worker tries again this much later. */
export const ERROR_RETRY_MS = 5000;
/**
 * At most this many tasks' lanes run an effect at once. A task's lane runs its effects in order,
 * one at a time; a turn holds its lane until it ends, however long that is, but takes no place
 * while it waits on a person. At most this many more may wait so, which keeps the turns at once
 * within the sessions a machine runs (`MAX_SESSIONS` in `work.ts`).
 */
export const MAX_LANES = 8;
/**
 * An effect with no task is in a lane of its own, and at most this many run at once, apart from
 * the tasks' lanes. What only reaches a running turn (an answer, a stop, steering) has no task, so
 * it never waits behind turns: those it serves may hold every task lane. Nor can these lanes fill
 * up for good: an effect with no task never waits on an effect still queued (steering waits at
 * most for a turn already running to start), so each one ends and frees its lane.
 */
export const MAX_TASKLESS_LANES = 8;

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createWorker(host: WorkerHost, options: WorkerOptions): Worker {
  const { db } = host;
  const now = options.now ?? Date.now;
  const wait = options.wait ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
  let running = false;
  let stopped = false;
  let lastError: unknown;
  /** Resolves with the database error that ended the round, if one did. */
  let pump: Promise<unknown> = Promise.resolve(undefined);
  /** How effects whose work is done must end, kept until the database takes it. */
  const marks = new Map<string, { status: "succeeded" | "failed"; error: string | null }>();
  /** The effect each busy lane is running. */
  const busy = new Map<string, Promise<void>>();
  const preparations = new Set<{ taskId: string; work: Preparation }>();
  const pools = options.pools ?? {};
  /** An effect's own pool, if its kind has one. */
  const poolOf = (effect: Effect): string | undefined =>
    Object.hasOwn(pools, effect.kind) ? effect.kind : undefined;
  /** How many busy lanes are of each pool, and of all pools together. */
  const pooled = new Map<string, number>();
  let inPools = 0;
  /** How many busy lanes are of effects with no task, outside the pools. */
  let taskless = 0;
  /** The busy lanes whose effect waits on a person. */
  const resting = new Set<string>();
  /** A database error met in a lane, raised by the round. */
  let laneError: unknown;
  /** Set when something may have changed since the round last looked. */
  let poked = false;
  let resumeRound: (() => void) | undefined;
  /**
   * When the wait armed for the nearest effect not yet due ends; null with none armed. A nearer
   * one arms its own wait, so a later deadline never holds an earlier effect back.
   */
  let armedUntil: number | null = null;

  const poke = (): void => {
    poked = true;
    const resume = resumeRound;
    resumeRound = undefined;
    resume?.();
    wake();
  };

  const raiseLaneError = (): void => {
    if (laneError === undefined) return;
    const error = laneError;
    laneError = undefined;
    throw error;
  };

  const writeMarks = (): void => {
    for (const [effectId, { status, error }] of marks) {
      transaction(db, () => settle(db, effectId, status, now(), error));
      marks.delete(effectId);
    }
  };

  const run = async (
    effect: Effect,
    rest: (resting: boolean) => void,
    handler = options.handlers[effect.kind],
  ): Promise<void> => {
    if (handler === undefined) {
      transaction(db, () =>
        settle(db, effect.effectId, "failed", now(), `No handler for ${effect.kind}`),
      );
      return;
    }
    let report: EffectReport | undefined;
    try {
      report = await handler(effect, rest);
    } catch (error) {
      if (error instanceof EngineClosingError) {
        transaction(db, () => putBack(db, effect.effectId, now()));
      } else transaction(db, () => retryOrFail(db, effect, now(), reason(error)));
      return;
    }
    // The work is done: from here a failure marks the effect failed and never runs it again.
    try {
      if (report === undefined)
        transaction(db, () => settle(db, effect.effectId, "succeeded", now()));
      else {
        const id = reportCommandId(effect.effectId);
        host.commitInside(
          { id, kind: report.kind, payload: report.payload, at: now() },
          (result) => {
            const { status, error } = result.receipt;
            if (status === "accepted") settle(db, effect.effectId, "succeeded", now());
            else settle(db, effect.effectId, "failed", now(), `The report was refused: ${error}`);
          },
        );
      }
    } catch (error) {
      // Kept until written, so the handler's finished work is never run again in this process.
      marks.set(
        effect.effectId,
        report === undefined
          ? { status: "succeeded", error: null }
          : { status: "failed", error: `The report failed: ${reason(error)}` },
      );
      writeMarks();
    }
  };

  const tasksBusy = (): number => busy.size - taskless - inPools;

  const taskRoom = () => tasksBusy() - Math.min(resting.size, MAX_LANES) < MAX_LANES;

  const hasRoom = (effect: Effect): boolean => {
    const pool = poolOf(effect);
    if (pool !== undefined) return (pooled.get(pool) ?? 0) < (pools[pool] ?? 0);
    if (effect.taskId === null) {
      const woken = options.wakes?.(effect);
      if (woken !== undefined && resting.has(woken) && tasksBusy() - resting.size >= MAX_LANES)
        return false;
      return taskless < MAX_TASKLESS_LANES;
    }
    return taskRoom();
  };

  /** Counts the lane `effect` takes, or gives it back. */
  const count = (effect: Effect, by: 1 | -1): void => {
    const pool = poolOf(effect);
    if (pool !== undefined) {
      pooled.set(pool, (pooled.get(pool) ?? 0) + by);
      inPools += by;
    } else if (effect.taskId === null) taskless += by;
  };

  const start = (lane: string, item: Effect | Preparation): void => {
    const effect = typeof item === "function" ? undefined : item;
    if (effect) count(effect, 1);
    // The turn it wakes takes its place now, before this round gives the place to another.
    const woken = effect?.taskId === null ? options.wakes?.(effect) : undefined;
    if (woken !== undefined) resting.delete(woken);
    let over = false;
    const rest = (on: boolean): void => {
      if (over || on === resting.has(lane)) return;
      if (on) resting.add(lane);
      else resting.delete(lane);
      poke();
    };
    const prepared = async (commandId: string, handler: EffectHandler) => {
      const head = laneHeads(db).find((next) => laneOf(next) === lane);
      if (
        stopped ||
        head?.commandId !== commandId ||
        head.kind !== "turn.start" ||
        head.availableAt > now()
      )
        return;
      const claimed = transaction(db, () => claim(db, head.effectId, now()));
      if (claimed) await run(claimed, rest, handler);
    };
    const done = (typeof item === "function" ? item(prepared) : run(item, rest))
      .catch((error: unknown) => void (laneError ??= error))
      .finally(() => {
        over = true;
        resting.delete(lane);
        busy.delete(lane);
        if (effect) count(effect, -1);
        poke();
      });
    busy.set(lane, done);
  };

  const wake = (): void => {
    if (running || stopped) return;
    running = true;
    pump = (async () => {
      try {
        // Never inside the committing caller's own call.
        await Promise.resolve();
        while (!stopped) {
          poked = false;
          raiseLaneError();
          writeMarks();
          let delay = Infinity;
          const heads = laneHeads(db);
          for (const next of heads) {
            if (busy.has(laneOf(next))) continue;
            const due = next.availableAt - now();
            if (due > 0) delay = Math.min(delay, due);
            else if (hasRoom(next)) {
              const effect = transaction(db, () => claim(db, next.effectId, now()));
              if (effect !== undefined) start(laneOf(effect), effect);
            }
          }
          for (const item of preparations) {
            if (!taskRoom()) break;
            if (busy.has(item.taskId) || heads.some((head) => laneOf(head) === item.taskId))
              continue;
            preparations.delete(item);
            start(item.taskId, item.work);
          }
          if (delay !== Infinity) {
            // No longer than a timer can hold: a far deadline is waited for in steps, each waking to
            // look again, and nothing is run before it is due.
            const step = Math.min(delay, MAX_WAIT_MS);
            const until = now() + step;
            if (armedUntil === null || until < armedUntil) {
              armedUntil = until;
              void wait(step).then(() => {
                if (armedUntil === until) armedUntil = null;
                poke();
              });
            }
          }
          if (busy.size === 0 && armedUntil === null) {
            // Something was queued while this round looked: look again.
            if (poked) continue;
            // Nothing is awaited from here until `running` is false, so no wake falls between.
            break;
          }
          if (!poked) await new Promise<void>((resolve) => (resumeRound = resolve));
        }
        if (stopped) await Promise.all(busy.values());
        raiseLaneError();
        return undefined;
      } catch (error) {
        // A database error (busy, or the record closed under a handler): kept, never thrown,
        // and tried again later even when nothing new is queued.
        lastError = error;
        void wait(ERROR_RETRY_MS).then(wake);
        return error;
      } finally {
        // Set in the same step that found nothing left, so a wake just after is never lost.
        running = false;
      }
    })();
  };

  transaction(db, () => recoverRunning(db, now()));
  const unsubscribe = host.onQueued(poke);
  wake();

  return {
    prepare(taskId, work) {
      preparations.add({ taskId, work });
      poke();
    },
    async drain() {
      for (;;) {
        wake();
        const error = await pump;
        if (stopped) return;
        if (error !== undefined) throw error;
        if (!hasUnsettled(db)) return;
      }
    },
    async stop() {
      stopped = true;
      unsubscribe();
      poke();
      await pump;
    },
    get lastError() {
      return lastError;
    },
  };
}
