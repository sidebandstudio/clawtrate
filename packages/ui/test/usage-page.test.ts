// The Usage page's numbers, prices and chart geometry (#4655).
import {
  firstChoice,
  pictureWithChoice,
  type AvatarColor,
  type GatewayAccount,
  type UsageHistory,
  type UsageHistoryRow,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { roleRefusal } from "../../engine/src/devices/roles.ts";
import { ENGINE_NOT_AVAILABLE } from "../src/NotAvailable.tsx";
import { Report, Status } from "../src/settings/UsagePage.tsx";
import {
  bucketName,
  chartReading,
  accountNamer,
  botNamer,
  costOnlyLine,
  costNote,
  unread,
  USAGE_REFUSED,
  countedFromLine,
  drawnLines,
  idleBotMissing,
  limitColumns,
  linePath,
  money,
  OTHERS,
  ownTone,
  scaleTop,
  shortCount,
  TONES,
  tonesOf,
  untilReset,
  usageReport,
  valueText,
  windowTitle,
  type ChartLine,
  type UsageReportInput,
} from "../src/settings/usage-chart.ts";
import { providerName, providerPlan } from "../src/bots/runs-on-words.ts";
import { apiEquivalent, priceOf, PRICE_SOURCES, PRICES } from "../src/usage/prices.ts";

const tokens = (input: number, cached: number, output: number) => ({
  input,
  cached,
  output,
  total: input + cached + output,
});

/** A real 2×2 PNG, for a creature's choice to be written into. */
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC";

describe("#4655: API prices", () => {
  it("#4655: a model's price is found by its API id, whatever its case or release date", () => {
    expect(priceOf("claude", "claude-opus-5-5")).toEqual({ input: 4, cached: 0.2, output: 20 });
    expect(priceOf("claude", "claude-sonnet-5-6")).toEqual({ input: 2, cached: 0.1, output: 10 });
    expect(priceOf("claude", "Claude-Sonnet-4-5-20250929")).toEqual(
      PRICES.claude["claude-sonnet-4-5"],
    );
    expect(priceOf("codex", "gpt-6.2-sol")).toEqual({ input: 2, cached: 0.1, output: 10 });
  });

  it("#4655: no price for an agent's default, an alias, a larger context or another agent", () => {
    expect(priceOf("codex", null)).toBeNull();
    expect(priceOf("claude", "sonnet")).toBeNull();
    expect(priceOf("claude", "claude-sonnet-5-6[1m]")).toBeNull();
    expect(priceOf("claude", "claude-haiku-5-5")).toBeNull();
    expect(priceOf("opencode", "gpt-6.2-sol")).toBeNull();
  });

  it("#4655: every price names its source page and the day it was read", () => {
    for (const source of Object.values(PRICE_SOURCES)) {
      expect(source.url).toMatch(/^https:\/\//);
      expect(source.read).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("#4655: the API equivalent says how much of the use the prices cover", () => {
    const result = apiEquivalent([
      { agent: "codex", model: "gpt-6.2-sol", tokens: tokens(1_000_000, 2_000_000, 100_000) },
      { agent: "codex", model: null, tokens: tokens(700_000, 200_000, 0) },
    ]);
    // 1M × $2 + 2M × $0.10 + 0.1M × $10 = $3.20, on 3.1M of 4M tokens.
    expect(result?.usd).toBeCloseTo(3.2, 6);
    expect(result?.covered).toBeCloseTo(3.1 / 4, 6);
    expect(apiEquivalent([{ agent: "codex", model: null, tokens: tokens(5, 5, 5) }])).toBeNull();
  });

  it("#5276: under the API equivalent it says that it isn't a bill, before what the prices cover", () => {
    expect(costNote(0.931)).toBe("Not a bill · Prices cover 93% of tokens");
    expect(costNote(0.001)).toBe("Not a bill · Prices cover 1% of tokens");
    expect(costNote(1)).toBe("Not a bill");
    expect(costNote(0)).toBe("Not a bill · Prices cover 0% of tokens");
  });

  it("#4655: a cost the program reported is used as it is, and only the rest is priced", () => {
    const result = apiEquivalent([
      {
        agent: "claude",
        model: "claude-sonnet-5-6",
        tokens: tokens(3_000_000, 0, 0),
        costed: { usd: 7, tokens: tokens(1_000_000, 0, 0) },
      },
      // No published price: what its program reported still counts, and covers those tokens.
      {
        agent: "claude",
        model: "claude-haiku-5-5",
        tokens: tokens(1_000_000, 0, 0),
        costed: { usd: 1, tokens: tokens(1_000_000, 0, 0) },
      },
    ]);
    // $7 as reported, 2M × $2 at the published price, and $1 as reported.
    expect(result).toEqual({ usd: 12, covered: 1 });
  });
});

const row = (more: Partial<UsageHistoryRow>): UsageHistoryRow => ({
  bucket: 0,
  botId: "a",
  agent: "codex",
  account: "codex:codex",
  model: "gpt-6.2-sol",
  runs: 1,
  counted: 1,
  partly: 0,
  unreported: 0,
  tokens: { read: 1_000_000, reread: 0, written: 0 },
  ...more,
});
const silent = { counted: 0, unreported: 1, tokens: { read: 0, reread: 0, written: 0 } };
const history = (rows: UsageHistoryRow[], more: Partial<UsageHistory> = {}): UsageHistory => ({
  range: "7d",
  starts: [0, 1000, 2000, 3000],
  countedFrom: null,
  rows,
  ...more,
});
const all = { figure: "total", grouping: "account", accounts: null } as const;

it("#8279: the shared chart names removed providers and deleted bots and speaks gaps, silence and zero", () => {
  const used = history(
    [row({ ...silent, bucket: 1, botId: null, account: "old", accountName: "Work" })],
    { countedFrom: 1000 },
  );
  const report = usageReport(used, all);
  const name = accountNamer([]);
  const lines = drawnLines(
    report.lines,
    (line) => name(line.key, line),
    () => 1,
  );
  expect(botNamer([])(report.bots[0]!.key)).toBe("Deleted bots");
  const { spoken } = chartReading(lines, report.view, "total", "UTC");
  expect(spoken(0)).toMatch(/, not counted yet$/);
  expect(spoken(1)).toMatch(/Codex.*Work \(removed\) not reported$/);
  expect(spoken(2)).toMatch(/Codex.*Work \(removed\) 0$/);
});

describe("#4655: what isn't known is never 0", () => {
  function shown(used: UsageHistory, input: UsageReportInput = all) {
    const report = usageReport(used, input);
    return renderToStaticMarkup(
      createElement(Report, {
        report,
        history: used,
        at: Date.now(),
        figure: input.figure,
        setFigure: () => {},
        grouping: input.grouping,
        setGrouping: null,
        chosen: input.accounts !== null,
        onAll: () => {},
        lines: drawnLines(
          report.lines,
          (line) => line.key,
          () => 1,
        ),
        onLegend: null,
        zone: "UTC",
      }),
    );
  }

  it("#6504: a cut keeps the reported totals and marks the omitted days on the page and chart", () => {
    const used = history([row({ bucket: 2 })], { cut: 2000 });
    const report = usageReport(used, all);
    expect(report.lines[0]).toMatchObject({
      total: 1_000_000,
      values: [null, null, 1_000_000],
      missing: ["omitted", "omitted", null],
    });
    expect(report.bots[0]!.missing).toEqual(report.lines[0]!.missing);
    const page = shown(used);
    expect(page).toContain("Partial totals. The first 2 days are missing from this range.");
    expect(page).toContain("<b>1M</b>");
    expect(page).toContain("<b>$2.00</b>");
    expect(page).toContain('data-testid="usage-chart"');

    const zero = { read: 0, reread: 0, written: 0 };
    const paid = row({ bucket: 2, costOnly: 1, tokens: zero, costed: { usd: 0.37, tokens: zero } });
    const partial = shown(history([paid], { cut: 2000, ran: true }));
    expect(partial).toContain("Partial totals");
    expect(partial).toContain("<b>$0.37</b>");
    expect(partial.match(/<b>–<\/b>/g)).toHaveLength(2);
  });

  it("#6504: when the newest hour cannot fit, even an older engine shows no zero or empty history", () => {
    for (const engine of [{ ran: true }, {}]) {
      const used = history([], { ...engine, range: "24h", cut: 3000 });
      expect(usageReport(used, all).none).toEqual({
        total: "omitted",
        cached: "omitted",
        cost: "omitted",
      });
      const page = shown(used);
      expect(page.match(/<b>–<\/b>/g)).toHaveLength(3);
      expect(page).toContain("Usage unavailable");
      expect(page).toContain("Even the latest hour has too much data to show.");
      expect(page).not.toMatch(/No recorded usage|Nothing used yet|usage-chart|usage-view-data/);
    }
  });

  it("#6504: a filter with no rows after a cut cannot rule out earlier usage", () => {
    const used = history([row({ bucket: 2 })], { cut: 1000, ran: true });
    for (const input of [
      { ...all, bot: "b" },
      { ...all, accounts: ["other"] },
    ]) {
      const page = shown(used, input);
      expect(page.match(/<b>–<\/b>/g)).toHaveLength(3);
      expect(page).toContain("The first day is missing from this range.");
      expect(page).not.toContain("No recorded usage");
    }
    expect(shown(history([]))).toContain("No recorded usage");
    expect(shown(history([], { ran: false }))).toContain("Nothing used yet");
  });

  it("#4655: a day whose runs reported nothing is a gap; a day with no runs is 0", () => {
    const { lines, none } = usageReport(history([row({}), row({ bucket: 1, ...silent })]), all);
    expect(lines[0]!.values).toEqual([1_000_000, null, 0]);
    expect(lines[0]!.missing).toEqual([null, "unreported", null]);
    expect(lines[0]!.total).toBe(1_000_000);
    expect(none.total).toBeNull();
  });

  it("#4655: a day that reported only in part keeps what it reported", () => {
    const { lines } = usageReport(history([row({}), row(silent)]), all);
    expect(lines[0]!.values[0]).toBe(1_000_000);
  });

  it("#8279: only a fully counted idle span or a bot made after the gap has a known zero", () => {
    const partial = history([], { countedFrom: 1000, cut: 2000 });
    expect(idleBotMissing({}, partial, false)).toBe("omitted");
    expect(idleBotMissing({}, history([], { countedFrom: 1000 }), false)).toBe("uncounted");
    expect(idleBotMissing({ createdAt: 2000 }, partial, false)).toBeNull();
    expect(idleBotMissing({}, partial, true)).toBeNull();
  });

  it("#4655: a day before counting began is unknown for every line", () => {
    const { lines } = usageReport(history([row({ bucket: 1 })], { countedFrom: 1000 }), all);
    expect(lines[0]!.values).toEqual([null, 1_000_000, 0]);
    expect(lines[0]!.missing[0]).toBe("uncounted");
  });

  it("#4655: work of a model with no price has no API equivalent, and its tokens stay", () => {
    const used = history([
      row({}),
      row({ bucket: 1, model: null }),
      row({ botId: "b", model: null }),
    ]);
    const cost = usageReport(used, { ...all, figure: "cost" });
    expect(cost.lines[0]!.values).toEqual([2, null, 0]);
    expect(cost.lines[0]!.missing[1]).toBe("unpriced");
    expect(cost.cost?.covered).toBeCloseTo(1 / 3, 6);
    expect(cost.none.cost).toBeNull();
    // Bot b had only such work: no total, after the bots that have one.
    expect(cost.bots.map(({ key, total, none }) => [key, total, none])).toEqual([
      ["a", 2, null],
      ["b", null, "unpriced"],
    ]);
    expect(usageReport(used, all).bots.map(({ total }) => total)).toEqual([2_000_000, 1_000_000]);
  });

  it("#4655: when nothing reported its use, no figure is known, and it isn't called unpriced", () => {
    const { none, lines } = usageReport(history([row(silent)]), { ...all, figure: "cost" });
    expect(none).toEqual({ total: "unreported", cost: "unreported", cached: "unreported" });
    expect(lines[0]).toMatchObject({ total: null, none: "unreported" });
  });

  it("#6504: a cost with no tokens leaves the tokens unknown and keeps the cost; tokens of 0 are 0", () => {
    const none = { read: 0, reread: 0, written: 0 };
    const costed = { usd: 0.37, tokens: none };
    const paid = { agent: "opencode", model: null, tokens: none, costed };
    const alone = history([row({ ...paid, costOnly: 1 })]);
    const total = usageReport(alone, all);
    expect(total.none).toEqual({ total: "unreported", cached: "unreported", cost: null });
    expect(total.lines[0]).toMatchObject({ total: null, none: "unreported", values: [null, 0, 0] });
    expect(total.bots[0]).toMatchObject({ total: null, none: "unreported" });
    expect(usageReport(alone, { ...all, figure: "cached" }).lines[0]!.total).toBeNull();
    const cost = usageReport(alone, { ...all, figure: "cost" });
    expect(cost.cost).toEqual({ usd: 0.37, covered: 1 });
    expect(cost.lines[0]).toMatchObject({ total: 0.37, none: null, values: [0.37, 0, 0] });

    const zero = usageReport(history([row(paid)]), all);
    expect(zero.none).toEqual({ total: null, cached: null, cost: null });
    expect(zero.lines[0]).toMatchObject({ total: 0, none: null, values: [0, 0, 0] });
    expect(zero.cost).toEqual({ usd: 0.37, covered: 1 });
  });

  it("#6504: a cost with no tokens is a gap on its own day, and beside tokens the tokens stay", () => {
    const none = { read: 0, reread: 0, written: 0 };
    const elm = { tokens: { read: 29, reread: 7, written: 5 } };
    const alone = { tokens: none, costOnly: 1, costed: { usd: 0.37, tokens: none } };
    const used = history([
      row({ ...elm, bucket: 0 }),
      row({ ...alone, bucket: 0, model: null }),
      row({ ...alone, bucket: 1, model: null }),
      row({ ...silent, bucket: 2 }),
    ]);
    const { lines, none: why } = usageReport(used, all);
    expect(lines[0]).toMatchObject({
      values: [41, null, null],
      missing: [null, "unreported", "unreported"],
      total: 41,
      none: null,
    });
    expect(why).toEqual({ total: null, cached: null, cost: null });
    // One that gave nothing and one that gave a cost alone: no tokens, and still the cost.
    const both = usageReport(history([row(silent), row({ ...alone, model: null })]), all);
    expect(both.none).toEqual({ total: "unreported", cached: "unreported", cost: null });
    // Beside tokens with no price, the cost stands and says that it covers none of them.
    const other = usageReport(
      history([row({ ...alone, model: null }), row({ model: "unlisted" })]),
      all,
    );
    expect(other.cost).toEqual({ usd: 0.37, covered: 0 });
  });

  it("#6504: the page says how many runs gave a cost and no tokens", () => {
    expect(costOnlyLine(1)).toBe(
      "1 run reported a cost but no tokens, so it isn't in the token figures.",
    );
    expect(costOnlyLine(1200)).toBe(
      "1,200 runs reported a cost but no tokens, so they aren't in the token figures.",
    );
  });

  it("#4655: with no runs at all the figures are 0, which is known", () => {
    const { none, tokens: counted } = usageReport(history([]), all);
    expect(none).toEqual({ total: null, cost: null, cached: null });
    expect(counted.totals.total).toBe(0);
  });

  it("#4655: the accounts chosen and one bot's page leave out the rest", () => {
    const used = history([
      row({}),
      row({ botId: "b", account: "claude:claude", agent: "claude", ...silent }),
    ]);
    expect(usageReport(used, { ...all, accounts: ["claude:claude"] }).none.total).toBe(
      "unreported",
    );
    expect(usageReport(used, { ...all, bot: "a" }).lines.map((line) => line.key)).toEqual([
      "codex:codex",
    ]);
  });

  it("#4655: past six lines the smallest are one, known where any of them is", () => {
    const line = (key: string, values: (number | null)[]): ChartLine => ({
      key,
      agent: "codex",
      values,
      missing: values.map((value) => (value === null ? "unreported" : null)),
      total: 1,
      none: null,
    });
    const seven = [..."abcdefg"].map((key) => line(key, key === "f" ? [null, null] : [1, null]));
    const drawn = drawnLines(
      seven,
      ({ key }) => key,
      () => 1,
    );
    expect(drawn.map(({ key }) => key)).toEqual(["a", "b", "c", "d", "e", OTHERS]);
    expect(drawn.at(-1)).toMatchObject({
      name: "2 others",
      values: [1, null],
      missing: [null, "unreported"],
      tone: 0,
    });
    expect(
      drawnLines(
        seven.slice(1),
        ({ key }) => key,
        () => 1,
      ),
    ).toHaveLength(6);
  });
});

describe("#4655: colours, windows and names", () => {
  it("#4655: a line keeps its colour whatever is chosen, and no two shown share one", () => {
    const order = [..."abcdefgh"];
    expect(["a", "b"].map(tonesOf(order, ["a", "b"]))).toEqual([1, 2]);
    expect(tonesOf(order, ["b"])("b")).toBe(2);
    const shown = ["a", "b", "c", "g", "h"];
    const tones = shown.map(tonesOf(order, shown));
    expect(new Set(tones).size).toBe(shown.length);
    expect(Math.max(...tones)).toBeLessThanOrEqual(TONES);
  });

  it("#5506: a bot's line has its creature's colour, and two alike still differ", () => {
    const wears = (color: AvatarColor) => ({
      id: color,
      avatarUrl: pictureWithChoice(PNG, firstChoice("clawling", color)),
    });
    const [blue, violet, white] = (["blue", "violet", "white"] as const).map((each) =>
      ownTone(wears(each)),
    );
    expect([blue, violet, white]).toEqual([4, 2, undefined]);
    // Its own picture, and a bot that is gone, have none.
    expect(ownTone({ id: "a", avatarUrl: "https://example.com/a.jpg" })).toBeUndefined();
    expect(ownTone(undefined)).toBeUndefined();
    const own = (key: string) => ({ a: blue, b: violet, c: blue })[key];
    const order = [..."abcd"];
    expect(order.map(tonesOf(order, order, own))).toEqual([4, 2, 1, 3]);
    // The same whichever are shown.
    expect(tonesOf(order, ["c"], own)("c")).toBe(1);
  });

  it("#4655: the short window and the week have columns; any other window is under its plan", () => {
    expect(["5-hour", "3-day", "1-hour", "Weekly", "Opus"].map(windowTitle)).toEqual([
      "5 hours",
      "3 days",
      "1 hour",
      "Weekly",
      "Opus",
    ]);
    expect(limitColumns(["Opus", "Weekly", "5 hours", "3 days"])).toEqual(["5 hours", "Weekly"]);
    expect(limitColumns(["Weekly", "Opus"])).toEqual(["Weekly"]);
    expect(limitColumns(["Monthly", "Monthly", "Opus", "Daily"])).toEqual(["Monthly", "Opus"]);
  });

  it("#4655: a subscription is its program, with a name only where a person gave one", () => {
    const account = (id: string, label: string, plan?: string) =>
      ({ id, provider: id.split(":")[0]!, label, plan }) as GatewayAccount;
    const own = account("codex:codex", "Default", "pro");
    const work = account("codex:work", "Work", "plus");
    expect(providerName(own, [own, work])).toBe("Codex");
    expect(providerName(work, [own, work])).toBe("Codex\u00a0·\u00a0Work");
    expect(providerPlan(own)).toBe("ChatGPT Pro");
    expect(providerPlan(account("claude:claude", "Default", "max"))).toBe("Claude Max");
    expect(providerPlan(account("claude:claude", "Default"))).toBeNull();
  });
});

describe("#4655: the chart", () => {
  it("#4655: an unknown bucket is a gap in the line, never 0", () => {
    const { line, area } = linePath([1, 2, null, 3, null, 4, 5], 10);
    expect(line.match(/M/g)).toHaveLength(3);
    // The lone value between two unknown ones is a dot; it has no area.
    expect(line).toContain("h0.01");
    expect(area.match(/Z/g)).toHaveLength(2);
    expect(linePath([null, null], 10).line).toBe("");
  });

  it("#4655: the scale tops out at a round number above the largest value", () => {
    expect(scaleTop(703_000)).toBe(800_000);
    expect(scaleTop(0)).toBe(1);
    expect(scaleTop(3.3)).toBe(4);
  });

  it("#4655: figures read short, the table full, an unknown as a dash", () => {
    expect(shortCount(1_000_000_000_000)).toBe("1T");
    expect(shortCount(25_200_000)).toBe("25.2M");
    expect(shortCount(17_230_000)).toBe("17.23M");
    expect(shortCount(840_000)).toBe("840K");
    expect(valueText("total", 1_234_567, true)).toBe("1,234,567");
    expect(valueText("cached", null)).toBe("–");
    expect(valueText("cost", 76.06)).toBe("$76.06");
    expect(money(0.001)).toBe("<$0.01");
  });

  it("#4655: buckets are named in the person's time zone", () => {
    const at = Date.UTC(2026, 10, 2, 4, 30);
    expect(bucketName(at, "day", "America/New_York")).toBe("Nov 1");
    expect(bucketName(at, "day", "Asia/Tokyo")).toBe("Nov 2");
    expect(bucketName(at, "hour", "UTC")).toBe("4 AM");
  });

  it("#4655: a range reaching before counting began says from when it counts", () => {
    expect(countedFromLine(Date.UTC(2026, 9, 17, 15))).toBe(
      "Counted from Oct 17, when Clawtrate started keeping this.",
    );
  });

  it("#4655: a reset says how long until it comes", () => {
    const now = Date.UTC(2026, 11, 22, 12);
    expect(untilReset(now + (2 * 60 + 19) * 60_000, now)).toBe("2h 19m");
    expect(untilReset(now + (5 * 24 + 7) * 3_600_000, now)).toBe("5d 7h");
    expect(untilReset(now + 30_000, now)).toBe("1m");
  });
});

describe("#3617: a person who may not see what the bots used", () => {
  it("#3617: the page says who can see it, in the engine's words, and offers no Try again", () => {
    // The sentence the page knows is the one the engine answers a Member with.
    expect(roleRefusal("member", "usage.buckets")).toBe(USAGE_REFUSED);
    const shown = (error: Error) => {
      const why = unread(error);
      const read = { online: true, failed: why === "failed", refused: why === "refused" };
      return renderToStaticMarkup(
        createElement(Status, { read: { ...read, retry: () => {} }, machine: "Studio" }),
      );
    };
    const LINE = `<p class="b-hint" role="status" data-testid="usage-status">${USAGE_REFUSED}</p>`;
    const overIpc = `Error invoking remote method 'clawtrate:command': EngineRefusal: ${USAGE_REFUSED}`;
    for (const message of [USAGE_REFUSED, overIpc]) expect(shown(new Error(message))).toBe(LINE);
    expect(shown(new Error("No answer."))).toContain("Try again");
    expect(unread(new Error(ENGINE_NOT_AVAILABLE))).toBeNull();
  });
});

describe("#6598: grouped others line distinguishes unreported runs from idle zeros", () => {
  const row = (
    bucket: number,
    botId: string,
    {
      account = "acc-1",
      read = 0,
      counted = 1,
      unreported = 0,
    }: { account?: string; read?: number; counted?: number; unreported?: number } = {},
  ): UsageHistoryRow => ({
    bucket,
    account,
    botId,
    agent: "claude",
    model: "claude-sonnet-5-6",
    tokens: { read, reread: 0, written: 0 },
    runs: counted + unreported,
    counted,
    unreported,
    partly: 0,
  });

  const baseHistory = (rows: UsageHistoryRow[], cut?: number): UsageHistory => ({
    range: "24h",
    starts: [0, 3600_000, 7200_000, 10800_000],
    countedFrom: 0,
    ...(cut !== undefined && { cut }),
    rows,
  });

  it("marks both hours unreported when all active bots in 2 others omitted token counts", () => {
    const rows: UsageHistoryRow[] = [
      row(0, "bot-1", { read: 500 }),
      row(0, "bot-2", { read: 400 }),
      row(0, "bot-3", { read: 300 }),
      row(0, "bot-4", { read: 200 }),
      row(0, "bot-5", { read: 100 }),
      row(0, "bot-6", { account: "acc-u", counted: 0, unreported: 1 }),
      row(1, "bot-7", { account: "acc-u", counted: 0, unreported: 1 }),
    ];
    const byBot = usageReport(baseHistory(rows), {
      figure: "total",
      grouping: "bot",
      accounts: null,
    });
    const drawn = drawnLines(
      byBot.lines,
      (line) => line.key,
      () => 1,
    );
    const others = drawn.find((line) => line.key === OTHERS)!;
    expect(others.name).toBe("2 others");
    expect(others.values).toEqual([null, null, 0]);
    expect(others.missing).toEqual(["unreported", "unreported", null]);

    const byAccount = usageReport(baseHistory(rows), {
      figure: "total",
      grouping: "account",
      accounts: null,
    });
    const unreportedAcc = byAccount.lines.find((line) => line.key === "acc-u")!;
    expect(unreportedAcc.values).toEqual([null, null, 0]);
    expect(unreportedAcc.missing).toEqual(["unreported", "unreported", null]);
  });

  it("preserves a reported zero and known positive contributions inside others", () => {
    const rows: UsageHistoryRow[] = [
      row(0, "bot-1", { read: 500 }),
      row(0, "bot-2", { read: 400 }),
      row(0, "bot-3", { read: 300 }),
      row(0, "bot-4", { read: 200 }),
      row(0, "bot-5", { read: 100 }),
      // Hour 0: bot-6 unreported, bot-7 reported 0 -> preserve reported 0
      row(0, "bot-6", { counted: 0, unreported: 1 }),
      row(0, "bot-7", { read: 0, counted: 1, unreported: 0 }),
      // Hour 1: bot-6 unreported, bot-7 reported 25 -> preserve 25
      row(1, "bot-6", { counted: 0, unreported: 1 }),
      row(1, "bot-7", { read: 25, counted: 1, unreported: 0 }),
    ];
    const report = usageReport(baseHistory(rows), {
      figure: "total",
      grouping: "bot",
      accounts: null,
    });
    const others = drawnLines(
      report.lines,
      (line) => line.key,
      () => 1,
    ).find((line) => line.key === OTHERS)!;
    expect(others.values).toEqual([0, 25, 0]);
    expect(others.missing).toEqual([null, null, null]);
  });

  it("keeps omitted buckets omitted for grouped others when the first two buckets lie before cut", () => {
    const rows: UsageHistoryRow[] = [
      row(2, "bot-1", { read: 500 }),
      row(2, "bot-2", { read: 400 }),
      row(2, "bot-3", { read: 300 }),
      row(2, "bot-4", { read: 200 }),
      row(2, "bot-5", { read: 100 }),
      row(2, "bot-6", { read: 50 }),
      row(2, "bot-7", { read: 25 }),
    ];
    const report = usageReport(baseHistory(rows, 7200_000), {
      figure: "total",
      grouping: "bot",
      accounts: null,
    });
    const drawn = drawnLines(
      report.lines,
      (line) => line.key,
      () => 1,
    );
    const others = drawn.find((line) => line.key === OTHERS)!;
    expect(others.name).toBe("2 others");
    expect(others.values).toEqual([null, null, 75]);
    expect(others.missing).toEqual(["omitted", "omitted", null]);
  });
});
