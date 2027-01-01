// "Ask about this" in a presentation or a Word document (#1370): the place a passage names (its
// slide, its slide's notes, or the heading over it) on its chip and in the sent message, as text,
// and the chips of one file told apart by it. Where the place comes from in the drawn document is
// checked in the browser (visual/ask-about-office.visual.spec.ts). The words are made up.

import { headingWhere, quotedMessage, quoteOf, slidesWhere } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QuoteChips, QuotedText } from "../src/SentQuotes.tsx";
import { slidesOf } from "../src/work/office-quote.ts";

const chips = (quotes: ReturnType<typeof quoteOf>[]) =>
  renderToStaticMarkup(
    createElement(QuoteChips, {
      quotes: quotes.map((quote, at) => ({ ...quote!, id: `q${at}` })),
      onRemove: () => {},
    }),
  );

describe("a passage from a presentation or a Word document", () => {
  it("#1370: its chip names the slide or the heading, and two from one file are told apart by it", () => {
    const html = chips([
      quoteOf("Replace the cracked boards", "crew-talk.pptx", slidesWhere(3, 3)),
      quoteOf("Ask the north crew about the rail.", "crew-talk.pptx", slidesWhere(2, 2, true)),
    ]);
    expect(html).toContain(
      '<b>crew-talk.pptx</b><span title="slide 3">slide 3</span><q>Replace the cracked boards</q>',
    );
    expect(html).toContain('<span title="notes of slide 2">notes of slide 2</span>');
    expect(html).toContain('aria-label="Remove the quote of slide 3 from crew-talk.pptx"');
    expect(html).toContain('aria-label="Remove the quote of notes of slide 2 from crew-talk.pptx"');
    expect(html.match(/data-repeated="true"/g)).toHaveLength(2);
  });

  it("#1370: a heading's words are text on the chip and in the sent message: never markup, a direction turned only as its code", () => {
    const where = headingWhere("<b>Costs</b> ‮B2‬", true);
    const quote = quoteOf("Boards\t2\t64.00", "trail-report.docx", where)!;
    expect(chips([quote])).toContain(
      '<span title="in a table under &lt;b&gt;Costs&lt;/b&gt; ⟨U+202E⟩B2⟨U+202C⟩">in a table under &lt;b&gt;Costs&lt;/b&gt; ⟨U+202E⟩B2⟨U+202C⟩</span>',
    );
    const sent = renderToStaticMarkup(
      createElement(QuotedText, {
        text: quotedMessage([quote], "Is this the whole cost?"),
        words: (rest: string) => rest,
      }),
    );
    expect(sent).toContain(
      '<p class="sent-quote-from"><bdi>trail-report.docx · in a table under &lt;b&gt;Costs&lt;/b&gt; ⟨U+202E⟩B2⟨U+202C⟩</bdi></p>',
    );
    expect(sent).not.toContain("<b>Costs");
    expect(sent).not.toContain("‮");
  });

  it("#1370: the slides of a selection's pieces, however many: 8 slides of 18,500 runs each", () => {
    const pieces = Array.from({ length: 8 * 18_500 }, (_, at) => ({
      slide: 3 + Math.floor(at / 18_500),
      notes: false,
    }));
    expect(slidesOf(pieces)).toBe("slides 3–10");
    expect(slidesOf(pieces.slice(0, 18_500).map((piece) => ({ ...piece, notes: true })))).toBe(
      "notes of slide 3",
    );
    expect(
      slidesOf([
        { slide: 4, notes: true },
        { slide: 4, notes: false },
      ]),
    ).toBe("slide 4");
    expect(slidesOf([])).toBeNull();
  });
});
