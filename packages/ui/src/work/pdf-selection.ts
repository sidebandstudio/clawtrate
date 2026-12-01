// A selection in a PDF's text in the Work pane (#1370): the pages it runs over keep their text
// while it lasts, even when they are far from the view and give their pixels back, so selecting
// on and scrolling away (or Shift with the arrow keys, or Page Down) never loses or shortens it,
// and copying gives the whole passage. What is held is the pages' own text in the page, nothing
// copied out of it; it goes as soon as the selection leaves those pages.

/** The pages a selection runs over, from 0: from one end's page to the other's; null for none. */
export function selectedPages(
  anchor: number | null,
  focus: number | null,
): { from: number; to: number } | null {
  if (anchor === null && focus === null) return null;
  const one = anchor ?? focus!;
  const other = focus ?? anchor!;
  return { from: Math.min(one, other), to: Math.max(one, other) };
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
