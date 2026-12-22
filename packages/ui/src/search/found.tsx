// An item opened from search, while its conversation is the one shown (search.md): ringed where it
// is, with the words searched for marked in it, until the record drops it or the reader leaves the
// conversation. Nothing here touches the draft or focus.

import { isTerminal, type Transcript, type TranscriptItem } from "@clawtrate/core";
import { createContext, useContext } from "react";
import { findRanges, HighlightClass, highlights } from "../Find.tsx";
import { markJump } from "../folds.ts";
import { cutBlocks } from "../work/code-lines.ts";
import { foldCase } from "../work/reader-find.ts";

/**
 * The element a search hit's item is drawn as, found by its id and never by its words: the message
 * itself (a bubble, a call's line, a note), or else the item of the record that holds the id, such
 * as a file delivery, by its own row, or the card another bot's message to this task is drawn as
 * (`data-received`). Null when the chat draws none of them.
 */
export function foundElement(
  scope: Element,
  transcript: Transcript | undefined,
  messageId: string,
  /** Whether the chat draws a finished run's progress notes: Show commands or Show thinking on. */
  notesDrawn = true,
): HTMLElement | null {
  const own = scope.querySelector<HTMLElement>(
    `.transcript [data-message="${CSS.escape(messageId)}"]`,
  );
  if (own) return own;
  const item = itemOf(transcript, messageId);
  if (!item) return null;
  if (item.progress && !notesDrawn && transcript) return noteStandIn(scope, transcript, item);
  const id = CSS.escape(item.id);
  return (
    scope.querySelector<HTMLElement>(`.transcript [data-item="${id}"]`) ??
    scope.querySelector<HTMLElement>(`.transcript [data-received="${id}"]`)
  );
}

/**
 * Where a hit on a bot's progress note lands when the chat doesn't draw it (#4453): its finished
 * run's reply, the first of its answer's messages the chat draws; with none, the line that says how
 * the run ended, else the person's message it answered. A run still going draws its notes in its
 * live row.
 */
function noteStandIn(
  scope: Element,
  transcript: Transcript,
  note: TranscriptItem,
): HTMLElement | null {
  const run =
    note.runId === undefined ? undefined : transcript.runs.find((each) => each.id === note.runId);
  if (run && !isTerminal(run.state)) return null;
  const { items } = transcript;
  // A message as a hit on it lands: its own element, else its row.
  const drawn = (each: TranscriptItem) =>
    foundElement(scope, transcript, each.messageId ?? each.id);
  const at = items.indexOf(note);
  // The run's messages after the note: by its run where the record names it, past a steer or an
  // answer the person gave in it; else up to the person's next message. One the chat doesn't draw,
  // such as one that only repeats a failed run's error, stands for nothing.
  for (let i = at + 1; i < items.length; i++) {
    const each = items[i]!;
    if (each.role === "user" && note.runId === undefined) break;
    if (each.role !== "assistant" || each.progress || each.runId !== note.runId) continue;
    const reply = drawn(each);
    if (reply) return reply;
  }
  const ended =
    run && scope.querySelector<HTMLElement>(`.transcript [data-run="${CSS.escape(run.id)}"]`);
  if (ended) return ended;
  const asked = run
    ? items.find((each) => each.id === run.anchorItemId)
    : items.slice(0, at).findLast((each) => each.role === "user");
  return asked ? drawn(asked) : null;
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

/** Where `term` is said in the item's own words, in order, letter case ignored as Search does. */
export function foundWords(item: Element, term: string): Range[] {
  const parts = [...item.querySelectorAll(OWN_WORDS)].filter((part) => !unreadIn(item, part));
  return parts
    .filter((part) => !parts.some((other) => other !== part && other.contains(part)))
    .flatMap((part) => findRanges(part, term, GENERATED));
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
  if (!(item instanceof HTMLDetailsElement) || item.open || !item.matches("[data-received]"))
    return;
  const line = item.querySelector(".peer-line-first");
  if (line && foundWords(item, term).some((words) => inFull(words, line))) return;
  item.open = true;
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
  foundWords(item, term).length > 0 ||
  [...item.querySelectorAll("[data-markdown] pre")].some(
    (block) =>
      foldCase(cutBlocks.get(block) ?? "").includes(foldCase(term)) && !unreadIn(item, block),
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
