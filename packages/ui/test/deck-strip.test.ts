// A presentation's strip of slides (#1370, F-652): the window of thumbnails drawn, the slide a key
// or a press goes to, the slide marked, focus as the strip opens and closes, and a cut deck's last
// slide shown.

import { MAX_PPTX_THUMBS } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Deck, Slide } from "../src/work/pptx/pptx.ts";
import { DeckStrip } from "../src/work/pptx/PptxBody.tsx";
import {
  drawn,
  stripAfter,
  thumbKey,
  thumbStep,
  thumbWindow,
  THUMB_WIDTH,
} from "../src/work/pptx/strip.ts";
import { PPTX_WORDS } from "../src/work/pptx/words.ts";

const slide = (words: string): Slide => ({
  background: "#ffffff",
  notes: ["A note that stays in the reader"],
  shapes: [
    {
      kind: "text",
      x: 0.1,
      y: 0.1,
      w: 0.8,
      h: 0.3,
      anchor: "top",
      inset: { x: 0.01, y: 0.01 },
      fill: null,
      paras: [
        {
          align: "left",
          level: 0,
          bullet: null,
          runs: [{ text: words, size: 0.05, color: "#000000" }],
        },
      ],
    },
  ],
});

const deckOf = (count: number, total = count): Deck => ({
  aspect: 16 / 9,
  slides: Array.from({ length: count }, (_, at) => slide(`Words of slide ${at + 1}`)),
  totalSlides: total,
  pictures: [],
  left: [],
  cut: false,
});

const strip = (deck: Deck, current: number) =>
  renderToStaticMarkup(
    createElement(DeckStrip, {
      id: "strip",
      deck,
      pictures: [],
      current,
      across: false,
      focus: null,
      onGo: () => {},
      onClose: () => {},
      onFocused: () => {},
    }),
  );

describe("#1370 F-652: a presentation's strip of slides", () => {
  it("F-652: only a window of thumbnails near the strip's view is drawn, never past MAX_PPTX_THUMBS, the rest numbered boxes", () => {
    expect(MAX_PPTX_THUMBS).toBe(12);
    const step = thumbStep(16 / 9, false);
    expect(step).toBe(Math.round(THUMB_WIDTH / (16 / 9)) + 18 + 10);
    // At the top of 200 slides: the first twelve.
    expect(thumbWindow(0, 400, step, 200)).toEqual({ from: 0, to: 11 });
    // In the middle: what is seen, and the same either side.
    const middle = thumbWindow(100 * step, 3 * step, step, 200);
    expect(middle.to - middle.from + 1).toBe(MAX_PPTX_THUMBS);
    expect(middle.from).toBeLessThanOrEqual(100);
    expect(middle.to).toBeGreaterThanOrEqual(102);
    // At the end: never past the last slide.
    expect(thumbWindow(199 * step, 400, step, 200)).toEqual({ from: 188, to: 199 });
    // Fewer slides than the bound: all of them.
    expect(thumbWindow(0, 400, step, 3)).toEqual({ from: 0, to: 2 });
    expect(drawn(5, { from: 0, to: 4 })).toBe(false);
    // Drawn: twelve slides' words for 200 slides, the other 188 boxes with their numbers.
    const html = strip(deckOf(200), 0);
    expect(html.match(/class="pptx-card"/g)).toHaveLength(MAX_PPTX_THUMBS);
    expect(html.match(/class="pptx-thumb"/g)).toHaveLength(200);
    // No notes, no live picture controls: a thumbnail is the slide, still.
    expect(html).not.toContain("A note that stays in the reader");
    expect(html).not.toContain("<details");
  });

  it("F-652: a view that shows more than MAX_PPTX_THUMBS draws its middle ones, and the slide you are on while it is in view (#1591)", () => {
    const step = thumbStep(16 / 9, false);
    // A 1000-pixel view at the end of 200 slides: 200 steps and the strip's 10 px of padding,
    // less the view, is 15,410 px down, where it shows 13 thumbnails.
    const end = 200 * step + 10 - 1000;
    const atEnd = thumbWindow(end, 1000, step, 200);
    expect(atEnd.to - atEnd.from + 1).toBe(MAX_PPTX_THUMBS);
    // The last slide, wholly in view, is drawn; the sliver at the top is the box.
    expect(atEnd).toEqual({ from: 188, to: 199 });
    // The slide you are on is drawn at either end of the view, still within the bound.
    for (const current of [187, 199]) {
      const kept = thumbWindow(end, 1000, step, 200, current);
      expect(kept.to - kept.from + 1).toBe(MAX_PPTX_THUMBS);
      expect(drawn(current, kept)).toBe(true);
    }
    // Out of view, it moves nothing: the view decides what is drawn.
    expect(thumbWindow(7_410, 1000, step, 200, 24)).toEqual(thumbWindow(7_410, 1000, step, 200));
    expect(drawn(24, thumbWindow(7_410, 1000, step, 200, 24))).toBe(false);
    // In an ordinary view it changes nothing.
    expect(thumbWindow(100 * step, 400, step, 200, 102)).toEqual(
      thumbWindow(100 * step, 400, step, 200),
    );
  });

  it("F-652: the arrows go a slide on or back, Home and End to the ends; a modified key does nothing", () => {
    expect(thumbKey("ArrowDown", false, 2, 10)).toBe(3);
    expect(thumbKey("ArrowRight", false, 2, 10)).toBe(3);
    expect(thumbKey("ArrowUp", false, 0, 10)).toBe(0);
    expect(thumbKey("Home", false, 7, 10)).toBe(0);
    expect(thumbKey("End", false, 0, 10)).toBe(9);
    expect(thumbKey("Enter", false, 2, 10)).toBeNull();
    expect(thumbKey("ArrowDown", true, 2, 10)).toBeNull();
  });

  it("F-652: the slide you are on is marked, and the only stop for Tab in the strip", () => {
    const html = strip(deckOf(5), 3);
    expect(html.match(/aria-current="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-label="Slide 4 of 5" aria-current="true" tabindex="0"/);
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
  });

  it("F-652: opening puts focus on the slide you are on, a jump on the slide chosen, and closing gives it back to the control", () => {
    const opened = stripAfter({ open: false, focus: null }, { type: "toggle", current: 4 });
    expect(opened).toEqual({ open: true, focus: 4 });
    expect(stripAfter(opened, { type: "jump", to: 7 })).toEqual({ open: true, focus: 7 });
    expect(stripAfter(opened, { type: "close" })).toEqual({ open: false, focus: "control" });
    expect(stripAfter(opened, { type: "toggle", current: 4 })).toEqual({
      open: false,
      focus: "control",
    });
    expect(stripAfter({ open: true, focus: "control" }, { type: "focused" }).focus).toBeNull();
    expect(stripAfter({ open: false, focus: null }, { type: "close" })).toEqual({
      open: false,
      focus: null,
    });
  });

  it("F-652: a cut deck's strip reaches its last shown slide, named with the deck's own count", () => {
    const cut = deckOf(200, 340);
    const html = strip(cut, 199);
    expect(html).toContain('aria-label="Slide 200 of 340" aria-current="true"');
    expect(html).not.toContain("Slide 201 of 340");
    expect(thumbKey("End", false, 0, cut.slides.length)).toBe(199);
    expect(PPTX_WORDS.slide).toBe("Go to slide");
  });
});
