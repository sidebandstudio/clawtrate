// Bot replies on the app's own surface. No data, embedded code or local path is
// ever given to the host as a link. Drawing inside the frame is checked in the browser.
import { MAX_DRAWN_PAGE_BYTES, MAX_MARKDOWN_NESTING } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createReplyCache, Markdown, ReplyCache } from "../src/Markdown.tsx";
import { fileLinkPath, isFileLink, labelHasPath } from "../src/link-paths.ts";
import { personalityExcerpt } from "../src/bots/Personality.tsx";
import { replyPageOf } from "../src/reply-markup.ts";
import { htmlOfMarkdown } from "../src/rich-copy.ts";
import { replyBlockOf } from "../src/work/CodeBlock.tsx";
import { codeExcerpt, linesOf } from "../src/work/code-lines.ts";

const draw = (text: string, reply = true) =>
  renderToStaticMarkup(createElement(Markdown, { text, reply }));
const fence = (language: string, code: string, mark = "~~~") =>
  [mark + language, code, mark].join("\n");

it("#3965: a folded block sends only the first 15 lines for colouring as more lines arrive", () => {
  const first = "let sample = 2;\n".repeat(14) + "\n";
  for (const text of [
    "",
    "\n",
    "a\n\n",
    first,
    first + "last",
    first + "\n",
    first + "x\n".repeat(2200),
  ]) {
    const { source, foldedCount } = codeExcerpt(text, false);
    const lines = linesOf(text);
    expect(linesOf(source)).toEqual(lines.slice(0, 15));
    expect(source).toBe(lines.length > 15 ? first : text);
    expect(foldedCount).toBe(lines.length > 15 ? lines.length : null);
    expect(codeExcerpt(text, true)).toEqual({ source: text, foldedCount: null });
  }
});

describe("#3464: returning to a chat", () => {
  const drawWith = (value: ReturnType<typeof createReplyCache>, text: string, reply = true) =>
    renderToStaticMarkup(
      createElement(ReplyCache.Provider, { value }, createElement(Markdown, { text, reply })),
    );

  it("#3464: reuses a reply's parse without reusing its links or applying reply rules to a file", () => {
    const cache = createReplyCache();
    const text =
      "Press <kbd>Enter</kbd>. **Ready**. [More](https://example.org).\n\n" +
      "| One | Two |\n| --- | --- |\n| X | Y |\n\n" +
      fence("html", "<p>Sample</p>");
    const first = drawWith(cache, text);
    const parsed = cache.read(text);
    expect(parsed).toBeDefined();
    expect(first).toBe(draw(text));
    expect(drawWith(cache, text)).toBe(first);
    expect(cache.read(text)).toBe(parsed);
    expect(drawWith(cache, text, false)).toBe(draw(text, false));
    expect(drawWith(cache, text, false)).not.toBe(first);
    expect(createReplyCache().read(text)).toBeUndefined();
  });

  it("#3464: keeps recent replies within a budget and skips a single very large reply", () => {
    const cache = createReplyCache();
    const reply = (index: number) => "Reply " + index + " " + "x".repeat(12_000);
    drawWith(cache, reply(0));
    for (let i = 1; i <= 24; i++) {
      drawWith(cache, reply(i));
      expect(cache.read(reply(0))).toBeDefined();
    }
    expect(cache.read(reply(1))).toBeUndefined();
    const large = "y".repeat(40_000);
    drawWith(cache, large);
    expect(cache.read(large)).toBeUndefined();
    expect(cache.read(reply(24))).toBeDefined();
  });
});

