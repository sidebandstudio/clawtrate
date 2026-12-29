// Outline in the reader's head (F-632): one button, beside Find, that lists the headings of the
// rendered Markdown as the reader drew them and jumps to one. It shows only while a preview with
// two or more headings is drawn, in either reader (`ReaderFind.tsx` places it). The list is a
// menu: arrows move, Enter or Space chooses, Escape or a press outside closes it with focus back
// on the button, and Tab closes it and goes on from the button. Choosing a heading scrolls it to
// the top of the reader and gives it focus. What is listed is in `outline.ts`.

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MutableRefObject,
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
import { headOf, heldHeight, scrollerOf } from "./reader-head.ts";
import "./outline.css";

const HEADINGS = "h1, h2, h3, h4, h5, h6";
/** What a press can give focus to that the outline leaves it on. */
const INTERACTIVE = 'button, a[href], input, textarea, select, [contenteditable="true"]';

/** Room between the top of the reader's view and a heading the outline jumped to, in pixels. */
const GAP = 8;

/**
 * The list's height: at most `MAX_LIST` and half the view, or `MIN_LIST` where half is less, and
 * always kept `EDGE` inside the reader's view, however short that is (#1500).
 */
const MAX_LIST = 420;
const MIN_LIST = 120;
const EDGE = 8;

/** Room between what is held at the top and the list opened under it, in pixels. */
const OVER_GAP = 4;

/** How far Find's bar reaches under the held title row while it is open; 0 when it is closed. */
function findBelow(inside: Element): number {
  const find = inside.closest(".reader")?.querySelector<HTMLElement>(".reader-find");
  return find ? find.offsetHeight + parseFloat(getComputedStyle(find).marginBottom || "0") : 0;
}

/**
 * Cap `list` at `cap` pixels on a whole row: as tall as its rows that fit whole, with its padding,
 * so no row is cut at its edge, and never less than its first row. When rows remain past that, it
 * says so (`data-more`), and its scrollbar shows.
 */
function fitWholeRows(list: HTMLElement, cap: number): void {
  list.style.maxHeight = "none";
  const box = list.getBoundingClientRect();
  const style = getComputedStyle(list);
  const after = parseFloat(style.paddingBottom || "0") + parseFloat(style.borderBottomWidth || "0");
  let fit = box.height;
  if (box.height > cap) {
    // Its padding and border alone, then each row that fits whole under them.
    fit = parseFloat(style.paddingTop || "0") + parseFloat(style.borderTopWidth || "0") + after;
    for (const row of list.children) {
      const bottom = row.getBoundingClientRect().bottom - box.top + after;
      if (bottom > cap && row !== list.firstElementChild) break;
      fit = bottom;
    }
  }
  list.style.maxHeight = `${fit}px`;
  list.toggleAttribute("data-more", list.scrollHeight > list.clientHeight + 0.5);
}

const reducedMotion = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * What is drawn in place of a rendered Markdown preview, such as a Word document (F-650): the
 * reader's head offers its Outline (`useOutline`) as it does a report's.
 */
export function MarkdownOutline({ children }: { text: string; children: ReactNode }) {
  return <div className="reader-preview">{children}</div>;
}

/**
 * Outline while `on` (a rendered Markdown preview is drawn in `bodyRef`), read from the headings
 * drawn there once they are drawn: its button for the reader's head, and the place its list opens
 * in, just above the text, which it moves down while it is open, so it covers none of it; and
 * `start`, which opens the list as the button does (from the head's "More" menu, when the button
 * has folded into it). Both null with fewer than two headings. `drawn` changes whenever the body
 * is drawn from other text.
 */
