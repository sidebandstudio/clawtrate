// A message opened from search, while it is the one shown (search.md): marked where it is in its
// conversation until dismissed, with a line above the composer that goes back to the results or
// to where the reader was, and, at the message, a newer one in the same chat that has the same
// words. Nothing here touches the draft.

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
 * Where the term is in a message's own words, as search folds case and accents: its bubbles only,
 * never the note under it. Drawn over the text, so selecting, copying and the reading line are as
 * they were.
 */
export function termRanges(unit: Element, term: string): Range[] {
  const match = wordsMatcher(term);
  return [...unit.querySelectorAll(".bubble")].flatMap((bubble) => findRanges(bubble, term, match));
}

/**
 * The newest message drawn after `messageId` whose drawn words hold the term, as the marks find it
 * (`termRanges`): words only in a link's address, or anywhere not drawn, don't count. Null when
 * none does, or the message found isn't drawn.
 */
export function newerMentionIn(scroller: Element, messageId: string, term: string): string | null {
  const units = [...scroller.querySelectorAll<HTMLElement>(".msg-unit[data-message]")];
  const at = units.findIndex((unit) => unit.dataset.message === messageId);
  if (at < 0) return null;
  for (let index = units.length - 1; index > at; index -= 1)
    if (termRanges(units[index]!, term).length > 0) return units[index]!.dataset.message ?? null;
  return null;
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
  newer: (term: string) => `There's a newer message about “${term}” below.`,
  showNewer: "Show it",
  showingNewer: "Showing the newer message",
} as const;

export type Found = {
  /** The message marked, by the gateway's id of it. */
  messageId: string;
  /** The words searched for, trimmed. */
  term: string;
  /** A newer message in the same chat with those words (`newerMentionIn`), if there is one. */
  newer: string | null;
  showNewer: () => void;
};

/** The message found in the conversation shown, or null. */
export const FoundContext = createContext<Found | null>(null);

/** Whether the message `messageId` is the one found, and what to say at it. */
export function useFoundAt(messageId: string | undefined): Found | null {
  const found = useContext(FoundContext);
  return found !== null && messageId !== undefined && found.messageId === messageId ? found : null;
}

/** Under the message found: the newer message with the same words, and the way to it. */
export function FoundNote({ found, user }: { found: Found; user: boolean }) {
  if (found.newer === null) return null;
  return (
    <p className="found-note" data-side={user ? "user" : undefined} data-testid="found-note">
      <span>{FOUND_WORDS.newer(found.term)}</span>
      <button type="button" className="button" data-size="sm" onClick={found.showNewer}>
        {FOUND_WORDS.showNewer}
      </button>
    </p>
  );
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
