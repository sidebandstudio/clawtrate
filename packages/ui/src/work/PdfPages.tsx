// A PDF in the Work pane (work-pane.md, section 13; #1370): a viewer that fills the pane's height,
// one continuous scroll of the pages, with the page you are on in a small pill that can be typed
// into. The zoom is the reader's (its group sits in the head); a pinch on a trackpad zooms around
// the pointer. Each page is drawn on this device at the width it is shown, times the screen's
// pixel ratio, within the canvas bounds, and drawn again once a new width or zoom settles. Only
// the pages near the view are drawn, with their text over them so it can be selected; a page far
// away gives its pixels and its text back and keeps its box. Nothing here is kept in the app's state.

import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { MinusIcon, PlusIcon } from "../icons.tsx";
import { shortcutKeys } from "../shortcut-keys.ts";
import { PdfFind } from "./PdfFind.tsx";
import { PdfStrip } from "./PdfStrip.tsx";
import type { PdfFindControl } from "./ReaderFind.tsx";
import { ARTIFACT_WORDS } from "./artifact.ts";
import { keepPage, keptPage, type PlaceWhere, type Top } from "./read-places.ts";
import {
  allLayers,
  heldCopy,
  heldPages,
  pageOfEnd,
  readSelection,
  sameSelection,
  selectedPages,
  textGoes,
  type Selected,
} from "./pdf-selection.ts";
import type { PDFPageProxy } from "pdfjs-dist";
import {
  MAX_CANVAS_PIXELS,
  MAX_PDF_DRAWN_PIXELS,
  MAX_PDF_HELD_TEXT_CHARS,
  MAX_PDF_PAGES,
} from "@clawtrate/core";
import { drawPage, drawText, openPdf, releasePage, screenRatio, type PdfFile } from "./pdf.ts";
import {
  drawAfter,
  drawBudget,
  drawStart,
  FIT_WIDEST,
  fitScale,
  indicatorPlace,
  PANE_SPACING,
  READING_SPACING,
  askedNote,
  pageAsked,
  pageAt,
  pageLayout,
  pageWindow,
  pageTop,
  pinchScale,
  readyPageSizes,
  scaleOf,
  scrollKeeping,
  textLayerTransform,
  zoomAnchor,
  zoomIn,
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
/** While pages are flying past, paint the canvas first. A short pause lets
 * the selectable text catch up on just the pages the reader reached. */
const TEXT_SETTLE_MS = 72;
/**
 * The viewer is never shorter than this, in CSS pixels, however little room the pane has: low
 * enough that on a small phone (320 by 568), a line over the pages included, it takes only the
 * height it has and the bar under the pages stays in the window.
 */
const SHORTEST = 120;

/** The nearest ancestor that scrolls, or null for the window. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (overflowY === "auto" || overflowY === "scroll") return at;
  }
  return null;
}

/** The zoom, which the reader keeps: what it is, setting it, and the scale it draws at. */
export type PdfZoom = {
  zoom: Zoom;
  onZoom: (zoom: Zoom) => void;
  /** The scale the viewer draws at, for the head's words and the zoom's next steps. */
  onScale: (scale: number) => void;
  /** The place in the head the page indicator goes to when the head has room for it. */
  slot?: HTMLElement | null;
  /**
   * Where the file's place is kept, and for which content: the page it reopens at (F-634). `start`
   * is the page an answer named (#3880), from 1, while the file is still to open at it: then
   * `took`, or `none` when the file has no such page.
   */
  place?: {
    where: PlaceWhere;
    version: string;
    start?: { page: () => number | null; took: () => void; none: () => void };
  } | null;
  /** The reader's Find, whose bar the viewer draws over its pages. */
  find?: PdfFindControl | null;
  /**
   * The reading view (a file in the whole window): the page at its full width, the page count in
   * the bar as a button that opens the strip of pages, closed at first.
   */
  reading?: { stripOpen: boolean; onCount: () => void } | null;
  /** The page on screen, from 0, as it changes: the reading view's composer chip says it. */
  onPage?: (page: number) => void;
  /**
   * Where the viewer puts its page field, and with it the zoom: in the head when it is wide enough
   * (the head then holds both), else in the bar under the pages.
   */
  onPlace?: (place: "head" | "row") => void;
};

export function PdfPages({
  data,
  name,
  onFail,
  zoom,
  open = openPdf,
}: {
  data: Uint8Array;
  name: string;
  /** pdf.js couldn't open the file: the pane says the PDF can't be shown, with Save. */
  onFail: () => void;
  zoom?: PdfZoom;
  open?: (bytes: Uint8Array, signal: AbortSignal) => Promise<PdfFile>;
}) {
  const [file, setFile] = useState<PdfFile | null>(null);
  const [sizes, setSizes] = useState<PageSize[] | null>(null);
  const openingPage = useEffectEvent((shown: number) => {
    const place = zoom?.place;
    if (!place) return 0;
    const named = place.start?.page();
    if (named && named <= shown) return named - 1;
    const kept = keptPage(place.where, place.version);
    return kept && kept.at < shown ? kept.at : 0;
  });
  const failRef = useRef(onFail);
  useEffect(() => {
    failRef.current = onFail;
  }, [onFail]);
  useEffect(() => {
    let live = true;
    let opened: PdfFile | null = null;
    let frame = 0;
    // Closing or changing the file ends its reader at once, while it is still parsing too.
    const ending = new AbortController();
    open(data, ending.signal).then(
      (pdf) => {
        if (!live) return pdf.close();
        opened = pdf;
        setFile(pdf);
        // Lay out the first page without waiting for distant pages. Batch the sizes that
        // arrive together so a long document doesn't need a layout for every page.
        const shown = Math.min(Math.max(0, Math.floor(pdf.pages)), MAX_PDF_PAGES);
        const opening = openingPage(shown);
        const measured: PageSize[] = [];
        let ready = 0;
        const record = (index: number, size: PageSize) => {
          if (!live) return;
          measured[index] = size;
          if (frame || !measured[ready]) return;
          frame = requestAnimationFrame(() => {
            frame = 0;
            const next = readyPageSizes(measured, opening);
            if (!next) return;
            ready = next.length;
            setSizes(next);
          });
        };
        if (!shown) setSizes([]);
        for (let index = 0; index < shown; index++) {
          void pdf.page(index + 1).then(
            (page) => {
              const { width, height } = page.getViewport({ scale: 1 });
              record(index, width > 0 && height > 0 ? { width, height } : PLACEHOLDER);
            },
            () => record(index, PLACEHOLDER),
          );
        }
      },
      () => {
        if (live) failRef.current();
      },
    );
    return () => {
      live = false;
      cancelAnimationFrame(frame);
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
  return <PdfPageList file={file} name={name} sizes={sizes} {...(zoom ? { zoom } : {})} />;
}

/** The viewer's height: all that is left of the pane below it, at least `SHORTEST`. */
export function useFillHeight(ref: RefObject<HTMLElement | null>) {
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
    // The reader around it: a card opening in its head (the "i") moves the viewer down without
    // changing either of the others, and the viewer must still end where the pane does.
    const reader = element.closest(".reader");
    if (reader) observer.observe(reader);
    for (const before of reader?.children ?? [])
      if (before !== element.parentElement && !before.contains(element)) observer.observe(before);
    return () => observer.disconnect();
  }, [ref]);
}

/** A zoom of its own, for a list drawn with no reader to keep one (a test drawing it alone). */
const OWN_ZOOM: PdfZoom = { zoom: "fit", onZoom: () => {}, onScale: () => {} };

/**
 * The viewer: at most `MAX_PDF_PAGES` pages, whatever the file says it has (past that, one
 * sentence says how many of how many are shown), laid out from their own sizes.
 */
export function PdfPageList({
  file,
  name,
  sizes,
  zoom: {
    zoom,
    onZoom,
    onScale,
    slot = null,
    place = null,
    find = null,
    reading = null,
    onPage,
    onPlace,
  } = OWN_ZOOM,
}: {
  file: PdfFile;
  name: string;
  /** A page awaiting its own size takes the first page's space. */
  sizes?: readonly PageSize[];
  zoom?: PdfZoom;
}) {
  const total = Math.max(0, Math.floor(file.pages));
  const shown = Math.min(total, MAX_PDF_PAGES);
  const pages = useMemo(
    () => Array.from({ length: shown }, (_, index) => sizes?.[index] ?? sizes?.[0] ?? PLACEHOLDER),
    [shown, sizes],
  );
  const viewerRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  useFillHeight(viewerRef);
  // Dimensions determine the layout. The precise offsets live in keptScroll.
  const [view, setView] = useState({ height: 0, width: 0 });
  /** Where the last jump to a page left the scroll: a scroll event there is the jump's own. */
  const jumped = useRef<number | null>(null);
  /** The page asked for by number, while that holds: known at once, before it is drawn. */
  const askedNow = useRef<number | null>(null);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const measure = () => {
      const { clientHeight: height, clientWidth: width } = scroller;
      // A taller viewer can move the scroll back from its end. Nobody scrolled: a page asked for
      // by number still holds.
      if (askedNow.current !== null) jumped.current = scroller.scrollTop;
      setView((now) => (now.height === height && now.width === width ? now : { height, width }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  // In the reading view the page opens at its full width, 32 px from each side, 16 px apart.
  const spacing = reading ? READING_SPACING : PANE_SPACING;
  const widest = reading ? Infinity : FIT_WIDEST;
  const fit = useMemo(
    () => fitScale(pages, view.width - 2 * spacing.side, widest),
    [pages, view.width, spacing.side, widest],
  );
  const scale = scaleOf(zoom, fit);
  useEffect(() => onScale(scale), [scale, onScale]);
  const layout = useMemo(() => pageLayout(pages, scale, spacing), [pages, scale, spacing]);
  // The pages are drawn again at a new width or zoom once it has held a moment; the first width
  // measured is drawn at once.
  const [drawn, setDrawn] = useState({ layout, measured: view.width > 0 });
  useEffect(() => {
    const wait = drawAfter(drawn, layout, view.width, SETTLE_MS);
    if (wait === null) return;
    const timer = setTimeout(() => setDrawn({ layout, measured: true }), wait);
    return () => clearTimeout(timer);
  }, [layout, drawn, view.width]);

  // A new zoom or width keeps the place being read: the point under the pointer for a pinch,
  // otherwise the top of the view, across its middle.
  const keptScroll = useRef<{ layout: Layout; left: number; top: number }>({
    layout,
    left: 0,
    top: 0,
  });
  // A jump or saved offset may need more room than the pages measured so far provide.
  const pendingJump = useRef<Top | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const was = keptScroll.current;
    if (scroller && (was.layout !== layout || pendingJump.current)) {
      const at = zoomAnchor(pointer.current, scroller.clientWidth);
      const next = scrollKeeping(was.layout, layout, scroller.clientWidth, was, at);
      scroller.scrollLeft = next.left;
      const target = pendingJump.current;
      if (target) {
        pendingJump.current = scrollToPage(scroller, layout, target, sizes?.length ?? 0, zoom);
      } else scroller.scrollTop = next.top;
      // A zoom isn't the person scrolling on: a page asked for by number still holds.
      if (target || askedNow.current !== null) jumped.current = scroller.scrollTop;
    }
    pointer.current = null;
    keptScroll.current = {
      layout,
      left: scroller?.scrollLeft ?? 0,
      top: scroller?.scrollTop ?? 0,
    };
  }, [layout, sizes, view.height, zoom]);

  // Reopened, a PDF is at the page it was read at, once its pages are laid out at their width.
  // A page asked for by number stays the one shown until the person scrolls on: two short pages
  // that both fit can't scroll the second one up to where it would count.
  const [asked, setAsked] = useState<number | null>(null);
  const restored = useRef(false);
  const placeRef = useRef(place);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (restored.current || !scroller || view.width === 0 || !sizes) return;
    restored.current = true;
    // Opened at the page an answer named, when the file has it; else where it was read last. A
    // page past the pages shown that the file has is passed by: the viewer says only some show.
    const start = placeRef.current?.start;
    const named = start?.page() ?? null;
    start?.took();
    if (named !== null && named > total) start?.none();
    const opened = named !== null && named <= shown ? { at: named - 1, within: 0 } : null;
    const at = placeRef.current;
    // The page opened at is the place kept from now on, as a page asked for by number is.
    if (opened && at) keepPage(at.where, at.version, opened);
    const kept = opened ?? (at && keptPage(at.where, at.version));
    if (!kept || kept.at >= shown) return;
    pendingJump.current = scrollToPage(scroller, layout, kept, sizes.length, zoom);
    keptScroll.current = { layout, left: scroller.scrollLeft, top: scroller.scrollTop };
    // A page the scroll can't bring up to the top (two short pages that both fit) is still the
    // one shown, as when it was asked for by number.
    const offPage = pageShare(layout, scroller.scrollTop).at !== kept.at;
    if (pendingJump.current || offPage) jumped.current = scroller.scrollTop;
    if (offPage) {
      askedNow.current = kept.at;
      queueMicrotask(() => setAsked(kept.at));
    }
  }, [layout, view.width, sizes, shown, total, zoom]);

  // Use the boxes on screen even during a zoom. Their canvases may still be
  // drawn at the previous width, whose offsets can be many pages away.
  const [windowPages, setWindowPages] = useState(() => pageWindow(layout, 0, 0, false));
  const measurePages = useCallback(
    (scroller: HTMLElement) => {
      const top = scroller.scrollTop;
      const end = atEnd(scroller);
      setWindowPages((now) => pageWindow(layout, top, view.height, end, now));
    },
    [layout, view.height],
  );
  useLayoutEffect(() => {
    if (scrollerRef.current) measurePages(scrollerRef.current);
  }, [measurePages]);
  const textAfter = useRef(0);
  const scrolled = useEffectEvent((scroller: HTMLElement) => {
    const top = scroller.scrollTop;
    // A trackpad fling slows down over many frames. Keep the text out of
    // that tail, but let a deliberate slow scroll or a jump read it at once.
    const now = performance.now();
    const threshold = view.height / (now < textAfter.current ? 64 : 16);
    if (jumped.current === top) textAfter.current = 0;
    else if (Math.abs(top - keptScroll.current.top) > threshold)
      textAfter.current = now + TEXT_SETTLE_MS;
    keptScroll.current = { layout, left: scroller.scrollLeft, top };
    measurePages(scroller);
    // A jump's own scroll keeps the page asked for. Keep the exact place
    // again once the reader scrolls, even by a fraction of the same page.
    if (jumped.current === top) return;
    const at = placeRef.current;
    if (at && restored.current) keepPage(at.where, at.version, pageShare(layout, top));
    if (jumped.current !== null) {
      jumped.current = null;
      pendingJump.current = null;
      askedNow.current = null;
      setAsked(null);
    }
  });
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    let frame = 0;
    const onScroll = () => {
      // Take a real scroll before a size arriving on the next frame can undo it.
      if (pendingJump.current && jumped.current !== scroller.scrollTop) {
        scrolled(scroller);
        return;
      }
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        scrolled(scroller);
      });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);

  // A pinch on a trackpad comes as a wheel with Ctrl: it zooms around the pointer, and never the
  // window. A listener of its own, so it can be refused to the browser.
  const zoomTo = useRef({ scale, onZoom });
  useLayoutEffect(() => {
    zoomTo.current = { scale, onZoom };
  });
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const box = scroller.getBoundingClientRect();
      pendingJump.current = null;
      pointer.current = { x: event.clientX - box.left, y: event.clientY - box.top };
      const { scale: now, onZoom: set } = zoomTo.current;
      set(pinchScale(now, event.deltaY));
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, []);

  const current = asked ?? windowPages.current;
  useEffect(() => onPage?.(current), [current, onPage]);
  // The pixels of every drawn page together stay within one budget; the page being read keeps
  // what it asks for.
  const plan = useMemo(() => {
    const { from: nearFrom, to: nearTo, visibleFrom, visibleTo } = windowPages;
    if (!drawn.measured || nearFrom < 0) return new Map<number, number>();
    const ratio = screenRatio();
    const indices = Array.from({ length: nearTo - nearFrom + 1 }, (_, at) => nearFrom + at);
    return drawBudget(
      indices,
      Math.min(Math.max(current, nearFrom), nearTo),
      (index) =>
        Math.min(
          MAX_CANVAS_PIXELS,
          // A pixel more each way than the box, so its rounding never shrinks the page drawn.
          ((drawn.layout.widths[index] ?? 0) + 1) *
            ((drawn.layout.heights[index] ?? 0) + 1) *
            ratio *
            ratio,
        ),
      MAX_PDF_DRAWN_PIXELS,
      (index) => index >= visibleFrom && index <= visibleTo,
    );
  }, [windowPages, current, drawn]);
  // Pages whose text was longer than is laid over a page: one sentence says so.
  const [textCut, setTextCut] = useState<number[]>([]);
  const onTextCut = useCallback(
    (number: number) =>
      setTextCut((now) => (now.includes(number) ? now : [...now, number].sort((a, b) => a - b))),
    [],
  );

  // The pages a selection runs over keep their text while it lasts, within one budget for all of
  // them (`pdf-selection.ts`): each page's characters as its text was last written; a page that gave its text back keeps its
  // count, so it stays out of a budget it didn't fit.
  const [selected, setSelected] = useState<Selected | null>(null);
  const [textChars, setTextChars] = useState<ReadonlyMap<number, number>>(() => new Map());
  const onTextChars = useCallback(
    (index: number, chars: number) =>
      setTextChars((now) =>
        (now.get(index) ?? 0) === chars ? now : new Map(now).set(index, chars),
      ),
    [],
  );
  const held = useMemo(
    () => heldPages(selected, (page) => textChars.get(page) ?? 0, MAX_PDF_HELD_TEXT_CHARS),
    [selected, textChars],
  );
  const heldRef = useRef(held);
  useLayoutEffect(() => {
    heldRef.current = held;
  });
  const [copyNote, setCopyNote] = useState("");
  const [copyLimit, setCopyLimit] = useState("");
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    let all: {
      matches: ReturnType<typeof sameSelection>;
      controller: AbortController;
      done: ReturnType<typeof readSelection>;
      text?: string | null;
    } | null = null;
    // Select all brackets the layers themselves. A passage instead ends inside their text.
    // Read only for a selection with pages missing, and keep plain text instead of pinning
    // every layer the person scrolls past.
    const prepare = (range: Range | null) => {
      if (all?.matches(range)) return all;
      if (all) {
        all.controller.abort();
        all = null;
        setCopyNote("");
        setCopyLimit("");
      }
      if (!range || !allLayers(range, scroller)) return null;
      if (scroller.querySelectorAll(".pdf-text:not(:empty)").length === shown) return null;
      const controller = new AbortController();
      const done = readSelection(file, shown, controller.signal);
      all = { matches: sameSelection(range), controller, done };
      done.then(
        ({ text, from, cut }) => {
          if (all?.done !== done) return;
          all.text = text;
          if (from > 1) setCopyLimit(ARTIFACT_WORDS.pdfSelectionCut(from, shown));
          for (const page of cut) onTextCut(page);
        },
        () => {
          if (all?.done !== done) return;
          all.text = null;
          setCopyNote("Couldn't read the PDF. Select all again to retry.");
        },
      );
      return all;
    };
    const onChange = () => {
      const selection = document.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      const next =
        prepare(range) || !selection || !range || range.collapsed || !range.intersectsNode(scroller)
          ? null
          : selectedPages(
              pageOfEnd(selection.anchorNode, scroller, shown),
              pageOfEnd(selection.focusNode, scroller, shown),
            );
      setSelected((now) =>
        now === next ||
        (now && next && now.from === next.from && now.to === next.to && now.focus === next.focus)
          ? now
          : next,
      );
    };
    // Give the clipboard its promise during Copy, while the gesture still counts. A later
    // copy or cut, leaving the window, or changing the selection invalidates that promise.
    let version = 0;
    const invalidate = () => {
      version++;
      if (all && all.text === undefined) setCopyNote("");
    };
    const onCopy = (event: ClipboardEvent) => {
      const selection = document.getSelection();
      if (!selection?.rangeCount || !event.clipboardData || event.defaultPrevented) return;
      const range = selection.getRangeAt(0);
      if (!range.intersectsNode(scroller)) return;
      const reading = prepare(range);
      if (reading) {
        event.preventDefault();
        if (reading.text === null) return;
        if (reading.text !== undefined) {
          event.clipboardData.setData("text/plain", reading.text);
          setCopyNote("");
          return;
        }
        const mine = version;
        const current = () => all === reading && mine === version;
        const retry = () => {
          void reading.done.then(
            () => {
              if (current()) setCopyNote("The PDF text is ready. Copy again.");
            },
            () => {},
          );
        };
        if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
          setCopyNote("Reading the PDF to copy its text…");
          return retry();
        }
        const data = reading.done.then(({ text }) => {
          const live = document.getSelection();
          if (!current() || !live?.rangeCount || !reading.matches(live.getRangeAt(0)))
            throw new Error("The copy was cancelled.");
          return new Blob([text], { type: "text/plain" });
        });
        // A browser can refuse the write before it ever waits for the data.
        void data.catch(() => {});
        try {
          void navigator.clipboard.write([new ClipboardItem({ "text/plain": data })]).catch(retry);
        } catch {
          retry();
        }
        return;
      }
      const now = heldRef.current;
      if (!now) return;
      // A selection held whole copies as the browser copies it, unless that would pass the
      // budget all the same: the cap holds on both paths.
      if (now.whole && selection.toString().length <= MAX_PDF_HELD_TEXT_CHARS) return;
      const pieces: Array<{ page: number; text: string }> = [];
      for (const item of scroller.querySelectorAll<HTMLElement>(".pdf-page[data-page]")) {
        const page = Number(item.dataset.page);
        const layer = item.querySelector(".pdf-text");
        if (page < now.from || page > now.to || !layer || !range.intersectsNode(layer)) continue;
        pieces.push({ page, text: selectedIn(range, layer) });
      }
      event.clipboardData.setData("text/plain", heldCopy(pieces, now, MAX_PDF_HELD_TEXT_CHARS));
      event.preventDefault();
    };
    const listeners = new AbortController();
    const { signal } = listeners;
    document.addEventListener("selectionchange", onChange, { signal });
    window.addEventListener("copy", invalidate, { capture: true, signal });
    window.addEventListener("cut", invalidate, { capture: true, signal });
    window.addEventListener("blur", invalidate, { signal });
    document.addEventListener("copy", onCopy, { signal });
    return () => {
      listeners.abort();
      all?.controller.abort();
      all = null;
    };
  }, [file, shown, onTextCut]);

  const copyCut =
    held && !held.whole ? ARTIFACT_WORDS.pdfSelectionCut(held.from + 1, held.to + 1) : copyLimit;

  const go = (index: number) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    textAfter.current = 0;
    const to = Math.max(0, Math.min(shown - 1, index));
    const target = { at: to, within: 0 };
    pendingJump.current = scrollToPage(scroller, layout, target, sizes?.length ?? 0, zoom);
    jumped.current = scroller.scrollTop;
    // The place is the jump's at once, before its scroll event: a zoom right after keeps it.
    keptScroll.current = {
      layout: keptScroll.current.layout,
      left: scroller.scrollLeft,
      top: scroller.scrollTop,
    };
    askedNow.current = to;
    setAsked(to);
    // Kept now: a jump the scroll can't follow sends no scroll event to keep it by.
    const at = placeRef.current;
    if (at && restored.current) keepPage(at.where, at.version, target);
  };
  // A fling can leave several dense text layers ready at once. Start one
  // per frame, nearest first, and discard queued work when its page leaves.
  const readingPage = useRef(current);
  useLayoutEffect(() => {
    readingPage.current = current;
  }, [current]);
  const pendingText = useRef(new Map<number, () => void>());
  const textFrame = useRef(0);
  const queueText = useCallback((index: number, write: () => void) => {
    const pending = pendingText.current;
    if (heldRef.current || (!pending.size && performance.now() >= textAfter.current)) {
      write();
      return;
    }
    pending.set(index, write);
    const next = () => {
      if (heldRef.current || performance.now() >= textAfter.current) {
        const at = readingPage.current;
        let nearest = Infinity;
        for (const page of pending.keys())
          if (Math.abs(page - at) < Math.abs(nearest - at)) nearest = page;
        const start = pending.get(nearest);
        pending.delete(nearest);
        start?.();
      }
      textFrame.current = pending.size ? requestAnimationFrame(next) : 0;
    };
    if (!textFrame.current) textFrame.current = requestAnimationFrame(next);
    return () => {
      pending.delete(index);
      if (!pending.size) {
        cancelAnimationFrame(textFrame.current);
        textFrame.current = 0;
      }
    };
  }, []);

  // Where the page field goes, and the zoom with it: the head is told, so it holds neither when
  // they stand in the bar here.
  const where = indicatorPlace(view.width);
  const placeRef2 = useRef(onPlace);
  useLayoutEffect(() => {
    placeRef2.current = onPlace;
  });
  useEffect(() => {
    if (view.width > 0) placeRef2.current?.(where);
  }, [where, view.width]);

  // Page by page, and to the ends, from the pages themselves (the pill types its own).
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== scrollerRef.current || event.altKey || event.metaKey || event.ctrlKey)
      return;
    const to =
      event.key === "PageDown"
        ? current + 1
        : event.key === "PageUp"
          ? current - (event.currentTarget.scrollTop > pageTop(layout, current) + 1 ? 0 : 1)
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
      {file.hasForm && (
        <p className="reader-why artifact-cut">
          Some form fields may be missing. Find, Copy and quotes skip form fields.
        </p>
      )}
      {total > shown && (
        <p className="reader-why artifact-cut" data-testid="artifact-cut">
          {ARTIFACT_WORDS.pagesCut(total)}
        </p>
      )}
      {copyNote && (
        <p className="reader-why artifact-cut" role="status">
          {copyNote}
        </p>
      )}
      {copyCut && (
        <p className="reader-why artifact-cut" data-testid="pdf-selection-cut">
          {copyCut}
        </p>
      )}
      {textCut.length > 0 && (
        <p className="reader-why artifact-cut" data-testid="pdf-text-cut">
          {ARTIFACT_WORDS.pdfTextCut(textCut)}
        </p>
      )}
      <div className="pdf-viewer" ref={viewerRef} data-testid="pdf-viewer">
        {find && (
          <PdfFind file={file} pages={shown} control={find} scrollerRef={scrollerRef} onGo={go} />
        )}
        <div className="pdf-body">
          {reading?.stripOpen && (
            <PdfStrip
              file={file}
              sizes={pages}
              current={current}
              onGo={go}
              head={
                <PageWhere
                  current={current}
                  shown={shown}
                  total={total}
                  onGo={go}
                  prefix="Page"
                  count={false}
                />
              }
            />
          )}
          <div
            className="pdf-scroll"
            ref={scrollerRef}
            tabIndex={0}
            aria-label={`${name}, ${total} pages`}
            onKeyDown={onKeyDown}
            data-testid="pdf-scroll"
          >
            <ol
              className="pdf-pages"
              style={{
                minWidth: layout.width,
                ...(reading
                  ? {
                      gap: spacing.gap,
                      padding: `${spacing.gap}px ${spacing.side}px ${READING_FOOT}px`,
                    }
                  : {}),
              }}
            >
              {pages.map((_, index) => (
                <PdfPage
                  key={index}
                  file={file}
                  number={index + 1}
                  total={total}
                  width={layout.widths[index]!}
                  height={layout.heights[index]!}
                  drawWidth={sizes?.[index] ? (drawn.layout.widths[index] ?? 0) : 0}
                  pixels={plan.get(index) ?? 0}
                  holdText={!textGoes(index, held)}
                  queueText={queueText}
                  onTextCut={onTextCut}
                  onTextChars={onTextChars}
                />
              ))}
            </ol>
          </div>
        </div>
        {/* The page you are on never covers a page: in the head when it has room, else in a bar
            here under the pages, with the zoom beside it, where both act (never folded into More). */}
        {reading ? (
          slot &&
          createPortal(
            <button
              type="button"
              className="reading-count"
              aria-expanded={reading.stripOpen}
              aria-label={`Page ${current + 1} of ${shown}`}
              title="Pages"
              onClick={reading.onCount}
              data-testid="reading-count"
            >
              <b>{current + 1}</b> / {shown}
            </button>,
            slot,
          )
        ) : where === "head" && slot ? (
          createPortal(<PageWhere current={current} shown={shown} total={total} onGo={go} />, slot)
        ) : (
          <div className="pdf-where-row" data-testid="pdf-where-row">
            {where === "row" && <ZoomGroup zoom={{ zoom, onZoom }} scale={scale} />}
            <PageWhere current={current} shown={shown} total={total} onGo={go} />
          </div>
        )}
      </div>
    </>
  );
}

