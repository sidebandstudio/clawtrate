// A PDF in the Work pane (work-pane.md, section 13; #1370): a viewer that fills the pane's height,
// with one bar (the page you are on, which can be typed into, and the zoom) over one continuous
// scroll of the pages. Each page is drawn on this device at the width it is shown, times the
// screen's pixel ratio, within the canvas bounds, and drawn again when the width or the zoom
// changes. Only the pages near the view are drawn; a page far away gives its pixels back and
// keeps its box. Nothing here is kept in the app's state.

import { MAX_PDF_PAGES } from "@clawtrate/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { MinusIcon, PlusIcon } from "../icons.tsx";
import { ARTIFACT_WORDS } from "./artifact.ts";
import { drawPage, openPdf, type PdfFile } from "./pdf.ts";
import {
  fitScale,
  PAGE_GAP,
  pageAt,
  pageFromInput,
  pageLayout,
  pagesNear,
  pageTop,
  scaleOf,
  zoomIn,
  zoomKey,
  zoomOut,
  zoomWords,
  type Layout,
  type PageSize,
  type Zoom,
} from "./pdf-view.ts";

/** A page's size before its own is known: US Letter, in points. */
const PLACEHOLDER: PageSize = { width: 612, height: 792 };
/** How long a width or a zoom must hold before the pages are drawn again at it. */
const SETTLE_MS = 120;
/** The viewer is never shorter than this, in CSS pixels, however little room the pane has. */
const SHORTEST = 320;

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
  const [sizes, setSizes] = useState<PageSize[] | null>(null);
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
        // Every shown page's own size, so the scroll is laid out before any page is drawn.
        const shown = Math.min(Math.max(0, Math.floor(pdf.pages)), MAX_PDF_PAGES);
        void Promise.all(
          Array.from({ length: shown }, (_, index) =>
            pdf.page(index + 1).then(
              (page) => {
                const { width, height } = page.getViewport({ scale: 1 });
                return width > 0 && height > 0 ? { width, height } : PLACEHOLDER;
              },
              () => PLACEHOLDER,
            ),
          ),
        ).then((all) => {
          if (live) setSizes(all);
        });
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

  if (!file || !sizes)
    return (
      <div className="files-loading" aria-hidden="true">
        <div className="skeleton-row pdf-skeleton" />
      </div>
    );
  return <PdfPageList file={file} name={name} sizes={sizes} />;
}

