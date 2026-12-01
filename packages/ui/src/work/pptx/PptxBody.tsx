// A presentation a bot hands over, in the reader (F-652): read off the page's thread once its bytes
// are in, then drawn as its slides in one continuous scroll, each a card at the deck's own shape with
// its text, pictures and tables at their places, its notes under it. The slide you are on shows in
// the PDF viewer's own indicator, which can be typed to go to another; Page Up, Page Down, Home and
// End move between slides. The slides sit in `.reader-preview > .md`, as a report's text does, so
// Find and the place a file reopens at work on them. A read answered after the reader moved on is
// dropped.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { OpenablePicture } from "../../PictureViewer.tsx";
import type { ArtifactPhase } from "../ArtifactReader.tsx";
import { pictureAddresses } from "../docx/DocxView.tsx";
import { readInWorker, type OfficeWorker } from "../docx/worker.ts";
import { PageWhere } from "../PdfPages.tsx";
import type { Deck, Para, Shape, Slide } from "./pptx.ts";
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
}: {
  shape: Shape;
  pictures: Array<string | null>;
  aspect: number;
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
          <OpenablePicture url={url} alt={shape.alt || PPTX_WORDS.picture} />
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

function SlideView({
  slide,
  number,
  total,
  aspect,
  pictures,
}: {
  slide: Slide;
  number: number;
  total: number;
  aspect: number;
  pictures: Array<string | null>;
}) {
  return (
    <section
      className="pptx-slide"
      role="listitem"
      aria-label={PPTX_WORDS.slideName(number, total)}
      data-slide={number - 1}
    >
      <div
        className="pptx-card"
        style={{ aspectRatio: String(aspect), background: slide.background }}
      >
        {slide.shapes.map((shape, index) => (
          <ShapeView key={index} shape={shape} pictures={pictures} aspect={aspect} />
        ))}
      </div>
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

/** The deck: its line of what it leaves out, its slides, and the slide you are on. */
export function PptxBody({ deck, name }: { deck: Deck; name: string }) {
  const pictures = useMemo(() => pictureAddresses(deck.pictures), [deck]);
  const listRef = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  const shown = deck.slides.length;

  // The slide at the top of the reader's view, as the person scrolls.
  useEffect(() => {
    const list = listRef.current;
    const scroller = list?.closest<HTMLElement>(".work-sections");
    if (!list || !scroller) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const edge = scroller.getBoundingClientRect().top + 48;
        const slides = [...list.querySelectorAll<HTMLElement>(":scope > .pptx-slide")];
        let at = 0;
        slides.forEach((slide, index) => {
          if (slide.getBoundingClientRect().top <= edge) at = index;
        });
        setCurrent(at);
      });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", onScroll);
    };
  }, []);

  const go = (index: number) => {
    const to = Math.max(0, Math.min(shown - 1, index));
    const slides = listRef.current?.querySelectorAll<HTMLElement>(":scope > .pptx-slide");
    slides?.[to]?.scrollIntoView({ block: "start" });
    setCurrent(to);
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

  const left = PPTX_WORDS.left(deck.left);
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
      <div className="reader-preview pptx-deck">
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
            />
          ))}
        </div>
      </div>
      {shown > 1 && (
        <div className="pdf-where-row pptx-where">
          <PageWhere current={current} shown={shown} onGo={go} label={PPTX_WORDS.slide} />
        </div>
      )}
    </>
  );
}
