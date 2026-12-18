// The resolver's element adapter (resolve.ts) on the page's own DOM: matching, inline style,
// container queries, the parts a color shows on, and their boxes as shown.

import { containerQueryHolds, declaredIn } from "./record.ts";
import type { Box, ShownElements } from "./resolve.ts";

type Rect = { left: number; top: number; right: number; bottom: number };

const clip = (a: Rect, b: Rect): Rect => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});

/** Displays whose text belongs to the block around them. */
const INLINE = new Set(["inline", "contents"]);

export function domElements(document: Document): ShownElements<Element> {
  const view = document.defaultView!;
  const styles = new Map<Element, CSSStyleDeclaration>();
  const style = (element: Element) => {
    let found = styles.get(element);
    if (!found) styles.set(element, (found = view.getComputedStyle(element)));
    return found;
  };
  /** What each scrolling or clipping ancestor leaves of the window: its padding box. */
  const clips = new Map<Element, Rect>();
  const clipOf = (element: Element): Rect => {
    let found = clips.get(element);
    if (found) return found;
    const parent = element.parentElement;
    found = parent
      ? clipOf(parent)
      : { left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight };
    const { overflowX, overflowY } = style(element);
    if (overflowX !== "visible" || overflowY !== "visible") {
      const rect = element.getBoundingClientRect();
      const left = rect.left + element.clientLeft;
      const top = rect.top + element.clientTop;
      found = clip(found, {
        left,
        top,
        right: left + (element.clientWidth || rect.width),
        bottom: top + (element.clientHeight || rect.height),
      });
    }
    clips.set(element, found);
    return found;
  };

  return {
    matches(element, selector) {
      try {
        return element.matches(selector);
      } catch {
        return false; // a selector this browser doesn't know matches nothing here either
      }
    },
    parent: (element) => element.parentElement,
    keys(element) {
      const keys = [...element.classList].map((name) => `.${name}`);
      if (element.id) keys.push(`#${element.id}`);
      keys.push(element.localName.toLowerCase());
      return keys;
    },
    inline(element, property) {
      const own = (element as HTMLElement).style;
      return own ? declaredIn(own, property) : null;
    },
    holds(element, { name, query }) {
      for (let at = element.parentElement; at; at = at.parentElement) {
        const { containerType, containerName } = style(at);
        if (!/size/.test(containerType)) continue;
        if (name && !containerName.split(/\s+/).includes(name)) continue;
        const { paddingLeft, paddingRight, paddingTop, paddingBottom } = style(at);
        const width = at.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
        const height = at.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
        return containerQueryHolds(query, { width, height });
      }
      return false;
    },
    select(selector) {
      try {
        return document.querySelectorAll(selector);
      } catch {
        return [];
      }
    },
    *marks(element) {
      if (element instanceof view.SVGElement) {
        yield element;
        return;
      }
      const seen = new Set<Element>();
      // An icon is one part: what is drawn inside it is not walked.
      const walker = document.createTreeWalker(
        element,
        view.NodeFilter.SHOW_ELEMENT | view.NodeFilter.SHOW_TEXT,
        (node) =>
          node.parentNode instanceof view.SVGElement
            ? view.NodeFilter.FILTER_REJECT
            : view.NodeFilter.FILTER_ACCEPT,
      );
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        let part: Element | null = null;
        if (node instanceof view.SVGSVGElement) part = node;
        else if (node.nodeType === view.Node.TEXT_NODE && node.textContent?.trim()) {
          part = node.parentElement!;
          while (part !== element && INLINE.has(style(part).display)) part = part.parentElement!;
        }
        if (part && !seen.has(part)) {
          seen.add(part);
          yield part;
        }
      }
    },
    box(element, hug) {
      if (!element.isConnected) return null;
      if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
        return null;
      let rect: Rect = element.getBoundingClientRect();
      if (hug && !(element instanceof view.SVGElement)) {
        const range = document.createRange();
        range.selectNodeContents(element);
        rect = range.getBoundingClientRect();
      }
      const shown = clip(rect, clipOf(element.parentElement ?? element));
      const width = shown.right - shown.left;
      const height = shown.bottom - shown.top;
      if (width < 1 || height < 1) return null;
      return { x: shown.left, y: shown.top, width, height } satisfies Box;
    },
  };
}
