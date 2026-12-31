import type { Caret } from "./hold-place.ts";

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

/** Centred while it takes up to two thirds of the chat; a taller one at its top. */
const placeOf = (target: Element, scroller: Element | null): "center" | "start" =>
  !scroller || target.getBoundingClientRect().height <= (scroller.clientHeight * 2) / 3
    ? "center"
    : "start";

/** `block`: "fit" keeps the top of a tall message in view, where its line has the focus (#6626). */
export function scrollToMessage(target: Element, block: ScrollLogicalPosition | "fit"): void {
  prepareHistoryJump(target);
  target.scrollIntoView({
    block: block === "fit" ? placeOf(target, target.closest(".transcript")) : block,
  });
  keepShown(target);
}

/** The character held through reflows and the fraction lost in rounding the scroll. */
export type HeldCaret = Caret & { remainder: number };

/** What a scroller that keeps a place (`useHoldPlace`) is told of where the reader was taken in it. */
interface PlaceHolder {
  /** What to keep in place, the closest to the words looked for first, or nothing. */
  landed(items: Element[]): void;
  /** Find opened a fold and has put the view at its match. */
  revealed(): void;
  /** The app has put the view where this shows. */
  shown(node: Node, caret?: HeldCaret | null): void;
  /** The character the reader is still on, even when its line now starts further back. */
  reading(): HeldCaret | null;
  /** A pointer went down in this page's frame, or came up. */
  pressedIn(frame: Element, down: boolean): void;
  /** Something in it has just been given another height, and no frame was drawn since. */
  resized(): void;
}
const holders = new WeakMap<Element, PlaceHolder>();

export function onPlaced(scroller: Element, holder: PlaceHolder): () => void {
  holders.set(scroller, holder);
  return () => void holders.delete(scroller);
}

const holderOf = (node: Node): PlaceHolder | null => {
  for (let each = node.parentElement; each; each = each.parentElement) {
    const holder = holders.get(each);
    if (holder) return holder;
  }
  return null;
};

/**
 * Said by a page drawn in a frame of its own, in which the chat sees no pointer: what is pressed
 * there stays under it as anything in the chat does (#5668).
 */
export function pressedIn(frame: Element, down: boolean): void {
  holderOf(frame)?.pressedIn(frame, down);
}

/**
 * Said as something in the chat is given another height, before the browser tells of it: that comes
 * with the next frame, and a pointer that comes up before it would miss what it pressed (#8912).
 */
export function resized(node: Node): void {
  holderOf(node)?.resized();
}

/** The reader goes to something else in the chat: what a search landed on no longer holds the view. */
export function leaveLanding(scroller: Element): void {
  holders.get(scroller)?.landed([]);
}

/**
 * Said once the app has put `node` in view, or found it there: until the reader scrolls or presses
 * something, a file that loads after it grows down, away from it, and one before it moves it no more
 * (#4266).
 */
export function keepShown(node: Node, caret?: HeldCaret | null): void {
  holderOf(node)?.shown(node, caret);
}

export function heldCaret(scroller: Element): HeldCaret | null {
  return holders.get(scroller)?.reading() ?? null;
}

/** The view stays at the match Find opened a fold for, even in a chat that was following its end. */
export function keepRevealed(scroller: Element): void {
  holders.get(scroller)?.revealed();
}

/**
 * An item landed on, with room above and below it: centred while it takes up to two thirds of
 * the chat; a taller one at its top, with its scroll margin above it (search.css). `words`, the
 * first of the words looked for in it, are then brought into view where that left them out. What
 * loads above it afterwards leaves it there (#4266).
 */
export function landOn(target: Element, words?: Range): void {
  prepareHistoryJump(target);
  const scroller = target.closest<HTMLElement>(".transcript");
  target.scrollIntoView({ block: placeOf(target, scroller) });
  if (!scroller) return;
  if (words) showWords(words, scroller);
  const said = words?.startContainer.parentElement?.closest(TEXT_BLOCKS);
  holders.get(scroller)?.landed(said && target.contains(said) ? [said, target] : [target]);
}

/** Room left beside words brought into view sideways, in pixels. */
const BESIDE_WORDS_PX = 24;

/** Brings `words` into view: sideways in a code block or table that scrolls, then in the chat. */
function showWords(words: Range, scroller: HTMLElement): void {
  for (
    let box = words.startContainer.parentElement;
    box && box !== scroller;
    box = box.parentElement
  ) {
    if (box.scrollWidth <= box.clientWidth || !/auto|scroll/.test(getComputedStyle(box).overflowX))
      continue;
    const view = box.getBoundingClientRect();
    const at = words.getBoundingClientRect();
    if (at.right > view.right) box.scrollLeft += at.right - view.right + BESIDE_WORDS_PX;
    else if (at.left < view.left) box.scrollLeft += at.left - view.left - BESIDE_WORDS_PX;
  }
  const at = words.getBoundingClientRect();
  if (at.height === 0) return;
  const style = getComputedStyle(scroller);
  const view = scroller.getBoundingClientRect();
  const top = view.top + (Number.parseFloat(style.scrollPaddingTop) || 0);
  const bottom = view.bottom - (Number.parseFloat(style.scrollPaddingBottom) || 0);
  if (at.top < top || at.bottom > bottom) scroller.scrollTop += at.top - top - (bottom - top) / 3;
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
