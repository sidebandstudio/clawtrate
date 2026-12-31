// A control that is off while its own save runs keeps the keyboard. A browser takes the keyboard from a
// control that is turned off and never gives it back, so a second Space on a switch did nothing and Tab
// began again at the top of the page. So this one place, for the whole page, gives it back once the
// control is on again, unless the person has moved on.

let byMouse = false;

/**
 * Whether the last press was by mouse or touch. What took the keyboard with it as it went gives it to
 * something else only where this is false: after a mouse press nobody asked for that, and a key would
 * then act on what they aren't looking at.
 */
export const mouseWasLast = () => byMouse;

/** What a control says it does, which a new turn of the same button can change. */
const says = (control: Element) => control.getAttribute("aria-label") ?? control.textContent;

/** Gives the keyboard back to the control it was on when that was turned off, until the returned stop. */
export function keepFocusOverSaves(page: Document): () => void {
  let held: HTMLElement | null = null;
  let said: string | null = null;
  let off = false;
  const hold = (target: EventTarget | null) => {
    held = target instanceof HTMLElement ? target : null;
    said = held && says(held);
    off = false;
  };
  const onFocus = (event: FocusEvent) => hold(event.target);
  // The mouse needs no keyboard given back, and a focus ring would come with it.
  const onPointer = () => {
    byMouse = true;
    hold(null);
  };
  const onKey = () => {
    byMouse = false;
    if (page.activeElement !== page.body) hold(page.activeElement);
  };
  const watch = new MutationObserver(() => {
    if (!held) return;
    if (held.matches(":disabled")) off = true;
    else if (off) {
      off = false;
      const at = page.activeElement;
      // On again as another action, such as Restart for Check now, it isn't what they were on.
      if ((at === null || at === page.body) && says(held) === said)
        held.focus({ preventScroll: true });
    }
  });
  watch.observe(page, { subtree: true, attributes: true, attributeFilter: ["disabled"] });
  page.addEventListener("focusin", onFocus);
  // Both: a save can end while the button is held, and what the press focuses is held after it.
  page.addEventListener("pointerdown", onPointer, { capture: true });
  page.addEventListener("pointerup", onPointer, { capture: true });
  page.addEventListener("keydown", onKey, { capture: true });
  return () => {
    watch.disconnect();
    page.removeEventListener("focusin", onFocus);
    page.removeEventListener("pointerdown", onPointer, { capture: true });
    page.removeEventListener("pointerup", onPointer, { capture: true });
    page.removeEventListener("keydown", onKey, { capture: true });
  };
}
