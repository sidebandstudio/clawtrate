// The Usage page's view of what an engine's runs used (`UsageHistory`): the figures, the lines by
// account or by bot, and each bot's own, for the accounts chosen. Only what the engine recorded: a
// bucket before it began counting is unknown (null), never 0, and runs that reported nothing are
// counted as such.
import type { UsageHistory, UsageHistoryRow, UsageRange } from "./usage.ts";

/** What a line, a bot's total and the table count. */
export type UsageMeasure = "total" | "input" | "cached" | "output";

/** Each line an account (a subscription), or a bot. */
export type UsageGrouping = "account" | "bot";

/** Tokens, each kind counted once: new input, cached input read again, and output. */
export type UsageTokenCounts = { input: number; cached: number; output: number; total: number };

/** What the runs counted used, and the runs whose use is missing or short. */
export type UsageTotals = UsageTokenCounts & {
  runs: number;
  /**
   * Runs that reported nothing by themselves: their use is in no figure. A run a restart cut isn't
   * one, as the next run's report holds its use.
   */
  unreported: number;
  /** Runs that reported a cost and no tokens: they are in no count of tokens. Not there for none. */
  costOnly?: number;
  /** Runs known to have used more than they reported. */
  partly: number;
};

/** One line of the chart, or one row of the table. */
export type UsageLine = {
  /** An account's id, a bot's id, or `DELETED_BOTS`. */
  key: string;
  /** For an account, its agent; for a bot, its own, when the engine said it. */
  agent: string;
  /** A removed account's last name; the page names every other key from its own state. */
  name?: string;
  /** One a bucket, oldest first: null before the engine began counting. */
  values: (number | null)[];
  total: number;
};

/**
 * What a model's runs used, for a price by model; `model` null is not known, and has no price.
 * `costed`: of those, the runs whose program gave its own cost in US dollars, their sum and their
 * tokens; only `tokens` less `costed.tokens` is left to price. Not there when none did.
 */
export type UsageByModel = {
  agent: string;
  model: string | null;
  tokens: UsageTokenCounts;
  costed?: { usd: number; tokens: UsageTokenCounts };
};

export type UsageView = {
  range: UsageRange;
  /** By hour for 24h, by day otherwise. */
  every: "hour" | "day";
  /** Where each bucket starts, oldest first, then where the last ends. */
  starts: number[];
  /**
   * Whether each bucket's use is known: false before the engine began counting, and before where
   * an answer too large for the engine to send whole was cut (`more`).
   */
  known: boolean[];
  totals: UsageTotals;
  /** The lines, by the grouping asked for, largest total first. */
  lines: UsageLine[];
  /** Every bot with use, its own line in the measure asked for, largest first. */
  bots: UsageLine[];
  /** The accounts that had use in the span, for choosing which to show. */
  accounts: { key: string; agent: string; name?: string }[];
  byModel: UsageByModel[];
  /** The engine left out the oldest buckets, as more than one answer holds: they are unknown. */
  more: boolean;
};

/** A bot id names a folder and can never contain a slash, even for a bot named Deleted Bots. */
export const DELETED_BOTS = "/deleted-bots";

/** The key of runs kept before the engine kept which subscription ran them. */
export const UNKNOWN_ACCOUNT = "unknown-account";

export type UsageViewInput = {
  measure: UsageMeasure;
  grouping: UsageGrouping;
  /** The accounts shown, by key; null for all. */
  accounts: readonly string[] | null;
  /** One bot's own trend, by key (`DELETED_BOTS` for those); undefined for every bot. */
  bot?: string;
};

const tokensOf = ({ tokens }: UsageHistoryRow): UsageTokenCounts => ({
  input: tokens.read,
  cached: tokens.reread,
  output: tokens.written,
  total: tokens.read + tokens.reread + tokens.written,
});

const accountKey = (row: UsageHistoryRow): string => row.account ?? UNKNOWN_ACCOUNT;
const botKey = (row: UsageHistoryRow): string => row.botId ?? DELETED_BOTS;

/** The page's view of `history` for `input`. */
export function usageView(history: UsageHistory, input: UsageViewInput): UsageView {
  const count = history.starts.length - 1;
  const known = history.starts
    .slice(0, count)
    .map(
      (start, index) =>
        (history.countedFrom === null || history.starts[index + 1]! > history.countedFrom) &&
        (history.cut === undefined || start >= history.cut),
    );
  const empty = (): (number | null)[] => known.map((each) => (each ? 0 : null));
  const totals: UsageTotals = {
    input: 0,
    cached: 0,
    output: 0,
    total: 0,
    runs: 0,
    unreported: 0,
    partly: 0,
  };
  const lines = new Map<string, UsageLine>();
  const bots = new Map<string, UsageLine>();
  const accounts = new Map<string, { key: string; agent: string; name?: string }>();
  const models = new Map<string, UsageByModel>();
  const add = (
    map: Map<string, UsageLine>,
    key: string,
    row: UsageHistoryRow,
    value: number,
    name?: string,
  ) => {
    const line = map.get(key) ?? {
      key,
      agent: row.agent,
      ...(name !== undefined && { name }),
      values: empty(),
      total: 0,
    };
    map.set(key, line);
    line.values[row.bucket] = (line.values[row.bucket] ?? 0) + value;
    line.total += value;
  };
  for (const row of history.rows) {
    const account = accountKey(row);
    if (!accounts.has(account))
      accounts.set(account, {
        key: account,
        agent: row.agent,
        ...(row.accountName !== undefined && { name: row.accountName }),
      });
    if (input.accounts !== null && !input.accounts.includes(account)) continue;
    const bot = botKey(row);
    const tokens = tokensOf(row);
    const value = tokens[input.measure];
    add(bots, bot, row, value);
    if (input.bot !== undefined && bot !== input.bot) continue;
    for (const kind of ["input", "cached", "output", "total"] as const)
      totals[kind] += tokens[kind];
    totals.runs += row.runs;
    totals.unreported += row.unreported;
    totals.partly += row.partly;
    if (row.costOnly) totals.costOnly = (totals.costOnly ?? 0) + row.costOnly;
    if (input.grouping === "account" || input.bot !== undefined)
      add(lines, account, row, value, row.accountName);
    else add(lines, bot, row, value);
    const model = `${row.agent}\u0000${row.model ?? ""}`;
    const kept = models.get(model) ?? {
      agent: row.agent,
      model: row.model,
      tokens: { input: 0, cached: 0, output: 0, total: 0 },
    };
    models.set(model, kept);
    for (const kind of ["input", "cached", "output", "total"] as const)
      kept.tokens[kind] += tokens[kind];
    if (row.costed !== undefined) {
      const costed = (kept.costed ??= {
        usd: 0,
        tokens: { input: 0, cached: 0, output: 0, total: 0 },
      });
      const { read, reread, written } = row.costed.tokens;
      costed.usd += row.costed.usd;
      costed.tokens.input += read;
      costed.tokens.cached += reread;
      costed.tokens.output += written;
      costed.tokens.total += read + reread + written;
    }
  }
  const largest = (map: Map<string, UsageLine>) =>
    [...map.values()].sort((a, b) => b.total - a.total);
  return {
    range: history.range,
    every: history.range === "24h" ? "hour" : "day",
    starts: history.starts,
    known,
    totals,
    lines: largest(lines),
    bots: largest(bots),
    accounts: [...accounts.values()],
    byModel: [...models.values()],
    more: history.cut !== undefined,
  };
}
