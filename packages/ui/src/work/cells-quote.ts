// "Ask about this" for the cells selected in a table open in the reader, a CSV or TSV file or a
// spreadsheet's sheet (#1370, F-636): the selected rectangle as a passage of plain text, its first
// line the selected columns' own headings, then a line for each row, the cells separated by tabs.
// Its place is the file's own rows only while the table shows the file's rows in the file's order;
// filtered or sorted, it says how many rows, as shown (`cellsWhere`). Every cell is its text: a
// formula is never worked out, and nothing in a cell is read as markup or as a command, since the
// passage goes as a quoted block and is drawn as text.

import {
  cellsWhere,
  cutTo,
  MAX_QUOTE_CHARS,
  quoteCell,
  quoteTitle,
  type Quote,
} from "@clawtrate/core";
import { createContext } from "react";
import type { KeptCells, ShownAs } from "./read-places.ts";
import { rectOf, type CellRange } from "./table-copy.ts";

/**
 * What a table in a handed-over file may quote with: the file's name, and the reader's own "Ask
 * about this", which keeps the passage with the task, the gateway and the session it was made in.
 * Null where the reader offers no action (a read-only connection, or a workspace file).
 */
export const AskCells = createContext<{
  title: string;
  ask: (quote: Quote) => "added" | "full" | "nowhere";
} | null>(null);

/**
 * Where a table in the reader keeps its selected cells (#3864), each sheet of a spreadsheet its
 * own: the cells kept for it when the file was last open, kept through expanding and closing the
 * viewer, and what keeps the selection as it changes. Null where nothing is kept.
 */
export const KeptRange = createContext<{
  kept: (sheet: string | null) => KeptCells | null;
  keep: (sheet: string | null, cells: KeptCells | null) => void;
  /**
   * The order and filter a table was last shown in while the file is open (#1504), for one drawn
   * again (Source, then Preview, or another sheet and back); forgotten when the file is closed.
   */
  shownAs: (sheet: string | null) => ShownAs | null;
  showAs: (sheet: string | null, shownAs: ShownAs) => void;
  /**
   * The row an answer named (#3880), as the question numbered it (the heading row 1), while the
   * file is still to open at it; then `took`. Null for a sheet, and once taken.
   */
  at?: (sheet: string | null) => number | null;
  took?: () => void;
} | null>(null);

/**
 * The passage the selected cells make. `rows` are the rows the table shows now, in its order;
 * `inFileOrder` says they are the file's own first rows in the file's order (no filter, no sort),
 * so their numbers are the file's.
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
  let text = "";
  const line = (cells: readonly string[]) => {
    for (let column = left; column <= right; column += 1) {
      if (column > left) text += "\t";
      if (text.length > MAX_QUOTE_CHARS) break;
      text += quoteCell(cells[column] ?? "", MAX_QUOTE_CHARS - text.length);
    }
  };
  line(head);
  for (let row = top; row <= bottom && text.length <= MAX_QUOTE_CHARS; row += 1) {
    text += "\n";
    if (text.length <= MAX_QUOTE_CHARS) line(rows[row] ?? []);
  }
  // A tab or line break at either edge can be a whole selected column or row.
  const passage = cutTo(text, MAX_QUOTE_CHARS);
  if (!passage.trim()) return null;
  // A sheet's table starts at its first used cell, so its rows are counted, not numbered.
  const inFileOrder = !filtered && !sorted && sheet === null;
  const where = cellsWhere({
    sheet,
    rows: inFileOrder
      ? // The heading is the file's row 1, the first row under it row 2.
        { first: top + 2, last: bottom + 2 }
      : { count: bottom - top + 1, filtered, sorted },
  });
  return {
    title: quoteTitle(title),
    where,
    text: passage,
    cut: passage !== text,
  };
}
