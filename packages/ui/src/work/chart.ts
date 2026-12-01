// A table seen as a chart (#1370, F-640): what each column holds, the first choices made from
// that, the series a choice draws from the rows shown, and the scales and ticks the chart is drawn
// with. Plain arithmetic over the table's cells, so every rule holds without a browser. The cells
// are only ever read as numbers, dates or text to show: nothing is parsed as markup or run.

import {
  MAX_CHART_LABEL_CHARS,
  MAX_CHART_POINTS,
  MAX_CHART_ROWS,
  MAX_CHART_SERIES,
} from "@clawtrate/core";

/** What a column holds: numbers, dates (written as the ISO form), text, or nothing at all. */
export type ColumnKind = "number" | "date" | "text" | "empty";

/** Bars or a line. */
export type ChartKind = "bars" | "line";

/** What the person chose to draw: the kind, the column of categories or x values, the columns of values. */
export type ChartChoice = { kind: ChartKind; x: number; values: number[] };

/** Cells that say a value is missing: drawn as a gap, never as zero. */
const GAP_WORDS = new Set(["", "-", "–", "—", "n/a", "na", "nan", "null", "none", "?"]);

/** A number as a table writes one: signs, thousands commas, decimals, an exponent, a trailing %. */
const NUMBER = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:[eE][+-]?\d+)?%?$/;
/** A date as the ISO form, with a time or not: what a sheet's dates are written as. */
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** Whether a cell says its value is missing. */
export const isGap = (cell: string): boolean => GAP_WORDS.has(cell.trim().toLowerCase());

/** A cell's number, or null when it isn't one or isn't finite (a gap). */
export function numberOf(cell: string): number | null {
  const text = cell.trim();
  if (!/\d/.test(text) || !NUMBER.test(text)) return null;
  const value = Number(text.replace(/,/g, "").replace(/%$/, ""));
  return Number.isFinite(value) ? value : null;
}

/** A cell's date as milliseconds since 1970 (UTC), or null. */
export function dateOf(cell: string): number | null {
  const text = cell.trim();
  if (!ISO_DATE.test(text)) return null;
  // A date alone is midnight UTC; with a time and no zone, the time as written, in UTC.
  const zoned = /[zZ]|[+-]\d{2}:?\d{2}$/.test(text.slice(10));
  const value = Date.parse(text.length === 10 || zoned ? text : `${text.replace(" ", "T")}Z`);
  return Number.isFinite(value) ? value : null;
}

/**
 * What each column holds: numbers when every cell that isn't a gap is a number, and one is;
 * dates likewise; text when any other cell has words; empty when every cell is a gap.
 */
export function columnKinds(rows: readonly (readonly string[])[], columns: number): ColumnKind[] {
  return Array.from({ length: columns }, (_, column) => {
    let numbers = 0;
    let dates = 0;
    let other = 0;
    for (const row of rows) {
      const cell = row[column] ?? "";
      if (isGap(cell)) continue;
      if (dateOf(cell) !== null) dates += 1;
      else if (numberOf(cell) !== null) numbers += 1;
      else other += 1;
    }
    if (other > 0 || (numbers > 0 && dates > 0)) return "text";
    if (dates > 0) return "date";
    if (numbers > 0) return "number";
    return "empty";
  });
}

/**
 * The first choices, all of which the person can change: bars of the first number column over
 * the first text or date column; a line instead when that column is dates. One value column
 * first, since two columns of numbers rarely share a scale. Null when there is nothing to chart:
 * no column of numbers.
 */
export function firstChoice(kinds: readonly ColumnKind[]): ChartChoice | null {
  const value = kinds.indexOf("number");
  if (value < 0) return null;
  const labelled = kinds.findIndex(
    (kind, at) => at !== value && (kind === "text" || kind === "date"),
  );
  const x = labelled >= 0 ? labelled : kinds.findIndex((_, at) => at !== value);
  if (x < 0) return null;
  return { kind: kinds[x] === "date" ? "line" : "bars", x, values: [value] };
}

/** The columns a choice may draw as values: numbers alone, never the x column. */
export const valueColumns = (kinds: readonly ColumnKind[], x: number): number[] =>
  kinds.flatMap((kind, at) => (kind === "number" && at !== x ? [at] : []));

