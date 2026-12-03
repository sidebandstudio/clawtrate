// The strip of pages beside a PDF in the whole window (#1370, F-307): where it shows, its keys,
// its thumbnails' size, and their pixels within their own budget.

import { MAX_CANVAS_PIXELS, MAX_PDF_THUMB_PIXELS } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  STRIP_FROM,
  stripKey,
  stripShown,
  THUMB_WIDTH,
  thumbBox,
  thumbPlan,
} from "../src/work/pdf-view.ts";

const key = (name: string, more: Partial<KeyboardEvent> = {}) => ({
  key: name,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...more,
});

describe("#1370 F-307: the strip of pages in the whole window", () => {
  it("F-307: it shows in the whole window only, and only with room for it: never at phone width", () => {
    expect(stripShown(true, 1200)).toBe(true);
    expect(stripShown(true, STRIP_FROM)).toBe(true);
    expect(stripShown(true, STRIP_FROM - 1)).toBe(false);
    expect(stripShown(true, 390)).toBe(false);
    expect(stripShown(false, 1200)).toBe(false);
  });

  it("F-307: the arrows go a page on or back, Home and End to the ends, kept to the pages there are", () => {
    expect(stripKey(key("ArrowDown"), 3, 40)).toBe(4);
    expect(stripKey(key("ArrowRight"), 3, 40)).toBe(4);
    expect(stripKey(key("ArrowUp"), 3, 40)).toBe(2);
    expect(stripKey(key("ArrowLeft"), 0, 40)).toBe(0);
    expect(stripKey(key("ArrowDown"), 39, 40)).toBe(39);
    expect(stripKey(key("Home"), 20, 40)).toBe(0);
    expect(stripKey(key("End"), 20, 40)).toBe(39);
    expect(stripKey(key("Enter"), 3, 40)).toBeNull();
    expect(stripKey(key("ArrowDown", { shiftKey: true }), 3, 40)).toBeNull();
    expect(stripKey(key("ArrowDown", { metaKey: true }), 3, 40)).toBeNull();
  });

  it("F-307: a thumbnail is the page small, the widest page at the strip's width", () => {
    expect(thumbBox({ width: 612, height: 792 }, 612)).toEqual({ width: THUMB_WIDTH, height: 93 });
    expect(thumbBox({ width: 306, height: 396 }, 612)).toEqual({ width: 36, height: 47 });
    expect(thumbBox({ width: 792, height: 612 }, 792).width).toBe(THUMB_WIDTH);
  });

  it("F-307: all the thumbnails drawn stay within MAX_PDF_THUMB_PIXELS, apart from the pages' budget: the page read has its own, the furthest are let go", () => {
    expect(MAX_PDF_THUMB_PIXELS).toBe(1_048_576);
    // All 100 thumbnails near at once, on a screen of three pixels to a CSS pixel.
    const boxes = Array.from({ length: 100 }, () => thumbBox({ width: 612, height: 792 }, 612));
    const near = boxes.map((_, page) => page);
    const plan = thumbPlan(near, 50, boxes, 3, MAX_PDF_THUMB_PIXELS, MAX_CANVAS_PIXELS);
    const total = [...plan.values()].reduce((sum, each) => sum + each, 0);
    expect(total).toBeLessThanOrEqual(MAX_PDF_THUMB_PIXELS);
    const ask = (THUMB_WIDTH + 1) * (93 + 1) * 9;
    expect(plan.get(50)).toBe(ask);
    expect(plan.get(0)).toBe(0);
    expect(plan.get(99)).toBe(0);
    // Nearest first: those drawn are the ones around page 51.
    const drawn = near.filter((page) => (plan.get(page) ?? 0) > 0);
    expect(Math.min(...drawn)).toBeGreaterThan(30);
    expect(Math.max(...drawn)).toBeLessThan(70);
    // A very tall page at a pixel ratio of 4, the page being read: never past the whole budget.
    const tall = [thumbBox({ width: 612, height: 8_500 }, 612)];
    const asked = (tall[0]!.width + 1) * (tall[0]!.height + 1) * 16;
    expect(asked).toBeGreaterThan(MAX_PDF_THUMB_PIXELS);
    const alone = thumbPlan([0], 0, tall, 4, MAX_PDF_THUMB_PIXELS, MAX_CANVAS_PIXELS);
    expect(alone.get(0)).toBe(MAX_PDF_THUMB_PIXELS);
  });
});
