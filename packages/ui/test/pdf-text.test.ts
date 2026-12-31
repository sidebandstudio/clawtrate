// A PDF's text over its pages in the Work pane (#1370, F-307): the text layer of a turned page, and
// of a page whose unit isn't a point, lies over the page as it is drawn; and the pages a selection
// runs over keep their text while it lasts.

import { describe, expect, it } from "vitest";
import { MAX_PDF_HELD_TEXT_CHARS, MAX_PDF_TEXT_CHARS } from "@clawtrate/core";
import { ARTIFACT_WORDS } from "../src/work/artifact.ts";
import { copiedChars } from "../src/work/pdf.ts";
import {
  heldCopy,
  heldPages,
  readSelection,
  selectedPages,
  textGoes,
} from "../src/work/pdf-selection.ts";
import { pageTurn, textLayerTransform, textScaleFactor } from "../src/work/pdf-view.ts";

type Point = { x: number; y: number };

/**
 * A CSS transform (scale, rotate, translate in percent of the element's own box) applied to a
 * point of an element of `width` by `height`, from its top left corner, as a browser applies it:
 * the last function first.
 */
function transformed(transform: string, width: number, height: number, point: Point): Point {
  const steps = [...transform.matchAll(/(\w+)\(([^)]*)\)/g)].map(([, name, args]) => ({
    name: name!,
    args: args!.split(",").map((each) => parseFloat(each)),
  }));
  let { x, y } = point;
  for (const { name, args } of steps.reverse()) {
    if (name === "scale") [x, y] = [x * args[0]!, y * (args[1] ?? args[0]!)];
    else if (name === "rotate") {
      const turn = (args[0]! * Math.PI) / 180;
      [x, y] = [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)];
    } else if (name === "translate")
      [x, y] = [x + (args[0]! / 100) * width, y + ((args[1] ?? 0) / 100) * height];
    else if (name === "translateX") x += (args[0]! / 100) * width;
    else if (name === "translateY") y += (args[0]! / 100) * height;
    else throw new Error(`no ${name}`);
  }
  return { x, y };
}

/**
 * Where pdf.js's layer puts a point of the page and where the page drawn shows it, in CSS pixels
 * from the page box's top left: the layer is the page unturned, `factor` pixels a unit, with the
 * PDF's y going up; the page drawn turns it clockwise by its `/Rotate`.
 */
function laidOver(
  page: { width: number; height: number; rotate: number; userUnit: number },
  writtenAt: number,
  shown: number,
  point: Point,
) {
  const turned = page.rotate % 180 !== 0;
  // As pdf.js draws it: a viewport at scale 1 is the page turned, in points (units times the unit).
  const scale = writtenAt / ((turned ? page.height : page.width) * page.userUnit);
  const factor = textScaleFactor(scale, page.userUnit);
  const layer = { width: factor * page.width, height: factor * page.height };
  const inLayer = { x: point.x * factor, y: (page.height - point.y) * factor };
  const shownAt = transformed(
    textLayerTransform(page.rotate, shown / writtenAt),
    layer.width,
    layer.height,
    inLayer,
  );
  // The page drawn: the PDF's own turn, clockwise, at the width shown.
  const { width: w, height: h } = page;
  const [across, down] =
    page.rotate === 90
      ? [point.y, point.x]
      : page.rotate === 180
        ? [w - point.x, point.y]
        : page.rotate === 270
          ? [h - point.y, w - point.x]
          : [point.x, h - point.y];
  const perUnit = shown / (turned ? h : w);
  return { layer: shownAt, page: { x: across * perUnit, y: down * perUnit } };
}

