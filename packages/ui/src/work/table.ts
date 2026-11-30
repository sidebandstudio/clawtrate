// A table file a bot handed over (CSV, TSV), read as RFC 4180 reads one: fields between
// delimiters, records between line ends; a field in double quotes may hold the delimiter, a line
// end, and a quote written twice; an empty field is an empty cell. Only the text the pane's
// preview already cut (`previewOf`) is read, and only `MAX_TABLE_ROWS` rows and
// `MAX_TABLE_COLUMNS` columns of it are kept; the rest is counted, never held.

import { MAX_TABLE_COLUMNS, MAX_TABLE_ROWS } from "@clawtrate/core";

export type Table = {
  /** The rows drawn, the first one the header, each with exactly `columns` cells. */
  rows: string[][];
  /** The columns drawn: the widest kept row's, at most `MAX_TABLE_COLUMNS`. */
  columns: number;
  /** Every row the text holds, kept or not. */
  totalRows: number;
  /** The widest kept row's cells, drawn or not. */
  widest: number;
};

/** Where the unquoted part of a field that starts at `from` ends: its delimiter, a line end, or the text's end. */
function fieldEnd(text: string, from: number, delimiter: number): number {
  for (let at = from; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code === delimiter || code === 0x0a || code === 0x0d) return at;
  }
  return text.length;
}

/**
 * The table `text` holds, with `delimiter` between its fields ("," for CSV, a tab for TSV). A
 * record ends at `\r\n`, `\r` or `\n`; a line end that ends the text starts no record. Where the
 * text breaks the RFC's form, it is read as written: a quote inside an unquoted field is a quote,
 * what follows a closing quote up to the delimiter stays in the field, and a quote that never
 * closes takes the rest of the text (as when the preview was cut inside it).
 */
export function tableOf(text: string, delimiter: "," | "\t"): Table {
  const split = delimiter.charCodeAt(0);
  const rows: string[][] = [];
  let totalRows = 0;
  let widest = 0;
  let cells: string[] = [];
  let count = 0;
  const kept = () => totalRows < MAX_TABLE_ROWS;
  const endField = (value: string) => {
    if (kept() && count < MAX_TABLE_COLUMNS) cells.push(value);
    count += 1;
  };
  const endRow = () => {
    if (kept()) {
      rows.push(cells);
      widest = Math.max(widest, count);
    }
    totalRows += 1;
    cells = [];
    count = 0;
  };
  let at = 0;
  while (at < text.length) {
    let value = "";
    if (text.charCodeAt(at) === 0x22) {
      at += 1;
      for (;;) {
        const quote = text.indexOf('"', at);
        if (quote === -1) {
          value += text.slice(at);
          at = text.length;
          break;
        }
        value += text.slice(at, quote);
        at = quote + 1;
        // A quote written twice is one quote in the field; one alone closes it.
        if (text.charCodeAt(at) !== 0x22) break;
        value += '"';
        at += 1;
      }
    }
    const end = fieldEnd(text, at, split);
    value += text.slice(at, end);
    at = end;
    endField(value);
    if (at >= text.length) {
      endRow();
      break;
    }
    if (text.charCodeAt(at) === split) {
      at += 1;
      // A delimiter that ends the text ends one more, empty, field.
      if (at === text.length) {
        endField("");
        endRow();
      }
      continue;
    }
    at += text.charCodeAt(at) === 0x0d && text.charCodeAt(at + 1) === 0x0a ? 2 : 1;
    endRow();
  }
  const columns = Math.min(widest, MAX_TABLE_COLUMNS);
  for (const row of rows) while (row.length < columns) row.push("");
  return { rows, columns, totalRows, widest };
}

/** The delimiter of a table file, by its media type or its extension; null when it isn't one. */
export function tableDelimiter(extension: string, mimeType: string | null): "," | "\t" | null {
  if (mimeType === "text/tab-separated-values" || extension === "tsv") return "\t";
  if (mimeType === "text/csv" || extension === "csv") return ",";
  return null;
}
