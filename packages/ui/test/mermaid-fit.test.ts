// F-639: a diagram's first view is always whole, shrunk to the room beside it and never grown;
// when that draws its words smaller than the app's smallest text, it offers a named Open larger.
// What a browser draws (the control, its keyboard and focus, the pictures) is held by
// visual/diagrams.visual.spec.ts.
import { describe, expect, it } from "vitest";
import { fitScale, offersLarger, SMALLEST_TEXT_PX } from "../src/work/mermaid/fit.ts";
import { FONT_SIZE } from "../src/work/mermaid/svg.ts";

describe("a diagram's first view", () => {
  it("F-639: it is drawn whole: at its own size where it fits, else shrunk to the room, never grown", () => {
    expect(fitScale(400, 600)).toBe(1);
    expect(fitScale(600, 600)).toBe(1);
    expect(fitScale(686, 343)).toBe(0.5);
    // However wide, it fits: the pipeline on a 320-pixel phone, a chart at the picture bound.
    expect(686 * fitScale(686, 272)).toBeCloseTo(272);
    expect(20_000 * fitScale(20_000, 272)).toBeCloseTo(272);
    // Before the room is known, or for a picture with no width, nothing is shrunk.
    expect(fitScale(686, 0)).toBe(1);
    expect(fitScale(0, 300)).toBe(1);
    expect(fitScale(Number.NaN, 300)).toBe(1);
    expect(fitScale(686, Number.NaN)).toBe(1);
  });

  it("F-639: Open larger is offered exactly when its words are drawn smaller than the app's smallest text", () => {
    expect(SMALLEST_TEXT_PX).toBe(12);
    const line = SMALLEST_TEXT_PX / FONT_SIZE;
    expect(offersLarger(1)).toBe(false);
    expect(offersLarger(line)).toBe(false);
    expect(offersLarger(line - 0.001)).toBe(true);
    expect(offersLarger(0.5)).toBe(true);
    // The scenes' own: the decision fits at its size; the pipeline at 1440, 390 and 320 doesn't.
    expect(offersLarger(fitScale(289, 530))).toBe(false);
    for (const room of [530, 342, 272]) expect(offersLarger(fitScale(686, room))).toBe(true);
    // A small shrink keeps its words readable, and offers nothing more.
    expect(offersLarger(fitScale(560, 530))).toBe(false);
  });
});
