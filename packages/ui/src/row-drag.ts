// A bot's row put in its place by dragging (F-624): pressed and held, it follows the pointer, a
// line shows where it will land, and letting go puts it there. Escape while dragging puts it back.
// The pinned bots and the list are each their own group; a row moves only within its own.

import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";

export type DragGroup = "pinned" | "list";

/** A drag under way: the bot, its group, and where the line shows (null: nowhere yet). */
export type RowDrag = { id: string; group: DragGroup; over: string | null; before: boolean };

/** How far a mouse moves before a press becomes a drag, and a touch held still before one can. */
export const DRAG_START_PX = 4;
export const TOUCH_HOLD_MS = 400;
/** A touch that moves this far before its hold is a scroll, not a drag. */
const TOUCH_SLOP_PX = 8;

type Box = { id: string; left: number; top: number; width: number; height: number };

/**
 * Where a dragged row would land: before or after the row nearest the pointer, by the pointer's
 * place on that row's `axis` (across a grid of pinned pictures, x; down a list, y). Null when there
 * is no other row.
 */
export function landing(
  boxes: readonly Box[],
  dragged: string,
  x: number,
  y: number,
  axis: "x" | "y",
): { over: string; before: boolean } | null {
  let best: { box: Box; distance: number } | null = null;
  for (const box of boxes) {
    if (box.id === dragged) continue;
    const dx = Math.max(box.left - x, 0, x - (box.left + box.width));
    const dy = Math.max(box.top - y, 0, y - (box.top + box.height));
    const distance = Math.hypot(dx, dy);
    if (best === null || distance < best.distance) best = { box, distance };
  }
  if (!best) return null;
  const { box } = best;
  const before = axis === "x" ? x < box.left + box.width / 2 : y < box.top + box.height / 2;
  return { over: box.id, before };
}

/** The place a dropped row takes in its group, from where its line showed. */
export function dropIndex(
  shown: readonly string[],
  dragged: string,
  over: string,
  before: boolean,
): number {
  const without = shown.filter((id) => id !== dragged);
  const at = without.indexOf(over);
  return at === -1 ? shown.indexOf(dragged) : before ? at : at + 1;
}

/** What a screen reader hears after a move: the bot's new place in its group. */
export function placeWords(name: string, index: number, count: number): string {
  return `${name}, ${index + 1} of ${count}`;
}

/** What a screen reader hears when a move would take a bot past the end of its group. */
export function edgeWords(name: string, first: boolean): string {
  return `${name} is already ${first ? "first" : "last"}`;
}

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
  /** How far the dragged row is drawn from its place. */
  dx: number;
  dy: number;
  timer: ReturnType<typeof setTimeout> | null;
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
 * marked `data-drag-item="<group>"` and `data-drag-id="<bot id>"`; `drag` says what the rail
 * draws: the line on the row named `over`. `onDrop` gets the place the line showed.
 */
export function useRowDrag(options: {
  enabled: boolean;
  root: RefObject<HTMLElement | null>;
  axis: (group: DragGroup) => "x" | "y";
  onStart: () => void;
  onDrop: (id: string, group: DragGroup, over: string, before: boolean) => void;
}) {
  const [drag, setDrag] = useState<RowDrag | null>(null);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const pending = useRef<Pending | null>(null);
  const shown = useRef<RowDrag | null>(null);
  const detach = useRef<(() => void) | null>(null);
  // Presses Escape put back while their pointer is still down, each waiting for its own release.
  const putBack = useRef(new Set<() => void>());
  useEffect(() => {
    const waiting = putBack.current;
    return () => waiting.forEach((stop) => stop());
  }, []);

  const show = useCallback((next: RowDrag | null) => {
    const now = shown.current;
    if (
      now?.id === next?.id &&
      now?.over === next?.over &&
      now?.before === next?.before &&
      now?.group === next?.group
    )
      return;
    shown.current = next;
    setDrag(next);
  }, []);

  const end = useCallback(() => {
    const press = pending.current;
    if (press) {
      if (press.timer) clearTimeout(press.timer);
      press.item.style.removeProperty("transform");
      press.item.removeAttribute("data-dragged");
    }
    pending.current = null;
    detach.current?.();
    detach.current = null;
    show(null);
  }, [show]);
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
        dx: 0,
        dy: 0,
        timer: null,
      };
      if (press.touch) press.timer = setTimeout(() => (press.held = true), TOUCH_HOLD_MS);
      pending.current = press;

      const place = (x: number, y: number) => {
        const root = latest.current.root.current;
        if (!root) return;
        const axis = latest.current.axis(group);
        const boxes = [...root.querySelectorAll<HTMLElement>(`[data-drag-item="${group}"]`)].map(
          (element) => {
            const rect = element.getBoundingClientRect();
            // The dragged row is drawn where the pointer is; its own box is where it was.
            const own = element === item;
            return {
              id: element.dataset.dragId ?? "",
              left: rect.left - (own ? press.dx : 0),
              top: rect.top - (own ? press.dy : 0),
              width: rect.width,
              height: rect.height,
            };
          },
        );
        const to = landing(boxes, id, x, y, axis);
        show({ id, group, over: to?.over ?? null, before: to?.before ?? true });
      };
      const move = (moved: globalThis.PointerEvent) => {
        if (moved.pointerId !== press.pointerId) return;
        const dx = moved.clientX - press.x;
        const dy = moved.clientY - press.y;
        const distance = Math.hypot(dx, dy);
        if (!press.active) {
          if (press.touch && !press.held) {
            if (distance > TOUCH_SLOP_PX) end();
            return;
          }
          if (distance < DRAG_START_PX) return;
          press.active = true;
          item.setAttribute("data-dragged", "");
          latest.current.onStart();
        }
        press.dx = latest.current.axis(group) === "x" ? dx : 0;
        press.dy = dy;
        item.style.transform = `translate(${press.dx}px, ${press.dy}px)`;
        place(moved.clientX, moved.clientY);
      };
      const up = (released: globalThis.PointerEvent) => {
        if (released.pointerId !== press.pointerId) return;
        const at = shown.current;
        const active = press.active;
        end();
        if (!active) return;
        swallowClick(press.pointerId);
        if (at?.over) latest.current.onDrop(id, group, at.over, at.before);
      };
      const cancel = (event: globalThis.PointerEvent) => {
        if (event.pointerId === press.pointerId) end();
      };
      const key = (pressed: KeyboardEvent) => {
        if (pressed.key !== "Escape") return;
        if (!press.active) return end();
        pressed.preventDefault();
        pressed.stopPropagation();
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
      // A held touch that drags doesn't also scroll the list.
      const touchMove = (touched: TouchEvent) => {
        if (press.active || (press.touch && press.held)) touched.preventDefault();
      };
      // A long press that opens the row's menu is the menu's; once dragging, the drag's.
      const menu = (opened: MouseEvent) => {
        if (press.active) opened.preventDefault();
        else end();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, true);
      window.addEventListener("touchmove", touchMove, { passive: false });
      window.addEventListener("contextmenu", menu, true);
      detach.current = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, true);
        window.removeEventListener("touchmove", touchMove);
        window.removeEventListener("contextmenu", menu, true);
      };
    },
    [end, show],
  );

  return { drag, onPointerDown };
}