describe("Files named in a bot's words", () => {
  it("F-115: a path the engine didn't hand keeps its label and shows the path in code, with no link or card", () => {
    for (const [url, shown] of [
      ["sandbox:/work/route%20notes.docx?token=secret#notes", "sandbox:/work/route notes.docx"],
      ["file:///work/route%20notes.docx", "/work/route notes.docx"],
      ["file://localhost/work/config.ts#L12", "/work/config.ts:12"],
      ["file:///C:/work/config.ts#L4-L9", "C:/work/config.ts:4-9"],
      ["/work/route%20notes.docx", "/work/route notes.docx"],
      ["./route%20notes.docx", "./route notes.docx"],
      ["../work/route%20notes.docx", "../work/route notes.docx"],
      ["route%20notes.docx", "route notes.docx"],
      ["C:/work/route%20notes.docx", "C:/work/route notes.docx"],
      ["src/router/config.ts#L42", "src/router/config.ts:42"],
      ["src/router/config.ts#L42-L50", "src/router/config.ts:42-50"],
      ["src/router/config.ts#L42-50", "src/router/config.ts:42-50"],
      ["src/a.ts?x=1#L3", "src/a.ts:3"],
      ["./docs/deploy.md#rollback", "./docs/deploy.md"],
      ["./docs/deploy.md", "./docs/deploy.md"],
      ["config.ts:42", "config.ts:42"],
    ] as const) {
      expect(isFileLink(url), url).toBe(true);
      expect(fileLinkPath(url), url).toBe(shown);
      for (const reply of [true, false]) {
        const html = draw("[Open draft](" + url + ")", reply);
        expect(html).not.toMatch(/href=|<button|token=secret/);
        expect(html).toContain(
          `<p>Open draft<span data-counted=""> </span><span class="md-code-run"><span data-counted="">(<code>${shown}</code>)</span></span></p>`,
        );
      }
    }
    // An unmatched internal handoff reference stays the label alone (no internal id shown).
    expect(isFileLink("clawtrate://file/other/other/id")).toBe(true);
    expect(draw("[Open draft](clawtrate://file/other/other/id)")).toBe(
      '<div class="md" data-markdown="" data-reply="short"><p>Open draft</p></div>',
    );
  });

  it("F-115: a file link does not repeat the path when the label already is or ends with it", () => {
    for (const [markdown, expected] of [
      ["[src/router/config.ts](src/router/config.ts)", "<p>src/router/config.ts</p>"],
      [
        "[`src/router/config.ts:42`](src/router/config.ts#L42)",
        '<p><span class="md-code-run"><code>src/router/config.ts:42</code></span></p>',
      ],
      ["[src/router/config.ts#L42](src/router/config.ts#L42)", "<p>src/router/config.ts#L42</p>"],
      [
        "[See src/router/config.ts:42](src/router/config.ts#L42)",
        "<p>See src/router/config.ts:42</p>",
      ],
      ["[docs/deploy.md](./docs/deploy.md)", "<p>docs/deploy.md</p>"],
      ["[./docs/deploy.md](docs/deploy.md)", "<p>./docs/deploy.md</p>"],
      [
        "[./docs/deploy.md#rollback](./docs/deploy.md#rollback)",
        "<p>./docs/deploy.md#rollback</p>",
      ],
      ["[src/a.ts?x=1#L3](src/a.ts?x=1#L3)", "<p>src/a.ts?x=1#L3</p>"],
      ["[What? See src/a.ts](src/a.ts)", "<p>What? See src/a.ts</p>"],
      ["[/other/draft.docx](file:///other/draft.docx)", "<p>/other/draft.docx</p>"],
      // Keeping the line number when the label names only the file, and keeping a distinct file name.
      [
        "[src/router/config.ts](src/router/config.ts#L42)",
        '<p>src/router/config.ts<span data-counted=""> </span><span class="md-code-run"><span data-counted="">(<code>src/router/config.ts:42</code>)</span></span></p>',
      ],
      [
        "[my-config.ts](config.ts)",
        '<p>my-config.ts<span data-counted=""> </span><span class="md-code-run"><span data-counted="">(<code>config.ts</code>)</span></span></p>',
      ],
      [
        "[](src/router/config.ts#L42)",
        '<p><span class="md-code-run"><code data-counted="">src/router/config.ts:42</code></span></p>',
      ],
      [
        "See [the router config](src/router/config.ts#L42).",
        '<p>See the router config<span data-counted=""> </span><span class="md-code-run"><span data-counted="">(<code>src/router/config.ts:42</code>)</span>.</span></p>',
      ],
    ] as const) {
      expect(draw(markdown), markdown).toBe(
        `<div class="md" data-markdown="" data-reply="short">${expected}</div>`,
      );
    }
    expect(labelHasPath("old_config.ts", "config.ts")).toBe(false);
    expect(labelHasPath("v2.config.ts", "config.ts")).toBe(false);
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
        'Write to the team<span data-counted=""> (team@example.com)</span>, ada@example.com, Pip<span data-counted=""> (xmpp:pip@example.com)</span> or ',
      );
      expect(html).toContain('<a href="https://example.org/guide"');
      expect(html.match(/<a /g)).toHaveLength(1);
    }
  });
});

describe("Addresses in a bot's words", () => {
  const hrefs = (text: string) =>
    [...draw(text).matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map((each) => each.slice(1));

  it("#8949: a bare address ends at Chinese or Japanese punctuation, which stays as words", () => {
    const text =
      "见 https://a.example/x。然后（https://b.example/y）、https://c.example/z、www.d.example，好。“https://e.example/q”";
    expect(hrefs(text)).toEqual([
      ["https://a.example/x", "https://a.example/x"],
      ["https://b.example/y", "https://b.example/y"],
      ["https://c.example/z", "https://c.example/z"],
      ["http://www.d.example", "www.d.example"],
      ["https://e.example/q", "https://e.example/q"],
    ]);
    for (const drawn of [draw(text), draw(text, false), htmlOfMarkdown(text)!])
      expect(drawn.replace(/<[^>]*>/g, "")).toBe(text);
    expect(hrefs("「https://a.example/x?.」と")).toEqual([
      ["https://a.example/x", "https://a.example/x"],
    ]);
  });

  it("#8949: an address with other letters in it, or one that says where it ends, is as it was", () => {
    for (const [text, url] of [
      [
        "https://ja.example.org/wiki/けいおん・人々 です",
        "https://ja.example.org/wiki/けいおん・人々",
      ],
      ["https://例え.example/パス?q=値 を", "https://例え.example/パス?q=値"],
      ["<https://a.example/x。y>", "https://a.example/x。y"],
      ["[見る](https://a.example/x。y)", "https://a.example/x。y"],
      ["https://a.example/x_(y), then", "https://a.example/x_(y)"],
    ])
      expect(
        hrefs(text!).map(([href]) => decodeURI(href!)),
        text,
      ).toEqual([url]);
  });

  it("#8941: a link to a phone number says the number, unless its words do", () => {
    const words = (text: string) => draw(text).replace(/<[^>]*>/g, "");
    expect(words("[Call the clinic](tel:+15550100).")).toBe("Call the clinic (+15550100).");
    expect(words("[+1 555-0100](tel:+15550100)")).toBe("+1 555-0100");
    expect(words("[Room 12](tel:+15550112)")).toBe("Room 12 (+15550112)");
    expect(draw("[Call](tel:+15550100)")).not.toContain("href");
    expect(htmlOfMarkdown("[Call the clinic](tel:+15550100)")).toBe(
      "<p>Call the clinic (+15550100)</p>",
    );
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
    // Its attributes are words too (#6971), and it is no element.
    expect(marked).toContain(
      '&lt;mark title=&quot;private&quot; onclick=&quot;run()&quot;&gt;</span>this<span data-reply-tag="">&lt;/mark&gt;',
    );
    expect(marked).not.toContain("<mark");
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
