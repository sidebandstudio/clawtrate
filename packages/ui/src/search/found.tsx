// An item opened from search, while its conversation is the one shown (search.md): ringed where it
// is, with the words searched for marked in it, until the record drops it or the reader leaves the
// conversation. Nothing here touches the draft or focus.

import type { Transcript } from "@clawtrate/core";
import { wordsIn } from "@clawtrate/engine/fold";
import { createContext, useContext } from "react";
import { flushSync } from "react-dom";
import { findRanges, HighlightClass, highlights } from "../Find.tsx";
import { markJump, openTeamAnswer } from "../folds.ts";
import { cutBlocks } from "../work/code-lines.ts";
import { foldAccents } from "../work/fold-case.ts";
import { itemOf } from "./rules.ts";

/**
 * The element a search hit's item is drawn as, found by its id and never by its words: the message
 * itself (a bubble, a call's line), or else the item of the record that holds the id, such as a file
 * delivery, by its own row, or the card another bot's message to this task is drawn as
 * (`data-received`). Null when the chat draws none of them.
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
  if (!item) return null;
  const id = CSS.escape(item.id);
  return (
    scope.querySelector<HTMLElement>(`.transcript [data-item="${id}"]`) ??
    scope.querySelector<HTMLElement>(`.transcript [data-received="${id}"]`)
  );
}

/**
 * What the ring is drawn round: a box holding every part of the item search matched. A message's
 * one bubble, when that is all it draws; a message with a quote, or with more than one box, as a
 * whole; for an item's row, its drawn body, the innermost box it holds alone (a delivery's card). Null for a call's line, which keeps its own ring.
 */
