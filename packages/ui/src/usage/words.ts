// Every word the usage pages, the budget form and its lines say
// (docs/design/controls.md, sections 16 to 18), from the gateway's figures.

import {
  BUDGET_UNCONFIRMED,
  budgetPercent,
  currentCount,
  limitName,
  SESSIONS_LIMIT,
  type Budget,
  type BudgetCount,
  type BudgetInput,
  type BudgetPeriod,
  type DateRange,
  type EngineAgent,
  type GatewayAccount,
  type LimitWindow,
  type ProviderLimits,
  type TaskContext,
  type UsageCost,
  type UsageFigure,
  type UsagePeriod,
  type UsageReport,
  type UsageSources,
  type UsageState,
  type WorkCounts,
} from "@clawtrate/core";
import { subscriptionGroups, subscriptionName } from "../bots/runs-on-words.ts";
import { clock, ENGINE_AGENT_NAMES, PLAN_SERVICES } from "../bots/words.ts";
import { daysAgo } from "../format.ts";
import { hasReset, percentUsed, tooOld } from "./limit-reading.ts";

export { LIMIT_STALE_MS } from "./limit-reading.ts";

/** A count in full: 1,640,000. */
export const full = (n: number): string => n.toLocaleString("en-US");

/** A count in a row's one grey line: 1.64M from a million, else in full (562,000). */
export const short = (n: number): string =>
  n >= 1_000_000 ? `${Number((n / 1_000_000).toFixed(2))}M` : full(n);

/** The device's own time zone: the person's, for periods and new budgets. */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export const PERIODS: Array<[UsagePeriod, string]> = [
  ["today", "Today"],
  ["week", "This week"],
  ["month", "30 days"],
];

/** "today" for a Daily budget, "this week" for a Weekly one. */
export const periodWord = (period: BudgetPeriod): string =>
  period === "daily" ? "today" : "this week";
export const kindWord = (period: BudgetPeriod): string => (period === "daily" ? "daily" : "weekly");

/** When the gateway's figure is from. */
export function asOf(at: number | null): string {
  return at === null ? "at a time the gateway didn't give" : `as of ${clock(at)}`;
}

