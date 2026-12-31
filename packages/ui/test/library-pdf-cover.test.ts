// A PDF row's cover: its first page drawn small by the reader's own PDF drawing, one at a time,
// only for rows in view, and the row's icon whenever it can't be. The PDF reader and the page's
// canvas are stood in for; every name is made up.
import type { ClawtrateBridge } from "@clawtrate/core";
import { createRequire } from "node:module";
import { AnnotationMode } from "pdfjs-dist";
import { createElement } from "react";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { PdfFile } from "../src/work/pdf.ts";
import {
  coverPlace,
  oneCoverAtATime,
  pdfCover,
  TaskPdfCover,
  THUMB_MAX_BYTES,
  wantsThumb,
} from "../src/work/Thumb.tsx";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.stubGlobal("document", {
  createElement: () => ({ width: 0, height: 0, toDataURL: () => "data:image/png;base64,cGFnZQ==" }),
});
afterAll(() => vi.unstubAllGlobals());

const PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");

/** A stand-in PDF of one page whose drawing ends when `finish` is called, or at once. */
function standIn(options: { draws?: "now" | "never"; pages?: number } = {}) {
  const calls = { closed: 0, cancelled: 0, viewports: [] as unknown[], modes: [] as number[] };
  const page = {
    getViewport: (at: { scale: number; offsetX?: number }) => {
      calls.viewports.push(at);
      return { width: 612 * at.scale, height: 792 * at.scale };
    },
    render: ({ annotationMode = AnnotationMode.ENABLE }: { annotationMode?: number }) => {
      calls.modes.push(annotationMode);
      let reject: (error: Error) => void = () => {};
      const promise =
        options.draws === "never" ? new Promise<void>((_, no) => (reject = no)) : Promise.resolve();
      return {
        promise,
        cancel: () => {
          calls.cancelled += 1;
          reject(new Error("Rendering cancelled"));
        },
      };
    },
  };
  const open = async (): Promise<PdfFile> => ({
    pages: options.pages ?? 1,
    page: async () => page as never,
    close: () => {
      calls.closed += 1;
    },
  });
  return { open, calls };
}

describe("F-771: where a page sits in its row's square", () => {
  it("fills the square from the page's top, centred across", () => {
    expect(coverPlace(612, 792)).toEqual({ side: 96, scale: 96 / 612, x: -0 });
    const wide = coverPlace(800, 400)!;
    expect(wide.scale).toBe(96 / 400);
    expect(wide.x).toBe(-(800 * (96 / 400) - 96) / 2);
  });

  it("has no place for a page with no usable size", () => {
    expect(coverPlace(0, 792)).toBeNull();
    expect(coverPlace(Number.NaN, 792)).toBeNull();
    expect(coverPlace(Number.POSITIVE_INFINITY, 792)).toBeNull();
  });
});

describe("F-771: which rows ask for a cover", () => {
  it("a PDF up to the rows' cap, as a picture", () => {
    expect(wantsThumb("report.pdf", 48_213)).toBe(true);
    expect(wantsThumb("REPORT.PDF", THUMB_MAX_BYTES)).toBe(true);
    expect(wantsThumb("report.pdf", THUMB_MAX_BYTES + 1)).toBe(false);
    expect(wantsThumb("report.pdf", 0)).toBe(false);
    expect(wantsThumb("report.pdf", null)).toBe(false);
    expect(wantsThumb("report.xlsx", 48_213)).toBe(false);
  });
});