export function ringTarget(element: HTMLElement): HTMLElement | null {
  if (element.matches(".call-line")) return null;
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
 * draft card says of the draft, a brief's rows, a call's line, the names of its files, and another
 * bot's message where its card draws it: the first line, or the whole once the card is open.
 */
const OWN_WORDS = [
  "[data-markdown]",
  "[data-received]:not([open]) .peer-line-first",
  "[data-received] .exchange-text",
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
  ".interactive-title",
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

/** Whether `part` of the item is folded away or hidden from reading. */
function unreadIn(item: Element, part: Element): boolean {
  const unread = part.closest(UNREAD);
  return unread !== null && item.contains(unread);
}

/** Where `term` is said as typed in the item's own words, in order, compared as Search does. */
function saidWords(item: Element, term: string): Range[] {
  const parts = [...item.querySelectorAll(OWN_WORDS)].filter((part) => !unreadIn(item, part));
  return parts
    .filter((part) => !parts.some((other) => other !== part && other.contains(part)))
    .flatMap((part) => findRanges(part, term, GENERATED, foldAccents));
}

/** The same, or where its words are when the item holds each of them but not side by side. */
export function foundWords(item: Element, term: string): Range[] {
  const said = saidWords(item, term);
  if (said.length > 0) return said;
  const apart = wordsIn(term).map((word) => saidWords(item, word));
  if (apart.some((ranges) => ranges.length === 0)) return [];
  return apart.flat().sort((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b));
}

/** Whether `words` are drawn in full on `line`: one too long for its room ends in a "…". */
function inFull(words: Range, line: Element): boolean {
  const room = line.getBoundingClientRect();
  const at = words.getBoundingClientRect();
  // The "…" takes the place of what is under it.
  const cut = line.scrollWidth > line.clientWidth ? parseFloat(getComputedStyle(line).fontSize) : 0;
  return at.width > 0 && at.left >= room.left - 0.5 && at.right <= room.right - cut + 0.5;
}

/** The person pressed a card a landing opened: how it stands is theirs from here on. */
function pressed({ currentTarget }: Event): void {
  const summary = currentTarget as HTMLElement;
  summary.removeEventListener("click", pressed);
  delete summary.parentElement?.dataset.foundOpened;
}

/**
 * Opens another bot's message landed on, unless its closed card shows the words searched for as
 * they are marked. The way back closes it again (`closeOpened`), unless the person has pressed it
 * since.
 */
export function openForWords(item: HTMLElement, term: string): void {
  if (item.matches(".team-said") && item.querySelector(".bubble[data-folded]")) {
    const match = foundWords(item, term)[0];
    if (match && openTeamAnswer(match.startContainer)) markJump(item);
    return;
  }
  if (!(item instanceof HTMLDetailsElement) || item.open || !item.matches("[data-received]"))
    return;
  const line = item.querySelector(".peer-line-first");
  if (line && saidWords(item, term).some((words) => inFull(words, line))) return;
  item.open = true;
  // Its words are drawn as a reply now, not when the browser says it opened: the landing measures them.
  flushSync(() => item.dispatchEvent(new Event("toggle")));
  markJump(item);
  item.dataset.foundOpened = "";
  item.querySelector("summary")?.addEventListener("click", pressed);
}

/** Closes the cards a landing opened and the person has left as they were. */
export function closeOpened(scope: Element | null): void {
  for (const card of scope?.querySelectorAll<HTMLDetailsElement>("[data-found-opened]") ?? []) {
    card.open = false;
    delete card.dataset.foundOpened;
    card.querySelector("summary")?.removeEventListener("click", pressed);
  }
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

/** Where the chat draws a message: at its own element, or at its item's row (`foundElement`). */
export type Place = { message: string } | { item: string };

const placeOf = (element: HTMLElement): Place =>
  element.dataset.message === undefined
    ? { item: element.dataset.item! }
    : { message: element.dataset.message };

/** Where each message stands in the record, by every id it is drawn with. */
function recordOrder(transcript: Transcript | undefined): (element: HTMLElement) => number {
  const order = new Map<string, number>();
  transcript?.items.forEach((item, n) => {
    order.set(item.id, n);
    if (item.messageId !== undefined) order.set(item.messageId, n);
    for (const block of item.blocks)
      if (block.kind === "text" && block.messageId !== undefined) order.set(block.messageId, n);
  });
  // One the record doesn't hold yet is still arriving: the newest.
  return ({ dataset }) =>
    order.get(dataset.message ?? dataset.item ?? "") ?? Number.MAX_SAFE_INTEGER;
}

/** Whether the item's own words say `term`, drawn or in a block's end behind Show all. */
const says = (item: Element, term: string): boolean =>
  saidWords(item, term).length > 0 ||
  [...item.querySelectorAll("[data-markdown] pre")].some(
    (block) =>
      foldAccents(cutBlocks.get(block)?.text ?? "").includes(foldAccents(term)) &&
      !unreadIn(item, block),
  );

/**
 * The newest message below `found` whose own words say `term`, as the marks find them or, behind
 * Show all, will once they are drawn (`says`). Null when none does. Newer goes by the record:
 * what is said in a call is drawn at the call's start, above a message typed before it was said.
 */
export function newerMention(
  scroller: Element,
  transcript: Transcript | undefined,
  found: HTMLElement,
  term: string,
): { at: Place; to: string } | null {
  const order = recordOrder(transcript);
  const least = order(found);
  // A row holding messages is read message by message. The engine's own lines are not searched.
  const drawn = scroller.querySelectorAll<HTMLElement>(
    "[data-message]:not(.skill-note, .update-line), [data-item]:not(:has([data-message]), [data-message])",
  );
  const newest = [...drawn]
    .filter(
      (item) =>
        order(item) >= least &&
        found.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING,
    )
    .reverse()
    .sort((a, b) => order(b) - order(a))
    .find((item) => says(item, term));
  return newest ? { at: placeOf(found), to: newest.dataset.message ?? newest.dataset.item! } : null;
}

/** The most of the words searched for that the line under a found message quotes, in characters. */
export const NEWER_TERM_CHARS = 40;

export function quotedTerm(term: string): string {
  const characters = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(term),
    ({ segment }) => segment,
  );
  return characters.length <= NEWER_TERM_CHARS
    ? term
    : `${characters.slice(0, NEWER_TERM_CHARS).join("").trimEnd()}…`;
}

export const NEWER_WORDS = {
  line: (term: string) => `A newer message below also says “${quotedTerm(term)}”.`,
  show: "Show it",
  /** Said once it is shown. */
  shown: "Showing the newer message",
} as const;

/** The message found in the chat shown, when a newer one says the same words, and the way to it. */
export type Newer = { at: Place; term: string; show: () => void };
export const NewerContext = createContext<Newer | null>(null);

/** Under the message found: that a newer one says the same words, and Show it. */
export function NewerNote({
  user = false,
  ...drawn
}: ({ message: string | undefined } | { item: string }) & {
  /** Under the person's own message, on their side. */
  user?: boolean;
}) {
  const newer = useContext(NewerContext);
  if (!newer) return null;
  const { at } = newer;
  const here =
    "item" in drawn
      ? "item" in at && at.item === drawn.item
      : "message" in at && at.message === drawn.message;
  if (!here) return null;
  return (
    <p className="newer-note" data-side={user ? "user" : undefined} data-testid="newer-note">
      {NEWER_WORDS.line(newer.term)}{" "}
      <button type="button" className="link-button" onClick={newer.show}>
        {NEWER_WORDS.show}
      </button>
    </p>
  );
}
