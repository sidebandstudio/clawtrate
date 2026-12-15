// Bot replies on the app's own surface. No data, embedded code or local path is
// ever given to the host as a link. Drawing inside the frame is checked in the browser.
import { MAX_DRAWN_PAGE_BYTES, MAX_MARKDOWN_NESTING } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/Markdown.tsx";
import { isFileLink } from "../src/ReplyFiles.tsx";
import { personalityExcerpt } from "../src/bots/Personality.tsx";
import { replyPageOf } from "../src/reply-markup.ts";
import { replyBlockOf } from "../src/work/CodeBlock.tsx";

const draw = (text: string, reply = true) =>
  renderToStaticMarkup(createElement(Markdown, { text, reply }));
const fence = (language: string, code: string, mark = "~~~") =>
  [mark + language, code, mark].join("\n");

describe("Files named in a bot's words", () => {
  it("F-115: a path the engine didn't hand is the bot's words alone: no link, no card, nothing to press", () => {
    for (const url of [
      "sandbox:/work/route%20notes.docx?token=secret#notes",
      "file:///work/route%20notes.docx",
      "/work/route%20notes.docx",
      "./route%20notes.docx",
      "../work/route%20notes.docx",
      "route%20notes.docx",
      "C:/work/route%20notes.docx",
      "clawtrate://file/other/other/id",
    ]) {
      expect(isFileLink(url)).toBe(true);
      const html = draw("[Open draft](" + url + ")");
      expect(html).toBe(
        '<div class="md" data-markdown="" data-reply="short"><p>Open draft</p></div>',
      );
    }
  });

  it("F-115: normal web links work, unsupported schemes stay words and no remote image loads", () => {
    const html = draw(
      "[Web](https://example.org/guide) [Bad](javascript:alert%281%29) [Empty]() ![Map](https://outside.example/map.png)",
    );
    expect(html).toContain('href="https://example.org/guide"');
    expect(html).toContain('rel="noreferrer noopener"');
    expect(html.match(/href=/g)).toHaveLength(1);
    expect(html).not.toMatch(/javascript:|<img|outside\.example/);
    expect(draw("[Draft](file:///docs/draft.docx)", false)).not.toMatch(/href=/);
  });

  it("F-065: an email link is words to copy, with its address, and a web link stays a link", () => {
    for (const reply of [true, false]) {
      const html = draw(
        "Write [to the team](mailto:team@example.com), ada@example.com, [Pip](xmpp:pip@example.com) or [the guide](https://example.org/guide).",
        reply,
      );
      expect(html).toContain(
        "Write to the team (team@example.com), ada@example.com, Pip (xmpp:pip@example.com) or ",
      );
      expect(html).toContain('<a href="https://example.org/guide"');
      expect(html.match(/<a /g)).toHaveLength(1);
    }
  });
});

describe("Visuals in a reply", () => {
  it("F-065: the app never interprets raw HTML, even when a document contains blank lines", () => {
    const body = "<html><body><header>Walk</header>\n\n<main>Day one</main></body></html>";
    const html = draw(body);
    expect(html.match(/data-page="html"/g)).toHaveLength(1);
    expect(html).toContain("&lt;header&gt;Walk&lt;/header&gt;");
    expect(html).toContain("Day one");
    expect(html).not.toMatch(/<header>|<main>|<iframe/);
    expect(draw("Ridge<br>Return")).toContain("Ridge<br/>\nReturn");
    expect(draw("Wait <em>here</em>.")).toContain("Wait <em>here</em>.");
    expect(draw("Press <kbd>Enter</kbd> for H<sub>2</sub>O.")).toContain(
      "Press <kbd>Enter</kbd> for H<sub>2</sub>O.",
    );
    expect(draw("Read the <mark>**report**</mark>.")).toContain(
      "<mark><strong>report</strong></mark>",
    );
    const marked = draw('Read <mark title="private" onclick="run()">this</mark>.');
    expect(marked).toContain("Read this.");
    expect(marked).not.toMatch(/<mark|onclick|private/);
    expect(draw("<section>Trail data</section>")).toContain(
      "&lt;section&gt;Trail data&lt;/section&gt;",
    );
  });

  it("F-065: only an explicitly requested complete preview opens on the drawing", () => {
    const svg = "<svg><text>Creek</text></svg>";
    expect(draw(fence("SVG preview", svg))).toContain("Expand preview");
    expect(draw("> ~~~svg preview\r\n> " + svg + "\r\n> ~~~")).toContain("Expand preview");
    expect(draw("~~~svg preview\n" + svg + "\n    ~~~")).toContain("before the closing fence");
    expect(draw("~~~svg preview\n" + svg + "\n> ~~~")).toContain("before the closing fence");
    expect(draw(fence("svg", svg))).not.toContain("Expand preview");
    expect(draw(fence("SVG preview", svg), false)).not.toContain("Expand preview");
    expect(draw(fence("html preview", "<p>Path</p>", "~~~~") + "~~")).toContain("Expand preview");
    expect(draw(fence("html preview", "<p>Path</p>", "~~~~") + "more")).toContain(
      "before the closing fence",
    );
    expect(replyPageOf("htm", " ", "preview")).toMatchObject({
      first: false,
      refusal: expect.any(String),
    });
    expect(replyPageOf("html", "é".repeat(MAX_DRAWN_PAGE_BYTES / 2 + 1), "preview")).toMatchObject({
      first: false,
      refusal: expect.any(String),
    });
    expect(replyPageOf("javascript", "1", "preview")).toBeUndefined();
    expect(replyBlockOf("constructor")).toEqual({ name: "constructor", markdown: false });
    expect(replyBlockOf("__proto__")).toEqual({ name: "__proto__", markdown: false });
  });

  it("F-065: excessive nesting leaves the whole answer as plain text", () => {
    const text = "> ".repeat(MAX_MARKDOWN_NESTING + 1) + "<strong>End of report</strong>";
    const html = draw(text);
    expect(html).toContain('class="md-plain"');
    expect(html).toContain("&lt;strong&gt;End of report&lt;/strong&gt;");
  });

  it("F-627: a personality excerpt is one short paragraph of words", () => {
    const text =
      "# Trail planner\n\nPlan **walks**. Check [notices](https://example.org) and `maps`.\n\nKeep it short.";
    expect(personalityExcerpt(text)).toBe("Plan walks. Check notices and maps.");
    expect(personalityExcerpt("# Title\n\n## Rules")).toBeNull();
    expect(personalityExcerpt("> ".repeat(MAX_MARKDOWN_NESTING + 1) + "Deep")).toBeNull();
    expect(personalityExcerpt("🌿".repeat(300))).toEqual("🌿".repeat(159) + "…");
  });
});
