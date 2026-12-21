// "Ask about this" for the cells selected in a table open in the reader, a CSV or TSV file or a
// spreadsheet's sheet (#1370, F-636): the selected rectangle as a passage of plain text, its first
// line the selected columns' own headings, then a line for each row, the cells separated by tabs.
// Its place is the file's own rows only while the table shows the file's rows in the file's order;
// filtered or sorted, it says how many rows, as shown (`cellsWhere`). Every cell is its text: a
// formula is never worked out, and nothing in a cell is read as markup or as a command, since the
// passage goes as a quoted block and is drawn as text.

import { cellsWhere, MAX_QUOTE_CHARS, quoteOf, type Quote } from "@clawtrate/core";
import { createContext } from "react";
import type { KeptCells } from "./read-places.ts";
import { rectOf, type CellRange } from "./table-copy.ts";

/**
 * What a table in a handed-over file may quote with: the file's name, the reader's own "Ask about
 * this", which keeps the passage with the task, the gateway and the session it was made in, and
 * the passages waiting in that task's message field now. Null where the reader offers no action (a
 * read-only connection, or a workspace file).
 */
export const AskCells = createContext<{
  title: string;
  ask: (quote: Quote) => "added" | "full" | "nowhere";
  held: readonly Quote[];
} | null>(null);

/**
 * Whether `quote` is waiting in the message field: a passage of the same item, place and text.
 * Removed from the field, it is not, and the same cells can be quoted again (#3864).
 */
export const isHeld = (held: readonly Quote[], quote: Quote): boolean =>
  held.some(
    (each) => each.title === quote.title && each.where === quote.where && each.text === quote.text,
  );

/**
 * Where a table in the reader keeps its selected cells (#3864), each sheet of a spreadsheet its
 * own: the cells kept for it when the file was last open, kept through expanding and closing the
 * viewer, and what keeps the selection as it changes. Null where nothing is kept.
 */
export const KeptRange = createContext<{
  kept: (sheet: string | null) => KeptCells | null;
  keep: (sheet: string | null, cells: KeptCells | null) => void;
} | null>(null);

/** A cell on one line: its line breaks and tabs as spaces, so each row stays one line. */
const flat = (cell: string) => cell.replace(/[\t\r\n]+/g, " ");

/**
 * The passage the selected cells make. `rows` are the rows the table shows now, in its order;
 * `inFileOrder` says they are the file's own first rows in the file's order (no filter, no sort),
 * so their numbers are the file's. Only as much text is collected as one passage can carry: past
 * it, `quoteOf` cuts it and says so.
 */
export function cellsQuote({
  title,
  sheet = null,
  head,
  rows,
  range,
  filtered,
  sorted,
}: {
  title: string;
  sheet?: string | null;
  head: readonly string[];
  rows: readonly (readonly string[])[];
  range: CellRange;
  filtered: boolean;
  sorted: boolean;
}): Quote | null {
  const { top, bottom, left, right } = rectOf(range);
  const line = (cells: readonly string[]) =>
    Array.from({ length: right - left + 1 }, (_, at) => flat(cells[left + at] ?? "")).join("\t");
  let text = line(head);
  for (let row = top; row <= bottom && text.length <= MAX_QUOTE_CHARS; row += 1)
    text += `\n${line(rows[row] ?? [])}`;
  // A sheet's table starts at its first used cell, so its rows are counted, not numbered.
  const inFileOrder = !filtered && !sorted && sheet === null;
  const where = cellsWhere({
    sheet,
    rows: inFileOrder
      ? // The heading is the file's row 1, the first row under it row 2.
        { first: top + 2, last: bottom + 2 }
      : { count: bottom - top + 1, filtered, sorted },
  });
  return quoteOf(text, title, where);
}
