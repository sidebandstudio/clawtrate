// A Markdown file whose table has two lines in a cell, which Markdown can only write as `<br>`.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Markdown } from "../src/Markdown.tsx";
import { htmlOfMarkdown } from "../src/rich-copy.ts";
import { parseMarkdownTree } from "../src/work/markdown-tree.ts";
import { markdownTable } from "../src/work/table-copy.ts";

// Written by the app's own "Copy as Markdown table".
const text = markdownTable(["Day", "Who"], [["Monday", "Ann 9:00\nBo 10:00"]]);
/** As the reader draws a file: from the tree its worker parsed. */
const file = (source: string) =>
  renderToStaticMarkup(createElement(Markdown, { text: source, tree: parseMarkdownTree(source) }));

it("#9429: the same table in a reply keeps the two lines apart", () => {
  const reply = renderToStaticMarkup(createElement(Markdown, { text, reply: true }));
  expect(reply).toMatch(/Ann 9:00<br\/>\s*Bo 10:00/);
  expect(file("Ann 9:00\\\nBo 10:00")).toMatch(/Ann 9:00<br\/>\s*Bo 10:00/);
});

it("#9429: a cell's two lines in a file's Preview don't run into one word", () => {
  expect(text).toContain("Ann 9:00<br>Bo 10:00");
  expect(file(text)).not.toContain("Ann 9:00Bo 10:00");
});

it("#9429: nor in what Copy gives of the file", () => {
  expect(htmlOfMarkdown(text)).not.toContain("Ann 9:00Bo 10:00");
});

it("#9429: every other tag stays undrawn", () => {
  expect(file("One <b>two</b><script>three</script>")).not.toMatch(/<b>|script/);
});
