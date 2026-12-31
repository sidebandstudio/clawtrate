// A message written one thing a line (#6453): its lines are drawn and copied as lines, and a
// bot's sentences wrapped at a width still run on. Its text stays as it was, so a quote counts such a break as the space every
// engine and app counts. What a browser draws of it: visual/message-lines.visual.spec.ts.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { createReplyCache, Markdown, ReplyCache } from "../src/Markdown.tsx";
import { readReplyTags } from "@clawtrate/engine/reply-tags";
import { typedMarkup } from "../src/reply-markup.ts";
import { htmlOfMarkdown, htmlOfSelection } from "../src/rich-copy.ts";

const draw = (text: string, reply = true, typed = false) =>
  renderToStaticMarkup(createElement(Markdown, { text, reply, typed }));
const LINED = '<p class="md-lines">';
const FIELDS = "MAP=red-valley\nTRAIL=dry\nTOWN=https://example.org/oak";

it("#6453: a plain message's lines are lines, a person's, a reply's and one drawn again", () => {
  expect(draw(FIELDS)).toContain(`${LINED}MAP=red-valley\nTRAIL=dry\nTOWN=<a`);
  expect(draw(FIELDS, false, true)).toContain(`${LINED}MAP=red-valley\nTRAIL=dry\nTOWN=<a`);
  const value = createReplyCache();
  const again = () =>
    renderToStaticMarkup(
      createElement(
        ReplyCache.Provider,
        { value },
        createElement(Markdown, { text: FIELDS, reply: true }),
      ),
    );
  expect(again()).toBe(draw(FIELDS));
  expect(value.read(FIELDS)).toBeDefined();
  expect(again()).toBe(draw(FIELDS));
  // A placeholder a person writes is no formatting.
  expect(draw("MAP=<one of the maps>\nTOWN=<its name>", false, true)).toContain(LINED);
});

it("#6453: a reply's fields with bold, italics or code in them are lines too", () => {
  for (const text of [
    "**Name:** Fern\n**Town:** Oak Hill",
    "**Name**: Fern\n*Town:* Oak Hill",
    "Name: `fern`\nTown: _Oak Hill_",
    "`--all`: shows every shelf, also the ones that are empty or have been closed\n`--open`: shows open ones",
    `**Name:** ${"a long note about it ".repeat(6)}\n**Town:** Oak Hill`,
    "**Fern** \u2013 waters the plants on the balcony every morning before eight\n**Moss** \u2013 rests",
    "https://example.org/a/long/way/to/the/first/of/the/pages/here\nhttps://example.org/b",
    "**Red\ngreen**\nblue",
    "Ready.\nShall I begin?",
  ])
    expect(draw(text), text).toContain(LINED);
});

