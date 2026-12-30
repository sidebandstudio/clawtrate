import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { readReplyTags } from "../reply-tags.ts";

/** What starts apart from the words before it: a block, or a table's cell. */
const APART = new Set<Nodes["type"]>(["paragraph", "heading", "tableCell", "code"]);
/** What holds raw HTML as a block of its own, which the chat shows as code. */
const HOLDS_BLOCKS = new Set<Nodes["type"]>([
  "root",
  "blockquote",
  "listItem",
  "footnoteDefinition",
]);
const NOT_SHOWN = /^(?:<br\s*\/?>|<!--[^]*?-->)\s*$/i;

/** A run of characters as long as a device's token, 43 characters, or longer. */
export const LONG_RUN = /[\w-]{43,}/g;
const bare = (text: string) => text.replaceAll("_", "");

const times = (text: string, run: string) => text.split(run).length - 1;

/**
 * Whether `words` hold a long run of `markdown`, any time it is said, with some of its underscores
 * read as emphasis. A device hides its own token in an excerpt only where it is as it was written.
 */
function lostUnderscores(markdown: string, words: string): boolean {
  const runs = new Set((markdown.match(LONG_RUN) ?? []).filter((run) => run.includes("_")));
  if (runs.size === 0) return false;
  const all = bare(words);
  return [...runs].some((run) => times(all, bare(run)) > times(words, run));
}

/**
 * A message's words as the chat draws them, read from its Markdown as the chat reads it: code as
 * it is written, and no Markdown marks, list bullets, link addresses or name of a code block's
 * language. Null when the parser can't read it, or read emphasis into a long token. `typed`: a
 * person's own message, which the chat draws with every tag they typed.
 */
export function drawnWords(markdown: string, typed = false): string | null {
  const stack: Nodes[] = [];
  try {
    const tree: Root = fromMarkdown(markdown, {
      extensions: [gfm()],
      mdastExtensions: [gfmFromMarkdown()],
    });
    if (!typed) readReplyTags(tree, markdown);
    stack.push(tree);
  } catch {
    // Deeply nested Markdown can exhaust the parser's stack.
    return null;
  }
  let words = "";
  while (stack.length) {
    const node = stack.pop()!;
    if (APART.has(node.type)) words += " ";
    if (node.type === "text" || node.type === "inlineCode" || node.type === "code")
      words += node.value;
    else if (node.type === "html" && typed) words += node.value;
    else if (node.type === "break" || node.type === "html") words += " ";
    else if (node.type === "image" || node.type === "imageReference") words += node.alt ?? "";
    if (!("children" in node)) continue;
    const blocks = HOLDS_BLOCKS.has(node.type);
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i]!;
      const page =
        blocks && child.type === "html" && (typed || !NOT_SHOWN.test(child.value.trim()));
      stack.push(page ? { type: "code", value: child.value } : child);
    }
  }
  return lostUnderscores(markdown, words) ? null : words;
}

// Parse only a single, length-limited character reference on a miss. A search can see the
// same name thousands of times, and an unlimited number of made-up ones.
const characters = new Map<string, string>();
export function decodeEntity(reference: string): string {
  const known = characters.get(reference);
  if (known !== undefined) return known;
  const block = fromMarkdown(reference).children[0];
  const text = block?.type === "paragraph" && block.children[0];
  const value = text && text.type === "text" ? text.value : reference;
  if (characters.size >= 4096) characters.clear();
  characters.set(reference, value);
  return value;
}
