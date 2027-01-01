// The fold that holds messages out of sight in the chat while keeping them in the document: a
// call's lines under its row. A jump to a message inside one (a search result, a quote's way back,
// a kept reading place) opens it. Everything else a bot says stays in the chat (#4730).

/** The folds that hold messages. */
export const MESSAGE_FOLDS = ".call-row-fold";

/** A live row's panel while it is closed. */
export const LIVE_FOLD = ".status-panel[hidden]";

/** The closed line of what a bot changed of itself in a run, which holds the run's own line. */
const CHANGES_FOLD = "details.own-changes:not([open])";

/** Opens a live row's panel by its own control, which keeps the open state. */
export function openLiveFold(panel: HTMLElement): void {
  document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(panel.id)}"]`)?.click();
  // Shown at once, so what it holds can be scrolled to before the control's state is drawn.
  panel.hidden = false;
}

/** A team answer keeps all its words in the page but clips them until Show all. */
export function openTeamAnswer(node: Node): boolean {
  const bubble = node.parentElement?.closest<HTMLElement>(".team-body .bubble[data-folded]");
  if (!bubble) return false;
  const button = bubble
    .closest(".team-body")
    ?.querySelector<HTMLButtonElement>(
      `.team-more[aria-controls="${CSS.escape(bubble.id)}"][aria-expanded="false"]`,
    );
  if (!button) return false;
  button.click();
  // As with the live panel, measure the match before the control redraws.
  delete bubble.dataset.folded;
  return true;
}

/** The run whose block a working line opens to, or null for anything else (#4730). */
export function runOfWorkingLine(line: Element | null | undefined): string | null {
  const panel = document.getElementById(line?.getAttribute("aria-controls") ?? "");
  return panel?.dataset.liveRun ?? null;
}

/** A run's line: its working line while it folds the run's block, then the line it ends with. */
export function runLine(runId: string, root: ParentNode = document): HTMLElement | null {
  const run = CSS.escape(runId);
  const panel = root.querySelector(`.status-panel[data-live-run="${run}"]`);
  const line = root.querySelector<HTMLElement>(
    panel
      ? `[aria-controls="${CSS.escape(panel.id)}"]`
      : `details.run-line[data-run="${run}"] > summary`,
  );
  // Under the closed line of what the bot changed, that line stands for it.
  return line?.closest(CHANGES_FOLD)?.querySelector<HTMLElement>(":scope > summary") ?? line;
}

/**
 * The line of what a person opened in the chat, while it is drawn and open: a card's, a fold's or
 * a row's, or a run's, known by its id, so the line it ends with stands in for its working line
 * (#4730).
 */
export function openedLine(
  opened: HTMLDetailsElement | { run: string } | null,
  root: ParentNode,
): HTMLElement | null {
  if (!opened) return null;
  if (!("run" in opened))
    return opened.isConnected && opened.open
      ? (opened.querySelector<HTMLElement>(":scope > summary") ?? opened)
      : null;
  const line = runLine(opened.run, root);
  return line?.matches('[aria-expanded="true"], [open] > summary') ? line : null;
}

/**
 * Marks a fold a jump has just opened, until the jump's scroll has been seen: the transcript,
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
    holder.open = true;
    markJump(holder);
  }
}

/** Marks what a jump opened (`JUMP_OPENED`). */
export function markJump(fold: Element): void {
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