/** Text wrapped at `width`, as a bot writes it: links and code stay whole. */
const wrapped = (text: string, width: number) => {
  const lines = [""];
  for (const [word] of text.matchAll(/\[[^\]]*\]\S*|`[^`]*`\S*|\S+/g)) {
    const line = lines.at(-1)!;
    if (line && line.length + 1 + word.length > width) lines.push(word);
    else lines[lines.length - 1] = line ? `${line} ${word}` : word;
  }
  return lines.join("\n");
};

it("#6453: a reply's sentences wrapped at a width never break in the middle", () => {
  const prose = [
    "I looked through the shelves this morning and moved the seed trays next to the window, since they need more light than the ferns do. Nothing else had to change, and the watering plan stays as it was.",
    "The **red trail** is open again and the **river trail stays closed** until the bridge is mended, so take the red one and turn back at the *old mill* before it gets dark. Bring `two lamps` and a map.",
    "**Note:** the greenhouse was too warm last night, so I opened the upper vents and wrote down the time. If it happens again, the plan is: open the lower vents too, wait an hour, and then tell me what it says.",
    "See [the guide to the northern shelves and what is kept on them](https://example.org/guide/northern/shelves) before you start, and then [the list](https://example.org/list) for what is missing: it is short.",
  ];
  for (const text of prose)
    for (let width = 60; width <= 120; width++) {
      // Its first words alone too: a paragraph of two lines has only one to go by.
      const all = wrapped(text, width).split("\n");
      for (let count = 2; count <= all.length; count++) {
        const source = all.slice(0, count).join("\n");
        expect(draw(source), source).not.toContain("md-lines");
        expect(htmlOfMarkdown(source, readReplyTags, false, true), source).toBe(
          htmlOfMarkdown(source),
        );
      }
    }
  // One break that a width made is enough, whatever the others are.
  const mixed = `Dear Fern,\n${wrapped(prose[1]!, 80)}`;
  expect(draw(mixed)).not.toContain("md-lines");
  // A person's own line breaks are theirs.
  expect(draw(mixed, false, true)).toContain(LINED);
  expect(draw(mixed, false)).not.toContain("md-lines");
});

it("#6453: lists, quotes, tables, code and files wrap as before", () => {
  for (const text of [
    "One line.",
    "One line.\n\nAnother.",
    "- A long item\n  carries on.",
    "1. First\ncarries on.",
    "> Quoted words\n> carry on.",
    "| a | b |\n| - | - |\n| 1 | 2 |",
    "```sh\necho one\necho two\n```",
    "## Title\nOne line.",
    "One  \ntwo",
    "One\\\ntwo",
  ]) {
    expect(draw(text), text).not.toContain("md-lines");
    expect(draw(text, false, true), text).toBe(draw(text, false));
    expect(htmlOfMarkdown(text, typedMarkup(), true), text).toBe(htmlOfMarkdown(text));
  }
  expect(draw(FIELDS, false)).toContain("<p>MAP=red-valley\nTRAIL=dry");
});

it("#6453: a drawn line leaves the reply's text as every engine and app counts it", () => {
  // One break of each kind, words that repeat over the same lines, and links on both sides of one.
  for (const text of [
    FIELDS,
    "Keep sets.  Then\r\nleave it. \n Done.\n\nKeep sets.  Then\r\nleave it. \n Done.",
    "Keep sets\ntogether.  \nHard\\\nbreaks\nstay.",
    "https://example.org/a\nhttps://example.org/b\n[see\nit](https://example.org/c)",
    "**Name:** Fern\n**Town:** `oak\nhill`  \n*The\nend*",
  ]) {
    const drawn = draw(text, false, true);
    expect(drawn, text).toContain(LINED);
    expect(draw(text).replace(/ data-reply="\w+"/, ""), text).toBe(drawn);
    // The same nodes and characters, but for the line end after a hard break, which draws nothing.
    expect(drawn.replaceAll(LINED, "<p>"), text).toBe(
      draw(text, false).replaceAll("<br/>\n", "<br/>"),
    );
  }
  // Else a hard break in such a paragraph would be drawn as two.
  expect(draw("One\ntwo  \nthree")).toContain(`${LINED}One\ntwo<br/>three</p>`);
  expect(draw("One\n**two  \nthree**")).toContain("One\n<strong>two<br/>three</strong></p>");
  expect(draw("One<br>\ntwo\nthree")).toContain(`${LINED}One<br/>two\nthree</p>`);
});

it("#6453: the lines of a plain message paste as lines, from Copy and from a selection", () => {
  expect(htmlOfMarkdown("One\ntwo  \nthree\r\nfour\n\n- a\n  b", typedMarkup(), true)).toBe(
    "<p>One<br>two<br>three<br>four</p><ul><li>a\nb</li></ul>",
  );
  expect(htmlOfMarkdown("**One:** 1\n**two\n3**", readReplyTags, false, true)).toBe(
    "<p><strong>One:</strong> 1<br><strong>two<br>3</strong></p>",
  );
  expect(htmlOfMarkdown("One\ntwo")).toBe("<p>One\ntwo</p>");

  const text = (textContent: string) => ({ nodeType: 3, textContent, parentNode: null });
  const element = (tagName: string, name: string, childNodes: object[], href?: string) => ({
    nodeType: 1,
    nodeName: tagName,
    tagName,
    childNodes,
    parentNode: null,
    getAttribute: (of: string) => (of === "href" ? (href ?? null) : null),
    hasAttribute: () => false,
    classList: { contains: (of: string) => of === name },
  });
  const part = (childNodes: object[]) =>
    ({ nodeType: 11, firstChild: childNodes[0], childNodes }) as unknown as DocumentFragment;
  const words = () => [
    text("One\n"),
    element("A", "", [text("two")], "https://example.org/"),
    text("\n"),
    text("three"),
  ];
  const lines = 'One<br><a href="https://example.org/">two</a><br>three';
  const of = (fragment: DocumentFragment, holder?: object) =>
    htmlOfSelection(
      fragment,
      "One\ntwo\nthree",
      holder && {
        range: { commonAncestorContainer: holder } as unknown as Range,
        root: null as unknown as Node,
      },
    );
  expect(of(part([element("P", "md-lines", words())]))).toBe(`<p>${lines}</p>`);
  // A selection inside the paragraph holds only its words.
  expect(of(part(words()), element("P", "md-lines", []))).toBe(`<p>${lines}</p>`);
  expect(of(part([element("P", "", [text("One\ntwo")])]))).toBe("<p>One\ntwo</p>");
});

it("#6453: a verse and a long reply keep each short line on display and in Copy", () => {
  const verse = "Along the river\nA lantern rocks\nThe reeds bow low";
  for (const text of [
    verse,
    Array.from({ length: 150 }, (_, i) => `Field ${i}: green`).join("\n"),
  ]) {
    expect(draw(text)).toContain(`${LINED}${text}</p>`);
    expect(htmlOfMarkdown(text, readReplyTags, false, true)).toBe(
      `<p>${text.replaceAll("\n", "<br>")}</p>`,
    );
  }
});

it("#8741: a raised or lowered number stays one in Copy", () => {
  expect(htmlOfMarkdown("10<sup>3</sup> L of H<sub>2</sub>O", readReplyTags, false, true)).toBe(
    "<p>10<sup>3</sup> L of H<sub>2</sub>O</p>",
  );
});
