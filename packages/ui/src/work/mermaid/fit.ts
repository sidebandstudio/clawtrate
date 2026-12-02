// A diagram's first view (F-639): always whole, shrunk to the room beside it, never wider. When
// shrinking draws its words smaller than the app's smallest text, the diagram offers a named
// "Open larger" beside its Source, so small text always has a visible way out.

import { FONT_SIZE } from "./svg.ts";

/** The app's smallest text (`--text-xs`): a diagram's words drawn smaller offer Open larger. */
export const SMALLEST_TEXT_PX = 12;

/** How much of its own size a diagram `width` pixels wide is drawn at in `room` pixels. */
export function fitScale(width: number, room: number): number {
  if (!(width > 0) || !(room > 0)) return 1;
  return Math.min(1, room / width);
}

/** Whether a diagram drawn at `scale` of its size offers its named Open larger. */
export function offersLarger(scale: number): boolean {
  return FONT_SIZE * scale < SMALLEST_TEXT_PX;
}
