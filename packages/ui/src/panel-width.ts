// The Work pane's width (#1370): dragged by its inner edge, or moved with the keyboard, from its
// default up to where the conversation keeps its own minimum, and kept on this device as the
// sidebar's is (`rail-width.ts`). Never narrower than the default.

import { readPreference, writePreference } from "./preferences.ts";
import { CONVERSATION_MIN } from "./rail-width.ts";

/** The default width, and the narrowest (tokens.css `--panel-width`). */
export const PANEL_DEFAULT = 360;
/** What a drawer leaves of the conversation at its left (app.css: `calc(100% - 56px)`). */
export const DRAWER_GAP = 56;
/** The widest width kept, whatever the window: a width is shown fitted to the window anyway. */
export const PANEL_WIDEST_KEPT = 4096;
/** One arrow key's move; with Shift, four of them. */
export const PANEL_STEP = 16;

const KEY = "panelWidth";

/**
 * The widest the pane can be in a main pane `mainWidth` wide: docked, the conversation keeps
 * `CONVERSATION_MIN` beside it; as a drawer, the strip at its left. Never below the default.
 */
export function panelWidest(mainWidth: number | null, docked: boolean): number {
  if (mainWidth === null) return PANEL_DEFAULT;
  return Math.max(PANEL_DEFAULT, Math.floor(mainWidth - (docked ? CONVERSATION_MIN : DRAWER_GAP)));
}

/** The width shown: the one asked for, between the default and the widest the window allows. */
export function panelWidthShown(width: number, mainWidth: number | null, docked: boolean): number {
  if (!Number.isFinite(width)) return PANEL_DEFAULT;
  return Math.min(panelWidest(mainWidth, docked), Math.max(PANEL_DEFAULT, Math.round(width)));
}

/**
 * The width a key moves the edge to, or null for a key the edge doesn't take. The edge is the
 * pane's left side: Left moves it left, so the pane grows.
 */
export function panelWidthAfterKey(
  width: number,
  key: string,
  shift: boolean,
  widest: number,
): number | null {
  const step = shift ? PANEL_STEP * 4 : PANEL_STEP;
  switch (key) {
    case "Home":
      return PANEL_DEFAULT;
    case "End":
      return widest;
    case "ArrowLeft":
      return Math.min(widest, width + step);
    case "ArrowRight":
      return Math.max(PANEL_DEFAULT, width - step);
    default:
      return null;
  }
}

/** What a screen reader hears for the edge's value. */
export const panelWidthWords = (width: number): string => `${width} pixels`;

/** The width this device keeps, or null when none is kept or what is kept isn't a width. */
export function readPanelWidth(): number | null {
  const stored = readPreference(KEY);
  if (stored === null || !/^\d{3,4}$/.test(stored)) return null;
  const width = Number(stored);
  return width >= PANEL_DEFAULT && width <= PANEL_WIDEST_KEPT ? width : null;
}

/** Keep a width on this device; null goes back to the default. */
export function writePanelWidth(width: number | null): void {
  writePreference(
    KEY,
    width === null || width <= PANEL_DEFAULT ? null : String(Math.min(width, PANEL_WIDEST_KEPT)),
  );
}
