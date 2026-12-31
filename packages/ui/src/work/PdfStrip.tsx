// The strip of pages beside a PDF in the whole window (#1370): a narrow column of small pages,
// the page being read marked, a click or the arrow keys taking the view to a page. Only the
// thumbnails near the strip's own view are drawn, all of them within `MAX_PDF_THUMB_PIXELS`; one
// further away gives its pixels back. Hidden where there is no room for it (`stripShown`).

import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { MAX_CANVAS_PIXELS, MAX_PDF_THUMB_PIXELS } from "@clawtrate/core";
import type { PDFPageProxy } from "pdfjs-dist";
import { drawPage, releasePage, screenRatio, type PdfFile } from "./pdf.ts";
import { drawStart, stripKey, thumbBox, thumbPlan, type PageSize } from "./pdf-view.ts";

export function PdfStrip({
  file,
  sizes,
  current,
  onGo,
  head = null,
}: {
  /** At its top, above the pages: the reading view's page field. */
  head?: ReactNode;
  file: PdfFile;
  /** Each shown page's size in points. */
  sizes: readonly PageSize[];
  /** The page being read, from 0. */
  current: number;
  /** Take the view to a page, from 0. */
  onGo: (page: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const boxes = useMemo(() => {
    const widest = Math.max(0, ...sizes.map((size) => size.width));
    return sizes.map((size) => thumbBox(size, widest));
  }, [sizes]);

  // The thumbnails within one strip's height above and below what it shows.
  const [near, setNear] = useState<readonly number[]>([]);
  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const seen = new Set<number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const page = Number((entry.target as HTMLElement).dataset.page);
          if (entry.isIntersecting) seen.add(page);
          else seen.delete(page);
        }
        const next = [...seen].sort((a, b) => a - b);
        setNear((now) =>
          now.length === next.length && now.every((each, at) => each === next[at]) ? now : next,
        );
      },
      { root: scroll, rootMargin: "100% 0px" },
    );
    for (const item of scroll.querySelectorAll("[data-page]")) observer.observe(item);
    return () => observer.disconnect();
  }, [boxes.length]);

  // Their pixels together stay within the strip's own budget; the page being read comes first.
  const plan = useMemo(
    () => thumbPlan(near, current, boxes, screenRatio(), MAX_PDF_THUMB_PIXELS, MAX_CANVAS_PIXELS),
    [near, current, boxes],
  );

  // The page being read stays in the strip's view, which scrolls by itself alone.
  useEffect(() => {
    const scroll = scrollRef.current;
    const item = scroll?.querySelector<HTMLElement>(`[data-page="${current}"]`);
    if (!scroll || !item) return;
    const top = item.offsetTop - scroll.offsetTop;
    if (top < scroll.scrollTop) scroll.scrollTop = top;
    else if (top + item.offsetHeight > scroll.scrollTop + scroll.clientHeight)
      scroll.scrollTop = top + item.offsetHeight - scroll.clientHeight;
  }, [current]);

  // Scrolling the document can change the current page while a thumbnail has focus.
  // Keep that thumbnail as the only tab stop until focus leaves the list.
  const [focused, setFocused] = useState<number | null>(null);
  const focusNext = useRef<number | null>(null);
  useEffect(() => {
    if (focusNext.current !== current) return;
    focusNext.current = null;
    scrollRef.current?.querySelector<HTMLElement>(`[data-page="${current}"] button`)?.focus();
  }, [current]);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const to = stripKey(event, current, sizes.length);
    if (to === null) return;
    event.preventDefault();
    // Focus waits for the page to change; at an end nothing changes, and nothing waits.
    if (to === current) return;
    focusNext.current = to;
    onGo(to);
  };

  return (
    <nav
      className="pdf-strip"
      aria-label="Pages"
      data-testid="pdf-strip"
      onBlur={(event) => {
        // Focus left the strip: a page change after it never brings focus back here.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          focusNext.current = null;
      }}
    >
      {head}
      <div className="pdf-strip-scroll" ref={scrollRef}>
        <ol className="pdf-strip-pages" onKeyDown={onKeyDown}>
          {boxes.map((box, page) => (
            <li key={page} data-page={page}>
              <button
                type="button"
                className="pdf-thumb"
                aria-label={`Page ${page + 1}`}
                aria-current={page === current ? "page" : undefined}
                tabIndex={page === (focused ?? current) ? 0 : -1}
                onFocus={() => setFocused(page)}
                onBlur={() => setFocused(null)}
                onClick={() => onGo(page)}
              >
                <PdfThumb
                  file={file}
                  number={page + 1}
                  width={box.width}
                  height={box.height}
                  pixels={plan.get(page) ?? 0}
                />
                <span className="pdf-thumb-number" aria-hidden="true">
                  {page + 1}
                </span>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </nav>
  );
}

/** One thumbnail: its page drawn small while it is near, its pixels given back once it isn't. */
const PdfThumb = memo(function PdfThumb({
  file,
  number,
  width,
  height,
  pixels,
}: {
  file: PdfFile;
  number: number;
  width: number;
  height: number;
  pixels: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const held = useRef<{ page: PDFPageProxy; task: ReturnType<typeof drawPage> } | null>(null);
  const drawnWith = useRef(0);
  const generation = useRef(0);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const previous = drawnWith.current;
    drawnWith.current = pixels;
    if (pixels === 0) {
      canvas.width = 0;
      canvas.height = 0;
      const was = held.current;
      held.current = null;
      const gone = generation.current;
      if (was)
        void releasePage(was.page, [was.task], () => generation.current === gone && !held.current);
      return;
    }
    generation.current += 1;
    let live = true;
    let task: ReturnType<typeof drawPage> | null = null;
    // One that grows waits a frame, for those let go in the same change to give theirs back first.
    const started =
      drawStart(previous, pixels) === "now"
        ? Promise.resolve()
        : new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    void started
      .then(() => (live ? file.page(number) : Promise.reject(new Error("moved on"))))
      .then((page) => {
        if (!live) return;
        task = drawPage(page, canvas, width, pixels);
        held.current = { page, task };
        return task.done;
      })
      .catch(() => {});
    return () => {
      live = false;
      task?.cancel();
    };
  }, [file, number, width, pixels]);
  useEffect(
    () => () => {
      const was = held.current;
      held.current = null;
      if (was) void releasePage(was.page, [was.task]);
    },
    [],
  );
  return (
    <canvas
      ref={canvasRef}
      className="pdf-thumb-canvas"
      style={{ width, height }}
      aria-hidden="true"
      data-drawn={pixels > 0 || undefined}
    />
  );
});
