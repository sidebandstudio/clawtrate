// Quotes of a drawn brief. The engine checks a quote against its reply's stored Markdown, counted
// as the words a reader sees with one break between blocks (`replyWords` in the engine's
// `turns/quotes.ts`, counted the same way below). A drawn brief shows those words in
// another order, under headings, dates and labels the app adds, so a quote of it is never measured
// where its words are drawn: each row's words are found in the stored words, and only they can be
// quoted, at their place there. A quote coming back is found by that place too.
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { MAX_QUOTE_CHARS, type ReplyQuote, type RoutineBrief } from "@clawtrate/core";
import { readLine } from "./words.ts";

type Section = "needsYou" | "today" | "overnight";
type RowPlace = `${Section}:${number}`;
type Place = RowPlace | "title" | "read";

/** Associate a row with its own Markdown list item, even when it repeats a heading or an
 * earlier row's formatted words. The numbered source notes are a separate, ordered list. */
function blockPlaces(brief: RoutineBrief, blocks: Nodes[]) {
  const locations = new Map<Nodes, { place: Place; text: string }>();
  const read = readLine(brief.read);
  let section: Section | undefined;
  for (const block of blocks) {
    if (block.type === "heading") {
      if (block.position?.start.offset === 0) {
        locations.set(block, { place: "title", text: brief.title });
        continue;
      }
      const label = block.children[0];
      const name = label?.type === "text" ? label.value : null;
      section =
        name === "Needs you"
          ? "needsYou"
          : name === "Today"
            ? "today"
            : name === "Overnight"
              ? "overnight"
              : undefined;
    } else if (block.type === "list" && !block.ordered && section) {
      const key = section;
      block.children.forEach((entry, index) => {
        const row = brief[key][index];
        if (row) locations.set(entry, { place: `${key}:${index}`, text: row.text });
      });
      section = undefined;
    } else if (block.type === "paragraph") {
      const first = block.children[0];
      if (first?.type === "text" && first.value === read)
        locations.set(block, { place: "read", text: read });
    }
  }
  return locations;
}

/** A reply's Markdown as the words the engine counts a quote's offsets in. */
export function indexBrief(brief: RoutineBrief, markdown: string) {
  const root = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const located = blockPlaces(brief, root.children);
  const places = new Map<Place, number>();
  const stack: Nodes[] = [root];
  let words = "";
  while (stack.length) {
    const node = stack.pop()!;
    const part = located.get(node);
    // A paragraph or heading starts after the same block break the engine counts.
    if (part) places.set(part.place, words.length + (words && !words.endsWith("\n") ? 1 : 0));
    switch (node.type) {
      case "footnoteDefinition":
        continue;
      case "paragraph":
      case "heading":
      case "tableCell":
      case "code":
        if (words && !words.endsWith("\n")) words += "\n";
        if (node.type === "code") words += node.value;
        break;
      case "break":
        words += "\n";
        break;
      case "html":
        if (/^<br\s*\/?>$/i.test(node.value)) words += "\n";
        break;
      case "text":
      case "inlineCode": {
        const text = node.value.replace(/[ \t\r\n]+/g, " ");
        words += !words || /[ \n]$/.test(words) ? text.replace(/^ /, "") : text;
        break;
      }
    }
    if ("children" in node)
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
  // Formatting can change a row's words. Never offer a quote the engine would refuse.
  for (const { place, text } of located.values()) {
    const at = places.get(place);
    if (at === undefined || !text || !words.startsWith(text, at)) places.delete(place);
  }
  return { words, places };
}

/** The start of these words in the stored reply. */
export const AT_ATTRIBUTE = "data-quote-at";

/** A brief drawn as a brief in place of its message's words. */
export const DRAWN_BRIEF = ".msg-unit[data-message] > .rbrief";

/** Each drawn brief's stored words, kept while it is drawn. */
const stored = new WeakMap<Element, string>();

/** Keep `words` as the stored words of the brief drawn in `element`. */
export function keepStoredWords(element: Element, words: string): void {
  stored.set(element, words);
}

/** The stored words of the brief drawn in `element`, while it is drawn. */
export const storedWordsOf = (element: Element): string | undefined => stored.get(element);

/** The rows, title and read line can all be destinations for quotes made from the stored reply. */
function passages(brief: HTMLElement) {
  return [...brief.querySelectorAll<HTMLElement>(`[${AT_ATTRIBUTE}]`)].flatMap((element) => {
    const node = element.firstChild;
    const at = Number(element.getAttribute(AT_ATTRIBUTE));
    return node instanceof Text && Number.isSafeInteger(at) ? [{ node, at }] : [];
  });
}

/**
 * A selection in a drawn brief as a quote of its stored words: only the words of one row, at their
 * place there. Null for a selection with no row's words in it (a heading, a date, a label, the
 * count) or with words of more than one row, which are not one passage of the stored reply.
 */
export function selectedInBrief(
  brief: HTMLElement,
  selection: Range,
): { range: Range; at: number; text: string; cut: boolean } | null {
  // Count even a row with no matching offset. Never silently shorten a two-row selection.
  const touched = [...brief.querySelectorAll(".rbrief-card-text, .rbrief-row-text")].filter(
    (row) => row.firstChild && selection.intersectsNode(row.firstChild),
  );
  if (touched.length !== 1) return null;
  const row = touched[0]!;
  const node = row.firstChild;
  if (!(node instanceof Text) || !row.hasAttribute(AT_ATTRIBUTE)) return null;
  const at = Number(row.getAttribute(AT_ATTRIBUTE));
  if (!Number.isSafeInteger(at)) return null;
  const start = selection.startContainer === node ? selection.startOffset : 0;
  const end = selection.endContainer === node ? selection.endOffset : node.length;
  const words = node.data.slice(start, end);
  if (!words.trim()) return null;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const kept = words.slice(0, MAX_QUOTE_CHARS).replace(/[\ud800-\udbff]$/, "");
  return { range, at: at + start, text: kept, cut: words.length > kept.length };
}

/**
 * A quote of a brief's stored words, found where the brief draws them: the parts of each passage it
 * covers, in the stored order. Null when the stored words at its place aren't the quote's, or when
 * none of them are drawn here.
 */
export function quotedInBrief(
  brief: HTMLElement,
  words: string,
  quote: Pick<ReplyQuote, "at" | "text">,
): Range[] | null {
  const from = quote.at;
  const to = from + quote.text.length;
  if (!quote.text || !words.startsWith(quote.text, from)) return null;
  const ranges = passages(brief)
    .sort((a, b) => a.at - b.at)
    .flatMap(({ node, at }) => {
      const start = Math.max(from, at) - at;
      const end = Math.min(to, at + node.length) - at;
      if (end <= start || !node.data.slice(start, end).trim()) return [];
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      return [range];
    });
  return ranges.length > 0 ? ranges : null;
}
