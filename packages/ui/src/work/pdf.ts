// A PDF a bot handed over, drawn on this device (#1370) with pdf.js
// (`pdfjs-dist` 6.5.438, Apache-2.0), which ships inside the app: its parser
// runs in a worker made from the app's own copy, and nothing is fetched. No
// character maps, standard fonts, colour profiles or image decoders are given
// an address, so none is loaded: a PDF that needs one draws without it. Its
// scripts never run (pdf.js runs them only for a viewer that turns scripting
// on, and this one draws pages only), no annotation layer is drawn, so its
// links are only the text on the page, and no form or XFA is drawn. pdf.js 6
// has no path that evaluates a string as code, and the app's content policy
// (no 'unsafe-eval') would refuse one.

import { MAX_CANVAS_PIXELS, MAX_CANVAS_SIDE, MAX_PDF_IMAGE_PIXELS } from "@clawtrate/core";
import type * as PdfJsModule from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

/** The options every PDF is opened with: nothing at any address, nothing that runs. */
export const PDF_OPTIONS = {
  cMapUrl: undefined,
  standardFontDataUrl: undefined,
  iccUrl: undefined,
  wasmUrl: undefined,
  useWasm: false,
  useWorkerFetch: false,
  enableXfa: false,
  disableAutoFetch: true,
  disableStream: true,
  disableRange: true,
  docBaseUrl: undefined,
  // A broken part of a page is left out rather than stopping the page.
  stopAtErrors: false,
  // A picture inside the PDF over this many pixels is never decoded: it is left out of the page.
  maxImageSize: MAX_PDF_IMAGE_PIXELS,
} as const;

/** An open PDF: how many pages, one page, and closing it, which ends its worker. */
export type PdfFile = {
  pages: number;
  page: (number: number) => Promise<PDFPageProxy>;
  close: () => void;
};

type PdfJs = typeof PdfJsModule;

/** Why an open was given up: the file was closed or changed while it was being read. */
export const CLOSED = "The PDF was closed while it was being read.";

/**
 * Open a PDF from its bytes with `PDF_OPTIONS`, in `worker` when one is given (the app's), or in
 * pdf.js's own stand-in where there is none (a test under Node). The bytes are copied: pdf.js
 * takes the buffer it is given. `signal` ends everything at once, during parsing too: the
 * loading task, its port and the worker.
 */
export async function loadPdf(
  pdfjs: PdfJs,
  bytes: Uint8Array,
  worker: Worker | null,
  signal?: AbortSignal,
): Promise<{ doc: PDFDocumentProxy; close: () => void }> {
  if (signal?.aborted) {
    worker?.terminate();
    throw new Error(CLOSED);
  }
  const port = worker ? pdfjs.PDFWorker.create({ port: worker }) : null;
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...(port ? { worker: port } : {}),
    ...PDF_OPTIONS,
  });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    void task.destroy().catch(() => {});
    port?.destroy();
    worker?.terminate();
  };
  const aborted = new Promise<never>((_, reject) =>
    signal?.addEventListener(
      "abort",
      () => {
        close();
        reject(new Error(CLOSED));
      },
      { once: true },
    ),
  );
  try {
    return { doc: await Promise.race([task.promise, aborted]), close };
  } catch (error) {
    close();
    throw error;
  }
}

/**
 * Open a PDF in a worker of its own, from the app's bundled copy of pdf.js. A worker that can't
 * start fails the open (the pane then says there's no preview, with Download), never a wait;
 * `signal` ends the worker at once, before or during parsing.
 */
export async function openPdf(bytes: Uint8Array, signal?: AbortSignal): Promise<PdfFile> {
  const pdfjs = await import("pdfjs-dist");
  if (signal?.aborted) throw new Error(CLOSED);
  const worker = new Worker(workerUrl, { type: "module", name: "pdf" });
  const broken = new Promise<never>((_, reject) =>
    worker.addEventListener("error", () => reject(new Error("The PDF reader couldn't start.")), {
      once: true,
    }),
  );
  const opening = loadPdf(pdfjs, bytes, worker, signal);
  try {
    const { doc, close } = await Promise.race([opening, broken]);
    return { pages: doc.numPages, page: (number) => doc.getPage(number), close };
  } catch (error) {
    worker.terminate();
    void opening.then(
      ({ close }) => close(),
      () => {},
    );
    throw error;
  }
}

