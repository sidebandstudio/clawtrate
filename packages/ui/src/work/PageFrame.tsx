// A page a bot handed over, drawn in its fence (docs/design/work-pane.md, "Drawing a
// bot's HTML"): a frame with `sandbox=""` and nothing allowed, fed only the cleaned page
// (`pageDocument`) as `srcdoc`, so its origin is opaque and nothing in it runs. The app's
// page refuses every framed address, and the desktop app refuses every request a frame
// makes. Frames are few: at most `MAX_LIVE_PAGE_FRAMES` in a conversation are alive.

import { MAX_LIVE_PAGE_FRAMES } from "@clawtrate/core";
import { useEffect, useMemo, useReducer, useState } from "react";
import { pageDocument, type PreparedPage } from "./page.ts";

/** The frames alive now, one token each: never more than `MAX_LIVE_PAGE_FRAMES`. */
const alive = new Map<symbol, () => void>();
/** Frames on screen waiting for room, each told to try again when a frame goes. */
const waiting = new Set<() => void>();

/**
 * Whether this frame may be alive: it is on screen and has room. A frame that leaves the
 * screen or goes gives its room to one that waits.
 */
export function useLiveFrame(onScreen: boolean, expanded = false): boolean {
  const [token] = useState(() => Symbol("page frame"));
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!onScreen) return;
    const take = () => {
      if (alive.has(token)) return;
      if (alive.size >= MAX_LIVE_PAGE_FRAMES) {
        if (!expanded) return;
        // An expanded page covers all inline ones. Let it claim a slot even when
        // the rest of the conversation is still inside the viewport.
        alive.values().next().value?.();
      }
      alive.set(token, () => {
        alive.delete(token);
        waiting.add(take);
        redraw();
      });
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
  }, [onScreen, token, expanded]);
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

/**
 * A page made ready for its frame, only while `html` is given. Where there is no `DOMParser`
 * (a page drawn on a server, in a test) the frame is ready and stays empty.
 */
export function usePreparedPage(html: string | null): PreparedPage | null {
  return useMemo(
    () =>
      html === null
        ? null
        : typeof DOMParser === "undefined"
          ? { status: "ready", srcdoc: "" }
          : pageDocument(html),
    [html],
  );
}

/** The page in its frame, as `usePreparedPage` made it. `title` names it for a screen reader. */
export function PageFrame({ srcdoc, title }: { srcdoc: string; title: string }) {
  return (
    <iframe
      className="page-frame"
      data-testid="page-frame"
      sandbox=""
      srcDoc={srcdoc || undefined}
      title={title}
      referrerPolicy="no-referrer"
    />
  );
}
