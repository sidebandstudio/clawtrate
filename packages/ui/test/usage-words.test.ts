// The words the usage pages say (docs/design/controls.md, sections 16 and 17):
// each figure is the gateway's for the period, zone and scope it names, or it
// says what it is short of.

import type { Budget, BudgetCount, UsageFigure, UsageReport } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { clock } from "../src/bots/words.ts";
import {
  NO_LIMITS,
  noLimitsLine,
  quietAgents,
  barText,
  botBars,
  botsLeftOut,
  budgetFailure,
  budgetInput,
  CONTEXT_HINT,
  contextValue,
  budgetLine,
  budgetMeterLine,
  costHint,
  costValue,
  deviceTimeZone,
  figureLine,
  limitNoteWords,
  limitWords,
  meterTone,
  moreTasks,
  noPlanLimits,
  planCard,
  resetWhen,
  reachedLine,
  reportFits,
  sourceBars,
  sourcesNote,
  stillClosed,
  warnedLine,
} from "../src/usage/words.ts";

const NY = "America/New_York";
const routine: Budget = {
  id: "routine:job1",
  botId: "otto",
  routineId: "job1",
  routineName: "Weekly cleanup",
  period: "daily",
  tokens: 1_000,
  timeZone: NY,
  setAt: 0,
};
const count = (change: Partial<BudgetCount>): BudgetCount => ({
  budgetId: routine.id,
  range: { startDate: "2026-11-19", endDate: "2026-11-19", timeZone: NY },
  used: 200,
  asOf: 0,
  counting: false,
  partial: false,
  error: null,
  ...change,
});

describe("a budget's count", () => {
  it("F-234: a count read from a capped list says it is partial", () => {
    expect(budgetLine(routine, count({ partial: true }))).toMatch(/, partial$/);
    // A routine that can't be counted apart any more: no number, said as unavailable.
    expect(
      budgetLine(
        routine,
        count({ used: null, error: "Usage for this routine can't be counted separately." }),
      ),
    ).toBe("1,000 tokens today, count unavailable");
    expect(budgetLine(routine, count({}))).not.toMatch(/partial/);
  });
});

const figure = (change: Partial<UsageFigure>): UsageFigure => ({
  tokens: { input: 1_080, output: 720, cacheRead: 0, cacheWrite: 0, total: 1_800 },
  cost: { status: "estimate", usd: 0 },
  asOf: Date.UTC(2026, 10, 19, 15, 7),
  counting: false,
  ...change,
});

describe("a cost the gateway's answer didn't give", () => {
  it("F-232: is unavailable, said as the answer's gap, not as a missing price", () => {
    expect(costValue({ status: "unavailable", unpriced: 0 })).toBe("Unavailable");
    expect(costHint({ status: "unavailable", unpriced: 0 }, null)).toBe(
      "Cost unavailable: the gateway's answer gave no cost, at a time the gateway didn't give.",
    );
  });
});

describe("a figure the gateway is still counting", () => {
  it("F-232: says so wherever it appears: the row, the cost and the budget's count", () => {
    const cold = figure({ counting: true });
    expect(figureLine(cold)).toBe("1,800 tokens so far · about $0.00 so far, still being counted");
    expect(figureLine(figure({}))).toBe(
      `1,800 tokens · about $0.00, as of ${clock(Date.UTC(2026, 10, 19, 15, 7))}`,
    );
    expect(costValue(cold.cost, true)).toBe("About $0.00 so far");
    expect(costHint(cold.cost, cold.asOf, true)).toBeNull();
    expect(costHint({ status: "partial", usd: 1, unpriced: 2 }, cold.asOf, true)).toBe(
      "Partial: 2 usage records have no price configured.",
    );
    expect(budgetLine(routine, count({ counting: true }))).toMatch(/ so far$/);
    // A recount that failed keeps the earlier count's state, and says it failed.
    expect(budgetLine(routine, count({ counting: true, error: "read timed out" }))).toBe(
      "200 of 1,000 tokens today so far, refresh failed",
    );
    expect(warnedLine("Otto", routine, { ...count({ counting: true }), used: 900 }, 90)).toMatch(
      / so far\.$/,
    );
  });
});

