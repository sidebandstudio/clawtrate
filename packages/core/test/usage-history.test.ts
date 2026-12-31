// The Usage page's view of what an engine's runs used: figures, lines and bots that agree, and
// what isn't known left unknown.
import { describe, expect, it } from "vitest";
import {
  DELETED_BOTS,
  UNKNOWN_ACCOUNT,
  usageView,
  type UsageHistory,
  type UsageHistoryRow,
} from "../src/index.ts";

const DAY = 24 * 60 * 60 * 1000;

const row = (bucket: number, over: Partial<UsageHistoryRow>): UsageHistoryRow => ({
  bucket,
  botId: "ada",
  agent: "codex",
  account: "codex:codex",
  model: "gpt-5",
  runs: 1,
  counted: 1,
  partly: 0,
  unreported: 0,
  tokens: { read: 10, reread: 100, written: 1 },
  ...over,
});

/** Seven days from day 0, counted from the start of the third. */
const history = (rows: UsageHistoryRow[], countedFrom: number | null = 2 * DAY): UsageHistory => ({
  range: "7d",
  starts: Array.from({ length: 8 }, (_, index) => index * DAY),
  countedFrom,
  rows,
});

const ROWS = [
  row(6, {}),
  row(6, { botId: "bo", agent: "claude", account: "claude:claude", model: null }),
  row(5, { botId: null, unreported: 2, runs: 3 }),
  row(4, { account: null }),
  row(3, { account: "codex:work", accountName: "Work", partly: 1 }),
];

describe("the Usage page's view of what runs used", () => {
  it("#8279: a bot named Deleted Bots has its own line and trend apart from purged bots", () => {
    const live = "deleted-bots";
    const used = history([row(5, { botId: live }), row(6, { botId: null })]);
    const input = { measure: "total", grouping: "bot", accounts: null } as const;
    const view = usageView(used, input);
    expect(view.bots.map((line) => line.key)).toEqual([live, DELETED_BOTS]);
    expect(view.lines).toEqual(view.bots);
    expect(usageView(used, { ...input, bot: live }).lines[0]?.values.slice(-2)).toEqual([111, 0]);
    expect(usageView(used, { ...input, bot: DELETED_BOTS }).lines[0]?.values.slice(-2)).toEqual([
      0, 111,
    ]);
  });

  it("#4655: days before counting began are unknown, not 0", () => {
    const view = usageView(history([row(6, {})]), {
      measure: "total",
      grouping: "account",
      accounts: null,
    });
    expect(view.every).toBe("day");
    expect(view.known).toEqual([false, false, true, true, true, true, true]);
    expect(view.lines[0]?.values).toEqual([null, null, 0, 0, 0, 0, 111]);
    expect(
      usageView(history([], null), { measure: "total", grouping: "bot", accounts: null }).known,
    ).toEqual(Array(7).fill(true));
  });

  it("#4655: days the engine left out of an answer too large are unknown, never low", () => {
    const view = usageView(
      { ...history([row(6, {}), row(5, {})], null), cut: 5 * DAY },
      { measure: "total", grouping: "account", accounts: null },
    );
    expect(view.more).toBe(true);
    expect(view.known).toEqual([false, false, false, false, false, true, true]);
    expect(view.lines[0]?.values).toEqual([null, null, null, null, null, 111, 111]);
  });

  it("#4655: the figures, the lines and the bots agree, each kind of token counted once", () => {
    const view = usageView(history(ROWS), {
      measure: "total",
      grouping: "account",
      accounts: null,
    });
    expect(view.totals).toEqual({
      input: 50,
      cached: 500,
      output: 5,
      total: 555,
      runs: 7,
      unreported: 2,
      partly: 1,
    });
    const sum = (lines: { total: number }[]) => lines.reduce((all, line) => all + line.total, 0);
    expect(sum(view.lines)).toBe(555);
    expect(sum(view.bots)).toBe(555);
    expect(view.lines.map((line) => [line.key, line.total, line.name])).toEqual([
      ["codex:codex", 222, undefined],
      ["claude:claude", 111, undefined],
      [UNKNOWN_ACCOUNT, 111, undefined],
      ["codex:work", 111, "Work"],
    ]);
    expect(view.bots.map((line) => [line.key, line.total])).toEqual([
      ["ada", 333],
      ["bo", 111],
      [DELETED_BOTS, 111],
    ]);
    expect(view.byModel).toContainEqual({
      agent: "claude",
      model: null,
      tokens: { input: 10, cached: 100, output: 1, total: 111 },
    });
  });

  it("#4655: each model's totals say what its programs costed themselves, so only the rest is priced", () => {
    const costed = { usd: 0.5, tokens: { read: 10, reread: 100, written: 1 } };
    const view = usageView(
      history([
        row(6, { model: "opus", agent: "claude", costed }),
        row(5, { model: "opus", agent: "claude" }),
      ]),
      { measure: "total", grouping: "account", accounts: null },
    );
    expect(view.byModel).toEqual([
      {
        agent: "claude",
        model: "opus",
        tokens: { input: 20, cached: 200, output: 2, total: 222 },
        costed: { usd: 0.5, tokens: { input: 10, cached: 100, output: 1, total: 111 } },
      },
    ]);
    expect(
      usageView(history([row(6, {})]), { measure: "total", grouping: "account", accounts: null })
        .byModel[0],
    ).not.toHaveProperty("costed");
  });

  it("#6504: runs that gave a cost and no tokens are counted apart in the totals, for the runs shown", () => {
    const used = history([
      row(6, { counted: 3, runs: 3, costOnly: 2 }),
      row(5, { botId: "bo", costOnly: 1, tokens: { read: 0, reread: 0, written: 0 } }),
      row(4, { botId: "cy" }),
    ]);
    const totals = (bot?: string) =>
      usageView(used, {
        measure: "total",
        grouping: "bot",
        accounts: null,
        ...(bot !== undefined && { bot }),
      }).totals;
    expect(totals()).toMatchObject({ runs: 5, costOnly: 3, total: 222 });
    expect(totals("bo")).toMatchObject({ runs: 1, costOnly: 1, unreported: 0, total: 0 });
    expect(totals("cy")).not.toHaveProperty("costOnly");
  });

  it("#4655: chosen accounts, by bot, in one measure, and one bot's own trend", () => {
    const byBot = usageView(history(ROWS), {
      measure: "cached",
      grouping: "bot",
      accounts: ["codex:codex"],
    });
    expect(byBot.lines.map((line) => [line.key, line.total])).toEqual([
      ["ada", 100],
      [DELETED_BOTS, 100],
    ]);
    expect(byBot.totals.total).toBe(222);
    // Every account with use stays choosable, whichever are shown.
    expect(byBot.accounts.map((each) => each.key)).toEqual([
      "codex:codex",
      "claude:claude",
      UNKNOWN_ACCOUNT,
      "codex:work",
    ]);
    const one = usageView(history(ROWS), {
      measure: "total",
      grouping: "bot",
      accounts: null,
      bot: "ada",
    });
    // A bot's own trend is by account, and its figures are its own.
    expect(one.lines.map((line) => line.key)).toEqual([
      "codex:codex",
      UNKNOWN_ACCOUNT,
      "codex:work",
    ]);
    expect(one.totals.total).toBe(333);
  });
});
