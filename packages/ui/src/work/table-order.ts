// Sorting and filtering a table open in the reader (F-631): on the rows the reader drew, in
// memory, for the open item only. The file is never changed: Copy and Download give it as it is.

import { folded } from "../menu-rows.ts";

/** Which way a column is sorted. */
export type Direction = "ascending" | "descending";

/** The column a table is sorted by, and which way; null for the file's own order. */
export type Sort = { column: number; direction: Direction } | null;

/** The next sort after a press on `column`'s heading: low to high, high to low, the file's order. */
export function nextSort(sort: Sort, column: number): Sort {
  if (sort?.column !== column) return { column, direction: "ascending" };
  return sort.direction === "ascending" ? { column, direction: "descending" } : null;
}

/**
 * A number as a table writes one or a spreadsheet's format draws one: a sign or brackets for a loss
 * on either side of a currency sign, thousands commas, an exponent, and a unit after it.
 */
const AMOUNT =
  /^([+(-]?)(\p{Sc}?) ?([+(-]?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)((?:[eE][+-]?\d+)?)( ?[^\d()+-]*)(\)?)$/u;

/** A cell's number, in plain digits, and its unit ("$", "%", "USD"); null when it isn't one. */
export function amountOf(cell: string): { digits: string; unit: string } | null {
  const text = cell.trim();
  // An accounting format draws zero as "$-".
  if (/^\p{Sc}-$/u.test(text)) return { digits: "0", unit: text[0]! };
  const match = AMOUNT.exec(text);
  if (!match) return null;
  const [, before, currency, after, number, exponent, unit, close] = match;
  const sign = before! + after!;
  if (sign.length > 1 || (sign === "(") !== (close === ")")) return null;
  const digits = number!.replaceAll(",", "") + exponent;
  return { digits: (sign && sign !== "+" ? "-" : "") + digits, unit: currency! + unit!.trim() };
}

const readable = (cell: string) => amountOf(cell) !== null;

/** "1.234,56" and "1 234,56" as "1,234.56". */
const pointed = (cell: string) =>
  cell
    .replace(/(?<=\d)[ \u00a0\u202f](?=\d{3}(?!\d))/gu, "")
    .replace(/[.,]/g, (mark) => (mark === "," ? "." : ","));

/**
 * How to read the numbers of `column`, for `amountOf`: as written, or from a decimal comma where some
 * cell is a number only that way and none is one only as written. A lone "1,234" is over a thousand.
 */
export function numberReader(
  rows: readonly (readonly string[])[],
  column: number,
): (cell: string) => string {
  let comma = false;
  for (const row of rows) {
    const cell = row[column] ?? "";
    const either = readable(pointed(cell));
    if (readable(cell)) {
      if (!either) return String;
    } else if (either && cell.includes(",")) comma = true;
  }
  return comma ? pointed : String;
}

/** Cells that say a value is missing: a gap in a chart, never zero, and last in a column of numbers. */
export const GAP_WORDS = new Set([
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

/** A lone dash: zero, as many formats draw it, in a column of numbers. */
const isDash = (cell: string) => cell.trim() === "-";

const filled = (cell: string) => cell.trim() !== "";
/** Whether a cell of a column of numbers holds one, or the dash that stands for zero. */
const given = (cell: string) => isDash(cell) || !GAP_WORDS.has(cell.trim().toLowerCase());

/**
 * Whether every cell of `column` that isn't empty or said to be missing is a number in one unit; a
 * column with none is text.
 */
export function isNumberColumn(rows: string[][], column: number): boolean {
  const read = numberReader(rows, column);
  let unit: string | undefined;
  for (const row of rows) {
    const cell = read(row[column] ?? "");
    if (isDash(cell) || !given(cell)) continue;
    const amount = amountOf(cell);
    if (!amount || (unit ??= amount.unit) !== amount.unit) return false;
  }
  return unit !== undefined;
}

/** Two whole numbers too long for a number to hold apart, in order, read exactly. */
const WHOLE = /^[+-]?\d+$/;
const exactly = (left: string, right: string) =>
  WHOLE.test(left) && WHOLE.test(right) ? Math.sign(Number(BigInt(left) - BigInt(right))) : 0;

/** Text in order with letter case ignored and the digits inside it in number order. */
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "accent" });

/**
 * `rows` in `sort`'s order: as numbers when the column's every filled cell in `all` (every row
 * shown, filtered or not) is one or says it is missing, otherwise as text. Empty and missing ones
 * go last whichever way, and rows that compare equal keep the order they came in.
 */
export function sortRows(rows: string[][], sort: Sort, all: string[][] = rows): string[][] {
  if (sort === null) return rows;
  const { column, direction } = sort;
  const numbers = isNumberColumn(all, column);
  const read = numberReader(all, column);
  const way = direction === "ascending" ? 1 : -1;
  return rows.toSorted((a, b) => {
    const left = a[column] ?? "";
    const right = b[column] ?? "";
    const leftEmpty = numbers ? !given(left) : !filled(left);
    const rightEmpty = numbers ? !given(right) : !filled(right);
    if (leftEmpty || rightEmpty) return Number(leftEmpty) - Number(rightEmpty);
    if (!numbers) return collator.compare(left, right) * way;
    const first = amountOf(read(left))?.digits ?? "0";
    const second = amountOf(read(right))?.digits ?? "0";
    return (Number(first) - Number(second) || exactly(first, second)) * way;
  });
}

/** `folded`, with a word-final sigma as any other. */
const cellFolded = (text: string) => folded(text).replaceAll("ς", "σ");

/** The rows with `query` in any cell, compared as `cellFolded` has them; the query is plain text. */
export function filterRows(rows: string[][], query: string): string[][] {
  const words = cellFolded(query);
  if (!words) return rows;
  return rows.filter((row) => row.some((cell) => cellFolded(cell).includes(words)));
}

const count = (value: number) => value.toLocaleString("en-US");
const rows = (value: number) => `${count(value)} ${value === 1 ? "row" : "rows"}`;

/**
 * The count beside "Filter rows": "340 rows", "12 of 340 rows"; of a table the reader shows only
 * part of, "499 rows shown", "12 of 499 rows shown".
 */
export function rowCount(shown: number, total: number, filtering: boolean, partial: boolean) {
  const all = `${rows(total)}${partial ? " shown" : ""}`;
  return filtering ? `${count(shown)} of ${all}` : all;
}

/** Said in place of the rows when the filter leaves none. */
export const NO_ROWS = "No rows match";
