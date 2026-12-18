// The sidebar's width (#792): dragged by its edge, or moved with the keyboard, between a rail of
// pictures only and a widest width, and kept on this device. The widths are the ones
// docs/design/bot-opens-main.md section 2 names: the rail, the narrowest with names, the default.

import { useLayoutEffect, type RefObject } from "react";
import { readPreference, writePreference } from "./preferences.ts";

/** The rail of pictures only. */
export const RAIL_PICTURES = 72;
/** The narrowest sidebar that still shows names. */
export const RAIL_NARROWEST = 208;
/** The default width (tokens.css `--rail-width`). */
export const RAIL_DEFAULT = 280;
/** The default below a 900 px window (app.css, the compact layout). */
export const RAIL_DEFAULT_COMPACT = 248;
/** The widest the sidebar goes. */
export const RAIL_WIDEST = 400;
/** What the conversation keeps beside the sidebar (tokens.css `--conversation-min`). */
export const CONVERSATION_MIN = 440;
/** One arrow key's move; with Shift, four of them. */
export const RAIL_STEP = 8;

const KEY = "railWidth";

/**
 * A width the sidebar can take, from where the pointer is: under halfway between the rail and the
 * narrowest width with names it is the rail; above it, at least that narrowest width. There is no
 * width in between, where names would be cut to a letter or two. It is where a drag let go there
 * comes to rest.
 */
export function railWidthAt(x: number): number {
  if (!Number.isFinite(x) || x < (RAIL_PICTURES + RAIL_NARROWEST) / 2) return RAIL_PICTURES;
  return Math.min(RAIL_WIDEST, Math.max(RAIL_NARROWEST, Math.round(x)));
}

/** Where the sidebar's edge is drawn while the pointer drags it: under the pointer, every pixel. */
export function railWidthDragged(x: number): number {
  if (!Number.isFinite(x)) return RAIL_PICTURES;
  return Math.min(RAIL_WIDEST, Math.max(RAIL_PICTURES, Math.round(x)));
}

/** The fold under way, as the drag holds it: the edge where it began and where it ends. */
export type RailMove = { from: number; to: number; folding: boolean };

/**
 * A step of the edge's drag, with motion: at the narrowest width with names and above, the width
 * is the one under the pointer (`lay`). Below it the fold to the rail of pictures is held with its
 * edge under the pointer (`seek`), begun from where it is drawn, or turned round (`begin`, to the
 * width it moves to).
 */
export type RailStep =
  | { kind: "lay"; width: number }
  | { kind: "seek" }
  | { kind: "begin"; toward: number };

/** What a step of the drag to `edge` does, with `move` held and `laid` the width laid out. */
export function railDragStep(edge: number, move: RailMove | null, laid: number): RailStep {
  if (!move) {
    if (edge >= RAIL_NARROWEST || (laid === RAIL_PICTURES && edge <= RAIL_PICTURES))
      return { kind: "lay", width: edge };
    return { kind: "begin", toward: laid === RAIL_PICTURES ? RAIL_NARROWEST : RAIL_PICTURES };
  }
  const low = Math.min(move.from, move.to);
  const high = Math.max(move.from, move.to);
  if (edge >= low && edge <= high) return { kind: "seek" };
  // Past the rail, folded it stays; past where an unfold ends, the width follows the pointer.
  if (move.folding ? edge < low : edge > high)
    return move.folding ? { kind: "seek" } : { kind: "lay", width: edge };
  // Back past where it began.
  if (edge >= RAIL_NARROWEST) return { kind: "lay", width: edge };
  return { kind: "begin", toward: move.folding ? RAIL_NARROWEST : RAIL_PICTURES };
}

/**
 * Let go at `edge`: the pointer decides, never the move or the width laid out. It comes to rest at
 * `width`. A move held that ends there plays on (`release`); one that doesn't, or a width laid out
 * on the other side of the rail of pictures, turns there from where it is drawn (`turn`). With
 * motion `still` it goes there at once (`lay`, when the layout changes). `move` is what is held,
 * if anything still is: a resize ends a move, and so does motion turned off.
 */
export function railLetGo(
  edge: number,
  move: RailMove | null,
  laid: number,
  still: boolean,
): { width: number; then: "release" | "turn" | "lay" | "keep" } {
  const width = railWidthAt(edge);
  const crosses = (width === RAIL_PICTURES) !== (laid === RAIL_PICTURES);
  if (still) return { width, then: crosses ? "lay" : "keep" };
  if (move && width === Math.round(move.to)) return { width, then: "release" };
  return { width, then: move || crosses ? "turn" : "keep" };
}

/**
 * Whether the pointer, moved from `before` to `edge`, crosses where letting go turns from the rail
 * of pictures to a width with names: halfway between them, felt as a step either way.
 */
export function railLetGoFlips(edge: number, before: number): boolean {
  return (railWidthAt(edge) === RAIL_PICTURES) !== (railWidthAt(before) === RAIL_PICTURES);
}

/** The width shown in a window this wide: the conversation keeps its room; the rail always fits. */
export function railWidthShown(width: number, windowWidth: number | null): number {
  if (width === RAIL_PICTURES || windowWidth === null) return width;
  // Whole pixels, so the width can be kept: a zoomed window's width needn't be (#1410).
  return Math.max(RAIL_NARROWEST, Math.min(width, Math.floor(windowWidth - CONVERSATION_MIN)));
}

