// A thread's link in a message, drawn as the thread: its bot's face and its title now, a press that
// opens only a thread the list holds on this gateway, and words for one it can't open.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  botMainConversation,
  listedBots,
  threadLinkMarkdown,
  type Bot,
  type Task,
} from "@clawtrate/core";
import { Markdown } from "../src/Markdown.tsx";
import { linkOffered } from "../src/task-menu.ts";
import { ThreadLinksContext, type ThreadLinks } from "../src/ThreadLink.tsx";
import { listedThreads } from "../src/thread-links.ts";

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

  it("opens only a thread the sidebar lists: one of the gateway's own bot, left out, reads as gone", () => {
    const bot = (id: string, isDefault = false): Bot => ({
      id,
      name: id,
      emoji: null,
      avatarUrl: null,
      theme: null,
      model: null,
      isDefault,
    });
    const task = (key: string, botId: string, title: string): Task => ({
      key,
      botId,
      sessionId: null,
      title,
      preview: null,
      updatedAt: null,
      status: "done",
      unread: false,
    });
    const bots = [bot("main", true), bot("pip")];
    const tasksByBot = {
      main: [task("agent:main:dashboard:1", "main", "Router logs")],
      pip: [task(KEY, "pip", "Weekend trip")],
    };
    const link = `[Router logs](clawtrate://thread/${GATEWAY}/agent:main:dashboard:1)`;
    const drawn = (showGatewayBot: boolean) =>
      draw(link, {
        gatewayId: GATEWAY,
        tasks: listedThreads(listedBots({ bots, tasksByBot, showGatewayBot }), tasksByBot),
        open: () => {},
        bot: () => null,
      });
    // "Show the gateway's own bot" off: the sidebar holds none of its tasks, so the link opens nothing.
    expect(drawn(false)).toContain('data-state="gone"');
    expect(drawn(false)).not.toContain("<button");
    // On: it is listed, and opens.
    expect(drawn(true)).toMatch(/<button type="button" class="thread-link">.*Router logs/);
  });

  it("is one chip for its task whatever its title holds, and nothing else in the message changes", () => {
    const links = here("Weekend trip");
    // Every printable ASCII character, Markdown's specials among them, some scripts and emoji.
    const ascii = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
    const sample = [...ascii, "Café", "日本語", "עברית", "हिन्दी", "🦀", "👩‍👩‍👧", "\u00a0", "\u2028"];
    const titles = [
      ...sample,
      sample.join(""),
      "^note",
      "<https://example.com>",
      "www.example.com",
      "a@example.com",
      "&#91;x&#93;",
      "&amp;",
      "*a* _b_ ~~c~~ `d` [e](f) ![g](h) | i | [^note]",
    ];
    const around = (link: string) => [
      `See ${link} and run \`npm ci\` *first* or _then_ ~~not~~ [docs](https://example.com) now.`,
      `| a | b |\n| - | - |\n| ${link} | \`x\` |`,
      `${link} \`x <b>\` y> <https://example.com/z> www.example.org`,
      `Read ${link}[^note] and [other](https://example.com/x).\n\n[^note]: My note.`,
      `${link}> after it`,
    ];
    const chip = /<button type="button" class="thread-link">.*?<\/button>/g;
    for (const title of titles) {
      const link = threadLinkMarkdown({ gateway: GATEWAY, key: KEY }, title)!;
      const at = (link.match(/\]\(/) ?? []).length;
      expect(at, JSON.stringify(title)).toBe(1);
      for (const [index, text] of around(link).entries()) {
        const html = draw(text, links);
        const said = `${JSON.stringify(title)} in case ${index}`;
        expect(html.match(chip), said).toHaveLength(1);
        expect(html, said).toContain("<b>Weekend trip</b>");
        // The same message with a word where the link was draws the same, the chip aside.
        expect(html.replace(chip, "§"), said).toBe(draw(around("§")[index]!, links));
      }
    }
  });

  it("is only its title where nothing opens a thread", () => {
    expect(draw(message, null)).toBe(
      '<div class="md" data-markdown=""><p>See Weekend trip for the plan.</p></div>',
    );
  });
});

describe("Copy link in a bot's menu", () => {
  it("is offered only for a conversation the gateway lists, never for a new bot's stand-in", () => {
    // A new bot: the gateway lists no conversation yet, and its main one is a stand-in.
    const standIn = botMainConversation("pip", []);
    expect(linkOffered(standIn, [])).toBe(false);
    expect(linkOffered(null, [])).toBe(false);
    // Once the gateway lists it, it is offered.
    expect(linkOffered(standIn, [standIn])).toBe(true);
    expect(linkOffered(standIn, [{ key: "agent:pip:dashboard:1" }])).toBe(false);
  });
});
