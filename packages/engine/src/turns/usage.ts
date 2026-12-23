// What each run used, from what its agent's program reported (`UsageEvent`), written in the commit
// that ends the run. Only what a program said is kept: a run nothing was reported for has no row.
import {
  addTokens,
  lessTokens,
  NO_TOKENS,
  usageCount,
  type TokensUsed,
  type UsageCount,
  type UsageEvent,
} from "@clawtrate/agents";
import type { DatabaseSync } from "node:sqlite";
import { isId as isModelId } from "../agents/models.ts";
import type { Payload, StateView, StoredEvent, Turn } from "../types.ts";

/** A conversation's latest report in a run. Null: the program never said which conversation. */
export type UsageReading = Pick<UsageEvent, "of" | "count" | "atLeast" | "covers"> & {
  readonly conversation: string | null;
};

/** What `turn.ended` carries of it, for the record alone (`viewEvent` leaves it out). */
export interface RunUsed {
  /** What the run used; not there when nothing says. `part`: it is known to have used more. */
  readonly count?: UsageCount;
  readonly part?: true;
  /** Each conversation's running total as the run left it: the next run there counts from it. */
  readonly totals?: readonly { readonly conversation: string; readonly count: UsageCount }[];
  /** The model its program said the session ran on, for a run that asked for none of its own. */
  readonly model?: string;
}

/** A cost is a sum of fractions: one smaller than this is what adding them up left over. */
const NO_COST = 1e-9;
const summed = ({ read, reread, written }: TokensUsed): number => read + reread + written;
const aboveZero = ({ read, reread, written }: TokensUsed): TokensUsed => ({
  read: Math.max(0, read),
  reread: Math.max(0, reread),
  written: Math.max(0, written),
});

const fellIn = ({ read, reread, written }: TokensUsed): boolean =>
  read < 0 || reread < 0 || written < 0;

/**
 * Whether the total began again from nothing since it was kept, as some programs' does when they
 * are started again: it is little more than what the run itself is known to have used, and grew by
 * less than that. A total begun again can be higher than the one before.
 */
function beganAgain(total: TokensUsed, grew: TokensUsed, atLeast: TokensUsed): boolean {
  const more = summed(aboveZero(lessTokens(total, atLeast)));
  const short = summed(aboveZero(lessTokens(atLeast, grew)));
  return more <= summed(atLeast) / 4 && (short > more || fellIn(grew));
}

/**
 * What a conversation used between two of its totals; `before` counts nothing for a new one.
 * Undefined for no more than before, and for a total that fell and isn't the run's own alone: a
 * program can go on from an older save of it, and which one isn't known.
 */
export function usedSince(
  total: UsageCount,
  before: UsageCount,
  atLeast: TokensUsed = NO_TOKENS,
): UsageCount | undefined {
  if (before.tokens === undefined && before.cost === undefined) return total;
  const { tokens, cost } = total;
  const grew = tokens && before.tokens && lessTokens(tokens, before.tokens);
  const costBefore = before.cost?.unit === cost?.unit ? before.cost : undefined;
  const amount = cost && costBefore ? cost.amount - costBefore.amount : 0;
  // A cost alone says nothing of the run's own: one that fell is taken as begun again.
  if (tokens && grew ? beganAgain(tokens, grew, atLeast) : amount < -NO_COST) return total;
  if (grew && fellIn(grew)) return undefined;
  return usageCount({
    ...(grew && { tokens: grew }),
    ...(cost &&
      costBefore && { cost: { ...cost, amount: Math.abs(amount) < NO_COST ? 0 : amount } }),
  });
}

const added = (a: UsageCount | undefined, b: UsageCount | undefined): UsageCount | undefined => {
  if (a === undefined || b === undefined) return a ?? b;
  const tokens = a.tokens && b.tokens ? addTokens(a.tokens, b.tokens) : (a.tokens ?? b.tokens);
  const cost =
    a.cost && a.cost.unit === b.cost?.unit
      ? { ...a.cost, amount: a.cost.amount + b.cost.amount }
      : (a.cost ?? b.cost);
  return { ...(tokens && { tokens }), ...(cost && { cost }) };
};