/** The default for a window this wide, when the person has set none. */
export function railDefault(windowWidth: number | null): number {
  return windowWidth !== null && windowWidth < 900 ? RAIL_DEFAULT_COMPACT : RAIL_DEFAULT;
}

/** The width a key moves the edge to, or null for a key the edge doesn't take. */
export function railWidthAfterKey(width: number, key: string, shift: boolean): number | null {
  const step = shift ? RAIL_STEP * 4 : RAIL_STEP;
  switch (key) {
    case "Home":
      return RAIL_PICTURES;
    case "End":
      return RAIL_WIDEST;
    case "ArrowLeft":
      return width <= RAIL_NARROWEST ? RAIL_PICTURES : Math.max(RAIL_NARROWEST, width - step);
    case "ArrowRight":
      return width === RAIL_PICTURES ? RAIL_NARROWEST : Math.min(RAIL_WIDEST, width + step);
    default:
      return null;
  }
}

/** What a screen reader hears for the edge's value. */
export function railWidthWords(width: number): string {
  return width === RAIL_PICTURES ? "Pictures only" : `${width} pixels`;
}

/** The width this device keeps, or null when none is kept or what is kept isn't a width. */
export function readRailWidth(): number | null {
  const stored = readPreference(KEY);
  if (stored === null || !/^\d{2,3}$/.test(stored)) return null;
  const width = Number(stored);
  return width === RAIL_PICTURES || (width >= RAIL_NARROWEST && width <= RAIL_WIDEST)
    ? width
    : null;
}

/** Keep a width on this device; null goes back to the default. */
export function writeRailWidth(width: number | null): void {
  writePreference(KEY, width === null ? null : String(width));
}

const UNFOLDED_KEY = "railWidthUnfolded";

/**
 * ⌘B (Ctrl+B) (F-626): from any width to the rail of pictures, and from the rail back to the
 * width kept before it folded (null: the default). `shown` is the width on screen, `kept` the one
 * this device keeps, `before` the one kept before the key folded it.
 */
export function railFoldToggled(
  shown: number,
  kept: number | null,
  before: number | null,
): { kept: number | null; before: number | null } {
  if (shown === RAIL_PICTURES) return { kept: before, before: null };
  return { kept: RAIL_PICTURES, before: kept };
}

/** ⌘B on a Mac, Ctrl+B elsewhere, with no other modifier: the key that folds the sidebar. */
export function isFoldKey(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
  mac: boolean,
): boolean {
  return (
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === "b"
  );
}

/** The width kept before ⌘B folded the sidebar, beside the width itself; null for the default. */
export function readRailUnfolded(): number | null {
  const stored = readPreference(UNFOLDED_KEY);
  if (stored === null || !/^\d{3}$/.test(stored)) return null;
  const width = Number(stored);
  return width >= RAIL_NARROWEST && width <= RAIL_WIDEST ? width : null;
}

export function writeRailUnfolded(width: number | null): void {
  writePreference(UNFOLDED_KEY, width === null ? null : String(width));
}

/**
 * At every width a bot's name keeps its letters longest: its label gives way first, down to a few
 * letters, and is taken out of view once the name would be cut too (docs/design/standard.md, 7).
 * A label out of view stays in its row's accessible name. Measured whenever the sidebar's width or
 * its rows change, a drag included, without a render.
 */
export function useNamesFirst(rail: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const nav = rail.current;
    if (!nav) return;
    const fit = () => {
      if (nav.dataset.width === "pictures") return;
      const labels: { label: HTMLElement; name: HTMLElement }[] = [];
      const show: HTMLElement[] = [];
      for (const label of nav.querySelectorAll<HTMLElement>(".bot-line .bot-label")) {
        const name = label.parentElement?.querySelector<HTMLElement>(".bot-name");
        if (!name) continue;
        if (label.hasAttribute("data-out")) {
          // A name still cut even on its own can't have room for a label.
          // Leave that row alone as the edge moves past it.
          if (name.scrollWidth > name.clientWidth) continue;
          show.push(label);
        }
        labels.push({ label, name });
      }
      for (const label of show) label.removeAttribute("data-out");
      // Measure together after restoring candidates, then hide what doesn't fit.
      const out = labels.filter(({ name }) => name.scrollWidth > name.clientWidth);
      for (const { label } of out) label.setAttribute("data-out", "");
    };
    // A store update can render the sidebar for each chunk of a reply. Measuring
    // then would force layout of the new chat text even if no bot row changed.
    const size = new ResizeObserver(fit);
    size.observe(nav);
    const rows = new MutationObserver((changes) => {
      if (
        changes.some(
          ({ type, target }) =>
            type === "childList" ||
            (type === "characterData"
              ? target.parentElement?.closest(".bot-line")
              : target === nav || (target as Element).matches(".bot")),
        )
      )
        fit();
    });
    rows.observe(nav, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: ["aria-current", "data-width"],
    });
    document.fonts.addEventListener("loadingdone", fit);
    return () => {
      rows.disconnect();
      size.disconnect();
      document.fonts.removeEventListener("loadingdone", fit);
    };
  }, [rail]);
}
