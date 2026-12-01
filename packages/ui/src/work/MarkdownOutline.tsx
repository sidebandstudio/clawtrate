// A handed-over Markdown file's preview with its outline (F-632): one control, "Outline", over
// the rendered text, that lists the headings as the reader drew them and jumps to one. It shows
// only when the preview has two or more headings. The list is a menu: arrows move, Enter or Space
// chooses, Escape or a press outside closes it with focus back on the control. Choosing a heading
// scrolls it to the top of the reader and gives it focus. What is listed is in `outline.ts`.

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { ChevronIcon } from "../icons.tsx";
import { Markdown } from "../Markdown.tsx";
import {
  currentEntry,
  entryName,
  moveFocus,
  outlineCut,
  outlineOf,
  type Outline,
} from "./outline.ts";
import "./outline.css";

const HEADINGS = "h1, h2, h3, h4, h5, h6";
/** What a press can give focus to that the outline leaves it on. */
const INTERACTIVE = 'button, a[href], input, textarea, select, [contenteditable="true"]';

/** The element that scrolls the reader: the nearest one above `from` that scrolls up and down. */
function scrollerOf(from: HTMLElement): HTMLElement {
  for (let at = from.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (overflowY === "auto" || overflowY === "scroll") return at;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/** Room between the control's row and a heading the outline jumped to, past the row's fade, in pixels. */
const GAP = 10;

const reducedMotion = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * The rendered Markdown, with Outline over it when it has two or more headings. `children` draws
 * something else in the same place instead, such as a Word document (F-650); `text` then names
 * what is drawn, so the outline is read again when it changes.
 */
export function MarkdownOutline({ text, children }: { text: string; children?: ReactNode }) {
  const previewRef = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<{ outline: Outline; elements: HTMLElement[] } | null>(null);
  // Read from what the reader drew, once it is drawn: the headings it drew, as text.
  useLayoutEffect(() => {
    const preview = previewRef.current;
    const elements = preview ? [...preview.querySelectorAll<HTMLElement>(HEADINGS)] : [];
    const outline = outlineOf(
      elements.map((element) => ({
        level: Number(element.tagName.slice(1)),
        text: element.textContent ?? "",
      })),
    );
    setDrawn(outline ? { outline, elements } : null);
  }, [text]);
  return (
    <div className="reader-outlined">
      {drawn && (
        <OutlineControl outline={drawn.outline} elements={drawn.elements} previewRef={previewRef} />
      )}
      <div className="reader-preview" ref={previewRef}>
        {children ?? <Markdown text={text} />}
      </div>
    </div>
  );
}

/**
 * Where the reader scrolls, where its view begins (`GAP` under the control's row, once it holds at
 * the top) and the listed headings' elements; null before the preview is drawn.
 */
function placement(
  preview: HTMLElement | null,
  row: HTMLElement | null,
  outline: Outline,
  elements: HTMLElement[],
) {
  if (!preview) return null;
  const scroller = scrollerOf(preview);
  // What is held at the top: Find's bar while it is open (the row then scrolls with the text), or
  // else the row, once it holds there, wherever it is drawn now.
  const find = preview.closest(".reader")?.querySelector<HTMLElement>(".reader-find");
  const held = find
    ? find.offsetHeight + parseFloat(getComputedStyle(find).marginBottom || "0")
    : (row?.offsetHeight ?? 0);
  const top =
    scroller.getBoundingClientRect().top +
    parseFloat(getComputedStyle(scroller).paddingTop || "0") +
    held +
    GAP;
  return { scroller, top, listed: outline.entries.map((entry) => elements[entry.at]) };
}

/** Which listed heading begins the section at the top of the view now. */
const sectionAt = (placed: ReturnType<typeof placement>) =>
  placed
    ? currentEntry(
        placed.listed.map((element) => element?.getBoundingClientRect().top ?? Infinity),
        placed.top,
      )
    : null;

function OutlineControl({
  outline,
  elements,
  previewRef,
}: {
  outline: Outline;
  elements: HTMLElement[];
  previewRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<number | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const noteId = useId();
  const cut = outlineCut(outline);

  const placed = () => placement(previewRef.current, rowRef.current, outline, elements);

  // While the list is open it keeps marking the section at the top, as the view moves.
  useEffect(() => {
    const preview = previewRef.current;
    if (!open || !preview) return;
    const scroller = scrollerOf(preview);
    const mark = () =>
      setCurrent(sectionAt(placement(previewRef.current, rowRef.current, outline, elements)));
    scroller.addEventListener("scroll", mark, { passive: true });
    return () => scroller.removeEventListener("scroll", mark);
  }, [open, previewRef, outline, elements]);

  // Opened, focus goes to the section marked, or else the first heading.
  useLayoutEffect(() => {
    if (!open) return;
    const list = listRef.current;
    (
      list?.querySelector<HTMLElement>('[aria-current="location"]') ??
      list?.querySelector<HTMLElement>(".menu-item")
    )?.focus();
  }, [open]);

  // A press outside the list and the control closes it, with nothing changed.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (listRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
      // Once the press has placed focus: unless it went to a control or a field, it comes back.
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement) || !active.matches(INTERACTIVE))
          buttonRef.current?.focus();
      });
    };
    document.addEventListener("pointerdown", onPointer, true);
    return () => document.removeEventListener("pointerdown", onPointer, true);
  }, [open]);

  const toggle = () => {
    if (!open) setCurrent(sectionAt(placed()));
    setOpen(!open);
  };

  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  const choose = (index: number) => {
    setOpen(false);
    const now = placed();
    const heading = now?.listed[index];
    if (!now || !heading) return;
    now.scroller.scrollTo({
      top: now.scroller.scrollTop + heading.getBoundingClientRect().top - now.top,
      behavior: reducedMotion() ? "instant" : "smooth",
    });
    // Reading, and a screen reader, go on from the heading.
    if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
    heading.focus({ preventScroll: true });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>(".menu-item") ?? [])];
    const next = moveFocus(
      event.key,
      items.indexOf(document.activeElement as HTMLElement),
      items.length,
    );
    if (next === null) return;
    // Only focus moves: the view and the mark stay as they are.
    event.preventDefault();
    event.stopPropagation();
    items[next]?.focus();
  };

  return (
    <div className="reader-outline" ref={rowRef}>
      <button
        ref={buttonRef}
        type="button"
        className="button reader-outline-button"
        data-size="sm"
        data-variant="quiet"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="reader-outline"
        onClick={toggle}
      >
        Outline
        <ChevronIcon />
      </button>
      {open && (
        <ul
          ref={listRef}
          className="menu reader-outline-list"
          role="menu"
          aria-label="Outline"
          aria-describedby={cut ? noteId : undefined}
          onKeyDown={onKeyDown}
        >
          {outline.entries.map((entry, index) => (
            <li key={entry.at} role="none">
              <button
                type="button"
                className="menu-item reader-outline-item"
                role="menuitem"
                tabIndex={-1}
                aria-label={entryName(entry)}
                aria-current={current === index ? "location" : undefined}
                style={{ paddingLeft: 10 + entry.indent * 14 }}
                onClick={() => choose(index)}
              >
                <span className="reader-outline-text">{entry.text}</span>
              </button>
            </li>
          ))}
          {cut && (
            <li id={noteId} className="menu-label reader-outline-cut" role="none">
              {cut}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
