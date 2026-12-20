/**
 * The blocks of text a reader's place is held by (`useHoldPlace` in
 * hold-place.ts): the first one drawn at or below the reading line, just
 * under the transcript column's top padding, holds the place. Shared with the
 * checks that measure the reading line, so they measure what the
 * conversation holds. A drawn brief is not a bubble: its own lines hold the place, so what opens
 * in it grows below the line it is read at instead of pushing it up.
 */
export const TEXT_BLOCKS =
  ".task-line, .stamp, .event-line, .action > summary, .step > summary, .status-phrase, " +
  ".request-title, .card > summary, " +
  ".bubble :is(p, li, h1, h2, h3, h4, h5, h6, pre, td, th, blockquote), " +
  ".rbrief :is(.rbrief-from, .rbrief-title, .rbrief-read, .rbrief-section-name, .rbrief-empty, " +
  ".rbrief-card-text, .rbrief-acts, .rbrief-row-text, .rbrief-quote-words, .rbrief-quote-note, " +
  ".rrepeat-offer, .rrepeat-on, .rrepeat-status, .rrepeat-card-head, .rrepeat-field, .rrepeat-foot)";

/**
 * A jump can cross hundreds of turns after a change of width. Lay out the
 * destination and its neighbours at this width before reading its position.
 * Leave the rest of the transcript alone, including any active selection.
 */
export function prepareHistoryJump(node: Node): void {
  const target = node instanceof Element ? node : node.parentElement;
  const section = target?.closest(".history-section");
  if (!section) return;
  const nearby = [section.previousElementSibling, section, section.nextElementSibling].filter(
    (row): row is Element => !!row?.matches(".history-section"),
  );
  for (const row of nearby) row.setAttribute("data-jump", "");
  // The browser records the newly visible text and its scroll anchor at
  // paint. Releasing the sections before that can reinstate stale heights.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      for (const row of nearby) row.removeAttribute("data-jump");
    }),
  );
}

export function scrollToMessage(target: Element, block: ScrollLogicalPosition): void {
  prepareHistoryJump(target);
  target.scrollIntoView({ block });
}

/**
 * A message landed on, with room above and below it: centred while it takes up to two thirds of
 * the chat. A taller one is landed on at `mark`, the first place the words searched for are, a
 * quarter of the chat below its band; without one, at its top, with its scroll margin above it
 * (search.css).
 */
export function landOn(target: Element, mark: Range | null = null): void {
  prepareHistoryJump(target);
  const scroller = target.closest<HTMLElement>(".transcript");
  if (!scroller || target.getBoundingClientRect().height <= (scroller.clientHeight * 2) / 3) {
    target.scrollIntoView({ block: "center" });
    return;
  }
  const at = mark?.getBoundingClientRect();
  if (!at || at.height === 0) {
    target.scrollIntoView({ block: "start" });
    return;
  }
  const inner = scroller.firstElementChild;
  const band = inner ? Number.parseFloat(getComputedStyle(inner).paddingTop) || 0 : 0;
  const line = scroller.getBoundingClientRect().top + band + scroller.clientHeight / 4;
  scroller.scrollTop += at.top - line;
}

/**
 * Skip rows wholly past the edge the reader is entering from. Measure the turn
 * a message belongs to, since measuring its contents can wake a skipped layout.
 * A hidden row or display: contents can only leave extra rows to check.
 */
export function rowAtEdge(
  rows: ArrayLike<Element>,
  line: number,
  from: "top" | "bottom" = "top",
): number {
  let first = 0;
  let end = rows.length;
  while (first < end) {
    const middle = (first + end) >>> 1;
    const row = rows[middle]!;
    const box = (
      row.closest(".history-section") ??
      row.closest(".turn") ??
      row
    ).getBoundingClientRect();
    if (from === "bottom") {
      if (box.height > 0 && box.top >= line) end = middle;
      else first = middle + 1;
    } else if (box.height > 0 && box.bottom <= line) first = middle + 1;
    else end = middle;
  }
  return from === "top" ? first : first - 1;
}

/** A machine keeps the turn with words at the line, or the preceding one in a gap. */
export function turnAtLine(scroller: Element, line: number): HTMLElement | undefined {
  const turns = scroller.querySelectorAll<HTMLElement>("[data-item][data-words]");
  let at = rowAtEdge(turns, line + 1);
  while (at < turns.length) {
    const turn = turns[at]!;
    if (turn.checkVisibility() && turn.getBoundingClientRect().bottom > line + 1) break;
    at++;
  }
  const next = turns[at];
  if (next && next.getBoundingClientRect().top <= line) return next;
  for (let i = at - 1; i >= 0; i--) if (turns[i]!.checkVisibility()) return turns[i];
  return next;
}

/** Find the same leaf block in a paragraph, list or table as in a short transcript. */
export function blockAtLine(column: Element, line: number): Element | null {
  // The title sits above earlier pages when they arrive. A message, or a
  // line between messages, is what moves when that history is prepended.
  const first = column.querySelector("[data-item]");
  const holds = (node: Element) =>
    !node.querySelector(TEXT_BLOCKS) &&
    !(first && node.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING) &&
    node.checkVisibility() &&
    node.getBoundingClientRect().bottom > line + 1;
  const rows = column.children;
  for (let index = rowAtEdge(rows, line + 1); index < rows.length; index++) {
    const row = rows[index]!;
    if (row.matches(TEXT_BLOCKS) && holds(row)) return row;
    for (const node of row.querySelectorAll(TEXT_BLOCKS)) if (holds(node)) return node;
  }
  return null;
}
