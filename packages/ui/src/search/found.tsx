// An item opened from search, while it is the one shown (search.md): ringed where it is in its
// conversation until dismissed, with a line above the composer that goes back to the results or
// to where the reader was. Nothing here touches the draft.

import type { Transcript, TranscriptItem } from "@clawtrate/core";
import { CloseIcon } from "../icons.tsx";

export const FOUND_WORDS = {
  region: "Found in search",
  line: (term: string) => `Found “${term}”`,
  results: "Back to results",
  back: "Back to where you were",
  dismiss: "Dismiss",
} as const;

/**
 * The element a search hit's item is drawn as, found by its id and never by its words: the message
 * itself (a bubble, a call's line, a note), or else the item of the record that holds the id, such
 * as a file delivery, by its own row. Null when the chat draws neither.
 */
export function foundElement(
  scope: Element,
  transcript: Transcript | undefined,
  messageId: string,
): HTMLElement | null {
  const own = scope.querySelector<HTMLElement>(
    `.transcript [data-message="${CSS.escape(messageId)}"]`,
  );
  if (own) return own;
  const item = itemOf(transcript, messageId);
  return item
    ? scope.querySelector<HTMLElement>(`.transcript [data-item="${CSS.escape(item.id)}"]`)
    : null;
}

/** The item of the record that holds `messageId`: by its own id, its row's, or a bubble's. */
export function itemOf(
  transcript: Transcript | undefined,
  messageId: string,
): TranscriptItem | undefined {
  return transcript?.items.find(
    (item) =>
      item.id === messageId ||
      item.messageId === messageId ||
      item.blocks.some((block) => block.kind === "text" && block.messageId === messageId),
  );
}

/**
 * What the ring is drawn round, where it can sit on the found element as a whole: a message's one
 * bubble, when that is all it draws; for an item's row, its drawn body, the innermost box it holds
 * alone (a delivery's card). Null where it can't, and for a call's line, which keeps its own ring.
 */
export function ringTarget(element: HTMLElement): HTMLElement | null {
  if (element.matches(".call-line")) return null;
  if (element.matches(".msg-unit")) {
    const bubbles = element.querySelectorAll<HTMLElement>(".bubble");
    const body = element.querySelector(".msg");
    if (bubbles.length !== 1 || !body) return null;
    const bubble = bubbles[0]!;
    return bubble.getBoundingClientRect().height >= body.getBoundingClientRect().height - 2
      ? bubble
      : null;
  }
  let body = element;
  while (body.childElementCount === 1 && body.firstElementChild instanceof HTMLElement)
    body = body.firstElementChild;
  return body;
}

/** The found element, and the box ringed in it, no longer marked. */
export function unfound(element: HTMLElement): void {
  delete element.dataset.found;
  const ring = element.matches("[data-found-ring]")
    ? element
    : element.querySelector<HTMLElement>("[data-found-ring]");
  if (ring) delete ring.dataset.foundRing;
}

/** Whether `element` shows in the chat `scroller` now: some of it within its box. */
export function onScreen(element: Element, scroller: Element): boolean {
  const box = element.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  return box.height > 0 && box.bottom > view.top && box.top < view.bottom;
}

/** Above the composer while an item from search is shown: back to the results, or to before. */
export function FoundLine({
  term,
  onResults,
  onBack,
  onDismiss,
}: {
  term: string;
  onResults: () => void;
  /** Back to the chat and place the result was opened from; null when there was none. */
  onBack: (() => void) | null;
  onDismiss: () => void;
}) {
  return (
    <div className="c-composer-notes">
      <section
        className="c-composer-note name-line found-line"
        data-tone="neutral"
        aria-label={FOUND_WORDS.region}
        data-testid="found-line"
      >
        <p className="name-line-words found-line-words">{FOUND_WORDS.line(term)}</p>
        <div className="name-line-actions">
          <button type="button" className="button" data-size="sm" onClick={onResults}>
            {FOUND_WORDS.results}
          </button>
          {onBack && (
            <button type="button" className="button" data-size="sm" onClick={onBack}>
              {FOUND_WORDS.back}
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label={FOUND_WORDS.dismiss}
            title={FOUND_WORDS.dismiss}
            onClick={onDismiss}
          >
            <CloseIcon />
          </button>
        </div>
      </section>
    </div>
  );
}
