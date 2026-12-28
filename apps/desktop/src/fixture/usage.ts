// Usage and warning budgets in the fixture (docs/design/controls.md, sections
// 16 to 18): every state the design draws, answered as the engine would. All
// figures are invented; none came from a gateway or a provider.
//
//   &usage=loading|error|computing|nocost|partial|nolimits   the figures' states
//   &usage=botfail                                            Otto's own figure couldn't be read
//   &usage=busy                                               the host is reading other reports
//   &usage=periodfail                                         reading Today fails
//   &usage=retargeted                                         the routine now runs in a shared task
//   &usage=ages                                               Pip's figure is an hour older; the routine's budget is in Tokyo
//   &usage=routinesfail                                       the first read of the routines fails
//   &usage=firstweek|countsonly                               on the engine, what used the plans is
//                                                             kept for two days, or not at all
//   &usage=nohistory|historyfail|historyempty|historynone     on the engine, Usage's chart: an older
//                                                             engine without it, a failed read, no runs
//                                                             in the range, no run ever
//   &usage=historygaps|historywait                            the same, with work that reported nothing
//                                                             or has no price, or 7d never answered
//   &usage=historyremoved                                     the same, with Otto's runs on a removed
//                                                             subscription and a new one of its name
//   &week=uncounted|unreported                                on the engine, this week for a bot's
//                                                             limit: some runs said nothing of
//                                                             what they used, or none ever do
//   &budget=none|warn|reached|daily|invalid                   Otto's budget
//   &budget=elsewhere                                         Otto's budget was saved in another time zone
//   &budget=recountfailed                                     Otto's budget's recount failed; its earlier count is kept
//   &plimit=near|reached                                      a provider's reported limit
//   &plimit=words                                             windows the gateway names "168h",
//                                                             "5h", "Week" and "Opus", near
//   &uview=usage                                              open Otto's Usage page

import {
  bridgeError,
  initialUsage,
  rangeFor,
  type BotWeek,
  type BridgeCommand,
  type Budget,
  type BudgetCount,
  type ClawtrateState,
  type UsageFigure,
  type UsageHistory,
  type UsageHistoryRow,
  type UsageRange,
  type UsagePeriod,
  type UsageReport,
  type UsageSources,
  type UsageState,
  type WorkCounts,
} from "@clawtrate/core";

export type UsageParams = {
  usage:
    | "loading"
    | "error"
    | "computing"
    | "nocost"
    | "partial"
    | "nolimits"
    | "botfail"
    | "busy"
    | "periodfail"
    | "retargeted"
    | "ages"
    | "routinesfail"
    | "firstweek"
    | "countsonly"
    | "nohistory"
    | "historyfail"
    | "historyempty"
    | "historynone"
    | "historygaps"
    | "historywait"
    | "historyremoved"
    | null;
  budget: "none" | "warn" | "reached" | "daily" | "invalid" | "elsewhere" | "recountfailed" | null;
  plimit: "near" | "reached" | "words" | null;
  week: "uncounted" | "unreported" | null;
};

export const NO_USAGE_PARAMS: UsageParams = { usage: null, budget: null, plimit: null, week: null };

export function usageParams(params: URLSearchParams): UsageParams {
  const pick = <T extends string>(name: string, values: readonly T[]): T | null => {
    const value = params.get(name);
    return values.includes(value as T) ? (value as T) : null;
  };
  return {
    usage: pick("usage", [
      "loading",
      "error",
      "computing",
      "nocost",
      "partial",
      "nolimits",
      "botfail",
      "busy",
      "periodfail",
      "retargeted",
      "ages",
      "routinesfail",
      "firstweek",
      "countsonly",
      "nohistory",
      "historyfail",
      "historyempty",
      "historynone",
      "historygaps",
      "historywait",
      "historyremoved",
    ]),
    budget: pick("budget", [
      "none",
      "warn",
      "reached",
      "daily",
      "invalid",
      "elsewhere",
      "recountfailed",
    ]),
    plimit: pick("plimit", ["near", "reached", "words"]),
    week: pick("week", ["uncounted", "unreported"]),
  };
}

/** The time zone the fixture's budgets count in: the device's, as a person's new budget would. */
const zone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

/** This week's figures for each bot. Otto's total is 1,640,000. */
const WEEK: Record<
  string,
  { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }
