import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * Layout thresholds, shared with the stylesheet's container queries, so the
 * layout and the behaviour that depends on it switch at the same width.
 */
/** Below this width of `.app`, one pane shows at a time (app.css: `@container app (max-width: 687px)`). */
export const ONE_PANE_BELOW = 688;
/** At this width of `.main-pane` and above, Work docks (app.css: `@container main (min-width: 960px)`). */
export const DOCK_FROM = 960;

/** Observe only the part of a width the caller uses. A drag within a layout
 * shouldn't render the whole shell for every pixel the divider travels. */
function useWidthValue<T>(ref: RefObject<HTMLElement | null>, select: (width: number) => T) {
  const [value, setValue] = useState<T | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setValue(select(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, select]);
  return value;
}

const pixels = (width: number) => width;
const mainLayout = (width: number) =>
  width < 520 ? "narrow" : width < DOCK_FROM ? "drawer" : "docked";

export function useElementWidth(ref: RefObject<HTMLElement | null>): number | null {
  return useWidthValue(ref, pixels);
}

export function useMainLayout(ref: RefObject<HTMLElement | null>) {
  return useWidthValue(ref, mainLayout);
}
