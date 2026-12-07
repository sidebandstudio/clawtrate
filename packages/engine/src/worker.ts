import type { DatabaseSync } from "node:sqlite";
import {
  claim,
  hasUnsettled,
  nextPending,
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

export type EffectHandler = (effect: Effect) => Promise<EffectReport | undefined>;

export interface WorkerOptions {
  /** One an effect kind. An effect with none is marked failed. */
  handlers: Record<string, EffectHandler>;
  now?: () => number;
  /** How the worker waits for a retry; tests pass one that moves their clock. */
  wait?: (ms: number) => Promise<void>;
}

export interface Worker {
  /** Resolves when no effect is pending or running; rejects with a database error that stopped a round. */
  drain(): Promise<void>;
  /** Lets the effect in hand finish, then runs no more. */
  stop(): Promise<void>;
  /** The last database error the worker met; the next wake tries again. */
  readonly lastError: unknown;
}

export interface WorkerHost {
  db: DatabaseSync;
  commitInside(command: Command, alsoInside: (result: CommitResult) => void): void;
  onQueued(wake: () => void): () => void;
}

/** The id an effect's report is committed under, so the same effect can never report twice. */
export const reportCommandId = (effectId: string): string => `effect:${effectId}`;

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

  const run = async (effect: Effect): Promise<void> => {
    const handler = options.handlers[effect.kind];
    if (handler === undefined) {
      transaction(db, () =>
        settle(db, effect.effectId, "failed", now(), `No handler for ${effect.kind}`),
      );
      return;
    }
    let report: EffectReport | undefined;
    try {
      report = await handler(effect);
    } catch (error) {
      transaction(db, () => retryOrFail(db, effect, now(), reason(error)));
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
      transaction(db, () =>
        settle(db, effect.effectId, "failed", now(), `The report failed: ${reason(error)}`),
      );
    }
  };

  const wake = (): void => {
    if (running || stopped) return;
    running = true;
    pump = (async () => {
      try {
        // Never inside the committing caller's own call.
        await Promise.resolve();
        while (!stopped) {
          const next = nextPending(db);
          if (next === undefined) break;
          const delay = next.availableAt - now();
          if (delay > 0) {
            await wait(delay);
            continue;
          }
          const effect = transaction(db, () => claim(db, next.effectId, now()));
          if (effect !== undefined) await run(effect);
        }
        return undefined;
      } catch (error) {
        // A database error (busy, or the record closed under a handler): kept, never thrown.
        lastError = error;
        return error;
      } finally {
        // Set in the same step that found nothing left, so a wake just after is never lost.
        running = false;
      }
    })();
  };

  transaction(db, () => recoverRunning(db, now()));
  const unsubscribe = host.onQueued(wake);
  wake();

  return {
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
      await pump;
    },
    get lastError() {
      return lastError;
    },
  };
}
