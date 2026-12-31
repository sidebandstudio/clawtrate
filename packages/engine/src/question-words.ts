// A bot's question, read from its Markdown as one place for every screen: the tree its card draws
// (`QuestionText` in packages/ui), and its words where only text can stand, such as "Needs you" or
// an accessible name. Only what can stand inside a line is read: links, code, bold and the like.
// A heading's, a list's, a table's or raw HTML's marks stay the text they are, so nothing the bot
// wrote is left out.
import type { Code, Nodes, Paragraph, PhrasingContent, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { endBareAddresses } from "./bare-addresses.ts";

const INLINE_ONLY = {
  disable: {
    null: [
      "blockQuote",
      "codeIndented",
      "definition",
      "gfmFootnoteCall",
      "gfmFootnoteDefinition",
      "gfmPotentialFootnoteCall",
      "headingAtx",
      "htmlFlow",
      "htmlText",
      "list",
      "setextUnderline",
      "table",
      "thematicBreak",
    ],
  },
};

/**
 * A fenced block's lines as inline code, each on a line of its own. What stands after its opening
 * marks is its first line: a language, or the bot's own words. A block with neither is its marks.
 */
function codeLines({ lang, meta, value, position }: Code, text: string): Paragraph {
  const opening = [lang, meta].filter(Boolean).join(" ");
  const lines = [opening, value].filter((part) => part !== "").join("\n");
  return {
    type: "paragraph",
    children: (lines || text.slice(position?.start.offset, position?.end.offset))
      .split("\n")
      .flatMap((line, at): PhrasingContent[] => [
        ...(at === 0 ? [] : [{ type: "text" as const, value: "\n" }]),
        ...(line === "" ? [] : [{ type: "inlineCode" as const, value: line }]),
      ]),
  };
}

/** A line break the bot wrote is one "\n" in the text, however Markdown writes it. */
function plainBreaks(node: Nodes): void {
  if (!("children" in node)) return;
  node.children.forEach((child, at) => {
    if (child.type === "break") node.children[at] = { type: "text", value: "\n" };
    else plainBreaks(child);
  });
}

/** The question's paragraphs; null when the parser can't read it, and its text stands as written. */
export function questionTree(text: string): Root | null {
  try {
    const tree = fromMarkdown(text, {
      extensions: [gfm(), INLINE_ONLY],
      mdastExtensions: [gfmFromMarkdown()],
    });
    endBareAddresses(tree);
    tree.children = tree.children.map((block) =>
      block.type === "code" ? codeLines(block, text) : block,
    );
    plainBreaks(tree);
    return tree;
  } catch {
    // Deeply nested Markdown can exhaust the parser's stack.
    return null;
  }
}

/**
 * A node's words. A struck part keeps its marks, or it would read as if it stood, and a picture is
 * named as its card names it.
 */
function wordsOf(node: Nodes): string {
  if (node.type === "text" || node.type === "inlineCode") return node.value;
  if (node.type === "image") return node.alt ? `[image: ${node.alt}]` : "[image]";
  if (!("children" in node)) return "";
  const words = node.children.map(wordsOf).join("");
  return node.type === "delete" ? `~~${words}~~` : words;
}

function readWords(text: string): string {
  const tree = questionTree(text);
  if (tree === null) return text;
  try {
    return tree.children.map(wordsOf).join("\n\n");
  } catch {
    return text;
  }
}

/** The words of the questions read last, so one that hasn't changed isn't read again. */
const read = new Map<string, string>();
const MAX_READ = 64;

/** The question's words as its card draws them: a link's own words, never its brackets or address. */
export function questionWords(text: string): string {
  const words = read.get(text) ?? readWords(text);
  read.delete(text);
  read.set(text, words);
  if (read.size > MAX_READ) read.delete(read.keys().next().value!);
  return words;
}

/** The most of a question that is read for a line showing far less of it. */
const START_CHARS = 8192;

/**
 * A question's words for a line that shows only their start. One cut inside a link's address, here
 * or by an engine that cut the Markdown, ends with that link's words.
 */
export function questionStart(text: string): string {
  const start = text.length > START_CHARS ? `${text.slice(0, START_CHARS)}…` : text;
  return questionWords(start.replace(/\[([^[\]]*)\]\([^\s()]*…$/u, "$1…"));
}

/** Whether a question's words are more than one sentence, or more than one line. */
export const severalSentences = (words: string): boolean =>
  /[.!?…]["'”’)\]~]*\s+\S|[。！？]\s*[^\s。！？」』）]|\n\s*\S/u.test(words.trim());