> = {
  otto: { input: 322_000, output: 51_000, cacheRead: 1_244_900, cacheWrite: 22_100, cost: 3.29 },
  "clawtrate-main-bot": {
    input: 498_000,
    output: 91_000,
    cacheRead: 1_610_000,
    cacheWrite: 40_000,
    cost: 5.92,
  },
  marlow: { input: 120_000, output: 31_000, cacheRead: 402_000, cacheWrite: 9_000, cost: 1.1 },
  pip: { input: 90_000, output: 22_000, cacheRead: 260_000, cacheWrite: 7_000, cost: 0.74 },
};
const SCALE: Record<UsagePeriod, number> = { today: 0.18, week: 1, month: 3.6 };
const SOURCES: Record<
  string,
  { people: number; routines: number; bots: number; unattributed: number }
> = {
  otto: { people: 1_240_000, routines: 312_000, bots: 41_200, unattributed: 46_800 },
  "clawtrate-main-bot": { people: 2_239_000, routines: 0, bots: 0, unattributed: 0 },
  marlow: { people: 520_000, routines: 0, bots: 42_000, unattributed: 0 },
  pip: { people: 379_000, routines: 0, bots: 0, unattributed: 0 },
};

function figure(
  botId: string | null,
  period: UsagePeriod,
  params: UsageParams,
  at: number,
): UsageFigure {
  const ids = botId ? [botId] : Object.keys(WEEK);
  const k = SCALE[period];
  const sum = (field: "input" | "output" | "cacheRead" | "cacheWrite" | "cost") =>
    ids.reduce((total, id) => total + (WEEK[id]?.[field] ?? 0) * k, 0);
  const r = (n: number) => Math.round(n);
  const tokens = {
    input: r(sum("input")),
    output: r(sum("output")),
    cacheRead: r(sum("cacheRead")),
    cacheWrite: r(sum("cacheWrite")),
    total: 0,
  };
  tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  const usd = Math.round(sum("cost") * 100) / 100;
  return {
    tokens,
    cost:
      params.usage === "nocost"
        ? { status: "unavailable", unpriced: 14 }
        : params.usage === "partial"
          ? { status: "partial", usd, unpriced: 2 }
          : { status: "estimate", usd },
    asOf: at,
    counting: params.usage === "computing",
  };
}

const LIMITS: Record<string, number> = { warn: 2_000_000, reached: 1_600_000, daily: 400_000 };

/** The budgets the fixture's gateway keeps, and their counts. */
export function fixtureUsage(now: number, params: UsageParams): UsageState {
  const at = now - 60_000;
  const timeZone = zone();
  const budgets: Budget[] = [];
  if (params.budget !== "none")
    budgets.push({
      id: "bot:otto",
      botId: "otto",
      routineId: null,
      routineName: null,
      period: params.budget === "daily" ? "daily" : "weekly",
      tokens: LIMITS[params.budget ?? ""] ?? 2_500_000,
      timeZone:
        params.budget === "elsewhere"
          ? timeZone === "Asia/Tokyo"
            ? "America/New_York"
            : "Asia/Tokyo"
          : timeZone,
      setAt: now - 86_400_000,
    });
  budgets.push({
    id: "routine:weekly-cleanup",
    botId: "otto",
    routineId: "weekly-cleanup",
    routineName: "Weekly cleanup",
    period: "daily",
    tokens: 200_000,
    timeZone: params.usage === "ages" ? "Asia/Tokyo" : timeZone,
    setAt: now - 86_400_000,
  });
  const counts: BudgetCount[] = budgets.map((budget) =>
    // As the engine counts a routine that moved into a shared task: no number.
    budget.routineId && params.usage === "retargeted"
      ? {
          budgetId: budget.id,
          range: rangeFor(budget.period, now, budget.timeZone),
          used: null,
          asOf: null,
          counting: false,
          partial: false,
          error: "Usage for this routine can't be counted separately.",
        }
      : {
          budgetId: budget.id,
          range: rangeFor(budget.period, now, budget.timeZone),
          used: budget.routineId
            ? 41_000
            : figure("otto", budget.period === "daily" ? "today" : "week", params, at).tokens.total,
          asOf: at,
          counting: params.usage === "computing",
          partial: false,
          error:
            !budget.routineId && params.budget === "recountfailed"
              ? "usage.cost timed out after 60 seconds."
              : null,
        },
  );
  const windows =
    params.plimit === "words"
      ? [
          { label: "168h", usedPercent: 92, resetAt: now + 3 * 86_400_000 },
          { label: "5h", usedPercent: 91, resetAt: now + 3_600_000 },
        ]
      : params.plimit
        ? [
            {
              label: "Weekly",
              usedPercent: params.plimit === "reached" ? 100 : 92,
              resetAt: now + 86_400_000,
            },
          ]
        : [{ label: "Weekly", usedPercent: 62, resetAt: now + 86_400_000 }];
  return {
    ...initialUsage,
    budgetsStatus: "ok",
    budgets,
    rev: 3,
    counts,
    limits: {
      status: "ok",
      updatedAt: now - 120_000,
      refreshing: false,
      providers:
        params.usage === "nolimits"
          ? []
          : [
              { provider: "openai", displayName: "OpenAI", windows, error: null },
              ...(params.plimit === "words"
                ? [
                    {
                      provider: "anthropic",
                      displayName: "Claude",
                      windows: [
                        { label: "Week", usedPercent: 40, resetAt: now + 5 * 86_400_000 },
                        { label: "Opus", usedPercent: 93, resetAt: now + 5 * 86_400_000 },
                      ],
                      error: null,
                    },
                  ]
                : []),
              { provider: "xai", displayName: "xAI", windows: [], error: null },
            ],
    },
  };
}

