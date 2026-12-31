// The words of a spreadsheet's preview (F-651): one line over the table for what it doesn't show,
// only what this workbook has, and the sentences for an empty sheet, more sheets than it shows,
// and a workbook that can't be read.

import { MAX_TABLE_ROWS } from "@clawtrate/core";
import type { Sheet, XlsxLeft } from "./xlsx.ts";

const LEFT_OUT: Partial<Record<XlsxLeft, string>> = {
  charts: "charts",
  pictures: "pictures",
  formatting: "formatting",
  "hidden-sheets": "hidden sheets",
  links: "links to other workbooks",
  connections: "data connections",
};

/** "a", "a and b", "a, b and c". */
const listed = (words: string[]) =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

export const XLSX_WORDS = {
  /** What this workbook has that its preview doesn't show; null when it shows everything. */
  left(left: XlsxLeft[], sheet?: Sheet): string | null {
    const sentences: string[] = [];
    if (left.includes("formulas")) sentences.push("Formulas are shown as their saved results.");
    const rows = sheet?.hiddenRows ?? 0;
    const columns = sheet?.hiddenColumns ?? 0;
    const hidden = [];
    if (rows) hidden.push(`${rows} hidden ${rows === 1 ? "row" : "rows"}`);
    if (columns) hidden.push(`${columns} hidden ${columns === 1 ? "column" : "columns"}`);
    if (hidden.length)
      sentences.push(`${listed(hidden)} ${rows + columns === 1 ? "isn't" : "aren't"} shown.`);
    const out = left.flatMap((each) => LEFT_OUT[each] ?? []);
    if (out.length) sentences.push(`This preview leaves out its ${listed(out)}.`);
    if (left.includes("macros")) sentences.push("Its macros never run here.");
    return sentences.length ? sentences.join(" ") : null;
  },
  sheetsCut: (shown: number, total: number) =>
    `This preview shows the first ${shown} of ${total} sheets.`,
  /** In the cell of a formula the file has no result for (#6464), and what a screen reader says there. */
  unsaved: "No saved result",
  unsavedCell: "Formula with no saved result",
  unsavedHeading: (column: number) => `Column ${column}, formula with no saved result`,
  empty: "This sheet is empty.",
  noVisibleValues: "This sheet has no visible values.",
  onlyUnsaved: "The formulas in this sheet have no saved results.",
  unsavedPreview: `The formulas in the first ${MAX_TABLE_ROWS} rows have no saved results. Save gives the whole file.`,
  blankPreview: `The first ${MAX_TABLE_ROWS} rows have no values to show. Save gives the whole file.`,
  unreadable: "This spreadsheet can't be shown here. Save gives the file as it is.",
  sheets: "Sheets",
};
