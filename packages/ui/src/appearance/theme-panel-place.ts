// Where the theme panel sits on a desktop window (#3384): it opens at the top right below the title
// band, as tall as what it holds, is dragged by its header and resized from its corner, always kept
// wholly in the window and below the title band, and is remembered for the window on this device. Remembering is only a
// convenience: anything missing, unreadable or out of the window falls back to where it opens.

import { readPreference, writePreference } from "../preferences.ts";

/** Its place; `height` null while it is as tall as what it holds, until the person resizes it. */
export type Place = { left: number; top: number; width: number; height: number | null };
export type Room = { width: number; height: number; titlebarHeight?: number };

/** The room kept around the panel: from the window's edges, and the title band above it. */
export const EDGE = 16;
export const TITLE_BAND = 48;
// The Windows and Linux row follows the caption buttons at each zoom. Leave 8 whole pixels
// below it.
const titleBand = (room: Room) =>
  room.titlebarHeight === undefined ? TITLE_BAND : Math.ceil(room.titlebarHeight) + 8;
/** The panel's width as it opens, and the least size it may be resized to. */
export const OPEN_WIDTH = 360;
export const LEAST_SIZE = { width: 320, height: 260 };

const KEY = "themePanel.place";

/**
 * The panel's place kept in `room`: no smaller than its least, no larger than the room allows. A
 * panel as tall as what it holds keeps at least its least height below its top; it is never
 * taller than the room under its top (`mostHeight`), and scrolls inside past that.
 */
export function clampPlace(place: Place, room: Room): Place {
  const band = titleBand(room);
  const most = {
    width: Math.max(LEAST_SIZE.width, room.width - 2 * EDGE),
    height: mostHeight(band, room),
  };
  const width = Math.round(Math.min(most.width, Math.max(LEAST_SIZE.width, place.width)));
  const height =
    place.height === null
      ? null
      : Math.round(Math.min(most.height, Math.max(LEAST_SIZE.height, place.height)));
  const left = Math.round(Math.min(Math.max(EDGE, place.left), room.width - EDGE - width));
  const top = Math.round(
    Math.min(Math.max(band, place.top), room.height - EDGE - (height ?? LEAST_SIZE.height)),
  );
  return { left: Math.max(EDGE, left), top: Math.max(band, top), width, height };
}

/** At high zoom the room below the Windows and Linux row can be shorter than the usual minimum. */
export const mostHeight = (top: number, room: Room) =>
  Math.max(room.titlebarHeight === undefined ? LEAST_SIZE.height : 0, room.height - top - EDGE);

/** Where the panel opens in `room`: its top right, below the title band, as tall as it needs. */
export function openPlace(room: Room): Place {
  return clampPlace(
    { left: room.width - EDGE - OPEN_WIDTH, top: titleBand(room), width: OPEN_WIDTH, height: null },
    room,
  );
}

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** The place kept for this window, clamped into `room`; where it opens when none is kept. */
export function keptPlace(room: Room): Place {
  try {
    const kept: unknown = JSON.parse(readPreference(KEY) ?? "null");
    if (kept && typeof kept === "object") {
      const { left, top, width, height } = kept as Record<string, unknown>;
      if (finite(left) && finite(top) && finite(width) && (height === null || finite(height)))
        return clampPlace({ left, top, width, height }, room);
    }
  } catch {
    // Unreadable: where it opens.
  }
  return openPlace(room);
}

export function keepPlace(place: Place): void {
  try {
    writePreference(KEY, JSON.stringify(place));
  } catch {
    // Kept for this session only.
  }
}
