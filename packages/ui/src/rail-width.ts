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
 * width in between, where names would be cut to a letter or two.
 */
export function railWidthAt(x: number): number {
  if (!Number.isFinite(x) || x < (RAIL_PICTURES + RAIL_NARROWEST) / 2) return RAIL_PICTURES;
  return Math.min(RAIL_WIDEST, Math.max(RAIL_NARROWEST, Math.round(x)));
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
 * Narrower than its default, the sidebar gives a bot's name the room first: a label shows whole or
 * not at all, and the name is cut only when it doesn't fit by itself. At the default width and
 * wider the label gives way first, down to a few letters, and is taken out of view once the name
 * would be cut too (docs/design/standard.md, 7). A label out of view stays in its row's accessible
 * name. Measured whenever the sidebar's width or its rows change, a drag included, without a render.
 */
export function useNamesFirst(
  rail: RefObject<HTMLElement | null>,
  defaultWidth: number | null,
): void {
  useLayoutEffect(() => {
    const nav = rail.current;
    if (!nav) return;
    const fit = () => {
      const labels = Array.from(nav.querySelectorAll<HTMLElement>(".bot-line .bot-label"));
      for (const label of labels) label.removeAttribute("data-out");
      const narrow =
        defaultWidth !== null &&
        nav.dataset.width !== "pictures" &&
        nav.getBoundingClientRect().width < defaultWidth;
      if (narrow) nav.setAttribute("data-names-first", "");
      else nav.removeAttribute("data-names-first");
      // Read every row, then hide what doesn't fit: one layout, not one a row.
      const out = labels.filter((label) => {
        const line = label.parentElement;
        const name = line?.querySelector<HTMLElement>(".bot-name");
        const cut = name !== null && name !== undefined && name.scrollWidth > name.clientWidth;
        return narrow ? !line || line.scrollWidth > line.clientWidth || cut : cut;
      });
      for (const label of out) label.setAttribute("data-out", "");
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(nav);
    return () => observer.disconnect();
  });
}
