// Usage and warning budgets (docs/design/controls.md, sections 16 and 17): the
// gateway's own figures, read as they are, and the budgets a person keeps with
// the gateway. Pure: nothing here talks to the gateway.
//
// Every figure is the gateway's: `usage.cost` for a bot's or every bot's
// totals and the estimated cost, `sessions.usage` for each task's share, the
// task histories (`chat.history`) for which runs another bot's send or a
// person's message started, and `usage.status` for the limits providers
// report. Nothing is computed beyond adding the gateway's own numbers: a cost
// is the gateway's estimate from its configured prices, never Clawtrate's.
//
// A budget is a warning, everywhere. It is a number of tokens a bot or a
// routine may use in a day or a week, counted from the same records and the
// same period as the figures shown beside it. Nothing here stops a run.

import { asRecord } from "./mapping.ts";
/** The most budgets kept: one per bot (`MAX_BOTS`) is 32, and the preference holds 4,096 bytes. */
export const MAX_BUDGETS = 16;
/** The smallest budget, in tokens (Clawtrate's choice; the form says so). */
export const MIN_BUDGET_TOKENS = 1_000;
/** The largest budget accepted, in tokens. */
export const MAX_BUDGET_TOKENS = 1_000_000_000_000;
/** The share of a budget at which Clawtrate warns, in percent (F-396). */
export const BUDGET_WARN_PERCENT = 80;
/** The share of a provider's reported window at which Clawtrate notes it (F-236, Clawtrate's choice). */
export const LIMIT_NOTE_PERCENT = 90;
/** The longest IANA time zone name kept. */
export const MAX_TIME_ZONE_CHARS = 64;
/** The longest id kept for a bot or a routine in a budget. */
export const MAX_BUDGET_ID_CHARS = 128;
/** The longest routine name kept with its budget, for showing it. */
export const MAX_ROUTINE_NAME_CHARS = 80;
/** Providers and windows kept from `usage.status`. */
export const MAX_LIMIT_PROVIDERS = 16;
export const MAX_LIMIT_WINDOWS = 8;
export const MAX_LIMIT_TEXT_CHARS = 120;

export type UsagePeriod = "today" | "week" | "month";
export type BudgetPeriod = "daily" | "weekly";

/** A span of whole days in one time zone, as the gateway's `mode: "specific"` takes it. */
export type DateRange = { startDate: string; endDate: string; timeZone: string };

export type UsageTokens = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** The gateway's own total: input, output and cache together. A budget counts this. */
  total: number;
};

/**
 * The cost as the gateway reports it: an estimate in US dollars from its
 * configured prices. `partial` when some usage records have no price,
 * `unavailable` when none of what was used has one: never a zero then.
 */
export type UsageCost =
  | { status: "estimate"; usd: number }
  | { status: "partial"; usd: number; unpriced: number }
  | { status: "unavailable"; unpriced: number };

/** One figure as read: tokens, cost, the gateway's time for it, and whether it is still counting. */
export type UsageFigure = {
  tokens: UsageTokens;
  /** Fields the gateway omitted. The numeric totals still serve existing arithmetic. */
  missingTokens?: Array<Exclude<keyof UsageTokens, "total">>;
  cost: UsageCost;
  /** The gateway's `updatedAt` for this figure; it may serve a figure up to 30 s old. */
  asOf: number | null;
  /** The gateway said some of its records are still being read (`cacheStatus`). */
  counting: boolean;
};

// Periods -------------------------------------------------------------------------------------

/** A time zone the platform knows, or null. */
export function validTimeZone(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_TIME_ZONE_CHARS)
    return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return null;
  }
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The calendar date of each moment in `timeZone`, as YYYY-MM-DD: one formatter for many moments. */
export function datesIn(timeZone: string): (ms: number) => string {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return (ms) => {
    const parts = format.formatToParts(new Date(ms));
    const part = (type: string) => parts.find((each) => each.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")}`;
  };
}

/** The calendar date `ms` falls on in `timeZone`, as YYYY-MM-DD. */
export function dateIn(ms: number, timeZone: string): string {
  return datesIn(timeZone)(ms);
}

/** A calendar date moved by whole days. */
export function shiftDate(date: string, days: number): string {
  const match = DATE.exec(date);
  if (!match) throw new Error(`Not a date: ${date}`);
  const at = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return at.toISOString().slice(0, 10);
}

/** The day of the week of a calendar date: 1 for Monday to 7 for Sunday. */
export function isoWeekday(date: string): number {
  const match = DATE.exec(date);
  if (!match) throw new Error(`Not a date: ${date}`);
  const day = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  ).getUTCDay();
  return day === 0 ? 7 : day;
}

