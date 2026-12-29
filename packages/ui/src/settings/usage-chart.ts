// The Usage page's numbers and the line chart's geometry, apart from React. An unknown value (null)
// is a gap in a line and a dash in the table, never 0: before the engine began counting, where the
// runs reported nothing, or, for the API equivalent, where nothing has a price.
import {
  avatarFor,
  DELETED_BOTS,
  UNKNOWN_ACCOUNT,
  usageView,
  type AvatarColor,
  type Bot,
  type UsageGrouping,
  type UsageHistory,
  type UsageHistoryRow,
  type UsageLine,
  type UsageView,
} from "@clawtrate/core";
import { apiEquivalent, equivalentOf } from "../usage/prices.ts";

/** What the large figures choose to chart. */
export type UsageFigureKind = "total" | "cost" | "cached";

export const FIGURE_NAMES: Record<UsageFigureKind, string> = {
  total: "Total tokens",
  cost: "API equivalent",
  cached: "Cached input",
};

/** While the range reaches before the engine kept what runs use: from when it counts. */
export const countedFromLine = (at: number): string =>
  `Counted from ${new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}, when Clawtrate started keeping this.`;

/** Of the runs shown, how many gave a cost and no tokens. */
export const costOnlyLine = (n: number): string =>
  `${fullCount(n)} ${n === 1 ? "run" : "runs"} reported a cost but no tokens, so ${n === 1 ? "it isn't" : "they aren't"} in the token figures.`;

/** A count in a few characters: 25.2M, 840K, 912. */
export function shortCount(n: number): string {
  const trim = (value: number, digits: number) => String(+value.toFixed(digits));
  if (n >= 1e12) return `${trim(n / 1e12, 2)}T`;
  if (n >= 1e9) return `${trim(n / 1e9, 2)}B`;
  if (n >= 1e6) return `${trim(n / 1e6, 2)}M`;
  if (n >= 1e3) return `${trim(n / 1e3, n >= 1e5 ? 0 : 1)}K`;
  return String(Math.round(n));
}

export const fullCount = (n: number): string => Math.round(n).toLocaleString("en-US");

/** Dollars to the cent; a sum under a cent but not none is "<$0.01". */
export function money(n: number): string {
  if (n > 0 && n < 0.005) return "<$0.01";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** A value of `kind` as the figures and the table show it; null is a dash. */
export function valueText(kind: UsageFigureKind, n: number | null, full = false): string {
  if (n === null) return "–";
  if (kind === "cost") return money(n);
  return full ? fullCount(n) : shortCount(n);
}

/** The top of the chart's scale: a round number at or above `peak`, four steps of it. */
export function scaleTop(peak: number): number {
  if (!(peak > 0)) return 1;
  const step = peak / 4;
  const base = 10 ** Math.floor(Math.log10(step));
  const nice = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10].find((x) => x * base >= step) ?? 10;
  return nice * base * 4;
}

/**
 * A line through `values` in a box `w` wide and `h` high, scaled to `top`: smooth, never past a
 * value it passes between, and broken where a value is unknown. A known value alone between two
 * unknown ones is a dot.
 */
export function linePath(
  values: readonly (number | null)[],
  top: number,
  w = 1000,
  h = 200,
): { line: string; area: string } {
  const step = w / Math.max(values.length - 1, 1);
  const y = (v: number) => +(h - (v * h) / top).toFixed(2);
  const x = (i: number) => +(i * step).toFixed(2);
  const runs: { from: number; to: number }[] = [];
  values.forEach((value, i) => {
    if (value === null) return;
    const last = runs.at(-1);
    if (last && last.to === i - 1) last.to = i;
    else runs.push({ from: i, to: i });
  });
  const slope = (a: number, b: number) =>
    a * b <= 0 ? 0 : Math.sign(a) * Math.min(Math.abs(a), Math.abs(b), Math.abs((a + b) / 2));
  const run = (from: number, to: number) => {
    if (from === to) return `M${x(from)} ${y(values[from]!)}h0.01`;
    let d = `M${x(from)} ${y(values[from]!)}`;
    for (let i = from + 1; i <= to; i++) {
      const before = y(values[i - 1]!);
      const now = y(values[i]!);
      const older = i - 2 >= from ? y(values[i - 2]!) : before;
      const next = i + 1 <= to ? y(values[i + 1]!) : now;
      const c1 = before + slope(before - older, now - before) / 3;
      const c2 = now - slope(now - before, next - now) / 3;
      d += ` C${(x(i) - (2 * step) / 3).toFixed(2)} ${c1.toFixed(2)} ${(x(i) - step / 3).toFixed(2)} ${c2.toFixed(2)} ${x(i)} ${now}`;
    }
    return d;
  };
  const line = runs.map(({ from, to }) => run(from, to)).join(" ");
  const area = runs
    .filter(({ from, to }) => to > from)
    .map(({ from, to }) => `${run(from, to)} L${x(to)} ${h} L${x(from)} ${h} Z`)
    .join(" ");
  return { line, area };
}