function report(
  command: Extract<BridgeCommand, { type: "readUsage" }>,
  params: UsageParams,
  now: number,
  every: readonly string[],
): UsageReport {
  const at = now - 60_000;
  const range = rangeFor(command.period, now, command.timeZone);
  const k = SCALE[command.period];
  const ids = command.botId ? [command.botId] : [...every];
  const total = figure(command.botId, command.period, params, at);
  const summed = ids.reduce(
    (sum, id) => {
      const own = SOURCES[id];
      if (!own) return sum;
      return {
        people: sum.people + Math.round(own.people * k),
        routines: sum.routines + Math.round(own.routines * k),
        bots: sum.bots + Math.round(own.bots * k),
        unattributed: sum.unattributed + Math.round(own.unattributed * k),
      };
    },
    { people: 0, routines: 0, bots: 0, unattributed: 0 },
  );
  // As the engine does: while the gateway is still counting, the rest of its total is no figure.
  const counting = params.usage === "computing";
  const sources: UsageSources = {
    ...summed,
    unattributed: counting ? null : summed.unattributed,
    partial: params.usage === "partial" || counting,
  };
  const tasks =
    command.botId === "otto"
      ? [
          ["agent:otto:disk-space", "Disk almost full on the media box", 0.48],
          ["agent:otto:backup-check", "Weekly backup check", 0.22],
          ["agent:otto:cron:weekly-cleanup", "Weekly cleanup", 0.19],
          ["agent:otto:cert-renewal", "Certificate renewal warning", 0.05],
        ].map(([key, label, share]) => ({
          key: key as string,
          label: label as string,
          total: Math.round(total.tokens.total * (share as number)),
          routineId: (key as string).includes(":cron:") ? "weekly-cleanup" : null,
          computing: params.usage === "computing" && key === "agent:otto:disk-space",
        }))
      : [];
  return {
    botId: command.botId,
    period: command.period,
    range,
    figure: total,
    bots: command.botId
      ? null
      : ids.map((id) =>
          params.usage === "botfail" && id === "otto"
            ? { botId: id, figure: null, error: "usage.cost timed out after 60 seconds." }
            : {
                botId: id,
                figure: figure(
                  id,
                  command.period,
                  params,
                  params.usage === "ages" && id === "pip" ? at - 3_600_000 : at,
                ),
                error: null,
              },
        ),
    tasks: command.detail ? tasks : null,
    tasksOmitted: command.detail && command.botId === "otto" ? 2 : 0,
    tasksCapped: false,
    detailCounting: command.detail && counting,
    sources: command.detail ? sources : null,
    detailError: null,
  };
}

