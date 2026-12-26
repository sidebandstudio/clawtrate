// A PDF in the Work pane's viewer (#1370, F-307): the zoom's steps and keys, where each page sits
// in the scroll, the page the view is on, which pages are drawn for a view, the page typed in;
// and the pane's width, its limits, its keys and what this device keeps.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PANEL_DEFAULT,
  PANEL_STEP,
  panelWidest,
  panelWidthAfterKey,
  panelWidthShown,
  paneWidthNow,
  readingDefault,
  readPanelWidth,
  readReadingWidth,
  writePanelWidth,
  writeReadingWidth,
} from "../src/panel-width.ts";
import { CONVERSATION_MIN } from "../src/rail-width.ts";
import { scrollToPage } from "../src/work/PdfPages.tsx";
import {
  CSS_PER_POINT,
  FIT_WIDEST,
  fitScale,
  INDICATOR_HEAD_FROM,
  indicatorPlace,
  PAGE_GAP,
  pageAt,
  pageAsked,
  beyondWords,
  askedNote,
  pageLayout,
  pageWindow,
  pagesNear,
  pageTop,
  pinchScale,
  readyPageSizes,
  scaleOf,
  scrollKeeping,
  ZOOM_MAX,
  ZOOM_MIN,
  zoomAfter,
  zoomAnchor,
  zoomIn,
  zoomKey,
  zoomOut,
  zoomWords,
} from "../src/work/pdf-view.ts";

const letter = { width: 612, height: 792 };

describe("Opening a PDF", () => {
  function viewport(clientHeight: number, height: () => number) {
    let top = 0;
    return {
      clientHeight,
      get scrollTop() {
        return top;
      },
      set scrollTop(value: number) {
        top = Math.min(value, Math.max(0, height() - clientHeight));
      },
    };
  }

  it("#1511: a selection cannot span a gap in the measured pages", () => {
    const measured = [letter];
    measured[2] = letter;
    expect(readyPageSizes(measured, 0)).toEqual([letter]);
    measured[1] = letter;
    expect(readyPageSizes(measured, 0)).toEqual([letter, letter, letter]);
  });

  it("#1511: a saved offset waits for the tall last page and every page above it", () => {
    const tall = { width: 612, height: 3000 };
    const measured = [letter];
    expect(readyPageSizes(measured, 2)).toBeNull();
    measured[2] = tall;
    expect(readyPageSizes(measured, 2)).toBeNull();
    measured[1] = letter;
    expect(readyPageSizes(measured, 2)).toEqual([letter, letter, tall]);
  });

  it("#1511: a short placeholder below the saved page cannot erase its offset", () => {
    const short = { width: 612, height: 90 };
    const saved = { at: 1, within: 0.8 };
    let layout = pageLayout([short, letter, short], 1);
    const scroll = viewport(600, () => layout.height);
    const pending = scrollToPage(scroll, layout, saved, 2, 1);
    expect(pending).toEqual(saved);
    expect(scroll.scrollTop).toBe(layout.height - 600);
    expect(scroll.scrollTop).toBeGreaterThan(pageTop(layout, 1));

    layout = pageLayout([short, letter, letter], 1);
    expect(scrollToPage(scroll, layout, pending!, 3, 1)).toBeNull();
    const span = layout.heights[1]! + PAGE_GAP;
    expect(scroll.scrollTop).toBeCloseTo(pageTop(layout, 1) + 0.8 * span);
  });

  it("#1511: a reachable saved offset survives a temporary drop in document height", () => {
    const first = { width: 612, height: 300 };
    const second = { width: 612, height: 180 };
    const third = { width: 612, height: 450 };
    let layout = pageLayout([first, first, first], 1);
    const scroll = viewport(768, () => layout.height);
    const saved = { at: 0, within: 380 / (400 + PAGE_GAP) };
    const pending = scrollToPage(scroll, layout, saved, 1, 1);
    expect(scroll.scrollTop).toBeCloseTo(380);
    expect(pending).toEqual(saved);

    layout = pageLayout([first, second, first], 1);
    const clamped = scrollToPage(scroll, layout, pending!, 2, 1);
    expect(scroll.scrollTop).toBe(320);
    expect(clamped).toEqual(saved);

    layout = pageLayout([first, second, third], 1);
    expect(scrollToPage(scroll, layout, clamped!, 3, 1)).toBeNull();
    expect(scroll.scrollTop).toBeCloseTo(380);
  });

  it("#1511: opening at the top or with enough measured space leaves the scroll free", () => {
    const layout = pageLayout([letter, letter], 1);
    const scroll = viewport(600, () => layout.height);
    const saved = { at: 0, within: 0.25 };
    expect(scrollToPage(scroll, layout, { at: 0, within: 0 }, 1, "fit")).toBeNull();
    expect(scrollToPage(scroll, layout, saved, 1, 1)).toBeNull();
    expect(scrollToPage(scroll, layout, saved, 1, "fit")).toEqual(saved);
  });

  it("#1511: a wider second page keeps the view at the top of page one at Fit", () => {
    const first = { width: 300, height: 300 };
    const wide = { width: 600, height: 1200 };
    const before = pageLayout([first, first], fitScale([first], 400));
    const after = pageLayout([first, wide], fitScale([first, wide], 400));
    const start = { left: 0, top: 0 };
    const anchor = zoomAnchor(null, 424);
    const next = scrollKeeping(before, after, 424, start, anchor);
    expect(next.top).toBe(0);
    expect(pageWindow(after, next.top, 768, false).current).toBe(0);

    const scrolled = { left: 0, top: PAGE_GAP + 100 };
    expect(scrollKeeping(before, after, 424, scrolled, anchor).top).toBe(PAGE_GAP + 50);
    const pinch = { x: 212, y: PAGE_GAP + 100 };
    const zoomed = pageLayout([first, wide], 1);
    expect(scrollKeeping(after, zoomed, 424, start, pinch).top).toBe(100);
  });
});

