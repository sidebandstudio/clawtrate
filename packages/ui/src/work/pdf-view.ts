// How a PDF reads in the Work pane's viewer (#1370): its zoom, where each page sits in one
// continuous scroll, which page the view is on, and which pages are drawn. Plain arithmetic over
// the pages' own sizes, so a test can hold every rule without a browser.

/** The zoom's steps, as a share of the page's own size: 50% to 400%. */
export const ZOOM_STEPS = [
  0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4,
] as const;
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 4;

/** CSS pixels for one PDF point at 100%: a point is 1/72 inch, a CSS pixel 1/96. */
export const CSS_PER_POINT = 96 / 72;

/** Space around the pages and between two of them, in CSS pixels. */
export const PAGE_GAP = 12;

/** Room around the pages: between them, and at each side. */
export type PageSpacing = { gap: number; side: number };
/** In the pane: the same gap between the pages as at their sides. */
export const PANE_SPACING: PageSpacing = { gap: PAGE_GAP, side: PAGE_GAP };
/** In the whole window, the reading view: 16 px between the pages, 32 px at each side. */
export const READING_SPACING: PageSpacing = { gap: 16, side: 32 };

/** "Fit width" never draws a page wider than this: in the whole window a page stays readable. */
export const FIT_WIDEST = 960;

/** Fit width, the default, or a zoom the person chose. */
export type Zoom = "fit" | number;

/** A page's size in points, as the PDF gives it (its rotation applied). */
export type PageSize = { width: number; height: number };

/**
 * Only pages up to the first missing size can form a continuous selection. Wait for the
 * opening page too, so a saved position is never fitted to a temporary page height.
 */
export function readyPageSizes(measured: readonly PageSize[], opening: number): PageSize[] | null {
  const gap = measured.findIndex((size) => !size);
  const end = gap < 0 ? measured.length : gap;
  return opening < end ? measured.slice(0, end) : null;
}

/**
 * The zoom that fits the widest page to `available` CSS pixels, never wider than `widest` (the
 * pane's `FIT_WIDEST`; the reading view's page opens at its full width, so has none).
 */
export function fitScale(
  sizes: readonly PageSize[],
  available: number,
  widest: number = FIT_WIDEST,
): number {
  const page = Math.max(0, ...sizes.map((size) => size.width));
  if (!(page > 0) || !(available > 0)) return 1;
  return Math.min(available, widest) / (page * CSS_PER_POINT);
}

/** The scale drawn for a zoom: fit width's own, or the step chosen. */
export const scaleOf = (zoom: Zoom, fit: number): number => (zoom === "fit" ? fit : zoom);

const EPSILON = 0.005;

/** The next step in from `scale`, or null at 400%. */
export function zoomIn(scale: number): number | null {
  return ZOOM_STEPS.find((step) => step > scale + EPSILON) ?? null;
}

/** The next step out from `scale`, or null at 50%. */
export function zoomOut(scale: number): number | null {
  return [...ZOOM_STEPS].reverse().find((step) => step < scale - EPSILON) ?? null;
}

/**
 * The zoom a pinch on a trackpad reaches (a wheel event with Ctrl, as browsers send a pinch):
 * smooth, not by steps, and kept from 50% to 400%.
 */
export function pinchScale(scale: number, deltaY: number): number {
  const next = scale * Math.exp(-deltaY / 100);
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number.isFinite(next) ? next : scale));
}

/**
 * Where the view scrolls when the layout changes from `before` to `after` (a new zoom or width) so
 * that the point `at` of the view (from its top left) shows the same place of the same page. The
 * pages are centred across a scroll at least as wide as the view.
 */
