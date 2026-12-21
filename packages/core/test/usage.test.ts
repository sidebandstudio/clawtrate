// Usage and warning budgets (docs/design/controls.md, sections 16 and 17), on
// the shapes OpenClaw 2026.10.6 returned on a development gateway: `usage.cost`,
// `sessions.usage`, `chat.history` rows and `usage.status`.

import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import {
  costOf,
  dateIn,
  figureOf,
  isoWeekday,
  parseLimits,
  rangeFor,
  limitName,
} from "../src/usage.ts";

// Thursday 19 November 2026, 06:00 UTC: 01:00 in New York, 15:00 in Tokyo.
const NOW = Date.UTC(2026, 10, 19, 6, 0, 0);
const NY = "America/New_York";

const totals = (input: number, output: number, cost: Partial<Record<string, number>> = {}) => ({
  input,
  output,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: input + output,
  totalCost: 0,
  inputCost: 0,
  outputCost: 0,
  cacheReadCost: 0,
  cacheWriteCost: 0,
  missingCostEntries: 0,
  ...cost,
});
const fresh = { status: "fresh", cachedFiles: 4, pendingFiles: 0, staleFiles: 0 };

describe("periods", () => {
  it("F-234: a Daily budget counts today and a Weekly one Monday to today, in its own time zone", () => {
    expect(dateIn(NOW, NY)).toBe("2026-11-19");
    expect(dateIn(NOW, "Pacific/Pago_Pago")).toBe("2026-11-18");
    expect(isoWeekday("2026-11-16")).toBe(1);
    expect(isoWeekday("2026-11-22")).toBe(7);
    expect(rangeFor("daily", NOW, NY)).toEqual({
      startDate: "2026-11-19",
      endDate: "2026-11-19",
      timeZone: NY,
    });
    expect(rangeFor("weekly", NOW, NY)).toEqual({
      startDate: "2026-11-16",
      endDate: "2026-11-19",
      timeZone: NY,
    });
    // On a Monday the week is that one day; on a Sunday it runs back to Monday.
    expect(rangeFor("weekly", Date.UTC(2026, 10, 16, 12), NY).startDate).toBe("2026-11-16");
    expect(rangeFor("weekly", Date.UTC(2026, 10, 23, 3), NY)).toMatchObject({
      startDate: "2026-11-16",
      endDate: "2026-11-22",
    });
    expect(rangeFor("month", NOW, NY)).toMatchObject({
      startDate: "2026-10-21",
      endDate: "2026-11-19",
    });
    // The same moment is another day, and another week, somewhere else.
    expect(rangeFor("weekly", Date.UTC(2026, 10, 16, 3), NY).startDate).toBe("2026-11-09");
    expect(rangeFor("weekly", Date.UTC(2026, 10, 16, 3), "Asia/Tokyo").startDate).toBe(
      "2026-11-16",
    );
  });
});

describe("the gateway's figures", () => {
  it("F-232: tokens are the gateway's totals, and the cost is its estimate or a stated absence, never a zero", () => {
    const figure = figureOf({
      updatedAt: 1234,
      totals: totals(1080, 720, { totalCost: 0.42, inputCost: 0.3, outputCost: 0.12 }),
      cacheStatus: fresh,
    });
    expect(figure).toEqual({
      tokens: { input: 1080, output: 720, cacheRead: 0, cacheWrite: 0, total: 1800 },
      cost: { status: "estimate", usd: 0.42 },
      asOf: 1234,
      counting: false,
    });
    expect(costOf(totals(1, 1, { totalCost: 0.1, inputCost: 0.1, missingCostEntries: 2 }))).toEqual(
      { status: "partial", usd: 0.1, unpriced: 2 },
    );
    expect(costOf(totals(1, 1, { missingCostEntries: 3 }))).toEqual({
      status: "unavailable",
      unpriced: 3,
    });
    // A configured price of zero is an estimate of zero, not an absence.
    expect(costOf(totals(1, 1))).toEqual({ status: "estimate", usd: 0 });
    // A total that gives no cost at all is no estimate of $0.00.
    expect(costOf({ totalTokens: 1000 })).toEqual({ status: "unavailable", unpriced: 0 });
    expect(figureOf({ totals: { totalTokens: 1000 } }).tokens.total).toBe(1000);
  });

  it("F-232: says the figure is still being counted when the gateway's records are being read", () => {
    expect(
      figureOf({
        totals: totals(1, 1),
        cacheStatus: { status: "refreshing", pendingFiles: 8, staleFiles: 8 },
      }).counting,
    ).toBe(true);
    expect(figureOf({ totals: totals(1, 1), cacheStatus: fresh }).counting).toBe(false);
    expect(figureOf({ totals: totals(1, 1) }).asOf).toBeNull();
  });

  it("F-235: keeps the limits providers report with their window, reset time and the gateway's time, and nothing else", () => {
    const limits = parseLimits({
      updatedAt: 99,
      providers: [
        {
          provider: "openai",
          displayName: "OpenAI",
          windows: [{ label: "Weekly", usedPercent: 62, resetAt: 1795600000000 }, { label: "Bad" }],
        },
        { provider: "xai", displayName: "xAI", windows: [], error: "Timeout" },
        { displayName: "no provider" },
      ],
    });
    expect(limits).toEqual({
      status: "ok",
      updatedAt: 99,
      refreshing: false,
      providers: [
        {
          provider: "openai",
          displayName: "OpenAI",
          windows: [{ label: "Weekly", usedPercent: 62, resetAt: 1795600000000 }],
          error: null,
        },
        { provider: "xai", displayName: "xAI", windows: [], error: "Timeout" },
      ],
    });
    // A window with no label or reset is kept, named "Limit", with no reset time.
    expect(
      parseLimits({
        updatedAt: 1,
        providers: [{ provider: "openai", windows: [{ usedPercent: 55 }] }],
      }).providers[0]!.windows,
    ).toEqual([{ label: "Limit", usedPercent: 55, resetAt: null }]);
    // The development gateway's answer: a time and no providers.
    expect(parseLimits({ updatedAt: 5, providers: [] }).providers).toEqual([]);
    // An answer without the list says nothing about providers: it is a failed read.
    expect(() => parseLimits({ updatedAt: 77 })).toThrow("had no list of providers");
  });
});

