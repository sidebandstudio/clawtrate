// A presentation a bot hands over, in the reader (F-652): read off the page's thread once its bytes
// are in, then drawn as its slides in one continuous scroll, each a card at the deck's own shape with
// its text, pictures and tables at their places, its notes under it. As the PDF viewer does, the
// slides scroll in a viewer that fills the pane's height, and the slide you are on shows in the PDF
// viewer's own indicator: in the reader's head when the viewer is at least 440 pixels wide and the
// head holds it, else in a slim row under the slides, never over them. It can be typed to go to
// another slide; Page Up, Page Down, Home and End move between slides, and the file reopens at the
// slide it was read at. The slides sit in `.reader-preview > .md`, as a report's text does, so
// Find works on them. A read answered after the reader moved on is dropped.

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { OpenablePicture, PictureViewer } from "../../PictureViewer.tsx";
import type { ArtifactPhase } from "../ArtifactReader.tsx";
import { pictureAddresses } from "../docx/DocxView.tsx";
import { readInWorker, type OfficeWorker } from "../docx/worker.ts";
import { PageWhere, useFillHeight, type PdfZoom } from "../PdfPages.tsx";
import { indicatorPlace, STRIP_FROM } from "../pdf-view.ts";
import { keepPage, keptPage, type Top } from "../read-places.ts";
import type { Deck, Para, Shape, Slide } from "./pptx.ts";
import {
  drawn,
  stripAfter,
  THUMB_GAP,
  THUMB_WIDTH,
  thumbKey,
  thumbStep,
  thumbWindow,
  type StripState,
} from "./strip.ts";
import { PPTX_WORDS } from "./words.ts";
import "./pptx.css";

type Content = Extract<ArtifactPhase, { status: "content" }>;

const newWorker = (): OfficeWorker<Deck> =>
  new Worker(new URL("./pptx-worker.ts", import.meta.url), { type: "module", name: "pptx" });

/** The deck read in a worker of its own, ended on every path (`readInWorker`). */
export const readPptxOffThread = (
  data: Uint8Array,
  wanted: () => boolean = () => true,
  make: () => OfficeWorker<Deck> = newWorker,
): Promise<Deck> => readInWorker(data, wanted, make);

/**
 * The phase of a presentation once read: with its deck, or, when it can't be read at all or in
 * time, as a file with no preview and the sentence that says so. Null when the answer came after
 * the reader moved on.
 */
export async function readPptxPhase(
  phase: Content,
  read: (data: Uint8Array, wanted: () => boolean) => Promise<Deck>,
  current: () => boolean,
): Promise<Content | null> {
  let next: Content;
  try {
    next = { ...phase, pptx: await read(phase.data, current) };
  } catch {
    next = { ...phase, body: "none", why: PPTX_WORDS.unreadable };
  }
  return current() ? next : null;
}

const pct = (share: number) => `${(share * 100).toFixed(3)}%`;
/** A size as a share of the slide's width, in the card's own width units. */
const cqw = (share: number) => `${(share * 100).toFixed(3)}cqw`;

function Paragraph({ para }: { para: Para }) {
  const first = para.runs.find((run) => run.text !== "\n");
  return (
    <p
      className="pptx-p"
      style={{
        textAlign: para.align,
        paddingLeft: para.level ? `${para.level * 1.5}em` : undefined,
        fontSize: first ? cqw(first.size) : undefined,
      }}
    >
      {para.bullet && <span className="pptx-bullet">{para.bullet}</span>}
      {para.runs.map((run, index) => {
        if (run.text === "\n") return <br key={index} />;
        let text: ReactNode = run.text;
        if (run.strike) text = <s>{text}</s>;
        if (run.underline) text = <u>{text}</u>;
        if (run.italic) text = <em>{text}</em>;
        if (run.bold) text = <strong>{text}</strong>;
        return (
          <span key={index} style={{ fontSize: cqw(run.size), color: run.color }}>
            {text}
          </span>
        );
      })}
    </p>
  );
}

