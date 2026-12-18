// Where the theme panel sits on a desktop window (#3384): it opens at the top right below the title
// band, is dragged by its header and resized from its corner, always kept wholly in the window and
// below the title band, and is remembered for the window on this device. Remembering is only a
// convenience: anything missing, unreadable or out of the window falls back to where it opens.

import { readPreference, writePreference } from "../preferences.ts";

export type Place = { left: number; top: number; width: number; height: number };
export type Room = { width: number; height: number };

/** The room kept around the panel: from the window's edges, and the title band above it. */
export const EDGE = 16;
export const TITLE_BAND = 48;
/** The panel's size as it opens, and the least it may be resized to. */
export const OPEN_SIZE = { width: 360, height: 600 };
export const LEAST_SIZE = { width: 320, height: 260 };

const KEY = "themePanel.place";

/** The panel's place kept in `room`: no smaller than its least, no larger than the room allows. */
export function clampPlace(place: Place, room: Room): Place {
  const most = {
    width: Math.max(LEAST_SIZE.width, room.width - 2 * EDGE),
    height: Math.max(LEAST_SIZE.height, room.height - TITLE_BAND - EDGE),
  };
  const width = Math.round(Math.min(most.width, Math.max(LEAST_SIZE.width, place.width)));
  const height = Math.round(Math.min(most.height, Math.max(LEAST_SIZE.height, place.height)));
  const left = Math.round(Math.min(Math.max(EDGE, place.left), room.width - EDGE - width));
  const top = Math.round(Math.min(Math.max(TITLE_BAND, place.top), room.height - EDGE - height));
  return { left: Math.max(EDGE, left), top: Math.max(TITLE_BAND, top), width, height };
}

/** Where the panel opens in `room`: its top right, below the title band. */
export function openPlace(room: Room): Place {
  return clampPlace(
    {
      left: room.width - EDGE - OPEN_SIZE.width,
      top: TITLE_BAND,
      width: OPEN_SIZE.width,
      height: Math.min(OPEN_SIZE.height, room.height - TITLE_BAND - EDGE),
    },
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
      if (finite(left) && finite(top) && finite(width) && finite(height))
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
