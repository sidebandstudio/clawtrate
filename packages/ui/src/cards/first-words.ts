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

/** A Windows path: its backslashes are its own, before a full stop or a mark too. */
const WINDOWS_PATH = /\b[A-Za-z]:\\|\\\\\w/;
/** The most lines kept: a card is drawn again and again while a reply beside it comes in. */
export const MAX_FIRST_WORDS = 500;
const kept = new Map<string, string>();

/** Whether the marks around `text`'s part from `from` to `to` belong to a path, a file's name or a sum. */
function isWritten(text: string, from: number, to: number): boolean {
  const [before, after] = [text[from - 1] ?? "", text.slice(to, to + 2)];
  // `10*20*30`: a star with a letter or a digit on both sides is no mark of anybody's.
  if (text[from] === "*" && /\w/.test(before) && /^\w/.test(after)) return true;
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
      if (isWritten(text, from, to)) return text.slice(from, to);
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
      if (!found) continue;
      // An answer can begin with its number: only a list's own first one is a mark.
      const counts = node.type === "list" && node.ordered === true && node.start !== 1;
      const number = counts && child === node.children[0] ? /^\d+[.)]/ : null;
      const said = number?.exec(text.slice(node.position!.start.offset))?.[0];
      return said === undefined ? found : `${said} ${found}`;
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
  const held = kept.get(read);
  if (held !== undefined) return held;
  const line = wordsOf(read);
  if (kept.size >= MAX_FIRST_WORDS) kept.delete(kept.keys().next().value!);
  kept.set(read, line);
  return line;
}

export function wordsOf(read: string): string {
  // Its first paragraph nearly always has them, and is far less to read.
  const first = /^\s*\S[^]*?(?=\n[ \t]*\n|$)/.exec(read)?.[0] ?? "";
  try {
    for (const part of first === read ? [read] : [first, read]) {
      if (!MARKS.test(part)) return "";
      const extensions = WINDOWS_PATH.test(part)
        ? [gfm(), { disable: { null: ["characterEscape"] } }]
        : [gfm()];
      const found = lineIn(
        fromMarkdown(part, { extensions, mdastExtensions: [gfmFromMarkdown()] }),
        part,
      );
      if (found) return found;
    }
  } catch {
    // Deeply nested Markdown can exhaust the parser's stack.
  }
  return "";
}
