// Whether this window is in front: shown, and holding the keyboard. A notice waits while it isn't
// (another window or app in front, or the window hidden), and starts its whole time again on return.
import { useEffect, useState } from "react";

type Page = Pick<Document, "hasFocus" | "visibilityState"> &
  Pick<EventTarget, "addEventListener" | "removeEventListener">;

/** Read from the state, never from an event's name: focus moving into a frame of this window is
 * a `blur` on it, while the document still has focus. */
export function windowInFront(page: Page | undefined = globalThis.document): boolean {
  // A page that can't say (a stand-in document) counts as in front.
  if (typeof page?.hasFocus !== "function") return true;
  return page.visibilityState !== "hidden" && page.hasFocus();
}

/** Whether the window is in front now, kept up as it changes. */
export function useWindowInFront(): boolean {
  const [front, setFront] = useState(() => windowInFront());
  useEffect(() => {
    const page = globalThis.document as Page | undefined;
    const win = (globalThis as { window?: EventTarget }).window;
    if (typeof page?.addEventListener !== "function" || typeof win?.addEventListener !== "function")
      return;
    let later: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      setFront(windowInFront(page));
      // Focus moving into a frame settles a moment after the window's blur: read it again then.
      clearTimeout(later);
      later = setTimeout(() => setFront(windowInFront(page)), 0);
    };
    read();
    win.addEventListener("focus", read);
    win.addEventListener("blur", read);
    page.addEventListener("visibilitychange", read);
    return () => {
      clearTimeout(later);
      win.removeEventListener("focus", read);
      win.removeEventListener("blur", read);
      page.removeEventListener("visibilitychange", read);
    };
  }, []);
  return front;
}
