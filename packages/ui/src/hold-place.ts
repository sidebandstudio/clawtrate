import { JUMP_OPENED, runLine, runOfWorkingLine } from "./folds.ts";
import { useLayoutEffect, useRef, type RefObject } from "react";
import { blockAtLine, onPlaced, rowAtEdge } from "./reading-line.ts";

/** How close to the end counts as "reading the latest", in pixels. */
export const NEAR_BOTTOM_PX = 96;

type Caret = { node: Node; offset: number };

/** The text position under a point, from whichever caret API the engine has. */
function caretAt(x: number, y: number): Caret | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof doc.caretPositionFromPoint === "function") {
    const position = doc.caretPositionFromPoint(x, y);
    return position ? { node: position.offsetNode, offset: position.offset } : null;
  }
  const range = doc.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

/** Where a text position is drawn now, or null when it no longer is. */
function caretTop(caret: Caret): number | null {
  if (!caret.node.isConnected || caret.node.nodeType !== Node.TEXT_NODE) return null;
  const length = caret.node.textContent?.length ?? 0;
  const range = document.createRange();
  range.setStart(caret.node, Math.min(caret.offset, length));
  range.setEnd(caret.node, Math.min(caret.offset + 1, length));
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
  return rect.height > 0 ? rect.top : null;
}

/**
 * The reader's place survives a change of width: opening, closing, docking or
 * undocking Work, or resizing the window, late reflows such as fonts
 * arriving, and any change of content above or below it. A reader following the end stays at the end. Otherwise the text
 * at the reading line, just under the protected band at the top, stays where
 * it was while the lines reflow around it: the exact character when the
 * engine can say which, or else the start of its paragraph, list item or row.
 *
 * The place is read from the last settled layout and kept until the next correction, which moves
 * the view by what the layout moved it and no more: a scroll since then is the reader's own, even
 * one that lands after rows are drawn and before the resize is seen (#3399).
 *
 * An item a search has landed on holds the place instead of the reading line, wherever in the view
 * it was put, so a preview or a picture that loads above it doesn't move it. The reader's next
 * scroll, a press on something above it, or Find moving to a match (#4294) gives the place back to
 * the reading line; so does the item going, or folding away (#4266).
 *
 * A fold Find opens for a match grows the content with nothing scrolled. The place is read again
 * once Find has put the view, and an end the fold pushed below the view is no longer followed.
 *
 * The scroller's one child holds all its content, so its resizes are seen, and each message in it
 * carries `data-item`. The transcript and a reply thread (#3403) both hold their place this way.
 */
