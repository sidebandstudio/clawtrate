// A presentation's strip of slides (F-652): which thumbnails are drawn, the slide a key or a press
// goes to, and where focus goes as the strip opens and closes. Plain arithmetic, so every rule holds
// without a browser; `PptxBody.tsx` draws it. The thumbnails are drawn from the slides the reader
// already read: nothing more is read, and only `MAX_PPTX_THUMBS` of them are drawn at once.

import { MAX_PPTX_THUMBS } from "@clawtrate/core";

/** A thumbnail's width in the strip, in CSS pixels: the PDF strip's. */
export const THUMB_WIDTH = 96;
/** The room between two thumbnails, and under each for its number. */
export const THUMB_GAP = 10;
export const THUMB_NUMBER = 18;

/**
 * The room one thumbnail takes along the strip: down a column, or across a row. Down a column a
 * thumbnail is as tall as the deck's shape makes it, seldom a whole number of pixels (an A4
 * slide's is 66.46), so this is not rounded: a whole step drifts from the drawn thumbnails.
 */
export const thumbStep = (aspect: number, across: boolean): number =>
  across ? THUMB_WIDTH + THUMB_GAP : THUMB_WIDTH / aspect + THUMB_NUMBER + THUMB_GAP;

/**
 * The thumbnails drawn: those the strip's view shows from `start` over `view` pixels, then those
 * next to them, at most `most` in all and never past the `count` there are. Every other slide is
 * a numbered box until it comes near. A view that shows more than `most` draws its middle `most`,
 * so the boxes are the slivers at its edges, and the `current` slide is drawn while it is in view.
 */
export function thumbWindow(
  start: number,
  view: number,
  step: number,
  count: number,
  current = -1,
  most: number = MAX_PPTX_THUMBS,
): { from: number; to: number } {
  if (count < 1 || most < 1 || !(step > 0)) return { from: 0, to: -1 };
  const top = Math.max(0, start);
  const size = Math.max(0, view);
  const first = Math.min(count - 1, Math.floor(top / step));
  const seen = Math.max(1, Math.ceil(size / step) + 1);
  const room = Math.min(most, count);
  // What is seen, then the same either side as far as the bound lets.
  const spare = Math.max(0, room - seen);
  let from =
    seen > room ? Math.round((top + size / 2) / step - room / 2) : first - Math.floor(spare / 2);
  if (current * step < top + size && (current + 1) * step > top)
    from = Math.max(Math.min(from, current), current - room + 1);
  from = Math.max(0, Math.min(count - room, from));
  return { from, to: from + room - 1 };
}

/** Whether a thumbnail is drawn as its slide, or as a numbered box. */
export const drawn = (index: number, window: { from: number; to: number }): boolean =>
  index >= window.from && index <= window.to;

/** The slide a key takes the strip to, from 0, kept to the slides shown; null for another key. */
export function thumbKey(
  key: string,
  modified: boolean,
  current: number,
  shown: number,
): number | null {
  if (shown < 1 || modified) return null;
  const to =
    key === "ArrowDown" || key === "ArrowRight"
      ? current + 1
      : key === "ArrowUp" || key === "ArrowLeft"
        ? current - 1
        : key === "Home"
          ? 0
          : key === "End"
            ? shown - 1
            : null;
  return to === null ? null : Math.min(shown - 1, Math.max(0, to));
}

/** The strip, open or not, and where focus goes next: the control, a thumbnail, or nowhere. */
export type StripState = { open: boolean; focus: "control" | number | null };

export type StripAction =
  | { type: "toggle"; current: number }
  | { type: "close" }
  | { type: "jump"; to: number }
  | { type: "focused" };

/**
 * The strip after an action: opening puts focus on the slide you are on; closing, by the control
 * or by Escape, gives it back to the control; a jump keeps it on the thumbnail chosen.
 */
export function stripAfter(state: StripState, action: StripAction): StripState {
  switch (action.type) {
    case "toggle":
      return state.open ? { open: false, focus: "control" } : { open: true, focus: action.current };
    case "close":
      return state.open ? { open: false, focus: "control" } : state;
    case "jump":
      return state.open ? { open: true, focus: action.to } : state;
    case "focused":
      return { ...state, focus: null };
  }
}