/** The part of `range` in one page's text layer, as text: its line ends as line breaks. */
function selectedIn(range: Range, layer: Element): string {
  const part = document.createRange();
  part.selectNodeContents(layer);
  if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0)
    part.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0)
    part.setEnd(range.endContainer, range.endOffset);
  let text = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue ?? "";
    else if (node.nodeName === "BR") text += "\n";
    node.childNodes.forEach(walk);
  };
  walk(part.cloneContents());
  return text;
}

/** Whether a scroll that can move is at its end. */
/** Room under the last page in the reading view, to read it past the composer floating over it. */
const READING_FOOT = 96;

const atEnd = (scroller: HTMLElement): boolean =>
  scroller.scrollHeight > scroller.clientHeight + 1 &&
  scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1;

/** The page at the top of the view and how far into it, as a share of it with its gap. */
function pageShare(layout: Layout, scrollTop: number): Top {
  const at = pageAt(layout, scrollTop, 0);
  const from = (layout.tops[at] ?? layout.gap) - layout.gap;
  const span = (layout.heights[at] ?? 1) + layout.gap;
  return { at, within: Math.min(1, Math.max(0, (scrollTop - from) / span)) };
}

/**
 * Keep the original place until measured pages alone fill the view below it. A shorter page
 * can take away space a placeholder provided. At Fit, a wider page can shrink every page.
 */
