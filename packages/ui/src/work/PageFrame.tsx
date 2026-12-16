// A page a bot handed over, drawn in its fence (docs/design/work-pane.md, "Drawing a
// bot's HTML"): a frame with `sandbox=""` and nothing allowed, fed only the cleaned page
// (`pageDocument`) as `srcdoc`, so its origin is opaque and nothing in it runs. The app's
// page refuses every framed address, and the desktop app refuses every request a frame
// makes. Frames are few (`live-frame.ts`).

import { useEffect, useMemo, useState } from "react";
import { pageDocument, type PreparedPage } from "./page.ts";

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
