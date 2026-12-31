// A PDF a bot handed over, drawn on this device (#1370) with pdf.js
// (`pdfjs-dist` 6.5.438, Apache-2.0), which ships inside the app: its parser
// runs in a worker made from the app's own copy, and nothing is fetched. No
// character maps, standard fonts, colour profiles or image decoders are given
// an address, so none is loaded: a PDF that needs one draws without it. Its
// scripts never run (pdf.js runs them only for a viewer that turns scripting
// on). The default AnnotationMode.ENABLE paints visible appearances, including
// form fields, into the canvas. No annotation layer, links, controls or XFA
// are created. pdf.js 6 has no path that evaluates a string as code, and
// the app's content policy (no 'unsafe-eval') would refuse one.

import {
  MAX_CANVAS_PIXELS,
  MAX_CANVAS_SIDE,
  MAX_PDF_IMAGE_PIXELS,
  MAX_PDF_TEXT_CHARS,
  MAX_PDF_TEXT_ITEMS,
} from "@clawtrate/core";
import type * as PdfJsModule from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { textScaleFactor } from "./pdf-view.ts";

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
  hasForm?: boolean;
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
    // A field without a saved appearance can stay blank. Don't read every field to warn about it.
    const hasForm = await doc.getMetadata().then(
      ({ info }) =>
        ("IsAcroFormPresent" in info && info.IsAcroFormPresent === true) ||
        ("IsXFAPresent" in info && info.IsXFAPresent === true),
      () => true,
    );
    return { pages: doc.numPages, hasForm, page: (number) => doc.getPage(number), close };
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
  /** Fewer pixels than the canvas bound, when the viewer's budget gives this page less. */
  maxPixels: number = MAX_CANVAS_PIXELS,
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
    Math.sqrt(Math.min(MAX_CANVAS_PIXELS, Math.max(1, maxPixels)) / (w * h)),
  );
  scale *= shrink;
  return {
    width: Math.max(1, Math.floor(base.width * scale)),
    height: Math.max(1, Math.floor(base.height * scale)),
    scale,
  };
}

/** The screen's own pixel ratio, so a page is as sharp as the screen; the canvas bounds still hold. */
export const screenRatio = (): number => Math.min(Math.max(globalThis.devicePixelRatio || 1, 1), 4);

/**
 * Draw one page into a canvas `width` CSS pixels wide, at the screen's pixel ratio within the
 * canvas bounds. `cancel` stops a drawing still under way, so a newer one may use the same canvas.
 */
export function drawPage(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  width: number,
  maxPixels: number = MAX_CANVAS_PIXELS,
): { done: Promise<void>; cancel: () => void } {
  const base = page.getViewport({ scale: 1 });
  const size = canvasSize(base, width, screenRatio(), maxPixels);
  if (!size) return { done: Promise.reject(new Error("This page has no size.")), cancel: () => {} };
  const viewport = page.getViewport({ scale: size.scale });
  canvas.width = size.width;
  canvas.height = size.height;
  canvas.style.aspectRatio = `${base.width} / ${base.height}`;
  const task = page.render({ canvas, viewport });
  return { done: task.promise, cancel: () => task.cancel() };
}

type TextItem = { str?: string; hasEOL?: boolean };

/** A page's text as copying gives it, in characters: its pieces and a line break at each line end. */
export function copiedChars(items: readonly TextItem[]): number {
  let chars = 0;
  for (const item of items) chars += (item.str?.length ?? 0) + (item.hasEOL ? 1 : 0);
  return chars;
}

/** What reading a page's text gave: its items and styles as pdf.js's layer takes them, and
 * whether it was cut at `MAX_PDF_TEXT_ITEMS` or `MAX_PDF_TEXT_CHARS`. */
export type PageText = {
  content: { items: unknown[]; styles: Record<string, unknown>; lang: string | null };
  cut: boolean;
};

/** The part of pdf.js's page this reads text through: a stream, so it can stop and be cancelled. */
type TextSource = {
  streamTextContent: (options: { includeMarkedContent: boolean }) => ReadableStream<{
    items: Array<{ str?: string }>;
    styles: Record<string, unknown>;
    lang?: string | null;
  }>;
};

/**
 * A page's text, read as a stream with no marked content, and stopped at `MAX_PDF_TEXT_ITEMS`
 * items or `MAX_PDF_TEXT_CHARS` characters: past either the stream is cancelled and the text is
 * cut. `cancel` stops it at once, a page scrolled away included.
 */