export function useOutline({
  bodyRef,
  on,
  drawn,
}: {
  bodyRef: RefObject<HTMLDivElement | null>;
  on: boolean;
  drawn: unknown;
}): { button: ReactNode; list: ReactNode; start: () => void; dismiss: () => void } {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  // Kept here, not in the button: the button can fold into "More" while the list stays usable.
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const toggleRef = useRef<() => void>(() => {});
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

  // A jump near the end can need room below the report. Give it back once the reader
  // scrolls above that space, so scrolling down by hand still ends at the last paragraph.
  const paneHeight = useRef(0);
  useLayoutEffect(() => {
    const report = found?.elements[0]?.closest<HTMLElement>("[data-markdown]");
    if (!report) return;
    const scroller = scrollerOf(report);
    const release = () => {
      if (!report.style.marginBottom) return;
      const bottom = scroller.getBoundingClientRect().bottom;
      if (scroller.scrollTop === 0 || report.getBoundingClientRect().bottom >= bottom)
        report.style.marginBottom = "";
    };
    // A shorter pane can scroll past the last paragraph with the old space in place.
    const resize = new ResizeObserver(() => {
      if (scroller.clientHeight < paneHeight.current) report.style.marginBottom = "";
      paneHeight.current = scroller.clientHeight;
    });
    resize.observe(scroller);
    scroller.addEventListener("scrollend", release);
    return () => {
      resize.disconnect();
      scroller.removeEventListener("scrollend", release);
      // Compare hides this same report and restores its scroll position before Outline returns.
      if (!report.closest(".reader-body[hidden]")) report.style.marginBottom = "";
    };
  }, [found]);

  const start = useCallback(() => {
    if (!open) toggleRef.current();
  }, [open]);
  const dismiss = () => setOpen(false);
  if (!found) return { button: null, list: null, start, dismiss };
  return {
    button: (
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
          onClick={() => toggleRef.current()}
        >
          <OutlineIcon />
        </button>
      </span>
    ),
    list: (
      <>
        <div className="reader-outline-slot" ref={setSlot} />
        <OutlineControl
          outline={found.outline}
          elements={found.elements}
          bodyRef={bodyRef}
          slot={slot}
          open={open}
          setOpen={setOpen}
          buttonRef={buttonRef}
          toggleRef={toggleRef}
        />
      </>
    ),
    start,
    dismiss,
  };
}

/**
 * Where the reader scrolls, where its view begins (`GAP` under what is held at its top: the title
 * row, and Find's bar while it is open) and the listed headings' elements; null before the body
 * is drawn.
 */
