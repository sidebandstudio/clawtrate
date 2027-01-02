// What Usage says of a bot's weekly limit in tokens (#4659): the number typed, the states and the
// words. The browser tests press the dialog (visual/settings-page-usage-limit.visual.spec.ts).
import type { BotWeek, UsageHistory, UsageHistoryRow, WeekLimit } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  lastWeek,
  lastWeekWords,
  limitEnds,
  limitNow,
  limitReadout,
  limitRow,
  limitSaved,
  pausedNow,
  refusalOver,
  tokensTyped,
  uncountedWords,
  weekRow,
} from "../src/usage/week-limit-words.ts";

/** Monday to Monday, on this device's clock. */
const FROM = new Date(2026, 10, 16).getTime();
const NEXT = new Date(2026, 10, 23).getTime();
const week = (more: Partial<BotWeek> = {}): BotWeek => ({
  limit: null,
  used: 1_640_000,
  reached: false,
  counted: 12,
  unreported: 0,
  partly: 0,
  going: 0,
  from: FROM,
  resetsAt: NEXT,
  countedFrom: null,
  reports: true,
  ...more,
});
const limit = (tokens: number, more: Partial<WeekLimit> = {}): WeekLimit => ({
  tokens,
  pause: true,
  held: true,
  ...more,
});

describe("#4659: a weekly limit's words", () => {
  it("#4659: a typed number is a whole one the engine takes, with its commas or none", () => {
    expect(tokensTyped("5000000")).toBe(5_000_000);
    expect(tokensTyped(" 5,000,000 ")).toBe(5_000_000);
    expect(tokensTyped("1000")).toBe(1000);
    expect(tokensTyped("1,000,000,000,000")).toBe(1_000_000_000_000);
    for (const refused of ["", "999", "1000000000001", "1.5", "-5000", "5k", "1,00", "5 000"])
      expect(tokensTyped(refused), refused).toBeNull();
  });

  it("#9408: a digit added to a grouped number, or taken from it, gives the number it shows", () => {
    expect(tokensTyped("5,000,0000")).toBe(50_000_000);
    expect(tokensTyped("5,000,00")).toBe(500_000);
    expect(tokensTyped("50,000,000")).toBe(50_000_000);
    expect(tokensTyped(",000")).toBeNull();
  });

  it("#4659: a one-week limit is over when the engine's week turns, or this clock without it", () => {
    const once = { weekLimit: limit(4000, { until: NEXT }) };
    expect(limitNow(once, week(), NEXT + 1)).toBe(once.weekLimit);
    expect(limitNow(once, week({ from: NEXT }), NEXT - 1)).toBeNull();
    expect(limitNow(once, null, NEXT - 1)).toBe(once.weekLimit);
    expect(limitNow(once, null, NEXT)).toBeNull();
    expect(limitNow({ weekLimit: limit(4000) }, null, NEXT)).not.toBeNull();
    expect(limitNow({}, null, NEXT)).toBeNull();
  });

  it("#4659: new work is paused only at a limit that pauses and holds, and by what was read", () => {
    expect(pausedNow(limit(1_640_000), week())).toBe(true);
    expect(pausedNow(limit(1_640_001), week())).toBe(false);
    expect(pausedNow(limit(1000, { pause: false }), week())).toBe(false);
    expect(pausedNow(limit(1000, { held: false }), week())).toBe(false);
    expect(pausedNow(limit(1000), null)).toBe(false);
    expect(pausedNow(null, week())).toBe(false);
  });

  it("#4659: a bot's row says its state, then what it used of how many and what happens there", () => {
    const row = (at: WeekLimit | null, of: BotWeek | null = week()) => {
      const { title, line } = limitRow("Otto", at, of);
      return [title, line];
    };
    expect(row(null)).toEqual([
      "No weekly limit",
      "Choose how many tokens Otto can use in a week across all its subscriptions.",
    ]);
    expect(row(limit(4_000_000))).toEqual([
      "Weekly limit",
      "1.64M of 4M tokens across all its subscriptions · Pause new work",
    ]);
    expect(row(limit(4_000_000, { until: NEXT }))[0]).toBe("This week only");
    expect(row(limit(1_500_000))).toEqual([
      "New work paused",
      "1.64M of 1.5M tokens across all its subscriptions · Pause new work",
    ]);
    expect(row(limit(1_500_000, { pause: false }))).toEqual([
      "Limit reached",
      "1.64M of 1.5M tokens across all its subscriptions · Warn only",
    ]);
    // Not read yet: nothing it used is made up.
    expect(row(limit(4_000_000), null)).toEqual([
      "Weekly limit",
      "Up to 4M tokens across all its subscriptions · Pause new work",
    ]);
  });

  it('#4659: a run that wasn\'t counted makes what was used "At least", and says how many', () => {
    expect(uncountedWords(week())).toBeNull();
    expect(uncountedWords(week({ unreported: 1 }))).toBe("1 run wasn't counted");
    expect(uncountedWords(week({ unreported: 1, partly: 1 }))).toBe("2 runs weren't fully counted");
    const missed = week({ unreported: 2 });
    expect(limitRow("Otto", limit(4_000_000), missed).line).toMatch(
      /^At least 1\.64M of 4M tokens/,
    );
    expect(weekRow(missed).value).toBe("At least 1,640,000 tokens");
    expect(weekRow(missed).line).toContain("2 runs weren't counted");
    const read = limitReadout("Otto", 4_000_000, true, missed);
    expect(read.used).toBe("At least 1.64M used");
    expect(read.state).toBe("At most 2,360,000 tokens left this week. 2 runs weren't counted.");
  });

  it("#4659: the dialog says what is left, or that new work pauses at once", () => {
    expect(limitReadout("Otto", 4_000_000, true, week())).toMatchObject({
      state: "2,360,000 tokens left this week.",
      now: false,
    });
    expect(limitReadout("Otto", 1_640_000, true, week())).toMatchObject({
      state: "New work will pause immediately.",
      now: true,
    });
    // The limit it has, unchanged: it is paused, not about to be.
    expect(limitReadout("Otto", 1_640_000, true, week(), true)).toMatchObject({
      state: "New work is paused.",
      now: true,
    });
    expect(limitReadout("Otto", 1000, false, week())).toMatchObject({
      state: "Otto has already used this many this week.",
      now: false,
    });
    expect(limitReadout("Otto", 1000, true, null)).toMatchObject({ used: null, state: null });
  });

  it("#4659: it says when it starts again, what it replaces and what still finishes", () => {
    const finish = "Runs that have already started, or are waiting, still finish.";
    expect(limitEnds(false, null, week())).toMatch(/^Resets Mon, Nov 23, 12:00\sAM\. Runs/);
    expect(limitEnds(true, limit(4000), week())).toContain("This replaces its weekly limit.");
    expect(limitEnds(true, limit(4000, { until: NEXT }), week())).not.toContain("replaces");
    expect(limitEnds(true, null, null)).toBe(finish);
  });

  it("#4659: the notice says what the change did", () => {
    expect(limitSaved("Otto", null, week())).toBe("Otto's limit removed");
    expect(limitSaved("Otto", limit(4_000_000), week())).toBe("Otto · Weekly limit saved");
    expect(limitSaved("Otto", limit(4_000_000, { until: NEXT }), week())).toBe(
      "Otto · Limited for this week",
    );
    expect(limitSaved("Otto", limit(1000), week())).toBe("Otto · New work paused");
  });
});

