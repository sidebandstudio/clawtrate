// Which single line breaks in a message are lines, for the chat, its Copy and the iPhone (#6453).
import type { Paragraph, PhrasingContent, Root, RootContent } from "mdast";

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
