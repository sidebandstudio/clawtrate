// A bot's draft drawn as a card: its kind's layout, the bot's words in bubbles outside it, and
// nothing the bot wrote able to make a link, markup or a different layout. Pressing Discard,
// opening the folded line and Copy are in visual/drafts.visual.spec.ts.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  DRAFT_DISCARD_EMOJI,
  splitDrafts,
  type ClawtrateBridge,
  type Draft,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { BridgeProvider } from "../src/bridge.tsx";
import { WithDrafts } from "../src/cards/DraftCard.tsx";
import { RunReply } from "../src/LiveTurn.tsx";
import { Markdown } from "../src/Markdown.tsx";
import { MessageProvider, MessageUnit } from "../src/Messages.tsx";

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
    expect(html.indexOf('<p class="bubble">Here&#x27;s one.\n\n</p>')).toBe(0);
    expect(html).toMatch(/<section class="card draft-card"[^>]*data-kind="reply"/);
    expect(html.endsWith('<p class="bubble">\nShorter?</p>')).toBe(true);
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

  it("hands the bot's words to Markdown exactly as they stand in the message", () => {
    const before = "Like this:\n\n";
    const after = "\n\n    [an example](https://example.com)\n";
    const given: string[] = [];
    const html = renderToStaticMarkup(
      createElement(WithDrafts, {
        text: `${before}Draft post\nShipped.\nEnd draft\n${after}`,
        messageId: null,
        bubble: (words: string): ReactNode => (
          given.push(words),
          createElement(Markdown, { text: words })
        ),
      }),
    );
    expect(given).toEqual([before, after]);
    // An indented example after a draft stays code, not a link.
    const code = /<pre[^>]*><code>([\s\S]*?)<\/code><\/pre>/.exec(html)?.[1];
    expect(code?.replace(/<[^>]+>/g, "")).toBe("[an example](https://example.com)");
    expect(html).not.toMatch(/<a\b/);
  });

  it("shows exactly the text Copy copies, what Markdown would hide included", () => {
    const text = "Draft post\nSee you <!-- not hidden --> at six.\nEnd draft";
    const draft = (splitDrafts(text)[0] as { draft: Draft }).draft;
    expect(draft.body).toBe("See you <!-- not hidden --> at six.");
    const shown = /<div class="draft-text" data-testid="draft-text">([^<]*)<\/div>/.exec(
      draw(text),
    );
    const unescaped = shown![1]!.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    expect(unescaped).toBe(draft.body);
  });
});

describe("the discard reaction's badge", () => {
  const badges = (role: "user" | "assistant", text: string, cut?: { itemId: string }) => {
    const env = {
      taskKey: "agent:otto:main",
      transcript: {
        items: [],
        outbox: [],
        runs: [],
        reactions: { m1: [{ emoji: DRAFT_DISCARD_EMOJI, count: 1, mine: true }] },
      } as unknown as Transcript,
      botName: "Otto",
      canOperate: false,
      connected: true,
      openThread: () => {},
      announce: () => {},
    };
    const unit = createElement(MessageUnit, {
      message: { messageId: "m1", role, text, cut },
      children: null,
    });
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge: {} as ClawtrateBridge,
        children: createElement(MessageProvider, { env, children: unit }),
      }),
    );
  };
  const marked = "Draft post\nShipped.\nEnd draft";

  it("is hidden only under a message that draws a draft card", () => {
    expect(badges("assistant", marked)).not.toContain('data-testid="reaction"');
    // A person's own message, a bot's cut short, or one with no draft: no card, so the badge shows.
    expect(badges("user", marked)).toContain('data-testid="reaction"');
    expect(badges("assistant", marked, { itemId: "i" })).toContain('data-testid="reaction"');
    expect(badges("assistant", "Nothing marked.")).toContain('data-testid="reaction"');
  });
});

describe("a live reply", () => {
  const reply = (cut?: Run["cut"]) =>
    renderToStaticMarkup(
      createElement(RunReply, {
        run: {
          state: "running",
          text: "Here.\n\nDraft post\nShipped.\nEnd draft\n",
          textComplete: true,
          cut,
        } as unknown as Run,
      }),
    );

  it("draws its drafts as cards, but as text where the gateway cut it short, as its saved row is", () => {
    expect(reply()).toContain('data-testid="draft-card"');
    const cut = reply(["text"]);
    expect(cut).not.toContain('data-testid="draft-card"');
    expect(cut).toContain("End draft");
  });
});
