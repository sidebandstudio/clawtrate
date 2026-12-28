// Whether a bot's message can be drawn as a reply with nothing in it left out (#4887). A reply drops
// what its Markdown keeps off the page, such as a comment. In a message between bots a person has to
// see it, so such a message is shown as it was written.

import { MAX_MARKDOWN_NESTING } from "@clawtrate/core";
import type { Nodes } from "mdast";
import { nestingOf } from "../work/artifact.ts";
import { parseMarkdownTree } from "../work/markdown-tree.ts";

/**
 * Whether a reply would leave out something in `text`: a tag or a comment outside code, a link's
 * definition, a title on a link or a picture, a word after a code block's language, a table's cell
 * past its last column, a footnote that nothing in the message itself points to, or the spaces a
 * first line begins with, which in code or settings are part of what was asked (#6593).
 */
export function losesWords(text: string): boolean {
  // Deeper than this, `Markdown` shows the text as it was written.
  if (nestingOf(text) > MAX_MARKDOWN_NESTING) return false;
  if (/^(?:[^\S\n]*\n)*[^\S\n]+\S/.test(text)) return true;
  const pointedTo = new Set<string>();
  let footnotes = 0;
  const loses = (node: Nodes, inFootnote: boolean, columns: number): boolean => {
    switch (node.type) {
      case "html":
      case "definition":
        return true;
      case "link":
      case "image":
        if (node.title) return true;
        break;
      case "code":
        // "preview" asks for the block's page to be drawn first (`replyPageOf`).
        return node.meta != null && node.meta.trim().toLowerCase() !== "preview";
      case "table":
        columns = node.align?.length ?? 0;
        break;
      case "tableRow":
        if (node.children.length > columns) return true;
        break;
      case "footnoteReference":
        if (!inFootnote) pointedTo.add(node.identifier);
        break;
      case "footnoteDefinition":
        footnotes += 1;
        inFootnote = true;
    }
    return "children" in node && node.children.some((child) => loses(child, inFootnote, columns));
  };
  return loses(parseMarkdownTree(text), false, 0) || footnotes > pointedTo.size;
}