/** A few runs by the sample bots, all on the one plan: Marlow's program reported nothing. */
function workCounts(since: number, params: UsageParams, now: number): WorkCounts {
  // The subscription removed had Otto's cleanup, and the new one of its name everything since.
  const account = (task: string) =>
    params.usage !== "historyremoved"
      ? "codex:codex"
      : task === "Weekly cleanup"
        ? "shop-1"
        : "codex:shop-2";
  const row = (
    botId: string,
    taskTitle: string,
    source: WorkCounts["rows"][number]["source"],
    [counted, partly, unreported]: [number, number, number],
    read: number,
  ): WorkCounts["rows"][number] => ({
    botId,
    routineId: source === "routine" ? "weekly-cleanup" : null,
    source,
    runs: counted + unreported,
    ...(params.usage !== "countsonly" && {
      use: {
        taskKey: `use:${taskTitle}`,
        taskTitle,
        account: account(taskTitle),
        counted,
        partly,
        unreported,
        ...(counted > 0 && { tokens: { read, reread: 9 * read, written: read / 10 } }),
      },
    }),
  });
  return {
    since,
    ...(params.usage === "firstweek" && { countedFrom: now - 2 * 86_400_000 }),
    rows: [
      row("pip", "Draft the spring newsletter", "person", [9, 0, 0], 430_000),
      row("pip", "Reading list", "person", [3, 0, 1], 190_000),
      row("otto", "Weekly cleanup", "routine", [3, 1, 0], 262_000),
      row("otto", "Why is the backup slow?", "person", [6, 0, 0], 112_000),
      row("otto", "Rename the photo folders", "person", [1, 0, 0], 6000),
      row("marlow", "Compare the two leases", "bot", [0, 0, 2], 0),
    ],
  };
}

/** What each bot used since Monday, as the engine counts it for a weekly limit. */
const THIS_WEEK: Record<string, number> = {
  otto: 1_640_000,
  "clawtrate-main-bot": 2_239_000,
  marlow: 562_000,
};

function botWeek(botId: string, state: ClawtrateState, params: UsageParams, now: number): BotWeek {
  const monday = (weeks: number) => {
    const at = new Date(now);
    at.setHours(0, 0, 0, 0);
    at.setDate(at.getDate() - ((at.getDay() + 6) % 7) + 7 * weeks);
    return +at;
  };
  const limit = state.bots.find((bot) => bot.id === botId)?.weekLimit ?? null;
  const reports = params.week !== "unreported";
  const used = reports ? (THIS_WEEK[botId] ?? 0) : 0;
  return {
    limit,
    used,
    reached: limit !== null && used >= limit.tokens,
    counted: used === 0 ? 0 : 14,
    unreported: params.week === "uncounted" ? 2 : 0,
    partly: 0,
    going: 0,
    from: monday(0),
    resetsAt: monday(1),
    countedFrom: null,
    reports,
  };
}

/** The bot new work goes to, by the command that starts it; null for any other command. */
function startsWorkOf(command: BridgeCommand, state: ClawtrateState): string | null {
  switch (command.type) {
    case "createTask":
      return command.text === "" ? null : command.botId;
    // A call's fixture starts the turn itself, before this answers (call-speech.ts).
    case "sendSpoken":
      return command.key.split(":")[1] ?? null;
    case "runRoutineNow":
      return state.routines.routines.find((each) => each.id === command.id)?.botId ?? null;
    case "sendMessage":
    case "sendAgain":
    case "retryNotRun":
    case "sendSetupMessage": {
      if (command.type === "sendMessage" && command.handTo !== undefined) return command.handTo;
      const runs = state.transcripts[command.key]?.runs ?? [];
      // It joins, or waits behind, work already taken.
      if (runs.some((run) => ["running", "waiting", "stopping"].includes(run.state))) return null;
      return command.key.split(":")[1] ?? null;
    }
    default:
      return null;
  }
}

/**
 * New work refused as the engine refuses it at its bot's weekly limit: undefined for a bot with no
 * limit, below it or only warned, and for work sent once anyway by someone who may.
 */
export function atWeekLimit(
  command: BridgeCommand,
  state: ClawtrateState,
  params: UsageParams,
  now: number,
): Promise<unknown> | undefined {
  const bot = state.bots.find((each) => each.id === startsWorkOf(command, state));
  if (!bot?.weekLimit) return undefined;
  const { limit, reached, resetsAt } = botWeek(bot.id, state, params, now);
  if (!limit?.pause || !limit.held || !reached) return undefined;
  const mayChange = state.connection.canManage;
  if (mayChange && "pastWeekLimit" in command && command.pastWeekLimit) return undefined;
  const tokens = limit.tokens.toLocaleString("en-US");
  const error =
    `${bot.name} has used its ${tokens} tokens this week. New work can start on Monday.` +
    (mayChange ? "" : " Only an Owner or a Manager can change its limit.");
  const weekLimit = {
    botId: bot.id,
    botName: bot.name,
    tokens: limit.tokens,
    resetsAt,
    mayChange,
  };
  if (command.type === "runRoutineNow")
    return Promise.resolve({ status: "refused", error, weekLimit });
  const none = undefined;
  return Promise.reject(bridgeError(error, none, none, none, none, none, none, weekLimit));
}

