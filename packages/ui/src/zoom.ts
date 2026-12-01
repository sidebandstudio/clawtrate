// Zoom and pan for a picture (F-117), as plain arithmetic: where a picture sits in its frame, how
// far it may be enlarged, what a key does to it. The views that draw it are in ZoomView.tsx.
//
// A view is the picture's scale and the frame pixel its top left corner sits on. It starts fitted:
// the whole picture in the frame (or across its width, in the Work pane), never enlarged past its
// own size. It never goes smaller than that, and never larger than 800% or than a drawn page of a
// PDF may be (`MAX_CANVAS_SIDE` a side, `MAX_CANVAS_PIXELS` in all, in device pixels), whichever
// is less; a picture whose fit is already past that bound stays at its fit.

import { MAX_CANVAS_PIXELS, MAX_CANVAS_SIDE } from "@clawtrate/core";

export type Size = { width: number; height: number };
export type Point = { x: number; y: number };
/** The picture's scale, and where its top left corner sits in the frame, in CSS pixels. */
export type View = { scale: number; x: number; y: number };
export type Limits = { fit: number; max: number };

/** The most a picture is enlarged: 800%. */
export const MAX_ZOOM = 8;
/** The scales `+` and `-` step through; the fit and the bound are stops too. */
export const ZOOM_STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8] as const;
/** How far an arrow key moves a zoomed picture, in CSS pixels. */
export const PAN_STEP = 64;

/**
 * The frame a picture is fitted to: the whole frame, or, `acrossWidth`, its width, the frame
 * then being as tall as the fitted picture.
 */
export function zoomFrame(picture: Size, frame: Size, acrossWidth: boolean): Size {
  if (!acrossWidth) return frame;
  return { width: frame.width, height: picture.height * fitOf(picture, frame, true) };
}

function fitOf(picture: Size, frame: Size, acrossWidth: boolean): number {
  const fit = Math.min(
    1,
    frame.width / picture.width,
    acrossWidth ? Infinity : frame.height / picture.height,
  );
  return fit > 0 && Number.isFinite(fit) ? fit : 1;
}

/** The smallest and largest scale of `picture` in `frame`, at `pixelRatio` device pixels a pixel. */
export function zoomLimits(
  picture: Size,
  frame: Size,
  pixelRatio: number,
  acrossWidth = false,
): Limits {
  const fit = fitOf(picture, frame, acrossWidth);
  const ratio = pixelRatio > 0 ? pixelRatio : 1;
  const bound = Math.min(
    MAX_ZOOM,
    MAX_CANVAS_SIDE / (Math.max(picture.width, picture.height) * ratio),
    Math.sqrt(MAX_CANVAS_PIXELS / (picture.width * picture.height)) / ratio,
  );
  return { fit, max: Math.max(fit, bound) };
}

/**
 * `view` within its limits: the scale between fit and bound; on each axis the picture centred
 * where it is narrower than the frame, and otherwise kept from leaving a gap at either edge.
 */
export function clampView(view: View, picture: Size, frame: Size, limits: Limits): View {
  const scale = Math.min(limits.max, Math.max(limits.fit, view.scale));
  const axis = (at: number, drawn: number, room: number) =>
    drawn <= room ? (room - drawn) / 2 : Math.min(0, Math.max(room - drawn, at));
  return {
    scale,
    x: axis(view.x, picture.width * scale, frame.width),
    y: axis(view.y, picture.height * scale, frame.height),
  };
}

/** The picture fitted and centred. */
export const fitted = (picture: Size, frame: Size, limits: Limits): View =>
  clampView({ scale: limits.fit, x: 0, y: 0 }, picture, frame, limits);

/** Whether `view` is at fit. */
export const atFit = (view: View, limits: Limits) => view.scale <= limits.fit * 1.001;

/**
 * `view` at `scale`, with the point of the picture under `at` (a frame pixel) still under it,
 * unless that would leave a gap at an edge.
 */
export function zoomAt(
  view: View,
  scale: number,
  at: Point,
  picture: Size,
  frame: Size,
  limits: Limits,
): View {
  const next = Math.min(limits.max, Math.max(limits.fit, scale));
  const k = next / view.scale;
  return clampView(
    { scale: next, x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k },
    picture,
    frame,
    limits,
  );
}

/** The next scale up (`1`) or down (`-1`) from `scale`, at least a tenth away, within the limits. */
export function stepScale(scale: number, direction: 1 | -1, limits: Limits): number {
  const next =
    direction > 0
      ? (ZOOM_STEPS.find((step) => step >= scale * 1.1) ?? limits.max)
      : ([...ZOOM_STEPS].reverse().find((step) => step <= scale / 1.1) ?? limits.fit);
  return Math.min(limits.max, Math.max(limits.fit, next));
}

/** The scale a wheel turn or a pinch on a touchpad (`pinch`, the wheel with Control) asks for. */
export function wheelScale(scale: number, deltaY: number, deltaMode: number, pinch: boolean) {
  const pixels = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1);
  return scale * Math.min(2, Math.max(0.5, Math.exp(-pixels / (pinch ? 100 : 400))));
}

/** Double click: from fit to actual size around the pointer, and from any other size to fit. */
export function toggleActual(
  view: View,
  at: Point,
  picture: Size,
  frame: Size,
  limits: Limits,
): View {
  return atFit(view, limits)
    ? zoomAt(view, 1, at, picture, frame, limits)
    : fitted(picture, frame, limits);
}

/**
 * What a key does to `view`: `+` and `-` step the zoom around the frame's middle and `0` fits.
 * The arrow keys have two meanings: at fit, Left and Right move to the previous and the next
 * picture (`step`); zoomed in, every arrow pans. Null for any other key.
 */
export function zoomKey(
  key: string,
  view: View,
  picture: Size,
  frame: Size,
  limits: Limits,
): { view: View } | { step: 1 | -1 } | null {
  const middle = { x: frame.width / 2, y: frame.height / 2 };
  switch (key) {
    case "+":
    case "=":
      return {
        view: zoomAt(view, stepScale(view.scale, 1, limits), middle, picture, frame, limits),
      };
    case "-":
    case "_":
      return {
        view: zoomAt(view, stepScale(view.scale, -1, limits), middle, picture, frame, limits),
      };
    case "0":
      return { view: fitted(picture, frame, limits) };
  }
  const pan: Record<string, Point> = {
    ArrowLeft: { x: PAN_STEP, y: 0 },
    ArrowRight: { x: -PAN_STEP, y: 0 },
    ArrowUp: { x: 0, y: PAN_STEP },
    ArrowDown: { x: 0, y: -PAN_STEP },
  };
  const by = pan[key];
  if (!by) return null;
  if (atFit(view, limits))
    return key === "ArrowLeft" ? { step: -1 } : key === "ArrowRight" ? { step: 1 } : null;
  return {
    view: clampView({ ...view, x: view.x + by.x, y: view.y + by.y }, picture, frame, limits),
  };
}
