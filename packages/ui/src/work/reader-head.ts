// The reader's title row held at the top while the text scrolls, in both readers (F-629, F-630,
// F-632): the name and its buttons stay in reach after a jump or a long scroll. The row itself is
// held by `reader-head.css`; this says when text is under it (its hairline) and how tall it is, so
// Find's bar is held just under it and a jump lands below both.

import { useEffect, type RefObject } from "react";
import "./reader-head.css";

/** The element that scrolls the reader: the nearest one above `from` that scrolls up and down. */
export function scrollerOf(from: HTMLElement): HTMLElement {
  for (let at = from.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (overflowY === "auto" || overflowY === "scroll") return at;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/** The reader's title row, from anything inside the reader. */
export const headOf = (inside: Element | null | undefined): HTMLElement | null =>
  inside?.closest(".reader")?.querySelector<HTMLElement>(":scope > .files-head") ?? null;

/**
 * How much of the reader's view the held title row and Find's bar cover, from the top of the
 * view's content: what a jump or a match brought into view must clear.
 */
export function heldHeight(inside: Element | null | undefined): number {
  const head = headOf(inside);
  const find = inside?.closest(".reader")?.querySelector<HTMLElement>(".reader-find");
  const bar = find ? find.offsetHeight + parseFloat(getComputedStyle(find).marginBottom || "0") : 0;
  return (head?.offsetHeight ?? 0) + bar;
}

/**
 * The reader's title row while it is shown (`headingRef`, its name): its hairline while text is
 * under it, and its height, so Find's bar is held just under it and anything of the file brought
 * into view (a plain jump, a link to a part of it, the browser's own) stops below it, by the
 * `scroll-margin-top` `reader-head.css` gives the body's content (`--reader-jump`). Only the
 * file's content has it: what is held at the top (the row, Find's bar, the outline) has none, so
 * focusing it never scrolls. Find's match and the outline place themselves by hand and reopening
 * restores its own place; none of those reads the margin, so nothing adds up. `drawn` changes
 * whenever the reader draws other content.
 */
export function useHeldHead(
  headingRef: RefObject<HTMLHeadingElement | null>,
  drawn: unknown,
): void {
  useEffect(() => {
    const head = headingRef.current?.parentElement;
    const reader = head?.closest<HTMLElement>(".reader");
    if (!head?.classList.contains("files-head") || !reader) return;
    const scroller = scrollerOf(reader);
    const held = () => {
      // Held: the row has left its own place at the reader's top, so text is under it.
      head.toggleAttribute(
        "data-held",
        head.getBoundingClientRect().top - reader.getBoundingClientRect().top > 0.5,
      );
    };
    const update = () => {
      reader.style.setProperty("--reader-head", `${head.offsetHeight}px`);
      // The row is held at the top of the scroller's padding: a jump stops at its foot.
      const padding = parseFloat(getComputedStyle(scroller).paddingTop || "0");
      reader.style.setProperty("--reader-jump", `${padding + head.offsetHeight}px`);
      held();
    };
    update();
    scroller.addEventListener("scroll", held, { passive: true });
    const resized = new ResizeObserver(update);
    resized.observe(head);
    return () => {
      scroller.removeEventListener("scroll", held);
      resized.disconnect();
      head.removeAttribute("data-held");
      reader.style.removeProperty("--reader-head");
      reader.style.removeProperty("--reader-jump");
    };
  }, [headingRef, drawn]);
}