describe("the bridge's usage commands", () => {
  it("checks every field before a command reaches the client", () => {
    expect(
      parseBridgeCommand({
        type: "readUsage",
        botId: "otto",
        period: "week",
        timeZone: NY,
        detail: true,
      }),
    ).toEqual({
      type: "readUsage",
      botId: "otto",
      period: "week",
      timeZone: NY,
      detail: true,
    });
    expect(() =>
      parseBridgeCommand({
        type: "readUsage",
        botId: null,
        period: "year",
        timeZone: NY,
        detail: false,
      }),
    ).toThrow("invalid period");
    expect(() =>
      parseBridgeCommand({
        type: "readUsage",
        botId: null,
        period: "week",
        timeZone: "Mars/Base",
        detail: false,
      }),
    ).toThrow("invalid time zone");
    const set = {
      op: "set",
      budget: { botId: "otto", routineId: null, period: "weekly", tokens: 5000, timeZone: NY },
    };
    expect(parseBridgeCommand({ type: "changeBudget", change: set })).toEqual({
      type: "changeBudget",
      change: {
        op: "set",
        budget: {
          botId: "otto",
          routineId: null,
          routineName: null,
          period: "weekly",
          tokens: 5000,
          timeZone: NY,
        },
      },
    });
    expect(() =>
      parseBridgeCommand({
        type: "changeBudget",
        change: { ...set, budget: { ...set.budget, tokens: 1.5 } },
      }),
    ).toThrow("invalid tokens");
    expect(() =>
      parseBridgeCommand({ type: "changeBudget", change: { op: "remove", id: "bot:../x" } }),
    ).toThrow("invalid budget id");
    expect(
      parseBridgeCommand({ type: "changeBudget", change: { op: "remove", id: "routine:job1" } }),
    ).toEqual({
      type: "changeBudget",
      change: { op: "remove", id: "routine:job1" },
    });
  });
});

describe("a limit window in the app's words", () => {
  it("F-235: a label that is wholly a length is the word for it; anything else is as given", () => {
    const named = (label: string) => limitName(label);
    for (const label of ["168h", "Week", "Weekly", "168H", " week "])
      expect(named(label)).toEqual({ title: "Weekly", word: "weekly" });
    for (const label of ["24h", "Day", "Daily"])
      expect(named(label)).toEqual({ title: "Daily", word: "daily" });
    for (const label of ["Month", "Monthly"])
      expect(named(label)).toEqual({ title: "Monthly", word: "monthly" });
    expect(named("5h")).toEqual({ title: "5-hour", word: "5-hour" });
    expect(named("72h")).toEqual({ title: "3-day", word: "3-day" });
    expect(named("36h")).toEqual({ title: "36-hour", word: "36-hour" });
    expect(named("30m")).toEqual({ title: "30-minute", word: "30-minute" });
    // Not wholly a length: as given, its capitals kept.
    expect(named("Opus")).toEqual({ title: "Opus", word: "Opus" });
    expect(named("Extra usage")).toEqual({ title: "Extra usage", word: "Extra usage" });
    expect(named("0h")).toEqual({ title: "0h", word: "0h" });
    expect(named("5h30m")).toEqual({ title: "5h30m", word: "5h30m" });
    // No name of its own: the stand-in, and no word in a sentence.
    expect(named("")).toEqual({ title: "Limit", word: null });
    expect(named("Limit")).toEqual({ title: "Limit", word: null });
  });
});