describe("F-771: a PDF's first page drawn for its row", () => {
  it("draws page one as a small picture and closes the file", async () => {
    const { open, calls } = standIn();
    const made = await pdfCover(PDF, new AbortController().signal, open);
    expect(made).toBe("data:image/png;base64,cGFnZQ==");
    expect(calls.viewports.at(-1)).toEqual({ scale: 96 / 612, offsetX: -0, offsetY: 0 });
    expect(calls.closed).toBe(1);
  });

  it("#8420: both first-page covers include saved form appearances", async () => {
    const { open, calls } = standIn();
    for (const whole of [false, true])
      await pdfCover(PDF, new AbortController().signal, open, 500, whole);
    expect(calls.modes).toEqual([AnnotationMode.ENABLE, AnnotationMode.ENABLE]);
  });

  it("gives a page that draws too long up, and still closes the file", async () => {
    const { open, calls } = standIn({ draws: "never" });
    await expect(pdfCover(PDF, new AbortController().signal, open, 5)).rejects.toThrow();
    expect(calls.cancelled).toBe(1);
    expect(calls.closed).toBe(1);
  });

  it("stops when its row goes, and still closes the file", async () => {
    const { open, calls } = standIn({ draws: "never" });
    const ending = new AbortController();
    const made = pdfCover(PDF, ending.signal, open, 60_000);
    await new Promise((done) => setTimeout(done, 0));
    ending.abort();
    await expect(made).rejects.toThrow();
    expect(calls.cancelled).toBe(1);
    expect(calls.closed).toBe(1);
  });

  it("makes nothing of a file with no pages", async () => {
    const { open, calls } = standIn({ pages: 0 });
    expect(await pdfCover(PDF, new AbortController().signal, open)).toBeNull();
    expect(calls.closed).toBe(1);
  });
});

describe("F-771: covers made one at a time", () => {
  it("starts the next only once the one before has ended, failed ones included", async () => {
    const order: string[] = [];
    let running = 0;
    let most = 0;
    const job =
      (name: string, fails = false) =>
      async () => {
        running += 1;
        most = Math.max(most, running);
        order.push(`start ${name}`);
        await new Promise((done) => setTimeout(done, 5));
        order.push(`end ${name}`);
        running -= 1;
        if (fails) throw new Error("no cover");
        return name;
      };
    const all = await Promise.allSettled([
      oneCoverAtATime(job("a")),
      oneCoverAtATime(job("b", true)),
      oneCoverAtATime(job("c")),
    ]);
    expect(most).toBe(1);
    expect(order).toEqual(["start a", "end a", "start b", "end b", "start c", "end c"]);
    expect(all.map((each) => each.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  });
});

describe("F-771: a PDF row", () => {
  let bytes: Uint8Array = PDF;
  let reads = 0;
  const bridge = {
    invoke: async () => {
      reads += 1;
      return {
        status: "cannot-show",
        facts: { name: "report.pdf", path: "report.pdf", size: bytes.length },
        limit: { code: "not-text-or-media", mimeType: null },
        file: {
          bytes: bytes.length,
          transfer: { id: null, chunks: 1, data: Buffer.from(bytes).toString("base64") },
        },
      };
    },
    send: async () => {},
  } as unknown as ClawtrateBridge;
  const cover = async (data: Uint8Array) => (data.length ? "data:image/png;base64,cGFnZQ==" : null);
  const row = (version: number, inView: boolean) =>
    createElement(TaskPdfCover, {
      bridge,
      taskKey: "agent:fern:reports",
      path: "report.pdf",
      version,
      fallback: createElement("span", { className: "icon" }),
      cover,
      inView,
    });
  const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 0)));

  it("reads nothing out of view, shows its page in view, and its icon once a version isn't a PDF", async () => {
    let tree: Renderer | undefined;
    await act(async () => {
      tree = create(row(1, false));
    });
    await settle();
    const images = () => tree!.root.findAll((node) => node.type === "img");
    const icons = () =>
      tree!.root.findAll((node) => node.type === "span" && node.props.className === "icon");
    expect(reads).toBe(0);
    expect(icons()).toHaveLength(1);

    await act(async () => tree!.update(row(1, true)));
    await settle();
    expect(reads).toBe(1);
    expect(images()).toHaveLength(1);
    expect(images()[0]!.props.src).toBe("data:image/png;base64,cGFnZQ==");

    // Out of view and back: the same version is not read again.
    await act(async () => tree!.update(row(1, false)));
    await act(async () => tree!.update(row(1, true)));
    await settle();
    expect(reads).toBe(1);

    bytes = new TextEncoder().encode("not a PDF at all");
    await act(async () => tree!.update(row(2, true)));
    await settle();
    expect(images()).toHaveLength(0);
    expect(icons()).toHaveLength(1);
    await act(() => tree!.unmount());
  });
});
