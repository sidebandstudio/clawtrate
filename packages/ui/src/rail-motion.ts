// The bot list's motion: rows glide to their new places when the order changes, and the rows
// "All N bots" brings in fade in under those on screen, which stay. Transform and opacity only,
// measured first and last and played as the difference, never by animating layout. Under reduced
// motion nothing plays: every state is reached at once.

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

/** The rows that come in as "All N bots" opens, together. */
const REVEAL_EASE = "cubic-bezier(.19,.84,.22,1)";
const REVEAL_MS = 205;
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

/** The order a held change waits for: its group's rows, by bot, as they will be drawn. */
type Order = { group: string; ids: readonly string[] };
type Held = { places: Map<string, DOMRect>; frame: number; order: Order | null };
const held = new WeakMap<HTMLElement, Held>();

/**
 * Note where every row is drawn now, mid-glide or mid-drag included, before a change to the order.
 * The rail's next render plays each row from there to its new place; with no render by the next
 * frame (nothing moved), the next frame plays it. A change drawn only once a write is answered
 * says so with `holdRowsUntil`.
 */
export function holdRowPlaces(root: HTMLElement | null): void {
  if (!root || held.has(root) || stillMotion()) return;
  const places = new Map<string, DOMRect>();
  for (const [key, row] of movingRows(root)) places.set(key, row.getBoundingClientRect());
  const hold: Held = { places, frame: 0, order: null };
  held.set(root, hold);
  hold.frame = requestAnimationFrame(() => playRowMoves(root));
}

/**
 * The change `holdRowPlaces` noted is drawn once `write` is answered (the gateway keeps the order):
 * until `ids`, its group's new order, is drawn, every row stays where it was noted, and then glides
 * from there. Answered and still not drawn by the next frame, it plays as it is; a write that fails
 * glides the rows back to the order shown. A later move's wait takes the place of this one.
 */
export function holdRowsUntil(
  root: HTMLElement | null,
  group: string,
  ids: readonly string[],
  write: Promise<unknown>,
): void {
  const hold = root ? held.get(root) : undefined;
  if (!root || !hold) return;
  cancelAnimationFrame(hold.frame);
  const order: Order = { group, ids };
  hold.order = order;
  keepRows(root, hold);
  const waiting = () => held.get(root) === hold && hold.order === order;
  void write.then(
    () => {
      if (!waiting()) return;
      hold.order = null;
      hold.frame = requestAnimationFrame(() => playRowMoves(root));
    },
    () => {
      if (!waiting()) return;
      hold.order = null;
      playRowMoves(root);
    },
  );
}

/** Whether the rows of the order's group are drawn in its order, the bots shown of it at least. */
function drawnIn(root: HTMLElement, order: Order): boolean {
  const drawn = [...root.querySelectorAll<HTMLElement>(`[data-drag-item="${order.group}"]`)].map(
    (row) => row.dataset.dragId,
  );
  const want = order.ids.filter((id) => drawn.includes(id));
  const have = drawn.filter((id) => id !== undefined && order.ids.includes(id));
  return want.length === have.length && want.every((id, index) => have[index] === id);
}

/** Each row that stands away from where the hold noted it, and by how far. */
function eachMove(
  root: HTMLElement,
  hold: Held,
  move: (row: HTMLElement, x: number, y: number) => void,
): void {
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
    move(row, x, y);
  }
}

/** Every row held still where it was noted, until the order it waits for is drawn. */
function keepRows(root: HTMLElement, hold: Held): void {
  eachMove(root, hold, (row, x, y) => {
    const at = `translate3d(${x}px, ${y}px, 0)`;
    row.animate([{ transform: at }, { transform: at }], {
      id: MOVE,
      duration: 0,
      fill: "forwards",
    });
  });
}

/** Play each row from the place `holdRowPlaces` noted to where it is now. */
export function playRowMoves(root: HTMLElement): void {
  const hold = held.get(root);
  if (!hold) return;
  if (hold.order && root.isConnected && !drawnIn(root, hold.order)) return keepRows(root, hold);
  held.delete(root);
  cancelAnimationFrame(hold.frame);
  if (!root.isConnected) return;
  if (stillMotion()) return endRowMoves(root);
  eachMove(root, hold, (row, x, y) => {
    row.animate([{ transform: `translate3d(${x}px, ${y}px, 0)` }, { transform: "none" }], {
      id: MOVE,
      duration: settleMs(Math.hypot(x, y)),
      easing: SETTLE_EASE,
    });
  });
}

/**
 * Stop every row's glide where it ends, and a row's easing in as "All N bots" opens: a drag starting
 * measures the rows in their places, and the row in hand follows the pointer at once. A change still
 * waiting for its order is drawn when it comes, without a glide.
 */
export function endRowMoves(root: HTMLElement): void {
  const hold = held.get(root);
  if (hold?.order) {
    cancelAnimationFrame(hold.frame);
    held.delete(root);
  }
  for (const row of movingRows(root).values()) {
    stop(row, MOVE);
    stop(row, REVEAL);
  }
}

/** After each render of the rail, the rows a change of order moved glide from where they were. */
export function useRowMoves(root: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = root.current;
    // A row in hand is drawn where the pointer is; its drop plays the moves.
    if (element && !element.querySelector("[data-dragged]")) playRowMoves(element);
  });
}

/** Where the bot list's view ended, by list, as "All N bots" is pressed. */
const shownTo = new WeakMap<HTMLElement, number>();

/**
 * Note where the list's view ends just before every bot's view opens: the rows past it are the
 * ones that come in. The row whose top showed, faded, was on screen: it stays as it is.
 */
export function noteShownRows(roster: HTMLElement | null): void {
  if (roster) shownTo.set(roster, roster.getBoundingClientRect().bottom);
}

/**
 * "All N bots" opening or closing. Opening, the rows on screen stay as they are, where they are,
 * and those that come in under them fade in together, as one. Closing, the open bot's tasks rise
 * back under the list as one block, and the rows on screen stay. A press again mid-way starts each
 * row still fading from where it is drawn. `quiet`: the change came with another (the rail turning
 * to pictures), which moves nothing of this.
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
    const all = [...scroller.querySelectorAll<HTMLElement>(".bot-group")];
    const drawn = new Map<HTMLElement, Keyframe>();
    for (const row of all) {
      if (row.getAnimations().some((animation) => animation.id === REVEAL)) {
        const style = getComputedStyle(row);
        drawn.set(row, { opacity: style.opacity, transform: style.transform });
      }
      stop(row, REVEAL);
    }
    const tasks = closed ? list.current?.querySelector<HTMLElement>(".rail-tasks") : null;
    if (tasks) stop(tasks, REVEAL);
    const from = shownTo.get(scroller);
    shownTo.delete(scroller);
    if (quiet || stillMotion()) return;
    const view = scroller.getBoundingClientRect();
    for (const row of all) {
      const at = row.getBoundingClientRect();
      if (at.bottom <= view.top || at.top >= view.bottom) continue;
      const still = drawn.get(row);
      // Opening, a row comes in when it starts past the view's old end; one still fading carries
      // on from where it is either way.
      const comes = opened && from !== undefined && at.top >= from - 0.5;
      if (!comes && !still) continue;
      row.animate([still ?? { opacity: 0 }, { opacity: 1, transform: "none" }], {
        id: REVEAL,
        duration: REVEAL_MS,
        easing: REVEAL_EASE,
        fill: "backwards",
      });
    }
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