/** When a limit resets: "today at 3:40 PM" or "tomorrow at 9:00 AM" within a day, else "Dec 19". */
export function resetWhen(resetAt: number, now: number): string {
  const at = new Date(resetAt);
  // Late on the night the clocks go forward, a reset within 24 hours can be the day after tomorrow.
  const days = -daysAgo(resetAt, now);
  if (resetAt - now < 86_400_000 && (days === 0 || days === 1))
    return `${days === 0 ? "today" : "tomorrow"} at ${clock(resetAt)}`;
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** The text and bar for one provider window. Colour follows the rounded number on screen. */
export function limitWords(
  provider: string,
  window: LimitWindow,
  updatedAt: number | null,
  now: number,
) {
  const percent = percentUsed(window.usedPercent);
  const when = updatedAt === null ? "" : asOf(updatedAt);
  // In the app's words, never the gateway's label ("168h" is weekly).
  const name = limitName(window.label);
  const share = `${percent}% used`;
  const day = window.resetAt ? resetWhen(window.resetAt, now) : null;
  return {
    // The gateway's time is said once, by the group's heading; a screen reader hears it on each.
    heading: `${provider} · ${name.title}`,
    share,
    // The share alone, the figure the card shows large; "used" follows it.
    percent: `${percent}%`,
    // Inside a sentence, as the phone's spoken label has it: "…, resets Nov 17."
    reset: day ? `resets ${day}` : null,
    // By itself, the card's grey line: a sentence like every other.
    resetLine: day ? `Resets ${day}.` : null,
    width: Math.min(100, window.usedPercent),
    tone: meterTone(percent, 100),
    spoken: `${provider}'s ${name.word ? `${name.word} ` : ""}limit: ${share}${when ? `, ${when}` : ""}`,
  };
}

/**
 * The note above the composer for a provider's limit near or at its end, in the app's words ("its
 * weekly limit", "its Opus limit", or "its limit" for one the gateway didn't name). `known`: the
 * limit is of the one subscription named, as the engine's are, where a gateway doesn't say which.
 * `at`: when this limit was read, left out when that isn't known.
 */
export function limitNoteWords(
  provider: string,
  window: Pick<LimitWindow, "label" | "usedPercent">,
  at: string | null,
  resetDay: string | null,
  known = false,
): string {
  const word = limitName(window.label).word;
  const limit = word ? `its ${word} limit` : "its limit";
  const when = at === null ? "" : `, ${at}`;
  return window.usedPercent >= 100
    ? `${provider} reports ${limit} reached${when}.${resetDay ? ` It resets ${resetDay}.` : ""}`
    : `${provider} reports ${percentUsed(window.usedPercent)}% of ${limit} used${when}.${known ? "" : ` It doesn't say which of your ${provider} accounts.`}`;
}

/**
 * On the engine, the plans Your plan shows: each subscription of an agent that reports limits, by
 * its one name, with the windows the engine reported for it.
 */
export function plansOf(accounts: readonly GatewayAccount[], limits: ProviderLimits | undefined) {
  return subscriptionGroups(accounts)
    .flatMap((group) => group.accounts)
    .filter((account) => !NO_LIMITS.includes(account.provider))
    .map((account) => {
      const found = limits?.providers.find((each) => each.account === account.id);
      return {
        account,
        name: subscriptionName(account, accounts),
        windows: found?.windows ?? [],
        none: found?.none === true,
        endedAt: found?.endedAt,
      };
    });
}

/**
 * A plan's card, from the windows the engine reported for it: the share of the one with the least
 * left, large, with its bar; when that resets and each other window's share in the grey line. A
 * window whose reset has passed is left out. Null with none: `noPlanLimits` says so instead.
 */
export function planCard(name: string, windows: readonly LimitWindow[], now: number) {
  const live = windows.filter((each) => !hasReset(each, now));
  if (live.length === 0) return null;
  const most = live.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  const percent = percentUsed(most.usedPercent);
  const parts = [
    ...(most.resetAt === null ? [] : [`resets ${resetWhen(most.resetAt, now)}`]),
    ...live
      .filter((each) => each !== most)
      .map(
        (each) =>
          `${limitName(each.label).word ?? "another"} limit ${percentUsed(each.usedPercent)}% used`,
      ),
  ];
  const line = parts.join(" · ");
  return {
    percent: `${percent}%`,
    line: line ? line.charAt(0).toUpperCase() + line.slice(1) : null,
    width: Math.min(100, most.usedPercent),
    tone: meterTone(percent, 100),
    /** The share first, then the rest, as one line where there is no room for a bar. */
    summary: [`${percent}% used`, ...parts].join(" · "),
    spoken: `${name}: ${[`${percent}% used`, ...parts].join(", ")}.`,
  };
}

/** A plan the engine has no limits for: "Claude hasn't shared this plan's limits yet." */
export const noPlanLimits = (provider: string): string =>
  `${PLAN_SERVICES[provider] ?? ENGINE_AGENT_NAMES[provider] ?? provider} hasn't shared this plan's limits yet.`;

/** On a plan's card, a program that hasn't said: "Claude Code hasn't given its limits yet." */
export const noReadingYet = (provider: string): string =>
  `${ENGINE_AGENT_NAMES[provider] ?? provider} hasn't given its limits yet.`;
/** A sign-in its program gives none for: an API key, or one that may not read its plan's. */
export const noLimitsGiven = (provider: string): string =>
  `${ENGINE_AGENT_NAMES[provider] ?? provider} gives no plan limits for this sign-in.`;

/** On the engine, the iPhone's name for its page of the plans; this app's Settings calls it Usage. */
export const PLAN_SECTION = "Your plan";

/** Under the plans: what else draws on them. */
export const ROUTINES_SHARE = "Routines run on these plans too, and use the same limits.";

export const LIMITS_LOADING = "Reading the providers' limits…";
export const LIMITS_ERROR = "Couldn't read the providers' limits from the gateway.";
/** On the engine, the machine its limits are read from named. */
export const limitsErrorOn = (on: string) => `Couldn't read the limits from ${on}.`;
/** The engine's agents that never report their limits: one line names them all, with no bar. */
export const NO_LIMITS: readonly string[] = ["opencode", "kiro", "copilot", "pi", "antigravity"];

/**
 * Of the agents that never report their limits, those installed on the engine's computer, each
 * once, in the order Usage lists them: only these are named. One not there, or not yet looked at,
 * is not mentioned at all.
 */
export function quietAgents(
  providers: readonly { provider: string }[],
  agents: readonly Pick<EngineAgent, "agent" | "state">[],
): string[] {
  const installed = (provider: string) =>
    agents.some(
      (each) =>
        each.agent === provider &&
        (each.state === "ready" || each.state === "unknown" || each.state === "not-signed-in"),
    );
  const named = providers
    .map((each) => each.provider)
    .filter((provider) => NO_LIMITS.includes(provider) && installed(provider));
  return [...new Set(named)];
}

/** The line naming such agents: "OpenCode doesn't…", "OpenCode and Kiro don't…". */
export function noLimitsLine(agents: readonly string[]): string {
  const names = agents.map((agent) => ENGINE_AGENT_NAMES[agent] ?? agent);
  if (names.length === 1) return `${names[0]} doesn't report its limits.`;
  const listed = `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${listed} don't report their limits.`;
}

export const limitsNone = (updatedAt: number | null) =>
  `No limits reported${updatedAt === null ? "" : `, ${asOf(updatedAt)}`}.`;
export const silentLimit = (provider: string, error: string | null) =>
  `${provider}: no limits reported${error ? ` (${error})` : ""}.`;
export const USAGE_COUNTING = "Some of the gateway's records are still being counted.";
/** The same on the engine, with no gateway. */
export const ENGINE_USAGE_COUNTING = "Some records are still being counted.";
export const USAGE_LOADING = "Loading usage";
export const botUsageLoading = (name: string) => `Loading ${name}'s usage`;
export const botUsageError = (name: string) => `Couldn't load ${name}'s usage`;
export const TOKEN_PARTS = [
  ["input", "Input"],
  ["output", "Output"],
  ["cacheRead", "Cache read"],
  ["cacheWrite", "Cache write"],
] as const;
export const usageError = (error: string) => `Couldn't load usage: ${error}`;

export function stillCounted(report: UsageReport): boolean {
  return (
    report.figure.counting ||
    report.detailCounting ||
    (report.bots ?? []).some((each) => each.figure?.counting === true)
  );
}

/** A time zone in words: "your time" when it is the device's, its name otherwise. */
export const zoneWords = (timeZone: string): string =>
  timeZone === deviceTimeZone() ? "your time" : timeZone;

/**
 * Whether a report is for this bot (or every bot), this period and exactly these days, in this
 * time zone: on a Monday, This week and Today are the same day, but each is said as its own.
 */
export function reportFits(
  report: UsageReport,
  botId: string | null,
  period: UsagePeriod,
  range: DateRange,
): boolean {
  return (
    report.botId === botId &&
    report.period === period &&
    report.range.startDate === range.startDate &&
    report.range.endDate === range.endDate &&
    report.range.timeZone === range.timeZone
  );
}

/** A failed read beside the figures of an earlier one for the same days. */
export function refreshFailed(error: string, report: UsageReport): string {
  const said = /[.!?]$/.test(error) ? error : `${error}.`;
  return `Couldn't read these again: ${said} Shown: the figures ${asOf(report.figure.asOf)}.`;
}

/**
 * The budget a form saves. A budget keeps the time zone it was set in, so
 * changing it from a device elsewhere never moves its days; a new one counts
 * in this device's.
 */
export function budgetInput(
  target: { botId: string; routineId: string | null; routineName: string | null },
  existing: Budget | null,
  period: BudgetPeriod,
  tokens: number,
): BudgetInput {
  return { ...target, period, tokens, timeZone: existing?.timeZone ?? deviceTimeZone() };
}

/** " so far" after a figure the gateway is still counting. */
const soFar = (counting: boolean) => (counting ? " so far" : "");

/** The tokens as the Tokens tile's figure: the number, and whether it is still counting. */
export function tokensFigure(figure: UsageFigure): string {
  return `${full(figure.tokens.total)}${soFar(figure.counting)}`;
}

/** A figure's total: "1,800 tokens", or "1,800 tokens so far" while the gateway is still counting. */
export function tokensText(figure: UsageFigure): string {
  return `${full(figure.tokens.total)} tokens${soFar(figure.counting)}`;
}

/** When a figure is from: the gateway's time for it, or that it is still counting. */
export function figureAge(figure: UsageFigure): string {
  return figure.counting ? "still being counted" : asOf(figure.asOf);
}

/** The cost as a fact's value: the gateway's estimate, or its absence. */
export function costValue(cost: UsageCost, counting = false): string {
  switch (cost.status) {
    case "estimate":
      return `About $${cost.usd.toFixed(2)}${soFar(counting)}`;
    case "partial":
      return `About $${cost.usd.toFixed(2)}${soFar(counting)} · Partial`;
    case "unavailable":
      return "Unavailable";
  }
}

/** The cost in a row's value, lower case. */
export function costShort(cost: UsageCost, counting = false): string {
  switch (cost.status) {
    case "estimate":
      return `about $${cost.usd.toFixed(2)}${soFar(counting)}`;
    case "partial":
      return `about $${cost.usd.toFixed(2)}${soFar(counting)}, partial`;
    case "unavailable":
      return "cost unavailable";
  }
}

const records = (n: number) => (n === 1 ? "1 usage record has" : `${full(n)} usage records have`);

/** What a cost is short of, said under it: nothing for a full estimate. */
export function costHint(cost: UsageCost, at: number | null, counting = false): string | null {
  const when = counting ? "while the gateway is still counting" : asOf(at);
  if (cost.status === "unavailable")
    return cost.unpriced === 0
      ? `Cost unavailable: the gateway's answer gave no cost, ${when}.`
      : `Cost unavailable: the gateway has no price configured for what was used, ${when}.`;
  return cost.status === "partial"
    ? `Partial: ${records(cost.unpriced)} no price configured.`
    : null;
}

/** A bar: its name, its tokens (null when they couldn't be read), and what they are short of. */
export type BarRow = {
  /** Unique among the bars: a bot's id, or a source's key. Two bots can share a name. */
  id: string;
  name: string;
  tokens: number | null;
  note?: string;
  /** When its figure is from: shown on its row only when it isn't the group's. */
  age?: string;
};

/** A bar's width, relative to the largest figure shown in the same group. */
export function barRows(rows: readonly BarRow[]) {
  const max = Math.max(1, ...rows.map((row) => row.tokens ?? 0));
  return rows.map((row) => ({
    ...row,
    width: row.tokens === null ? null : (row.tokens / max) * 100,
  }));
}

/** A bar's figure in words: "1,800 tokens", "1,800 tokens so far", or "Unavailable". */
export function barText(row: BarRow): string {
  return row.tokens === null
    ? "Unavailable"
    : `${full(row.tokens)} tokens${row.note ?? ""}${row.age ? `, ${row.age}` : ""}`;
}

/**
 * Every bot's bar, each its own figure: "Unavailable" when its read failed, never a zero. The
 * largest first; a bot with nothing, or no figure, after the rest.
 */
export function botBars(report: UsageReport, nameOf: (botId: string) => string): BarRow[] {
  const tokens = (each: NonNullable<UsageReport["bots"]>[number]) => each.figure?.tokens.total ?? 0;
  // A stable sort: bots with the same figure keep the gateway's order between reads.
  return [...(report.bots ?? [])]
    .sort((a, b) => tokens(b) - tokens(a))
    .map((each) => ({
      id: each.botId,
      name: nameOf(each.botId),
      tokens: each.figure ? each.figure.tokens.total : null,
      note: each.figure ? soFar(each.figure.counting) : "",
      ...(each.figure ? { age: figureAge(each.figure) } : {}),
    }));
}

const SOURCE_NAMES: Array<[keyof Omit<UsageSources, "partial">, string]> = [
  ["people", "Messages from people"],
  ["routines", "Routines"],
  ["bots", "Messages from other bots"],
  ["unattributed", "Not attributed"],
];

/** The source bars: each part the reads established, and the rest only once it is a figure. */
export function sourceBars(sources: UsageSources): BarRow[] {
  return SOURCE_NAMES.flatMap(([key, name]) => {
    const tokens = sources[key];
    return tokens === null ? [] : [{ id: key, name, tokens }];
  });
}

/** What the source bars are short of, if anything. */
export function sourcesNote(sources: UsageSources, counting: boolean): string {
  if (counting)
    return " Partial: the gateway is still counting, so these may grow, and the rest of its total isn't shown until it has finished.";
  return sources.partial
    ? " Partial: some tasks weren't read in full, so more may belong to a named source."
    : "";
}

/** The tasks the page doesn't list by name, and when the gateway's list was capped, that it was. */
export function moreTasks(omitted: number, capped: boolean): string {
  const tasks = `${full(omitted)} more ${omitted === 1 ? "task" : "tasks"}`;
  return capped ? `${tasks} of the ${full(SESSIONS_LIMIT)} listed` : tasks;
}

/**
 * The open task's context, as the gateway reports it (`sessions.list`
 * `totalTokens` of `contextTokens`): the latest prompt it counted, against the
 * model's window. A reply's output is not part of it.
 */
export function contextValue(context: TaskContext): string {
  return `${context.fresh ? "" : "about "}${full(context.used)} tokens in the latest prompt, of the model's ${full(context.window)}`;
}

export const BREAKDOWN_UNAVAILABLE =
  "Breakdown unavailable: what fills it, history, memory or tools, isn't reported.";

/** Said under the context. */
export const CONTEXT_HINT =
  "The latest prompt the gateway reported for this task, against the model's context window; a reply's output isn't part of it. " +
  BREAKDOWN_UNAVAILABLE;

/** While the host is busy reading other usage: the page waits, it hasn't failed. */
export const USAGE_WAITING =
  "Waiting: Clawtrate is reading other usage from the gateway first, and asks again in a moment.";

/** Said under the tasks when the gateway listed as many as it was asked for. */
export const TASKS_CAPPED = `The gateway lists at most ${full(SESSIONS_LIMIT)} tasks at once, the most recently updated first: these are the largest of those, and there may be others.`;

/** How many bots the state's list left out (the `bots[N<]` mark of a cut list). */
export function botsLeftOut(cut: readonly string[] | undefined): number {
  for (const path of cut ?? []) {
    const match = /^bots\[(\d+)<\]$/.exec(path);
    if (match) return Number(match[1]);
  }
  return 0;
}

/**
 * The bot's Usage row, one grey line (the product desk's design): the budget when there is one,
 * "1.64M of 2.5M tokens this week", else the week's use, "562,000 tokens this week". The cost
 * and the time are on the Usage page.
 */
export function usageRowLine(
  own: { budget: Budget; count: BudgetCount | null } | null,
  week: UsageFigure | null,
): string | null {
  if (own) {
    const used = own.count?.used ?? null;
    const of = `${short(own.budget.tokens)} tokens ${periodWord(own.budget.period)}`;
    return used === null
      ? `${of}, ${own.count?.error ? "count unavailable" : "not counted yet"}`
      : `${short(used)} of ${of}${own.count?.counting ? " so far" : ""}`;
  }
  return week ? `${short(week.tokens.total)} tokens this week${soFar(week.counting)}` : null;
}

/** A bot's or every bot's figure in a row's value: its total, its cost and when it is from. */
export function figureLine(figure: UsageFigure): string {
  return `${tokensText(figure)} · ${costShort(figure.cost, figure.counting)}, ${figureAge(figure)}`;
}

/** A bot's budget, and its count for the period it is in now. */
export function budgetOf(
  usage: UsageState | undefined,
  botId: string,
  now: number,
): { budget: Budget; count: BudgetCount | null; percent: number | null } | null {
  const budget = usage?.budgets.find((each) => each.id === `bot:${botId}`);
  if (!budget) return null;
  const count = currentCount(usage, budget, now);
  return { budget, count, percent: budgetPercent(budget, count?.used ?? null) };
}

/** "1,640,000 of 2,500,000 tokens this week", and "partial" when the count may miss some of the use. */
export function budgetLine(budget: Budget, count: BudgetCount | null): string {
  const used = count?.used ?? null;
  return used === null
    ? `${full(budget.tokens)} tokens ${periodWord(budget.period)}, ${count?.error ? "count unavailable" : "not counted yet"}`
    : `${full(used)} of ${full(budget.tokens)} tokens ${periodWord(budget.period)}${count?.counting ? " so far" : ""}${count?.partial ? ", partial" : ""}${count?.error ? ", refresh failed" : ""}`;
}

/**
 * The bot page's budget meter: its line; after a failed recount, when the count it kept is
 * from; and the budget's time zone when it isn't this device's, as the Settings row says it.
 */
export function budgetMeterLine(budget: Budget, count: BudgetCount | null): string {
  const kept = count?.error && count.used !== null ? `, ${asOf(count.asOf)}` : "";
  const zone = budget.timeZone === deviceTimeZone() ? "" : ` · ${zoneWords(budget.timeZone)}`;
  return `${budgetLine(budget, count)}${kept}${zone}`;
}

/** What a partial count is short of. */
export const PARTIAL_COUNT =
  "Partial: the gateway lists only its most recently updated tasks at once, and some of this routine's may not be among them.";

/** The 80 percent line in the bot's task (F-396). */
export function warnedLine(
  name: string,
  budget: Budget,
  count: BudgetCount & { used: number },
  percent: number,
): string {
  return `${name} has used ${percent}% of its ${kindWord(budget.period)} budget: ${full(count.used)} of ${full(budget.tokens)} tokens${count.counting ? " so far" : ""}.`;
}

/** The note at 100 percent, above the composer and on the Usage page: a warning, said as one. */
export function reachedLine(name: string, budget: Budget): string {
  return `${name} has reached its ${kindWord(budget.period)} warning budget. Runs continue when this warning appears: nothing stops ${name}, here or in other apps, channels or routines.`;
}

/**
 * The provider notes still closed: each a window still near its limit, at the
 * figure it was closed at. A note closed at one figure comes back when the
 * figure changes, even back to that one, and nothing is kept for a window
 * no longer reported.
 */
export function stillClosed(
  closed: ReadonlyMap<string, number>,
  current: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  const kept = new Map([...closed].filter(([key, percent]) => current.get(key) === percent));
  return kept.size === closed.size ? closed : kept;
}

/** A budget change that failed, or whose answer was lost, said in the form. */
export function budgetFailure(op: "set" | "remove", message: string): string {
  if (message.startsWith(BUDGET_UNCONFIRMED)) return message;
  return `Couldn't ${op === "set" ? "save" : "remove"} the budget: ${message}`;
}

/** A meter's tone: a warning's from 80 percent, at 100 percent and past it too, never a stop's. */
export function meterTone(used: number, limit: number): "warn" | undefined {
  return limit > 0 && Math.floor((used / limit) * 100) >= 80 ? "warn" : undefined;
}

/** When a figure was read: "8:22 PM" the same day, else "Dec 18, 8:22 PM". */
export function readWhen(at: number, now: number): string {
  const day = new Date(at);
  return day.toDateString() === new Date(now).toDateString()
    ? clock(at)
    : `${day.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${clock(at)}`;
}

const staleLine = (read: number | undefined, now: number): string =>
  `${read === undefined ? "Its last reading is too old to go by." : `Last read ${readWhen(read, now)}, too long ago to go by.`} It's read again when a bot next runs on this plan.`;

/**
 * What a plan's card says on the engine: its figures with when they were read, or, with no figure,
 * why there is none: the computer out of reach, signed out, its program not there, a sign-in it
 * gives no plan limits for, nothing ever reported, or a reading too old to go by.
 */
export type PlanState =
  | { kind: "shown"; card: NonNullable<ReturnType<typeof planCard>>; read: string | null }
  | {
      kind: "offline" | "signed-out" | "not-installed" | "none" | "missing" | "stale";
      line: string;
    };

export function planState({
  name,
  provider,
  status,
  refused = false,
  windows,
  none = false,
  noReading = noPlanLimits(provider),
  endedAt,
  online,
  machine,
  now,
}: {
  name: string;
  provider: string;
  /** The account's status: `missing` or `expired` signed out, `not-found` no program. */
  status: string | null;
  /** With `not-found`: a launcher of it is there, and can't be started. */
  refused?: boolean | undefined;
  windows: readonly LimitWindow[];
  /** Its program gives no plan limits for the sign-in. */
  none?: boolean;
  /** What it says when its program has given no limits; the iPhone's words when not given. */
  noReading?: string;
  /** When it was last read, once every window it had has reset. */
  endedAt?: number | undefined;
  online: boolean;
  machine: string;
  now: number;
}): PlanState {
  const service = PLAN_SERVICES[provider] ?? ENGINE_AGENT_NAMES[provider] ?? provider;
  const times = windows.flatMap((each) => (each.readAt === undefined ? [] : [each.readAt]));
  const last = times.length === 0 ? null : readWhen(Math.max(...times), now);
  if (!online)
    return {
      kind: "offline",
      line: `Can't reach ${machine}, so no limits are shown now.${last ? ` Last read ${last}.` : ""}`,
    };
  if (status === "missing" || status === "expired")
    return { kind: "signed-out", line: `Signed out of ${service}, so its limits can't be read.` };
  if (status === "not-found") {
    const program = ENGINE_AGENT_NAMES[provider] ?? service;
    return {
      kind: "not-installed",
      line: `${refused ? `Clawtrate can't start ${program}` : `${program} isn't`} on ${machine}, so its limits can't be read.`,
    };
  }
  if (none) return { kind: "none", line: noLimitsGiven(provider) };
  if (windows.length === 0 && endedAt !== undefined)
    return { kind: "stale", line: staleLine(endedAt, now) };
  if (windows.length === 0) return { kind: "missing", line: noReading };
  const card = planCard(name, windows, now);
  const live = windows.filter((each) => !hasReset(each, now));
  const oldest = Math.min(...live.map((each) => each.readAt ?? now));
  // The figure the card leads with is the most used: once its reset has passed, it is no longer
  // the plan's, and no other window stands in for it. So is a reading older than the limit.
  const most = windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  const reset = card === null || hasReset(most, now);
  const stale = live.filter((each) => tooOld(each, now));
  // The reading that makes it stale is the one the line names: the leading window's whose reset
  // passed, else the oldest of those read too long ago. A fresher window beside it is never it.
  const cause = reset
    ? most
    : stale.reduce<LimitWindow | null>(
        (a, b) => (a === null || (b.readAt ?? 0) < (a.readAt ?? 0) ? b : a),
        null,
      );
  if (card === null || cause !== null) {
    return { kind: "stale", line: staleLine((cause ?? most).readAt, now) };
  }
  return {
    kind: "shown",
    card,
    read: live.some((each) => each.readAt !== undefined) ? `Read ${readWhen(oldest, now)}` : null,
  };
}

/** The runs counted, apart from the limits: the last week's, from the engine's own record. */
export const RUNS_HEADING = "Recorded runs";
export const RUNS_DAYS = 7;
export const runsTotal = (runs: number): string =>
  `${full(runs)} ${runs === 1 ? "run" : "runs"} in the last ${RUNS_DAYS} days`;
export const RUNS_NOTE =
  "Counted from this computer's own record. A count says how much work ran, never how much of a plan a bot used.";
export const RUNS_LOADING = "Counting the runs…";
export const RUNS_NONE = `No runs in the last ${RUNS_DAYS} days.`;
export const runsFailed = (machine: string): string => `Couldn't count the runs on ${machine}.`;
export const runsOffline = (machine: string): string =>
  `Can't reach ${machine}, so the runs can't be counted now.`;

export type RunGrouping = "bot" | "routine" | "source";
export const RUN_GROUPINGS: Array<[RunGrouping, string]> = [
  ["bot", "Bot"],
  ["routine", "Routine"],
  ["source", "Source"],
];
const RUN_SOURCE_NAMES: Record<WorkCounts["rows"][number]["source"], string> = {
  person: "Your messages",
  routine: "Routines",
  bot: "Messages from other bots",
  other: "Other work",
};

/** What bots and routines are called; null for one that was removed. */
export type RunNames = {
  bot: (id: string) => string | null;
  routine: (id: string) => string | null;
};

/** The group a row of runs is in: its bot, its routine (work no routine started together), or its source. */
export function runGroup(row: WorkCounts["rows"][number], by: RunGrouping, names: RunNames) {
  if (by === "bot") return { key: row.botId, name: names.bot(row.botId) ?? "A removed bot" };
  if (by === "source") return { key: row.source, name: RUN_SOURCE_NAMES[row.source] };
  return row.routineId === null
    ? { key: "\n none", name: "Not from a routine" }
    : { key: row.routineId, name: names.routine(row.routineId) ?? "A removed routine" };
}

/** The counted runs summed by one grouping, the most first. */
export function groupRuns(
  rows: WorkCounts["rows"],
  by: RunGrouping,
  names: RunNames,
): { key: string; name: string; runs: number }[] {
  const groups = new Map<string, { key: string; name: string; runs: number }>();
  for (const row of rows) {
    const { key, name } = runGroup(row, by, names);
    const group = groups.get(key) ?? { key, name, runs: 0 };
    group.runs += row.runs;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.runs - a.runs || a.name.localeCompare(b.name));
}
