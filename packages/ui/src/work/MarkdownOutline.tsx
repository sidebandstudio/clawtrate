// Outline in the reader's head (F-632): one button, beside Find, that lists the headings of the
// rendered Markdown as the reader drew them and jumps to one. It shows only while a preview with
// two or more headings is drawn, in either reader (`ReaderFind.tsx` places it). The list is a
// menu: arrows move, Enter or Space chooses, Escape or a press outside closes it with focus back
// on the button. Choosing a heading scrolls it to the top of the reader and gives it focus. What
// is listed is in `outline.ts`.

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { OutlineIcon } from "../icons.tsx";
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

/** Room between the top of the reader's view and a heading the outline jumped to, in pixels. */
const GAP = 8;

/** The list's height: at most `MAX_LIST`, kept `EDGE` inside the reader's view, at least `MIN_LIST`. */
const MAX_LIST = 420;
const MIN_LIST = 120;
const EDGE = 8;

const reducedMotion = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * Outline while `on` (a rendered Markdown preview is drawn in `bodyRef`), read from the headings
 * drawn there once they are drawn: its button for the reader's head, and the place its list opens
 * in, just above the text, which it moves down while it is open, so it covers none of it. Both
 * null with fewer than two headings. `drawn` changes whenever the body is drawn from other text.
 */
export function useOutline({
  bodyRef,
  on,
  drawn,
}: {
  bodyRef: RefObject<HTMLDivElement | null>;
  on: boolean;
  drawn: unknown;
}): { button: ReactNode; list: ReactNode } {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [found, setFound] = useState<{ outline: Outline; elements: HTMLElement[] } | null>(null);
  useLayoutEffect(() => {
    const preview = on ? bodyRef.current?.querySelector<HTMLElement>(".reader-preview") : null;
    const elements = preview ? [...preview.querySelectorAll<HTMLElement>(HEADINGS)] : [];
    const outline = outlineOf(
      elements.map((element) => ({
        level: Number(element.tagName.slice(1)),
        text: element.textContent ?? "",
      })),
    );
    setFound(outline ? { outline, elements } : null);
  }, [on, drawn, bodyRef]);
  if (!found) return { button: null, list: null };
  return {
    button: (
      <OutlineControl
        outline={found.outline}
        elements={found.elements}
        bodyRef={bodyRef}
        slot={slot}
      />
    ),
    list: <div className="reader-outline-slot" ref={setSlot} />,
  };
}

/**
 * Where the reader scrolls, where its view begins (`GAP` under its top, and under Find's bar while
 * it is held there) and the listed headings' elements; null before the body is drawn.
 */
function placement(body: HTMLElement | null, outline: Outline, elements: HTMLElement[]) {
  if (!body) return null;
  const scroller = scrollerOf(body);
  const find = body.closest(".reader")?.querySelector<HTMLElement>(".reader-find");
  const held = find
    ? find.offsetHeight + parseFloat(getComputedStyle(find).marginBottom || "0")
    : 0;
  const top =
    scroller.getBoundingClientRect().top +
    parseFloat(getComputedStyle(scroller).paddingTop || "0") +
    held +
    GAP;
  // The open list moves the text down by its own height: where each heading is once it closes.
  const slot = body.closest(".reader")?.querySelector<HTMLElement>(".reader-outline-slot");
  const shift = slot ? slot.offsetHeight : 0;
  return { scroller, top, shift, listed: outline.entries.map((entry) => elements[entry.at]) };
}

/**
 * Which listed heading begins the section at the top of the view now; above every heading, the
 * first, while it is in view (the reader is at the report's start).
 */
function sectionAt(placed: ReturnType<typeof placement>): number | null {
  if (!placed) return null;
  const tops = placed.listed.map(
    (element) => (element?.getBoundingClientRect().top ?? Infinity) - placed.shift,
  );
  const current = currentEntry(tops, placed.top);
  if (current !== null) return current;
  return (tops[0] ?? Infinity) < placed.scroller.getBoundingClientRect().bottom ? 0 : null;
}

function OutlineControl({
  outline,
  elements,
  bodyRef,
  slot,
}: {
  outline: Outline;
  elements: HTMLElement[];
  bodyRef: RefObject<HTMLDivElement | null>;
  /** Where the list opens: above the text, apart from the button in the head. */
  slot: HTMLElement | null;
}) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<number | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const noteId = useId();
  const cut = outlineCut(outline);

  const placed = () => placement(bodyRef.current, outline, elements);

  // While the list is open it keeps marking the section at the top, as the view moves.
  useEffect(() => {
    const body = bodyRef.current;
    if (!open || !body) return;
    const scroller = scrollerOf(body);
    const mark = () => setCurrent(sectionAt(placement(bodyRef.current, outline, elements)));
    scroller.addEventListener("scroll", mark, { passive: true });
    return () => scroller.removeEventListener("scroll", mark);
  }, [open, bodyRef, outline, elements]);

  // Opened, it stays inside the reader and the part of it in view, scrolling inside itself past
  // that; focus goes to the section marked, or else the first heading.
  useLayoutEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const body = bodyRef.current;
    if (list && body) {
      const top = list.getBoundingClientRect().top;
      const reader = body.closest(".reader")?.getBoundingClientRect().bottom ?? Infinity;
      const view = scrollerOf(body).getBoundingClientRect().bottom;
      // Half the view at most, so the text it moves down still shows under it.
      const half = scrollerOf(body).clientHeight / 2;
      const room = Math.min(reader, view) - top - EDGE;
      list.style.maxHeight = `${Math.max(MIN_LIST, Math.min(MAX_LIST, half, room))}px`;
    }
    (
      list?.querySelector<HTMLElement>('[aria-current="location"]') ??
      list?.querySelector<HTMLElement>(".menu-item")
    )?.focus();
  }, [open, bodyRef]);

  // A press outside the list and the control closes it, with nothing changed, once the pointer is
  // released: a selection being made by dragging goes on undisturbed, and is kept.
  useEffect(() => {
    if (!open) return;
    let outside = false;
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (listRef.current?.contains(target) || buttonRef.current?.contains(target));
    const onDown = (event: PointerEvent) => {
      outside = !inside(event.target);
    };
    const onUp = () => {
      if (!outside) return;
      outside = false;
      setOpen(false);
      // Once the press has placed focus: unless it went to a control or a field, or the press
      // selected text, it comes back.
      requestAnimationFrame(() => {
        const active = document.activeElement;
        const selected = !(document.getSelection()?.isCollapsed ?? true);
        if (!selected && (!(active instanceof HTMLElement) || !active.matches(INTERACTIVE)))
          buttonRef.current?.focus();
      });
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("pointercancel", onUp, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onUp, true);
    };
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
    // Closed first, so the text is where it stays, then measured.
    flushSync(() => setOpen(false));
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
    <span className="reader-outline">
      <button
        ref={buttonRef}
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label="Outline"
        title="Outline"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="reader-outline"
        onClick={toggle}
      >
        <OutlineIcon />
      </button>
      {open &&
        slot &&
        createPortal(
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
          </ul>,
          slot,
        )}
    </span>
  );
}
