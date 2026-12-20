// What the device matches itself (search.md §5): names anywhere in them,
// ignoring case and accents, and the links in the conversations it holds.

import type { Transcript } from "@clawtrate/core";
import { withoutSaidErrors } from "../live.ts";

const foldChar = (char: string) => char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** A name folded for matching, with each folded character's place in the name. */
function folded(text: string): { text: string; from: number[] } {
  let out = "";
  const from: number[] = [];
  let at = 0;
  for (const char of text) {
    const piece = foldChar(char);
    out += piece;
    // One place per UTF-16 unit, as indexOf and length count them.
    for (let unit = 0; unit < piece.length; unit += 1) from.push(at);
    at += char.length;
  }
  return { text: out, from };
}

/** Where the query appears in a name, as [start, end) in the name, or null. */
export function findIn(text: string, query: string): [number, number] | null {
  const q = folded(query).text;
  if (!q) return null;
  const name = folded(text);
  const index = name.text.indexOf(q);
  if (index < 0) return null;
  const start = name.from[index]!;
  const lastFrom = name.from[index + q.length - 1]!;
  const last = text.codePointAt(lastFrom)!;
  return [start, lastFrom + (last > 0xffff ? 2 : 1)];
}

/**
 * The query's next place in a block's words, at or after `from`, as `findIn` folds them (case and
 * accents), in the words' own places: what marks the term in a message found (`findRanges`).
 */
export function wordsMatcher(
  query: string,
): (words: string) => (from: number) => [number, number] | null {
  const q = folded(query.trim()).text;
  return (words) => {
    const name = folded(words);
    // The folded place where each place in the words starts: a mark that folds away, or a
    // character's second half, takes the next one's.
    const into: number[] = new Array<number>(words.length + 1).fill(-1);
    into[words.length] = name.text.length;
    for (let unit = name.from.length - 1; unit >= 0; unit -= 1) into[name.from[unit]!] = unit;
    for (let at = words.length - 1; at >= 0; at -= 1) if (into[at]! < 0) into[at] = into[at + 1]!;
    return (from) => {
      if (!q) return null;
      const index = name.text.indexOf(q, into[Math.min(Math.max(from, 0), words.length)]);
      if (index < 0) return null;
      const lastFrom = name.from[index + q.length - 1]!;
      const last = words.codePointAt(lastFrom)!;
      return [name.from[index]!, lastFrom + (last > 0xffff ? 2 : 1)];
    };
  };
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

/** The rows an exact match picks out first, then the rest, each in the order they came. */
export function exactFirst<T>(rows: readonly T[], exact: (row: T) => boolean): T[] {
  return [...rows.filter(exact), ...rows.filter((row) => !exact(row))];
}

/**
 * The newest message after `messageId` in the conversation that also has the query in its words,
 * as `findIn` finds it; null when none does. A later word on what was found: shown at the message
 * found, so an older answer is never read as the last one.
 */
export function newerMention(
  transcript: Transcript,
  messageId: string,
  query: string,
  drawn: (transcript: Transcript) => Transcript = withoutSaidErrors,
): string | null {
  if (!query.trim()) return null;
  let past = false;
  let newest: string | null = null;
  for (const item of drawn(transcript).items) {
    if (item.role === "system") continue;
    for (const block of item.blocks) {
      if (block.kind !== "text") continue;
      const id = item.role === "user" ? item.messageId : block.messageId;
      if (!id) continue;
      if (id === messageId) {
        past = true;
        continue;
      }
      if (past && findIn(block.text, query)) newest = id;
    }
  }
  return newest;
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
const LINK =
  /\[[^\]]*\]\(\s*<?([^\s)>]+)>?[^)]*\)|\b((?:https?:\/\/|www\.)[^\s<>()]+[^\s<>().,;:!?'"])/gi;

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
 * Links in the user and assistant messages of the transcripts this view holds, each with its
 * message; `drawn` is what the conversation draws of one.
 */
export function indexLinks(
  transcripts: Record<string, Transcript>,
  drawn: (transcript: Transcript) => Transcript = withoutSaidErrors,
): IndexedLink[] {
  const out: IndexedLink[] = [];
  const seen = new Set<string>();
  for (const [sessionKey, transcript] of Object.entries(transcripts)) {
    if (transcript.status !== "ready") continue;
    for (const item of drawn(transcript).items) {
      if (item.role === "system") continue;
      for (const block of item.blocks) {
        if (block.kind !== "text") continue;
        const messageId = item.role === "user" ? item.messageId : block.messageId;
        if (!messageId) continue;
        for (const match of block.text.matchAll(LINK)) {
          const raw = match[1] ?? match[2];
          if (!raw) continue;
          const link = canonical(raw);
          // An address a message repeats is one result.
          const key = `${sessionKey}\n${messageId}\n${link.address}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ ...link, sessionKey, messageId, role: item.role });
        }
      }
    }
  }
  return out;
}

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