export function scrollToPage(
  scroller: { scrollTop: number; clientHeight: number },
  layout: Layout,
  page: Top,
  measured: number,
  zoom: Zoom,
): Top | null {
  const span = (layout.heights[page.at] ?? 0) + layout.gap;
  const top = pageTop(layout, page.at) + page.within * span;
  scroller.scrollTop = top;
  if (top === 0 || measured === layout.tops.length) return null;
  if (zoom === "fit" || page.at >= measured) return page;
  return top + scroller.clientHeight > layout.tops[measured]! ? page : null;
}

/**
 * The page you are on, as a number that can be typed to go there, and how many there are. Its
 * name is what it does ("Go to page"; a deck's "Go to slide", F-652), the count told apart from
 * it. A number past what the preview holds goes to the nearest page it has, and says so in words
 * where it was typed, for a screen reader too.
 */
export function PageWhere({
  current,
  shown,
  total,
  onGo,
  label = "Go to page",
  noun = "page",
  prefix = null,
  count = true,
}: {
  /** A word before the field ("Page", in the reading view's strip). */
  prefix?: string | null;
  /** "of 12" after it; the strip's field says none. */
  count?: boolean;
  current: number;
  shown: number;
  /**
   * The file's own count, which may be more than the preview shows. Given, a number past what the
   * preview holds is answered in words; not given (a deck's slides), it only goes to the nearest.
   */
  total?: number;
  onGo: (index: number) => void;
  label?: string;
  noun?: "page" | "slide";
}) {
  // What is being typed; the page shown otherwise.
  const [draft, setDraft] = useState<string | null>(null);
  // What was said of the last number asked for, until the next.
  const [note, setNote] = useState<string | null>(null);
  const countId = `pdf-of-${useId()}`;
  const commit = () => {
    const asked = draft === null ? null : pageAsked(draft, shown, total ?? shown);
    setDraft(null);
    if (asked === null) return;
    setNote(askedNote(asked, total, noun));
    onGo(asked.page - 1);
  };
  return (
    <span className="pdf-where">
      {prefix && <span className="pdf-where-prefix">{prefix}</span>}
      <input
        className="pdf-page-input"
        data-keeps-words=""
        type="text"
        inputMode="numeric"
        aria-label={label}
        aria-describedby={count ? countId : undefined}
        value={draft ?? String(current + 1)}
        size={Math.max(1, String(shown).length)}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          setDraft(event.currentTarget.value);
          setNote(null);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          // An input method's own Enter, which confirms what it composed, isn't a jump.
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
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
      {count && (
        <span className="pdf-of" id={countId}>
          of {shown}
        </span>
      )}
      <span className="pdf-where-note" role="status" data-testid="pdf-where-note">
        {note}
      </span>
    </span>
  );
}

