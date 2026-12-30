// A tag a bot writes among its words is one of them (#6971): on screen and in what Copy takes. Nothing it writes is ever drawn as HTML.
import { MAX_MARKDOWN_NESTING } from "@clawtrate/core";
import { readReplyTags } from "@clawtrate/engine/reply-tags";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/Markdown.tsx";
import { htmlOfMarkdown } from "../src/rich-copy.ts";

/** As it is drawn, without the marks that say which words are tags. */
const draw = (text: string) =>
  renderToStaticMarkup(createElement(Markdown, { text, reply: true })).replace(
    /<span data-reply-tag="">(.*?)<\/span>/g,
    "$1",
  );
/** What a reader sees of it: the text between the app's own elements. */
const seen = (text: string) =>
  draw(text)
    .replace(/<[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&");

describe("tags in a bot's reply", () => {
  it("#6971: a tag in a sentence, a heading, a table, a link or bold text shows as text", () => {
    for (const text of [
      'Put <Button kind="x"> beside <Save/>, then close </Form>.',
      "Use a <b> or a <kbd> for that.",
      "It ends with </em> here.",
      "Set <mark onclick='run()'>this</mark> aside.",
      "Between <!-- and --> nothing is drawn.",
      "Start with <?xml version='1.0'?> there.",
    ])
      expect(seen(text)).toBe(text);
    expect(seen("## The <Main> part")).toBe("The <Main> part");
    expect(draw("**The <Main> part**")).toContain("<strong>The &lt;Main&gt; part</strong>");
    expect(draw("[the <Nav> guide](https://example.com/nav)")).toMatch(
      /<a href="https:\/\/example\.com\/nav"[^>]*>the &lt;Nav&gt; guide/,
    );
    expect(seen("[the <Nav> guide][1]\n\n[1]: https://example.com/nav")).toContain(
      "the <Nav> guide",
    );
    expect(draw("| Tag |\n| --- |\n| a <Row> |")).toContain("<td>a &lt;Row&gt;</td>");
    expect(seen("- the <Item> row\n\n> the <Note> box")).toMatch(/the <Item> row\s*the <Note> box/);
  });

  it("#6971: no tag a bot writes becomes an element, however it is written", () => {
    for (const tag of [
      '<script>alert("hi")</script>',
      '<img src="x" onerror="alert(1)">',
      '<iframe src="https://example.com"></iframe>',
      '<a href="javascript:alert(1)">x</a>',
      '<KBD CLASS="x">y</KBD>',
      '<b style="color:red">z</b>',
    ]) {
      expect(seen(`See ${tag} here`)).toBe(`See ${tag} here`);
      expect(draw(`See ${tag} here`)).not.toMatch(/<(?:script|img|iframe|a|kbd|b)\b/i);
    }
    // One in a link's address stays in its address.
    const link = draw("[x](https://example.com/?q=<Button>)");
    expect(link).toContain('href="https://example.com/?q=%3CButton%3E"');
    expect(link).not.toContain("&lt;Button");
  });

  it("#6971: a very long line keeps every tag, paired or not", () => {
    const many = "x " + "<Row> <b> <!-- a --> </i> ".repeat(1_500);
    expect(seen(many)).toBe(many.trimEnd());
  });

  it("#6971: pairs of plain formatting are drawn as before, and an odd half is text", () => {
    expect(draw("Press <KBD>Enter</KBD> for H<sub>2</sub>O.")).toContain(
      "Press <kbd>Enter</kbd> for H<sub>2</sub>O.",
    );
    expect(draw("<b>a <i>b</i> c</b>")).toContain("<b>a <i>b</i> c</b>");
    // Crossed: the pair that closes in order is drawn, the other's halves are text.
    expect(draw("<b>a <i>b</b> c</i>")).toContain("&lt;b&gt;a <i>b&lt;/b&gt; c</i>");
    expect(draw("<b>The <i> tag</b>")).toContain("&lt;b&gt;The &lt;i&gt; tag&lt;/b&gt;");
    expect(draw("a<br>b<BR/>c")).toContain("a<br/>\nb<br/>\nc");
    const deep = MAX_MARKDOWN_NESTING + 8;
    const nested = draw("x " + "<b>".repeat(deep) + "y" + "</b>".repeat(deep));
    expect(nested.match(/<b>/g)).toHaveLength(MAX_MARKDOWN_NESTING);
    expect(nested.match(/&lt;\/?b&gt;/g)).toHaveLength(16);
  });

  it("#6971: while a reply comes in, no word of a tag that was shown goes away", () => {
    const whole = 'Put <Button kind="x"> beside it';
    for (let end = 1; end <= whole.length; end++)
      expect(seen(whole.slice(0, end)).trimEnd()).toBe(whole.slice(0, end).trimEnd());
    expect(seen("Press <kbd>Ent")).toBe("Press <kbd>Ent");
    expect(seen("Keep <!-- this")).toBe("Keep <!-- this");
  });

  it("#6971: code keeps its tags, a block of them stays code and a comment on its own line hidden", () => {
    expect(draw("Use `<Button>` here")).toContain("<code>&lt;Button&gt;</code>");
    expect(draw("<section>Trail</section>")).toContain("reply-code");
    expect(seen("One\n\n<!-- later -->\n\nTwo").replace(/\s+/g, " ")).toBe("One Two");
    expect(seen("<!-- a --> Between <!-- b -->")).toContain("Between");
  });

  it("#6971: Copy carries a reply's tags as text in its form too", () => {
    const form = (text: string) => htmlOfMarkdown(text, readReplyTags);
    expect(form("Use **<Button>** here")).toBe("<p>Use <strong>&lt;Button&gt;</strong> here</p>");
    expect(form("<b>Now</b> press <kbd>Enter</kbd><br>twice")).toBe(
      "<p><strong>Now</strong> press Enter<br>twice</p>",
    );
    expect(form("<section>Trail</section>")).toBe(
      "<pre><code>&lt;section&gt;Trail&lt;/section&gt;</code></pre>",
    );
    // A file's own copy leaves them out, as its preview does.
    expect(htmlOfMarkdown("Use <Button> here")).toBe("<p>Use  here</p>");
  });
});
