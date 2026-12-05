// A thread's link in a message, drawn as the thread: its bot's face and its title now, a press that
// opens only a thread the list holds on this gateway, and words for one it can't open.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Bot } from "@clawtrate/core";
import { Markdown } from "../src/Markdown.tsx";
import { ThreadLinksContext, type ThreadLinks } from "../src/ThreadLink.tsx";

const GATEWAY = "0123456789abcdef".repeat(4);
const KEY = "agent:pip:dashboard:5e1f0c2a-7b3d-4e8f-9a6b-1c2d3e4f5a6b";
const message = `See [Weekend trip](clawtrate://thread/${GATEWAY}/${KEY}) for the plan.`;

const draw = (text: string, links: ThreadLinks | null) =>
  renderToStaticMarkup(
    createElement(ThreadLinksContext.Provider, { value: links }, createElement(Markdown, { text })),
  );
const PIP: Bot = {
  id: "pip",
  name: "Pip",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const here = (title: string, gatewayId: string | null = GATEWAY): ThreadLinks => ({
  gatewayId,
  tasks: [{ key: KEY, botId: "pip", title, updatedAt: null }],
  open: () => {},
  bot: (id) => (id === "pip" ? PIP : null),
});

describe("a thread link in a message", () => {
  it("shows the thread's title now, and follows a rename", () => {
    const before = draw(message, here("Weekend trip"));
    expect(before).toMatch(
      /<button type="button" class="thread-link">.*<b>Weekend trip<\/b><\/button>/,
    );
    const after = draw(message, here("Sunday hike"));
    expect(after).toContain("<b>Sunday hike</b>");
    expect(after).not.toContain("Weekend trip");
    expect(after, "never an address").not.toContain("clawtrate://");
  });

  it("shows its bot's face before the title", () => {
    expect(draw(message, here("Weekend trip"))).toMatch(
      /<button type="button" class="thread-link"><span class="avatar thread-link-face" aria-hidden="true">.*<\/span><b>Weekend trip<\/b><\/button>/,
    );
  });

  it("says when the thread is gone or on another gateway, and opens nothing", () => {
    const gone = draw(message, { ...here("Weekend trip"), tasks: [] });
    expect(gone).toContain(
      '<span class="thread-link" data-state="gone"><b>Weekend trip</b><span>No longer available</span></span>',
    );
    const elsewhere = draw(message, here("Weekend trip", "f".repeat(64)));
    expect(elsewhere).toContain(
      '<span class="thread-link" data-state="elsewhere"><b>Weekend trip</b><span>On another gateway</span></span>',
    );
    expect(draw(message, here("Weekend trip", null))).toContain('data-state="elsewhere"');
    for (const html of [gone, elsewhere]) expect(html).not.toMatch(/<button|<a /);
  });

  it("leaves other text as it was: a bare key, a link not exactly a thread's, other addresses", () => {
    const links = here("Weekend trip");
    expect(draw(`Key: ${KEY}`, links)).toBe(
      `<div class="md" data-markdown=""><p>Key: ${KEY}</p></div>`,
    );
    const odd = draw(
      `[x](clawtrate://thread/${GATEWAY}/a%3a) [y](clawtrate://thread/${GATEWAY.toUpperCase()}/${KEY})`,
      links,
    );
    expect(odd).not.toContain("thread-link");
    expect(odd, "an address not allowed is dropped, as before").not.toContain("clawtrate://");
    expect(draw("[site](https://example.com)", links)).toContain(
      '<a href="https://example.com" target="_blank" rel="noreferrer noopener">site</a>',
    );
  });

  it("is only its title where nothing opens a thread", () => {
    expect(draw(message, null)).toBe(
      '<div class="md" data-markdown=""><p>See Weekend trip for the plan.</p></div>',
    );
  });
});
