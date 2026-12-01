// Passages quoted with "Ask about this" (#1370), shown as text, never as markup: as chips above
// the message field until they are sent, then, read back from the message's text
// (`splitQuotes`), each a quiet block above the person's words, naming the item and where in it.

import { firstWords, QUOTE_CUT_WORDS, splitQuotes } from "@clawtrate/core";
import type { ReactNode } from "react";
import { CloseIcon } from "./icons.tsx";
import type { HeldQuote } from "./quotes.ts";

export const QUOTE_WORDS = {
  list: "Quoted",
  remove: (title: string) => `Remove the quote from ${title}`,
  cut: `A long selection is ${QUOTE_CUT_WORDS}.`,
} as const;

/** The passages waiting to be sent, each with its item, where in it, its first words and Remove. */
export function QuoteChips({
  quotes,
  onRemove,
}: {
  quotes: readonly HeldQuote[];
  onRemove: (id: string) => void;
}) {
  if (quotes.length === 0) return null;
  return (
    <div className="composer-quotes">
      <ul className="chips" aria-label={QUOTE_WORDS.list}>
        {quotes.map((quote) => (
          <li key={quote.id} className="chip quote-chip" data-testid="quote-chip">
            <b>{quote.title}</b>
            {quote.where && <span>{quote.where}</span>}
            <q>{firstWords(quote.text)}</q>
            <button
              type="button"
              className="chip-remove"
              aria-label={QUOTE_WORDS.remove(quote.title)}
              onClick={() => onRemove(quote.id)}
            >
              <CloseIcon />
            </button>
          </li>
        ))}
      </ul>
      {quotes.some((quote) => quote.cut) && <p className="quote-note">{QUOTE_WORDS.cut}</p>}
    </div>
  );
}

/** A person's text: its passages, then what `words` draws of the rest, if any is left. */
export function QuotedText({
  text,
  words,
}: {
  text: string;
  words: (rest: string) => ReactNode;
}) {
  const { quotes, words: rest } = splitQuotes(text);
  return (
    <>
      {quotes.map((quote, index) => (
        <blockquote className="sent-quote" data-testid="sent-quote" key={index}>
          <p className="sent-quote-from">
            {[quote.title, quote.where, quote.cut ? QUOTE_CUT_WORDS : null]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="sent-quote-text">{quote.text}</p>
        </blockquote>
      ))}
      {rest.trim() ? words(rest) : null}
    </>
  );
}
