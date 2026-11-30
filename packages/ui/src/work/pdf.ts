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
} as const;

/** An open PDF: how many pages, one page, and closing it, which ends its worker. */
export type PdfFile = {
  pages: number;
  page: (number: number) => Promise<PDFPageProxy>;
  close: () => void;
};

type PdfJs = typeof PdfJsModule;

/**
 * Open a PDF from its bytes with `PDF_OPTIONS`, in `worker` when one is given (the app's), or in
 * pdf.js's own stand-in where there is none (a test under Node). The bytes are copied: pdf.js
 * takes the buffer it is given.
 */
export async function loadPdf(
  pdfjs: PdfJs,
  bytes: Uint8Array,
  worker: Worker | null,
): Promise<{ doc: PDFDocumentProxy; close: () => void }> {
  const port = worker ? pdfjs.PDFWorker.create({ port: worker }) : null;
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...(port ? { worker: port } : {}),
    ...PDF_OPTIONS,
  });
  const close = () => {
    void task.destroy().catch(() => {});
    port?.destroy();
    worker?.terminate();
  };
  try {
    return { doc: await task.promise, close };
  } catch (error) {
    close();
    throw error;
  }
}

/**
 * Open a PDF in a worker of its own, from the app's bundled copy of pdf.js. A worker that can't
 * start fails the open (the pane then says there's no preview, with Download), never a wait.
 */
export async function openPdf(bytes: Uint8Array): Promise<PdfFile> {
  const pdfjs = await import("pdfjs-dist");
  const worker = new Worker(workerUrl, { type: "module", name: "pdf" });
  const broken = new Promise<never>((_, reject) =>
    worker.addEventListener("error", () => reject(new Error("The PDF reader couldn't start.")), {
      once: true,
    }),
  );
  const opening = loadPdf(pdfjs, bytes, worker);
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
 * Draw one page into a canvas `width` CSS pixels wide, sharp on this screen. `cancel` stops a
 * drawing still under way, so a newer one may use the same canvas.
 */
export function drawPage(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  width: number,
): { done: Promise<void>; cancel: () => void } {
  const base = page.getViewport({ scale: 1 });
  const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
  const viewport = page.getViewport({ scale: (width / base.width) * ratio });
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  canvas.style.aspectRatio = `${base.width} / ${base.height}`;
  const task = page.render({ canvas, viewport, annotationMode: 0 });
  return { done: task.promise, cancel: () => task.cancel() };
}
