// Quotes of a drawn brief. The engine checks a quote against its reply's stored Markdown, counted
// as the words a reader sees with one break between blocks (`replyWords` in the engine's
// `turns/quotes.ts`, which `storedWords` counts the same way). A drawn brief shows those words in
// another order, under headings, dates and labels the app adds, so a quote of it is never measured
// where its words are drawn: each row's words are found in the stored words, and only they can be
// quoted, at their place there. A quote coming back is found by that place too.
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { MAX_QUOTE_CHARS, type ReplyQuote, type RoutineBrief } from "@clawtrate/core";

/** A reply's Markdown as the words the engine counts a quote's offsets in. */
export function storedWords(markdown: string): string {
  const root = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const stack: Nodes[] = [root];
  let words = "";
  while (stack.length) {
    const node = stack.pop()!;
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
  return words;
}

/** Where a row is drawn: its section, as the brief stores it, and its index there. */
export type RowPlace = `${"needsYou" | "today" | "overnight"}:${number}`;

/**
 * Where each row's words start in the stored words, for the rows whose words are there as drawn.
 * Rows are looked for in the order the stored reply lists them, each at the start of a line after
 * the one before; a row whose drawn words aren't there (Markdown in its words, or a reply cut
 * before it) has no place and can't be quoted.
 */
export function rowPlaces(brief: RoutineBrief, words: string): Map<RowPlace, number> {
  const places = new Map<RowPlace, number>();
  let from = 0;
  for (const section of ["needsYou", "today", "overnight"] as const)
    brief[section].forEach((row, index) => {
      if (!row.text) return;
      for (let at = words.indexOf(row.text, from); at >= 0; at = words.indexOf(row.text, at + 1))
        if (at === 0 || words[at - 1] === "\n") {
          places.set(`${section}:${index}`, at);
          from = at + row.text.length;
          return;
        }
    });
  return places;
}

/** The attribute a drawn row's words carry: where they start in the stored words. */
export const AT_ATTRIBUTE = "data-quote-at";

/** A brief drawn as a brief in place of its message's words. */
export const DRAWN_BRIEF = '.msg-unit[data-message] > [data-testid="brief"]';

/** Each drawn brief's stored words, kept while it is drawn. */
const stored = new WeakMap<Element, string>();

/** Keep `words` as the stored words of the brief drawn in `element`. */
export function keepStoredWords(element: Element, words: string): void {
  stored.set(element, words);
}

/** The stored words of the brief drawn in `element`, while it is drawn. */
export const storedWordsOf = (element: Element): string | undefined => stored.get(element);

/** A drawn row's words, with their place in the stored words. */
function rowWords(brief: HTMLElement) {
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
  const touched = rowWords(brief).filter(({ node }) => selection.intersectsNode(node));
  if (touched.length !== 1) return null;
  const { node, at } = touched[0]!;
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
 * A quote of a brief's stored words, found where the brief draws them: the parts of each row it
 * covers, in the stored order. Null when the stored words at its place aren't the quote's, or when
 * none of them is a row's words drawn here.
 */
export function quotedInBrief(
  brief: HTMLElement,
  words: string,
  quote: Pick<ReplyQuote, "at" | "text">,
): Range[] | null {
  const from = quote.at;
  const to = from + quote.text.length;
  if (!quote.text || !words.startsWith(quote.text, from)) return null;
  const ranges = rowWords(brief)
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