/** A PDF's zoom: out, the zoom (which goes back to fit width), and in; in the head or the bar. */
export function ZoomGroup({
  zoom,
  scale,
}: {
  zoom: Pick<PdfZoom, "zoom" | "onZoom">;
  scale: number;
}) {
  const out = zoomOut(scale);
  const into = zoomIn(scale);
  const words = zoomWords(zoom.zoom, scale);
  return (
    <div className="pdf-zoom" role="group" aria-label="Zoom">
      <button
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Zoom out"
        title={shortcutKeys("Zoom out (⌘−)")}
        disabled={out === null}
        onClick={() => out !== null && zoom.onZoom(out)}
      >
        <MinusIcon />
      </button>
      <button
        type="button"
        className="pdf-zoom-level"
        aria-label={zoom.zoom === "fit" ? "Zoom: fit width" : `Zoom: ${words}. Fit width`}
        title={shortcutKeys("Fit width (⌘0)")}
        onClick={() => zoom.onZoom("fit")}
        data-testid="pdf-zoom-level"
      >
        {words}
      </button>
      <button
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Zoom in"
        title={shortcutKeys("Zoom in (⌘+)")}
        disabled={into === null}
        onClick={() => into !== null && zoom.onZoom(into)}
      >
        <PlusIcon />
      </button>
    </div>
  );
}

