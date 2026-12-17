// Swiping a bot's row on Home (F-244, F-399), apart from how it is drawn: when a touch is a swipe,
// how far the row follows the finger, and whether it ends open. A touch that stays still is a tap
// or a hold, and one that goes up or down scrolls Home; only one that goes mostly sideways is a
// swipe. components/SwipeRow.tsx draws it. Pure, so the unit tests cover it; those the gesture
// calls are worklets, so the same rules run on the UI thread.

/** Each action's width behind the row, in points. */
export const SWIPE_ACTION_WIDTH = 84;
/** How far a finger goes sideways before the touch is a swipe and no longer a tap or a hold. */
export const SWIPE_SLOP = 12;

/** The touch has gone far enough sideways, and mostly sideways: it is a swipe. */
export function isSwipe(dx: number, dy: number): boolean {
  "worklet";
  return Math.abs(dx) > SWIPE_SLOP && Math.abs(dx) > 2 * Math.abs(dy);
}

/** Where the row is while the finger moves: never right of rest, never past its actions. */
export function swipeOffset(dx: number, open: boolean, width: number): number {
  "worklet";
  return Math.max(-width, Math.min(0, (open ? -width : 0) + dx));
}

/** Whether the row let go here without a flick ends open: past half its actions. */
export function pastHalf(dx: number, open: boolean, width: number): boolean {
  "worklet";
  return swipeOffset(dx, open, width) < -width / 2;
}

/** Whether the row ends open: past half its actions, or flicked that way. */
export function endsOpen(dx: number, vx: number, open: boolean, width: number): boolean {
  if (vx < -0.5) return true;
  if (vx > 0.5) return false;
  return pastHalf(dx, open, width);
}

/** The back gesture uses the left edge of the pane that owns Back. */
export function isBackSwipe(x: number, dx: number, dy: number): boolean {
  "worklet";
  return x >= 0 && x <= 24 && dx > 0 && isSwipe(dx, dy);
}

export function backOffset(dx: number, width: number): number {
  "worklet";
  return Math.min(width, Math.max(0, dx));
}

export function endsBack(dx: number, vx: number, width: number): boolean {
  return backOffset(dx, width) > width / 2 || (dx > SWIPE_SLOP && vx > 0.5);
}
