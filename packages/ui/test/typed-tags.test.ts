// A person's own message stands as they typed it, words in angle brackets too (#5887): in its
// bubble, whole or in part, and in what Copy takes. Nothing typed is ever drawn as HTML, and the
// Markdown around it is drawn as before.

import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/Markdown.tsx";
import { typedMarkup } from "../src/reply-markup.ts";
import { htmlOfMarkdown } from "../src/rich-copy.ts";
import { PersonText } from "../src/whole-text.tsx";

const bubble = (words: ReactNode) => createElement("div", { className: "bubble" }, words);
const own = (text: string) => renderToStaticMarkup(createElement(PersonText, { text, bubble }));
/** What a reader sees of it: the text between the app's own elements. */
const seen = (html: string) =>
  html
    .replace(/<[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");

describe("tags in a person's own message", () => {
  it("#5887: a block of tags shows whole, line by line, and is no code block", () => {
    const block = '<div class="card">\n  <p>Water the **ferns**</p>\n</div>';
    const html = own(block);
    expect(seen(html)).toBe(block);
    expect(html).toContain('<pre class="md-plain">');
    expect(html).not.toContain("reply-code");
    expect(html).not.toMatch(/<p>|class="card"/);
    // Between paragraphs, each keeps its place.
    expect(seen(own(`Fix this:\n\n${block}\n\nThen stop.`)).replace(/\n+/g, "\n")).toBe(
      `Fix this:\n${block}\nThen stop.`,
    );
  });

  it("#5887: a tag in a sentence, a heading, a table, a link or bold text shows as typed", () => {
    expect(seen(own('Put <Button kind="x"> beside <b>Save</b>, then a <br> here.'))).toBe(
      'Put <Button kind="x"> beside <b>Save</b>, then a <br> here.',
    );
    expect(seen(own("## The <main> part"))).toBe("The <main> part");
    expect(seen(own("**The <main> part**"))).toBe("The <main> part");
    expect(seen(own("[the <nav> guide](https://example.com/nav)"))).toBe("the <nav> guide");
    expect(seen(own("| Tag |\n| --- |\n| <hr> |"))).toContain("<hr>");
    expect(own("**The <main> part**")).toContain("<strong>The &lt;main&gt; part</strong>");
  });

  it("#5887: a tag alone in a list's item, a quote or a note shows as typed", () => {
    const html = own("- <header>\n- the <nav> bar\n\n> <footer>\n\nSee.[^1]\n\n[^1]: <aside>");
    for (const tag of ["<header>", "the <nav> bar", "<footer>", "<aside>"])
      expect(seen(html), tag).toContain(tag);
    expect(html.match(/<li>/g)).toHaveLength(2);
    expect(html).toContain("<blockquote>");
  });

  it("#5887: a comment, a script and a handler are words, never elements", () => {
    const typed = [
      "<!-- later -->",
      '<script>alert("hi")</script>',
      '<img src="x" onerror="alert(1)">',
      '<iframe src="https://example.com"></iframe>',
    ];
    for (const text of typed) {
      expect(seen(own(text)), text).toBe(text);
      expect(seen(own(`See ${text} here`)), text).toBe(`See ${text} here`);
      expect(own(text), text).not.toMatch(/<(?:script|img|iframe|!--)/);
      expect(own(`See ${text} here`), text).not.toMatch(/<(?:script|img|iframe|!--)/);
    }
  });

  it("#5887: bold, lists, links and code in a person's message are drawn as before", () => {
    const text =
      "**Now** and *soon*\n\n1. one\n2. two\n\n- [ ] open\n\n[guide](https://example.com/guide), `a < b` and 3 < 4 > 2\n\n~~~html\n<p>Path</p>\n~~~";
    const plain = renderToStaticMarkup(createElement(Markdown, { text }));
    // Ids are made anew for each drawing.
    const same = (html: string) => html.replace(/_R_\w*_/g, "id");
    expect(same(own(text))).toBe(same(`<div class="bubble">${plain}</div>`));
  });

  it("#9454: a short answer behind brackets shows as typed, and a link's address is still only its link's", () => {
    expect(seen(own("[Q1]: yes\n[Q2]: no"))).toBe("[Q1]: yes\n[Q2]: no");
    expect(own("[Q1]: yes\n[Q2]: no").match(/<p/g)).toHaveLength(1);
    expect(seen(own('Book the table.\n\n[Day]: Friday "late"\n\n[Who]: <Ada>'))).toMatch(
      /^Book the table\.\s*\[Day\]: Friday "late"\s*\[Who\]: <Ada>$/,
    );
    expect(seen(own("> [Day]: Friday"))).toContain("[Day]: Friday");
    const linked = own("See [the guide][1].\n\n[1]: https://example.com/guide\n[Day]: Friday");
    expect(linked).toContain('href="https://example.com/guide"');
    expect(seen(linked)).toMatch(/^See the guide\.\s*\[Day\]: Friday$/);
    const copied = (text: string) => htmlOfMarkdown(text, typedMarkup(), true);
    expect(copied("Book it.\n\n[Day]: Friday\n[Time]: 7")).toBe(
      "<p>Book it.</p><p>[Day]: Friday<br>[Time]: 7</p>",
    );
    // A mention of the label doesn't make the answer an address, and a second answer stays too.
    const mentioned = "My answers to [Q1] and [the **second**][Q2]:\n\n[Q1]: yes\n[Q2]: no";
    expect(seen(own(mentioned)).replace(/\n+/g, "\n")).toBe(mentioned.replace("\n\n", "\n"));
    expect(copied("[Day] is free\n\n[Day]: Friday\n[Day]: Saturday")).toBe(
      "<p>[Day] is free</p><p>[Day]: Friday<br>[Day]: Saturday</p>",
    );
    const twice = own("[Site]\n\n[Site]: https://example.com/a\n[Site]: https://example.com/b");
    expect(twice).toContain('href="https://example.com/a"');
    expect(seen(twice)).toMatch(/^Site\s*\[Site\]: https:\/\/example\.com\/b$/);
    // Each keeps its line in a list, in a quote and after two spaces.
    for (const text of [
      "- [Q1]: yes\n  [Q2]: no",
      "> [Q1]: yes\n> [Q2]: no",
      "[Q1]: yes  \n[Q2]: no",
      "[Q1]: yes\r\n[Q2]: no",
    ])
      expect(copied(text), text).toMatch(/\[Q1\]: yes(?:<br>|\n)\[Q2\]: no/);
    expect(seen(own("[^1]: yes\n[^2]: no"))).toBe("[^1]: yes\n[^2]: no");
    // A bot's reply and a file leave it out, as before.
    expect(
      renderToStaticMarkup(createElement(Markdown, { text: "Hi\n\n[Day]: Friday" })),
    ).not.toContain("Friday");
  });

  it("#5887: a file's preview still leaves its tags out", () => {
    const file = renderToStaticMarkup(
      createElement(Markdown, { text: "<div>Side</div>\n\nA <kbd>key</kbd>." }),
    );
    expect(seen(file).trim()).toBe("A key.");
  });

  it("#5887: Copy carries a message's tags as text in its form too", () => {
    expect(
      htmlOfMarkdown("<div>\n  <p>Hi</p>\n</div>\n\nUse **<Button>** here", typedMarkup()),
    ).toBe(
      "<pre><code>&lt;div&gt;\n  &lt;p&gt;Hi&lt;/p&gt;\n&lt;/div&gt;</code></pre>" +
        "<p>Use <strong>&lt;Button&gt;</strong> here</p>",
    );
    // A file's own copy leaves them out, as before.
    expect(htmlOfMarkdown("Use <Button> here")).toBe("<p>Use  here</p>");
  });
});
