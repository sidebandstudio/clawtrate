// A page a bot handed over, drawn in its fence (docs/design/work-pane.md, "Drawing a
// bot's HTML"): a frame with `sandbox=""` and nothing allowed, fed only the cleaned page
// (`pageDocument`) as `srcdoc`, so its origin is opaque and nothing in it runs. The app's
// page refuses every framed address, and the desktop app refuses every request a frame
// makes. Frames are few: at most `MAX_LIVE_PAGE_FRAMES` in a conversation are alive.

import { MAX_LIVE_PAGE_FRAMES } from "@clawtrate/core";
import { useEffect, useMemo, useReducer, useState } from "react";
import { pageDocument } from "./page.ts";

/** The frames alive now, one token each: never more than `MAX_LIVE_PAGE_FRAMES`. */
const alive = new Set<symbol>();
/** Frames on screen waiting for room, each told to try again when a frame goes. */
const waiting = new Set<() => void>();

/**
 * Whether this frame may be alive: it is on screen and has room. A frame that leaves the
 * screen or goes gives its room to one that waits.
 */
export function useLiveFrame(onScreen: boolean): boolean {
  const [token] = useState(() => Symbol("page frame"));
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!onScreen) return;
    const take = () => {
      if (alive.has(token) || alive.size >= MAX_LIVE_PAGE_FRAMES) return;
      alive.add(token);
      waiting.delete(take);
      redraw();
    };
    waiting.add(take);
    take();
    return () => {
      waiting.delete(take);
      if (!alive.delete(token)) return;
      for (const next of [...waiting]) next();
      redraw();
    };
  }, [onScreen, token]);
  return onScreen && alive.has(token);
}

/** Whether an element is on screen, any part of it; false until it has been seen. */
export function useOnScreen<T extends Element>(): [boolean, (element: T | null) => void] {
  const [element, setElement] = useState<T | null>(null);
  // Where nothing can tell, it counts as on screen.
  const [onScreen, setOnScreen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) =>
      setOnScreen(entries.some((entry) => entry.isIntersecting)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [onScreen, setElement];
}

/** The page in its frame. `title` names the frame for a screen reader. */
export function PageFrame({ html, title }: { html: string; title: string }) {
  // Where there is no `DOMParser` (a page drawn on a server, in a test) the frame stays empty.
  const srcdoc = useMemo(
    () => (typeof DOMParser === "undefined" ? undefined : pageDocument(html)),
    [html],
  );
  return (
    <iframe
      className="page-frame"
      data-testid="page-frame"
      sandbox=""
      srcDoc={srcdoc}
      title={title}
      referrerPolicy="no-referrer"
    />
  );
}