export function scrollKeeping(
  before: Layout,
  after: Layout,
  viewWidth: number,
  scroll: { left: number; top: number },
  at: { x: number; y: number },
): { left: number; top: number } {
  const y = scroll.top + at.y;
  let page = before.tops.length - 1;
  for (let index = 0; index < before.tops.length; index += 1)
    if (before.tops[index]! + before.heights[index]! + before.gap / 2 > y) {
      page = index;
      break;
    }
  if (page < 0 || after.tops[page] === undefined) return { left: 0, top: 0 };
  const down = (y - before.tops[page]!) / before.heights[page]!;
  const top = after.tops[page]! + down * after.heights[page]! - at.y;
  const leftBefore = (Math.max(viewWidth, before.width) - before.widths[page]!) / 2;
  const across = (scroll.left + at.x - leftBefore) / before.widths[page]!;
  const leftAfter = (Math.max(viewWidth, after.width) - after.widths[page]!) / 2;
  return {
    left: Math.max(0, Math.round(leftAfter + across * after.widths[page]! - at.x)),
    // The gap above page one stays the same size when a wider page changes the fit.
    top: y === 0 ? 0 : Math.max(0, Math.round(top)),
  };
}

/** What the zoom's button says: "Fit" (fit width), or the share drawn. */
export const zoomWords = (zoom: Zoom, scale: number): string =>
  zoom === "fit" ? "Fit" : `${Math.round(scale * 100)}%`;

/**
 * The key for the zoom, while the viewer has focus: ⌘ or Ctrl with `+` (or `=`), `-` and `0`.
 * Null for any other key.
 */
export function zoomKey(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">,
): "in" | "out" | "fit" | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return null;
  if (event.key === "+" || event.key === "=") return "in";
  if (event.key === "-" || event.key === "_") return "out";
  if (event.key === "0") return "fit";
  return null;
}

/** Where each page sits at a scale, in CSS pixels, and the size of all of them together. */
export type Layout = {
  tops: number[];
  widths: number[];
  heights: number[];
  /** From the top of the first page's gap to the bottom of the last one's. */
  height: number;
  /** The widest page, with the room at each side. */
  width: number;
  /** The room between two pages, and above the first. */
  gap: number;
};

export function pageLayout(
  sizes: readonly PageSize[],
  scale: number,
  { gap, side }: PageSpacing = PANE_SPACING,
): Layout {
  const tops: number[] = [];
  const widths: number[] = [];
  const heights: number[] = [];
  let at = gap;
  let widest = 0;
  for (const size of sizes) {
    const width = Math.max(1, Math.round(size.width * CSS_PER_POINT * scale));
    const height = Math.max(1, Math.round(size.height * CSS_PER_POINT * scale));
    tops.push(at);
    widths.push(width);
    heights.push(height);
    widest = Math.max(widest, width);
    at += height + gap;
  }
  return { tops, widths, heights, height: at, width: widest + 2 * side, gap };
}

/**
 * The page the view is on, from 0: the one under the line a third of the way down the view, so
 * a page counts once it fills most of what is shown.
 */
export function pageAt(layout: Layout, scrollTop: number, viewHeight: number): number {
  const line = scrollTop + viewHeight / 3;
  for (let index = 0; index < layout.tops.length; index += 1)
    if (layout.tops[index]! + layout.heights[index]! + layout.gap / 2 > line) return index;
  return Math.max(0, layout.tops.length - 1);
}

/**
 * The pages to draw, from 0: those within one view's height above and below what is shown. Every
 * other page gives its pixels back and keeps only its box.
 */
export function pagesNear(
  layout: Layout,
  scrollTop: number,
  viewHeight: number,
): { from: number; to: number } | null {
  const top = scrollTop - viewHeight;
  const bottom = scrollTop + 2 * viewHeight;
  let from = -1;
  let to = -1;
  for (let index = 0; index < layout.tops.length; index += 1) {
    const start = layout.tops[index]!;
    const end = start + layout.heights[index]!;
    if (end < top || start > bottom) continue;
    if (from === -1) from = index;
    to = index;
  }
  return from === -1 ? null : { from, to };
}