const PdfPage = memo(function PdfPage({
  file,
  number,
  total,
  width,
  height,
  drawWidth,
  pixels,
  holdText,
  queueText,
  onTextCut,
  onTextChars,
}: {
  file: PdfFile;
  number: number;
  total: number;
  /** Its box, in CSS pixels, at the zoom shown now. */
  width: number;
  height: number;
  /** The width it is drawn at: the zoom it settled on. */
  drawWidth: number;
  /**
   * The pixels it may be drawn with, its share of the viewer's budget: 0 for a page far from the
   * view, or let go for the one being read, whose pixels, text and pdf.js's own copies go.
   */
  pixels: number;
  /** A selection runs over it: its text stays when it is let go, and isn't written again. */
  holdText: boolean;
  /** A new text layer can wait while the reader is scrolling through pages. */
  queueText: (index: number, write: () => void) => (() => void) | undefined;
  /** Its text was longer than is laid over a page. */
  onTextCut: (number: number) => void;
  /** The characters of its text once written, with its index from 0. */
  onTextChars: (index: number, chars: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [drawnAt, setDrawnAt] = useState<number | null>(null);
  // The page's turn, and the width the text in its layer was written at (0 before any): the layer
  // is turned as the page is, and scaled from that width to the width shown.
  const [turn, setTurn] = useState(0);
  const [writtenAt, setWrittenAt] = useState(0);
  /** The width its text was written at in full, while that text is there; 0 for none. */
  const textAt = useRef(0);
  // The page pdf.js gave and its tasks, while it is drawn: let go together when it leaves.
  const held = useRef<{
    page: PDFPageProxy;
    tasks: Array<{ done: Promise<unknown>; cancel: () => void } | null>;
  } | null>(null);
  const draw = pixels > 0;
  // The pixels it was last drawn with, and how many times it has started drawing: a release from
  // before it came back never frees what the newer drawing uses.
  const drawnWith = useRef(0);
  const generation = useRef(0);
  const cutRef = useRef(onTextCut);
  const charsRef = useRef(onTextChars);
  const holdRef = useRef(holdText);
  useLayoutEffect(() => {
    cutRef.current = onTextCut;
    charsRef.current = onTextChars;
    holdRef.current = holdText;
  });
  // Let go while a selection held its text: the text goes once the selection leaves it.
  useEffect(() => {
    const text = textRef.current;
    if (pixels > 0 || holdText || !text?.firstChild) return;
    text.replaceChildren();
    textAt.current = 0;
  }, [pixels, holdText]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const text = textRef.current;
    if (!canvas || !text || drawWidth === 0) return;
    const previous = drawnWith.current;
    if (!draw) {
      if (previous === 0 && canvas.width === 0) return;
      canvas.width = 0;
      canvas.height = 0;
      setDrawnAt(null);
      if (!holdRef.current) {
        text.replaceChildren();
        textAt.current = 0;
      }
      drawnWith.current = 0;
      const was = held.current;
      held.current = null;
      // Its cleanup runs only if the page hasn't come back to be drawn again in the meantime.
      const gone = generation.current;
      if (was)
        void releasePage(was.page, was.tasks, () => generation.current === gone && !held.current);
      return;
    }
    generation.current += 1;
    drawnWith.current = pixels;
    let live = true;
    let drawing: ReturnType<typeof drawPage> | null = null;
    let writing: ReturnType<typeof drawText> | null = null;
    let cancelText: (() => void) | undefined;
    // A page that grows waits a frame, for the pages that shrink in the same change to let go first.
    const started =
      drawStart(previous, pixels) === "now"
        ? Promise.resolve()
        : new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    void started
      .then(() => (live ? file.page(number) : Promise.reject(new Error("moved on"))))
      .then((page) => {
        if (!live) return;
        drawing = drawPage(page, canvas, drawWidth, pixels);
        setTurn(page.rotate);
        const tasks: NonNullable<typeof held.current>["tasks"] = [drawing];
        held.current = { page, tasks };
        // The page's text over it, to select; a page whose text can't be read is still drawn.
        // Its text already there stays: written at this width, or held by a selection over it.
        cancelText = queueText(number - 1, () => {
          if (!live || (textAt.current > 0 && (textAt.current === drawWidth || holdRef.current)))
            return;
          const at = drawWidth;
          textAt.current = 0;
          setWrittenAt(at);
          writing = drawText(page, text, at);
          tasks.push(writing);
          writing.done.then(
            ({ cut, chars }) => {
              if (!live) return;
              textAt.current = at;
              charsRef.current(number - 1, chars);
              if (cut) cutRef.current(number);
            },
            () => {},
          );
        });
        return drawing.done;
      })
      .then(() => {
        if (live) setDrawnAt(drawWidth);
      })
      .catch(() => {});
    return () => {
      live = false;
      cancelText?.();
      // A drawing still under way ends, so the next one (a new width) can use the canvas.
      drawing?.cancel();
      writing?.cancel();
    };
  }, [file, number, draw, drawWidth, pixels, queueText]);
  // Closed with the viewer: nothing of the page is kept either.
  useEffect(
    () => () => {
      const was = held.current;
      held.current = null;
      if (was) void releasePage(was.page, was.tasks);
    },
    [],
  );

  return (
    <li
      className="pdf-page"
      data-page={number - 1}
      style={{ width, height }}
      aria-label={`Page ${number} of ${total}`}
      data-drawn={(draw && drawnAt === drawWidth) || undefined}
    >
      {/* Select All ends at the last text layer, before any unmeasured pages. */}
      {drawWidth > 0 && (
        <>
          <canvas ref={canvasRef} className="pdf-canvas" aria-hidden="true" />
          <div
            ref={textRef}
            className="pdf-text"
            style={{ transform: textLayerTransform(turn, width / (writtenAt || drawWidth)) }}
          />
        </>
      )}
    </li>
  );
});