/**
 * The days a period covers at `now` in `timeZone`. Today and a Daily budget:
 * today. This week and a Weekly budget: Monday to today. 30 days: the last 30
 * days, today included. A week starts on Monday at 00:00 in that time zone.
 */
export function rangeFor(
  period: UsagePeriod | BudgetPeriod,
  now: number,
  timeZone: string,
): DateRange {
  const today = dateIn(now, timeZone);
  switch (period) {
    case "today":
    case "daily":
      return { startDate: today, endDate: today, timeZone };
    case "week":
    case "weekly":
      return { startDate: shiftDate(today, 1 - isoWeekday(today)), endDate: today, timeZone };
    case "month":
      return { startDate: shiftDate(today, -29), endDate: today, timeZone };
  }
}

// The gateway's figures -----------------------------------------------------------------------

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

/** Tokens from one of the gateway's totals records (`usage.cost`, `sessions.usage`). */
export function tokensOf(value: unknown): UsageTokens {
  const record = asRecord(value) ?? {};
  const input = count(record.input);
  const output = count(record.output);
  const cacheRead = count(record.cacheRead);
  const cacheWrite = count(record.cacheWrite);
  const reported = record.totalTokens;
  const total =
    typeof reported === "number" && Number.isFinite(reported) && reported >= 0
      ? reported
      : input + output + cacheRead + cacheWrite;
  return { input, output, cacheRead, cacheWrite, total };
}

/** The cost a totals record carries, as the gateway gives it. */
export function costOf(value: unknown): UsageCost {
  const record = asRecord(value) ?? {};
  const usd = count(record.totalCost);
  const unpriced = Math.round(count(record.missingCostEntries));
  // A total with no cost in it says nothing of the cost: there is no estimate, not a zero one.
  if (typeof record.totalCost !== "number" || !Number.isFinite(record.totalCost))
    return { status: "unavailable", unpriced };
  const priced =
    usd > 0 ||
    count(record.inputCost) +
      count(record.outputCost) +
      count(record.cacheReadCost) +
      count(record.cacheWriteCost) >
      0;
  if (unpriced === 0) return { status: "estimate", usd };
  // Records without a price and nothing priced: there is no estimate, not a zero one.
  if (!priced) return { status: "unavailable", unpriced };
  return { status: "partial", usd, unpriced };
}

/** Whether the gateway said its figure is still being counted. */
export function stillCounting(cacheStatus: unknown): boolean {
  const status = asRecord(cacheStatus);
  if (!status) return false;
  return (
    (typeof status.status === "string" && status.status !== "fresh") ||
    count(status.pendingFiles) > 0 ||
    count(status.staleFiles) > 0
  );
}

/**
 * A `usage.cost` answer as one figure. An answer without totals is not a
 * figure: it is refused, so it reads as a failed read, never as zero tokens
 * and an estimate of $0.00.
 */
export function figureOf(result: unknown): UsageFigure {
  const record = asRecord(result) ?? {};
  const totals = asRecord(record.totals);
  if (!totals) throw new Error("The gateway's answer had no totals.");
  // A total the gateway gave, or every part of one: an empty totals record is no zero.
  const given = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0;
  const parts = ["input", "output", "cacheRead", "cacheWrite"] as const;
  const missingTokens = parts.filter((part) => !given(totals[part]));
  if (!given(totals.totalTokens) && missingTokens.length > 0)
    throw new Error("The gateway's answer had no token totals.");
  return {
    tokens: tokensOf(record.totals),
    ...(missingTokens.length > 0 ? { missingTokens } : {}),
    cost: costOf(record.totals),
    asOf: typeof record.updatedAt === "number" ? record.updatedAt : null,
    counting: stillCounting(record.cacheStatus),
  };
}

