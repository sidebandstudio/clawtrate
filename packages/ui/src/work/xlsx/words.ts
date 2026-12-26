// The words of a spreadsheet's preview (F-651): one line over the table for what it doesn't show,
// only what this workbook has, and the sentences for an empty sheet, more sheets than it shows,
// and a workbook that can't be read.

import { MAX_TABLE_ROWS } from "@clawtrate/core";
import type { XlsxLeft } from "./xlsx.ts";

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
  left(left: XlsxLeft[]): string | null {
    const sentences: string[] = [];
    if (left.includes("formulas")) sentences.push("Formulas are shown as their saved results.");
    const out = left.flatMap((each) => LEFT_OUT[each] ?? []);
    if (out.length) sentences.push(`This preview leaves out its ${listed(out)}.`);
    if (left.includes("macros")) sentences.push("Its macros never run here.");
    return sentences.length ? sentences.join(" ") : null;
  },
  sheetsCut: (shown: number, total: number) =>
    `This preview shows the first ${shown} of ${total} sheets.`,
  empty: "This sheet is empty.",
  blankPreview: `The first ${MAX_TABLE_ROWS} rows have no values to show. Save gives the whole file.`,
  unreadable: "This spreadsheet can't be shown here. Save gives the file as it is.",
  sheets: "Sheets",
};