describe("#4659: a message refused at the limit", () => {
  const at = { botId: "otto", botName: "Otto", tokens: 5000, resetsAt: NEXT, mayChange: true };
  const limit: WeekLimit = { tokens: 5000, pause: true, held: true };
  const first = JSON.stringify(limit);
  it("#4659: stands while the limit does, and is over once it is raised, removed, only warns, or the week turned", () => {
    expect(refusalOver(at, limit, first, FROM)).toBe(false);
    expect(refusalOver(at, limit, first, NEXT)).toBe(true);
    expect(refusalOver(at, null, first, FROM)).toBe(true);
    expect(refusalOver(at, { ...limit, tokens: 6000 }, first, FROM)).toBe(true);
    expect(refusalOver(at, { ...limit, pause: false }, first, FROM)).toBe(true);
    expect(refusalOver(at, { ...limit, held: false }, first, FROM)).toBe(true);
  });

  it("#4659: a lower limit, or only its duration changed, still refuses it", () => {
    expect(refusalOver(at, { ...limit, tokens: 4000 }, first, FROM)).toBe(false);
    expect(refusalOver(at, { ...limit, until: NEXT }, first, FROM)).toBe(false);
  });

  it("#4659: a list still behind the refusal, or that doesn't say the limit, doesn't end it", () => {
    expect(refusalOver(at, null, JSON.stringify(null), FROM)).toBe(false);
    expect(refusalOver(at, limit, JSON.stringify(null), FROM)).toBe(false);
    expect(refusalOver(at, undefined, undefined, FROM)).toBe(false);
  });
});

describe("#4659: what a bot used last week", () => {
  const day = (back: number) => new Date(2026, 10, 16 - back).getTime();
  const starts = Array.from({ length: 31 }, (_, at) => day(29 - at));
  const row = (bucket: number, more: Partial<UsageHistoryRow> = {}): UsageHistoryRow => ({
    bucket,
    botId: "otto",
    agent: "codex",
    account: "codex:codex",
    model: null,
    runs: 1,
    counted: 1,
    partly: 0,
    unreported: 0,
    tokens: { read: 100, reread: 20, written: 3 },
    ...more,
  });
  const history = (rows: UsageHistoryRow[], countedFrom: number | null = null): UsageHistory => ({
    range: "30d",
    starts,
    countedFrom,
    rows,
  });

  it("#4659: it adds up the seven days before this week for that bot alone", () => {
    const rows = [row(21), row(22), row(28), row(29), row(25, { botId: "pip" })];
    expect(lastWeek(history(rows), "otto", week())).toEqual({ tokens: 246, atLeast: false });
    expect(lastWeekWords({ tokens: 2_460_000, atLeast: false })).toBe("Used last week: 2,460,000");
  });

  it('#4659: a run in it that wasn\'t counted makes it "at least"', () => {
    const last = lastWeek(history([row(22), row(23, { unreported: 1 })]), "otto", week())!;
    expect(lastWeekWords(last)).toBe("Used last week: at least 246");
  });

  it("#4659: it is not said where the record doesn't have that whole week", () => {
    expect(lastWeek(null, "otto", week())).toBeNull();
    expect(lastWeek(history([]), "otto", null)).toBeNull();
    // Counting began inside it.
    expect(lastWeek(history([], day(6)), "otto", week())).toBeNull();
    expect(lastWeek(history([], day(7)), "otto", week())).not.toBeNull();
    // The engine's Monday starts at another hour than this device's.
    expect(lastWeek(history([]), "otto", week({ from: FROM + 3_600_000 }))).toBeNull();
  });
});