/** One task's share, from a `sessions.usage` row. */
export type TaskUsage = {
  key: string;
  label: string | null;
  total: number;
  /** A routine's task (`agent:<bot>:cron:<routine id>`): the routine's id. */
  routineId: string | null;
  /** The gateway is still counting this task (`usage: null` with `computing: true`). */
  computing: boolean;
};

/**
 * A bot's usage by where it came from. Each part is a sum of the gateway's own
 * numbers; what is not established is Not attributed, never charged to one
 * message. `partial` says some tasks were not read, so more of the total may
 * belong to a named part than it shows.
 */
export type UsageSources = {
  /** Runs a person's message started. */
  people: number;
  /** Tasks that are a routine's (`…:cron:…`). */
  routines: number;
  /** Runs a send's result names, in turns the gateway marks `inter_session`. */
  bots: number;
  /** The rest of the total; null while the gateway is still counting the total, so there is no rest yet. */
  unattributed: number | null;
  partial: boolean;
};

// Routines ------------------------------------------------------------------------------------

/** A routine a budget can be set for: one that runs in tasks of its own. */
export type BudgetRoutine = { id: string; name: string; botId: string };

// Provider limits -----------------------------------------------------------------------------

export type LimitWindow = {
  label: string;
  usedPercent: number;
  /** When the provider says the window resets, as the gateway reports it. */
  resetAt: number | null;
  /** On the engine: when this window's figure was last reported. */
  readAt?: number;
  /** On an older record: `readAt` is when anything of the subscription was last seen, not this. */
  readAtShared?: true;
};

/** The stand-in label of a window the gateway didn't name. */
export const UNNAMED_LIMIT = "Limit";

/**
 * A limit window's name in the app's words, never the gateway's label: a label that is wholly a
 * length ("168h", "Week", "30m", case ignored) becomes the word for it ("Weekly", "5-hour",
 * "3-day", "30-minute"); anything else ("Opus", "Extra usage") is as given. `title` heads a row;
 * `word` goes inside a sentence before "limit", null for a window with no name of its own.
 */
export function limitName(label: string): { title: string; word: string | null } {
  const given = label.trim();
  const plain = given.toLowerCase();
  const named = (title: string) => ({ title, word: title.toLowerCase() });
  if (plain === "" || plain === UNNAMED_LIMIT.toLowerCase())
    return { title: UNNAMED_LIMIT, word: null };
  if (plain === "168h" || plain === "week" || plain === "weekly") return named("Weekly");
  if (plain === "24h" || plain === "day" || plain === "daily") return named("Daily");
  if (plain === "month" || plain === "monthly") return named("Monthly");
  const hours = /^(\d+)h$/.exec(plain);
  if (hours && Number(hours[1]) > 0) {
    const count = Number(hours[1]);
    return named(count % 24 === 0 ? `${count / 24}-day` : `${count}-hour`);
  }
  const minutes = /^(\d+)m$/.exec(plain);
  if (minutes && Number(minutes[1]) > 0) return named(`${Number(minutes[1])}-minute`);
  return { title: given, word: given };
}

export type ProviderLimit = {
  provider: string;
  displayName: string;
  windows: LimitWindow[];
  /** The provider's own error, as the gateway reports it ("Timeout", "Auth failed"). */
  error: string | null;
  /** On the engine: the id of the account these limits are of (`GatewayAccount.id`). */
  account?: string;
  /** On the engine: its program gives no plan limits for this sign-in. */
  none?: true;
  /** On the engine: when it was last read, once every window it had has reset. */
  endedAt?: number;
  /** On the engine, with a team, to a Member: how much of it is used isn't theirs to see. */
  notTold?: true;
};

/** What a row's runs used, as their programs reported it, on one subscription and in one task. */
export type WorkUse = {
  taskKey: string;
  /** Empty while the task has none, and from an engine that doesn't say it. */
  taskTitle: string;
  /** The subscription, by its account's id; one that was removed is no account's. */
  account: string | null;
  /** The machine the runs worked on, by its id, when it isn't the engine's own computer. */
  worksOn?: string;
  /** Of the runs that ended since the engine keeps this: those that reported what they used. */
  counted: number;
  /** Of `counted`, those that used more than they reported. */
  partly: number;
  /** Those that reported nothing. */
  unreported: number;
  tokens?: { read: number; reread: number; written: number };
  cost?: { amount: number; unit: string };
};

