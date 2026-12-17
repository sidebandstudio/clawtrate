// The words of a Word document's preview (F-650): one line over the text for what it doesn't
// show, only what this file has, and the sentences for a cut document and one that can't be read.

import type { Left } from "./docx.ts";

const LEFT_OUT: Partial<Record<Left, string>> = {
  headers: "headers",
  footers: "footers",
  comments: "comments",
  "text-boxes": "text boxes",
  shapes: "drawn shapes",
  charts: "charts",
  diagrams: "diagrams",
  equations: "equations",
  objects: "embedded objects",
  "linked-pictures": "pictures kept outside the file",
  "other-pictures": "pictures it can't draw",
};

/** "a", "a and b", "a, b and c". */
const listed = (words: string[]) =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

export const DOCX_WORDS = {
  /** What this document has that its preview doesn't show; null when it shows everything. */
  left(left: Left[]): string | null {
    const sentences: string[] = [];
    if (left.includes("changes")) sentences.push("Tracked changes are shown as accepted.");
    const out = left.flatMap((each) => LEFT_OUT[each] ?? []);
    if (out.length) sentences.push(`This preview leaves out its ${listed(out)}.`);
    if (left.includes("some-comments")) sentences.push("Some comments could not be shown.");
    if (left.includes("macros")) sentences.push("Its macros never run here.");
    return sentences.length ? sentences.join(" ") : null;
  },
  cut: "This preview shows the first part of the document, the most it draws; Save gives the whole file.",
  unreadable: "This Word document can't be shown here. Save gives the file as it is.",
  /** A picture's text when the document gives it none. */
  picture: "A picture in the document",
  notes: "Notes",
  /** A sheet's name: one for each page the file breaks to. */
  page: (n: number, of: number) => `Page ${n} of ${of}`,
};
