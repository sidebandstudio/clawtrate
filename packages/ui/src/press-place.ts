// What a pointer that is down in a chat has pressed stays under it, whatever is drawn, taken away or
// loads around it: moved from under the pointer, it would come up beside it, and the browser makes
// no click of that (#5668). Part of `useHoldPlace` (hold-place.ts), which says when it is let go.

type Spot = { element: Element; top: number };

/** The floor of a scroller that has one (`.transcript-floor`): what it can be scrolled to at least. */
function floorOf(scroller: Element): HTMLElement | null {
  // Among the scroller's own last children, since a mark can be drawn after the floor (Repeat.tsx).
  // Read from the end: this runs on every scroll, and a search would walk the whole transcript.
  for (let child = scroller.lastElementChild; child; child = child.previousElementSibling)
    if (child.classList.contains("transcript-floor")) return child as HTMLElement;
  return null;
}

/** Only the floor moves. Passing its position through the scroller's style
 * would make the browser revisit the visible messages on every change. */
export function moveFloor(scroller: Element, top: number): void {
  const floor = floorOf(scroller);
  if (floor) floor.style.top = `${top}px`;
}

const floorTop = (scroller: Element): number =>
  Number.parseFloat(floorOf(scroller)?.style.top ?? "") || 0;

function raiseFloor(scroller: Element, top: number): void {
  if (floorTop(scroller) < top) moveFloor(scroller, top);
}

/**
 * Room above the chat's messages while one is pressed. A chat scrolled to its start can't be moved
 * down any further, so as what is above the press goes, such as a working line, this takes its place.
 */
const roomAbove = (scroller: Element): number =>
  Number.parseFloat((scroller.firstElementChild as HTMLElement | null)?.style.marginTop ?? "") || 0;

function makeRoom(scroller: Element, room: number): void {
  const column = scroller.firstElementChild as HTMLElement | null;
  if (column && roomAbove(scroller) !== room) column.style.marginTop = room > 0 ? `${room}px` : "";
}

export type PressPlace = ReturnType<typeof pressPlace>;

export function pressPlace() {
  let held: {
    scroller: Element;
    scrollTop: number;
    /** What is pressed, then all it is in, up to the chat's content. */
    spots: Spot[];
    /** Where the floor is to be once the press is over: where it was, or was put since. */
    floor: number;
    /** The page's frame it was pressed in, which alone knows when the pointer comes up in it. */
    frame: Element | null;
  } | null = null;
  const read = () => {
    if (!held) return;
    held.scrollTop = held.scroller.scrollTop;
    for (const spot of held.spots)
      if (spot.element.isConnected) spot.top = spot.element.getBoundingClientRect().top;
  };
  return {
    /** Whether a pointer is down: until it is up, nothing moves the view but the reader. */
    holding: () => held !== null,
    start(scroller: Element, pressed: Node, frame: Element | null = null) {
      const spots: Spot[] = [];
      const at = pressed instanceof Element ? pressed : pressed.parentElement;
      for (
        // A working line's words slide in as they change: the line itself holds, never its words.
        let each: Element | null = at?.closest(".status-line") ?? at;
        each && each !== scroller;
        each = each.parentElement
      )
        // A part of an icon that turns moves in place, and no layout moved it.
        if (each instanceof HTMLElement) spots.push({ element: each, top: 0 });
      // Pressed again before the last press was over, the floor is still that one's.
      const floor = held?.floor ?? floorTop(scroller);
      held = { scroller, scrollTop: 0, spots, floor, frame };
      read();
      // An elastic bounce is past either end, and is no place to rest at.
      raiseFloor(scroller, Math.min(held.scrollTop, scroller.scrollHeight - scroller.clientHeight));
    },
    /** The press is over: nothing of it is left, and the floor is where it would be without it. */
    stop() {
      if (!held) return;
      const { scroller, floor } = held;
      held = null;
      makeRoom(scroller, 0);
      moveFloor(scroller, floor);
    },
    /** The page's frame that is pressed, if it is one. */
    frame: () => held?.frame ?? null,
    /**
     * Puts the floor at `top` once the press is over, and until then never lower than it is: where
     * the content below gets shorter, the browser would move the view down to the new end.
     */
    pin(top: number) {
      if (!held) return;
      held.floor = top;
      raiseFloor(held.scroller, top);
    },
    /** Reads anew where what is pressed is, once something else has put the view. */
    read,
    /**
     * Moves the view by how far the layout moved what is pressed, and answers by how much. The
     * reader's own scroll moves it too, and is theirs. Gone from the page, what it was in holds.
     */
    keep(): number {
      if (!held) return 0;
      const { scroller, scrollTop, spots } = held;
      const spot = spots.find(({ element }) => element.isConnected && element.checkVisibility());
      const now = spot?.element.getBoundingClientRect().top ?? 0;
      // Still under the pointer, as what sticks to an edge is through a scroll.
      const still = !spot || Math.abs(now - spot.top) < 1;
      const off = still ? 0 : now - spot.top + scroller.scrollTop - scrollTop;
      if (Math.abs(off) < 1) {
        // Less than a pixel is left to add up, unless the reader scrolled.
        if (scroller.scrollTop !== scrollTop) read();
        return 0;
      }
      const before = scroller.scrollTop;
      const to = before + off - roomAbove(scroller);
      makeRoom(scroller, Math.max(0, -to));
      raiseFloor(scroller, to);
      scroller.scrollTop = to;
      read();
      return scroller.scrollTop - before;
    },
  };
}
