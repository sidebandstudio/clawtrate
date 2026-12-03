// A selection in a PDF's text in the Work pane (#1370): the pages it runs over keep their text
// while it lasts, even when they are far from the view and give their pixels back, so selecting
// on and scrolling away (or Shift with the arrow keys, or Page Down) never loses or shortens it,
// and copying gives the whole passage. What is held is the pages' own text in the page, nothing
// copied out of it; it goes as soon as the selection leaves those pages. All of them together hold
// at most `MAX_PDF_HELD_TEXT_CHARS`: past it, the pages furthest from where the selection ends
// give their text back first.

/** Pages from 0, `from` to `to`; `focus` is the page where the selection ends, the person's end. */
export type Selected = { from: number; to: number; focus: number };

/** The pages a selection runs over: from one end's page to the other's; null for none. */
export function selectedPages(anchor: number | null, focus: number | null): Selected | null {
  if (anchor === null && focus === null) return null;
  const one = anchor ?? focus!;
  const other = focus ?? anchor!;
  return { from: Math.min(one, other), to: Math.max(one, other), focus: other };
}

/**
 * The pages a selection holds the text of: from the page where it ends outwards, nearest first
 * (of two as near, the later), while their characters (`chars`, 0 for a page with no text there)
 * stay within `budget` together. The page where it ends is always held. `whole` when every page
 * it runs over is.
 */
export function heldPages(
  selected: Selected | null,
  chars: (page: number) => number,
  budget: number,
): { from: number; to: number; whole: boolean } | null {
  if (!selected) return null;
  const { focus } = selected;
  let from = focus;
  let to = focus;
  let total = chars(focus);
  for (;;) {
    const before = from > selected.from ? focus - (from - 1) : Infinity;
    const after = to < selected.to ? to + 1 - focus : Infinity;
    if (before === Infinity && after === Infinity) break;
    const next = after <= before ? to + 1 : from - 1;
    // Its text, and the line copying puts between it and the page before.
    const size = chars(next) + 1;
    // Past the budget: this page and every one further away give their text back.
    if (total + size > budget) break;
    total += size;
    if (next > to) to = next;
    else from = next;
  }
  return { from, to, whole: from === selected.from && to === selected.to };
}

/** Whether a page let go gives its text back: not while a selection runs over it. */
export const textGoes = (page: number, held: { from: number; to: number } | null): boolean =>
  held === null || page < held.from || page > held.to;

/**
 * The page, from 0, that one end of a selection is in: its own page in the viewer; the first
 * page for an end before the viewer, the last for one after it (a selection that takes in the
 * whole viewer); null for an end in the viewer but on no page.
 */
export function pageOfEnd(node: Node | null, viewer: Element, pages: number): number | null {
  if (!node || pages < 1) return null;
  const element = node instanceof Element ? node : node.parentElement;
  const page = element?.closest<HTMLElement>("[data-page]");
  if (page && viewer.contains(page)) return Number(page.dataset.page);
  if (viewer.contains(node)) return null;
  const where = viewer.compareDocumentPosition(node);
  if (where & Node.DOCUMENT_POSITION_PRECEDING) return 0;
  if (where & Node.DOCUMENT_POSITION_FOLLOWING) return pages - 1;
  return null;
}

/**
 * What copying a selection gives once it is longer than the text it may hold: the selected text
 * of the pages held, in order, each page's on lines of its own, and never more than `budget`
 * characters, however much the selection shows on pages drawn outside them.
 */
export function heldCopy(
  pieces: ReadonlyArray<{ page: number; text: string }>,
  held: { from: number; to: number },
  budget: number,
): string {
  const text = pieces
    .filter((piece) => piece.page >= held.from && piece.page <= held.to)
    .map((piece) => piece.text)
    .join("\n");
  return text.length > budget ? text.slice(0, budget) : text;
}
