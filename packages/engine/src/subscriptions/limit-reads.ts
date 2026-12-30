// When a subscription's program is asked for its plan's limits: one ask at a time, and only when the
// last answer is old enough. There is no timer: a look, a turn's end or Usage opening asks here.
import { randomUUID } from "node:crypto";
import type { AgentLimits } from "@clawtrate/agents";
import type { EngineRecord } from "../record.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import { limitsAskedAt } from "./record.ts";

/** How long an answer stands before the program is asked again. */
export const LIMITS_KEEP_MS = 5 * 60_000;
/** How long after an ask with no answer the program is left alone; the last answer stays. */
export const LIMITS_REFUSED_MS = 15 * 60_000;

/** Ends an ask, once: the answer, which is recorded, or undefined for none. */
export type LimitsAnswered = (limits: AgentLimits | undefined) => void;

export interface LimitReads {
  /** Whether `take` would let subscription `id` be asked now. */
  due(id: string): boolean;
  /** Takes the one ask of subscription `id`; undefined when it isn't due. */
  take(id: string): LimitsAnswered | undefined;
  /**
   * Another account may be signed in on subscription `id`: its kept limits go, with the waits, and
   * the answer of an ask under way isn't kept.
   */
  forget(id: string): void;
  /** Moves with each `forget`: a session opened before one can be of the account before. */
  account(id: string): number;
}

export function createLimitReads(options: {
  record: EngineRecord;
  clock: { now(): number };
}): LimitReads {
  const { record, clock } = options;
  const asking = new Map<string, () => void>();
  const refusedAt = new Map<string, number>();
  const accounts = new Map<string, number>();
  const account = (id: string): number => accounts.get(id) ?? 0;
  /** The subscription with its account and folder as they are now: another folder can be another account. */
  const keyOf = (id: string): string | undefined => {
    const found = record.view((state) => state.subscription(id));
    if (found === undefined || found.homeChanged) return undefined;
    return `${id}\u0000${account(id)}\u0000${found.homeIdentity ?? ""}`;
  };
  /** `keyOf` where the record may be closed by now: then none. */
  const current = (id: string): string | undefined => {
    try {
      return keyOf(id);
    } catch {
      return undefined;
    }
  };
  const dueKey = (id: string): string | undefined => {
    const key = keyOf(id);
    if (key === undefined || asking.has(key)) return undefined;
    const now = clock.now();
    const refused = refusedAt.get(key);
    // A time to come is of a clock since put right.
    if (refused !== undefined && refused <= now && now - refused < LIMITS_REFUSED_MS)
      return undefined;
    const asked = record.view((state) => limitsAskedAt(state, id));
    if (asked !== undefined && asked <= now && now - asked < LIMITS_KEEP_MS) return undefined;
    return key;
  };
  const report = (id: string, payload: Record<string, unknown>): void => {
    try {
      record.commit({
        id: `${REPORT_ID_PREFIX}limits:${id}:${randomUUID()}`,
        kind: "subscription.limits",
        payload: { subscriptionId: id, ...payload },
        at: clock.now(),
      });
    } catch {
      // The record is closed: this process is ending.
    }
  };
  return {
    due: (id) => dueKey(id) !== undefined,
    take(id) {
      const key = dueKey(id);
      if (key === undefined) return undefined;
      // A run can hit its limit while Usage is waiting. Only a fresh ask may undo that stop.
      let stopped = false;
      const unsubscribe = record.subscribe((event) => {
        if (event.kind === "subscription.out" && event.payload.subscriptionId === id)
          stopped = true;
      });
      asking.set(key, unsubscribe);
      return (limits) => {
        if (asking.get(key) !== unsubscribe) return;
        asking.delete(key);
        unsubscribe();
        if (stopped) return;
        if (limits === undefined) return void refusedAt.set(key, clock.now());
        refusedAt.delete(key);
        // Its folder or its account was replaced meanwhile: the answer is of the one before.
        if (current(id) === key) report(id, { limits, asked: true });
      };
    },
    forget(id) {
      const key = current(id);
      if (key !== undefined) {
        asking.get(key)?.();
        asking.delete(key);
      }
      accounts.set(id, account(id) + 1);
      report(id, { forget: true });
    },
    account,
  };
}
