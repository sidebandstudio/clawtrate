// A control that is off while its own save runs keeps the keyboard. A browser takes the keyboard from a
// control that is turned off and never gives it back, so a second Space on a switch did nothing and Tab
// began again at the top of the page. So this one place, for the whole page, gives it back once the
// control is on again, unless the person has moved on.

/** Gives the keyboard back to the control it was on when that was turned off, until the returned stop. */
export function keepFocusOverSaves(page: Document): () => void {
  let held: HTMLElement | null = null;
  let off = false;
  const hold = (target: EventTarget | null) => {
    held = target instanceof HTMLElement ? target : null;
    off = false;
  };
  const onFocus = (event: FocusEvent) => hold(event.target);
  // The mouse needs no keyboard given back, and a focus ring would come with it.
  const onPointerUp = () => hold(null);
  const onKey = () => {
    if (page.activeElement !== page.body) hold(page.activeElement);
  };
  const watch = new MutationObserver(() => {
    if (!held) return;
    if (held.matches(":disabled")) off = true;
    else if (off) {
      off = false;
      const at = page.activeElement;
      if (at === null || at === page.body) held.focus({ preventScroll: true });
    }
  });
  watch.observe(page, { subtree: true, attributes: true, attributeFilter: ["disabled"] });
  page.addEventListener("focusin", onFocus);
  page.addEventListener("pointerup", onPointerUp, { capture: true });
  page.addEventListener("keydown", onKey, { capture: true });
  return () => {
    watch.disconnect();
    page.removeEventListener("focusin", onFocus);
    page.removeEventListener("pointerup", onPointerUp, { capture: true });
    page.removeEventListener("keydown", onKey, { capture: true });
  };
}
