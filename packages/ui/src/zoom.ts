// Zoom and pan for a picture (F-117), as plain arithmetic: where a picture sits in its frame, how
// far it may be enlarged, what a key does to it. The views that draw it are in ZoomView.tsx.
//
// A view is the picture's scale and the frame pixel its top left corner sits on. It starts fitted:
// the whole picture in the frame (or across its width, in the Work pane), never enlarged past its
// own size. It never goes smaller than that, and never larger than 800% of its own size, whatever
// that size is: the browser scales the decoded picture as it draws it, so a larger zoom allocates
// nothing more.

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

/**
 * The Work pane's frame once its picture is zoomed past fit to `scale`: as tall as the zoomed
 * picture, up to the pane's own height (`tallest`), never shorter than at fit.
 */
export function zoomedFrame(fit: Size, picture: Size, scale: number, tallest: number): Size {
  const height = Math.max(fit.height, Math.min(tallest, picture.height * scale));
  return { width: fit.width, height };
}

function fitOf(picture: Size, frame: Size, acrossWidth: boolean): number {
  const fit = Math.min(
    1,
    frame.width / picture.width,
    acrossWidth ? Infinity : frame.height / picture.height,
  );
  return fit > 0 && Number.isFinite(fit) ? fit : 1;
}

/** The smallest and largest scale of `picture` in `frame`: fit, and 800% of its own size. */
export function zoomLimits(picture: Size, frame: Size, acrossWidth = false): Limits {
  return { fit: fitOf(picture, frame, acrossWidth), max: MAX_ZOOM };
}

/**
 * A view kept from an earlier read, to open at again (clamped then by `clampView`), or null for fit
 * when it is not a view: a scale that is not above 0, or a position that is not a number.
 */
export function reopenedView(kept: unknown): View | null {
  if (typeof kept !== "object" || kept === null) return null;
  const { scale, x, y } = kept as Record<string, unknown>;
  const finite = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value);
  return finite(scale) && scale > 0 && finite(x) && finite(y) ? { scale, x, y } : null;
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

/**
 * Where a wide element opens in a tall frame (a slide on a phone): as tall as the frame, from its
 * left edge, when that is at least half as large again as fitting it whole; null otherwise, to
 * open at fit.
 */
export function tallStart(picture: Size, frame: Size, limits: Limits): View | null {
  const scale = Math.min(limits.max, frame.height / picture.height);
  if (!(scale >= limits.fit * 1.5)) return null;
  return clampView({ scale, x: 0, y: 0 }, picture, frame, limits);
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
/** A wheel's turn in CSS pixels, whether it came in pixels, lines (`1`) or pages (`2`). */
export const wheelPixels = (delta: number, deltaMode: number) =>
  delta * (deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1);

export function wheelScale(scale: number, deltaY: number, deltaMode: number, pinch: boolean) {
  const pixels = wheelPixels(deltaY, deltaMode);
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
