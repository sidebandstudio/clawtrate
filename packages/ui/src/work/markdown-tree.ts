// A Markdown file's Preview parsed as the reader's renderer parses it (`remark-gfm` over
// `mdast-util-from-markdown`), for its worker (#1632). Source positions are dropped, so handing
// the tree to the page copies only what the renderer draws.

import { endBareAddresses } from "@clawtrate/engine/bare-addresses";
import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

/** `markdown` parsed as GitHub-flavored Markdown, without source positions. */
export function parseMarkdownTree(markdown: string): Root {
  const tree = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  endBareAddresses(tree);
  // A loop, not a recursion: a tree within the nesting bound can still be wide.
  const stack: Nodes[] = [tree];
  for (let node = stack.pop(); node; node = stack.pop()) {
    delete node.position;
    if ("children" in node) for (const child of node.children) stack.push(child);
  }
  return tree;
}
