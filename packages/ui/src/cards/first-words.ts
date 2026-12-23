// The words a folded message shows, read from its Markdown as the chat reads it. Not
// `plainPreview`: that takes out every asterisk, underscore and tilde, and `2 * 3` or a
// `snake_case_name` would lose its own.

import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

/** A folded line shows far less than this: no more of a long message is read for it. */
const READ_CHARS = 1_000;
/** What a mark begins with. Words with none of these are shown as they are. */
const MARKS = /[*_~`#>[\]|\\&<+=-]|\d[.)]/;
const NOT_SHOWN = /^(?:<br\s*\/?>|<!--[^]*?-->)$/i;

/** Whether the marks around `text`'s part from `from` to `to` belong to a path or a file's name. */
function inPath(text: string, from: number, to: number): boolean {
  const [before, after] = [text[from - 1] ?? "", text.slice(to, to + 2)];
  const [starts, ends] = [/[/\\]/.test(before), /^[/\\]/.test(after)];
  return text[from] === "_" ? starts || ends || /^\.\w/.test(after) : starts && ends;
}

/** The words in `node`, on the lines they are written on. */
function wordsIn(node: Nodes, text: string): string {
  switch (node.type) {
    case "text":
    case "inlineCode":
      return node.value;
    case "html":
      return NOT_SHOWN.test(node.value) ? " " : node.value;
    case "break":
      return "\n";
    case "emphasis":
    case "strong":
    case "delete": {
      const [from, to] = [node.position!.start.offset!, node.position!.end.offset!];
      if (inPath(text, from, to)) return text.slice(from, to);
    }
  }
  return "children" in node ? node.children.map((child) => wordsIn(child, text)).join("") : "";
}

/** The first line with words in `node`, a block, or what holds blocks. */
function lineIn(node: Nodes, text: string): string {
  if (["table", "definition", "footnoteDefinition"].includes(node.type)) return "";
  if ("children" in node && node.type !== "paragraph" && node.type !== "heading") {
    for (const child of node.children) {
      const found = lineIn(child, text);
      if (found) return found;
    }
    return "";
  }
  const words = node.type === "code" ? node.value : wordsIn(node, text);
  const line = words.split("\n").find((each) => each.trim()) ?? "";
  return line.replace(/\s+/g, " ").trim();
}

/** The first line of `text` that has words, without its Markdown's marks; "" when none has. */
export function firstWords(text: string): string {
  const read = text.slice(0, READ_CHARS);
  // Its first paragraph nearly always has them, and is far less to read.
  const first = /^\s*\S[^]*?(?=\n[ \t]*\n|$)/.exec(read)?.[0] ?? "";
  try {
    for (const part of first === read ? [read] : [first, read]) {
      if (!MARKS.test(part)) return "";
      const found = lineIn(
        fromMarkdown(part, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }),
        part,
      );
      if (found) return found;
    }
  } catch {
    // Deeply nested Markdown can exhaust the parser's stack.
  }
  return "";
}
