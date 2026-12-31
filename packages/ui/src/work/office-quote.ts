// Where a passage selected in a presentation or a Word document is (#1370): its slide, in the
// deck's own count, or its slide's notes, or the slides it runs across; in a Word document, which
// has no pages here, the nearest heading above it and whether it is in a table. Read from the
// drawn document: the slides carry their index (`data-slide`), and a Word document's headings and
// tables are its own elements (DocxView). Only text actually selected counts, so a slide or a
// table the selection merely touches at an edge is not named. A Word document's notes, drawn at its
// end, name no place: they belong to where they are cited.

import { headingWhere, slidesWhere } from "@clawtrate/core";

/** The text nodes the range selects something other than space in, in document order. */
function selectedTexts(root: Element, range: Range): Text[] {
  const texts: Text[] = [];
  // Select All in the reading view spans the preview around the document. Stay inside the
  // document then, and walk just the common ancestor for a selection within it.
  const common = range.commonAncestorContainer;
  const top = common instanceof Element ? common : common.parentElement;
  if (!top || !range.intersectsNode(root)) return texts;
  const scope = root.contains(top) ? top : root;
  const walk = root.ownerDocument.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const text = node as Text;
    if (!range.intersectsNode(text)) continue;
    const from = text === range.startContainer ? range.startOffset : 0;
    const to = text === range.endContainer ? range.endOffset : text.length;
    if (text.data.slice(from, to).trim()) texts.push(text);
  }
  return texts;
}

/**
 * The place of the selected pieces of a deck, each its slide (counted from 1) and whether it is in
 * that slide's notes: its slides, or "notes of slide 3" when every piece is in one slide's notes.
 * The least and greatest slide are kept as they go, however many pieces a selection holds.
 */
export function slidesOf(pieces: Iterable<{ slide: number; notes: boolean }>): string | null {
  let first = Infinity;
  let last = -Infinity;
  let notes = true;
  for (const piece of pieces) {
    if (piece.slide < first) first = piece.slide;
    if (piece.slide > last) last = piece.slide;
    if (!piece.notes) notes = false;
  }
  return first <= last ? slidesWhere(first, last, notes) : null;
}

/** The slides a selection in a deck spans ("slide 3", "notes of slide 3", "slides 3–4"), or null. */
export function deckWhere(deck: Element, range: Range): string | null {
  return slidesOf(
    selectedTexts(deck, range).flatMap((text) => {
      const slide = text.parentElement?.closest<HTMLElement>(".pptx-slide[data-slide]");
      const index = Number(slide?.dataset.slide);
      if (!slide || !Number.isInteger(index)) return [];
      return [{ slide: index + 1, notes: !!text.parentElement?.closest(".pptx-notes") }];
    }),
  );
}

const HEADINGS = "h1, h2, h3, h4, h5, h6";

/** A heading's words as drawn: a soft line break in it (`<br>`) parts the words on either side. */
function headingText(heading: Element): string {
  let words = "";
  const walk = heading.ownerDocument.createTreeWalker(
    heading,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
  );
  for (let node = walk.nextNode(); node; node = walk.nextNode())
    if (node instanceof Text) words += node.data;
    else if (node instanceof HTMLBRElement) words += " ";
  return words;
}

/** Where a selection in a Word document is ("under Costs", "in a table under Costs"), or null. */
export function documentWhere(doc: Element, range: Range): string | null {
  const texts = selectedTexts(doc, range);
  const first = texts[0];
  const last = texts.at(-1);
  if (!first || !last) return null;
  // The notes at the end belong to the places that cite them, not to the heading over the end.
  if (first.parentElement?.closest(".docx-notes")) return null;
  // The last heading before where it starts: the one it starts in counts, as its text follows it.
  let heading: Element | null = null;
  for (const each of doc.querySelectorAll(HEADINGS))
    if (each.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING) heading = each;
    else break;
  const table = first.parentElement?.closest("table");
  const inTable = !!table && doc.contains(table) && last.parentElement?.closest("table") === table;
  return headingWhere(heading && headingText(heading), inTable);
}

/** Where a selection in a drawn presentation or Word document is; undefined for neither. */
export function officeWhere(preview: Element, range: Range): string | null | undefined {
  const deck = preview.querySelector(".md.pptx");
  if (deck) return deckWhere(deck, range);
  const doc = preview.querySelector(".md.docx");
  if (doc) return documentWhere(doc, range);
  return undefined;
}