/**
 * The usage commands, answered on the fixture's state. Returns undefined for
 * a command that is not one of them.
 */
/** How many times the routines were read, for `usage=routinesfail`. */
let routineReads = 0;

export function usageCommand(
  command: BridgeCommand,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
  params: UsageParams,
): Promise<unknown> | undefined {
  const now = Date.now();
  switch (command.type) {
    case "readUsage":
      if (params.usage === "loading") return new Promise(() => {});
      if (params.usage === "busy") return Promise.resolve({ busy: true });
      if (params.usage === "error" || (params.usage === "periodfail" && command.period === "today"))
        return Promise.reject(new Error("usage.cost timed out after 60 seconds."));
      return new Promise((resolve) =>
        setTimeout(
          () =>
            resolve(
              report(
                command,
                params,
                now,
                get().bots.map((bot) => bot.id),
              ),
            ),
          40,
        ),
      );
    case "refreshUsage":
      return Promise.resolve();
    // On the engine, what used the plans in the last week.
    case "readWorkCounts":
      return Promise.resolve(workCounts(command.since, params, now));
    // On the engine, what runs used in each hour or day, for Usage's chart.
    case "readUsageHistory":
      if (params.usage === "nohistory") return Promise.resolve(null);
      if (params.usage === "historyfail")
        return Promise.reject(new Error("usage.buckets timed out after 60 seconds."));
      if (params.usage === "historywait" && command.range === "7d") return new Promise(() => {});
      return Promise.resolve(usageHistory(command.range, params, now));
    // On an engine that holds a weekly limit, what the bot used this week, and the limit itself.
    case "readBotWeek":
      return Promise.resolve(botWeek(command.botId, get(), params, now));
    case "setBotWeekLimit": {
      const { botId, limit } = command;
      const until = botWeek(botId, get(), params, now).resetsAt;
      const weekLimit = limit && {
        tokens: limit.tokens,
        pause: limit.pause,
        ...(limit.once && { until }),
        held: true,
      };
      const state = get();
      set({
        ...state,
        bots: state.bots.map((bot) => (bot.id === botId ? { ...bot, weekLimit } : bot)),
      });
      return Promise.resolve();
    }
    case "listRoutines":
      routineReads += 1;
      if (params.usage === "routinesfail" && routineReads === 1)
        return Promise.reject(new Error("cron.list timed out after 60 seconds."));
      return Promise.resolve([{ id: "weekly-cleanup", name: "Weekly cleanup", botId: "otto" }]);
    case "changeBudget": {
      const state = get();
      const usage = state.usage ?? initialUsage;
      if (command.change.op === "remove") {
        const id = command.change.id;
        set({
          ...state,
          usage: {
            ...usage,
            budgets: usage.budgets.filter((each) => each.id !== id),
            counts: usage.counts.filter((each) => each.budgetId !== id),
            rev: usage.rev + 1,
          },
        });
        return Promise.resolve();
      }
      const input = command.change.budget;
      const id = input.routineId ? `routine:${input.routineId}` : `bot:${input.botId}`;
      const budget: Budget = { ...input, id, setAt: now };
      const used = input.routineId
        ? 41_000
        : figure(input.botId, input.period === "daily" ? "today" : "week", params, now - 60_000)
            .tokens.total;
      set({
        ...state,
        usage: {
          ...usage,
          budgets: [...usage.budgets.filter((each) => each.id !== id), budget],
          counts: [
            ...usage.counts.filter((each) => each.budgetId !== id),
            {
              budgetId: id,
              range: rangeFor(input.period, now, input.timeZone),
              used,
              asOf: now - 60_000,
              counting: false,
              partial: false,
              error: null,
            },
          ],
          rev: usage.rev + 1,
        },
      });
      return Promise.resolve();
    }
    default:
      return undefined;
  }
}

/** The last name of the subscription removed with `usage=historyremoved`: too long for the filter. */
const REMOVED_NAME = "Harbor Street bakery orders";