/** A bucket's start in the person's time zone: an hour, or a day; `long` for the table and a tip. */
export function bucketName(at: number, every: "hour" | "day", zone: string, long = false): string {
  const options: Intl.DateTimeFormatOptions =
    every === "hour"
      ? { hour: "numeric", ...(long && { weekday: "short", minute: "2-digit" }) }
      : { month: "short", day: "numeric", ...(long && { weekday: "short" }) };
  return new Intl.DateTimeFormat("en-US", { ...options, timeZone: zone }).format(at);
}

/** How long until a limit resets: "2h 19m", "5d 7h", "14m". */
export function untilReset(resetAt: number, now: number): string {
  const minutes = Math.max(1, Math.ceil((resetAt - now) / 60_000));
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}

/** What a row's reported tokens would cost, in US dollars; null when that isn't known. */
function rowUsd({ agent, model, tokens, costed }: UsageHistoryRow): number | null {
  const counts = ({ read, reread, written }: UsageHistoryRow["tokens"]) => ({
    input: read,
    cached: reread,
    output: written,
    total: read + reread + written,
  });
  const cost = equivalentOf({
    agent,
    model,
    tokens: counts(tokens),
    ...(costed && { costed: { usd: costed.usd, tokens: counts(costed.tokens) } }),
  });
  return cost && cost.usd;
}

/**
 * The history with each row's tokens replaced by their API equivalent in dollars, as its new
 * input: so the same view that sums tokens by line and bucket sums dollars.
 */
const pricedHistory = (history: UsageHistory): UsageHistory => ({
  ...history,
  rows: history.rows.map((row) => ({
    ...row,
    tokens: { read: rowUsd(row) ?? 0, reread: 0, written: 0 },
  })),
});

/** Why a value isn't known. */
export type Missing = "uncounted" | "omitted" | "unreported" | "unpriced";

export const MISSING_WORDS: Record<Missing, string> = {
  uncounted: "Not counted yet",
  omitted: "Not included",
  unreported: "Not reported",
  unpriced: "No published price",
};

/** A line of the chart, or a bot's: `missing` says why each value that is null isn't known. */
export type ChartLine = Omit<UsageLine, "total"> & {
  missing: (Missing | null)[];
  /** Whether each bucket had at least one reported/valued run (distinguishes reported 0 from idle). */
  valued?: boolean[];
  total: number | null;
  /** Why the total isn't known; null when it is. */
  none: Missing | null;
};

export type UsageReportInput = {
  figure: UsageFigureKind;
  grouping: UsageGrouping;
  /** The accounts shown, by key; null for all. */
  accounts: readonly string[] | null;
  /** One bot's own trend; undefined for every bot. */
  bot?: string | undefined;
};

