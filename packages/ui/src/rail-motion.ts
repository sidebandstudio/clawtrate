// The bot list's motion: rows glide to their new places when the order changes, and the list
// eases in when "All N bots" opens or closes. Transform and opacity only, measured first and last
// and played as the difference, never by animating layout. Under reduced motion nothing plays:
// every state is reached at once.

import { useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Whether the person asked for less motion, in the system or the app's own setting. With no way to
 * ask, nothing moves.
 */
export function stillMotion(): boolean {
  if (globalThis.document?.documentElement.dataset.motion === "reduce") return true;
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
}

/** A row let go, or moved by a key, settles into its place with a slight overshoot. */
const SETTLE_EASE = "cubic-bezier(.18,.91,.23,1.04)";
/** Longer for a longer way, never past `SETTLE_MAX_MS`. */
const settleMs = (distance: number) => Math.min(SETTLE_MAX_MS, 205 + distance * 0.88);
const SETTLE_MAX_MS = 360;

/** The list easing in as "All N bots" opens or closes, row by row. */
const REVEAL_EASE = "cubic-bezier(.19,.84,.22,1)";
const REVEAL_MS = 205;
const REVEAL_STEP_MS = 10;
/** The open bot's tasks coming back under the list as every bot's view closes. */
const TASKS_EASE = "cubic-bezier(.18,.83,.2,1)";
const TASKS_MS = 240;

const MOVE = "rail-row-move";
const REVEAL = "rail-reveal";

/** The rows that move: each place in a group a bot can be dragged in, by its bot. */
function movingRows(root: HTMLElement): Map<string, HTMLElement> {
  const rows = new Map<string, HTMLElement>();
  for (const row of root.querySelectorAll<HTMLElement>("[data-drag-item][data-drag-id]"))
    rows.set(`${row.dataset.dragItem}:${row.dataset.dragId}`, row);
  return rows;
}

function stop(element: Element, id: string): void {
  for (const animation of element.getAnimations()) if (animation.id === id) animation.cancel();
}

type Held = { places: Map<string, DOMRect>; frame: number };
const held = new WeakMap<HTMLElement, Held>();

/**
 * Note where every row is drawn now, mid-glide or mid-drag included, before a change to the order.
 * The rail's next render plays each row from there to its new place; with no render by the next
 * frame (nothing moved), the next frame plays it.
 */
export function holdRowPlaces(root: HTMLElement | null): void {
  if (!root || held.has(root) || stillMotion()) return;
  const places = new Map<string, DOMRect>();
  for (const [key, row] of movingRows(root)) places.set(key, row.getBoundingClientRect());
  const hold: Held = { places, frame: 0 };
  held.set(root, hold);
  hold.frame = requestAnimationFrame(() => playRowMoves(root));
}

/** Play each row from the place `holdRowPlaces` noted to where it is now. */
export function playRowMoves(root: HTMLElement): void {
  const hold = held.get(root);
  if (!hold) return;
  held.delete(root);
  cancelAnimationFrame(hold.frame);
  if (!root.isConnected || stillMotion()) return;
  const rows = [...movingRows(root)];
  // A glide still under way ends first, so where a row is now is its place.
  for (const [, row] of rows) stop(row, MOVE);
  for (const [key, row] of rows) {
    const was = hold.places.get(key);
    const now = row.getBoundingClientRect();
    if (!was || !now.height) continue;
    const x = was.left - now.left;
    const y = was.top - now.top;
    if (Math.abs(x) + Math.abs(y) < 0.4 || Math.abs(y) > window.innerHeight) continue;
    row.animate([{ transform: `translate3d(${x}px, ${y}px, 0)` }, { transform: "none" }], {
      id: MOVE,
      duration: settleMs(Math.hypot(x, y)),
      easing: SETTLE_EASE,
    });
  }
}

/** Stop every row's glide where it ends: a drag starting measures the rows in their places. */
export function endRowMoves(root: HTMLElement): void {
  for (const row of movingRows(root).values()) stop(row, MOVE);
}

/** After each render of the rail, the rows a change of order moved glide from where they were. */
export function useRowMoves(root: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = root.current;
    // A row in hand is drawn where the pointer is; its drop plays the moves.
    if (element && !element.querySelector("[data-dragged]")) playRowMoves(element);
  });
}

/**
 * "All N bots" opening or closing: the rows in view ease in, a few at a time, and on closing the
 * open bot's tasks rise back under the list as one block. Opening, the first rows stay still: they
 * are where they were. `quiet`: the change came with another (the rail turning to pictures), which
 * moves nothing of this.
 */
export function useAllBotsMotion(
  roster: RefObject<HTMLElement | null>,
  list: RefObject<HTMLElement | null>,
  open: boolean,
  quiet: boolean,
): void {
  const was = useRef(open);
  useLayoutEffect(() => {
    const opened = open && !was.current;
    const closed = !open && was.current;
    was.current = open;
    const scroller = roster.current;
    if ((!opened && !closed) || !scroller) return;
    // A press again mid-way starts from where each row is drawn: the last easing ends first.
    const all = [...scroller.querySelectorAll<HTMLElement>(".bot-group")];
    for (const row of all) stop(row, REVEAL);
    const tasks = closed ? list.current?.querySelector<HTMLElement>(".rail-tasks") : null;
    if (tasks) stop(tasks, REVEAL);
    if (quiet || stillMotion()) return;
    const view = scroller.getBoundingClientRect();
    const rows = all.filter((row) => {
      const at = row.getBoundingClientRect();
      return at.bottom > view.top && at.top < view.bottom;
    });
    rows.forEach((row, index) => {
      if (opened && index < 3) return;
      row.animate(
        [
          { opacity: opened ? 0.2 : 0.77, transform: `translateY(${opened ? -8 : 4}px)` },
          { opacity: 1, transform: "none" },
        ],
        {
          id: REVEAL,
          duration: REVEAL_MS,
          delay: Math.max(0, index - 2) * REVEAL_STEP_MS,
          easing: REVEAL_EASE,
          fill: "backwards",
        },
      );
    });
    if (tasks)
      tasks.animate(
        [
          { opacity: 0.2, transform: "translateY(12px)" },
          { opacity: 1, transform: "none" },
        ],
        { id: REVEAL, duration: TASKS_MS, easing: TASKS_EASE },
      );
  }, [open, quiet, roster, list]);
}
