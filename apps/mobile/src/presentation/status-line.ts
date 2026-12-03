// What the chat's status line does with the rows around it (conversation.md, sections 5 and 7.8):
// a tap brings the running action's card into view by the smallest scroll, without opening it.
// Pure, so the unit tests cover it.

import type { RowBox } from "./reading-place.ts";

/**
 * Where the chat scrolls to show `box`, by the smallest scroll: its top just under the header band
 * (`band`) when it is above the view or taller than what the band leaves, else its foot at the
 * view's foot; null when it is in view already. Never past either end of the content.
 */
export function scrollToShow(
  box: Pick<RowBox, "y" | "height">,
  scrollY: number,
  view: number,
  content: number,
  band: number,
): number | null {
  const top = scrollY + band;
  const foot = scrollY + view;
  if (box.y >= top && box.y + box.height <= foot) return null;
  const y = box.y < top || box.height > view - band ? box.y - band : box.y + box.height - view;
  return Math.max(0, Math.min(content - view, y));
}