describe("every bot's bars", () => {
  it("F-237: a bot whose read failed is Unavailable on its own bar, never a zero", () => {
    const report: UsageReport = {
      botId: null,
      period: "week",
      range: { startDate: "2026-11-16", endDate: "2026-11-19", timeZone: NY },
      figure: figure({}),
      bots: [
        { botId: "marlow", figure: figure({ counting: true }), error: null },
        { botId: "otto", figure: null, error: "usage.cost timed out after 60 seconds." },
      ],
      tasks: null,
      tasksOmitted: 0,
      tasksCapped: false,
      detailCounting: false,
      sources: null,
      detailError: null,
    };
    const bars = botBars(report, (id) => id[0]!.toUpperCase() + id.slice(1));
    // Each bar is told apart by its bot, even when two bots share a name.
    expect(botBars(report, () => "Helper").map((bar) => bar.id)).toEqual(["marlow", "otto"]);
    expect(bars.map((bar) => `${bar.name}: ${barText(bar)}`)).toEqual([
      "Marlow: 1,800 tokens so far, still being counted",
      "Otto: Unavailable",
    ]);
    // A settled bar names its own time: each bot's figure is read on its own.
    const settled = botBars(
      { ...report, bots: [{ botId: "pip", figure: figure({}), error: null }] },
      () => "Pip",
    )[0]!;
    expect(barText(settled)).toBe(`1,800 tokens, as of ${clock(Date.UTC(2026, 10, 19, 15, 7))}`);
  });

  it("F-237: the largest comes first and bots with nothing last, ties in the gateway's order", () => {
    const tokens = (total: number) => figure({ tokens: { ...figure({}).tokens, total } });
    const report: UsageReport = {
      botId: null,
      period: "week",
      range: { startDate: "2026-11-16", endDate: "2026-11-19", timeZone: NY },
      figure: figure({}),
      bots: [
        { botId: "zero", figure: tokens(0), error: null },
        { botId: "small", figure: tokens(10), error: null },
        { botId: "largest", figure: tokens(900), error: null },
        { botId: "unread", figure: null, error: "usage.cost timed out after 60 seconds." },
        { botId: "middle", figure: tokens(400), error: null },
        { botId: "tied", figure: tokens(10), error: null },
      ],
      tasks: null,
      tasksOmitted: 0,
      tasksCapped: false,
      detailCounting: false,
      sources: null,
      detailError: null,
    };
    expect(botBars(report, (id) => id).map((bar) => bar.id)).toEqual([
      "largest",
      "middle",
      "small",
      "tied",
      "zero",
      "unread",
    ]);
  });
});

describe("a budget's time zone", () => {
  const weekly: Budget = { ...routine, id: "bot:otto", routineId: null, period: "weekly" };

  it("F-234: the meter names the budget's zone only when it isn't this device's", () => {
    const here: Budget = { ...weekly, timeZone: deviceTimeZone() };
    expect(budgetMeterLine(here, count({}))).toBe("200 of 1,000 tokens this week");
    const elsewhere = deviceTimeZone() === "Asia/Tokyo" ? NY : "Asia/Tokyo";
    expect(budgetMeterLine({ ...weekly, timeZone: elsewhere }, count({}))).toBe(
      `200 of 1,000 tokens this week · ${elsewhere}`,
    );
  });

  it("F-234: after a failed recount the meter says when the count it kept is from", () => {
    const here: Budget = { ...weekly, timeZone: deviceTimeZone() };
    const at = Date.UTC(2026, 10, 19, 15, 7);
    expect(budgetMeterLine(here, count({ asOf: at, error: "read timed out" }))).toBe(
      `200 of 1,000 tokens this week, refresh failed, as of ${clock(at)}`,
    );
    // No count kept: nothing to date.
    expect(budgetMeterLine(here, count({ used: null, error: "read timed out" }))).toBe(
      "1,000 tokens this week, count unavailable",
    );
  });

  it("F-234: changing a budget keeps the time zone it was set in; a new one counts in this device's", () => {
    const tokyo: Budget = { ...weekly, timeZone: "Asia/Tokyo" };
    const target = { botId: "otto", routineId: null, routineName: null };
    expect(budgetInput(target, tokyo, "weekly", 5_000).timeZone).toBe("Asia/Tokyo");
    expect(budgetInput(target, null, "weekly", 5_000).timeZone).toBe(deviceTimeZone());
  });
});

