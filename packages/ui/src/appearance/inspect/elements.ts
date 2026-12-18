// The resolver's element adapter (resolve.ts) on the page's own DOM: matching, inline style,
// container queries, the parts a color shows on, and their boxes as shown. What it measures is kept
// for one scan only (`scan`), so a resize or a moved pane between scans is measured again. A box
// under one CSS pixel either way is no use: no ring can be drawn round it.

import { containerQueryHolds, declaredIn, type ColorProperty } from "./record.ts";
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

/** Whether a color as the browser computes it draws nothing: transparent, or no opacity. */
export function seeThrough(value: string): boolean {
  const text = value.trim().toLowerCase();
  if (text === "" || text === "transparent") return true;
  if (/^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/.test(text)) return true;
  const alpha =
    /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(.*(?:,|\/)\s*(-?[\d.]+)(%?)\s*\)$/.exec(text);
  return alpha !== null && Number(alpha[1]) <= 0;
}

/** A border side's own width and style properties. */
const SIDE = /^border-(top|right|bottom|left)-color$/;

export function domElements(document: Document): ShownElements<Element> {
  const view = document.defaultView!;
  let styles = new Map<Element, CSSStyleDeclaration>();
  const style = (element: Element) => {
    let found = styles.get(element);
    if (!found) styles.set(element, (found = view.getComputedStyle(element)));
    return found;
  };
  /** What each scrolling or clipping ancestor leaves of the window: its padding box. */
  let clips = new Map<Element, Rect>();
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

  /** Whether the element is shown at all: rendered, visible and not wholly transparent. */
  const shown = (element: Element) =>
    element.isConnected &&
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  /** A box clipped to what the element's scrolling ancestors and the window leave; null under 1px. */
  const clipped = (element: Element, rect: Rect): Box | null => {
    const left = clip(rect, clipOf(element.parentElement ?? element));
    const width = left.right - left.left;
    const height = left.bottom - left.top;
    if (width < 1 || height < 1) return null;
    return { x: left.left, y: left.top, width, height };
  };

  return {
    scan() {
      styles = new Map();
      clips = new Map();
    },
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
        else if (node.nodeType === view.Node.TEXT_NODE && node.textContent?.trim())
          part = node.parentElement;
        if (part && !seen.has(part)) {
          seen.add(part);
          yield part;
        }
      }
    },
    blockOf(element) {
      let part = element;
      while (part.parentElement && INLINE.has(style(part).display)) part = part.parentElement;
      return part;
    },
    box(element, hug) {
      if (!shown(element)) return null;
      if (!hug || element instanceof view.SVGElement)
        return clipped(element, element.getBoundingClientRect());
      // Only its own text: a child's text in another color, or hidden, is that child's.
      let around: Rect | null = null;
      for (const node of element.childNodes) {
        if (node.nodeType !== view.Node.TEXT_NODE || !node.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        around = around
          ? {
              left: Math.min(around.left, rect.left),
              top: Math.min(around.top, rect.top),
              right: Math.max(around.right, rect.right),
              bottom: Math.max(around.bottom, rect.bottom),
            }
          : rect;
      }
      return around ? clipped(element, around) : null;
    },
    styled: () => document.querySelectorAll("[style]"),
    drawn(element, property: ColorProperty) {
      const computed = style(element);
      const side = SIDE.exec(property)?.[1];
      if (side) {
        const lineStyle = computed.getPropertyValue(`border-${side}-style`);
        return (
          lineStyle !== "none" &&
          lineStyle !== "hidden" &&
          parseFloat(computed.getPropertyValue(`border-${side}-width`)) > 0
        );
      }
      if (property === "outline-color")
        return computed.outlineStyle !== "none" && parseFloat(computed.outlineWidth) > 0;
      if (property === "box-shadow") return computed.boxShadow !== "none";
      if (property === "text-decoration-color") return computed.textDecorationLine !== "none";
      // A caret shows only in the field that has the focus.
      if (property === "caret-color")
        return (
          document.activeElement === element &&
          (element.matches("input, textarea") || (element as HTMLElement).isContentEditable)
        );
      if (property === "background-image") return computed.backgroundImage !== "none";
      return true;
    },
    showsPseudo(element, pseudo) {
      if (pseudo === "placeholder") {
        try {
          return element.matches(":placeholder-shown");
        } catch {
          return false;
        }
      }
      if (pseudo === "marker") return style(element).display === "list-item";
      if (pseudo === "first-line" || pseudo === "first-letter") return true;
      const own = view.getComputedStyle(element, `::${pseudo}`);
      return own.content !== "none" && own.content !== "normal" && own.display !== "none";
    },
    visible(token) {
      return !seeThrough(view.getComputedStyle(document.documentElement).getPropertyValue(token));
    },
  };
}