describe("#1370 F-307: a page's text lies over the page drawn", () => {
  it("F-307: a page's turn is 0, 90, 180 or 270 degrees, whatever the PDF writes", () => {
    expect([0, 90, 180, 270, 360, -90, 450].map(pageTurn)).toEqual([0, 90, 180, 270, 0, 270, 90]);
  });

  for (const rotate of [0, 90, 180, 270])
    it(`F-307: turned ${rotate}, every point of the text is where the page shows it, written at one width and shown at another`, () => {
      const page = { width: 612, height: 792, rotate, userUnit: 1 };
      for (const point of [
        { x: 0, y: 0 },
        { x: 612, y: 792 },
        { x: 100, y: 520 },
        { x: 300, y: 40 },
      ]) {
        const { layer, page: shown } = laidOver(page, 500, 650, point);
        expect(layer.x).toBeCloseTo(shown.x, 6);
        expect(layer.y).toBeCloseTo(shown.y, 6);
      }
    });

  it("F-307: on a page of two-point units, the text is as large as the page drawn, turned or not", () => {
    for (const rotate of [0, 90]) {
      const page = { width: 306, height: 396, rotate, userUnit: 2 };
      for (const point of [
        { x: 306, y: 0 },
        { x: 150, y: 120 },
      ]) {
        const { layer, page: shown } = laidOver(page, 816, 816, point);
        expect(layer.x).toBeCloseTo(shown.x, 6);
        expect(layer.y).toBeCloseTo(shown.y, 6);
      }
    }
    expect(textScaleFactor(1.5, 2)).toBe(3);
    expect(textScaleFactor(1.5, 0)).toBe(1.5);
  });
});

describe("#1370 F-307: a selection keeps its pages' text", () => {
  it("F-307: the pages a selection runs over, from either end, keep their text when let go; the others give it back", () => {
    const held = selectedPages(5, 2);
    expect(held).toEqual({ from: 2, to: 5, focus: 2 });
    expect(selectedPages(3, null)).toEqual({ from: 3, to: 3, focus: 3 });
    expect(selectedPages(null, null)).toBeNull();
    expect([1, 2, 3, 5, 6].map((page) => textGoes(page, held))).toEqual([
      true,
      false,
      false,
      false,
      true,
    ]);
    expect(textGoes(3, null)).toBe(true);
  });

  it("F-307: all the pages a selection holds keep at most MAX_PDF_HELD_TEXT_CHARS together; past it the pages furthest from its end give their text back", () => {
    expect(MAX_PDF_HELD_TEXT_CHARS).toBe(2_097_152);
    // A selection over all 100 pages, each as full as a page may be, ended on the last page.
    const full = () => MAX_PDF_TEXT_CHARS;
    const all = heldPages(selectedPages(0, 99), full, MAX_PDF_HELD_TEXT_CHARS)!;
    // Each page with the line copying puts between it and the next: seven of them fit.
    expect(all).toEqual({ from: 93, to: 99, whole: false });
    expect((all.to - all.from + 1) * (MAX_PDF_TEXT_CHARS + 1)).toBeLessThanOrEqual(
      MAX_PDF_HELD_TEXT_CHARS,
    );
    // Ended in the middle: nearest it first, either side, the later of two as near.
    expect(heldPages({ from: 0, to: 9, focus: 5 }, () => 1_000, 2_500)).toEqual({
      from: 5,
      to: 6,
      whole: false,
    });
    // Exactly at the budget, the lines between the pages counted, all of it; a page with no text
    // there counts only that line.
    expect(heldPages({ from: 4, to: 6, focus: 5 }, () => 1_000, 3_001)).toEqual({
      from: 5,
      to: 6,
      whole: false,
    });
    expect(heldPages({ from: 4, to: 6, focus: 5 }, () => 1_000, 3_002)).toEqual({
      from: 4,
      to: 6,
      whole: true,
    });
    expect(heldPages(selectedPages(2, 7), () => 0, 5)).toEqual({ from: 2, to: 7, whole: true });
    expect(heldPages(null, full, 1)).toBeNull();
    // Copying it gives the held pages' text alone, never past the budget, however much the
    // selection shows on pages drawn outside them (scrolled back, or everything selected).
    const page = "x".repeat(MAX_PDF_TEXT_CHARS);
    const pieces = Array.from({ length: 100 }, (_, at) => ({ page: at, text: page }));
    const copied = heldCopy(pieces, all, MAX_PDF_HELD_TEXT_CHARS);
    expect(copied.length).toBeLessThanOrEqual(MAX_PDF_HELD_TEXT_CHARS);
    expect(copied).toBe(
      pieces
        .slice(93)
        .map((piece) => piece.text)
        .join("\n"),
    );
    expect(
      heldCopy(
        [
          { page: 0, text: "drawn again" },
          { page: 1, text: "held one" },
          { page: 2, text: "held two" },
        ],
        { from: 1, to: 2 },
        100,
      ),
    ).toBe("held one\nheld two");
    expect(ARTIFACT_WORDS.pdfSelectionCut(94, 100)).toBe(
      "This selection is too long to keep whole, so copying gives only what is on pages 94 to 100.",
    );
  });

  it("F-307: a page counts as copying gives it, its line breaks and the line between pages included, so pages that fit by their words alone don't pass the budget", () => {
    expect(copiedChars([{ str: "ab", hasEOL: true }, { str: "c" }])).toBe(4);
    // Eight pages of 256 lines of 1,024 characters: by their words alone exactly the budget, with
    // their line breaks past it. The selection isn't kept whole, and the pages kept copy whole.
    const items = Array.from({ length: 256 }, () => ({ str: "y".repeat(1_024), hasEOL: true }));
    const perPage = copiedChars(items);
    expect(perPage).toBe(256 * 1_025);
    const held = heldPages(selectedPages(0, 7), () => perPage, MAX_PDF_HELD_TEXT_CHARS)!;
    expect(held).toEqual({ from: 1, to: 7, whole: false });
    const text = items.map((item) => `${item.str}\n`).join("");
    const pieces = Array.from({ length: 8 }, (_, page) => ({ page, text }));
    const copied = heldCopy(pieces, held, MAX_PDF_HELD_TEXT_CHARS);
    expect(copied).toBe(Array.from({ length: 7 }, () => text).join("\n"));
    expect(copied.length).toBeLessThanOrEqual(MAX_PDF_HELD_TEXT_CHARS);
  });
});

