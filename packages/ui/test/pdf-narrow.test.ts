// A PDF in a narrow pane (#1370, F-307): its zoom and page field stand in the bar under the pages,
// where they act, and the head holds neither; the field is named by what it does, its count told
// apart; and zooming and jumping keep the place being read.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FOLD_ORDER, foldHead, HEAD_FIXED, NAME_MIN } from "../src/work/head-fold.ts";
import { PageWhere } from "../src/work/PdfPages.tsx";
import {
  headPdfControls,
  indicatorPlace,
  pageAt,
  pageLayout,
  pageTop,
  scrollKeeping,
  zoomAnchor,
} from "../src/work/pdf-view.ts";

const letter = { width: 612, height: 792 };

/** The head's actions for a PDF at a viewer width, as the reader builds them. */
const pdfHead = (viewerWidth: number) => {
  const controls = headPdfControls(indicatorPlace(viewerWidth));
  return [
    ...(controls.includes("page") ? [{ id: "page", width: 96 }] : []),
    { id: "find", width: 36 },
    { id: "download", width: 36 },
    ...(controls.includes("zoom") ? [{ id: "zoom", width: 124 }] : []),
  ];
};

describe("#1370 F-307: a PDF's controls in a narrow pane", () => {
  it("F-307: at phone width and the docked pane's narrowest, the page field and the zoom stand under the pages: the head holds neither, and More never has them", () => {
    // A phone's viewer (about 350 px) and the docked pane's narrowest (about 336 px): the bar.
    for (const viewer of [350, 336, 296]) {
      expect(indicatorPlace(viewer)).toBe("row");
      const head = foldHead(pdfHead(viewer), viewer);
      expect([...head.shown, ...head.folded]).not.toContain("zoom");
      expect([...head.shown, ...head.folded]).not.toContain("page");
    }
    // At the reading width the head has room: both are in it, as before.
    expect(headPdfControls(indicatorPlace(540))).toEqual(["page", "zoom"]);
    expect(foldHead(pdfHead(540), 540).shown).toContain("zoom");
    expect(FOLD_ORDER.zoom).toBeGreaterThan(FOLD_ORDER.find!);
    expect(HEAD_FIXED + NAME_MIN).toBeLessThan(336);
  });

  it("F-307: the field is named by what it does, the count told apart from the name", () => {
    const html = renderToStaticMarkup(
      createElement(PageWhere, { current: 0, shown: 40, onGo: () => {} }),
    );
    expect(html).toContain('aria-label="Go to page"');
    expect(html).not.toContain("<label");
    const described = /aria-describedby="([^"]+)"/.exec(html)![1]!;
    expect(html).toContain(`id="${described}">of 40</span>`);
    // A deck's field, by the name it is given.
    const deck = renderToStaticMarkup(
      createElement(PageWhere, { current: 1, shown: 3, onGo: () => {}, label: "Go to slide" }),
    );
    expect(deck).toContain('aria-label="Go to slide"');
  });

  it("F-307: a zoom from its keys or buttons keeps the line at the top of the view; a jump lands on its page", () => {
    const sizes = Array.from({ length: 40 }, () => letter);
    const before = pageLayout(sizes, 1);
    const after = pageLayout(sizes, 2);
    const viewWidth = 340;
    const scroll = { left: 0, top: before.tops[5]! + 200 };
    const at = zoomAnchor(null, viewWidth);
    expect(at).toEqual({ x: 170, y: 0 });
    const next = scrollKeeping(before, after, viewWidth, scroll, at);
    // The same page at the top, the same share down it.
    expect(pageAt(after, next.top, 0)).toBe(pageAt(before, scroll.top, 0));
    const down = (scroll.top - before.tops[5]!) / before.heights[5]!;
    expect((next.top - after.tops[5]!) / after.heights[5]!).toBeCloseTo(down, 2);
    // A pinch keeps the point under the pointer instead.
    expect(zoomAnchor({ x: 10, y: 20 }, viewWidth)).toEqual({ x: 10, y: 20 });
    // A jump: the page asked for is the one at the top.
    expect(pageAt(after, pageTop(after, 23), 600)).toBe(23);
  });
});
