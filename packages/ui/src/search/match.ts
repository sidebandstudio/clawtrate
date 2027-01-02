// What the device matches itself (search.md §5): names anywhere in them,
// ignoring case and accents, and the links in the conversations it holds.

import type { Transcript, TranscriptItem } from "@clawtrate/core";
import { fold, holdsWords, wordsIn } from "@clawtrate/engine/fold";
import { withoutSaidErrors } from "../live.ts";
import { OWN_LINK } from "../words-to-copy.ts";

/** A name folded for matching, with where in the name each folded character starts and ends. */
function folded(text: string): { text: string; from: number[]; to: number[] } {
  let out = "";
  const from: number[] = [];
  const to: number[] = [];
  let at = 0;
  // A letter with the marks after it is one, as its accent can be written apart.
  for (const letter of text.match(/\P{M}\p{M}*|\p{M}+/gu) ?? []) {
    const piece = fold(letter);
    out += piece;
    // One place per UTF-16 unit, as indexOf and length count them.
    for (let unit = 0; unit < piece.length; unit += 1) {
      from.push(at);
      to.push(at + letter.length);
    }
    at += letter.length;
  }
  return { text: out, from, to };
}

/** Where the query appears in a name, as [start, end) in the name, or null. */
export function findIn(text: string, query: string): [number, number] | null {
  const q = folded(query).text;
  if (!q) return null;
  const name = folded(text);
  const index = name.text.indexOf(q);
  if (index < 0) return null;
  return [name.from[index]!, name.to[index + q.length - 1]!];
}

/**
 * `findIn` for what a person named, such as a bot or a task: a name that holds the words apart is
 * found too, by where the longest of them is. Not for a sentence, which holds most short words.
 */
export function findNamed(name: string, query: string): [number, number] | null {
  const at = findIn(name, query);
  if (at || !holdsWords(name, query)) return at;
  const longest = wordsIn(query).sort((a, b) => b.length - a.length)[0]!;
  return findIn(name, longest);
}

/** A letter or digit: what a whole word doesn't run on into. */
const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * The query is found as typed, as whole words: anywhere in the text, ignoring case and accents, and
 * not inside a longer word ("beacon" is in "the beacon." but not in "beacons").
 */
export function hasWords(text: string, query: string): boolean {
  const q = folded(query.trim()).text;
  if (!q) return false;
  const name = folded(text).text;
  for (let at = name.indexOf(q); at >= 0; at = name.indexOf(q, at + 1)) {
    const before = name[at - 1];
    const after = name[at + q.length];
    if ((!before || !WORD_CHAR.test(before)) && (!after || !WORD_CHAR.test(after))) return true;
  }
  return false;
}

/** A name that is the query itself, ignoring case, accents and the space around it. */
export const isExactName = (name: string, query: string): boolean => {
  const q = folded(query.trim()).text;
  return q !== "" && folded(name.trim()).text === q;
};

/** How a result ranks: its name or words hold the query as typed; a bot or task named by it. */
export type Ranked = { exact?: true; named?: true };

/** A query too short to rank anything by: a single character is in too many words. */
const tooShort = (query: string) => query.trim().length < 2;

/** A bot's or task's name against the query: named by it, with its words, or neither. */
export function nameRank(name: string, query: string): Ranked {
  if (tooShort(query)) return {};
  return {
    ...(hasWords(name, query) ? { exact: true as const } : {}),
    ...(isExactName(name, query) ? { named: true as const } : {}),
  };
}

/** A message's words against the query: with its words as typed, or not. */
export const textRank = (text: string, query: string): Ranked =>
  !tooShort(query) && hasWords(text, query) ? { exact: true } : {};

/** Rows named by the query first, then those with its words, then the rest, each as they came. */
export const rankRows = <T extends Ranked>(rows: readonly T[]): T[] =>
  exactFirst(
    exactFirst(rows, (row) => row.exact === true),
    (row) => row.named === true,
  );

/**
 * Groups holding a row named by the query first, then those holding a row with its words, then
 * the rest, each as they came: a task named by the query comes before a bot with its words.
 */
export function rankGroups<G extends { sections: { rows: Ranked[] }[] }>(
  groups: readonly G[],
): G[] {
  const holds = (group: G, kind: keyof Ranked) =>
    group.sections.some((section) => section.rows.some((row) => row[kind] === true));
  return exactFirst(
    exactFirst(groups, (group) => holds(group, "exact")),
    (group) => holds(group, "named"),
  );
}

/** The rows an exact match picks out first, then the rest, each in the order they came. */
export function exactFirst<T>(rows: readonly T[], exact: (row: T) => boolean): T[] {
  return [...rows.filter(exact), ...rows.filter((row) => !exact(row))];
}

