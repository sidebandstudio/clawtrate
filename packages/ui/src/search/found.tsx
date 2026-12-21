// A message opened from search, while it is the one shown (search.md): marked where it is in its
// conversation until dismissed, with a line above the composer that goes back to the results or
// to where the reader was, and the words searched for marked in it. Nothing here touches the
// draft.

import { createContext, useContext, useLayoutEffect, type RefObject } from "react";
import { findRanges } from "../Find.tsx";
import { CloseIcon } from "../icons.tsx";
import { wordsMatcher } from "./match.ts";

/** The term marked in the message found, drawn by `::highlight(clawtrate-found)` (search.css). */
const MARKS = "clawtrate-found";
type Highlights = { set(name: string, value: unknown): void; delete(name: string): void };
const highlights = (): Highlights | null =>
  (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights ?? null;
const HighlightClass = (
  globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }
).Highlight;

/**
 * Where the term is in a message's own words, as search folds case and accents: its bubbles only.
 * Drawn over the text, so selecting, copying and the reading line are as
 * they were.
 */
/**
 * What isn't the message's own text: a control's label ("Show all 16 lines"), and text hidden from
 * reading or folded away. Never marked, and never where a message is landed on.
 */
const NOT_TEXT = [
  "button",
  "[role='button']",
  "[hidden]",
  "[aria-hidden='true']",
  ".visually-hidden",
  "details:not([open]) > :not(summary)",
].join(", ");

const isText = (range: Range) =>
  [range.startContainer, range.endContainer].every((node) => {
    const element = node instanceof Element ? node : node.parentElement;
    return element !== null && element.closest(NOT_TEXT) === null;
  });

/**
 * The places `term` is said in the message `unit`, in order: only in its own text. With none, a
 * message is landed on at its top.
 */
export function termRanges(unit: Element, term: string): Range[] {
  const match = wordsMatcher(term);
  return [...unit.querySelectorAll(".bubble")]
    .flatMap((bubble) => findRanges(bubble, term, match))
    .filter(isText);
}

/** The term marked in the message found while it is: gone with the mark. */
export function useTermMarks(unit: RefObject<Element | null>, term: string | null): void {
  useLayoutEffect(() => {
    const registry = highlights();
    if (term === null || !unit.current || !registry || !HighlightClass) return;
    registry.set(MARKS, new HighlightClass(...termRanges(unit.current, term)));
    return () => registry.delete(MARKS);
  }, [unit, term]);
}

export const FOUND_WORDS = {
  region: "Found in search",
  line: (term: string) => `Found “${term}”`,
  results: "Back to results",
  back: "Back to where you were",
  dismiss: "Dismiss",
} as const;

export type Found = {
  /** The message marked, by the gateway's id of it. */
  messageId: string;
  /** The words searched for, trimmed. */
  term: string;
};

/** The message found in the conversation shown, or null. */
export const FoundContext = createContext<Found | null>(null);

/** Whether the message `messageId` is the one found, and the words to mark in it. */
export function useFoundAt(messageId: string | undefined): Found | null {
  const found = useContext(FoundContext);
  return found !== null && messageId !== undefined && found.messageId === messageId ? found : null;
}

/** Above the composer while a message from search is shown: back to the results, or to before. */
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