describe("#1546: Select all reads PDF text without drawing pages", () => {
  it("#1546: a long copy keeps whole pages nearest the end, including line and page breaks", async () => {
    const reads: number[] = [];
    const file = {
      page: async (number: number) => {
        reads.push(number);
        const items = [{ str: String(number), hasEOL: true }, { str: "end" }];
        if (number === 4) items.push({ str: "x".repeat(MAX_PDF_TEXT_CHARS) });
        return {
          streamTextContent: () =>
            new ReadableStream({
              start(controller) {
                controller.enqueue({ items, styles: {} });
                controller.close();
              },
            }),
        };
      },
    };
    const signal = new AbortController().signal;
    const expected = "3\nend\n4\nend";
    expect(await readSelection(file, 4, signal, expected.length)).toEqual({
      text: expected,
      from: 3,
      cut: [4],
    });
    expect(reads).toEqual([4, 3, 2]);
    expect(await readSelection(file, 4, signal, expected.length - 1)).toEqual({
      text: "4\nend",
      from: 4,
      cut: [4],
    });
  });

  it("#1546: clearing Select all releases a stalled page after reading earlier text", async () => {
    const stop = new AbortController();
    const waiting = Promise.withResolvers<void>();
    const stalled = new Promise<never>(() => {});
    const reads: number[] = [];
    const file = {
      page: async (number: number) => {
        reads.push(number);
        if (number === 2) {
          waiting.resolve();
          return stalled;
        }
        return {
          streamTextContent: () =>
            new ReadableStream({
              start(controller) {
                controller.enqueue({ items: [{ str: "Already read" }], styles: {} });
                controller.close();
              },
            }),
        };
      },
    };
    const reading = readSelection(file, 3, stop.signal);
    await waiting.promise;
    stop.abort();
    // The second page never arrives. Cancellation should settle before the next task.
    const nextTask = new Promise<void>((resolve) => setImmediate(resolve));
    await expect(Promise.race([reading, nextTask])).rejects.toBe(stop.signal.reason);
    expect(reads).toEqual([3, 2]);
  });

  it("#1546: clearing Select all stops the pending page and reads no further", async () => {
    const stop = new AbortController();
    const reads: number[] = [];
    let cancelled = false;
    const file = {
      page: async (number: number) => {
        reads.push(number);
        return {
          streamTextContent: () =>
            new ReadableStream<never>({
              pull: () => stop.abort(),
              cancel: () => {
                cancelled = true;
              },
            }),
        };
      },
    };
    await expect(readSelection(file, 40, stop.signal)).rejects.toThrow();
    expect(cancelled).toBe(true);
    expect(reads).toEqual([40]);
  });
});