/** The columns a line's x may be: dates first, then numbers, each in the table's order. */
export const lineXColumns = (kinds: readonly ColumnKind[]): number[] => [
  ...kinds.flatMap((kind, at) => (kind === "date" ? [at] : [])),
  ...kinds.flatMap((kind, at) => (kind === "number" ? [at] : [])),
];

/** A label kept to `MAX_CHART_LABEL_CHARS`, cut with an ellipsis; the whole one is the row's. */
export const shortLabel = (label: string): string =>
  label.length > MAX_CHART_LABEL_CHARS ? `${label.slice(0, MAX_CHART_LABEL_CHARS - 1)}…` : label;

/** One row of the chart: its label as written, kept short, its x for a line, and its values. */
export type ChartRow = {
  label: string;
  /** The label in full, for the inspection and the text alternative. */
  whole: string;
  /** A line's x (a number, or a date's milliseconds); null for a row whose x is a gap. */
  x: number | null;
  /** One value a series, null for a gap. */
  values: Array<number | null>;
};

export type ChartData = {
  kind: ChartKind;
  /** The x column's heading, and each series' heading. */
  xName: string;
  xIsDate: boolean;
  series: string[];
  rows: ChartRow[];
  /** Rows the table shows past those the chart draws (`MAX_CHART_ROWS`, `MAX_CHART_POINTS`). */
  left: number;
};

/**
 * What a choice draws from the rows shown: at most `MAX_CHART_SERIES` series of numbers and the
 * rows that keep all of them within `MAX_CHART_POINTS` and `MAX_CHART_ROWS`. Bars keep the rows
 * in the order the table shows them, its sort included; a line takes its points in x order, and
 * leaves out a row whose x is a gap. A value that isn't a finite number is a gap, never zero.
 */
export function chartData(
  head: readonly string[],
  rows: readonly (readonly string[])[],
  kinds: readonly ColumnKind[],
  choice: ChartChoice,
): ChartData {
  const series = choice.values
    .filter((column) => kinds[column] === "number" && column !== choice.x)
    .slice(0, MAX_CHART_SERIES);
  const most = Math.min(MAX_CHART_ROWS, Math.floor(MAX_CHART_POINTS / Math.max(1, series.length)));
  const xIsDate = kinds[choice.x] === "date";
  let drawn = rows.map((row) => {
    const whole = row[choice.x] ?? "";
    const x = choice.kind === "line" ? (xIsDate ? dateOf(whole) : numberOf(whole)) : null;
    return {
      label: shortLabel(whole),
      whole,
      x,
      values: series.map((column) => numberOf(row[column] ?? "")),
    };
  });
  if (choice.kind === "line")
    drawn = drawn.filter((row) => row.x !== null).sort((a, b) => a.x! - b.x!);
  return {
    kind: choice.kind,
    xName: head[choice.x] ?? "",
    xIsDate,
    series: series.map((column) => head[column] ?? ""),
    rows: drawn.slice(0, most),
    left: Math.max(0, drawn.length - most),
  };
}

/** Whether a chart has anything to draw: a value that isn't a gap. */
export const hasValues = (data: ChartData): boolean =>
  data.rows.some((row) => row.values.some((value) => value !== null));

/** A scale's domain and its ticks. */
export type Ticks = { min: number; max: number; ticks: number[]; step: number };

/**
 * A few plain ticks over `[low, high]`, about `count` of them, at steps of 1, 2 or 5 times a power
 * of ten; the domain widened to the ticks at each end. One value, or all equal, is given room
 * around it; bars also take in zero (`withZero`).
 */
export function numberTicks(low: number, high: number, count = 5, withZero = false): Ticks {
  let min = Math.min(low, high);
  let max = Math.max(low, high);
  if (withZero) {
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max))
    return { min: 0, max: 1, ticks: [0, 1], step: 1 };
  if (min === max) {
    const room = min === 0 ? 1 : Math.abs(min) / 2;
    min -= room;
    max += room;
    if (withZero) {
      min = Math.min(0, min);
      max = Math.max(0, max);
      if (low >= 0) min = 0;
      if (high <= 0) max = 0;
    }
  }
  const rough = (max - min) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step =
    [1, 2, 5, 10].map((each) => each * power).find((each) => each >= rough) ?? 10 * power;
  const first = Math.floor(min / step) * step;
  const last = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let at = 0; first + at * step <= last + step / 2 && ticks.length <= 50; at += 1)
    ticks.push(roundTo(first + at * step, step));
  return { min: first, max: last, ticks, step };
}