export function useHoldPlace(
  scroller: RefObject<HTMLDivElement | null>,
  following: RefObject<boolean>,
  followTop: RefObject<number | null>,
  toEnd: () => void,
  batchStart?: string | null,
  /** Stops following the end, as the reader's own scroll up does. */
  leaveEnd?: () => void,
) {
  const lastBatch = useRef(batchStart);
  const afterDrawing = useRef<(prepended: boolean) => void>(() => {});
  /**
   * What a search landed on, while it holds the place: the first still drawn. Kept over the effect,
   * which runs again when a question starts or stops waiting.
   */
  const landed = useRef<Element[]>([]);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    let place: {
      block: Element;
      caret: Caret | null;
      top: number;
      /** The message holding the place, by identity, and how far below its top the place is. */
      item: string | null;
      inItem: number;
      /** The run whose working line, or whose block under it, holds the place (#4730). */
      run: string | null;
      /** How far below the top of that line the place is. */
      inRun: number;
      scrollTop: number;
      /** The messages around the reading line, by identity, and how far down the content its top was. */
      items: Map<string, number>;
    } | null = null;

    /** Where the reading line is, and where a held place is drawn, relative to the scroller. */
    const frame = () => {
      const box = element.getBoundingClientRect();
      const inner = element.firstElementChild;
      const band = inner ? Number.parseFloat(getComputedStyle(inner).paddingTop) || 0 : 0;
      return { top: box.top, line: box.top + band };
    };
    const drawnAt = (held: NonNullable<typeof place>): number | null => {
      const at =
        (held.caret ? caretTop(held.caret) : null) ??
        (held.block.isConnected ? held.block.getBoundingClientRect().top : null);
      if (at !== null) return at;
      // The line's words changed, or its run ended: the line it ends with, and the same block under
      // it, are in their place.
      const line = held.run === null ? null : runLine(held.run, element);
      if (line?.checkVisibility()) return line.getBoundingClientRect().top + held.inRun;
      if (held.item === null) return null;
      // Drawn anew, as every row is when earlier messages arrive and their ids name new places.
      const turn = [...element.querySelectorAll<HTMLElement>("[data-item]")].find(
        (each) => itemIdentity(each.dataset.item) === held.item,
      );
      return turn?.checkVisibility() ? turn.getBoundingClientRect().top + held.inItem : null;
    };

    let remainder = 0;
    const record = () => {
      if (following.current) remainder = 0;
      const { top, line } = frame();
      const column = element.firstElementChild;
      landed.current = landed.current.filter((each) => each.checkVisibility());
      const [kept] = landed.current;
      const block = column && (kept ?? blockAtLine(column, line));
      if (!column || !block) {
        place = null;
        return;
      }
      const rect = block.getBoundingClientRect();
      const found = kept ? null : caretAt(rect.left + 2, Math.max(line + 2, rect.top + 2));
      const caret = found && block.contains(found.node) ? found : null;
      // A scroll can arrive between drawing rows and seeing their resize.
      // Remember the neighbouring messages on either side of the line, without
      // laying out every offscreen section in a long chat to read its height.
      const rows = column.children;
      const height = element.clientHeight;
      const from = rowAtEdge(rows, line - height);
      const to = rowAtEdge(rows, line + height, "bottom");
      const items = new Map<string, number>();
      let turn = block.closest<HTMLElement>("[data-item]");
      const remember = (each: HTMLElement) => {
        if (!each.checkVisibility()) return;
        const box = each.getBoundingClientRect();
        // A line between messages, such as a time, is held by the message under it.
        if (!turn && box.bottom > line + 1) turn = each;
        items.set(itemIdentity(each.dataset.item), box.top - top + element.scrollTop);
      };
      for (let i = from; i <= to; i++) {
        const row = rows[i]!;
        if (row instanceof HTMLElement && row.hasAttribute("data-item")) remember(row);
        else for (const each of row.querySelectorAll<HTMLElement>("[data-item]")) remember(each);
      }
      const panel = block.closest(".status-panel");
      const working = panel
        ? element.querySelector(`[aria-controls="${CSS.escape(panel.id)}"]`)
        : block.closest(".status-line");
      const held = {
        block,
        caret,
        top: 0,
        item: null,
        inItem: 0,
        run: null,
        inRun: 0,
        scrollTop: element.scrollTop,
        items,
      };
      const at = drawnAt(held) ?? rect.top;
      place = {
        ...held,
        top: at - top,
        item: turn ? itemIdentity(turn.dataset.item) : null,
        inItem: turn ? at - turn.getBoundingClientRect().top : 0,
        run: runOfWorkingLine(working),
        inRun: working ? at - working.getBoundingClientRect().top : 0,
      };
    };

    /**
     * Whether the browser made the scroll since the place was read, by clamping the offset to a
     * shorter end, as when an open card shrinks to its summary before its replacement's body is
     * drawn. Only scrollTop can have a fractional part.
     */
    const clamped = (held: NonNullable<typeof place>) => {
      const end = element.scrollHeight - element.clientHeight;
      return !following.current && held.scrollTop > end && Math.abs(element.scrollTop - end) < 1;
    };

    /** The reader has scrolled since the place was read: nothing landed on holds it any more. */
    const letGo = () => {
      if (place && element.scrollTop !== place.scrollTop && !clamped(place)) landed.current = [];
    };

    /**
     * How far the layout moved the place since it was read. After a scroll not yet read, the place
     * is the message read at the reading line now, or the last one above it: a card opened or a
     * view put there since then moved what was read before, not what is read now, and is not undone.
     */
    const moved = (held: NonNullable<typeof place>): number | null => {
      const { top, line } = frame();
      if (element.scrollTop !== held.scrollTop) {
        // Find and explicit jumps measure the destination after revealing it.
        // Applying the previous position's layout change would overshoot it.
        if (element.querySelector(`.history-section[data-jump], [${JUMP_OPENED}]`)) return null;
        // A clamped scroll is not the reader's: the place is held as if nothing scrolled.
        if (clamped(held)) {
          const now = drawnAt(held);
          if (now !== null) return now - top - held.top;
        }
        let shift: number | null = null;
        for (const turn of element.querySelectorAll<HTMLElement>("[data-item]")) {
          const was = held.items.get(itemIdentity(turn.dataset.item));
          if (was === undefined || !turn.checkVisibility()) continue;
          const box = turn.getBoundingClientRect();
          shift = box.top - top + element.scrollTop - was;
          if (box.bottom > line + 1) break;
        }
        if (shift !== null) return shift;
      }
      const now = drawnAt(held);
      return now === null ? null : now - top - held.top + element.scrollTop - held.scrollTop;
    };

    /** Moves the view by how far the layout moved the place beyond the scroll since it was read. */
    const restore = (least: number) => {
      const off = place && moved(place);
      if (off === null) remainder = 0;
      if (!off || Math.abs(off) < least) return false;
      // The scroller rounds to a device pixel. Carry the fraction forward
      // so the same rounding error cannot add up across dozens of batches.
      const wanted = element.scrollTop + off + remainder;
      element.scrollTop = wanted;
      const missed = wanted - element.scrollTop;
      remainder = Math.abs(missed) < 1 ? missed : 0;
      return true;
    };

    // Watching the content too covers late reflows, such as fonts arriving, and every
    // change of content: a step becoming a card, a card arriving or resolving above.
    const observer = new ResizeObserver(() => {
      // A fold a jump just opened grows the content: the jump puts the view, not the end or the
      // place read before it. What it landed on was read after the fold opened, and holds.
      letGo();
      const jumping = element.querySelector(`[${JUMP_OPENED}]`) !== null;
      if (!jumping || (landed.current.length > 0 && !following.current)) {
        if (following.current) {
          toEnd();
          // At the end it follows, the view is the end's to keep.
          if (following.current) landed.current = [];
        } else restore(0);
      }
      record();
    });
    // The resize observer runs at the next frame, and a press released before it lands where the
    // drawing pushed the rows (#3144). What is drawn into the content while following, such as a
    // diagram or a page preview, puts the end back in the same task.
    const drawn = new MutationObserver(() => {
      if (following.current && !element.querySelector(`[${JUMP_OPENED}]`)) toEnd();
    });
    // The view still at the end it follows is the end's to keep; any other scroll is checked
    // against the place first, so rows drawn since the last layout don't take the scroll with them.
    // The correction's own scroll then reads as no move at all.
    const scrolled = () => {
      letGo();
      const top = followTop.current;
      if (!(following.current && top !== null && element.scrollTop >= top - 1)) {
        const before = element.scrollTop;
        // The end it followed moved with the rows: the reader's scroll is read against it there.
        if (restore(1) && top !== null) followTop.current = top + element.scrollTop - before;
      }
      record();
    };
    // A drawing that leaves the content's size the same is seen by no observer.
    afterDrawing.current = (prepended) => {
      // A batch can arrive between frames. Put a followed end in place
      // before a scroll can see the new messages at the previous offset.
      if (prepended && following.current) {
        toEnd();
        if (following.current) return record();
      }
      letGo();
      if (!following.current && restore(1)) record();
    };
    // What a press above it opens grows down from the line pressed, not up from what was landed on.
    const pressed = (event: Event) => {
      const [kept] = landed.current;
      if (!kept) return;
      const where = kept.compareDocumentPosition(event.target as Node);
      if (!(where & Node.DOCUMENT_POSITION_PRECEDING) || where & Node.DOCUMENT_POSITION_CONTAINS)
        return;
      landed.current = [];
      record();
    };
    const stopPlaced = onPlaced(element, {
      landed(items) {
        if (items.length === 0 && landed.current.length === 0) return;
        landed.current = items;
        record();
      },
      revealed() {
        const below = element.scrollHeight - element.scrollTop - element.clientHeight;
        if (following.current && below >= 1) leaveEnd?.();
        record();
      },
    });
    record();
    observer.observe(element);
    // The call strip can change the space above the first message without resizing the text.
    if (element.firstElementChild) {
      observer.observe(element.firstElementChild, { box: "border-box" });
      drawn.observe(element.firstElementChild, { childList: true, subtree: true });
    }
    element.addEventListener("scroll", scrolled, { passive: true });
    element.addEventListener("click", pressed, true);
    return () => {
      stopPlaced();
      observer.disconnect();
      drawn.disconnect();
      element.removeEventListener("scroll", scrolled);
      element.removeEventListener("click", pressed, true);
      afterDrawing.current = () => {};
    };
  }, [scroller, following, followTop, toEnd, leaveEnd]);
  useLayoutEffect(() => {
    const prepended = lastBatch.current !== batchStart;
    lastBatch.current = batchStart;
    afterDrawing.current(prepended);
  });
}

/** A history item's identity across reads: its id without its place on the page the read gave it. */
export function itemIdentity(itemId: string | undefined): string {
  return itemId?.replace(/:\d+$/, "") ?? "";
}