function ShapeView({
  shape,
  pictures,
  aspect,
  still,
}: {
  shape: Shape;
  pictures: Array<string | null>;
  aspect: number;
  /** In the slide's large view: its pictures are part of the slide, not each a way larger. */
  still: boolean;
}) {
  const place = {
    left: pct(shape.x),
    top: pct(shape.y),
    width: pct(shape.w),
    height: pct(shape.h),
  };
  switch (shape.kind) {
    case "text":
      return (
        <div
          className="pptx-text"
          data-anchor={shape.anchor}
          style={{
            ...place,
            // Insets as shares of the slide: its height's in the card's width units.
            padding: `${cqw(shape.inset.y / aspect)} ${cqw(shape.inset.x)}`,
            background: shape.fill ?? undefined,
          }}
        >
          {shape.paras.map((para, index) => (
            <Paragraph key={index} para={para} />
          ))}
        </div>
      );
    case "picture": {
      const url = pictures[shape.picture];
      if (!url) return null;
      return (
        <div className="pptx-picture" style={place}>
          {still ? (
            <img className="pptx-still" src={url} alt={shape.alt || PPTX_WORDS.picture} />
          ) : (
            <OpenablePicture url={url} alt={shape.alt || PPTX_WORDS.picture} />
          )}
        </div>
      );
    }
    case "table":
      return (
        <div
          className="pptx-table"
          style={{ ...place, fontSize: cqw(shape.size), color: shape.color }}
        >
          <table>
            <tbody>
              {shape.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, k) => {
                    const Cell = r === 0 ? "th" : "td";
                    return <Cell key={k}>{cell}</Cell>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

/** A slide's card: its background and its shapes, at whatever width it is drawn. */
function SlideCard({
  slide,
  aspect,
  pictures,
  still = false,
  ...props
}: {
  slide: Slide;
  aspect: number;
  pictures: Array<string | null>;
  still?: boolean;
} & HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className="pptx-card"
      {...props}
      style={{ aspectRatio: String(aspect), background: slide.background }}
    >
      {slide.shapes.map((shape, index) => (
        <ShapeView key={index} shape={shape} pictures={pictures} aspect={aspect} still={still} />
      ))}
    </div>
  );
}

/** The width a slide is drawn at in its large view, which zooms it as a picture of that size. */
const LARGE_WIDTH = 1920;

/** How long a click on a slide waits for a second, which selects a word instead of opening. */
const SECOND_CLICK_MS = 250;

function SlideView({
  slide,
  number,
  total,
  aspect,
  pictures,
  onOpen,
}: {
  slide: Slide;
  number: number;
  total: number;
  aspect: number;
  pictures: Array<string | null>;
  /** Open this slide in its large view. */
  onOpen: () => void;
}) {
  // A single click opens the slide once no second click has come; a double click selects a word.
  const pending = useRef<number | null>(null);
  const settle = () => {
    if (pending.current !== null) window.clearTimeout(pending.current);
    pending.current = null;
  };
  useEffect(() => settle, []);
  return (
    <section className="pptx-slide" role="listitem" data-slide={number - 1}>
      {/* One stop for the keyboard, named as the slide: Enter or a click opens it larger, as a
          picture does. A click that selects its text, or lands on a picture's own way larger,
          opens nothing more. */}
      <SlideCard
        slide={slide}
        aspect={aspect}
        pictures={pictures}
        role="group"
        tabIndex={0}
        aria-label={PPTX_WORDS.slideName(number, total)}
        aria-haspopup="dialog"
        onClick={(event) => {
          // Only a click on the card's own page: a click in a dialog it opened (a picture's, over
          // the app) reaches it through React too, and opens nothing.
          if (!event.currentTarget.contains(event.target as Node)) return;
          // Any later click on the card cancels the one waiting, a picture's included, so a
          // picture opened right after a click on the slide opens alone.
          settle();
          if ((event.target as Element).closest("button, a")) return;
          if (event.detail > 1) return;
          pending.current = window.setTimeout(() => {
            pending.current = null;
            // A drag or a double click that selected text opens nothing.
            if (window.getSelection()?.isCollapsed === false) return;
            onOpen();
          }, SECOND_CLICK_MS);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.target !== event.currentTarget) return;
          event.preventDefault();
          onOpen();
        }}
      />
      {slide.notes.length > 0 && (
        <details className="pptx-notes">
          <summary>{PPTX_WORDS.notes}</summary>
          {slide.notes.map((note, index) => (
            <p key={index}>{note}</p>
          ))}
        </details>
      )}
    </section>
  );
}

/**
 * The deck's strip of slides (F-652): a thumbnail of each slide shown, drawn from the slides the
 * reader holds, only those near the strip's view (`thumbWindow`, `MAX_PPTX_THUMBS`); each a button
 * named as its slide, which goes to it; the slide you are on marked. As the PDF's strip of pages: a
 * column beside the slides, or, in a narrow viewer, a row over them. The arrows go a slide on or
 * back, Home and End to the ends; Escape closes it and gives focus back to its control.
 */
export function DeckStrip({
  id,
  deck,
  pictures,
  current,
  across,
  focus,
  onGo,
  onClose,
  onFocused,
}: {
  id: string;
  deck: Deck;
  pictures: Array<string | null>;
  current: number;
  /** A row over the slides (a narrow viewer), else a column beside them. */
  across: boolean;
  /** A thumbnail to give focus to now, by its slide. */
  focus: number | null;
  onGo: (index: number) => void;
  onClose: () => void;
  onFocused: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const shown = deck.slides.length;
  const step = thumbStep(deck.aspect, across);
  const [view, setView] = useState({ start: 0, size: 0 });
  const measure = useCallback(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const next = across
      ? { start: scroll.scrollLeft, size: scroll.clientWidth }
      : { start: scroll.scrollTop, size: scroll.clientHeight };
    setView((now) => (now.start === next.start && now.size === next.size ? now : next));
  }, [across]);
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [measure]);
  const window = thumbWindow(view.start, view.size, step, shown, current);
  const buttonOf = (index: number) =>
    scrollRef.current?.querySelector<HTMLButtonElement>(`[data-thumb="${index}"]`) ?? null;
  // The slide you are on stays in the strip's view, which scrolls by itself alone: by where its
  // thumbnail is drawn, with a gap's room either side for its ring, in whole pixels so none of it
  // is cut off.
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const button = scroll?.querySelector<HTMLButtonElement>(`[data-thumb="${current}"]`);
    if (!scroll || !button) return;
    const view = scroll.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    // The thumbnail's two edges along the strip, from the start of what the strip shows.
    const [from, to, size] = across
      ? [
          box.left - view.left - scroll.clientLeft,
          box.right - view.left - scroll.clientLeft,
          scroll.clientWidth,
        ]
      : [
          box.top - view.top - scroll.clientTop,
          box.bottom - view.top - scroll.clientTop,
          scroll.clientHeight,
        ];
    const by =
      from < THUMB_GAP
        ? Math.floor(from - THUMB_GAP)
        : to > size - THUMB_GAP
          ? Math.ceil(to - size + THUMB_GAP)
          : 0;
    if (by === 0) return;
    if (across) scroll.scrollLeft += by;
    else scroll.scrollTop += by;
  }, [current, step, across, view.size]);
  useEffect(() => {
    if (focus === null) return;
    buttonOf(focus)?.focus({ preventScroll: true });
    onFocused();
  });
  const onKeyDown = (event: KeyboardEvent<HTMLOListElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    const to = thumbKey(
      event.key,
      event.altKey || event.metaKey || event.ctrlKey || event.shiftKey,
      current,
      shown,
    );
    if (to === null) return;
    event.preventDefault();
    onGo(to);
    buttonOf(to)?.focus({ preventScroll: true });
  };
  return (
    <nav
      id={id}
      className="pptx-strip"
      style={{ "--pptx-aspect": deck.aspect } as CSSProperties}
      data-across={across || undefined}
      aria-label={PPTX_WORDS.strip}
      data-testid="pptx-strip"
    >
      <div className="pptx-strip-scroll" ref={scrollRef} onScroll={measure}>
        <ol className="pptx-strip-slides" onKeyDown={onKeyDown}>
          {deck.slides.map((slide, index) => (
            <li key={index}>
              <button
                type="button"
                className="pptx-thumb"
                style={{ width: THUMB_WIDTH }}
                data-thumb={index}
                aria-label={PPTX_WORDS.slideName(index + 1, deck.totalSlides)}
                aria-current={index === current ? "true" : undefined}
                tabIndex={index === current ? 0 : -1}
                onClick={() => onGo(index)}
              >
                <span className="pptx-thumb-box" aria-hidden="true">
                  {/* Only the thumbnails near the strip's view are drawn: the others are boxes. */}
                  {drawn(index, window) && (
                    <SlideCard slide={slide} aspect={deck.aspect} pictures={pictures} still inert />
                  )}
                </span>
                <span className="pptx-thumb-number" aria-hidden="true">
                  {index + 1}
                </span>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </nav>
  );
}

/** Slides laid out in a grid: the strip's control. */
const SlidesIcon = () => (
  <svg
    viewBox="0 0 16 16"
    className="icon"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
    aria-hidden="true"
  >
    <rect x="2.25" y="2.75" width="4.5" height="4" rx="1" />
    <rect x="9.25" y="2.75" width="4.5" height="4" rx="1" />
    <rect x="2.25" y="9.25" width="4.5" height="4" rx="1" />
    <rect x="9.25" y="9.25" width="4.5" height="4" rx="1" />
  </svg>
);

/** The slide at the top of `scroller`, and how far down it the top is. */
/** The top of the viewer's view: its edge, below the room it keeps above a slide. */
const viewTop = (scroller: HTMLElement) =>
  scroller.getBoundingClientRect().top +
  (parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0);

function slideAt(scroller: HTMLElement, slides: HTMLElement[]): Top {
  const edge = viewTop(scroller) + 1;
  let at = 0;
  slides.forEach((slide, index) => {
    if (slide.getBoundingClientRect().top <= edge) at = index;
  });
  const box = slides[at]?.getBoundingClientRect();
  const within =
    box && box.height > 0 ? Math.min(1, Math.max(0, (edge - box.top) / box.height)) : 0;
  return { at, within };
}

/**
 * The deck: its line of what it leaves out, its slides in a viewer of their own, and the slide you
 * are on, in the head's `slot` (the PDF's page field's place) when there is room.
 */
export function PptxBody({
  deck,
  name,
  slot = null,
  place = null,
}: {
  deck: Deck;
  name: string;
  slot?: HTMLElement | null;
  place?: PdfZoom["place"];
}) {
  const pictures = useMemo(() => pictureAddresses(deck.pictures), [deck]);
  const viewerRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  // The slide open in its large view, drawn from what the pane holds: nothing more is read.
  const [large, setLarge] = useState<number | null>(null);
  const cardOf = (index: number) =>
    listRef.current?.querySelector<HTMLElement>(`[data-slide="${index}"] > .pptx-card`) ?? null;
  const [width, setWidth] = useState(0);
  const shown = deck.slides.length;
  useFillHeight(viewerRef);

  const slidesOf = () => [
    ...(listRef.current?.querySelectorAll<HTMLElement>(":scope > .pptx-slide") ?? []),
  ];

  // The viewer's width decides where the slide you are on shows, as the PDF viewer's does.
  useLayoutEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    setWidth(viewer.clientWidth);
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.round(entry?.contentRect.width ?? viewer.clientWidth)),
    );
    observer.observe(viewer);
    return () => observer.disconnect();
  }, []);

  /** Where the last jump to a slide left the scroll: a scroll event there is the jump's own. */
  const jumped = useRef<(Top & { scrollTop: number }) | null>(null);
  const keep = (top: Top) => {
    const at = placeRef.current;
    if (at) keepPage(at.where, at.version, top);
  };
  /** Scroll so slide `to` is at the top, or as near as the scroll goes, and hold it as current. */
  const scrollTo = (to: number, within = 0) => {
    const scroller = scrollerRef.current;
    const slide = slidesOf()[to];
    if (!scroller || !slide) return;
    const box = slide.getBoundingClientRect();
    scroller.scrollTop += box.top - viewTop(scroller) + within * box.height;
    jumped.current = { at: to, within, scrollTop: scroller.scrollTop };
    setCurrent(to);
  };

  // A resize can move the scroll to a different slide. Keep the jump until the person scrolls.
  const keepJump = useEffectEvent(() => {
    const target = jumped.current;
    if (target) scrollTo(target.at, target.within);
  });
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const observer = new ResizeObserver(() => keepJump());
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  // Reopened, the deck is at the slide it was read at, for the same content only.
  const placeRef = useRef(place);
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || !scrollerRef.current) return;
    restored.current = true;
    const kept = placeRef.current && keptPage(placeRef.current.where, placeRef.current.version);
    if (kept && kept.at < shown) scrollTo(kept.at, kept.within);
  });

  // The slide at the top of the viewer as the person scrolls (the last at the scroll's end), kept
  // as the file's place. A slide asked for holds until the person scrolls on from where it went.
  const frame = useRef(0);
  const onScroll = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const scroller = scrollerRef.current;
      if (!scroller || jumped.current?.scrollTop === scroller.scrollTop) return;
      jumped.current = null;
      const slides = slidesOf();
      const end =
        scroller.scrollHeight > scroller.clientHeight + 1 &&
        scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1;
      const top = end ? { at: slides.length - 1, within: 0 } : slideAt(scroller, slides);
      setCurrent(top.at);
      keep(top);
    });
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const go = (index: number) => {
    const to = Math.max(0, Math.min(shown - 1, index));
    scrollTo(to);
    keep({ at: to, within: 0 });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const to =
      event.key === "PageDown"
        ? current + 1
        : event.key === "PageUp"
          ? current - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? shown - 1
              : null;
    if (to === null) return;
    event.preventDefault();
    go(to);
  };

  // The strip of slides, opened and closed by its control beside the slide field.
  const [strip, setStrip] = useState<StripState>({ open: false, focus: null });
  const controlRef = useRef<HTMLButtonElement>(null);
  const stripId = `pptx-strip-${useId()}`;
  useEffect(() => {
    if (strip.focus !== "control") return;
    controlRef.current?.focus();
    queueMicrotask(() => setStrip((now) => stripAfter(now, { type: "focused" })));
  }, [strip.focus]);
  const across = width < STRIP_FROM;

  const left = PPTX_WORDS.left(deck.left);
  const where = (
    <span className="pptx-where">
      {shown > 1 && (
        <button
          ref={controlRef}
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label={PPTX_WORDS.strip}
          title={strip.open ? PPTX_WORDS.hideStrip : PPTX_WORDS.showStrip}
          aria-expanded={strip.open}
          aria-controls={strip.open ? stripId : undefined}
          onClick={() => setStrip((now) => stripAfter(now, { type: "toggle", current }))}
          data-testid="pptx-strip-control"
        >
          <SlidesIcon />
        </button>
      )}
      <PageWhere
        current={current}
        shown={shown}
        total={deck.totalSlides}
        onGo={go}
        label={PPTX_WORDS.slide}
        noun="slide"
      />
    </span>
  );
  return (
    <>
      {left && (
        <p className="reader-why artifact-cut" data-testid="pptx-left">
          {left}
        </p>
      )}
      {deck.totalSlides > shown && (
        <p className="reader-why artifact-cut" data-testid="artifact-cut">
          {PPTX_WORDS.slidesCut(shown, deck.totalSlides)}
        </p>
      )}
      {deck.cut && (
        <p className="reader-why artifact-cut" data-testid="pptx-cut">
          {PPTX_WORDS.cut}
        </p>
      )}
      <div className="pdf-viewer pptx-viewer" ref={viewerRef}>
        <div className="pptx-body" data-across={across || undefined}>
          {strip.open && shown > 1 && (
            <DeckStrip
              id={stripId}
              deck={deck}
              pictures={pictures}
              current={current}
              across={across}
              focus={typeof strip.focus === "number" ? strip.focus : null}
              onGo={(index) => {
                go(index);
                setStrip((now) => stripAfter(now, { type: "jump", to: index }));
              }}
              onClose={() => setStrip((now) => stripAfter(now, { type: "close" }))}
              onFocused={() => setStrip((now) => stripAfter(now, { type: "focused" }))}
            />
          )}
          <div className="reader-preview pptx-deck" ref={scrollerRef} onScroll={onScroll}>
            <div
              className="md pptx"
              ref={listRef}
              role="list"
              tabIndex={0}
              aria-label={`${name}, ${deck.totalSlides} slides`}
              onKeyDown={onKeyDown}
            >
              {deck.slides.map((slide, index) => (
                <SlideView
                  key={index}
                  slide={slide}
                  number={index + 1}
                  total={deck.totalSlides}
                  aspect={deck.aspect}
                  pictures={pictures}
                  onOpen={() => setLarge(index)}
                />
              ))}
            </div>
          </div>
        </div>
        {/* The slide you are on never covers a slide: in the head when it has room, else a row here. */}
        {shown > 1 &&
          (indicatorPlace(width) === "head" && slot ? (
            createPortal(where, slot)
          ) : (
            <div className="pdf-where-row">{where}</div>
          ))}
      </div>
      {large !== null && deck.slides[large] && (
        <PictureViewer
          alt={PPTX_WORDS.slideName(large + 1, deck.totalSlides)}
          content={{
            // The same card, drawn wide: its sizes are shares of its width, so it is the slide
            // larger, its text still text.
            node: (
              <div className="pptx pptx-large">
                <SlideCard
                  slide={deck.slides[large]}
                  aspect={deck.aspect}
                  pictures={pictures}
                  still
                />
              </div>
            ),
            size: { width: LARGE_WIDTH, height: Math.round(LARGE_WIDTH / deck.aspect) },
          }}
          onClose={() => {
            const from = large;
            setLarge(null);
            // Back to the slide it was opened from.
            cardOf(from)?.focus();
          }}
        />
      )}
    </>
  );
}