/**
 * What the engine's runs used, hour by hour or day by day, made up: two subscriptions, four bots
 * and a deleted one, a run now and then that reported nothing or only part, and some runs on an
 * agent's default model, which has no price. Claude Code's give their own cost, and Codex's none.
 * Counting began 60 days ago, so the first month of 90 days is unknown. With `usage=historygaps`,
 * Quartermaster's runs report nothing, nor do Claude Code's two days ago, and the deleted bot's
 * have no price. With `usage=historyremoved`, Otto's runs were on `shop-1` until it was removed, then
 * with Pip's on `codex:shop-2`, which has its name. The same buckets give the same figures on every
 * run.
 */
function usageHistory(range: UsageRange, params: UsageParams, now: number): UsageHistory {
  const hourly = range === "24h";
  const count = { "24h": 24, "7d": 7, "30d": 30, "90d": 90 }[range];
  const starts: number[] = [];
  const at = new Date(now);
  if (hourly) at.setMinutes(0, 0, 0);
  else at.setHours(0, 0, 0, 0);
  for (let i = count - 1; i >= -1; i--) {
    const start = new Date(at);
    if (hourly) start.setHours(start.getHours() - i);
    else start.setDate(start.getDate() - i);
    starts.push(+start);
  }
  const countedFrom = now - 60 * 86_400_000;
  const rows: UsageHistoryRow[] = [];
  if (params.usage === "historyempty") return { range, starts, countedFrom, ran: true, rows };
  if (params.usage === "historynone") return { range, starts, countedFrom, ran: false, rows };
  const gaps = params.usage === "historygaps";
  const who: (readonly [string | null, "codex" | "claude", string | null, number])[] = [
    ["pip", "codex", "gpt-6.2-sol", 0.41],
    ["otto", "codex", "gpt-6.2-sol", 0.3],
    ["otto", "codex", null, 0.1],
    [null, "codex", gaps ? null : "gpt-6.2-sol", 0.04],
    ["marlow", "claude", "claude-sonnet-5-6", 0.36],
    ["clawtrate-main-bot", "claude", "claude-haiku-4-5", 0.26],
    ...(gaps ? [["quartermaster", "claude", "claude-haiku-4-5", 0.1] as const] : []),
  ];
  const wave = (bucket: number, line: number) => {
    const x = (bucket + 3) * 12.9898 + line * 78.233;
    const noise = Math.sin(x) * 43_758.5453;
    return 0.55 + 0.45 * Math.abs(Math.sin(bucket / 3 + line)) + 0.3 * (noise - Math.floor(noise));
  };
  for (let bucket = 0; bucket < count; bucket++) {
    if (starts[bucket + 1]! <= countedFrom) continue;
    const hour = hourly ? new Date(starts[bucket]!).getHours() : 12;
    const day = hourly ? (hour >= 8 && hour < 22 ? 1 / 14 : 1 / 80) : 1;
    who.forEach(([botId, agent, model, share], line) => {
      const size = Math.round(760_000 * share * day * wave(bucket, line));
      if (size < 400) return;
      const runs = 1 + Math.round(size / 40_000);
      const unreported = line === 1 && bucket % 9 === 4 ? 1 : 0;
      const partly = line === 4 && bucket % 11 === 2 ? 1 : 0;
      const cached = Math.round(size * 0.62);
      const written = Math.round(size * 0.09);
      const tokens = { read: size - cached - written, reread: cached, written };
      const silent =
        gaps && (botId === "quartermaster" || (agent === "claude" && bucket === count - 3));
      rows.push({
        bucket,
        botId,
        agent,
        account: agent === "codex" ? "codex:codex" : "claude:claude",
        model,
        runs: runs + unreported,
        counted: silent ? 0 : runs,
        partly: silent ? 0 : partly,
        unreported: silent ? runs + unreported : unreported,
        tokens: silent ? { read: 0, reread: 0, written: 0 } : tokens,
        ...(agent === "claude" &&
          !silent && {
            costed: { usd: (tokens.read * 2 + cached * 0.2 + written * 10) / 1e6, tokens },
          }),
      });
    });
  }
  if (params.usage === "historyremoved")
    for (const row of rows)
      if (row.botId === "otto" && row.bucket < count / 2)
        Object.assign(row, { account: "shop-1", accountName: REMOVED_NAME });
      else if (row.botId === "otto" || row.botId === "pip") row.account = "codex:shop-2";
  return { range, starts, countedFrom, rows };
}
