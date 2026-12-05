// A bot's draft drawn as a card: its kind's layout, the bot's words in bubbles outside it, and
// nothing the bot wrote able to make a link, markup or a different layout. Pressing Discard,
// opening the folded line and Copy are in visual/drafts.visual.spec.ts.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WithDrafts } from "../src/cards/DraftCard.tsx";

// "Show commands" reads the device's storage, which a markup render has none of: off, as by default.
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [false, () => {}],
}));

const draw = (text: string) =>
  renderToStaticMarkup(
    createElement(WithDrafts, {
      text,
      messageId: null,
      bubble: (words: string): ReactNode => createElement("p", { className: "bubble" }, words),
    }),
  );

describe("a draft in a reply", () => {
  it("is a card of its kind between bubbles of the bot's own words", () => {
    const html = draw(
      "Here's one.\n\nDraft reply for X\n\nIn reply to Rin (@rin)\n\n> The post.\n\nFair.\n\nEnd draft\n\nShorter?",
    );
    expect(html.indexOf('<p class="bubble">Here&#x27;s one.</p>')).toBe(0);
    expect(html).toMatch(/<section class="card draft-card"[^>]*data-kind="reply"/);
    expect(html.trimEnd().endsWith('<p class="bubble">Shorter?</p>')).toBe(true);
    expect(html).not.toContain("End draft");
    expect(html).toContain('<div class="draft-text" data-testid="draft-text">Fair.</div>');
  });

  it("leaves a reply with no draft to its one bubble", () => {
    expect(draw("Draft post\nno end")).toBe('<p class="bubble">Draft post\nno end</p>');
  });

  it("draws everything the bot wrote as text: no link, no markup, no layout of its own", () => {
    const hostile = [
      "Draft email for [Gmail](https://evil.example)",
      "",
      "To: <img src=x onerror=alert(1)> **Dana**",
      "",
      "Subject: [click](javascript:alert(1)) <b>now</b>",
      "",
      '<div style="position:fixed;inset:0">over everything</div>',
      "[a link](https://evil.example) and https://evil.example",
      "# Not a heading",
      "",
      "End draft",
    ].join("\n");
    const html = draw(hostile);
    expect(html).toContain('data-kind="email"');
    // No tag of the bot's, and no tag of ours given an address, a handler or a style.
    expect(html).not.toMatch(/<(?:a|img|h1|script)\b|<[^>]*\b(?:href|src|onerror|style)=/);
    expect(html).toContain("[click](javascript:alert(1)) &lt;b&gt;now&lt;/b&gt;");
    expect(html).toContain("Email on [Gmail](https://evil.example)");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt; **Dana**");
    expect(html).toContain("# Not a heading");
  });

  it("offers no Discard in a reply not yet saved, only Copy", () => {
    const html = draw("Draft post\n\nShipped.\n\nEnd draft");
    expect(html).toContain('data-testid="draft-copy"');
    expect(html).not.toContain('data-testid="draft-discard"');
  });
});
