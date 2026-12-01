// "Ask about this" in a PDF (#1370): a passage selected in a page's text names its page, or its
// pages across two; the message carries it in the same form and the conversation reads it back;
// and a page whose text is let go under the selection never changes what is quoted.

import { quotedMessage, splitQuotes, type Quote } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QuoteChips, QuotedText } from "../src/SentQuotes.tsx";
import { afterChange, pdfQuote } from "../src/work/pdf-quote.ts";

const GUIDE = "lake-and-ridge-field-guide.pdf";

describe("a passage from a PDF", () => {
  it("names its page, and the chip shows it", () => {
    const quote = pdfQuote(
      [{ page: 3, text: "Blazes are painted at eye height \nA double blaze marks a turn" }],
      GUIDE,
    )!;
    expect(quote).toEqual({
      title: GUIDE,
      where: "page 3",
      text: "Blazes are painted at eye height\nA double blaze marks a turn",
      cut: false,
    });
    const chip = renderToStaticMarkup(
      createElement(QuoteChips, { quotes: [{ ...quote, id: "q" }], onRemove: () => {} }),
    );
    expect(chip).toContain(
      `<b>${GUIDE}</b><span>page 3</span><q>Blazes are painted at eye height A double…</q>`,
    );
  });

  it("names the range across two pages, in page order, a blank line between them", () => {
    expect(
      pdfQuote(
        [
          { page: 3, text: "Leave light to spare." },
          { page: 4, text: "Tell someone your route." },
        ],
        GUIDE,
      ),
    ).toEqual({
      title: GUIDE,
      where: "pages 3–4",
      text: "Leave light to spare.\n\nTell someone your route.",
      cut: false,
    });
    // A page the selection only touches, with nothing of its text in it, is not named.
    expect(
      pdfQuote(
        [
          { page: 3, text: "Leave light to spare." },
          { page: 4, text: " \n" },
        ],
        GUIDE,
      )?.where,
    ).toBe("page 3");
    expect(pdfQuote([{ page: 2, text: "  " }], GUIDE)).toBeNull();
  });

  it("is sent in the established form with its pages, read back the same, and drawn as words", () => {
    const quote = pdfQuote(
      [
        { page: 3, text: "Leave light to spare." },
        { page: 4, text: "Tell someone your route." },
      ],
      GUIDE,
    )!;
    const sent = quotedMessage([quote], "How early should we start?");
    expect(sent).toBe(
      [
        `> Quoting "${GUIDE}", pages 3–4:`,
        "> Leave light to spare.",
        ">",
        "> Tell someone your route.",
        "",
        "How early should we start?",
      ].join("\n"),
    );
    expect(splitQuotes(sent)).toEqual({
      command: "",
      quotes: [quote],
      words: "How early should we start?",
    });
    const html = renderToStaticMarkup(
      createElement(QuotedText, {
        text: sent,
        words: (rest: string) => createElement("div", { className: "bubble" }, rest),
      }),
    );
    expect(html).toContain(`<p class="sent-quote-from">${GUIDE} · pages 3–4</p>`);
    // A page's text is prose, not code: the interface font.
    expect(html).toContain('<p class="sent-quote-text">Leave light to spare.');
  });

  it("keeps the passage selected whole when a page's text under it is let go, and follows the person after", () => {
    const whole: Quote = { title: GUIDE, where: "pages 3–4", text: "both pages", cut: false };
    const part: Quote = { title: GUIDE, where: "page 4", text: "what is left", cut: false };
    // Page 3 went far from the view: what remains of the selection is at its layer.
    expect(afterChange({ quote: whole, textGone: true }, { quote: part, residue: true })).toBe(
      whole,
    );
    expect(afterChange({ quote: whole, textGone: true }, { quote: null, residue: true })).toBe(
      whole,
    );
    // The person selects something else, or clicks away: that is what counts.
    expect(afterChange({ quote: whole, textGone: true }, { quote: part, residue: false })).toBe(
      part,
    );
    expect(afterChange({ quote: whole, textGone: true }, { quote: null, residue: false })).toBe(
      null,
    );
    // While its text is still there, the selection is read as it is.
    expect(afterChange({ quote: whole, textGone: false }, { quote: part, residue: true })).toBe(
      part,
    );
    expect(afterChange(null, { quote: part, residue: false })).toBe(part);
  });
});
