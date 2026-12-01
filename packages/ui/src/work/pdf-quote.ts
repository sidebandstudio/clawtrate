// A passage selected in a PDF's text, for "Ask about this" (#1370): the text each page's layer
// gives for the selection, named by its page or pages. The pages a selection runs over keep their
// text while it lasts (`pdf-selection.ts`), so scrolling them out of view never changes it. The
// layer is pdf.js's: a span for each piece of text and a line break where the page's line ends.
// Those line ends are kept: nothing in the layer says where a paragraph ends, so joining lines
// could run two words together or two paragraphs into one.

import { pagesWhere, quoteOf, type Quote } from "@clawtrate/core";

/** What one page's layer gives for the selection: its page, counted from 1, and its text. */
export type PagePiece = { page: number; text: string };

/**
 * The passage the pieces make, in page order, a blank line between pages, or null when they hold
 * nothing but space: named "page 3", or "pages 3–4" for a selection across pages.
 */
export function pdfQuote(pieces: readonly PagePiece[], title: string): Quote | null {
  const kept = pieces
    .map((piece) => ({ page: piece.page, text: piece.text.replace(/[ \t]+\n/g, "\n").trim() }))
    .filter((piece) => piece.text !== "");
  if (kept.length === 0) return null;
  const where = pagesWhere(kept[0]!.page, kept.at(-1)!.page);
  return quoteOf(kept.map((piece) => piece.text).join("\n\n"), title, where);
}
