// Reading a chat back past what its transcript keeps (#5979): it is then in two parts, the older one
// being read and the newest messages, with a gap where those between them were let go.
import type { BridgeCommand, Transcript } from "@clawtrate/core";

/** Which page is read next (`loadEarlier`). */
export type Way = NonNullable<Extract<BridgeCommand, { type: "loadEarlier" }>["way"]>;

/** How near the top, or a gap, the reader is when the page there is read, in pixels. */
export const EARLIER_AT_PX = 400;

/** Whether there is a page above all that is shown, and a way to it. */
export const goesUp = (
  transcript: Pick<Transcript, "hasMore" | "startsInRun" | "earlierLimit" | "readsBack">,
): boolean =>
  transcript.hasMore &&
  transcript.startsInRun !== true &&
  (transcript.earlierLimit !== true || transcript.readsBack === true);

/** What a read changes: the first item, the last one above the gap, and the first below it. */
export function pageEdge(
  items: readonly { id: string }[],
  gapBefore: string | undefined,
  named: (id: string) => string = (id) => id,
): string {
  const first = named(items[0]?.id ?? "");
  if (gapBefore === undefined) return first;
  const at = gapBefore === "" ? items.length : items.findIndex(({ id }) => id === gapBefore);
  return [first, items[at - 1]?.id ?? "", gapBefore].join("\n");
}

/**
 * Where the reader is from the gap: which part they read, so which way they go on, and whether the
 * gap is near. At the end, they read the newest part however short it is.
 */
export function gapFrom(
  scroller: HTMLElement,
  atEnd: boolean,
): { way: "down" | "newest"; near: boolean } | null {
  const line = scroller.querySelector("[data-gap]");
  if (!line) return null;
  const view = scroller.getBoundingClientRect();
  const { top, bottom } = line.getBoundingClientRect();
  return {
    way: atEnd || top + bottom < view.top + view.bottom ? "newest" : "down",
    near: top < view.bottom + EARLIER_AT_PX && bottom > view.top - EARLIER_AT_PX,
  };
}

/** Whether text in the chat is selected: nothing of it is let go meanwhile. */
export function selectsIn(scroller: HTMLElement): boolean {
  const selection = document.getSelection();
  return (
    selection !== null &&
    !selection.isCollapsed &&
    (scroller.contains(selection.anchorNode) || scroller.contains(selection.focusNode))
  );
}

/** Sent to the transcript when an arrow key would step over the gap, with the way it goes. */
export const READ_PAST = "clawtrate:read-past";
/** Whether the gap is between two messages of the chat. */
export function gapBetween(scroller: HTMLElement, a: Node, b: Node): boolean {
  const line = scroller.querySelector("[data-gap]");
  if (!line) return false;
  const after = (node: Node) =>
    (line.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  return after(a) !== after(b);
}

/** Where the reader is, for a page asked for by itself. */
export type Near = {
  gap: { way: "down" | "newest"; near: boolean } | null;
  /** The top is near, and there is a page above it. */
  up: boolean;
  /** The chat is as long as it can be shown: a page takes the place of another. */
  full: boolean;
  /** The person scrolled since the last page: a wheel, a finger, a key or the scroll bar. */
  moved: boolean;
};

/**
 * The page that comes with no press. In a chat as long as it can be shown, one for each scroll of
 * the person's own: a page moves the view as well, and two windows on one chat would go on taking
 * pages from each other while nobody reads.
 */
export const byItself = ({ gap, up, full, moved }: Near): Way | null =>
  full && !moved ? null : gap?.near ? gap.way : up ? "up" : null;

/** Keys that scroll the transcript from inside it: the reader's own move, as a wheel's is. */
export const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);
/** Whether the event is the reader's own move. */
export function moves(event: Event, scroller: HTMLElement): boolean {
  if (event.type === "keydown") return SCROLL_KEYS.has((event as KeyboardEvent).key);
  // Pressed on the scroller itself, not on what it holds: its scroll bar.
  return event.type !== "pointerdown" || event.target === scroller;
}
export const MOVES = ["wheel", "touchmove", "keydown", "pointerdown"] as const;

/** Which way a search for one message goes. */
export type SeekWay = Exclude<Way, "down">;

/**
 * Which page a search for one message reads next, after `way`; null once there is none. `gap`: the
 * chat has one now. `up`: there is a page above all that is shown. The gap
 * that was there when it began is read until it closes, then only what is above: going up makes a
 * gap of its own, which was read on the way, so the search never turns back and has an end.
 */
export const seekOn = ({ gap, up }: { gap: boolean; up: boolean }, way: SeekWay): SeekWay | null =>
  way === "newest" && gap ? "newest" : up ? "up" : null;
