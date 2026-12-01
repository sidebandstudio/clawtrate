// The passages a person's message quoted with "Ask about this" (#1370), read back from its text
// (`splitQuotes`): each a quiet block above their words, naming the item and where in it. The
// passage is shown as text, never as markup.

import { QUOTE_CUT_WORDS, splitQuotes } from "@clawtrate/core";
import type { ReactNode } from "react";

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