describe("#1370: the PDF viewer's zoom", () => {
  it("#1370: steps from 50% to 400%, in and out, and stops at each end", () => {
    expect([ZOOM_MIN, ZOOM_MAX]).toEqual([0.5, 4]);
    expect(zoomIn(1)).toBe(1.1);
    expect(zoomOut(1)).toBe(0.9);
    // From a fit width between two steps, the next step each way.
    expect(zoomIn(0.71)).toBe(0.75);
    expect(zoomOut(0.71)).toBe(0.67);
    expect(zoomIn(3)).toBe(4);
    expect(zoomIn(4)).toBeNull();
    expect(zoomOut(0.5)).toBeNull();
    // A fit width under 50% can only go in; one over 300% only out.
    expect(zoomOut(0.39)).toBeNull();
    expect(zoomIn(0.39)).toBe(0.5);
    expect(zoomIn(3.4)).toBe(4);
    expect(zoomIn(4.2)).toBeNull();
    expect(zoomOut(4.2)).toBe(4);
  });

  it("#1370: fit width, the default, fits the widest page to the room, never wider than a readable page", () => {
    const fit = fitScale([letter, { width: 792, height: 612 }], 400);
    expect(fit).toBeCloseTo(400 / (792 * CSS_PER_POINT), 6);
    // In the whole window, a page is no wider than FIT_WIDEST.
    expect(fitScale([letter], 2400) * letter.width * CSS_PER_POINT).toBeCloseTo(FIT_WIDEST, 6);
    expect(scaleOf("fit", fit)).toBe(fit);
    expect(scaleOf(1.5, fit)).toBe(1.5);
    expect(fitScale([], 400)).toBe(1);
    expect(fitScale([letter], 0)).toBe(1);
  });

  it("#1370: a key with no step that way leaves the zoom as it was, Fit included", () => {
    // A fit below the smallest step: Zoom out has nowhere to go, so the zoom stays at Fit.
    expect(zoomAfter("fit", 0.39, "out")).toBe("fit");
    expect(zoomAfter("fit", 0.39, "in")).toBe(0.5);
    expect(zoomAfter(4, 4, "in")).toBe(4);
    expect(zoomAfter(1.5, 1.5, "fit")).toBe("fit");
  });

  it("#1370: its button says Fit, or the share drawn", () => {
    expect(zoomWords("fit", 0.4)).toBe("Fit");
    expect(zoomWords(1.25, 1.25)).toBe("125%");
    expect(zoomWords(0.67, 0.67)).toBe("67%");
  });

  it("#1370: ⌘ or Ctrl with +, - and 0 zoom; the same keys alone, or with Option, do not", () => {
    const key = (k: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey", boolean>>) =>
      zoomKey({ key: k, metaKey: false, ctrlKey: false, altKey: false, ...mods });
    expect(key("+", { metaKey: true })).toBe("in");
    expect(key("=", { ctrlKey: true })).toBe("in");
    expect(key("-", { metaKey: true })).toBe("out");
    expect(key("0", { ctrlKey: true })).toBe("fit");
    expect(key("+", {})).toBeNull();
    expect(key("0", { metaKey: true, altKey: true })).toBeNull();
    expect(key("p", { metaKey: true })).toBeNull();
  });
});

describe("#1370: a pinch, and the place it keeps", () => {
  it("#1370: a pinch zooms smoothly, out and in, and stays from 50% to 400%", () => {
    expect(pinchScale(1, -10)).toBeCloseTo(Math.exp(0.1), 6);
    expect(pinchScale(1, 10)).toBeCloseTo(Math.exp(-0.1), 6);
    expect(pinchScale(3.9, -500)).toBe(4);
    expect(pinchScale(0.6, 500)).toBe(0.5);
    expect(pinchScale(1, Number.NaN)).toBe(1);
  });

  it("#1370: a new zoom keeps the same place of the same page under the point it zooms around", () => {
    const sizes = Array.from({ length: 10 }, () => letter);
    const before = pageLayout(sizes, 1);
    const after = pageLayout(sizes, 2);
    const viewWidth = 600;
    const scroll = { left: 0, top: before.tops[3]! + 100 };
    const at = { x: 300, y: 200 };
    const next = scrollKeeping(before, after, viewWidth, scroll, at);
    // The point under it: page 4, so far down it, so far across it, before and after.
    const down = (scroll.top + at.y - before.tops[3]!) / before.heights[3]!;
    expect((next.top + at.y - after.tops[3]!) / after.heights[3]!).toBeCloseTo(down, 2);
    const leftBefore = (Math.max(viewWidth, before.width) - before.widths[3]!) / 2;
    const across = (scroll.left + at.x - leftBefore) / before.widths[3]!;
    const leftAfter = (Math.max(viewWidth, after.width) - after.widths[3]!) / 2;
    expect((next.left + at.x - leftAfter) / after.widths[3]!).toBeCloseTo(across, 2);
    // At the start, a wider page keeps the start in view: the top of the view stays at the top.
    expect(scrollKeeping(before, after, viewWidth, { left: 0, top: 0 }, { x: 300, y: 0 }).top).toBe(
      0,
    );
    // Never a scroll before the start.
    expect(scrollKeeping(after, before, viewWidth, { left: 0, top: 0 }, at)).toEqual({
      left: 0,
      top: 0,
    });
  });
});

describe("#1370: moving through the document", () => {
  const sizes = Array.from({ length: 40 }, () => letter);
  const layout = pageLayout(sizes, 0.5);
  const height = Math.round(792 * CSS_PER_POINT * 0.5);

  it("#1370: lays the pages out one under another, at the zoom, with a gap around each", () => {
    expect(layout.heights[0]).toBe(height);
    expect(layout.widths[0]).toBe(Math.round(612 * CSS_PER_POINT * 0.5));
    expect(layout.tops.slice(0, 3)).toEqual([
      PAGE_GAP,
      PAGE_GAP * 2 + height,
      PAGE_GAP * 3 + height * 2,
    ]);
    expect(layout.height).toBe(PAGE_GAP + 40 * (height + PAGE_GAP));
    expect(layout.width).toBe(layout.widths[0]! + 2 * PAGE_GAP);
  });

  it("#1370: the page indicator follows the scroll: the page under the line a third down the view", () => {
    const view = 600;
    expect(pageAt(layout, 0, view)).toBe(0);
    // Page 2 starts under the line until the scroll brings it a third of the way up.
    const second = layout.tops[1]!;
    expect(pageAt(layout, second - view / 3 - PAGE_GAP, view)).toBe(0);
    expect(pageAt(layout, second - view / 3 + 1, view)).toBe(1);
    expect(pageAt(layout, pageTop(layout, 19), view)).toBe(19);
    expect(pageAt(layout, layout.height, view)).toBe(39);
  });

  it("#3463: a PDF reuses its drawing window until a page crosses the viewport or buffer", () => {
    const first = pageWindow(layout, 0, 300, false);
    expect(first).toEqual({ current: 0, from: 0, to: 1, visibleFrom: 0, visibleTo: 0 });
    expect(pageWindow(layout, 50, 300, false, first)).toBe(first);
    const edge = layout.tops[1]! - 300;
    expect(pageWindow(layout, edge, 300, false, first)).toBe(first);
    const second = pageWindow(layout, edge + 0.5, 300, false, first);
    expect(second).toEqual({ ...first, visibleTo: 1 });
    expect(pageWindow(layout, layout.tops[2]! - 600, 300, false, second).to).toBe(2);
    expect(pageWindow(layout, 0, 0, false).from).toBe(-1);
    expect(pageWindow(layout, layout.height - 2000, 2000, true).current).toBe(39);
  });

  it("#1370: only the pages within one view above and below what is shown are drawn", () => {
    const view = 600;
    const middle = pageTop(layout, 20);
    const near = pagesNear(layout, middle, view)!;
    // What is shown, and a view's height each side of it, and no more.
    expect(near.from).toBeLessThanOrEqual(20);
    expect(near.to).toBeGreaterThanOrEqual(20);
    for (let index = 0; index < 40; index += 1) {
      const top = layout.tops[index]!;
      const bottom = top + layout.heights[index]!;
      const inside = bottom >= middle - view && top <= middle + 2 * view;
      expect(index >= near.from && index <= near.to).toBe(inside);
    }
    expect(near.to - near.from + 1).toBeLessThan(12);
    expect(pagesNear(pageLayout([], 1), 0, view)).toBeNull();
  });

  it("#1370: a typed page number is kept to the pages there are; anything else names none", () => {
    expect(pageAsked("12", 40, 40)?.page).toBe(12);
    expect(pageAsked(" 7 ", 40, 40)?.page).toBe(7);
    expect(pageAsked("0", 40, 40)?.page).toBe(1);
    expect(pageAsked("99", 40, 40)?.page).toBe(40);
    expect(pageAsked("", 40, 40)).toBeNull();
    expect(pageAsked("3a", 40, 40)).toBeNull();
    expect(pageAsked("-2", 40, 40)).toBeNull();
  });

  it("#1370: a page asked for past what the preview holds goes to the nearest it has, and says so in words", () => {
    // Within the preview: nothing to say.
    expect(pageAsked("40", 40, 40)?.beyond).toBeNull();
    // Past the preview, inside the file.
    const past = pageAsked("110", 100, 120)!;
    expect(past.page).toBe(100);
    expect(beyondWords(past.beyond!)).toBe(
      "Page 110 is past this preview, which shows the first 100 pages.",
    );
    // Past the file itself.
    const outside = pageAsked("99", 40, 40)!;
    expect(outside.page).toBe(40);
    expect(beyondWords(outside.beyond!)).toBe("This file has 40 pages.");
    expect(beyondWords({ asked: 5, shown: 3, total: 3 }, "slide")).toBe("This file has 3 slides.");
    expect(beyondWords({ asked: 2, shown: 1, total: 1 })).toBe("This file has 1 page.");
  });

  it("#1370: the field answers in words only when its caller gives the file's count: a deck never speaks of pages", () => {
    // A PDF gives its count: the answer.
    expect(askedNote(pageAsked("99", 40, 40), 40)).toBe("This file has 40 pages.");
    expect(askedNote(pageAsked("12", 40, 40), 40)).toBeNull();
    // A deck gives none: slide 9 of three goes to the third and says nothing.
    const deck = pageAsked("9", 3, 3);
    expect(deck?.page).toBe(3);
    expect(askedNote(deck, undefined)).toBeNull();
    expect(askedNote(deck, undefined, "slide")).toBeNull();
    // Given its count, a deck's words are of slides.
    expect(askedNote(deck, 3, "slide")).toBe("This file has 3 slides.");
    // A cut deck: past its preview, in slides.
    expect(askedNote(pageAsked("205", 200, 210), 210, "slide")).toBe(
      "Slide 205 is past this preview, which shows the first 200 slides.",
    );
    expect(askedNote(pageAsked("205", 200, 210), 210, "slide")).not.toMatch(/page/i);
  });
});

describe("#1370: the Work pane's width", () => {
  it("#1370: is never narrower than today's, and docked leaves the conversation its own minimum", () => {
    expect(PANEL_DEFAULT).toBe(392);
    expect(panelWidthShown(200, 1200, true)).toBe(392);
    expect(panelWidthShown(600, 1200, true)).toBe(600);
    expect(panelWidthShown(5000, 1200, true)).toBe(1200 - CONVERSATION_MIN);
    expect(panelWidest(1200, true)).toBe(1200 - CONVERSATION_MIN);
    // As a drawer, it leaves its strip of the conversation at its left.
    expect(panelWidthShown(5000, 800, false)).toBe(800 - 56);
    // A main pane too narrow to leave the conversation its room still has the default.
    expect(panelWidthShown(900, 700, true)).toBe(392);
    expect(panelWidthShown(Number.NaN, 1200, true)).toBe(392);
  });

  it("#1370: the arrow keys move its edge, Left wider and Right narrower; Home and End go to the ends", () => {
    expect(panelWidthAfterKey(440, "ArrowLeft", false, 800)).toBe(440 + PANEL_STEP);
    expect(panelWidthAfterKey(440, "ArrowLeft", true, 800)).toBe(440 + PANEL_STEP * 4);
    expect(panelWidthAfterKey(440, "ArrowRight", false, 800)).toBe(440 - PANEL_STEP);
    expect(panelWidthAfterKey(440, "ArrowRight", true, 800)).toBe(PANEL_DEFAULT);
    expect(panelWidthAfterKey(790, "ArrowLeft", true, 800)).toBe(800);
    expect(panelWidthAfterKey(500, "Home", false, 800)).toBe(PANEL_DEFAULT);
    expect(panelWidthAfterKey(500, "End", false, 800)).toBe(800);
    expect(panelWidthAfterKey(500, "a", false, 800)).toBeNull();
  });

  describe("kept on this device", () => {
    const store = new Map<string, string>();
    beforeEach(() => {
      store.clear();
      globalThis.localStorage = {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      } as Storage;
    });
    afterEach(() => {
      // @ts-expect-error -- the test's own stand-in, removed again
      delete globalThis.localStorage;
    });

    it("#1370: is kept, read back, and forgotten for the default; what isn't a width is not read", () => {
      expect(readPanelWidth()).toBeNull();
      writePanelWidth(640);
      expect(store.get("clawtrate.panelWidth")).toBe("640");
      expect(readPanelWidth()).toBe(640);
      writePanelWidth(null);
      expect(store.has("clawtrate.panelWidth")).toBe(false);
      // The default itself is not kept.
      writePanelWidth(PANEL_DEFAULT);
      expect(store.has("clawtrate.panelWidth")).toBe(false);
      for (const stored of ["200", "99999", "wide", "640px", ""]) {
        store.set("clawtrate.panelWidth", stored);
        expect(readPanelWidth()).toBeNull();
      }
      // The ceiling itself, and one past it.
      store.set("clawtrate.panelWidth", "4096");
      expect(readPanelWidth()).toBe(4096);
      store.set("clawtrate.panelWidth", "4097");
      expect(readPanelWidth()).toBeNull();
    });
  });
});

describe("#1370: a file opens at a reading width", () => {
  it("#1370: by default half the room beside the sidebar, never under the pane's own width, never leaving the conversation under its minimum", () => {
    // A 1440 window: the main pane beside a 280 px sidebar is 1160 px.
    expect(readingDefault(1160)).toBe(580);
    // A narrow main pane: never under the pane's own width.
    expect(readingDefault(700)).toBe(PANEL_DEFAULT);
    // Half is always room enough for the conversation's minimum once the pane fits at all.
    expect(readingDefault(1000)).toBe(500);
    expect(readingDefault(1000)).toBeLessThanOrEqual(1000 - CONVERSATION_MIN);
    expect(readingDefault(null)).toBe(PANEL_DEFAULT);
  });

  it("#1370: the reading width and the pane's own stay apart: each shows only in its own state", () => {
    const kept = { panel: 420, reading: 700 };
    expect(paneWidthNow(false, kept, 1160)).toBe(420);
    expect(paneWidthNow(true, kept, 1160)).toBe(700);
    // Nothing kept: the pane's default, and half the room while reading.
    expect(paneWidthNow(false, { panel: null, reading: null }, 1160)).toBe(PANEL_DEFAULT);
    expect(paneWidthNow(true, { panel: null, reading: null }, 1160)).toBe(580);
    // A reading width kept wider than the window allows is fitted, not refused.
    expect(paneWidthNow(true, { panel: null, reading: 4000 }, 1160)).toBe(1160 - CONVERSATION_MIN);
  });

  describe("kept on this device", () => {
    const store = new Map<string, string>();
    beforeEach(() => {
      store.clear();
      globalThis.localStorage = {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      } as Storage;
    });
    afterEach(() => {
      // @ts-expect-error -- the test's own stand-in, removed again
      delete globalThis.localStorage;
    });

    it("#1370: under its own key, apart from the pane's; a reset forgets only the one that showed", () => {
      writePanelWidth(420);
      writeReadingWidth(700);
      expect(store.get("clawtrate.panelWidth")).toBe("420");
      expect(store.get("clawtrate.readingWidth")).toBe("700");
      expect(readReadingWidth()).toBe(700);
      // The reset while reading: back to half the room, the pane's own width kept.
      writeReadingWidth(null);
      expect(store.has("clawtrate.readingWidth")).toBe(false);
      expect(readPanelWidth()).toBe(420);
      expect(
        paneWidthNow(true, { panel: readPanelWidth(), reading: readReadingWidth() }, 1160),
      ).toBe(580);
      // Read as defensively as the pane's.
      for (const stored of ["200", "99999", "wide", "700px", ""]) {
        store.set("clawtrate.readingWidth", stored);
        expect(readReadingWidth()).toBeNull();
      }
      store.set("clawtrate.readingWidth", "4096");
      expect(readReadingWidth()).toBe(4096);
      store.set("clawtrate.readingWidth", "4097");
      expect(readReadingWidth()).toBeNull();
    });

    it("F-773: a narrow reading width kept from when the pane could be 360 px is kept, brought up to its narrowest now", () => {
      for (const [stored, read] of [
        ["360", PANEL_DEFAULT],
        ["375", PANEL_DEFAULT],
        ["391", PANEL_DEFAULT],
        ["392", 392],
        ["420", 420],
      ] as const) {
        store.set("clawtrate.readingWidth", stored);
        expect(readReadingWidth()).toBe(read);
      }
      // Narrower than the pane ever was is not a width it kept; nothing kept is still automatic.
      store.set("clawtrate.readingWidth", "359");
      expect(readReadingWidth()).toBeNull();
      store.delete("clawtrate.readingWidth");
      expect(readReadingWidth()).toBeNull();
    });
  });
});

describe("#1370: the page indicator never covers the page", () => {
  it("#1370: in the head when the viewer is wide enough for it, else in a row of its own", () => {
    expect(indicatorPlace(INDICATOR_HEAD_FROM)).toBe("head");
    expect(indicatorPlace(516)).toBe("head");
    expect(indicatorPlace(INDICATOR_HEAD_FROM - 1)).toBe("row");
    expect(indicatorPlace(296)).toBe("row");
    expect(indicatorPlace(0)).toBe("row");
  });
});
