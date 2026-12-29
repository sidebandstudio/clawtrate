import { MAX_DRAWN_PAGE_BYTES } from "@clawtrate/core";
import { readReplyTags } from "@clawtrate/engine/reply-tags";
import type { Paragraph, PhrasingContent, Root, RootContent } from "mdast";

export type ReplyPage = {
  kind: "html" | "svg";
  first: boolean;
  refusal: string | null;
};

/** On a paragraph whose line breaks are drawn as lines (app.css). */
export const LINES = "md-lines";

const IN_WORDS = new Set("text link break html strong emphasis delete inlineCode".split(" "));
const wordsAlone = (node: PhrasingContent): boolean =>
  IN_WORDS.has(node.type) && (!("children" in node) || node.children.every(wordsAlone));

/** Text wrapped at a width is wrapped at this many characters or more. */
const NARROWEST_WRAP = 60;
/** What a wrap moves to the next line whole. */
const FIRST_UNIT = /^(?:\[[^\]]*\]\([^)]*\)|`[^`]*`|\*\*[^*]*\*\*)?\S*/;
/** "Name:", "**Due date:**", "`--all`:", "MAP=" or "**Name** –" at a line's start. */
const LABEL = /^(?:\S+(?: \S+){0,4}?(?::[*_`~]*(?=\s|$)|：)|[\w.-]+=|(\*\*|`)[^*`]+\1 [-–—] )/;
/** A link or a piece of code with a line to itself. */
const ALONE = /^(?:https?:\/\/\S+|\[[^\]]*\]\([^)\s]*\)|`[^`]*`)$/;
const MARKED = /^[*_`]/;

/** Whether a line ends where its writer ended it, and not where a width did. */
function endsItself(line: string, next: string): boolean {
  if (line.length + 1 + FIRST_UNIT.exec(next)![0].length <= NARROWEST_WRAP) return true;
  if (ALONE.test(line) && ALONE.test(next)) return true;
  // A sentence can be wrapped just before a word with a colon.
  const alike = MARKED.test(line) === MARKED.test(next) && !/^\p{Ll}/u.test(next);
  return alike && LABEL.test(line) && LABEL.test(next);
}

/**
 * A paragraph of words, links, emphasis and code written in lines. A person's own line breaks
 * (`typed`) are all lines. A bot also wraps its sentences at a width, so each of its breaks has to
 * be one a wrap wouldn't make; with one that might be a wrap, the paragraph wraps as before.
 */
export function inLines(node: RootContent, source: string, typed: boolean): node is Paragraph {
  if (node.type !== "paragraph" || !node.position || !node.children.every(wordsAlone)) return false;
  const { start, end } = node.position;
  const lines = source.slice(start.offset, end.offset).split(/\r\n|\r|\n/);
  // A hard break is a line already.
  const soft = lines.slice(0, -1).flatMap((line, at) => (/(?: {2}|\\)$/.test(line) ? [] : [at]));
  return (
    soft.length > 0 &&
    (typed || soft.every((at) => endsItself(lines[at]!.trim(), lines[at + 1]!.trim())))
  );
}

/**
 * Draw the lines of a message's own paragraphs (#6453); those in a list or a quote wrap. The text
 * keeps its line break, which engines and apps count as a space in a quote: a `break` would be
 * counted as a line, and an engine from before refuses that.
 */
export function drawLines({ typed = false } = {}) {
  return (tree: Root, file: { value: string | Uint8Array }) => {
    const source = String(file.value);
    for (const node of tree.children)
      if (inLines(node, source, typed))
        node.data = { ...node.data, hProperties: { className: [LINES] } };
  };
}

const PAGE = /^(html?|svg)$/i;

/** What holds blocks; raw HTML anywhere else stands among a line's words. */
const HOLDS_BLOCKS = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);

/** Read a reply's tags as the chat shows them, and mark a page's block that was cut off. The host
 * Markdown tree never contains live HTML. */
export function replyMarkup() {
  return (tree: Root, file: { value: string | Uint8Array }) => {
    const source = String(file.value);
    readReplyTags(tree, source);
    const visit = (node: Root | RootContent): void => {
      if ("children" in node) {
        for (const child of node.children) visit(child);
        return;
      }
      if (node.type !== "code" || !PAGE.test(node.lang ?? "") || !node.position) return;
      // A cut-off fence still parses as code. Do not present it as a finished visual.
      const { start, end } = node.position;
      const raw = source.slice(start.offset, end.offset);
      const opening = /^(`{3,}|~{3,})/.exec(raw)?.[1];
      if (!opening) return;
      // A quote or list can prefix a closing marker. Check the parser excluded
      // that line from the body too, since an indented marker is part of the code.
      const last = raw.slice(Math.max(raw.lastIndexOf("\n"), raw.lastIndexOf("\r")) + 1);
      const bodyLines = node.value ? 1 + (node.value.match(/\r\n?|\n/g)?.length ?? 0) : 0;
      if (!last.trimEnd().endsWith(opening) || end.line - start.line <= bodyLines)
        node.meta = "unfinished";
    };
    visit(tree);
  };
}

/**
 * A person's own message keeps the tags they typed as words (#5887): one in a line is text in it,
 * and a block of them stands line by line, in plain text rather than as a block of code.
 */
export function typedMarkup() {
  return (tree: Root) => {
    const visit = (parent: Root | RootContent) => {
      if (!("children" in parent)) return;
      const block = HOLDS_BLOCKS.has(parent.type);
      for (let i = 0; i < parent.children.length; i++) {
        const node = parent.children[i]!;
        if (node.type !== "html") visit(node);
        else if (!block) parent.children[i] = { type: "text", value: node.value };
        else
          parent.children[i] = {
            type: "code",
            value: node.value,
            data: { hName: "span", hChildren: [{ type: "text", value: node.value }] },
          };
      }
    };
    visit(tree);
  };
}

/** Plain fences are examples. The extra word "preview" asks to show the result first. */
export function replyPageOf(language: string, text: string, meta?: string): ReplyPage | undefined {
  if (!PAGE.test(language)) return undefined;
  const tooLarge =
    text.length > MAX_DRAWN_PAGE_BYTES ||
    new TextEncoder().encode(text).byteLength > MAX_DRAWN_PAGE_BYTES;
  const refusal =
    meta === "unfinished"
      ? "This block ends before the closing fence."
      : tooLarge
        ? "This preview is larger than 256 KB."
        : !text.trim()
          ? "There’s nothing to preview."
          : null;
  return {
    kind: language.toLowerCase() === "svg" ? "svg" : "html",
    first: refusal === null && meta?.trim().toLowerCase() === "preview",
    refusal,
  };
}
