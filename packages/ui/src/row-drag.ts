// A bot's row put in its place by dragging (F-624): pressed and held, it lifts and follows the
// pointer, the other rows make room as it passes, and letting go settles it into the place it
// made. Escape, a drop outside the rail, or a drop where it began put everything back. The pinned
// bots and the list are each their own group; a row moves only within its own. Near the list's
// top or foot it scrolls.

import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { haptic } from "./haptics.ts";
import { endRowMoves, holdRowPlaces } from "./rail-motion.ts";

export type DragGroup = "pinned" | "list";

/** A drag under way: the bot and its group. Where it would land is drawn, not rendered. */
export type RowDrag = { id: string; group: DragGroup };

/** How far a mouse moves before a press becomes a drag, and a touch held still before one can. */
export const DRAG_START_PX = 4;
export const TOUCH_HOLD_MS = 400;
/** A touch that moves this far before its hold is a scroll, not a drag. */
const TOUCH_SLOP_PX = 8;
/** How far past the rail's side a pointer can go and still drop in it. */
const OUTSIDE_PX = 16;
/** The place a row is in is held a little longer than another just as near. */
const STAY_PX = 5;

/** Keep the current place a few pixels longer so the row doesn't flicker between two. */
export function nearestPlace(
  places: readonly { y: number }[],
  aim: number,
  current: number,
): number {
  let best = current;
  let bestDistance = Infinity;
  places.forEach((place, index) => {
    const distance = Math.abs(place.y - aim) + (index === current ? 0 : STAY_PX);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  return best;
}

/** Where the row at `index` stands while the row from `from` is held over the place `to`. */
export function standsAt(index: number, from: number, to: number): number {
  if (index >= to && index < from) return index + 1;
  if (index > from && index <= to) return index - 1;
  return index;
}

/** What a screen reader hears after a move: the bot's new place in its group. */
export function placeWords(name: string, index: number, count: number): string {
  return `${name}, ${index + 1} of ${count}`;
}

/** Said once a move from another sort put the list in the person's own order. */
export const OWN_ORDER = "Bots are in your order now.";

/** What a screen reader hears when a move would take a bot past the end of its group. */
export function edgeWords(name: string, first: boolean): string {
  return `${name} is already ${first ? "first" : "last"}`;
}

/**
 * What one drag gives the trackpad: a lift as the row is taken up, a step at each place it comes
 * over (once per place, however far the pointer moves within it), and a return as it is let go into
 * a new place.
 */
export function dragFeel(from: number) {
  let over = from;
  haptic("lift");
  return {
    over(to: number) {
      if (to === over) return;
      over = to;
      haptic("align");
    },
    settled() {
      haptic("return");
    },
  };
}

/** A row's place in its group when the drag started, and how it is drawn now. */
type Place = { row: HTMLElement; y: number; height: number; span: number; drawn: string };

type Pending = {
  id: string;
  group: DragGroup;
  pointerId: number;
  x: number;
  y: number;
  item: HTMLElement;
  touch: boolean;
  held: boolean;
  active: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /** Once dragging: the rows of its group, its own place among them, and the place it is over. */
  places: Place[];
  from: number;
  to: number;
  feel: ReturnType<typeof dragFeel> | null;
};

/** What ends the wait of a press Escape put back, from its own pointer only. */
const RELEASE = ["pointerup", "pointercancel", "pointerdown"] as const;

/** Whether a click came from this pointer, not from a key, a script or another pointer. */
function fromPointer(click: MouseEvent, pointerId: number): boolean {
  return click instanceof PointerEvent ? click.pointerId === pointerId : click.detail > 0;
}

/**
 * The release that ends a drag is not also a click on the row: the next click from that pointer is
 * held back, and any other click is the person's, a key's included. The pointer pressed again, or a
 * timer after the release's own input, means its release made no click.
 */
function swallowClick(pointerId: number): void {
  const stop = () => {
    window.removeEventListener("click", swallow, true);
    window.removeEventListener("pointerdown", pressed, true);
    clearTimeout(timer);
  };
  const swallow = (click: MouseEvent) => {
    if (!fromPointer(click, pointerId)) return;
    click.preventDefault();
    click.stopPropagation();
    stop();
  };
  const pressed = (event: globalThis.PointerEvent) => {
    if (event.pointerId === pointerId) stop();
  };
  window.addEventListener("click", swallow, true);
  window.addEventListener("pointerdown", pressed, true);
  const timer = setTimeout(stop, 0);
}

/**
 * The drag of the rail's rows. `onPointerDown` goes on each row that can move, inside an element
 * marked `data-drag-item="<group>"` and `data-drag-id="<bot id>"`; `drag` says which row is in hand.
 * The rows are moved by transforms while it lasts, and `onDrop` gets the place the row was let go
 * in, among the rows of its group as shown.
 */
export function useRowDrag(options: {
  enabled: boolean;
  root: RefObject<HTMLElement | null>;
  onStart: () => void;
  onDrop: (id: string, group: DragGroup, index: number) => void;
}) {
  const [drag, setDrag] = useState<RowDrag | null>(null);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const pending = useRef<Pending | null>(null);
  const detach = useRef<(() => void) | null>(null);
  // Presses put back while their pointer is still down, each waiting for its own release.
  const putBack = useRef(new Set<() => void>());
  useEffect(() => {
    const waiting = putBack.current;
    return () => waiting.forEach((stop) => stop());
  }, []);

  /** End the press; a drag under way puts every row down, each gliding from where it is drawn. */
  const end = useCallback(() => {
    const press = pending.current;
    pending.current = null;
    detach.current?.();
    detach.current = null;
    if (!press) return;
    if (press.timer) clearTimeout(press.timer);
    if (!press.active) return;
    holdRowPlaces(latest.current.root.current);
    latest.current.root.current?.removeAttribute("data-sorting");
    press.item.removeAttribute("data-dragged");
    for (const place of press.places) place.row.style.removeProperty("transform");
    setDrag(null);
  }, []);
  useEffect(() => end, [end]);

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLElement>, id: string, group: DragGroup) => {
      if (!latest.current.enabled || event.button !== 0) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const item = event.currentTarget.closest<HTMLElement>("[data-drag-item]");
      if (!item) return;
      end();
      const press: Pending = {
        id,
        group,
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        item,
        touch: event.pointerType === "touch",
        held: event.pointerType !== "touch",
        active: false,
        timer: null,
        places: [],
        from: -1,
        to: -1,
        feel: null,
      };
      if (press.touch) press.timer = setTimeout(() => (press.held = true), TOUCH_HOLD_MS);
      pending.current = press;

      // Where the pointer is, and the list's frame while dragging.
      let x = press.x;
      let y = press.y;
      let frame = 0;
      let last = 0;
      let carry = 0;
      let scroller: HTMLElement = item;
      let view = { top: 0, bottom: 0, left: 0, right: 0 };
      let scrolledFrom = 0;
      let expansion: MutationObserver | undefined;

      /** Lift the row: measure every row of its group where it stands now. */
      const lift = (): boolean => {
        const root = latest.current.root.current;
        if (!root || !item.isConnected) return false;
        const rows = [...root.querySelectorAll<HTMLElement>(`[data-drag-item="${group}"]`)];
        if (rows.length < 2) return false;
        // A glide from the last move ends where it was going: the places are measured there.
        endRowMoves(root);
        scroller = item.closest<HTMLElement>(".rail-roster") ?? root;
        const box = scroller.getBoundingClientRect();
        const rail = (root.closest("nav") ?? root).getBoundingClientRect();
        view = {
          top: Math.max(0, box.top),
          bottom: Math.min(window.innerHeight, box.bottom),
          left: rail.left - OUTSIDE_PX,
          right: rail.right + OUTSIDE_PX,
        };
        scrolledFrom = scroller.scrollTop;
        press.places = rows.map((row) => {
          const at = row.querySelector(".bot-head")!.getBoundingClientRect();
          return {
            row,
            y: at.top + at.height / 2,
            height: at.height,
            span: row.getBoundingClientRect().height + parseFloat(getComputedStyle(row).marginTop),
            drawn: "",
          };
        });
        press.from = press.to = rows.indexOf(item);
        if (press.from === -1) return false;
        // Opening chats can shift the measured places without changing the order of the rows.
        expansion = new MutationObserver(cancelDrag);
        expansion.observe(scroller, { subtree: true, attributeFilter: ["aria-expanded"] });
        press.active = true;
        item.setAttribute("data-dragged", "");
        root.setAttribute("data-sorting", "");
        latest.current.onStart();
        setDrag({ id, group });
        press.feel = dragFeel(press.from);
        return true;
      };

      const draw = (place: Place, transform: string) => {
        if (place.drawn === transform) return;
        place.drawn = transform;
        if (transform) place.row.style.transform = transform;
        else place.row.style.removeProperty("transform");
      };

      /** The others make room: each stands where it will be if the row is let go over `to`. */
      const makeRoom = (to: number) => {
        press.feel?.over(to);
        if (to === press.to) return;
        press.to = to;
        press.places.forEach((place, index) => {
          if (index === press.from) return;
          // The gap follows the group in hand, including all of its unfolded tasks.
          const dy = (standsAt(index, press.from, to) - index) * press.places[press.from]!.span;
          draw(place, dy ? `translate3d(0, ${dy}px, 0)` : "");
        });
      };

      /**
       * Whether the group is still the rows the drag measured, in the same order: a move by key, a
       * filter or a new bot while the row is held makes its places stale, and the drag is put back.
       */
      const unchanged = () => {
        const root = latest.current.root.current;
        const rows = root ? root.querySelectorAll<HTMLElement>(`[data-drag-item="${group}"]`) : [];
        return (
          rows.length === press.places.length &&
          press.places.every((place, index) => rows[index] === place.row)
        );
      };

      const paint = (time: number) => {
        frame = 0;
        if (!press.active) return;
        if (!item.isConnected || !latest.current.enabled || !unchanged()) return end();
        // Near the top or the foot of the list, it scrolls, faster the nearer the edge.
        const elapsed = Math.min(34, Math.max(4, time - (last || time - 16)));
        last = time;
        const own = press.places[press.from]!;
        const zone = Math.min(25, own.height * 0.38, (view.bottom - view.top) * 0.2);
        const above = Math.min(1, Math.max(0, (view.top + zone - y) / zone));
        const below = Math.min(1, Math.max(0, (y - view.bottom + zone) / zone));
        const speed = (below * below - above * above) * 0.58;
        const most = scroller.scrollHeight - scroller.clientHeight;
        let scroll = scroller.scrollTop;
        if (speed && (scroll > 0 || speed > 0) && (scroll < most || speed < 0)) {
          const step = speed * elapsed + carry;
          carry = step - Math.trunc(step);
          scroll = Math.min(most, Math.max(0, scroll + Math.trunc(step)));
          scroller.scrollTop = scroll;
          frame = requestAnimationFrame(paint);
        }
        // Measured as the list was when the drag started: scrolling since moves every place by it.
        const scrolled = scroll - scrolledFrom;
        const half = own.height * 0.43;
        const aim = Math.min(
          Math.max(own.y + y - press.y + scrolled, view.top + scrolled + half),
          view.bottom + scrolled - half,
        );
        const outside = x < view.left || x > view.right;
        makeRoom(outside ? press.from : nearestPlace(press.places, aim, press.to));
        draw(own, `translate3d(0, ${aim - own.y}px, 0)`);
      };
      const schedule = () => {
        if (!frame && press.active) frame = requestAnimationFrame(paint);
      };

      const move = (moved: globalThis.PointerEvent) => {
        if (moved.pointerId !== press.pointerId) return;
        x = moved.clientX;
        y = moved.clientY;
        if (!press.active) {
          const distance = Math.hypot(x - press.x, y - press.y);
          if (press.touch && !press.held) {
            if (distance > TOUCH_SLOP_PX) end();
            return;
          }
          if (distance < DRAG_START_PX) return;
          // Alone in its group, it has nowhere to go: the press stays a press.
          if (!lift()) return end();
        }
        schedule();
      };
      const up = (released: globalThis.PointerEvent) => {
        if (released.pointerId !== press.pointerId) return;
        const active = press.active;
        if (active) {
          // The last move counts, drawn or not.
          x = released.clientX;
          y = released.clientY;
          cancelAnimationFrame(frame);
          paint(performance.now());
        }
        // Put back by that last paint (its rows changed under it), the drop lands nowhere.
        const held = pending.current === press;
        const { from, to } = press;
        end();
        if (!active) return;
        swallowClick(press.pointerId);
        if (held && to !== from && to !== -1) {
          latest.current.onDrop(id, group, to);
          press.feel?.settled();
        }
      };
      const cancel = (event: globalThis.PointerEvent) => {
        if (event.pointerId === press.pointerId) end();
      };
      const cancelDrag = () => {
        end();
        // The row is back, but the pointer is still down: letting go is no click on the row either.
        // Only this pointer ends the wait, let go, cancelled, or pressed again (the release was
        // lost); another pointer, or a press starting elsewhere, leaves it waiting.
        const pointerId = press.pointerId;
        const released = (event: globalThis.PointerEvent) => {
          if (event.pointerId !== pointerId) return;
          stop();
          if (event.type === "pointerup") swallowClick(pointerId);
        };
        const stop = () => {
          for (const type of RELEASE) window.removeEventListener(type, released, true);
          putBack.current.delete(stop);
        };
        for (const type of RELEASE) window.addEventListener(type, released, true);
        putBack.current.add(stop);
      };
      const key = (pressed: KeyboardEvent) => {
        if (pressed.key !== "Escape") return;
        if (!press.active) return end();
        pressed.preventDefault();
        pressed.stopPropagation();
        cancelDrag();
      };
      // A held touch that drags doesn't also scroll the list.
      const touchMove = (touched: TouchEvent) => {
        if (press.active || (press.touch && press.held)) touched.preventDefault();
      };
      // A long press that opens the row's menu is the menu's; once dragging, the drag's.
      const menu = (opened: MouseEvent) => {
        if (press.active) opened.preventDefault();
        else end();
      };
      // The window losing focus or changing size puts the row back: its places no longer hold.
      const lost = () => end();
      const scrolled = () => schedule();
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, true);
      window.addEventListener("touchmove", touchMove, { passive: false });
      window.addEventListener("contextmenu", menu, true);
      window.addEventListener("blur", lost);
      window.addEventListener("resize", lost);
      window.addEventListener("scroll", scrolled, true);
      detach.current = () => {
        expansion?.disconnect();
        cancelAnimationFrame(frame);
        frame = 0;
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, true);
        window.removeEventListener("touchmove", touchMove);
        window.removeEventListener("contextmenu", menu, true);
        window.removeEventListener("blur", lost);
        window.removeEventListener("resize", lost);
        window.removeEventListener("scroll", scrolled, true);
      };
    },
    [end],
  );

  return { drag, onPointerDown };
}
