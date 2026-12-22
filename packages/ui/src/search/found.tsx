// An item opened from search, while its conversation is the one shown (search.md): ringed where it
// is, with the words searched for marked in it, until the record drops it or the reader leaves the
// conversation. Nothing here touches the draft or focus.

import type { Transcript, TranscriptItem } from "@clawtrate/core";
import { findRanges, HighlightClass, highlights } from "../Find.tsx";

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

/**
 * The parts of an item that hold its message's own words: its Markdown, a passage it quotes, what a
 * draft card says of the draft, a brief's rows, a call's line, and the names of its files.
 */
const OWN_WORDS = [
  "[data-markdown]",
  ".cut-quote",
  ".sent-quote-from",
  ".sent-quote-text",
  ".draft-where",
  ".draft-quote",
  ".draft-fields dd",
  ".draft-text",
  ".rbrief-title",
  ".rbrief-read",
  ".rbrief-card-text",
  ".rbrief-row-text",
  ".call-line-words",
  ".sent-file-name",
  ".bot-file-name",
  ".bot-document-name",
].join(", ");

/** What is folded away or hidden from reading. */
const UNREAD = '[hidden], [aria-hidden="true"], details:not([open]) > :not(summary)';

/**
 * What the chat writes among a message's words: a control ("Show all 16 lines"), but not a link
 * drawn as one, a footnote's number, a code block's name and notes, a linked task's state.
 */
const GENERATED = [
  UNREAD,
  "button:not(.reply-file-link, .thread-link, .thread-link-open)",
  '[role="button"]',
  '[role="status"]',
  "[data-generated]",
  ".visually-hidden",
  ".sr-only",
  ".ln",
  "svg",
  ".reply-code-head",
  ".reply-code-note",
  ".md-diagram-why",
  ".thread-link-state",
  ".call-line-cut",
].join(", ");

/** Where `term` is said in the item's own words, in order, letter case ignored as Search does. */
export function foundWords(item: Element, term: string): Range[] {
  const parts = [...item.querySelectorAll(OWN_WORDS)].filter((part) => {
    const unread = part.closest(UNREAD);
    return !(unread && item.contains(unread));
  });
  return parts
    .filter((part) => !parts.some((other) => other !== part && other.contains(part)))
    .flatMap((part) => findRanges(part, term, GENERATED));
}

/** The words marked in the item found, drawn by `::highlight` as Find's matches are (app.css). */
const MARKS = "clawtrate-found";

/**
 * Marks `term` in the item landed on, and again whenever the item is drawn anew: a code block shown
 * whole, or its Preview. Gives back what takes the marks away.
 */
export function markWords(item: Element, term: string): () => void {
  const registry = highlights();
  const Marks = HighlightClass;
  if (!registry || !Marks) return () => {};
  const mark = () => registry.set(MARKS, new Marks(...foundWords(item, term)));
  mark();
  const redrawn = new MutationObserver(mark);
  redrawn.observe(item, {
    childList: true,
    characterData: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["open", "hidden"],
  });
  return () => {
    redrawn.disconnect();
    registry.delete(MARKS);
  };
}
