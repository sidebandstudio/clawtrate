// Sorting and filtering a table open in the reader (F-631): on the rows the reader drew, in
// memory, for the open item only. The file is never changed: Copy and Download give it as it is.

/** Which way a column is sorted. */
export type Direction = "ascending" | "descending";

/** The column a table is sorted by, and which way; null for the file's own order. */
export type Sort = { column: number; direction: Direction } | null;

/** The next sort after a press on `column`'s heading: low to high, high to low, the file's order. */
export function nextSort(sort: Sort, column: number): Sort {
  if (sort?.column !== column) return { column, direction: "ascending" };
  return sort.direction === "ascending" ? { column, direction: "descending" } : null;
}

/** A cell that is a number as written: digits, a sign, a point, an exponent; nothing else. */
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

const filled = (cell: string) => cell.trim() !== "";

/** Whether every filled cell of `column` is a number; a column with none filled is text. */
export function isNumberColumn(rows: string[][], column: number): boolean {
  let any = false;
  for (const row of rows) {
    const cell = row[column] ?? "";
    if (!filled(cell)) continue;
    if (!NUMBER.test(cell.trim())) return false;
    any = true;
  }
  return any;
}

/** Two whole numbers too long for a number to hold apart, in order, read exactly. */
const WHOLE = /^[+-]?\d+$/;
const exactly = (left: string, right: string) =>
  WHOLE.test(left) && WHOLE.test(right) ? Math.sign(Number(BigInt(left) - BigInt(right))) : 0;

/** Text in order with letter case ignored and the digits inside it in number order. */
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "accent" });

/** A cell's line ends as `\n`, as it is drawn: `a\r\nb` sorts as `a\nb` does (#1514). */
const asDrawn = (cell: string) => cell.replace(/\r\n?/g, "\n");

/**
 * `rows` in `sort`'s order: as numbers when the column's every filled cell in `all` (every row
 * shown, filtered or not) is one, otherwise as text. Empty cells go last whichever way, and rows
 * that compare equal keep the order they came in.
 */
export function sortRows(rows: string[][], sort: Sort, all: string[][] = rows): string[][] {
  if (sort === null) return rows;
  const { column, direction } = sort;
  const numbers = isNumberColumn(all, column);
  const way = direction === "ascending" ? 1 : -1;
  return rows.toSorted((a, b) => {
    const left = a[column] ?? "";
    const right = b[column] ?? "";
    const leftEmpty = !filled(left);
    const rightEmpty = !filled(right);
    if (leftEmpty || rightEmpty) return Number(leftEmpty) - Number(rightEmpty);
    const order = numbers
      ? Number(left.trim()) - Number(right.trim()) || exactly(left.trim(), right.trim())
      : collator.compare(asDrawn(left), asDrawn(right));
    return order * way;
  });
}

/** Text with letter case ignored: lower case, and a word-final sigma as any other. */
const folded = (text: string) => text.toLowerCase().replaceAll("ς", "σ");

/** The rows with `query` in any cell, letter case ignored; the query is plain text. */
export function filterRows(rows: string[][], query: string): string[][] {
  const words = folded(query);
  if (!words) return rows;
  return rows.filter((row) => row.some((cell) => folded(cell).includes(words)));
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
