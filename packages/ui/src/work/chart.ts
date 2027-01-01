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
import { amountOf, numberReader } from "./table-order.ts";

/** What a column holds: numbers, dates (written as the ISO form), text, or nothing at all. */
export type ColumnKind = "number" | "date" | "text" | "empty";

/** Bars or a line. */
export type ChartKind = "bars" | "line";

/** The x of a chart drawn by the rows' numbers, for a table whose only column holds the values. */
export const ROW_NUMBER = -1;

/** What the person chose to draw: the kind, the column of categories or x values, the columns of values. */
export type ChartChoice = { kind: ChartKind; x: number; values: number[] };

/** Cells that say a value is missing: drawn as a gap, never as zero. */
const GAP_WORDS = new Set([
  "",
  "-",
  "–",
  "—",
  "n/a",
  "na",
  "nan",
  "null",
  "none",
  "?",
  "inf",
  "-inf",
  "+inf",
  "infinity",
  "-infinity",
  "+infinity",
]);

/** A cell's amount, when it is plain, money or a percentage: "12 km" is words to a chart. */
const charted = (cell: string) => {
  const amount = amountOf(cell);
  return amount && /^(?:\p{Sc}|%)?$/u.test(amount.unit) ? amount : null;
};
/** A date as the ISO form, with a time or not: what a sheet's dates are written as. */
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * Whether a cell says its value is missing: a gap word, or a number too large or too small for the
 * device to hold (`1e400`, `1e-400`), which is drawn as no value rather than taking the column's
 * numbers.
 */
export const isGap = (cell: string): boolean => {
  const text = cell.trim();
  if (GAP_WORDS.has(text.toLowerCase())) return true;
  return charted(text) !== null && numberOf(text) === null;
};

/** A cell's number, or null when it isn't one or the device can't hold it (a gap). */
export function numberOf(cell: string): number | null {
  const text = charted(cell)?.digits;
  if (text === undefined) return null;
  const value = Number(text);
  // Too small to hold, it would read as zero, which is another number.
  if (value === 0 && /^[^eE]*[1-9]/.test(text)) return null;
  return Number.isFinite(value) ? value : null;
}

/** Midnight UTC without Date.UTC's adjustment of years 0 to 99 into the 1900s. */
function utcDay(year: number, month = 0, day = 1): number {
  return new Date(0).setUTCFullYear(year, month, day);
}