/**
 * The canvas for a page `base` CSS pixels at scale 1, drawn `width` CSS pixels wide at `ratio`
 * device pixels each, bounded: no side over `MAX_CANVAS_SIDE` and no more than
 * `MAX_CANVAS_PIXELS` pixels. A larger page is drawn smaller, never refused. Null for a page with
 * no usable size.
 */
export function canvasSize(
  base: { width: number; height: number },
  width: number,
  ratio: number,
): { width: number; height: number; scale: number } | null {
  if (!(base.width > 0 && base.height > 0 && Number.isFinite(base.width * base.height)))
    return null;
  let scale = (width / base.width) * ratio;
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  const w = base.width * scale;
  const h = base.height * scale;
  const shrink = Math.min(
    1,
    MAX_CANVAS_SIDE / w,
    MAX_CANVAS_SIDE / h,
    Math.sqrt(MAX_CANVAS_PIXELS / (w * h)),
  );
  scale *= shrink;
  return {
    width: Math.max(1, Math.floor(base.width * scale)),
    height: Math.max(1, Math.floor(base.height * scale)),
    scale,
  };
}

/**
 * Draw one page into a canvas `width` CSS pixels wide, at the screen's pixel ratio within the
 * canvas bounds. `cancel` stops a drawing still under way, so a newer one may use the same canvas.
 */
export function drawPage(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  width: number,
): { done: Promise<void>; cancel: () => void } {
  const base = page.getViewport({ scale: 1 });
  // The screen's own ratio, so a page is as sharp as the screen; the canvas bounds still hold.
  const ratio = Math.min(Math.max(globalThis.devicePixelRatio || 1, 1), 4);
  const size = canvasSize(base, width, ratio);
  if (!size) return { done: Promise.reject(new Error("This page has no size.")), cancel: () => {} };
  const viewport = page.getViewport({ scale: size.scale });
  canvas.width = size.width;
  canvas.height = size.height;
  canvas.style.aspectRatio = `${base.width} / ${base.height}`;
  const task = page.render({ canvas, viewport, annotationMode: 0 });
  return { done: task.promise, cancel: () => task.cancel() };
}

/**
 * Write a page's text over its drawing, `width` CSS pixels wide, with pdf.js's own text layer, so
 * it can be selected and copied: text only, as plain text in spans (`textContent`, never markup),
 * transparent over the drawn page. No link, form field or annotation is made, nothing is run or
 * fetched, and no element keeps an id from the file, so nothing in it can name one of the app's.
 * `cancel` stops it, and the next write starts from an empty container.
 */
export function drawText(
  page: PDFPageProxy,
  container: HTMLElement,
  width: number,
): { done: Promise<void>; cancel: () => void } {
  const base = page.getViewport({ scale: 1 });
  if (!(base.width > 0)) return { done: Promise.resolve(), cancel: () => {} };
  const scale = width / base.width;
  const viewport = page.getViewport({ scale });
  container.replaceChildren();
  // The variables pdf.js's layer sizes itself and its text by.
  container.style.setProperty("--total-scale-factor", String(scale));
  container.style.setProperty("--scale-round-x", "1px");
  container.style.setProperty("--scale-round-y", "1px");
  let cancelled = false;
  let layer: { cancel: () => void } | null = null;
  const done = (async () => {
    const [{ TextLayer }, content] = await Promise.all([
      import("pdfjs-dist"),
      page.getTextContent({ includeMarkedContent: false }),
    ]);
    if (cancelled) return;
    const text = new TextLayer({ textContentSource: content, container, viewport });
    layer = text;
    await text.render();
    for (const named of container.querySelectorAll("[id]")) named.removeAttribute("id");
  })();
  return {
    done,
    cancel: () => {
      cancelled = true;
      layer?.cancel();
    },
  };
}
