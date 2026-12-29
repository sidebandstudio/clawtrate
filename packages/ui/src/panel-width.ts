// The Work pane's width (#1370): dragged by its inner edge, or moved with the keyboard, from its
// default up to where the conversation keeps its own minimum, and kept on this device as the
// sidebar's is (`rail-width.ts`). Never narrower than the default.

import { readPreference, writePreference } from "./preferences.ts";
import { CONVERSATION_MIN } from "./rail-width.ts";

/** The default width, and the narrowest (tokens.css `--panel-width`). */
export const PANEL_DEFAULT = 392;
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
  narrowest = PANEL_DEFAULT,
): number | null {
  const step = shift ? PANEL_STEP * 4 : PANEL_STEP;
  switch (key) {
    case "Home":
      return narrowest;
    case "End":
      return widest;
    case "ArrowLeft":
      return Math.min(widest, width + step);
    case "ArrowRight":
      return Math.max(narrowest, width - step);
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

// While a file is open in a reader and the pane is docked, the pane is at a reading width (#1370):
// by default half of the room beside the sidebar, and what the person drags it to while reading is
// kept on its own, apart from the pane's width for its lists and other tabs.

const READING_KEY = "readingWidth";

/** The reading width's default: half the main pane, within the pane's own limits. */
export function readingDefault(mainWidth: number | null): number {
  return panelWidthShown(mainWidth === null ? PANEL_DEFAULT : mainWidth / 2, mainWidth, true);
}

/**
 * The pane's width now: the reading width while a file is open in a reader, else its own; each
 * the one this device keeps, else its default, fitted to the main pane.
 */
export function paneWidthNow(
  reading: boolean,
  kept: { panel: number | null; reading: number | null },
  mainWidth: number | null,
): number {
  return reading
    ? panelWidthShown(kept.reading ?? readingDefault(mainWidth), mainWidth, true)
    : panelWidthShown(kept.panel ?? PANEL_DEFAULT, mainWidth, true);
}

/** The narrowest the pane was before it widened to `PANEL_DEFAULT`: a width kept from then counts. */
const PANEL_NARROWEST_EVER = 360;

/**
 * The reading width this device keeps, or null; read as defensively as the pane's own. One kept
 * when the pane could be narrower is brought up to its narrowest now, not dropped.
 */
export function readReadingWidth(): number | null {
  const stored = readPreference(READING_KEY);
  if (stored === null || !/^\d{3,4}$/.test(stored)) return null;
  const width = Number(stored);
  return width >= PANEL_NARROWEST_EVER && width <= PANEL_WIDEST_KEPT
    ? Math.max(PANEL_DEFAULT, width)
    : null;
}

/** Keep a reading width on this device; null goes back to the default, half the room. */
export function writeReadingWidth(width: number | null): void {
  writePreference(
    READING_KEY,
    width === null || !Number.isFinite(width)
      ? null
      : String(Math.min(PANEL_WIDEST_KEPT, Math.max(PANEL_DEFAULT, Math.round(width)))),
  );
}
