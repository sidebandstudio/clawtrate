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
 * under it, its height for Find, and whether its buttons take a line of their own. They do when
 * the whole name and the buttons cannot sit on one line, at whatever width the reader has and
 * whatever the name says: measured from the name's own width, never from a fixed width, again as
 * the row is resized or its name changes. A name longer than a whole line is then cut at its end.
 * `drawn` changes whenever the reader draws other content.
 */
export function useHeldHead(
  headingRef: RefObject<HTMLHeadingElement | null>,
  drawn: unknown,
): void {
  useEffect(() => {
    const name = headingRef.current;
    const head = name?.parentElement;
    const reader = head?.closest<HTMLElement>(".reader");
    if (!name || !head?.classList.contains("files-head") || !reader) return;
    const scroller = scrollerOf(reader);
    const held = () => {
      // Held: the row has left its own place at the reader's top, so text is under it.
      head.toggleAttribute(
        "data-held",
        head.getBoundingClientRect().top - reader.getBoundingClientRect().top > 0.5,
      );
    };
    const fit = () => {
      const gap = parseFloat(getComputedStyle(head).columnGap || "0") || 0;
      const others = [...head.children].filter(
        (child): child is HTMLElement => child !== name && child instanceof HTMLElement,
      );
      // Every control's own width (a list opened under the row takes none), and the name's whole.
      const controls = others
        .flatMap((each) =>
          getComputedStyle(each).display === "contents"
            ? [...each.children].filter(
                (inner): inner is HTMLElement =>
                  inner instanceof HTMLElement && getComputedStyle(inner).position !== "absolute",
              )
            : getComputedStyle(each).position === "absolute"
              ? []
              : [each],
        )
        .reduce((sum, each) => sum + each.offsetWidth + gap, 0);
      // The name's text at its own width, whatever box it is drawn in now.
      const text = document.createRange();
      text.selectNodeContents(name);
      const needed = controls + Math.ceil(text.getBoundingClientRect().width);
      head.toggleAttribute("data-stack", needed > head.clientWidth + 0.5);
      reader.style.setProperty("--reader-head", `${head.offsetHeight}px`);
    };
    const update = () => {
      fit();
      held();
    };
    update();
    scroller.addEventListener("scroll", held, { passive: true });
    const resized = new ResizeObserver(update);
    resized.observe(head);
    const changed = new MutationObserver(update);
    changed.observe(head, { childList: true, characterData: true, subtree: true });
    return () => {
      scroller.removeEventListener("scroll", held);
      resized.disconnect();
      changed.disconnect();
      head.removeAttribute("data-held");
      head.removeAttribute("data-stack");
      reader.style.removeProperty("--reader-head");
    };
  }, [headingRef, drawn]);
}