/**
 * What the runner's `readings` say a run used, as its `turn.ended` carries it: nothing without a
 * reading. A run that went on in a second conversation used what both say. A conversation whose
 * total before the run isn't known counts from this one on, and gives this run nothing. `ran` is
 * the model its program said the session runs on, kept with it when it is a model's id.
 */
export function runUsed(
  state: StateView,
  turn: Turn,
  readings: unknown,
  finished: boolean,
  ran?: unknown,
): { used?: RunUsed } {
  if (!Array.isArray(readings) || readings.length === 0) return {};
  let count: UsageCount | undefined;
  let part = false;
  const totals: { conversation: string; count: UsageCount }[] = [];
  for (const reading of readings as UsageReading[]) {
    const { conversation, of, atLeast, covers } = reading;
    let used: UsageCount | undefined = reading.count;
    if (of === "conversation") {
      const before =
        conversation === null ? undefined : state.conversationUsage(turn.taskId, conversation);
      used = before && usedSince(reading.count, before, atLeast);
      if (conversation !== null) totals.push({ conversation, count: reading.count });
    }
    // A call cut short isn't in what most programs report.
    if (used === undefined || covers === "part" || (!finished && covers !== "whole")) part = true;
    count = added(count, used);
  }
  return {
    used: {
      ...(count && { count, ...(part && { part: true as const }) }),
      ...(totals.length > 0 && { totals }),
      ...(isModelId(ran) && { model: ran }),
    },
  };
}

const columnsOf = ({ tokens, cost }: UsageCount) =>
  [
    tokens?.read ?? null,
    tokens?.reread ?? null,
    tokens?.written ?? null,
    cost?.amount ?? null,
    cost?.unit ?? null,
  ] as const;

/** A conversation the program just began: its total counts from nothing. */
export function keepBegun(db: DatabaseSync, taskId: string, conversation: string): void {
  db.prepare(
    "INSERT OR IGNORE INTO conversation_usage (task_id, conversation_id) VALUES (?, ?)",
  ).run(taskId, conversation);
}

/** Keeps what `turn.ended` says of it: no row for a run nothing was reported for. */
export function keepUsed(db: DatabaseSync, event: StoredEvent): void {
  const { count, part, totals = [] } = (event.payload.used ?? {}) as RunUsed;
  if (count !== undefined) {
    db.prepare(
      `INSERT OR REPLACE INTO turn_usage
         (turn_id, part, tokens_read, tokens_reread, tokens_written, cost, cost_unit)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(String(event.payload.turnId), part ? 1 : 0, ...columnsOf(count));
  }
  for (const { conversation, count: total } of totals) {
    db.prepare(
      `INSERT OR REPLACE INTO conversation_usage
         (task_id, conversation_id, tokens_read, tokens_reread, tokens_written, cost, cost_unit)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(String(event.taskId), conversation, ...columnsOf(total));
  }
}

/** The conversation's total as it was last kept, `{}` for a new one; undefined when none is known. */
export function conversationUsage(
  db: DatabaseSync,
  taskId: string,
  conversation: string,
): UsageCount | undefined {
  const row = db
    .prepare("SELECT * FROM conversation_usage WHERE task_id = ? AND conversation_id = ?")
    .get(taskId, conversation);
  if (row === undefined) return undefined;
  const { tokens_read: read, tokens_reread: reread, tokens_written: written } = row;
  return (
    usageCount({
      tokens: { read, reread, written },
      cost: { amount: row.cost, unit: row.cost_unit },
    }) ?? {}
  );
}

/** An event as every connection is sent it: what a run used is read with `work.counts`. */
export function withoutUsed(event: StoredEvent): StoredEvent {
  if (event.payload.used === undefined) return event;
  const { used: _used, ...payload } = event.payload as Payload & { used: unknown };
  return { ...event, payload };
}
