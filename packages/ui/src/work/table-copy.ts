// Copying from a table open in the reader (F-636): a range of cells as tab-separated text, and the
// rows shown as a Markdown table. Both copy the cells as their text, in the order the table shows
// them; nothing is worked out, trimmed or changed beyond the quoting each form needs. A cell that
// starts with `=`, `+`, `-` or `@` is copied as it stands: it is the person's own file.

import { MAX_COPY_CELLS } from "@clawtrate/core";
import type { Table } from "./table.ts";

/** A cell by its place in the rows the table shows now (not the file's), and its column. */
export type CellAt = { row: number; column: number };

/** A range: the cell it started from and the one it reaches. */
export type CellRange = { anchor: CellAt; focus: CellAt };

/** The rectangle a range covers, its edges included. */
export function rectOf({ anchor, focus }: CellRange) {
  return {
    top: Math.min(anchor.row, focus.row),
    bottom: Math.max(anchor.row, focus.row),
    left: Math.min(anchor.column, focus.column),
    right: Math.max(anchor.column, focus.column),
  };
}

/** Whether `cell` is inside `range`. */
export function inRange(range: CellRange | null, row: number, column: number): boolean {
  if (range === null) return false;
  const { top, bottom, left, right } = rectOf(range);
  return row >= top && row <= bottom && column >= left && column <= right;
}

const plural = (value: number, one: string) =>
  `${value.toLocaleString("en-US")} ${value === 1 ? one : `${one}s`}`;

/** "3 rows, 2 columns". */
export function rangeWords(range: CellRange): string {
  const { top, bottom, left, right } = rectOf(range);
  return `${plural(bottom - top + 1, "row")}, ${plural(right - left + 1, "column")}`;
}

/**
 * Whether what the table copies is part of the file: the reader drew only its first rows
 * (`rowsCut`), or only its first columns.
 */
export const copyIsPart = (table: Table, rowsCut: boolean) =>
  rowsCut || table.widest > table.columns;

/** Whether a copy of `rows` by `columns` cells passes `MAX_COPY_CELLS`. */
export const tooManyCells = (rows: number, columns: number) => rows * columns > MAX_COPY_CELLS;

/** Said when a copy would pass `MAX_COPY_CELLS`: nothing is copied. */
export const TOO_MANY_CELLS = `Too many cells to copy: at most ${MAX_COPY_CELLS.toLocaleString("en-US")}`;

/**
 * A field as spreadsheets read pasted tab-separated text: one holding a tab, a line break or a
 * quote is put in quotes, its quotes written twice, so it lands in one cell; any other as it is.
 */
export const tsvField = (cell: string) =>
  /[\t\n\r"]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;

/**
 * The cells of `range` in `rows` (the rows shown, in their order), tab-separated, a line a row.
 * In a range one column wide an empty cell is written `""`: as an empty line it would be read as
 * no row at all, alone or last.
 */
export function rangeText(rows: string[][], range: CellRange): string {
  const { top, bottom, left, right } = rectOf(range);
  const field = (cell: string) => (cell === "" && left === right ? '""' : tsvField(cell));
  return rows
    .slice(top, bottom + 1)
    .map((row) =>
      Array.from({ length: right - left + 1 }, (_, at) => field(row[left + at] ?? "")).join("\t"),
    )
    .join("\n");
}

/**
 * A cell in a Markdown table: a pipe escaped, a backslash that would escape what follows it written
 * twice (#1514), a line break as `<br>`; nothing else changed. A cell's last backslash stands
 * before the space that ends the cell, and escapes nothing.
 */
export const markdownField = (cell: string) =>
  cell
    .replace(/\\(?=[!-/:-@[-`{-~\r\n])/g, "\\\\")
    .replaceAll("|", "\\|")
    .replace(/\r\n|\r|\n/g, "<br>");

/** The heading and `rows` (the rows shown, in their order) as a Markdown table. */
export function markdownTable(head: string[], rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.map(markdownField).join(" | ")} |`;
  return [line(head), line(head.map(() => "---")), ...rows.map(line)].join("\n");
}
