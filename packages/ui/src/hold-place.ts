import { JUMP_OPENED, runLine, runOfWorkingLine } from "./folds.ts";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { PressPlace } from "./press-place.ts";
import { blockAtLine, onPlaced, rowAtEdge } from "./reading-line.ts";
import type { MessagePlace } from "./return-place.ts";

/** How close to the end counts as "reading the latest", in pixels. */
export const NEAR_BOTTOM_PX = 96;

/** What ends a press, or says that it has ended. */
const RELEASES = "pointerdown pointerup click pointercancel pointermove contextmenu blur".split(
  " ",
);
/** The longest a press in a page's frame holds: only the frame says when it ends. */
export const FRAME_PRESS_MS = 10_000;
/** How long the click of a finger that came up may take: the browser first tells a tap from the rest. */
export const TAP_MS = 300;

export type Caret = { node: Node; offset: number };
type Timer = ReturnType<typeof setTimeout>;

/** The text position under a point, from whichever caret API the engine has. */
export function caretAt(x: number, y: number): Caret | null {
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
export function caretTop(caret: Caret): number | null {
  if (!caret.node.isConnected || caret.node.nodeType !== Node.TEXT_NODE) return null;
  const length = caret.node.textContent?.length ?? 0;
  const range = document.createRange();
  range.setStart(caret.node, Math.min(caret.offset, length));
  range.setEnd(caret.node, Math.min(caret.offset + 1, length));
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
  return rect.height > 0 ? rect.top : null;
}

/** What is still to grow in a row as it loads: a file's preview, and a picture until it is decoded. */
const LOADING = '.handed[aria-busy], .picture[data-state="loading"], .picture img';
const loadingIn = (row: Element): HTMLElement[] =>
  [...row.querySelectorAll<HTMLElement>(LOADING)].filter(
    (each) => !(each instanceof HTMLImageElement && each.complete) && each.checkVisibility(),
  );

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
 * A working line holds the place itself, never its words: they slide in as they change, and a place
 * read meanwhile would be off by the rest of their way.
 *
 * An item a search has landed on holds the place instead of the reading line, wherever in the view
 * it was put, so a preview or a picture that loads above it doesn't move it. The reader's next
 * scroll, a press on something above it, or Find moving to a match (#4294) gives the place back to
 * the reading line; so does the item going, or folding away (#4266).
 *
 * While a preview or a picture between the reading line and the middle of the view loads, the text
 * under it, which is what is read there, holds the place in the same way. Not while a scroll is
 * under way, and not for one in or after what was pressed since, or what the app put in view (the
 * way back, Find, a quoted passage): that grows down from it.
 *
 * The gap of a chat being read back (#5979) is one more thing that grows, by a whole page. While its
 * line is above the middle of the view, the text under it holds the place, whatever was pressed and
 * however the view scrolls: that is the side read then, and the messages come in above it (`gapFrom`).
 *
 * A fold Find opens for a match grows the content with nothing scrolled. The place is read again
 * once Find has put the view, and an end the fold pushed below the view is no longer followed.
 *
 * While a pointer is down in it, what is pressed holds the place instead of any of these, the end
 * it follows too, so the press comes up where it went down and does what it was meant to (#5668).
 * That ends with the click, before anything it opens is drawn, so from there on the place is held as
 * if no pointer had been down; with no click, in the frame after the pointer comes up; at the latest
 * when it moves with no button down. A finger is left out: one that rests may be about to scroll. So
 * is the scroll bar, whose end the browser doesn't tell.
 *
 * The scroller's one child holds all its content, so its resizes are seen, and each message in it
 * carries `data-item`. The transcript and a reply thread (#3403) both hold their place this way.
 */
export function useHoldPlace(
  scroller: RefObject<HTMLDivElement | null>,
  following: RefObject<boolean>,
  followTop: RefObject<number | null>,
  toEnd: () => void,
  press: PressPlace,
  batchStart?: string | null,
  /** Stops following the end, as the reader's own scroll up does. */
  leaveEnd?: () => void,
  /**
   * Given the reader's place as the message that holds it goes from what is drawn (#7275), and emptied
   * once they scroll or press, or the app puts the view elsewhere: the place is then where they are.
   */
  lost?: RefObject<MessagePlace | null>,
) {
  const lastBatch = useRef(batchStart);
  const afterDrawing = useRef<(prepended: boolean) => void>(() => {});
  /**
   * What a search landed on, while it holds the place: the first still drawn. Kept over the effect,
   * which runs again when a question starts or stops waiting.
   */
  const landed = useRef<Element[]>([]);
  /**
   * What the reader last pressed in the content, or the app put in view (`shown`), until they
   * scroll; and whether they are scrolling, until the browser says the scroll ended. Kept over the
   * effect too.
   */
  const last = useRef<{ node: Node; shown: boolean } | null>(null);
  const scrolling = useRef(false);
  // After a rewrap the same line can start at an earlier word. Keep the original character
  // through corrections and their scroll events, until the reader moves on (#6476).
  const reading = useRef<Caret | null>(null);
  /** The frame in which a press is let go, and how. Kept over the effect too, as the press is. */
  const releasing = useRef(0);
  /** Until when a finger that came up may still make its click. */
  const lifted = useRef<Timer>(undefined);
  /** A press in a page's frame: when it is over at the latest, and the frame that had all its time. */
  const framed = useRef<{ timer: Timer | undefined; spent: Element | null }>({
    timer: undefined,
    spent: null,
  });
  const letGoPress = useRef(() => {});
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
      /** It is the text under what is loading, not the text at the reading line. */
      underLoading: boolean;
      /** That is the gap of a chat being read back. */
      underGap: boolean;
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

    const forget = () => {
      if (lost) lost.current = null;
    };
    /** Whether the drawing took the message that holds the place with it: `lost` is then given. */
    const goes = () => {
      if (!lost || !place || following.current || place.item === null) return false;
      if (place.block.isConnected || drawnAt(place) !== null) return false;
      const { top, line } = frame();
      lost.current = { item: place.item, offset: place.top - place.inItem - (line - top) };
      return true;
    };

    /**
     * Whether `each` is before what was pressed or put in view, or nothing was. A press on the space
     * round it, such as a gap between messages, is a press on nothing.
     */
    const beforePress = (each: Element) => {
      if (last.current === null) return true;
      const { node, shown } = last.current;
      if (!node.isConnected) return false;
      if (node !== each && node.contains(each)) return !shown;
      const where = node.compareDocumentPosition(each);
      return (
        (where & Node.DOCUMENT_POSITION_PRECEDING) !== 0 &&
        (where & Node.DOCUMENT_POSITION_CONTAINS) === 0
      );
    };
    /**
     * The text right under the last of `rows`' loading files that ends between the reading line and
     * the middle of the view, and where that file ends. None where another one is loading before
     * that text: what is read above that one would then move up.
     */
    const underLoading = (column: Element, rows: Element[], line: number, middle: number) => {
      if (scrolling.current) return null;
      const loading = rows
        .flatMap(loadingIn)
        .map((each) => ({ each, edge: each.getBoundingClientRect().bottom }));
      const at = loading.findLastIndex(
        ({ each, edge }) => edge > line + 1 && edge <= middle && beforePress(each),
      );
      if (at < 0) return null;
      const { each, edge } = loading[at]!;
      const block = blockAtLine(column, edge);
      const follows = (from: Element) =>
        block !== null &&
        (from.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      return block && follows(each) && !loading.slice(at + 1).some((next) => follows(next.each))
        ? { block, edge }
        : null;
    };
    /** The text right under the gap, while its line is between the reading line and the middle. */
    const underGap = (column: Element, line: number, middle: number) => {
      const gap = column.querySelector("[data-gap]");
      if (!gap?.checkVisibility()) return null;
      const { top, bottom } = gap.getBoundingClientRect();
      if (bottom <= line + 1 || top + bottom >= 2 * middle) return null;
      const block = blockAtLine(column, bottom);
      return block && gap.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING
        ? { block, edge: bottom }
        : null;
    };

    let remainder = 0;
    const record = () => {
      if (following.current) remainder = 0;
      const { top, line } = frame();
      const column = element.firstElementChild;
      landed.current = landed.current.filter((each) => each.checkVisibility());
      const [kept] = landed.current;
      if (!column) {
        place = null;
        return;
      }
      // A scroll can arrive between drawing rows and seeing their resize.
      // Remember the neighbouring messages on either side of the line, without
      // laying out every offscreen section in a long chat to read its height.
      const rows = column.children;
      const height = element.clientHeight;
      const from = rowAtEdge(rows, line - height);
      const to = rowAtEdge(rows, line + height, "bottom");
      const near = Array.from(rows).slice(from, to + 1);
      const middle = top + height / 2;
      const gap = kept ? null : underGap(column, line, middle);
      const loading = kept ? null : underLoading(column, near, line, middle);
      const under = gap && loading ? (loading.edge > gap.edge ? loading : gap) : (gap ?? loading);
      const read = kept ?? under?.block ?? blockAtLine(column, line);
      const live = read?.closest(".status-line");
      const block = live ?? read;
      if (!block) {
        // A chat hidden behind the one-pane list keeps its character for when it shows again.
        if (height) reading.current = null;
        place = null;
        return;
      }
      const edge = under?.edge ?? line;
      const rect = block.getBoundingClientRect();
      const atLine = !kept && !live && !under && !following.current && !press.holding();
      const prior = atLine ? reading.current : null;
      const priorTop = prior && block.contains(prior.node) ? caretTop(prior) : null;
      let caret = priorTop === null ? null : prior;
      if (!caret && !kept && !live) {
        const found = caretAt(rect.left + 2, Math.max(edge + 2, rect.top + 2));
        if (found && block.contains(found.node)) caret = found;
      }
      reading.current = atLine ? caret : null;
      const items = new Map<string, number>();
      let turn = block.closest<HTMLElement>("[data-item]");
      const remember = (each: HTMLElement) => {
        if (!each.checkVisibility()) return;
        const box = each.getBoundingClientRect();
        // A line between messages, such as a time, is held by the message under it.
        if (!turn && box.bottom > edge + 1) turn = each;
        items.set(itemIdentity(each.dataset.item), box.top - top + element.scrollTop);
      };
      for (const row of near) {
        if (row instanceof HTMLElement && row.hasAttribute("data-item")) remember(row);
        else for (const each of row.querySelectorAll<HTMLElement>("[data-item]")) remember(each);
      }
      const panel = block.closest(".status-panel");
      const working = panel
        ? element.querySelector(`[aria-controls="${CSS.escape(panel.id)}"]`)
        : live;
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
        underLoading: under !== null,
        underGap: gap !== null,
      };
      const at = priorTop ?? drawnAt(held) ?? rect.top;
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

    /**
     * The reader has scrolled since the place was read: nothing landed on holds it any more, and
     * what they pressed before no longer counts.
     */
    const letGo = () => {
      if (!place || element.scrollTop === place.scrollTop || clamped(place)) return;
      forget();
      if (element.clientHeight) reading.current = null;
      landed.current = [];
      last.current = null;
      scrolling.current = true;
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
          // What comes into the gap moves only what is under it, so the text there still tells.
          if (held.underGap ? itemIdentity(turn.dataset.item) === held.item : box.bottom > line + 1)
            break;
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
      if (Math.abs(missed) >= 1 && element.clientHeight) reading.current = null;
      remainder = Math.abs(missed) < 1 ? missed : 0;
      return true;
    };

    /** Keeps what is pressed under the pointer. An end that is followed moves along. */
    const keepPress = () => {
      // The jump puts the view, as in `moved`.
      if (element.querySelector(`.history-section[data-jump], [${JUMP_OPENED}]`)) {
        press.read();
        return false;
      }
      const by = press.keep();
      if (by !== 0 && followTop.current !== null) followTop.current += by;
      return by !== 0;
    };
    const release = () => {
      if (releasing.current !== 0) cancelAnimationFrame(releasing.current);
      clearTimeout(lifted.current);
      clearTimeout(framed.current.timer);
      releasing.current = 0;
      lifted.current = undefined;
      framed.current.timer = undefined;
      if (!press.holding()) return;
      keepPress();
      press.stop();
      if (following.current) toEnd();
      record();
    };
    letGoPress.current = release;
    /** Whether the pointer is up, and only the click may still come. */
    const comesUp = () => releasing.current !== 0 || lifted.current !== undefined;
    /**
     * In the next frame, unless a click ends it: a mouse's comes with the pointer coming up, or not at
     * all. A finger's may take longer.
     */
    const releaseSoon = (finger = false) => {
      if (!press.holding() || comesUp()) return;
      if (finger) lifted.current = setTimeout(() => letGoPress.current(), TAP_MS);
      else releasing.current = requestAnimationFrame(() => letGoPress.current());
    };
    /** Whether a press holds the view. A page's frame that is gone never says that it ended. */
    const pressHolds = () => {
      if (press.frame()?.isConnected === false) release();
      return press.holding();
    };
    const hold = (node: Node, frame: Element | null) => {
      // The press before is over, also in the frame it was to be let go in.
      if (comesUp() || press.frame() !== frame) release();
      press.start(element, node, frame);
    };
    /**
     * What a page's frame says of a press in it. The page is a bot's, so its word is only that: it
     * holds the view for a while at most, once until it says that the press ended, and changes
     * nothing of a press in the chat itself.
     */
    const pressedIn = (frame: Element, down: boolean) => {
      const { spent } = framed.current;
      if (!down) {
        if (spent === frame) framed.current.spent = null;
        if (press.frame() === frame) releaseSoon();
        return;
      }
      if (spent === frame || (press.holding() && press.frame() === null)) return;
      hold(frame, frame);
      // Said again with no end between, it is the same press, with the time it had.
      if (framed.current.timer === undefined)
        framed.current.timer = setTimeout(() => {
          framed.current.spent = frame;
          letGoPress.current();
        }, FRAME_PRESS_MS);
    };
    const released = (event: Event) => {
      const { type } = event;
      // The click of a pointer that came up. A key's click, or one the app makes, ends no press.
      if (type === "click") return comesUp() ? release() : undefined;
      // Any pointer seen out here is no longer down in a page's frame.
      if (press.frame() === null) {
        if (type === "pointerdown") return;
        // A drag onto another window, a menu of the system's, or a scroll bar in the chat can take
        // the pointer's end with it. The next move says that no button is down.
        if (type === "pointermove" && ((event as PointerEvent).buttons & 1) !== 0) return;
      }
      // The focus going into a page's frame is no focus lost.
      if (type === "blur" && document.hasFocus()) return;
      // Nothing is drawn while hidden, so no frame would come.
      if (type === "visibilitychange") return document.hidden ? release() : undefined;
      const finger = (event as PointerEvent).pointerType === "touch";
      // It scrolls from here on, which no click follows, and the scroll comes before the next frame.
      if (finger && type === "pointercancel") return release();
      releaseSoon(finger && type === "pointerup");
    };

    // Watching the content too covers late reflows, such as fonts arriving, and every
    // change of content: a step becoming a card, a card arriving or resolving above.
    const resized = () => {
      // A fold a jump just opened grows the content: the jump puts the view, not the end or the
      // place read before it. What it landed on was read after the fold opened, and holds.
      letGo();
      const jumping = element.querySelector(`[${JUMP_OPENED}]`) !== null;
      if (pressHolds()) keepPress();
      else if (!jumping || (landed.current.length > 0 && !following.current)) {
        if (following.current) {
          toEnd();
          // At the end it follows, the view is the end's to keep.
          if (following.current) landed.current = [];
        } else restore(0);
      }
      record();
    };
    const observer = new ResizeObserver(resized);
    // The resize observer runs at the next frame, and a press released before it lands where the
    // drawing pushed the rows (#3144). What is drawn into the content while following, such as a
    // diagram or a page preview, puts the end back in the same task.
    const drawn = new MutationObserver(() => {
      if (pressHolds()) keepPress();
      else if (following.current && !element.querySelector(`[${JUMP_OPENED}]`)) toEnd();
    });
    // The view still at the end it follows is the end's to keep; any other scroll is checked
    // against the place first, so rows drawn since the last layout don't take the scroll with them.
    // The correction's own scroll then reads as no move at all.
    const scrolled = (event: Event) => {
      letGo();
      // Come to rest, the text under what is still loading there may hold the place.
      if (event.type === "scrollend") scrolling.current = false;
      const top = followTop.current;
      if (press.holding()) keepPress();
      else if (!(following.current && top !== null && element.scrollTop >= top - 1)) {
        const before = element.scrollTop;
        // The end it followed moved with the rows: the reader's scroll is read against it there.
        if (restore(1) && top !== null) followTop.current = top + element.scrollTop - before;
      }
      record();
    };
    // A drawing that leaves the content's size the same is seen by no observer.
    afterDrawing.current = (prepended) => {
      if (press.holding()) {
        letGo();
        if (keepPress()) record();
        return;
      }
      // A batch can arrive between frames. Put a followed end in place
      // before a scroll can see the new messages at the previous offset.
      if (prepended && following.current) {
        toEnd();
        if (following.current) return record();
      }
      const gone = goes();
      letGo();
      // Between earlier pages the loading line can go and come back before a scroll event.
      // Remember where its removal clamped the view, so its return isn't a reader's scroll.
      if ((!following.current && restore(1)) || gone || (lost?.current && place && clamped(place)))
        record();
    };
    // What a press above it opens grows down from the line pressed, not up from what was landed on
    // or from the text under what is loading. It counts from the pointer going down, so what is
    // pressed is still there as it comes up.
    const pressed = (event: Event) => {
      const node = event.target as Node;
      last.current = { node, shown: false };
      forget();
      if (event.type === "pointerdown" && node !== element) {
        if ((event as PointerEvent).button === 0) hold(node, null);
      }
      const [kept] = landed.current;
      if (!kept) {
        if (place?.underLoading) record();
        return;
      }
      const where = kept.compareDocumentPosition(node);
      if (!(where & Node.DOCUMENT_POSITION_PRECEDING) || where & Node.DOCUMENT_POSITION_CONTAINS)
        return;
      landed.current = [];
      record();
    };
    const stopPlaced = onPlaced(element, {
      landed(items) {
        if (items.length === 0 && landed.current.length === 0) return;
        landed.current = items;
        if (items.length) forget();
        // An offscreen history section can get its real height before the first scroll event.
        // Hold this match through that first resize as well as the ones that come later.
        if (
          items.length &&
          following.current &&
          element.scrollHeight - element.scrollTop - element.clientHeight >= 1
        )
          leaveEnd?.();
        record();
      },
      reading() {
        return reading.current && place?.scrollTop === element.scrollTop
          ? { ...reading.current, remainder }
          : null;
      },
      revealed() {
        reading.current = null;
        forget();
        const below = element.scrollHeight - element.scrollTop - element.clientHeight;
        if (following.current && below >= 1) leaveEnd?.();
        record();
      },
      shown(node, caret) {
        reading.current = caret ?? null;
        if (caret) remainder = caret.remainder;
        landed.current = [];
        last.current = { node, shown: true };
        forget();
        record();
      },
      pressedIn,
      resized,
    });
    record();
    observer.observe(element);
    // The call strip can change the space above the first message without resizing the text.
    if (element.firstElementChild) {
      observer.observe(element.firstElementChild, { box: "border-box" });
      drawn.observe(element.firstElementChild, { childList: true, subtree: true });
    }
    element.addEventListener("scroll", scrolled, { passive: true });
    element.addEventListener("scrollend", scrolled, { passive: true });
    element.addEventListener("pointerdown", pressed, true);
    element.addEventListener("click", pressed, true);
    for (const type of RELEASES) window.addEventListener(type, released, true);
    document.addEventListener("visibilitychange", released);
    return () => {
      stopPlaced();
      observer.disconnect();
      drawn.disconnect();
      element.removeEventListener("scroll", scrolled);
      element.removeEventListener("scrollend", scrolled);
      element.removeEventListener("pointerdown", pressed, true);
      element.removeEventListener("click", pressed, true);
      for (const type of RELEASES) window.removeEventListener(type, released, true);
      document.removeEventListener("visibilitychange", released);
      afterDrawing.current = () => {};
    };
  }, [scroller, following, followTop, toEnd, press, leaveEnd, lost]);
  useEffect(
    () => () => {
      if (releasing.current !== 0) cancelAnimationFrame(releasing.current);
      clearTimeout(lifted.current);
      clearTimeout(framed.current.timer);
      press.stop();
    },
    [press],
  );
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