/**
 * The runs an engine started since a time, counted from its record (`work.counts`): one row for
 * each bot, routine and source that had any, and for each task and subscription (`WorkUse`) from
 * an engine that keeps what runs use.
 */
export type WorkCounts = {
  since: number;
  /** When the engine began to keep what runs use, while a run since `since` ended before that. */
  countedFrom?: number;
  rows: {
    botId: string;
    /** The routine whose message the runs answered, else null. */
    routineId: string | null;
    source: "person" | "routine" | "bot" | "other";
    runs: number;
    /** Not there from an engine that doesn't keep it. */
    use?: WorkUse;
  }[];
};

/** A span of the usage history: the last 24 hours by hour, or the last 7, 30 or 90 days by day. */
export type UsageRange = "24h" | "7d" | "30d" | "90d";

export const USAGE_RANGES: readonly UsageRange[] = ["24h", "7d", "30d", "90d"];

/**
 * What an engine's runs used in each hour or day of a span, in a time zone (`usage.buckets`): one
 * row for each bucket, bot, subscription and model with a run, as their programs reported it.
 */
export type UsageHistory = {
  range: UsageRange;
  /** Where each bucket starts, oldest first, then where the last ends. */
  starts: number[];
  /** When the engine began to keep what runs use: before it, use is not known. */
  countedFrom: number | null;
  /** Whether anything ever ran on the engine, in any span; not there from an older engine. */
  ran?: boolean;
  rows: UsageHistoryRow[];
  /** The engine had more rows than one answer holds: buckets that start before this are unknown. */
  cut?: number;
};

export type UsageHistoryRow = {
  /** Its bucket, by its place in `starts`. */
  bucket: number;
  /** Null for bots deleted for good. */
  botId: string | null;
  /** The bot's agent program. */
  agent: string;
  /** The subscription, by its account's id; null for runs kept before the engine kept which. */
  account: string | null;
  /** A subscription removed since: its last name. */
  accountName?: string;
  /**
   * The model the runs asked for, else the one their program said it ran on; null when neither is
   * known, which has no price.
   */
  model: string | null;
  runs: number;
  /** Of `runs`, those that reported what they used: `tokens` sums these alone. */
  counted: number;
  /**
   * Of `counted`, those that reported a cost and no tokens, so `tokens` has nothing of them. Not
   * there when none did, nor from an older engine.
   */
  costOnly?: number;
  /** Of `counted`, those known to have used more than they reported. */
  partly: number;
  /** Of `runs`, those that reported nothing by themselves; not one a restart cut. */
  unreported: number;
  /** New input, cached input read again, and output: each counted once. */
  tokens: { read: number; reread: number; written: number };
  /**
   * Of the counted runs, those whose program gave its own cost in US dollars: the sum of their
   * costs and their tokens, which a price by model then leaves out. Not there when none did.
   */
  costed?: { usd: number; tokens: { read: number; reread: number; written: number } };
};

export type ProviderLimits = {
  status: "unknown" | "ok" | "error";
  /** The gateway's time for these figures. */
  updatedAt: number | null;
  providers: ProviderLimit[];
  /** The gateway is reading the providers again; these may be older. */
  refreshing: boolean;
};

const short = (value: unknown, max = MAX_LIMIT_TEXT_CHARS): string | null =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

function resetTime(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0)
    return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string") {
    const at = Date.parse(value);
    return Number.isFinite(at) ? at : null;
  }
  return null;
}