type PageWindow = {
  current: number;
  from: number;
  to: number;
  visibleFrom: number;
  visibleTo: number;
};

/** The page indicator and pixel budget change only as pages cross these lines.
 * A page just touching the viewport is near, but has no visible pixels yet. */
export function pageWindow(
  layout: Layout,
  top: number,
  height: number,
  atEnd: boolean,
  previous?: PageWindow,
): PageWindow {
  const current = atEnd ? layout.tops.length - 1 : top <= 0 ? 0 : pageAt(layout, top, height);
  const near = height > 0 ? pagesNear(layout, top, height) : null;
  const from = near?.from ?? -1;
  const to = near?.to ?? -1;
  let visibleFrom = -1;
  let visibleTo = -1;
  if (near) {
    for (let i = from; i <= to; i++) {
      const start = layout.tops[i]!;
      if (start >= top + height) break;
      if (start + layout.heights[i]! <= top) continue;
      if (visibleFrom < 0) visibleFrom = i;
      visibleTo = i;
    }
  }
  if (
    previous?.current === current &&
    previous.from === from &&
    previous.to === to &&
    previous.visibleFrom === visibleFrom &&
    previous.visibleTo === visibleTo
  )
    return previous;
  return { current, from, to, visibleFrom, visibleTo };
}

/** Where the view scrolls to show a page from its top, from 0. */
export const pageTop = (layout: Layout, index: number): number =>
  Math.max(0, (layout.tops[index] ?? 0) - layout.gap);

/**
 * A page asked for by number, from 1, and what to say when it isn't one the viewer holds: past
 * the pages the preview shows, or past the file's own. The viewer goes to the nearest page it
 * holds either way, and says so in words. Null for no number.
 */
export function pageAsked(
  text: string,
  shown: number,
  total: number,
): { page: number; beyond: { asked: number; shown: number; total: number } | null } | null {
  const match = /^\s*(\d{1,6})\s*$/.exec(text);
  if (!match || shown < 1) return null;
  const asked = Number(match[1]);
  const page = Math.min(shown, Math.max(1, asked));
  return { page, beyond: asked > shown ? { asked, shown, total: Math.max(total, shown) } : null };
}

/** What the viewer says of a page asked for past what it holds: "page" or "slide" in its words. */
export function beyondWords(
  beyond: { asked: number; shown: number; total: number },
  noun: "page" | "slide" = "page",
): string {
  const many = `${noun}s`;
  const count = (value: number) => value.toLocaleString("en-US");
  if (beyond.asked > beyond.total)
    return `This file has ${count(beyond.total)} ${beyond.total === 1 ? noun : many}.`;
  const Noun = noun === "page" ? "Page" : "Slide";
  return `${Noun} ${count(beyond.asked)} is past this preview, which shows the first ${count(beyond.shown)} ${many}.`;
}

/**
 * What the field says of a number asked for: the words for one past what the viewer holds, only
 * when its caller gave the file's own count (a PDF); otherwise (a deck) it only goes to the
 * nearest, and says nothing, so a deck never speaks of pages.
 */
export const askedNote = (
  asked: ReturnType<typeof pageAsked>,
  total: number | undefined,
  noun: "page" | "slide" = "page",
): string | null => (asked?.beyond && total !== undefined ? beyondWords(asked.beyond, noun) : null);

/**
 * The point a zoom keeps in place: the pointer's for a pinch; otherwise, for a key or a button,
 * the top of the view across its middle, so the line being read stays at the top.
 */
export const zoomAnchor = (
  pointer: { x: number; y: number } | null,
  viewWidth: number,
): { x: number; y: number } => pointer ?? { x: viewWidth / 2, y: 0 };

/**
 * The PDF's own controls the reader's head holds: the page field and the zoom while the viewer is
 * wide enough to put its page field there; none in a narrower one, where both stand in the bar
 * under the pages, never folded away into More.
 */
