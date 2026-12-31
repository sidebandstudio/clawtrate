// What a call reads of a reply: how far its words are finished while the rest is still being
// written, and what the voice is given of them. The words are read as they are, but code, lists,
// tables and web addresses are only named, each kind once in a reply. Every place is one in the
// reply's own text, in UTF-16 units, as the record keeps what was heard of it (`heardUpTo`).

import { MAX_MARKDOWN_NESTING } from "@clawtrate/core";
import { endBareAddresses } from "@clawtrate/engine/bare-addresses";
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { nestingOf } from "./work/artifact.ts";

export type Named = "code" | "table" | "list" | "link";

/** What a call says in place of what it doesn't read. */
export const NAMED_WORDS: Record<Named, string> = {
  code: "I put the code in the chat.",
  table: "I put the table in the chat.",
  list: "I put the list in the chat.",
  link: "I put the link in the chat.",
};
/** What a bare address is called inside a sentence. */
const ADDRESS_WORDS = "the link";

/** How much of a line without a bar shows that no table begins in it. */
const TABLE_CELL = 60;

/** The first place from which the text is, or may become, something a call only names. */
function heldFrom(text: string, whole: boolean): number {
  const starts = [
    // A list or marked code, also inside a quote.
    /^[ \t]*(?:>[ \t]*)*(?:[-*+][ \t]|\d{1,3}[.)](?:\s|$)|`{3}|~{3})/m,
    // Code marked by its indentation alone.
    /^(?: {0,3}>)*(?: {4}| {0,3}\t)[ \t]*\S/m,
    /^.*\|/m,
    /\[|\w+:\/\/|www\./i,
    /`/,
  ].map((start) => text.search(start));
  // The line being written may turn out to be a table's first, whose cells hold full stops too. The
  // reply's own first line is taken for a sentence, so the reading begins as early as it can.
  const line = text.lastIndexOf("\n") + 1;
  if (!whole && line > 0 && text.length - line < TABLE_CELL) starts.push(line);
  return Math.min(text.length, ...starts.filter((at) => at >= 0));
}

const SHORT = new Set(
  "mr mrs ms dr prof sr jr st vs etc no nr approx inc ltd co corp fig vol dept est min max ca bzw usw evtl".split(
    " ",
  ),
);

/** Whether a full stop after `before` may belong to its last word instead of ending a sentence. */
function mayBeShort(before: string): boolean {
  const word = /[\p{L}\p{N}.]+$/u.exec(before)?.[0] ?? "";
  // A letter, letters with stops between ("e.g", "U.S"), or a small number ("No. 5", "3. May").
  return /^(?:\p{L}\.)*\p{L}$|^\d{1,2}$/u.test(word) || SHORT.has(word.toLowerCase());
}

