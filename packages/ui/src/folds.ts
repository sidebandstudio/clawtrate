// The folds that hold messages out of sight in the chat while keeping them in the document: a
// completed run's earlier updates, and a call's lines under its row. A jump to a message inside
// one (a search result, a quote's way back, a kept reading place) opens every one around it.

/** The folds that hold messages. */
export const MESSAGE_FOLDS = ".reply-updates, .call-row-fold";

/**
 * Marks a call's row a jump has just opened, until the jump's scroll has been seen: the transcript,
 * which keeps the reader's place as its content grows (`useHoldPlace`), leaves the view to the
 * jump meanwhile.
 */
export const JUMP_OPENED = "data-jump-open";

/** How long a mark waits for a scroll that never comes: the jump's target was already in view. */
const JUMP_SETTLE_MS = 400;

/** Open every fold that holds messages around `element`, so it is drawn. */
export function openFoldsAround(element: Element): void {
  for (let holder = element.parentElement; holder; holder = holder.parentElement) {
    if (!(holder instanceof HTMLDetailsElement) || holder.open || !holder.matches(MESSAGE_FOLDS))
      continue;
    const fold = holder;
    fold.open = true;
    // A run's earlier updates keep how they always opened; a call's row is marked.
    if (!fold.matches(".call-row-fold")) continue;
    fold.setAttribute(JUMP_OPENED, "");
    // The jump's own scroll reaches the transcript's listeners after this; the transcript's place
    // keeper sees it first, then the mark goes.
    const scroller = fold.closest(".transcript");
    const settle = () => {
      clearTimeout(timer);
      scroller?.removeEventListener("scroll", settle);
      fold.removeAttribute(JUMP_OPENED);
    };
    const timer = setTimeout(settle, JUMP_SETTLE_MS);
    scroller?.addEventListener("scroll", settle, { once: true, passive: true });
  }
}