export const headPdfControls = (place: "head" | "row"): Array<"page" | "zoom"> =>
  place === "head" ? ["page", "zoom"] : [];

/** The viewer's width from which the head has room for the page indicator, in CSS pixels. */
export const INDICATOR_HEAD_FROM = 440;

/**
 * Where the page indicator goes: in the head when the viewer is wide enough for the head to hold
 * it beside its controls, else in a slim row of its own under the pages. Never over a page.
 */
export const indicatorPlace = (viewWidth: number): "head" | "row" =>
  viewWidth >= INDICATOR_HEAD_FROM ? "head" : "row";

/**
 * The pixels each page near the view may be drawn with, all of them together within `budget`
 * (`MAX_PDF_DRAWN_PIXELS`). The page being read comes first and always has what it asks for;
 * then the others, nearest first, each with what it asks for while that fits. The first that
 * doesn't fit is drawn smaller with what is left, if that is at least a quarter of what it asks
 * for; it and every one further away is otherwise let go (0).
 */
export function drawBudget(
  near: readonly number[],
  current: number,
  asks: (index: number) => number,
  budget: number,
  /** Whether a page is at least partly in view: of two equally near, it comes first. */
  visible: (index: number) => boolean = () => false,
): Map<number, number> {
  const order = [...near].sort(
    (a, b) =>
      (a === current ? -1 : 0) - (b === current ? -1 : 0) ||
      Math.abs(a - current) - Math.abs(b - current) ||
      Number(visible(b)) - Number(visible(a)) ||
      a - b,
  );
  const plan = new Map<number, number>();
  let left = budget;
  let short = false;
  for (const index of order) {
    const ask = Math.max(0, asks(index));
    if (index === current) {
      plan.set(index, ask);
      left -= ask;
    } else if (!short && ask <= left) {
      plan.set(index, ask);
      left -= ask;
    } else if (!short && left >= ask / 4) {
      short = true;
      plan.set(index, left);
      left = 0;
    } else {
      short = true;
      plan.set(index, 0);
    }
  }
  return plan;
}

/**
 * The zoom after one of its keys or buttons: Fit for "fit"; else the next step in or out from the
 * scale drawn. With no step that way (at 400%, or out from a fit below 50%) the zoom stays as it
 * was, Fit included.
 */
export function zoomAfter(zoom: Zoom, scale: number, key: "in" | "out" | "fit"): Zoom {
  if (key === "fit") return "fit";
  return (key === "in" ? zoomIn(scale) : zoomOut(scale)) ?? zoom;
}

/**
 * How long to wait before the pages are drawn at `layout`, or null when there is nothing to draw
 * again: none before the view has a width; at once for the first width measured, whatever the
 * layout (a zoom chosen while the pages' sizes were loading has a layout the width doesn't
 * change); `settle` milliseconds for a later width or zoom.
 */
export function drawAfter(
  drawn: { layout: Layout; measured: boolean },
  layout: Layout,
  viewWidth: number,
  settle: number,
): number | null {
  if (viewWidth <= 0) return null;
  if (!drawn.measured) return 0;
  return drawn.layout === layout ? null : settle;
}

/**
 * When a page given `next` pixels (it had `previous`) starts drawing: at once when it draws with
 * fewer or as many, on the next frame when it draws with more, so every page that shrinks or is
 * let go in the same change has given its pixels back before any grows, and all of them together
 * never pass the budget, not even for a moment.
 */
export const drawStart = (previous: number, next: number): "now" | "next-frame" =>
  next > previous ? "next-frame" : "now";

/** A page's turn as the PDF gives it (`/Rotate`), clockwise: 0, 90, 180 or 270 degrees. */
export const pageTurn = (rotation: number): 0 | 90 | 180 | 270 =>
  ((((Math.round(rotation / 90) % 4) + 4) % 4) * 90) as 0 | 90 | 180 | 270;

