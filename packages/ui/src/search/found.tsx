// An item opened from search, while its conversation is the one shown (search.md): ringed where it
// is, until the record drops it or the reader leaves the conversation. Nothing here touches the
// draft or focus.

import type { Transcript, TranscriptItem } from "@clawtrate/core";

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
 * What the ring is drawn round: a box holding every part of the item search matched. A message's
 * one bubble, when that is all it draws; a message with a quote, or with more than one box, as a
 * whole; a progress note in its run's list, as it is; for an item's row, its drawn body, the
 * innermost box it holds alone (a delivery's card). Null for a call's line, which keeps its own ring.
 */
export function ringTarget(element: HTMLElement): HTMLElement | null {
  if (element.matches(".call-line")) return null;
  // The ring keeps to a note's own room in the list, clear of the actions around it.
  if (element.matches(".run-note")) return element;
  if (element.matches(".msg-unit")) {
    const bubbles = element.querySelectorAll<HTMLElement>(".bubble");
    const body = element.querySelector(".msg");
    if (bubbles.length !== 1 || !body || element.querySelector(".sent-quote")) return element;
    const bubble = bubbles[0]!;
    return bubble.getBoundingClientRect().height >= body.getBoundingClientRect().height - 2
      ? bubble
      : element;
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