export function readText(
  page: TextSource,
  limits = { items: MAX_PDF_TEXT_ITEMS, chars: MAX_PDF_TEXT_CHARS },
): { done: Promise<PageText>; cancel: () => void } {
  const reader = page.streamTextContent({ includeMarkedContent: false }).getReader();
  let cancelled = false;
  const done = (async (): Promise<PageText> => {
    const items: unknown[] = [];
    const styles: Record<string, unknown> = {};
    let lang: string | null = null;
    let chars = 0;
    for (;;) {
      const { value, done: ended } = await reader.read();
      if (cancelled) throw new Error(CLOSED);
      if (ended) return { content: { items, styles, lang }, cut: false };
      lang ??= value.lang ?? null;
      Object.assign(styles, value.styles);
      for (const item of value.items) {
        chars += item.str?.length ?? 0;
        if (items.length >= limits.items || chars > limits.chars) {
          // pdf.js sends a stream's cancel to its worker only with an Error as the reason.
          void reader.cancel(new Error("PDF text past its limit")).catch(() => {});
          return { content: { items, styles, lang }, cut: true };
        }
        items.push(item);
      }
    }
  })();
  return {
    done,
    cancel: () => {
      cancelled = true;
      void reader.cancel(new Error(CLOSED)).catch(() => {});
    },
  };
}

/**
 * Let a page go when it is scrolled away: its drawing and text tasks are cancelled, and once they
 * have stopped pdf.js is told to free what it keeps for the page (its operator list and decoded
 * pictures, `cleanup`). Resolves with whether it could.
 */
export async function releasePage(
  page: { cleanup: () => boolean },
  tasks: Array<{ done: Promise<unknown>; cancel: () => void } | null>,
  /** Asked right before `cleanup`: false once the page came back to be drawn again meanwhile. */
  stillGone: () => boolean = () => true,
): Promise<boolean> {
  for (const task of tasks) task?.cancel();
  await Promise.allSettled(tasks.map((task) => task?.done));
  if (!stillGone()) return false;
  return page.cleanup();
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
): { done: Promise<{ cut: boolean; chars: number }>; cancel: () => void } {
  let cancelled = false;
  let layer: { cancel: () => void } | null = null;
  let reading: ReturnType<typeof readText> | undefined;
  // A damaged page can fail even when opening its text stream. Reject only
  // this page's text task, including when it starts on a later animation frame.
  const done = (async () => {
    const base = page.getViewport({ scale: 1 });
    if (!(base.width > 0)) return { cut: false, chars: 0 };
    const scale = width / base.width;
    const viewport = page.getViewport({ scale });
    container.replaceChildren();
    // pdf.js measures the next string after appending each span. Build off the
    // page so none of those measurements force the preceding spans to lay out.
    const layerBox = container.ownerDocument.createElement("div");
    layerBox.style.setProperty(
      "--total-scale-factor",
      String(textScaleFactor(viewport.scale, viewport.userUnit)),
    );
    layerBox.style.setProperty("--scale-round-x", "1px");
    layerBox.style.setProperty("--scale-round-y", "1px");
    reading = readText(page as unknown as TextSource);
    const [{ TextLayer }, text] = await Promise.all([import("pdfjs-dist"), reading.done]);
    if (cancelled) throw new Error(CLOSED);
    const written = new TextLayer({
      textContentSource: text.content as never,
      container: layerBox,
      viewport,
    });
    layer = written;
    await written.render();
    if (cancelled) throw new Error(CLOSED);
    for (const named of layerBox.querySelectorAll("[id]")) named.removeAttribute("id");
    // Keep the viewer's live zoom transform. Only the text layer's dimensions,
    // rotation and font variables come from pdf.js.
    for (const property of layerBox.style)
      container.style.setProperty(property, layerBox.style.getPropertyValue(property));
    container.dataset.mainRotation = String(viewport.rotation);
    const contents = container.ownerDocument.createRange();
    contents.selectNodeContents(layerBox);
    container.replaceChildren(contents.extractContents());
    // Its characters, for the text a selection may hold across pages.
    return { cut: text.cut, chars: copiedChars(text.content.items as TextItem[]) };
  })();
  return {
    done,
    cancel: () => {
      cancelled = true;
      reading?.cancel();
      layer?.cancel();
    },
  };
}