/** A `usage.status` answer, bounded. A window is kept only with a percentage the provider gave. */
export function parseLimits(result: unknown): ProviderLimits {
  const record = asRecord(result) ?? {};
  // No list is no answer: "No limits reported" is said only of an empty one.
  if (!Array.isArray(record.providers))
    throw new Error("The gateway's answer had no list of providers.");
  const providers: ProviderLimit[] = [];
  for (const each of record.providers) {
    const entry = asRecord(each);
    const provider = short(entry?.provider, MAX_BUDGET_ID_CHARS);
    if (!entry || !provider) continue;
    const windows: LimitWindow[] = [];
    for (const raw of Array.isArray(entry.windows) ? entry.windows : []) {
      const window = asRecord(raw);
      const used = window?.usedPercent;
      if (!window || typeof used !== "number" || !Number.isFinite(used)) continue;
      windows.push({
        label: short(window.label) ?? UNNAMED_LIMIT,
        usedPercent: Math.max(0, Math.min(100, used)),
        resetAt: resetTime(window.resetAt),
      });
      if (windows.length >= MAX_LIMIT_WINDOWS) break;
    }
    providers.push({
      provider,
      displayName: short(entry.displayName) ?? provider,
      windows,
      error: short(entry.error),
    });
    if (providers.length >= MAX_LIMIT_PROVIDERS) break;
  }
  return {
    status: "ok",
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : null,
    providers,
    refreshing: record.refreshing === true,
  };
}

// Budgets -------------------------------------------------------------------------------------

/** A warning budget for a bot, or for one of its routines. Kept with the gateway. */
export type Budget = {
  /** `bot:<bot id>` or `routine:<routine id>`: one budget per bot or routine. */
  id: string;
  botId: string;
  routineId: string | null;
  /** The routine's name when the budget was set, to show while routines are linked by id. */
  routineName: string | null;
  period: BudgetPeriod;
  tokens: number;
  /** The time zone its days are counted in: the person's, when they set it. */
  timeZone: string;
  setAt: number;
};

/** One budget's count for its current period: the same `usage.cost` figure the Usage page shows. */
export type BudgetCount = {
  budgetId: string;
  range: DateRange;
  used: number | null;
  asOf: number | null;
  counting: boolean;
  /**
   * Part of the figure only: a routine's count read from a task list the
   * gateway capped (`sessions.usage` returns at most `limit` tasks, while its
   * totals cover every task), so some of the routine's tasks may be missing.
   */
  partial: boolean;
  /** Why it could not be counted, or null. */
  error: string | null;
};

export type UsageState = {
  /**
   * `unknown` until read; `ok` when the gateway keeps this person's preferences;
   * `unavailable` for a connection with no durable user, or when the read failed.
   */
  budgetsStatus: "unknown" | "ok" | "unavailable";
  budgets: Budget[];
  rev: number;
  counts: BudgetCount[];
  limits: ProviderLimits;
};

export const initialUsage: UsageState = {
  budgetsStatus: "unknown",
  budgets: [],
  rev: 0,
  counts: [],
  limits: { status: "unknown", updatedAt: null, providers: [], refreshing: false },
};

/** A whole number of tokens a budget may be, or the reason it may not, in the form's words. */
export function budgetTokens(value: string | number): number | string {
  const n = typeof value === "number" ? value : Number(String(value).replace(/[,\s]/g, ""));
  if (!Number.isSafeInteger(n) || n < MIN_BUDGET_TOKENS)
    return "Enter a whole number of 1,000 or more.";
  if (n > MAX_BUDGET_TOKENS)
    return `Enter a whole number of ${MAX_BUDGET_TOKENS.toLocaleString("en-US")} or less.`;
  return n;
}

/** A budget as a person sets it: for a bot, or a routine of the bot. */
export type BudgetInput = {
  botId: string;
  routineId: string | null;
  routineName: string | null;
  period: BudgetPeriod;
  tokens: number;
  timeZone: string;
};

export type BudgetChange = { op: "set"; budget: BudgetInput } | { op: "remove"; id: string };

/** How a change whose answer was lost begins: the gateway may or may not hold it. */
export const BUDGET_UNCONFIRMED = "The change couldn't be confirmed";

/** A budget's share used, in whole percent, or null while it has no count. */
export function budgetPercent(budget: Budget, used: number | null): number | null {
  if (used === null) return null;
  return Math.floor((used / budget.tokens) * 100);
}

/** The count of a budget for the period it is in now; a count for an earlier period is not it. */
export function currentCount(
  usage: UsageState | undefined,
  budget: Budget,
  now: number,
): BudgetCount | null {
  const found = usage?.counts.find((each) => each.budgetId === budget.id);
  if (!found) return null;
  const range = rangeFor(budget.period, now, budget.timeZone);
  return found.range.startDate === range.startDate &&
    found.range.endDate === range.endDate &&
    found.range.timeZone === range.timeZone
    ? found
    : null;
}