/** What the page shows of `history` for `input`: the lines, the bots and the figures. */
export function usageReport(
  history: UsageHistory,
  { figure, grouping, accounts, bot }: UsageReportInput,
): {
  view: UsageView;
  /** The same, counted in tokens whatever the figure. */
  tokens: UsageView;
  lines: ChartLine[];
  bots: ChartLine[];
  cost: ReturnType<typeof apiEquivalent>;
  /** Why each figure isn't known; null when it is. */
  none: Record<UsageFigureKind, Missing | null>;
} {
  const input = { grouping, accounts, ...(bot !== undefined && { bot }) };
  const tokens = usageView(history, { ...input, measure: "total" });
  const view =
    figure === "cost"
      ? usageView(pricedHistory(history), { ...input, measure: "input" })
      : figure === "cached"
        ? usageView(history, { ...input, measure: "cached" })
        : tokens;
  // The runs behind each value: those asked what they used, that said it, and that can be summed.
  type Tally = { asked: number; reported: number; valued: number };
  const tallies = new Map<string, Tally[]>();
  const count = (key: string, row: UsageHistoryRow, valued: boolean) => {
    const line = tallies.get(key) ?? [];
    tallies.set(key, line);
    const tally = (line[row.bucket] ??= { asked: 0, reported: 0, valued: 0 });
    // One that gave a cost alone said nothing of its tokens.
    const reported = row.counted - (figure === "cost" ? 0 : (row.costOnly ?? 0));
    tally.asked += row.counted + row.unreported;
    tally.reported += reported;
    tally.valued += valued ? reported : 0;
  };
  const byAccount = grouping === "account" || bot !== undefined;
  for (const row of history.rows) {
    const account = row.account ?? UNKNOWN_ACCOUNT;
    const own = row.botId ?? DELETED_BOTS;
    if (accounts !== null && !accounts.includes(account)) continue;
    const valued = figure !== "cost" || rowUsd(row) !== null;
    count(`bot ${own}`, row, valued);
    if (bot === undefined || own === bot) count(`line ${byAccount ? account : own}`, row, valued);
  }
  const why = (tally: Tally): Missing | null =>
    tally.valued > 0 || tally.asked === 0 ? null : tally.reported > 0 ? "unpriced" : "unreported";
  const gaps = view.starts.map<Missing>((start) =>
    history.cut !== undefined && start < history.cut ? "omitted" : "uncounted",
  );
  const known = (kind: "bot" | "line", line: UsageLine): ChartLine => {
    const tally = tallies.get(`${kind} ${line.key}`) ?? [];
    const missing = line.values.map((_, i) =>
      view.known[i] ? (tally[i] ? why(tally[i]) : null) : gaps[i]!,
    );
    const none = why(
      tally.reduce(
        (sum, each) => ({
          asked: sum.asked + each.asked,
          reported: sum.reported + each.reported,
          valued: sum.valued + each.valued,
        }),
        { asked: 0, reported: 0, valued: 0 },
      ),
    );
    return {
      ...line,
      values: line.values.map((value, i) => (missing[i] ? null : value)),
      missing,
      valued: line.values.map((_, i) => (tally[i]?.valued ?? 0) > 0),
      total: none ? null : line.total,
      none,
    };
  };
  // Those with no total last, whatever their place among the known ones.
  const ordered = (lines: ChartLine[]) => lines.sort((a, b) => (b.total ?? -1) - (a.total ?? -1));
  const cost = apiEquivalent(tokens.byModel);
  const { runs, unreported, costOnly = 0 } = tokens.totals;
  // A selection with no rows may still have runs in the part the engine left out.
  const silent = (missing: number): Missing | null => {
    if (runs === 0) return view.more ? "omitted" : null;
    return missing < runs ? null : "unreported";
  };
  const reported = silent(unreported + costOnly);
  return {
    view,
    tokens,
    lines: ordered(view.lines.map((line) => known("line", line))),
    bots: ordered(view.bots.map((line) => known("bot", line))),
    cost,
    none: {
      total: reported,
      cached: reported,
      cost: silent(unreported) ?? (cost === null && runs > 0 ? "unpriced" : null),
    },
  };
}

/** Lines the chart draws apart, at most; past them, the smallest are one, "Others". */
const LINES_SHOWN = 6;
export const OTHERS = "\u0000others";

export type Drawn = Pick<ChartLine, "key" | "values" | "missing"> & {
  name: string;
  /** Its colour: 1 to `TONES`; 0 for "Others". */
  tone: number;
};