describe("sources and tasks", () => {
  it("F-237: the rest of a total still being counted is not shown, and what is shown says it is partial", () => {
    const counting = { people: 700, routines: 0, bots: 200, unattributed: null, partial: true };
    expect(sourceBars(counting).map((bar) => bar.name)).toEqual([
      "Messages from people",
      "Routines",
      "Messages from other bots",
    ]);
    expect(sourcesNote(counting, true)).toMatch(/still counting.*rest of its total isn't shown/);
    expect(sourceBars({ ...counting, unattributed: 800, partial: false }).at(-1)).toEqual({
      id: "unattributed",
      name: "Not attributed",
      tokens: 800,
    });
  });

  it("F-237: a count of more tasks after the gateway's cap says it covers the tasks listed", () => {
    expect(moreTasks(2, false)).toBe("2 more tasks");
    expect(moreTasks(192, true)).toBe("192 more tasks of the 200 listed");
  });

  it("F-237: bots the roster's bound left out are counted, so the page can say so", () => {
    expect(botsLeftOut(["bots[8<]", "tasksByBot.otto[3<]"])).toBe(8);
    expect(botsLeftOut(["bots[3].name"])).toBe(0);
    expect(botsLeftOut(undefined)).toBe(0);
  });
});

describe("a report kept while another is read", () => {
  it("F-237: is shown only for the same bot and the same days, so no other period's figures stand in", () => {
    const week = { startDate: "2026-11-16", endDate: "2026-11-19", timeZone: NY };
    const report = { botId: "otto", period: "week", range: week } as UsageReport;
    expect(reportFits(report, "otto", "week", week)).toBe(true);
    // Today, after This week: another period.
    expect(reportFits(report, "otto", "today", { ...week, startDate: "2026-11-19" })).toBe(false);
    // On a Monday the week is today, the same day: still another period, said as its own.
    const monday = { startDate: "2026-11-16", endDate: "2026-11-16", timeZone: NY };
    expect(reportFits({ ...report, range: monday }, "otto", "today", monday)).toBe(false);
    // The same period after the date's rollover: other days.
    expect(reportFits(report, "otto", "week", { ...week, endDate: "2026-11-20" })).toBe(false);
    // Another bot, or every bot.
    expect(reportFits(report, "pip", "week", week)).toBe(false);
    expect(reportFits(report, null, "week", week)).toBe(false);
    expect(reportFits(report, "otto", "week", { ...week, timeZone: "Asia/Tokyo" })).toBe(false);
  });
});

describe("the open task's context", () => {
  it("F-233: is the latest prompt the gateway reported against the model's window, with no output in it", () => {
    expect(contextValue({ used: 120, window: 128_000, fresh: true })).toBe(
      "120 tokens in the latest prompt, of the model's 128,000",
    );
    expect(contextValue({ used: 120, window: 128_000, fresh: false })).toMatch(/^about 120 /);
    expect(CONTEXT_HINT).toMatch(/output isn't part of it/);
    expect(CONTEXT_HINT).not.toMatch(/counts input, output/);
    expect(CONTEXT_HINT).toMatch(/Breakdown unavailable/);
  });
});

describe("a budget reached", () => {
  it("S17 says runs continue when the warning appears, and its meter is a warning's, not a stop's", () => {
    const weekly: Budget = { ...routine, id: "bot:otto", routineId: null, period: "weekly" };
    expect(reachedLine("Otto", weekly)).toBe(
      "Otto has reached its weekly warning budget. Runs continue when this warning appears: nothing stops Otto, here or in other apps, channels or routines.",
    );
    expect(meterTone(799, 1_000)).toBeUndefined();
    expect(meterTone(800, 1_000)).toBe("warn");
    expect(meterTone(1_000, 1_000)).toBe("warn");
    expect(meterTone(2_400, 1_000)).toBe("warn");
  });
});

describe("a closed provider note", () => {
  it("F-236: stays closed only while its window is reported at the figure it was closed at", () => {
    const closedAt91 = new Map([["openai:Weekly", 91]]);
    // Still 91: still closed, the same map.
    const same = stillClosed(closedAt91, new Map([["openai:Weekly", 91]]));
    expect(same).toBe(closedAt91);
    // 92: it comes back, and is not kept closed for 91.
    const at92 = stillClosed(closedAt91, new Map([["openai:Weekly", 92]]));
    expect([...at92]).toEqual([]);
    // Back to 91 afterwards: still shown, since nothing was kept.
    expect([...stillClosed(at92, new Map([["openai:Weekly", 91]]))]).toEqual([]);
    // A window no longer reported is forgotten.
    expect([...stillClosed(closedAt91, new Map())]).toEqual([]);
  });
});

describe("a budget change that failed", () => {
  it("F-234: one whose answer was lost says it couldn't be confirmed, never that it wasn't saved", () => {
    expect(
      budgetFailure(
        "set",
        "The change couldn't be confirmed: Connection lost. The gateway doesn't hold it now; what it holds is shown.",
      ),
    ).toMatch(/^The change couldn't be confirmed/);
    expect(budgetFailure("remove", "Not connected.")).toBe(
      "Couldn't remove the budget: Not connected.",
    );
  });
});

describe("counts on screen", () => {
  it("S19 are full numbers, never shortened", () => {
    const weekly: Budget = { ...routine, id: "bot:otto", routineId: null, tokens: 2_500_000 };
    expect(budgetLine(weekly, count({ used: 1_640_000 }))).toBe(
      "1,640,000 of 2,500,000 tokens today",
    );
    expect(budgetLine(weekly, null)).toBe("2,500,000 tokens today, not counted yet");
    expect(warnedLine("Otto", weekly, { ...count({}), used: 2_050_000 }, 82)).toBe(
      "Otto has used 82% of its daily budget: 2,050,000 of 2,500,000 tokens.",
    );
    expect(barText({ id: "otto", name: "Otto", tokens: 41_200 })).toBe("41,200 tokens");
  });
});

describe("a provider's limit, in the app's words", () => {
  const at = "as of 3:48 PM";
  it("F-236: the note above the composer says its weekly, Opus or plain limit, never the gateway's label", () => {
    expect(limitNoteWords("OpenAI", { label: "168h", usedPercent: 92 }, at, "Dec 9")).toBe(
      "OpenAI reports 92% of its weekly limit used, as of 3:48 PM. It doesn't say which of your OpenAI accounts.",
    );
    expect(limitNoteWords("OpenAI", { label: "168h", usedPercent: 100 }, at, "Dec 9")).toBe(
      "OpenAI reports its weekly limit reached, as of 3:48 PM. It resets Dec 9.",
    );
    expect(limitNoteWords("Claude", { label: "Opus", usedPercent: 91 }, at, null)).toBe(
      "Claude reports 91% of its Opus limit used, as of 3:48 PM. It doesn't say which of your Claude accounts.",
    );
    expect(limitNoteWords("OpenAI", { label: "Limit", usedPercent: 92 }, at, null)).toBe(
      "OpenAI reports 92% of its limit used, as of 3:48 PM. It doesn't say which of your OpenAI accounts.",
    );
  });

  it("#6734: the note leaves out a reading's time that isn't known", () => {
    expect(limitNoteWords("Codex", { label: "5-hour", usedPercent: 100 }, null, "Dec 9")).toBe(
      "Codex reports its 5-hour limit reached. It resets Dec 9.",
    );
    expect(limitNoteWords("Codex", { label: "5-hour", usedPercent: 92 }, null, null, true)).toBe(
      "Codex reports 92% of its 5-hour limit used.",
    );
  });

  it("F-235: the Usage page's heading and spoken line name the window in the app's words", () => {
    const week = limitWords("OpenAI", { label: "168h", usedPercent: 92, resetAt: null }, null, 0);
    expect(week.heading).toBe("OpenAI · Weekly");
    expect(
      limitWords("Claude", { label: "5h", usedPercent: 40, resetAt: null }, null, 0).heading,
    ).toBe("Claude · 5-hour");
    expect(
      limitWords("Claude", { label: "Opus", usedPercent: 40, resetAt: null }, null, 0).heading,
    ).toBe("Claude · Opus");
    expect(week.spoken).toBe("OpenAI's weekly limit: 92% used");
  });
});

describe("an agent that never reports its limits", () => {
  it("has one line naming them, and is OpenCode, Kiro, GitHub Copilot, pi and Antigravity", () => {
    expect(NO_LIMITS).toEqual(["opencode", "kiro", "copilot", "pi", "antigravity"]);
    expect(noLimitsLine(["opencode"])).toBe("OpenCode doesn't report its limits.");
    expect(noLimitsLine(["opencode", "kiro"])).toBe("OpenCode and Kiro don't report their limits.");
    expect(noLimitsLine(["opencode", "kiro", "newer"])).toBe(
      "OpenCode, Kiro and newer don't report their limits.",
    );
    expect(noLimitsLine(["copilot"])).toBe("GitHub Copilot doesn't report its limits.");
    expect(noLimitsLine(["pi"])).toBe("pi doesn't report its limits.");
    expect(noLimitsLine(["antigravity"])).toBe("Antigravity doesn't report its limits.");
  });

  it("names one only once it is installed on the engine's computer", () => {
    const providers = [{ provider: "codex" }, { provider: "opencode" }];
    const row = (state: string) => [{ agent: "opencode" as const, state } as never];
    for (const state of ["ready", "unknown", "not-signed-in"])
      expect(quietAgents(providers, row(state)), state).toEqual(["opencode"]);
    for (const state of ["not-found", "looking", "unchecked"])
      expect(quietAgents(providers, row(state)), state).toEqual([]);
    expect(quietAgents(providers, [])).toEqual([]);
    // Codex reports its limits: never named, whatever its row says.
    expect(quietAgents(providers, [{ agent: "codex", state: "ready" }])).toEqual([]);
    // Kiro installed beside OpenCode: both named, in Usage's order.
    const both = [...providers, { provider: "kiro" }];
    const ready = [
      { agent: "opencode", state: "ready" },
      { agent: "kiro", state: "ready" },
    ] as never;
    expect(quietAgents(both, ready)).toEqual(["opencode", "kiro"]);
  });
});

describe("a plan's card", () => {
  const now = new Date(2026, 11, 19, 9, 0).getTime();
  const hour = 3_600_000;

  it("#3706: a window that resets within a day says the time, a later one the date", () => {
    expect(resetWhen(now + 2 * hour, now)).toBe(`today at ${clock(now + 2 * hour)}`);
    expect(resetWhen(now + 20 * hour, now)).toBe(`tomorrow at ${clock(now + 20 * hour)}`);
    expect(resetWhen(now + 3 * 24 * hour, now)).toBe("Dec 22");
  });

  it("#3706: leads with the share of the window with the least left, then its reset and the others'", () => {
    const card = planCard(
      "Your Claude plan",
      [
        { label: "Weekly", usedPercent: 18.4, resetAt: now + 4 * 24 * hour },
        { label: "5-hour", usedPercent: 42, resetAt: now + 2 * hour },
        // Its reset has passed: what it says was used is no longer so.
        { label: "Opus", usedPercent: 99, resetAt: now - hour },
      ],
      now,
    );
    expect(card).toEqual({
      percent: "42%",
      line: `Resets today at ${clock(now + 2 * hour)} · weekly limit 18% used`,
      width: 42,
      tone: undefined,
      summary: `42% used · resets today at ${clock(now + 2 * hour)} · weekly limit 18% used`,
      spoken: `Your Claude plan: 42% used, resets today at ${clock(now + 2 * hour)}, weekly limit 18% used.`,
    });
    expect(planCard("Your Claude plan", [], now)).toBeNull();
    expect(noPlanLimits("claude")).toBe("Claude hasn't shared this plan's limits yet.");
    expect(noPlanLimits("codex")).toBe("ChatGPT hasn't shared this plan's limits yet.");
  });
});
