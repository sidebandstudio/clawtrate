// F-117: a picture zooms and pans in the large view and in the Work pane's body. It starts at
// fit, never goes smaller, and never larger than 800% of its own size; the point under
// the pointer stays under it; a zoomed picture leaves no gap at an edge; the arrow keys move
// between pictures at fit and pan once zoomed in.
import { describe, expect, it } from "vitest";
import {
  atFit,
  clampView,
  fitted,
  PAN_STEP,
  stepScale,
  tallStart,
  toggleActual,
  zoomAt,
  zoomedFrame,
  zoomFrame,
  zoomKey,
  zoomLimits,
  wheelPixels,
  wheelScale,
  type View,
} from "../src/zoom.ts";

/** A made-up screenshot, larger than its window. */
const SHOT = { width: 1600, height: 1000 };
const WINDOW = { width: 800, height: 600 };
const limits = zoomLimits(SHOT, WINDOW);
const start = fitted(SHOT, WINDOW, limits);
/** The picture pixel under a frame pixel. */
const under = (view: View, at: { x: number; y: number }) => ({
  x: (at.x - view.x) / view.scale,
  y: (at.y - view.y) / view.scale,
});

describe("a picture's zoom", () => {
  it("F-117: it opens fitted and centred, never enlarged past its own size", () => {
    expect(limits.fit).toBe(0.5);
    expect(start).toEqual({ scale: 0.5, x: 0, y: 50 });
    const small = { width: 200, height: 100 };
    const own = zoomLimits(small, WINDOW);
    expect(own.fit).toBe(1);
    expect(fitted(small, WINDOW, own)).toEqual({ scale: 1, x: 300, y: 250 });
  });

  it("F-117: + and - step through the zoom, from fit and never below it, up to the bound", () => {
    const up: number[] = [];
    for (let scale = limits.fit; up.length < 12;) up.push((scale = stepScale(scale, 1, limits)));
    expect(up.slice(0, 8)).toEqual([0.75, 1, 1.5, 2, 3, 4, 6, 8]);
    expect(new Set(up.slice(7))).toEqual(new Set([limits.max]));
    const down: number[] = [];
    for (let scale = limits.max; down.length < 8;)
      down.push((scale = stepScale(scale, -1, limits)));
    expect(down.slice(0, 7)).toEqual([6, 4, 3, 2, 1.5, 1, 0.75]);
    expect(new Set(down.slice(7))).toEqual(new Set([limits.fit]));
    // `0` fits again from anywhere.
    const zoomed = zoomAt(start, 2, { x: 100, y: 100 }, SHOT, WINDOW, limits);
    expect(zoomKey("0", zoomed, SHOT, WINDOW, limits)).toEqual({ view: start });
  });

  it("F-117: the bound is 800% of the picture's own size, whatever its size", () => {
    expect(limits.max).toBe(8);
    expect(zoomLimits({ width: 100, height: 80 }, WINDOW).max).toBe(8);
    // A 4K screenshot and a long strip zoom as far: the browser scales what it has decoded.
    expect(zoomLimits({ width: 3840, height: 2160 }, WINDOW).max).toBe(8);
    expect(zoomLimits({ width: 4000, height: 20 }, WINDOW).max).toBe(8);
    expect(zoomLimits({ width: 9000, height: 9000 }, { width: 2400, height: 2400 }).max).toBe(8);
    // Asked for more, the scale stops at the bound; asked for less, at fit.
    expect(zoomAt(start, 50, { x: 0, y: 0 }, SHOT, WINDOW, limits).scale).toBe(8);
    expect(zoomAt(start, 0.01, { x: 0, y: 0 }, SHOT, WINDOW, limits).scale).toBe(limits.fit);
  });

  it("F-117: the point under the pointer stays under it as the picture zooms", () => {
    const at = { x: 260, y: 210 };
    const before = under(start, at);
    let view = start;
    for (const scale of [0.8, 1, 1.7, 2.2]) {
      view = zoomAt(view, scale, at, SHOT, WINDOW, limits);
      expect(view.scale).toBe(scale);
      expect(under(view, at).x).toBeCloseTo(before.x, 9);
      expect(under(view, at).y).toBeCloseTo(before.y, 9);
    }
    // A double click goes to actual size around the pointer, and back to fit.
    const actual = toggleActual(start, at, SHOT, WINDOW, limits);
    expect(actual.scale).toBe(1);
    expect(under(actual, at).x).toBeCloseTo(before.x, 9);
    expect(toggleActual(actual, at, SHOT, WINDOW, limits)).toEqual(start);
  });

  it("F-117: a zoomed picture pans only as far as its edges; a narrower side stays centred", () => {
    const view = zoomAt(start, 1, { x: 400, y: 300 }, SHOT, WINDOW, limits);
    expect(clampView({ ...view, x: 500, y: 500 }, SHOT, WINDOW, limits)).toEqual({
      scale: 1,
      x: 0,
      y: 0,
    });
    expect(clampView({ ...view, x: -5000, y: -5000 }, SHOT, WINDOW, limits)).toEqual({
      scale: 1,
      x: WINDOW.width - SHOT.width,
      y: WINDOW.height - SHOT.height,
    });
    // At 0.55 it is wider than the window but not taller: across it pans, up and down it is centred.
    const wide = zoomAt(start, 0.55, { x: 400, y: 300 }, SHOT, WINDOW, limits);
    expect(clampView({ ...wide, y: -400 }, SHOT, WINDOW, limits).y).toBeCloseTo(
      (600 - 1000 * 0.55) / 2,
      9,
    );
  });

  it("F-117: at fit Left and Right move between pictures; zoomed in, every arrow pans", () => {
    expect(atFit(start, limits)).toBe(true);
    expect(zoomKey("ArrowLeft", start, SHOT, WINDOW, limits)).toEqual({ step: -1 });
    expect(zoomKey("ArrowRight", start, SHOT, WINDOW, limits)).toEqual({ step: 1 });
    expect(zoomKey("ArrowUp", start, SHOT, WINDOW, limits)).toBeNull();
    expect(zoomKey("ArrowDown", start, SHOT, WINDOW, limits)).toBeNull();
    const view = zoomAt(start, 1, { x: 400, y: 300 }, SHOT, WINDOW, limits);
    expect(view).toEqual({ scale: 1, x: -400, y: -200 });
    const pans = (key: string) => zoomKey(key, view, SHOT, WINDOW, limits);
    expect(pans("ArrowLeft")).toEqual({ view: { ...view, x: view.x + PAN_STEP } });
    expect(pans("ArrowRight")).toEqual({ view: { ...view, x: view.x - PAN_STEP } });
    expect(pans("ArrowUp")).toEqual({ view: { ...view, y: view.y + PAN_STEP } });
    expect(pans("ArrowDown")).toEqual({ view: { ...view, y: view.y - PAN_STEP } });
    // At an edge the arrow goes no further.
    const corner = { scale: 1, x: 0, y: 0 };
    expect(zoomKey("ArrowLeft", corner, SHOT, WINDOW, limits)).toEqual({ view: corner });
    expect(zoomKey("x", view, SHOT, WINDOW, limits)).toBeNull();
  });

  it("F-117: in the Work pane the picture starts fitted to the pane's width, the frame as tall as it", () => {
    const tall = { width: 1000, height: 3000 };
    const pane = { width: 500, height: 400 };
    const frame = zoomFrame(tall, pane, true);
    expect(frame).toEqual({ width: 500, height: 1500 });
    const own = zoomLimits(tall, frame, true);
    expect(own.fit).toBe(0.5);
    expect(fitted(tall, frame, own)).toEqual({ scale: 0.5, x: 0, y: 0 });
    // The large view fits the same picture whole.
    expect(zoomLimits(tall, pane).fit).toBeCloseTo(400 / 3000, 9);
  });

  it("F-117: zoomed past fit in the Work pane, the frame takes the pane's height, never more than the picture and never less than at fit", () => {
    const wide = { width: 1600, height: 1000 };
    const fit = zoomFrame(wide, { width: 400, height: 0 }, true);
    expect(fit).toEqual({ width: 400, height: 250 });
    // At 100% the picture is 1000 tall: the frame is the pane's 600.
    expect(zoomedFrame(fit, wide, 1, 600)).toEqual({ width: 400, height: 600 });
    // Just past fit, it is only as tall as the picture drawn.
    expect(zoomedFrame(fit, wide, 0.3, 600)).toEqual({ width: 400, height: 300 });
    // A pane shorter than the fitted picture leaves it its fitted height.
    expect(zoomedFrame(fit, wide, 1, 100)).toEqual({ width: 400, height: 250 });
  });

  it("F-652: a wide slide in a tall frame opens filling its height from its left edge; in a wide frame, at fit", () => {
    const slide = { width: 1920, height: 1080 };
    const phone = { width: 358, height: 760 };
    const tall = zoomLimits(slide, phone);
    expect(tallStart(slide, phone, tall)).toEqual({ scale: 760 / 1080, x: 0, y: 0 });
    // A desktop window: filling its height is barely larger than fitting the slide whole.
    const desktop = { width: 1408, height: 820 };
    expect(tallStart(slide, desktop, zoomLimits(slide, desktop))).toBeNull();
  });

  it("F-117: a wheel's turn counts in pixels whether it comes in pixels, lines or pages", () => {
    expect(wheelPixels(-3, 0)).toBe(-3);
    expect(wheelPixels(-3, 1)).toBe(-48);
    expect(wheelPixels(-1, 2)).toBe(-400);
    // One page turn zooms as far as 400 pixels' turn.
    expect(wheelScale(1, -1, 2, false)).toBe(wheelScale(1, -400, 0, false));
  });
});
