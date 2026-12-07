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
import type { Command, Effect, Payload } from "./types.ts";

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
  /** Resolves when no effect is pending or running. */
  drain(): Promise<void>;
  /** Lets the effect in hand finish, then runs no more. */
  stop(): Promise<void>;
}

export interface WorkerHost {
  db: DatabaseSync;
  commitInside(command: Command, alsoInside: () => void): void;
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
  let pump = Promise.resolve();

  const run = async (effect: Effect): Promise<void> => {
    const handler = options.handlers[effect.kind];
    if (handler === undefined) {
      transaction(db, () =>
        settle(db, effect.effectId, "failed", now(), `No handler for ${effect.kind}`),
      );
      return;
    }
    try {
      const report = await handler(effect);
      const done = () => settle(db, effect.effectId, "succeeded", now());
      if (report === undefined) transaction(db, done);
      else {
        const id = reportCommandId(effect.effectId);
        host.commitInside({ id, kind: report.kind, payload: report.payload, at: now() }, done);
      }
    } catch (error) {
      transaction(db, () => retryOrFail(db, effect, now(), reason(error)));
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
        await pump;
        if (stopped || !hasUnsettled(db)) return;
      }
    },
    async stop() {
      stopped = true;
      unsubscribe();
      await pump;
    },
  };
}