/** Marks inside `code` in a sentence end nothing. The places stay the same. */
const withoutCode = (text: string) =>
  text.replace(/(?<!`)`[^`\n]+`(?!`)/g, (code) => "x".repeat(code.length));

/**
 * The places where a sentence or a paragraph of `text` ends, in order. A full stop that may not end
 * its sentence is none. `whole`: nothing more comes, so an end mark at the end counts.
 */
function* endsIn(text: string, whole: boolean): Generator<number> {
  for (const mark of text.matchAll(/(?:([。！？]+)|([.!?…]+))["'”’»)」』*_]*|\n[ \t\r]*\n/gu)) {
    const end = mark.index + mark[0].length;
    const [, wide, stop] = mark;
    if (wide === undefined && stop === undefined) {
      yield mark.index;
      continue;
    }
    const next = /\S/gu;
    next.lastIndex = end;
    const after = next.exec(text);
    if (!after) {
      // More may come, also a closing quote or the rest of a number.
      if (whole) yield end;
      continue;
    }
    if (wide === undefined) {
      if (after.index === end || /\p{Ll}/u.test(after[0])) continue;
      // A number on the same line may belong to the word before it ("No. 5").
      const number = /\d/.test(after[0]) && !text.slice(end, after.index).includes("\n");
      if (stop === "." && (number || mayBeShort(text.slice(0, mark.index)))) continue;
    }
    yield end;
  }
}

/**
 * How far `text` is finished whole sentences or paragraphs, while more of it may still come, or 0.
 * It stops before the first code, list, table, link or address.
 */
export function finishedUpTo(text: string, whole = false): number {
  const plain = withoutCode(text);
  const held = heldFrom(plain, whole);
  let finished = 0;
  for (const end of endsIn(plain, whole)) {
    if (end > held) break;
    finished = end;
  }
  return finished;
}

/** One stretch of what is said: the reply's own words, or others in place of them. */
type Part = { say: string; from: number; to: number; own?: true };

/** Something in a reply that isn't read as it is written: `words` are the part of it that is. */
type Held = { kind?: Named; from: number; to: number; words?: Place | undefined };

/** What a reply holds that isn't read as it is written, in order, as the chat reads it to draw it. */
function heldIn(reply: string): Held[] {
  if (nestingOf(reply) > MAX_MARKDOWN_NESTING) return [];
  const held: Held[] = [];
  const walk = (node: Nodes) => {
    const at = placeOf(node);
    if (at && (node.type === "code" || node.type === "table" || node.type === "list"))
      return void held.push({ kind: node.type, ...at });
    // Where a link's address is kept apart from its words, nothing is said.
    if (at && node.type === "definition")
      return void held.push({ ...at, words: { from: at.from, to: at.from } });
    if (at && (node.type === "image" || node.type === "imageReference")) {
      const words = { from: at.from + 2, to: at.from + 2 + (node.alt?.length ?? 0) };
      return void held.push({ ...at, words });
    }
    if (at && (node.type === "link" || node.type === "linkReference")) {
      const first = node.children[0] && placeOf(node.children[0]);
      const last = first && placeOf(node.children.at(-1)!);
      const words = first && last && { from: first.from, to: last.to };
      const said = words ? reply.slice(words.from, words.to) : "";
      // An email address is read as any words.
      if (node.type === "link" && node.url === `mailto:${said}`) return;
      const address =
        !/[\p{L}\p{N}]/u.test(said) ||
        /:\/\/|^www\./i.test(said) ||
        node.children.some((child) => child.type.startsWith("image"));
      return void held.push({ kind: "link", ...at, words: address ? undefined : words });
    }
    if ("children" in node) for (const child of node.children) walk(child);
  };
  const tree = fromMarkdown(reply, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  endBareAddresses(tree);
  walk(tree);
  return held;
}

type Place = { from: number; to: number };
const placeOf = ({ position }: Nodes): Place | undefined =>
  position && { from: position.start.offset!, to: position.end.offset! };

/** What is read next of a reply. */
export type Piece = {
  /** The words the voice is given. */
  text: string;
  /** Where it ends in the reply. */
  to: number;
  /** What it names for the first time in the reply. */
  names: readonly Named[];
  /** The place in the reply reached after `upTo` units of `text`. */
  at(upTo: number): number;
};

/**
 * The words of `reply` between two places as a call says them, `named` being said already. `names`
 * false: what isn't read is left out, and nothing is said in its place.
 */
export function pieceOf(
  reply: string,
  from: number,
  to: number,
  named: ReadonlySet<Named> = new Set(),
  { names: naming = true }: { names?: boolean } = {},
): Piece {
  const parts: Part[] = [];
  const names: Named[] = [];
  const name = (kind: Named) => {
    if (named.has(kind) || names.includes(kind)) return "";
    names.push(kind);
    return naming ? NAMED_WORDS[kind] : "";
  };
  /** How much is said so far. */
  let said = 0;
  const put = (part: Part) => {
    parts.push(part);
    said += part.say.length;
  };
  const own = (start: number, end: number) => {
    if (end > start) put({ say: reply.slice(start, end), from: start, to: end, own: true });
  };
  // What follows an earlier piece needs no space before it.
  let done = from === 0 ? 0 : from + /^\s*/.exec(reply.slice(from, to))![0].length;
  /** The link to name after its sentence: how much is said, and how many parts there are, by its end. */
  let link: { said: number; part: number } | undefined;
  /** What is said by the first code, list or table after that link, which it is named before. */
  let block: number | undefined;
  /** Where the words of the links and images are in what is said, and the part that closes each. */
  const linked: { from: number; to: number; part: number }[] = [];
  for (const each of heldIn(reply)) {
    if (each.to <= done || each.to > to) continue;
    if (each.kind && each.kind !== "link") {
      // One read into before it showed what it is, is read no further.
      const start = Math.max(done, each.from);
      const quote = /(?:[ \t]*>)*[ \t]*$/.exec(reply.slice(done, start))![0].length;
      own(done, start - quote);
      if (link) block ??= said;
      const say = name(each.kind);
      put({ say: say && `${say}\n`, from: start, to: each.to });
    } else {
      if (each.from < done) continue;
      own(done, each.from);
      // An address alone on its line is only named.
      const alone =
        !each.words &&
        /(?:^|\n)[ \t]*$/.test(reply.slice(0, each.from)) &&
        /^[ \t\r]*(?:\n|$)/.test(reply.slice(each.to, to));
      const say = each.kind ? name(each.kind) : "";
      if (each.words) {
        put({ say: "", from: each.from, to: each.words.from });
        const start = said;
        own(each.words.from, each.words.to);
        linked.push({ from: start, to: said, part: parts.length });
        put({ say: "", from: each.words.to, to: each.to });
      } else {
        const words = alone ? say : naming ? ADDRESS_WORDS : "";
        put({ say: words, from: each.from, to: each.to });
      }
      if (say && !alone) link = { said, part: parts.length };
    }
    done = each.to;
  }
  own(done, to);
  if (link) nameLink(parts, link, block, linked);
  const text = parts.map((part) => part.say).join("");
  return {
    text,
    to,
    names,
    at(upTo) {
      if (upTo >= text.length) return to;
      let place = from;
      let said = 0;
      for (const part of parts) {
        if (upTo <= said) break;
        const into = upTo - said;
        said += part.say.length;
        place = into >= part.say.length ? part.to : part.own ? part.from + into : part.from;
      }
      return place;
    },
  };
}

/**
 * Names the link in `parts` after the sentence it is in, by the rule that ends any sentence, and at
 * the latest before the next `block`. Never inside the words of a later link or image.
 */
function nameLink(
  parts: Part[],
  link: { said: number; part: number },
  block: number | undefined,
  linked: readonly { from: number; to: number; part: number }[],
) {
  const text = parts.map((part) => part.say).join("");
  let at = Math.max(link.said, text.slice(0, block).trimEnd().length);
  for (const end of endsIn(withoutCode(text), true)) {
    if (end < link.said || linked.some((words) => end > words.from && end < words.to)) continue;
    at = Math.min(at, end);
    break;
  }
  let index = link.part;
  let said = link.said;
  while (said < at && said + parts[index]!.say.length <= at) said += parts[index++]!.say.length;
  // After a link whose words end the sentence, not before its closing marks.
  const closed = linked.find((words) => words.to === at && words.part >= index);
  if (closed) index = closed.part + 1;
  const cut = parts[index];
  if (cut?.own && said < at) {
    const place = cut.from + at - said;
    parts.splice(
      index++,
      1,
      { ...cut, say: cut.say.slice(0, at - said), to: place },
      { ...cut, say: cut.say.slice(at - said), from: place },
    );
  }
  const { to } = parts[index - 1]!;
  parts.splice(index, 0, { say: ` ${NAMED_WORDS.link}`, from: to, to });
}