/** A cell's date as milliseconds since 1970 (UTC), or null: a day that isn't in the calendar is none. */
export function dateOf(cell: string): number | null {
  const text = cell.trim();
  if (!ISO_DATE.test(text)) return null;
  const [year, month, day] = text.slice(0, 10).split("-").map(Number) as [number, number, number];
  const real = new Date(utcDay(year, month - 1, day));
  if (real.getUTCMonth() !== month - 1 || real.getUTCDate() !== day) return null;
  const clock = /[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(text);
  if (clock && (Number(clock[1]) > 23 || Number(clock[2]) > 59 || Number(clock[3] ?? 0) > 59))
    return null;
  // A date alone is midnight UTC; with a time and no zone, the time as written, in UTC.
  const zoned = /[zZ]|[+-]\d{2}:?\d{2}$/.test(text.slice(10));
  const iso = text.replace(" ", "T");
  const value = Date.parse(iso.length === 10 || zoned ? iso : `${iso}Z`);
  return Number.isFinite(value) ? value : null;
}

/**
 * What each column holds: numbers when every cell that isn't a gap is a number, and one is;
 * dates likewise; text when any other cell has words; empty when every cell is a gap.
 */
export function columnKinds(rows: readonly (readonly string[])[], columns: number): ColumnKind[] {
  return Array.from({ length: columns }, (_, column) => {
    const read = numberReader(rows, column);
    let numbers = 0;
    const units = new Set<string>();
    let dates = 0;
    let other = 0;
    for (const row of rows) {
      const cell = read(row[column] ?? "");
      if (isGap(cell)) continue;
      if (dateOf(cell) !== null) dates += 1;
      else if (numberOf(cell) !== null) {
        numbers += 1;
        units.add(charted(cell)!.unit);
      } else other += 1;
    }
    // Percentages and plain numbers, or two currencies, are on two scales (10% and 0.3): not charted.
    if (other > 0 || units.size > 1 || (numbers > 0 && dates > 0)) return "text";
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
  const other = kinds.findIndex((kind, at) => at !== value && kind !== "empty");
  // One column of numbers and nothing else, or only empty columns: bars by the rows' numbers.
  const x = labelled >= 0 ? labelled : other >= 0 ? other : ROW_NUMBER;
  return { kind: kinds[x] === "date" ? "line" : "bars", x, values: [value] };
}

/** The columns a choice may draw as values: numbers alone, never the x column. */
export const valueColumns = (kinds: readonly ColumnKind[], x: number): number[] =>
  kinds.flatMap((kind, at) => (kind === "number" && at !== x ? [at] : []));

/**
 * The columns a line's x may be: dates first, then numbers, each in the table's order; only those
 * that leave a column of numbers to draw along them. None: no line can be drawn.
 */
export const lineXColumns = (kinds: readonly ColumnKind[]): number[] =>
  [
    ...kinds.flatMap((kind, at) => (kind === "date" ? [at] : [])),
    ...kinds.flatMap((kind, at) => (kind === "number" ? [at] : [])),
  ].filter((x) => valueColumns(kinds, x).length > 0);

/**
 * The choice after the kind changes: a line along the first column it may go along, keeping the
 * values chosen that aren't that column, else the first column of numbers left; bars as they were.
 */
export function choiceForKind(
  kinds: readonly ColumnKind[],
  choice: ChartChoice,
  kind: ChartKind,
): ChartChoice | null {
  if (kind === "bars") return { ...choice, kind };
  const xs = lineXColumns(kinds);
  if (xs.length === 0) return null;
  const x = xs.includes(choice.x) ? choice.x : xs[0]!;
  return { kind, ...withX(kinds, choice, x) };
}

/** The x and values after the x changes: the values chosen that remain, else the first column left. */
export function withX(
  kinds: readonly ColumnKind[],
  choice: ChartChoice,
  x: number,
): Omit<ChartChoice, "kind"> {
  const kept = choice.values.filter((column) => column !== x);
  const first = valueColumns(kinds, x)[0];
  return { x, values: kept.length > 0 ? kept : first === undefined ? [] : [first] };
}

/** A label kept to `MAX_CHART_LABEL_CHARS`, cut with an ellipsis; the whole one is the row's. */
export const shortLabel = (label: string): string =>
  label.length > MAX_CHART_LABEL_CHARS ? `${label.slice(0, MAX_CHART_LABEL_CHARS - 1)}…` : label;

/** One row of the chart: its label as written, kept short, its x for a line, and its values. */
export type ChartRow = {
  label: string;
  /** The label in full, for the inspection and the text alternative. */
  whole: string;
  /** Each value's cell as written ("10%", "1e-12"), for the inspection and the text alternative. */
  cells: string[];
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
 * `all` is every row, filtered or not: how a column writes its decimals is read from them.
 */
export function chartData(
  head: readonly string[],
  rows: readonly (readonly string[])[],
  kinds: readonly ColumnKind[],
  choice: ChartChoice,
  all: readonly (readonly string[])[] = rows,
): ChartData {
  const series = choice.values
    .filter((column) => kinds[column] === "number" && column !== choice.x)
    .slice(0, MAX_CHART_SERIES);
  const most = Math.min(MAX_CHART_ROWS, Math.floor(MAX_CHART_POINTS / Math.max(1, series.length)));
  const xIsDate = kinds[choice.x] === "date";
  const readX = numberReader(all, choice.x);
  const readers = series.map((column) => numberReader(all, column));
  let drawn = rows.map((row, index) => {
    const whole = choice.x === ROW_NUMBER ? String(index + 1) : (row[choice.x] ?? "");
    const x = choice.kind === "line" ? (xIsDate ? dateOf(whole) : numberOf(readX(whole))) : null;
    const cells = series.map((column) => (row[column] ?? "").trim());
    return {
      label: shortLabel(whole),
      whole,
      x,
      cells,
      values: cells.map((cell, index) => numberOf(readers[index]!(cell))),
    };
  });
  if (choice.kind === "line")
    drawn = drawn.filter((row) => row.x !== null).sort((a, b) => a.x! - b.x!);
  return {
    kind: choice.kind,
    xName: choice.x === ROW_NUMBER ? "Row" : (head[choice.x] ?? ""),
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
  if (!Number.isFinite(min) || !Number.isFinite(max))
    return { min: 0, max: 1, ticks: [0, 1], step: 1 };
  if (withZero) {
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  // Worked in units of a power of ten near the values, so neither the largest nor the smallest
  // numbers a cell can hold overflow or vanish on the way.
  const size = Math.max(Math.abs(min), Math.abs(max));
  let unit = size > 0 ? 10 ** Math.floor(Math.log10(size)) : 1;
  if (!(unit > 0) || !Number.isFinite(unit)) unit = size > 0 ? size : 1;
  let a = min / unit;
  let b = max / unit;
  if (a === b) {
    const room = a === 0 ? 1 : Math.abs(a) / 2;
    a -= room;
    b += room;
    if (withZero && low >= 0 && high >= 0) a = Math.max(0, a);
    if (withZero && low <= 0 && high <= 0) b = Math.min(0, b);
    // Only zeros: from zero to one.
    if (a === b) b = a + 1;
  }
  const rough = (b - a) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step =
    [1, 2, 5, 10].map((each) => each * power).find((each) => each >= rough) ?? 10 * power;
  const first = Math.floor(a / step) * step;
  const last = Math.ceil(b / step) * step;
  const ticks: number[] = [];
  for (let at = 0; first + at * step <= last + step / 2 && ticks.length <= 50; at += 1) {
    const tick = roundTo((first + at * step) * unit, step * unit);
    if (Number.isFinite(tick)) ticks.push(tick);
  }
  const from = first * unit;
  const to = last * unit;
  return {
    min: Number.isFinite(from) ? from : min,
    max: Number.isFinite(to) ? to : max,
    ticks,
    // A step below the smallest number a value can hold is that number: never zero.
    step: step * unit || Number.MIN_VALUE,
  };
}

/**
 * Where `value` sits between `min` and `max`, as a share from 0 to 1: worked divided first, so
 * values at the ends of what a number can hold never overflow on the way.
 */
export function shareOf(value: number, min: number, max: number): number {
  const size = Math.max(Math.abs(min), Math.abs(max), Math.abs(value)) || 1;
  const span = max / size - min / size;
  return span > 0 ? (value / size - min / size) / span : 0.5;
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
  if (size >= 1e15) return value.toExponential(1);
  if (size >= 1e6) {
    // As many decimals as tell this tick from the next: 1.02M and 1.04M, never 1M twice.
    const unit = size >= 1e12 ? 1e12 : size >= 1e9 ? 1e9 : 1e6;
    const decimals = Math.min(6, Math.max(1, Math.ceil(Math.log10(unit / step) - 1e-9)));
    return new Intl.NumberFormat("en-US", {
      notation: "compact",
      maximumFractionDigits: decimals,
    }).format(value);
  }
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
      const at = utcDay(year, month);
      if (at > max) break;
      ticks.push({ at, words: `${MONTHS[month]} ${year}` });
      month += every;
    }
  } else {
    const years = span / (365 * DAY);
    const every = [1, 2, 5, 10, 20, 50, 100].find((each) => years / each <= count) ?? 100;
    let year = Math.ceil(new Date(min).getUTCFullYear() / every) * every;
    for (let at = utcDay(year); at <= max; at = utcDay((year += every)))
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
  cannotDraw: "These values are too far apart to draw on one scale.",
  noValues: "The rows shown have no numbers in the columns chosen.",
  cut: ({ kind, rows, left }: ChartData) => {
    const shown = rows.length.toLocaleString("en-US");
    const more = left.toLocaleString("en-US");
    return kind === "line"
      ? `The chart draws the first ${shown} rows along the horizontal axis, leaving ${more} more in the table.`
      : `The chart draws the first ${shown} rows shown; ${more} more are in the table.`;
  },
} as const;

/** Characters that turn the direction text is drawn in, shown as what they are. */
const DIRECTION_CONTROLS = /[؜‎‏‪-‮⁦-⁩]/g;

/**
 * A label or a name as the chart draws it: a character that would turn the direction of what
 * follows is shown as its code (`⟨U+202E⟩`), so `123` is never drawn `321`.
 */
export const shownText = (text: string): string =>
  text.replace(
    DIRECTION_CONTROLS,
    (control) => `⟨U+${control.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );

/** The width a text takes on an axis, in pixels: measured where the page can, else estimated. */
export type Measure = (text: string) => number;

/** About the width of a character of an axis label at 11 px: the estimate with nothing to measure. */
export const estimate: Measure = (text) => [...text].length * 6.4;

/** The text cut to fit `room` pixels with an ellipsis; whole when it fits. */
export function fitText(text: string, room: number, measure: Measure): string {
  if (measure(text) <= room) return text;
  const chars = [...text];
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (measure(`${chars.slice(0, mid).join("")}…`) <= room) low = mid;
    else high = mid - 1;
  }
  return low === 0 ? "" : `${chars.slice(0, low).join("")}…`;
}

/** Where everything of a chart is drawn, in pixels of its SVG. */
export type Geometry = {
  width: number;
  height: number;
  left: number;
  top: number;
  plotWidth: number;
  plotHeight: number;
  yTicks: Array<{ y: number; words: string; zero: boolean }>;
  xTicks: Array<{ x: number; words: string }>;
  /** Each row's x: its band's middle (bars), its value's place (a line). */
  xs: number[];
  bars: Array<{ x: number; y: number; width: number; height: number; series: number; row: number }>;
  lines: Array<{
    series: number;
    paths: string[];
    /** A point alone between gaps has its marker always, or it would not show at all. */
    points: Array<{ x: number; y: number; row: number; alone: boolean }>;
  }>;
};

/** Room kept between a label under the bars and the chart's own edges, in pixels. */
const LABEL_EDGE = 2;

/** The least width of a bar, in pixels: narrower, bars can't be told apart (#1584). */
export const MIN_BAR = 4;

/** The chart's height for a width: wide enough to read, never taller than the pane wants. */
export const chartHeight = (width: number): number =>
  Math.round(Math.min(340, Math.max(220, width * 0.5)));

/**
 * Where a chart of `data` is drawn at `width`, or wider when its bars need it, each at least
 * `MIN_BAR`: its ticks, fitted to the room they have by their measured widths; its bars or its
 * lines, each place worked as a share of the scale first; and null when any number of it isn't
 * finite, so a chart that can't be drawn right isn't drawn.
 */
export function chartLayout(
  data: ChartData,
  width: number,
  measure: Measure = estimate,
): Geometry | null {
  const height = chartHeight(width);
  const all = data.rows.flatMap((row) =>
    row.values.filter((value): value is number => value !== null),
  );
  if (all.length === 0) return null;
  const y = numberTicks(Math.min(...all), Math.max(...all), 5, data.kind === "bars");
  const yWords = y.ticks.map((tick) => tickWords(tick, y.step));
  const left = Math.ceil(Math.max(0, ...yWords.map(measure))) + 12;
  const top = 10;
  const bottom = 30;
  const right = 12;
  const count = data.rows.length;
  const series = data.series.length;
  const between = series > 1 ? 2 : 0;
  // The part of a row's band its bars take; the rest keeps them from the next row's.
  const taken = 0.8;
  const needed = data.kind === "bars" ? (count * series * (MIN_BAR + between)) / taken : 0;
  const plotWidth = Math.max(10, width - left - right, Math.ceil(needed));
  const plotHeight = Math.max(10, height - top - bottom);
  const yAt = (value: number) => top + plotHeight * (1 - shareOf(value, y.min, y.max));
  const band = plotWidth / Math.max(1, count);
  let xs: number[];
  let xTicks: Geometry["xTicks"];
  if (data.kind === "line") {
    const values = data.rows.map((row) => row.x!);
    if (data.xIsDate) {
      const ticks = dateTicks(Math.min(...values), Math.max(...values));
      xs = values.map((x) => left + plotWidth * shareOf(x, ticks.min, ticks.max));
      xTicks = ticks.ticks.map((tick) => ({
        x: left + plotWidth * shareOf(tick.at, ticks.min, ticks.max),
        words: tick.words,
      }));
    } else {
      const ticks = numberTicks(Math.min(...values), Math.max(...values), 5);
      xs = values.map((x) => left + plotWidth * shareOf(x, ticks.min, ticks.max));
      xTicks = ticks.ticks.map((tick) => ({
        x: left + plotWidth * shareOf(tick, ticks.min, ticks.max),
        words: tickWords(tick, ticks.step),
      }));
    }
    // Ticks that would run into each other are left out, by their measured widths.
    let last = -Infinity;
    xTicks = xTicks.filter((tick) => {
      const half = measure(tick.words) / 2;
      if (tick.x - half < last + 6) return false;
      last = tick.x + half;
      return true;
    });
  } else {
    xs = data.rows.map((_, row) => left + band * (row + 0.5));
    // A label under every bar it fits under, else under every few, each cut to its room.
    const widest = Math.max(
      24,
      ...data.rows.map((row) => Math.min(measure(shownText(row.label)), 90)),
    );
    const every = Math.max(1, Math.ceil((widest + 8) / band));
    const room = Math.max(12, band * every - 6);
    xTicks = data.rows.flatMap((row, index) =>
      index % every === 0
        ? [{ x: xs[index]!, words: fitText(shownText(row.label), room, measure) }]
        : [],
    );
    // The first label starts inside the chart, and is cut where it would meet the second.
    const [first, second] = xTicks;
    if (first && first.x - measure(first.words) / 2 < LABEL_EDGE) {
      const end = second ? second.x - measure(second.words) / 2 - 6 : Infinity;
      const label = shownText(data.rows[0]!.label);
      first.words = fitText(label, Math.min(room, end - LABEL_EDGE), measure);
      first.x = LABEL_EDGE + measure(first.words) / 2;
    }
  }
  const zero = yAt(Math.max(y.min, Math.min(y.max, 0)));
  const bars: Geometry["bars"] = [];
  const lines: Geometry["lines"] = [];
  if (data.kind === "bars") {
    const group = band * taken;
    const each = Math.max(1, group / series - between);
    data.rows.forEach((row, index) =>
      row.values.forEach((value, s) => {
        if (value === null) return;
        const to = yAt(value);
        bars.push({
          x: left + band * index + (band - group) / 2 + s * (group / series),
          y: Math.min(to, zero),
          width: each,
          height: Math.max(1, Math.abs(zero - to)),
          series: s,
          row: index,
        });
      }),
    );
  } else {
    for (let s = 0; s < series; s += 1) {
      const paths: string[] = [];
      const points: Geometry["lines"][number]["points"] = [];
      let run: Array<{ x: number; y: number; row: number }> = [];
      const close = () => {
        if (run.length > 0)
          paths.push(
            run
              .map((point, at) => `${at ? "L" : "M"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
              .join(""),
          );
        for (const point of run) points.push({ ...point, alone: run.length === 1 });
        run = [];
      };
      data.rows.forEach((row, index) => {
        const value = row.values[s];
        if (value === null || value === undefined) close();
        else run.push({ x: xs[index]!, y: yAt(value), row: index });
      });
      close();
      lines.push({ series: s, paths, points });
    }
  }
  // A chart wider than its room scrolls to its last label's end.
  const last = xTicks.at(-1);
  const wide = left + plotWidth + right > width;
  const labelled = wide && last ? Math.ceil(last.x + measure(last.words) / 2) + LABEL_EDGE : 0;
  const geometry: Geometry = {
    width: Math.max(width, left + plotWidth + right, labelled),
    height,
    left,
    top,
    plotWidth,
    plotHeight,
    yTicks: y.ticks.map((tick, index) => ({
      y: yAt(tick),
      words: yWords[index]!,
      zero: tick === 0,
    })),
    xTicks,
    xs,
    bars,
    lines,
  };
  return finiteGeometry(geometry) ? geometry : null;
}

/**
 * Whether every number of a drawing, and every number in its `paths`, is finite. Its words are the
 * file's own, and may say "Infinity" (#1584).
 */
export function finiteGeometry(value: unknown, path = false): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return !path || !/NaN|Infinity/.test(value);
  if (Array.isArray(value)) return value.every((each) => finiteGeometry(each, path));
  if (value && typeof value === "object")
    return Object.entries(value).every(([name, each]) => finiteGeometry(each, name === "paths"));
  return true;
}