/** A value rounded to the step's own decimals, so 0.30000000000000004 is 0.3. */
const roundTo = (value: number, step: number): number => {
  const decimals = Math.max(0, -Math.floor(Math.log10(step)) + 1);
  return decimals > 15 ? value : Number(value.toFixed(decimals));
};

/** A tick's words: plain, with as many decimals as the step needs; huge ones short; tiny ones as exponents. */
export function tickWords(value: number, step: number): string {
  if (value === 0) return "0";
  const size = Math.abs(value);
  if (size >= 1e6)
    return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(
      value,
    );
  if (size < 1e-4) return value.toExponential(1);
  const decimals = Math.min(6, Math.max(0, -Math.floor(Math.log10(step))));
  return value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** A value's exact words, for the inspection: as the number it is, never rounded to a tick. */
export const valueWords = (value: number | null): string =>
  value === null ? "No value" : value.toLocaleString("en-US", { maximumFractionDigits: 10 });

const DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Ticks for dates over `[low, high]` (milliseconds, UTC): at whole days, months or years, as the
 * span asks, no more than about `count`; each with its words ("3 May", "May 2026", "2026").
 */
export function dateTicks(
  low: number,
  high: number,
  count = 5,
): { min: number; max: number; ticks: Array<{ at: number; words: string }> } {
  let min = Math.min(low, high);
  let max = Math.max(low, high);
  if (min === max) {
    min -= DAY;
    max += DAY;
  }
  const span = max - min;
  const ticks: Array<{ at: number; words: string }> = [];
  if (span <= 120 * DAY) {
    const every = Math.max(1, Math.ceil(span / DAY / count));
    const start = Math.ceil(min / DAY) * DAY;
    for (let at = start; at <= max; at += every * DAY) {
      const date = new Date(at);
      ticks.push({ at, words: `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}` });
    }
  } else if (span <= 6 * 365 * DAY) {
    const months = span / (30 * DAY);
    const every = [1, 2, 3, 6, 12].find((each) => months / each <= count) ?? 12;
    const first = new Date(min);
    let year = first.getUTCFullYear();
    let month = first.getUTCMonth() + (first.getUTCDate() === 1 && min % DAY === 0 ? 0 : 1);
    month = Math.ceil(month / every) * every;
    for (;;) {
      year += Math.floor(month / 12);
      month %= 12;
      const at = Date.UTC(year, month, 1);
      if (at > max) break;
      ticks.push({ at, words: `${MONTHS[month]} ${year}` });
      month += every;
    }
  } else {
    const years = span / (365 * DAY);
    const every = [1, 2, 5, 10, 20, 50, 100].find((each) => years / each <= count) ?? 100;
    let year = Math.ceil(new Date(min).getUTCFullYear() / every) * every;
    for (let at = Date.UTC(year, 0, 1); at <= max; at = Date.UTC((year += every), 0, 1))
      if (at >= min) ticks.push({ at, words: String(year) });
  }
  return { min, max, ticks };
}

/** A date's words for the inspection: the day, and the time when it has one. */
export function dateWords(at: number): string {
  const date = new Date(at);
  const day = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
  if (at % DAY === 0) return day;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${day}, ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`;
}

/** The row the keys move the inspection to, from `at` (null: none yet); null for another key. */
export function inspectKey(key: string, at: number | null, rows: number): number | null | "clear" {
  if (rows < 1) return null;
  if (key === "Escape") return at === null ? null : "clear";
  if (key === "Home") return 0;
  if (key === "End") return rows - 1;
  if (key === "ArrowRight" || key === "ArrowDown")
    return at === null ? 0 : Math.min(rows - 1, at + 1);
  if (key === "ArrowLeft" || key === "ArrowUp") return at === null ? rows - 1 : Math.max(0, at - 1);
  return null;
}

/** What a chart says when it has nothing to draw. */
export const CHART_WORDS = {
  nothing: "This table has no column of numbers to chart.",
  noValues: "The rows shown have no numbers in the columns chosen.",
  cut: (shown: number, left: number) =>
    `The chart draws the first ${shown.toLocaleString("en-US")} rows shown; ${left.toLocaleString("en-US")} more are in the table.`,
} as const;
