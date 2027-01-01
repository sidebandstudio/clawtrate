// Quote on iPhone: a passage of a bot's reply, chosen in Select Text, kept in the task's draft by
// the desktop's own store (`packages/ui/src/quotes.ts`) and sent as the engine's `quotes`. Select
// Text shows the reply's Markdown, so a selection there is mapped onto the words the engine counts
// (`packages/engine/src/turns/quotes.ts`, `replyWords`): one break between blocks, runs of space
// as one, no link targets or Markdown marks. The same walk runs here, keeping where in the
// Markdown each counted character came from.

import { MAX_QUOTE_CHARS, type ReplyQuote, type Transcript } from "@clawtrate/core";
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "../../../packages/engine/src/gfm.ts";

export const QUOTE_WORDS = {
  quote: "Quote",
  title: "Quote",
  comment: "Add an optional comment…",
  add: "Add to draft",
  send: "Send",
  edit: "Edit",
  done: "Done",
  remove: (bot: string) => `Remove the quote from ${bot}`,
  unavailable: "Original unavailable.",
  notShown: "This reply isn't shown here.",
  back: "Back",
  full: "One message can quote 5 passages.",
  cantSend: "This chat can't send now. Add the quote to the draft instead.",
  stillSending:
    "The previous message's quotes are still on their way. Send this again when it goes.",
} as const;

/** Where each character of `value` is in `source[start, end)`, or -1 where it can't be found. */
function aligned(value: string, source: string, start: number, end: number): number[] {
  if (source.slice(start, end) === value)
    return Array.from({ length: value.length }, (_, i) => start + i);
  // A block quote's "> ", an escape or a list's indent sits between the characters.
  const at: number[] = [];
  let next = start;
  for (const char of value) {
    for (let unit = 0; unit < char.length; unit++) {
      const found = source.indexOf(char[unit]!, next);
      if (found < 0 || found >= end) at.push(-1);
      else {
        at.push(found);
        next = found + 1;
      }
    }
  }
  return at;
}

/** The words the engine counts in a reply, and where each came from in its Markdown (-1: added). */
export function replyWords(markdown: string): { words: string; from: number[] } {
  const root = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  let words = "";
  const from: number[] = [];
  const add = (text: string, at: number[]) => {
    words += text;
    from.push(...at);
  };
  const walk = (node: Nodes) => {
    const start = node.position?.start.offset ?? 0;
    const end = node.position?.end.offset ?? 0;
    switch (node.type) {
      case "footnoteDefinition":
        return;
      case "paragraph":
      case "heading":
      case "tableCell":
      case "code":
        if (words && !words.endsWith("\n")) add("\n", [-1]);
        if (node.type === "code") {
          // A fence's own line, with its language, is not the code's.
          const body = /[`~]/.test(markdown[start] ?? "")
            ? markdown.indexOf("\n", start) + 1
            : start;
          add(node.value, aligned(node.value, markdown, body, end));
        }
        break;
      case "break":
        add("\n", [-1]);
        break;
      case "html":
        if (/^<br\s*\/?>$/i.test(node.value)) add("\n", [-1]);
        break;
      case "text":
      case "inlineCode": {
        const at = aligned(node.value, markdown, start, end);
        let text = "";
        const kept: number[] = [];
        for (const run of node.value.matchAll(/[ \t\r\n]+|[^ \t\r\n]+/g)) {
          const space = /^[ \t\r\n]/.test(run[0]);
          text += space ? " " : run[0];
          kept.push(...(space ? [at[run.index]!] : at.slice(run.index, run.index + run[0].length)));
        }
        if (text.startsWith(" ") && (!words || /[ \n]$/.test(words))) {
          text = text.slice(1);
          kept.shift();
        }
        add(text, kept);
        break;
      }
    }
    if ("children" in node) for (const child of node.children as Nodes[]) walk(child);
  };
  walk(root);
  return { words, from };
}

export type Passage = Pick<ReplyQuote, "at" | "text"> & { cut: boolean };

/**
 * The passage a selection in a reply's Markdown covers, as the engine counts it, or null when it
 * covers no words: Markdown marks and a link's target alone are not the bot's words.
 */
export function passageAt(
  markdown: string,
  selection: { start: number; end: number },
): Passage | null {
  if (selection.end <= selection.start) return null;
  const { words, from } = replyWords(markdown);
  let first = -1;
  let last = -1;
  from.forEach((at, i) => {
    if (at < selection.start || at >= selection.end) return;
    if (first < 0) first = i;
    last = i + 1;
  });
  while (first >= 0 && first < last && /\s/.test(words[first]!)) first += 1;
  while (last > first && /\s/.test(words[last - 1]!)) last -= 1;
  if (first < 0 || first >= last) return null;
  const text = words.slice(first, last);
  const kept = text.slice(0, MAX_QUOTE_CHARS).replace(/[\ud800-\udbff]$/, "");
  return { at: first, text: kept, cut: kept.length < text.length };
}

/** Where a quoted passage is in its reply's Markdown, to highlight it, or null when it isn't there. */
export function passageRange(
  markdown: string,
  quote: Pick<ReplyQuote, "at" | "text">,
): { start: number; end: number } | null {
  const { words, from } = replyWords(markdown);
  if (!quote.text || !words.startsWith(quote.text, quote.at)) return null;
  const inside = from.slice(quote.at, quote.at + quote.text.length).filter((at) => at >= 0);
  if (inside.length === 0) return null;
  return { start: Math.min(...inside), end: Math.max(...inside) + 1 };
}

export type QuoteJump =
  | { messageId: string; range: { start: number; end: number } }
  | { status: string };

/**
 * Where a sent quote jumps: the reply it names, at the exact place it was taken from. A reply this
 * chat hasn't loaded isn't shown here; one that is gone, or whose words at that place differ, is
 * unavailable, and the chat never jumps to the same words elsewhere.
 */
export function quoteJump(
  transcript: Pick<Transcript, "items" | "hasMore" | "status">,
  quote: Pick<ReplyQuote, "messageId" | "at" | "text">,
): QuoteJump {
  for (const item of transcript.items) {
    if (item.role !== "assistant") continue;
    for (const block of item.blocks) {
      if (block.kind !== "text" || block.messageId !== quote.messageId) continue;
      const range = passageRange(block.text, quote);
      return range ? { messageId: quote.messageId, range } : { status: QUOTE_WORDS.unavailable };
    }
  }
  return {
    status:
      transcript.hasMore || transcript.status !== "ready"
        ? QUOTE_WORDS.notShown
        : QUOTE_WORDS.unavailable,
  };
}

/**
 * Whether Quote offers Send: only with nothing else in the composer, so a quick send carries the
 * passage and its comment alone, never an unrelated draft.
 */
export function quickSendOffered(draft: {
  text: string;
  files: number;
  chip: boolean;
  taskKeys: number;
  quotes: number;
  replying: boolean;
}): boolean {
  return (
    draft.text.trim() === "" &&
    draft.files === 0 &&
    !draft.chip &&
    draft.taskKeys === 0 &&
    draft.quotes === 0 &&
    !draft.replying
  );
}
