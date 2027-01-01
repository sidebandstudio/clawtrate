// "Ask about this" in a PDF (#1370): a passage selected in a page's text names its page, or its
// pages across two; and the message carries it in the same form and the conversation reads it back.

import { quotedMessage, splitQuotes } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QuoteChips, QuotedText } from "../src/SentQuotes.tsx";
import { inSight } from "../src/work/ask-about-this.tsx";
import { pdfQuote } from "../src/work/pdf-quote.ts";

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
      `<b>${GUIDE}</b><span title="page 3">page 3</span><q>Blazes are painted at eye height A double…</q>`,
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
    expect(html).toContain(`<p class="sent-quote-from"><bdi>${GUIDE} · pages 3–4</bdi></p>`);
    // A page's text is prose, not code: the interface font.
    expect(html).toContain('<p class="sent-quote-text">Leave light to spare.');
  });

  it("offers the action while some of the selected text is in sight, not the box around it", () => {
    const sight = { top: 100, bottom: 600, left: 0, right: 400 };
    const rect = (top: number, left = 20, height = 14, width = 200) => ({
      top,
      bottom: top + height,
      left,
      right: left + width,
      width,
      height,
    });
    // A line on page 1 above the view and one on page 3 below it, a page with none between.
    expect(inSight([rect(40), rect(700)], sight)).toBe(false);
    // One of them in view.
    expect(inSight([rect(40), rect(300)], sight)).toBe(true);
    // Scrolled sideways past it, zoomed in.
    expect(inSight([rect(300, 500)], sight)).toBe(false);
    // An empty rectangle (a line's end) counts for nothing.
    expect(inSight([rect(300, 20, 0, 0)], sight)).toBe(false);
  });
});