/** The largest lines apart, the rest summed as one where any of them is known. */
export function drawnLines(
  lines: readonly ChartLine[],
  name: (line: ChartLine) => string,
  tone: (key: string) => number,
): Drawn[] {
  const shown = lines.length > LINES_SHOWN ? lines.slice(0, LINES_SHOWN - 1) : lines;
  const rest = lines.slice(shown.length);
  return [
    ...shown.map((line) => ({
      key: line.key,
      name: name(line),
      values: line.values,
      missing: line.missing,
      tone: tone(line.key),
    })),
    ...(rest.length === 0
      ? []
      : (() => {
          const grouped = rest[0]!.values.map((_, i) => {
            const missingReasons = rest
              .map((line) => line.missing[i])
              .filter((reason): reason is Missing => reason !== null);
            const hasKnown = rest.some(
              (line) =>
                line.values[i] !== null &&
                (line.valued !== undefined ? line.valued[i] : line.values[i]! > 0),
            );
            if (missingReasons.length > 0 && !hasKnown) {
              const reason: Missing = missingReasons.includes("uncounted")
                ? "uncounted"
                : missingReasons.includes("omitted")
                  ? "omitted"
                  : missingReasons.includes("unpriced")
                    ? "unpriced"
                    : "unreported";
              return { value: null, missing: reason };
            }
            return {
              value: rest.reduce((sum, line) => sum + (line.values[i] ?? 0), 0),
              missing: null,
            };
          });
          return [
            {
              key: OTHERS,
              name: `${rest.length} others`,
              values: grouped.map((entry) => entry.value),
              missing: grouped.map((entry) => entry.missing),
              tone: 0,
            },
          ];
        })()),
  ];
}

/** The colours a line can have (`--u-tone-1` and on, usage-page.css). */
export const TONES = 6;

/** The line's colour nearest each colour a bot can have; black, white and grey have none. */
const AVATAR_TONES: Partial<Record<AvatarColor, number>> = {
  green: 1,
  teal: 1,
  lime: 1,
  violet: 2,
  orchid: 2,
  magenta: 2,
  yellow: 3,
  blue: 4,
  sky: 4,
  navy: 4,
  pink: 6,
};

/** The colour of a bot's own creature, as a line has it; undefined where it has none. */
export function ownTone(bot: Pick<Bot, "id" | "avatarUrl"> | undefined): number | undefined {
  const avatar = bot && avatarFor(bot);
  return avatar?.kind === "creature" ? AVATAR_TONES[avatar.choice.color] : undefined;
}

/**
 * Each key's colour, so it stays the same whatever is chosen: its `own` where that is free among
 * the six it is listed with in `order`, else the next one free. Two of those `shown` together
 * never share one.
 */
export function tonesOf(
  order: readonly string[],
  shown: readonly string[],
  own: (key: string) => number | undefined = () => undefined,
): (key: string) => number {
  const given = new Map<string, number>();
  for (let from = 0; from < order.length; from += TONES) {
    const six = order.slice(from, from + TONES);
    const free = new Set(Array.from({ length: TONES }, (_, i) => i + 1));
    const give = (key: string, tone: number) => free.delete(tone) && given.set(key, tone);
    for (const key of six) give(key, own(key) ?? 0);
    for (const key of six) if (!given.has(key)) give(key, free.values().next().value!);
  }
  const tones = new Map<string, number>();
  const taken = new Set<number>();
  for (const key of order.filter((each) => shown.includes(each)).slice(0, TONES)) {
    let tone = given.get(key)!;
    while (taken.has(tone)) tone = (tone % TONES) + 1;
    taken.add(tone);
    tones.set(key, tone);
  }
  return (key) => tones.get(key) ?? given.get(key) ?? 1;
}

/** A limit window's name over its column: "5 hours", "3 days", "Weekly". */
export function windowTitle(title: string): string {
  const length = /^(\d+)-(minute|hour|day)$/.exec(title);
  return length ? `${length[1]} ${length[2]}${length[1] === "1" ? "" : "s"}` : title;
}

/**
 * The limits' columns, at most two: the short window and the week where any plan has them, else
 * the first there are. Every other window goes under its own plan, with its name.
 */
export function limitColumns(titles: readonly string[]): string[] {
  const main = ["5 hours", "Weekly"].filter((each) => titles.includes(each));
  return main.length > 0 ? main : [...new Set(titles)].slice(0, 2);
}
