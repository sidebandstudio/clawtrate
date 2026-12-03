// Passages quoted with "Ask about this" (#1370), shown as text, never as markup: as chips above
// the message field until they are sent, then, read back from the message's text
// (`splitQuotes`), each a quiet block above the person's words, naming the item and where in it.

import { firstWords, MAX_QUOTES, QUOTE_CUT_WORDS, splitQuotes } from "@clawtrate/core";
import type { ReactNode } from "react";
import { CloseIcon } from "./icons.tsx";
import type { HeldQuote } from "./quotes.ts";

export const QUOTE_WORDS = {
  list: "Quoted",
  /** Remove's name: the passage's place, or where it has none its first words, and the item. */
  remove: (title: string, where: string | null = null, words = "") =>
    where
      ? `Remove the quote of ${where} from ${title}`
      : words
        ? `Remove the quote “${words}” from ${title}`
        : `Remove the quote from ${title}`,
  cut: `A long selection is ${QUOTE_CUT_WORDS}.`,
  over: (extra: number) =>
    `One message can quote ${MAX_QUOTES} passages. Remove ${extra} to send it.`,
  command: "This command doesn't take quotes. Remove the command or the quotes to send it.",
  tooLong: "This message is too long to send. Shorten it or remove a quote.",
} as const;

/** The passages waiting to be sent, each with its item, where in it, its first words and Remove. */
export function QuoteChips({
  quotes,
  refusal = null,
  onRemove,
}: {
  quotes: readonly HeldQuote[];
  /** Why they can't be sent as they are (`quotesRefusal`), said under them. */
  refusal?: string | null;
  onRemove: (id: string) => void;
}) {
  if (quotes.length === 0) return null;
  // An item quoted more than once: its place, not its name, tells the chips apart.
  const repeated = (title: string) => quotes.filter((quote) => quote.title === title).length > 1;
  return (
    <div className="composer-quotes">
      <ul className="chips" aria-label={QUOTE_WORDS.list}>
        {quotes.map((quote) => (
          <li
            key={quote.id}
            className="chip quote-chip"
            data-testid="quote-chip"
            data-repeated={repeated(quote.title) || undefined}
          >
            <b>{quote.title}</b>
            {quote.where && <span title={quote.where}>{quote.where}</span>}
            <q>{firstWords(quote.text)}</q>
            <button
              type="button"
              className="chip-remove"
              aria-label={QUOTE_WORDS.remove(quote.title, quote.where, firstWords(quote.text))}
              onClick={() => onRemove(quote.id)}
            >
              <CloseIcon />
            </button>
          </li>
        ))}
      </ul>
      {quotes.some((quote) => quote.cut) && <p className="quote-note">{QUOTE_WORDS.cut}</p>}
      {refusal && (
        <p className="quote-note" data-tone="danger" data-testid="quote-refusal">
          {refusal}
        </p>
      )}
    </div>
  );
}

/** A passage that names its line or lines came from the code view: it is drawn as code. */
const fromCode = (where: string | null) => where !== null && /^lines? /.test(where);

/**
 * A person's text: its passages, one group with one left edge, then what `words` draws of the
 * rest, if any is left.
 */
export function QuotedText({ text, words }: { text: string; words: (rest: string) => ReactNode }) {
  const { command, quotes, words: said } = splitQuotes(text);
  // The command a quoting message began with is drawn with the words, where it is without quotes.
  const rest = quotes.length > 0 ? [command, said.trim()].filter(Boolean).join(" ") : said;
  return (
    <>
      {quotes.length > 0 && (
        <div className="sent-quotes">
          {quotes.map((quote, index) => (
            <blockquote className="sent-quote" data-testid="sent-quote" key={index}>
              <p className="sent-quote-from">
                {[quote.title, quote.where, quote.cut ? QUOTE_CUT_WORDS : null]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <p className="sent-quote-text" data-code={fromCode(quote.where) || undefined}>
                {quote.text}
              </p>
            </blockquote>
          ))}
        </div>
      )}
      {rest.trim() ? words(rest) : null}
    </>
  );
}