/** The viewer's height: all that is left of the pane below it, at least `SHORTEST`. */
function useFillHeight(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const element = ref.current;
    const outer = element ? scrollerOf(element) : null;
    if (!element || !outer) return;
    const fit = () => {
      const box = outer.getBoundingClientRect();
      const bottom = parseFloat(getComputedStyle(outer).paddingBottom) || 0;
      const above = element.getBoundingClientRect().top - box.top + outer.scrollTop;
      element.style.height = `${Math.max(SHORTEST, Math.floor(box.height - bottom - above))}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(outer);
    if (element.parentElement) observer.observe(element.parentElement);
    return () => observer.disconnect();
  }, [ref]);
}

/**
 * The viewer: at most `MAX_PDF_PAGES` pages, whatever the file says it has (past that, one
 * sentence says how many of how many are shown), laid out from their own sizes.
 */
export function PdfPageList({
  file,
  name,
  sizes,
}: {
  file: PdfFile;
  name: string;
  /** Each shown page's size in points; a page whose size isn't known yet is laid out as Letter. */
  sizes?: readonly PageSize[];
}) {
  const total = Math.max(0, Math.floor(file.pages));
  const shown = Math.min(total, MAX_PDF_PAGES);
  const pages = useMemo(
    () => Array.from({ length: shown }, (_, index) => sizes?.[index] ?? PLACEHOLDER),
    [shown, sizes],
  );
  const viewerRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  useFillHeight(viewerRef);

  // What the scroll shows: where it is, and how much room the pages have.
  const [view, setView] = useState({ top: 0, height: 0, width: 0 });
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const measure = () =>
      setView((now) => {
        const next = {
          top: scroller.scrollTop,
          height: scroller.clientHeight,
          width: scroller.clientWidth,
        };
        return now.top === next.top && now.height === next.height && now.width === next.width
          ? now
          : next;
      });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  const [zoom, setZoom] = useState<Zoom>("fit");
  const fit = fitScale(pages, view.width - 2 * PAGE_GAP);
  const scale = scaleOf(zoom, fit);
  const layout = useMemo(() => pageLayout(pages, scale), [pages, scale]);
  // The pages are drawn again at a new width or zoom once it has held a moment, not every frame.
  // The first width measured is drawn at once.
  const [drawn, setDrawn] = useState({ layout, measured: view.width > 0 });
  useEffect(() => {
    if (drawn.layout === layout || view.width === 0) return;
    const timer = setTimeout(
      () => setDrawn({ layout, measured: true }),
      drawn.measured ? SETTLE_MS : 0,
    );
    return () => clearTimeout(timer);
  }, [layout, drawn, view.width]);

  // A new zoom or width keeps the place being read: the same page, the same share of it.
  const anchor = useRef<{ layout: Layout; page: number; share: number } | null>(null);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const was = anchor.current;
    anchor.current = { layout, ...placeIn(layout, scroller) };
    if (!scroller || !was || was.layout === layout) return;
    const top = layout.tops[was.page] ?? 0;
    scroller.scrollTop = top - PAGE_GAP + was.share * ((layout.heights[was.page] ?? 0) + PAGE_GAP);
    anchor.current = { layout, ...placeIn(layout, scroller) };
  }, [layout]);

  const frame = useRef(0);
  const onScroll = () => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const scroller = scrollerRef.current;
      if (!scroller) return;
      anchor.current = { layout, ...placeIn(layout, scroller) };
      setView((now) =>
        now.top === scroller.scrollTop ? now : { ...now, top: scroller.scrollTop },
      );
    });
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const current = pageAt(layout, view.top, view.height);
  const near =
    view.height > 0 && drawn.measured ? pagesNear(drawn.layout, view.top, view.height) : null;

  const go = useCallback(
    (index: number) => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      scroller.scrollTop = pageTop(layout, Math.max(0, Math.min(shown - 1, index)));
    },
    [layout, shown],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const key = zoomKey(event);
    if (key) {
      event.preventDefault();
      if (key === "fit") setZoom("fit");
      else setZoom((key === "in" ? zoomIn(scale) : zoomOut(scale)) ?? scale);
      return;
    }
    // Page by page, and to the ends, from the pages themselves (the page box types its own).
    if (event.target !== scrollerRef.current || event.altKey || event.metaKey || event.ctrlKey)
      return;
    const to =
      event.key === "PageDown"
        ? current + 1
        : event.key === "PageUp"
          ? current - (view.top > pageTop(layout, current) + 1 ? 0 : 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? shown - 1
              : null;
    if (to === null) return;
    event.preventDefault();
    go(to);
  };

  return (
    <>
      {total > shown && (
        <p className="reader-why artifact-cut" data-testid="artifact-cut">
          {ARTIFACT_WORDS.pagesCut(total)}
        </p>
      )}
      <div className="pdf-viewer" ref={viewerRef} onKeyDown={onKeyDown} data-testid="pdf-viewer">
        <PdfBar
          current={current}
          shown={shown}
          zoom={zoom}
          scale={scale}
          onGo={go}
          onZoom={setZoom}
        />
        <div
          className="pdf-scroll"
          ref={scrollerRef}
          tabIndex={0}
          aria-label={`${name}, ${total} pages`}
          onScroll={onScroll}
          data-testid="pdf-scroll"
        >
          <ol className="pdf-pages" style={{ minWidth: layout.width }}>
            {pages.map((_, index) => (
              <PdfPage
                key={index}
                file={file}
                number={index + 1}
                total={total}
                width={layout.widths[index]!}
                height={layout.heights[index]!}
                drawWidth={drawn.layout.widths[index] ?? 0}
                draw={near !== null && index >= near.from && index <= near.to}
              />
            ))}
          </ol>
        </div>
      </div>
    </>
  );
}

/** Where the scroll is: the page under it and how far into that page, as a share of it. */
function placeIn(layout: Layout, scroller: HTMLElement | null): { page: number; share: number } {
  if (!scroller) return { page: 0, share: 0 };
  const page = pageAt(layout, scroller.scrollTop, scroller.clientHeight);
  const from = (layout.tops[page] ?? 0) - PAGE_GAP;
  const span = (layout.heights[page] ?? 1) + PAGE_GAP;
  return { page, share: Math.max(0, Math.min(1, (scroller.scrollTop - from) / span)) };
}

/** The viewer's bar: the page you are on, which can be typed into, and the zoom. */
function PdfBar({
  current,
  shown,
  zoom,
  scale,
  onGo,
  onZoom,
}: {
  current: number;
  shown: number;
  zoom: Zoom;
  scale: number;
  onGo: (index: number) => void;
  onZoom: (zoom: Zoom) => void;
}) {
  // What is being typed; the page shown otherwise.
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const page = draft === null ? null : pageFromInput(draft, shown);
    setDraft(null);
    if (page !== null) onGo(page - 1);
  };
  const out = zoomOut(scale);
  const into = zoomIn(scale);
  const words = zoomWords(zoom, scale);
  return (
    <div className="pdf-bar" role="toolbar" aria-label="Pages and zoom">
      <label className="pdf-where">
        <span className="visually-hidden">Page</span>
        <input
          className="pdf-page-input"
          type="text"
          inputMode="numeric"
          value={draft ?? String(current + 1)}
          size={Math.max(1, String(shown).length)}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            } else if (event.key === "Escape" && draft !== null) {
              event.preventDefault();
              event.stopPropagation();
              setDraft(null);
            }
          }}
          data-testid="pdf-page-input"
        />
        <span className="pdf-of" aria-hidden="true">
          of {shown}
        </span>
        <span className="visually-hidden">of {shown}</span>
      </label>
      <div className="pdf-zoom">
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Zoom out"
          title="Zoom out (⌘−)"
          disabled={out === null}
          onClick={() => out !== null && onZoom(out)}
        >
          <MinusIcon />
        </button>
        <button
          type="button"
          className="pdf-zoom-level"
          aria-label={`Zoom ${words}. Fit width`}
          title="Fit width (⌘0)"
          aria-pressed={zoom === "fit"}
          onClick={() => onZoom("fit")}
          data-testid="pdf-zoom-level"
        >
          {words}
        </button>
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Zoom in"
          title="Zoom in (⌘+)"
          disabled={into === null}
          onClick={() => into !== null && onZoom(into)}
        >
          <PlusIcon />
        </button>
      </div>
    </div>
  );
}

function PdfPage({
  file,
  number,
  total,
  width,
  height,
  drawWidth,
  draw,
}: {
  file: PdfFile;
  number: number;
  total: number;
  /** Its box, in CSS pixels, at the zoom shown now. */
  width: number;
  height: number;
  /** The width it is drawn at: the zoom it settled on. */
  drawWidth: number;
  /** Near the view: drawn. Far from it: its pixels go and its box stays. */
  draw: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [drawnAt, setDrawnAt] = useState<number | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || drawWidth === 0) return;
    if (!draw) {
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
        drawing = drawPage(page, canvas, drawWidth);
        return drawing.done;
      })
      .then(() => {
        if (live) setDrawnAt(drawWidth);
      })
      .catch(() => {});
    return () => {
      live = false;
      // A drawing still under way ends, so the next one (a new width) can use the canvas.
      drawing?.cancel();
    };
  }, [file, number, draw, drawWidth]);

  return (
    <li
      className="pdf-page"
      style={{ width, height }}
      aria-label={`Page ${number} of ${total}`}
      data-drawn={(draw && drawnAt === drawWidth) || undefined}
    >
      <canvas ref={canvasRef} className="pdf-canvas" aria-hidden="true" />
    </li>
  );
}
