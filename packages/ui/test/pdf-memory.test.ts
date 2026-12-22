// What a PDF in the Work pane may hold (#1370, F-307): a page scrolled away lets pdf.js free its
// copies, the drawn pages share one pixel budget, and a page's text is read as a stream, stopped at
// its limits and when the page leaves.

import {
  MAX_CANVAS_PIXELS,
  MAX_PDF_DRAWN_PIXELS,
  MAX_PDF_TEXT_CHARS,
  MAX_PDF_TEXT_ITEMS,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { ARTIFACT_WORDS, contentDigest } from "../src/work/artifact.ts";
import { canvasSize, drawText, readText, releasePage } from "../src/work/pdf.ts";
import { drawAfter, drawBudget, drawStart, pageLayout } from "../src/work/pdf-view.ts";
import { keepPage, keepPlace, keptPage } from "../src/work/read-places.ts";

/** A made-up page's text stream: `chunks` of items, recording what it was asked and if it was cancelled. */
function textPage(chunks: Array<Array<{ str: string }>>) {
  const seen = { options: null as unknown, cancelled: false, read: 0 };
  return {
    seen,
    page: {
      streamTextContent: (options: { includeMarkedContent: boolean }) => {
        seen.options = options;
        let at = 0;
        return new ReadableStream({
          pull(controller) {
            seen.read += 1;
            if (at >= chunks.length) return controller.close();
            controller.enqueue({
              items: chunks[at++]!,
              styles: { f1: { fontFamily: "sans-serif" } },
            });
          },
          // As pdf.js does: a cancel without an Error never reaches its worker.
          cancel(reason: unknown) {
            if (!(reason instanceof Error)) throw new Error("cancel must have a valid reason");
            seen.cancelled = true;
          },
        });
      },
    },
  };
}

describe("#1370 F-307: a page scrolled away lets pdf.js free what it keeps", () => {
  it("F-307: its drawing and text tasks are cancelled, and cleanup is called once they have stopped", async () => {
    const order: string[] = [];
    let stop: () => void = () => {};
    const drawing = {
      done: new Promise<void>((resolve) => (stop = resolve)).then(() => void order.push("drawn")),
      cancel: () => {
        order.push("draw cancelled");
        stop();
      },
    };
    const writing = {
      done: Promise.reject(new Error("cancelled")),
      cancel: () => order.push("text cancelled"),
    };
    const page = { cleanup: () => (order.push("cleanup"), true) };
    expect(await releasePage(page, [drawing, writing, null])).toBe(true);
    expect(order).toEqual(["draw cancelled", "text cancelled", "drawn", "cleanup"]);
  });

  it("F-307: visiting every page of a 40-page file and moving on leaves only the pages near the view held", async () => {
    // The pages' life as the viewer gives it: drawn while near, released when the plan lets them go.
    const held = new Set<number>();
    const cleaned: number[] = [];
    for (let current = 0; current < 40; current += 1) {
      const near = [current - 1, current, current + 1].filter((index) => index >= 0 && index < 40);
      const plan = drawBudget(near, current, () => MAX_CANVAS_PIXELS / 4, MAX_PDF_DRAWN_PIXELS);
      for (const index of [...held])
        if (!plan.get(index)) {
          held.delete(index);
          await releasePage({ cleanup: () => (cleaned.push(index), true) }, []);
        }
      for (const [index, pixels] of plan) if (pixels > 0) held.add(index);
    }
    expect([...held].sort((a, b) => a - b)).toEqual([38, 39]);
    expect(cleaned.sort((a, b) => a - b)).toEqual(Array.from({ length: 38 }, (_, at) => at));
  });
});

describe("#1370 F-307: the drawn pages share one budget", () => {
  const ask = (pixels: number) => () => pixels;

  it("F-307: together they stay within the budget; the page being read always has what it asks for", () => {
    const near = [3, 4, 5, 6, 7];
    const plan = drawBudget(near, 5, ask(MAX_CANVAS_PIXELS), MAX_PDF_DRAWN_PIXELS);
    const total = [...plan.values()].reduce((sum, each) => sum + each, 0);
    expect(total).toBeLessThanOrEqual(MAX_PDF_DRAWN_PIXELS);
    expect(plan.get(5)).toBe(MAX_CANVAS_PIXELS);
    // Never the one being read: it is not drawn smaller even past the budget, the others are let go.
    const over = drawBudget([4, 5], 5, ask(MAX_PDF_DRAWN_PIXELS * 2), MAX_PDF_DRAWN_PIXELS);
    expect([over.get(5), over.get(4)]).toEqual([MAX_PDF_DRAWN_PIXELS * 2, 0]);
  });

  it("F-307: past it, the pages furthest from the one read are drawn smaller, then let go first", () => {
    const pixels = MAX_PDF_DRAWN_PIXELS * 0.4;
    const plan = drawBudget([3, 4, 5, 6, 7], 5, ask(pixels), MAX_PDF_DRAWN_PIXELS);
    // The read page and the next nearest whole; the next drawn smaller with what is left; the rest let go.
    expect(plan.get(5)).toBe(pixels);
    expect(plan.get(4)).toBe(pixels);
    expect(plan.get(6)).toBeCloseTo(MAX_PDF_DRAWN_PIXELS * 0.2, 0);
    expect(plan.get(3)).toBe(0);
    expect(plan.get(7)).toBe(0);
    // Less left than a quarter of what a page asks for: it is let go, not drawn as a smudge.
    const tight = drawBudget([4, 5, 6], 5, ask(MAX_PDF_DRAWN_PIXELS * 0.9), MAX_PDF_DRAWN_PIXELS);
    expect([tight.get(5), tight.get(4), tight.get(6)]).toEqual([MAX_PDF_DRAWN_PIXELS * 0.9, 0, 0]);
  });

  it("F-307: a page given fewer pixels is drawn smaller within them, never refused", () => {
    const size = canvasSize({ width: 612, height: 792 }, 2000, 2, 1_000_000)!;
    expect(size.width * size.height).toBeLessThanOrEqual(1_000_000);
    expect(size.width).toBeGreaterThan(0);
    // Never more than the canvas bound, whatever it is given.
    const big = canvasSize({ width: 612, height: 792 }, 4000, 4, Number.MAX_SAFE_INTEGER)!;
    expect(big.width * big.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
  });
});

describe("#1370 F-307: a page's text is read in a stream, with limits", () => {
  it("#3463: an unreadable page rejects its text task without throwing into the next frame", async () => {
    const page = {
      getViewport() {
        throw new Error("No viewport");
      },
    } as unknown as Parameters<typeof drawText>[0];
    const task = drawText(page, {} as HTMLElement, 600);
    await expect(task.done).rejects.toThrow("No viewport");
    task.cancel();
  });

  it("F-307: it asks for no marked content, and gives the whole text when it fits", async () => {
    const { page, seen } = textPage([[{ str: "Lake" }, { str: "loop" }], [{ str: "ridge" }]]);
    const text = await readText(page).done;
    expect(seen.options).toEqual({ includeMarkedContent: false });
    expect(text.cut).toBe(false);
    expect(text.content.items).toHaveLength(3);
    expect(text.content.styles).toHaveProperty("f1");
  });

  it("F-307: it stops at the item and character limits, cancels the stream, and says it was cut", async () => {
    const many = Array.from({ length: 50 }, () => ({ str: "a" }));
    const byItems = textPage([many, many, many]);
    const items = await readText(byItems.page, { items: 60, chars: 1_000 }).done;
    expect(items.cut).toBe(true);
    expect(items.content.items).toHaveLength(60);
    expect(byItems.seen.cancelled).toBe(true);
    const long = textPage([[{ str: "x".repeat(800) }, { str: "y".repeat(800) }]]);
    const chars = await readText(long.page, { items: 1_000, chars: 1_000 }).done;
    expect(chars.cut).toBe(true);
    expect(chars.content.items).toHaveLength(1);
    expect([MAX_PDF_TEXT_ITEMS, MAX_PDF_TEXT_CHARS]).toEqual([20_000, 262_144]);
  });

  it("F-307: a page that leaves stops its reading at once", async () => {
    const { page, seen } = textPage([[{ str: "a" }], [{ str: "b" }], [{ str: "c" }]]);
    const reading = readText(page);
    reading.cancel();
    await expect(reading.done).rejects.toThrow();
    expect(seen.cancelled).toBe(true);
  });

  it("F-307: one sentence says which pages' text was cut", () => {
    expect(ARTIFACT_WORDS.pdfTextCut([3])).toBe(
      "Page 3 has more text than Clawtrate lays over a page, so only its first part can be selected.",
    );
    expect(ARTIFACT_WORDS.pdfTextCut([3, 7, 12])).toBe(
      "Pages 3, 7 and 12 have more text than Clawtrate lays over a page, so only the first part of each can be selected.",
    );
  });
});

describe("#1370 F-307: a PDF reopens at the page it was read at", () => {
  const where = {
    gateway: { target: 7, gatewayId: "gateway-pdf" },
    taskKey: "agent:otto:guide",
    fileKey: "artifact:row-8:guide",
  };

  it("F-307: its page is kept with the file's place, for the content the place was kept for only", () => {
    keepPlace(where, { version: "1000", view: "preview", top: null });
    keepPage(where, "1000", { at: 19, within: 0.25 });
    expect(keptPage(where, "1000")).toEqual({ at: 19, within: 0.25 });
    // Another content: no page, and nothing kept for it.
    expect(keptPage(where, "2000")).toBeNull();
    keepPage(where, "2000", { at: 3, within: 0 });
    expect(keptPage(where, "1000")).toEqual({ at: 19, within: 0.25 });
    // The reader keeping its own place again keeps the page with it.
    keepPlace(where, {
      version: "1000",
      view: "preview",
      top: null,
      page: keptPage(where, "1000")!,
    });
    expect(keptPage(where, "1000")).toEqual({ at: 19, within: 0.25 });
  });
});

describe("#1370 F-307: the pages draw at the zoom chosen while they were loading", () => {
  const layout = pageLayout([{ width: 612, height: 792 }], 1.5);
  it("F-307: the first width measured draws at once, even when it doesn't change a chosen zoom's layout", () => {
    // A numeric zoom was chosen before the first measurement: the layout is the same object.
    expect(drawAfter({ layout, measured: false }, layout, 0, 120)).toBeNull();
    expect(drawAfter({ layout, measured: false }, layout, 580, 120)).toBe(0);
    // Later changes settle first; nothing new is not drawn again.
    const other = pageLayout([{ width: 612, height: 792 }], 2);
    expect(drawAfter({ layout, measured: true }, other, 580, 120)).toBe(120);
    expect(drawAfter({ layout, measured: true }, layout, 580, 120)).toBeNull();
  });
});

describe("#1370 F-307: what the follow-ups of #1523 asked", () => {
  it("F-307: a release whose page came back to be drawn again never calls cleanup", async () => {
    let cleaned = 0;
    const page = { cleanup: () => ((cleaned += 1), true) };
    expect(await releasePage(page, [], () => false)).toBe(false);
    expect(cleaned).toBe(0);
    expect(await releasePage(page, [], () => true)).toBe(true);
    expect(cleaned).toBe(1);
  });

  it("F-307: a page that grows starts drawing a frame after those that shrink, so the budget is never passed in between", () => {
    expect(drawStart(4_000_000, 1_000_000)).toBe("now");
    expect(drawStart(4_000_000, 0)).toBe("now");
    expect(drawStart(1_000_000, 1_000_000)).toBe("now");
    expect(drawStart(1_000_000, 4_000_000)).toBe("next-frame");
  });

  it("F-307: of two pages as near as each other, the one partly in view is drawn first", () => {
    const plan = drawBudget(
      [4, 5, 6],
      5,
      () => MAX_PDF_DRAWN_PIXELS / 2,
      MAX_PDF_DRAWN_PIXELS,
      (index) => index === 6,
    );
    expect([plan.get(5), plan.get(6), plan.get(4)]).toEqual([
      MAX_PDF_DRAWN_PIXELS / 2,
      MAX_PDF_DRAWN_PIXELS / 2,
      0,
    ]);
  });

  it("F-307: a changed file of the same length is another content: its place isn't reused", () => {
    const a = new Uint8Array([1, 2, 3, 4]);
    const b = new Uint8Array([1, 2, 3, 5]);
    expect(contentDigest(a)).not.toBe(contentDigest(b));
    expect(contentDigest(a)).toBe(contentDigest(new Uint8Array([1, 2, 3, 4])));
    expect(contentDigest(a).startsWith("4:")).toBe(true);
    // The same bytes in another order are another file too.
    expect(contentDigest(new Uint8Array([4, 3, 2, 1]))).not.toBe(contentDigest(a));
  });
});