/** pdf.js's own turn for a text layer over a turned page, from its top left corner. */
const TURNED = {
  0: "",
  90: " rotate(90deg) translateY(-100%)",
  180: " rotate(180deg) translate(-100%, -100%)",
  270: " rotate(270deg) translateX(-100%)",
} as const;

/**
 * The transform that lays a page's text over the page drawn: pdf.js writes the text unturned, so
 * it is turned as the page is (`rotation`), then scaled from the width it was written at to the
 * width shown (`zoom`). From the layer's top left corner.
 */
export const textLayerTransform = (rotation: number, zoom: number): string =>
  `scale(${zoom})${TURNED[pageTurn(rotation)]}`;

/**
 * The CSS pixels a page's text layer gives each of the page's own units (pdf.js's
 * `--total-scale-factor`): the scale the page is drawn at, times its user unit, since a unit of a
 * page with a user unit of 2 is two points.
 */
export const textScaleFactor = (scale: number, userUnit: number): number =>
  scale * (userUnit > 0 ? userUnit : 1);

/** A page thumbnail's width in the whole window's strip of pages, in CSS pixels. */
export const THUMB_WIDTH = 72;

/**
 * The viewer's width from which the whole window shows the strip of pages beside the document:
 * below it (a phone, a narrow window) the strip is not shown, and the pages have the room.
 */
export const STRIP_FROM = 640;

/** Whether the strip of pages shows: in the whole window only, and only with room for it. */
export const stripShown = (wholeWindow: boolean, viewerWidth: number): boolean =>
  wholeWindow && viewerWidth >= STRIP_FROM;

/**
 * The page a key takes the strip to, from 0: the arrows one page on or back, Home and End to the
 * ends; null for any other key, or with a modifier.
 */
export function stripKey(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  current: number,
  pages: number,
): number | null {
  if (pages < 1 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return null;
  const to =
    event.key === "ArrowDown" || event.key === "ArrowRight"
      ? current + 1
      : event.key === "ArrowUp" || event.key === "ArrowLeft"
        ? current - 1
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? pages - 1
            : null;
  return to === null ? null : Math.min(pages - 1, Math.max(0, to));
}

/** A thumbnail's height for a page of `size`, at `THUMB_WIDTH` wide for the widest page. */
export function thumbBox(size: PageSize, widest: number): { width: number; height: number } {
  const scale = widest > 0 ? THUMB_WIDTH / widest : 0;
  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale)),
  };
}

/**
 * The pixels each thumbnail near the strip's view is drawn with, all of them within `budget`
 * (`MAX_PDF_THUMB_PIXELS`, the strip's own, apart from the pages'): the page being read first,
 * then the nearest, each with what its box asks at the screen's `ratio`; the furthest let go (0).
 */
export function thumbPlan(
  near: readonly number[],
  current: number,
  boxes: ReadonlyArray<{ width: number; height: number }>,
  ratio: number,
  budget: number,
  maxPixels: number,
): Map<number, number> {
  return drawBudget(
    near,
    current,
    // No one thumbnail asks for more than the whole budget, the page being read's included.
    (page) =>
      Math.min(
        maxPixels,
        budget,
        ((boxes[page]?.width ?? 0) + 1) * ((boxes[page]?.height ?? 0) + 1) * ratio * ratio,
      ),
    budget,
  );
}

/**
 * The zoom a PDF reopens at, from the one kept with its place: Fit stays Fit (the choice, which
 * follows the pane's width, never the share it drew at); a share is kept to 50%–400% as a pinch
 * is; anything else is Fit.
 */
export function reopenedZoom(kept: { kind: string; zoom?: unknown } | null): Zoom {
  if (!kept || kept.kind !== "pdf") return "fit";
  const share = kept.zoom;
  if (typeof share !== "number" || !Number.isFinite(share)) return "fit";
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, share));
}
