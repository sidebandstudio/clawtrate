// A PDF's pages in the Work pane (work-pane.md, section 13): drawn on this
// device, one under another at the pane's width, with "Page 1 of 4" over each.
// Choosing a page opens it large. Only the pages near the view are drawn; a
// page scrolled far away gives its pixels back, so a long PDF holds a few
// pages' worth of drawing, not all of them. Nothing here is kept in the app's
// state: the open file and its drawings live while the pages are shown.

import { MAX_PDF_PAGES } from "@clawtrate/core";
import { useEffect, useRef, useState, type RefObject } from "react";
import { PictureViewer } from "../PictureViewer.tsx";
import { ARTIFACT_WORDS } from "./artifact.ts";
import { drawPage, openPdf, type PdfFile } from "./pdf.ts";

/** How far beyond the view a page is drawn ahead, and kept once drawn. */
const NEAR = "1200px 0px";

/** The nearest ancestor that scrolls, or null for the window. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (overflowY === "auto" || overflowY === "scroll") return at;
  }
  return null;
}

export function PdfPages({
  data,
  name,
  onFail,
  open = openPdf,
}: {
  data: Uint8Array;
  name: string;
  /** pdf.js couldn't read the file: the pane says there's no preview, with Download. */
  onFail: () => void;
  open?: (bytes: Uint8Array, signal: AbortSignal) => Promise<PdfFile>;
}) {
  const [file, setFile] = useState<PdfFile | null>(null);
  const failRef = useRef(onFail);
  useEffect(() => {
    failRef.current = onFail;
  }, [onFail]);
  useEffect(() => {
    let live = true;
    let opened: PdfFile | null = null;
    // Closing or changing the file ends its reader at once, while it is still parsing too.
    const ending = new AbortController();
    open(data, ending.signal).then(
      (pdf) => {
        if (!live) return pdf.close();
        opened = pdf;
        setFile(pdf);
      },
      () => {
        if (live) failRef.current();
      },
    );
    return () => {
      live = false;
      ending.abort();
      opened?.close();
    };
  }, [data, open]);

  // The pane's width, so a page is drawn sharp at it, and again when it changes.
  const listRef = useRef<HTMLOListElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => setWidth(Math.round(list.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [file]);

  if (!file)
    return (
      <div className="files-loading" aria-hidden="true">
        <div className="skeleton-row pdf-skeleton" />
      </div>
    );
  return <PdfPageList file={file} name={name} width={width} listRef={listRef} />;
}

/**
 * The pages, at most `MAX_PDF_PAGES` of them, whatever the file says it has: past that, one
 * sentence above them says how many of how many are shown.
 */
export function PdfPageList({
  file,
  name,
  width,
  listRef,
}: {
  file: PdfFile;
  name: string;
  width: number;
  listRef?: RefObject<HTMLOListElement | null>;
}) {
  const total = Math.max(0, Math.floor(file.pages));
  const shown = Math.min(total, MAX_PDF_PAGES);
  return (
    <>
      {total > shown && (
        <p className="reader-why artifact-cut" data-testid="artifact-cut">
          {ARTIFACT_WORDS.pagesCut(total)}
        </p>
      )}
      <ol className="pdf-pages" ref={listRef} aria-label={`${name}, ${total} pages`}>
        {Array.from({ length: shown }, (_, index) => (
          <PdfPage
            key={index}
            file={file}
            number={index + 1}
            total={total}
            name={name}
            width={width}
          />
        ))}
      </ol>
    </>
  );
}

function PdfPage({
  file,
  number,
  total,
  name,
  width,
}: {
  file: PdfFile;
  number: number;
  total: number;
  name: string;
  width: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const itemRef = useRef<HTMLLIElement>(null);
  const [near, setNear] = useState(false);
  // The width the page was last drawn at: it is drawn while near the view at the pane's width.
  const [drawnAt, setDrawnAt] = useState<number | null>(null);
  const [large, setLarge] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const label = `Page ${number} of ${total}`;

  useEffect(() => {
    const item = itemRef.current;
    if (!item) return;
    // Measured against the pane's own scrolling area: the window's margin doesn't reach past
    // what the pane clips, so pages just below its view would wait until scrolled to.
    const observer = new IntersectionObserver(
      ([entry]) => setNear(entry?.isIntersecting ?? false),
      { root: scrollerOf(item), rootMargin: NEAR },
    );
    observer.observe(item);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width === 0) return;
    if (!near) {
      // Far from the view: its pixels go; its box keeps its shape.
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    let live = true;
    let drawing: ReturnType<typeof drawPage> | null = null;
    void file
      .page(number)
      .then((page) => {
        if (!live) return;
        drawing = drawPage(page, canvas, width);
        return drawing.done;
      })
      .then(() => {
        if (live) setDrawnAt(width);
      })
      .catch(() => {});
    return () => {
      live = false;
      // A drawing still under way ends, so the next one (a new width) can use the canvas.
      drawing?.cancel();
    };
  }, [file, number, near, width]);

  const openLarge = async () => {
    const canvas = document.createElement("canvas");
    try {
      const page = await file.page(number);
      const fit = Math.min(window.innerWidth, 1600);
      await drawPage(page, canvas, fit).done;
      setLarge(canvas.toDataURL("image/png"));
    } catch {
      // A page that can't be drawn larger stays as it is in the pane.
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  };

  return (
    <li className="pdf-page" ref={itemRef} data-drawn={(near && drawnAt === width) || undefined}>
      <p className="pdf-page-label">{label}</p>
      <button
        type="button"
        className="pdf-page-open"
        ref={button}
        aria-haspopup="dialog"
        aria-label={`${label}. Open larger`}
        title="Open larger"
        onClick={() => void openLarge()}
      >
        <canvas ref={canvasRef} className="pdf-canvas" />
      </button>
      {large && (
        <PictureViewer
          url={large}
          alt={`${name}, ${label.toLowerCase()}`}
          onClose={() => {
            setLarge(null);
            button.current?.focus();
          }}
        />
      )}
    </li>
  );
}