function placement(body: HTMLElement | null, outline: Outline, elements: HTMLElement[]) {
  if (!body) return null;
  const scroller = scrollerOf(body);
  const top =
    scroller.getBoundingClientRect().top +
    parseFloat(getComputedStyle(scroller).paddingTop || "0") +
    heldHeight(body) +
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

/**
 * Focus back on what opened the list (`from`: Outline, or "More"), while Tab still reaches it in
 * this reader's head; once the head has folded it away, on Outline as the head is now, or on
 * "More" while Outline has folded into it.
 */
function focusBack(
  from: Element | null,
  buttonRef: RefObject<HTMLButtonElement | null>,
  bodyRef: RefObject<HTMLDivElement | null>,
): void {
  const head = headOf(bodyRef.current);
  const opener =
    from instanceof HTMLElement &&
    head?.contains(from) &&
    from.tabIndex >= 0 &&
    !from.matches(":disabled") &&
    from.checkVisibility()
      ? from
      : null;
  (
    opener ??
    buttonRef.current ??
    head?.querySelector<HTMLElement>('[data-testid="reader-more"]')
  )?.focus();
}

function OutlineControl({
  outline,
  elements,
  bodyRef,
  slot,
  open,
  setOpen,
  buttonRef,
  toggleRef,
}: {
  outline: Outline;
  elements: HTMLElement[];
  bodyRef: RefObject<HTMLDivElement | null>;
  /** Where the list opens: above the text, apart from the button in the head. */
  slot: HTMLElement | null;
  /** Whether the list is open, kept by `useOutline` with the button it labels. */
  open: boolean;
  setOpen: (open: boolean) => void;
  /** The head's Outline button; null while it has folded into "More". */
  buttonRef: RefObject<HTMLButtonElement | null>;
  /** Set to this list's open and close, for the button and "More". */
  toggleRef: MutableRefObject<() => void>;
}) {
  /**
   * Where the open list is: in the text's flow, above it, while that place is in view; else (the
   * reader scrolled past it, as after a jump) under the held title row, over the text.
   */
  const [over, setOver] = useState<HTMLElement | null>(null);
  const [current, setCurrent] = useState<number | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // What had focus as the list opened: Outline, or "More" when it was chosen there. The head can
  // fold differently while the list is open, so focus goes back to it, not to what shows now.
  const fromRef = useRef<Element | null>(null);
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
      // Under the held title row, it starts under Find's bar too while that is open.
      if (over) list.style.top = `calc(100% + ${findBelow(body) + OVER_GAP}px)`;
      const top = list.getBoundingClientRect().top;
      const reader = body.closest(".reader")?.getBoundingClientRect().bottom ?? Infinity;
      const view = scrollerOf(body).getBoundingClientRect().bottom;
      // Half the view at most, so the text it moves down still shows under it.
      const half = scrollerOf(body).clientHeight / 2;
      const room = Math.min(reader, view) - top - EDGE;
      fitWholeRows(list, Math.min(MAX_LIST, room, Math.max(MIN_LIST, half)));
    }
    (
      list?.querySelector<HTMLElement>('[aria-current="location"]') ??
      list?.querySelector<HTMLElement>(".menu-item")
    )?.focus();
  }, [open, bodyRef, over]);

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
          focusBack(fromRef.current, buttonRef, bodyRef);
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
  }, [open, setOpen, buttonRef, bodyRef]);

  const toggle = () => {
    if (!open) {
      fromRef.current = document.activeElement;
      setCurrent(sectionAt(placed()));
      const now = placed();
      const head = headOf(bodyRef.current);
      const inView =
        slot !== null &&
        now !== null &&
        slot.getBoundingClientRect().top >= now.top - GAP - 1 &&
        slot.getBoundingClientRect().top < now.scroller.getBoundingClientRect().bottom - MIN_LIST;
      setOver(inView ? null : head);
    }
    setOpen(!open);
  };
  // The button and "More" open and close the list through this, as it is after each render.
  useLayoutEffect(() => {
    toggleRef.current = toggle;
  });

  const close = () => {
    setOpen(false);
    focusBack(fromRef.current, buttonRef, bodyRef);
  };

  const choose = (index: number) => {
    // Closed first, so the text is where it stays, then measured.
    flushSync(() => setOpen(false));
    const now = placed();
    const heading = now?.listed[index];
    if (!now || !heading) return;
    const headingTop = heading.getBoundingClientRect().top;
    const top = now.scroller.scrollTop + headingTop - now.top;
    const report = heading.closest<HTMLElement>("[data-markdown]");
    if (report) {
      const room = now.scroller.getBoundingClientRect().bottom - now.top;
      const remaining = report.getBoundingClientRect().bottom - headingTop;
      report.style.marginBottom = room > remaining ? `${room - remaining}px` : "";
    }
    now.scroller.scrollTo({
      top,
      behavior: reducedMotion() ? "instant" : "smooth",
    });
    // Reading, and a screen reader, go on from the heading.
    if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
    heading.focus({ preventScroll: true });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key === "Escape" || event.key === "Tab") {
      // Tab goes on as usual, from the button focus is back on (#1500).
      if (event.key === "Escape") event.preventDefault();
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
    <>
      {open &&
        (over ?? slot) &&
        createPortal(
          <ul
            ref={listRef}
            className="menu reader-outline-list"
            data-over={over ? true : undefined}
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
          (over ?? slot)!,
        )}
    </>
  );
}
