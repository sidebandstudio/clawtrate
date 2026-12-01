// F-117: a picture zooms and pans in the large view and in the Work pane's body. It starts at
// fit, never goes smaller, and never larger than 800% or a drawn page's bounds; the point under
// the pointer stays under it; a zoomed picture leaves no gap at an edge; the arrow keys move
// between pictures at fit and pan once zoomed in.
import { MAX_CANVAS_SIDE } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  atFit,
  clampView,
  fitted,
  PAN_STEP,
  stepScale,
  toggleActual,
  zoomAt,
  zoomFrame,
  zoomKey,
  zoomLimits,
  type View,
} from "../src/zoom.ts";

/** A made-up screenshot, larger than its window. */
const SHOT = { width: 1600, height: 1000 };
const WINDOW = { width: 800, height: 600 };
const limits = zoomLimits(SHOT, WINDOW, 1);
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
    const own = zoomLimits(small, WINDOW, 1);
    expect(own.fit).toBe(1);
    expect(fitted(small, WINDOW, own)).toEqual({ scale: 1, x: 300, y: 250 });
  });

  it("F-117: + and - step through the zoom, from fit and never below it, up to the bound", () => {
    const up: number[] = [];
    for (let scale = limits.fit; up.length < 12; ) up.push((scale = stepScale(scale, 1, limits)));
    expect(up.slice(0, 5)).toEqual([0.75, 1, 1.5, 2, limits.max]);
    expect(new Set(up.slice(4))).toEqual(new Set([limits.max]));
    const down: number[] = [];
    for (let scale = limits.max; down.length < 8; )
      down.push((scale = stepScale(scale, -1, limits)));
    expect(down.slice(0, 4)).toEqual([2, 1.5, 1, 0.75]);
    expect(new Set(down.slice(4))).toEqual(new Set([limits.fit]));
    // `0` fits again from anywhere.
    const zoomed = zoomAt(start, 2, { x: 100, y: 100 }, SHOT, WINDOW, limits);
    expect(zoomKey("0", zoomed, SHOT, WINDOW, limits)).toEqual({ view: start });
  });

  it("F-117: the bound is 800%, or less where a drawn page's canvas bounds say so", () => {
    expect(zoomLimits({ width: 100, height: 80 }, WINDOW, 1).max).toBe(8);
    // 1600 × 1000 at 2.29 is the 8,388,608 pixels a drawn page may have.
    expect(limits.max).toBeCloseTo(Math.sqrt(8_388_608 / 1_600_000), 6);
    // At two device pixels a pixel, half as far.
    expect(zoomLimits(SHOT, WINDOW, 2).max).toBeCloseTo(limits.max / 2, 6);
    // A long strip meets the side's bound first.
    expect(zoomLimits({ width: 4000, height: 20 }, WINDOW, 1).max).toBeCloseTo(
      MAX_CANVAS_SIDE / 4000,
      6,
    );
    // A picture already past the bound at fit stays at fit: zoom never draws more.
    const huge = zoomLimits({ width: 9000, height: 9000 }, { width: 2400, height: 2400 }, 2);
    expect(huge.max).toBe(huge.fit);
    // Asked for more, the scale stops at the bound.
    expect(zoomAt(start, 50, { x: 0, y: 0 }, SHOT, WINDOW, limits).scale).toBe(limits.max);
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
    const own = zoomLimits(tall, frame, 1, true);
    expect(own.fit).toBe(0.5);
    expect(fitted(tall, frame, own)).toEqual({ scale: 0.5, x: 0, y: 0 });
    // The large view fits the same picture whole.
    expect(zoomLimits(tall, pane, 1).fit).toBeCloseTo(400 / 3000, 9);
  });
});