export type IndexedLink = {
  /** The canonical serialization when it parses as an absolute address; else the text as written. */
  address: string;
  host: string | null;
  /** Why it can't be handed over, when it can't. */
  refused: string | null;
  sessionKey: string;
  messageId: string;
  role: "user" | "assistant";
};

// shortcut: a pattern for markdown links and GFM's bare web addresses, not the parsed tree the
// conversation draws; upgrade with the link confirmation of #71, which brings one parser for both.
const LINK_OR_ADDRESS = /\[|\b((?:https?:\/\/|www\.)[^\s<>()]+[^\s<>().,;:!?'"])/gi;
const LINK_ADDRESS = /\s*<?([^\s)>]+)/y;

/** The addresses in `text` in order: each `[words](address)`, and each that stands on its own. */
function addressesIn(text: string): string[] {
  const out: string[] = [];
  const next = new RegExp(LINK_OR_ADDRESS);
  // Looked for once and kept: where the words of a link end, and its address after them.
  let close = -1;
  let end = -1;
  let address: string | undefined;
  const from = (mark: string, at: number) => {
    const found = text.indexOf(mark, at);
    return found === -1 ? text.length : found;
  };
  for (let match = next.exec(text); match; match = next.exec(text)) {
    if (match[1] !== undefined) {
      out.push(match[1]);
      continue;
    }
    if (close < match.index) {
      close = from("]", match.index);
      address = undefined;
      if (text[close + 1] === "(") {
        if (end < close + 2) end = from(")", close + 2);
        LINK_ADDRESS.lastIndex = close + 2;
        if (end < text.length) address = LINK_ADDRESS.exec(text)?.[1];
      }
    }
    if (address === undefined) continue;
    out.push(address);
    next.lastIndex = end + 1;
  }
  return out;
}

function canonical(raw: string): Pick<IndexedLink, "address" | "host" | "refused"> {
  let url: URL;
  try {
    url = new URL(/^www\./i.test(raw) ? `http://${raw}` : raw);
  } catch {
    return { address: raw, host: null, refused: "it isn't a web address" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return { address: url.href, host: null, refused: "it isn't a web address" };
  if (url.username || url.password)
    return { address: raw, host: null, refused: "it carries a user name or password" };
  return { address: url.href, host: url.host, refused: null };
}

/**
 * The links in one message, as often as it holds them. Not those to a file in the chat, a setting
 * or the main chat: they are no web addresses, and open from the message (#9611).
 */
function linksIn(item: TranscriptItem, sessionKey: string): IndexedLink[] {
  if (item.role === "system") return [];
  const out: IndexedLink[] = [];
  for (const block of item.blocks) {
    if (block.kind !== "text") continue;
    const messageId = item.role === "user" ? item.messageId : block.messageId;
    if (!messageId) continue;
    for (const raw of addressesIn(block.text))
      if (!OWN_LINK.test(raw))
        out.push({ ...canonical(raw), sessionKey, messageId, role: item.role });
  }
  return out;
}

/**
 * Links in the user and assistant messages of the transcripts this view holds, each with its
 * message; `drawn` is what the conversation draws of one, `linksOf` how a message is read.
 */
export function indexLinks(
  transcripts: Record<string, Transcript>,
  drawn: (transcript: Transcript) => Transcript = withoutSaidErrors,
  linksOf = linksIn,
): IndexedLink[] {
  const out: IndexedLink[] = [];
  const seen = new Set<string>();
  for (const [sessionKey, transcript] of Object.entries(transcripts)) {
    if (transcript.status !== "ready") continue;
    for (const item of drawn(transcript).items) {
      for (const link of linksOf(item, sessionKey)) {
        // An address a message repeats is one result.
        const key = `${sessionKey}\n${link.messageId}\n${link.address}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(link);
      }
    }
  }
  return out;
}

/**
 * `indexLinks` for a view that is drawn again on every word of a reply: a message is read once, and
 * the list stays the same one until a link comes or goes.
 */
export function linkIndex(): (transcripts: Record<string, Transcript>) => IndexedLink[] {
  const read = new WeakMap<TranscriptItem, IndexedLink[]>();
  let last: IndexedLink[] = [];
  return (transcripts) => {
    const links = indexLinks(transcripts, withoutSaidErrors, (item, sessionKey) => {
      let held = read.get(item);
      if (!held) read.set(item, (held = linksIn(item, sessionKey)));
      return held;
    });
    if (links.length !== last.length || links.some((link, at) => link !== last[at])) last = links;
    return last;
  };
}

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
