// An answer that names a row or a page of the file its question quoted offers to open the file
// there (#3880): "Open at row 4" under the answer opens the table with that row selected, or the
// PDF at that page. Only a plain mention counts ("row 4", "page 2"), of the one file the question
// quoted, or, when it quoted several, of the one the answer names. Anything less clear offers
// nothing. The file is found by what the conversation holds before the question: a file handed
// over after it never takes the answer over, and two files of one name before it can't be told
// apart, so neither is offered.

import { splitQuotes, type ChatFile } from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import type { Handed } from "./reader-steps.ts";

/** A row as the question numbers them (the heading is row 1), or a page, from 1. */
export type CitedAt = { row: number } | { page: number };

/**
 * What an answer offers: the file to open and where; the line that says the file is no longer in
 * this conversation; or nothing (null).
 */
export type Cited =
  | { kind: "open"; name: string; handed: Handed; at: CitedAt }
  | { kind: "not-here"; name: string };

/** A table the reader numbers as the question did: a CSV or TSV file, the heading row 1. */
const HAS_ROWS = /\.(csv|tsv)$/i;
const HAS_PAGES = /\.pdf$/i;
/** "row 4", "page 2", on their own: not "row 4–6", "row 4.5" or "row 4,000". */
const PLACE = /\b(row|page)\s+(\d{1,6})\b(?!\s*[–-]\s*\d|[.,]\d)/gi;
/** "rows 3 and 4", "pages 2–3": more than one place. */
const PLACES = /\b(rows|pages)\s+\d/i;

export const CITED_WORDS = {
  open: (at: CitedAt) => ("row" in at ? `Open at row ${at.row}` : `Open at page ${at.page}`),
  openName: (name: string, at: CitedAt) =>
    "row" in at ? `Open ${name} at row ${at.row}` : `Open ${name} at page ${at.page}`,
  notHere: (name: string) => `${name} is no longer in this conversation.`,
  gone: (name: string) => `${name} is gone.`,
  noPlace: (name: string, at: CitedAt) =>
    "row" in at ? `${name} has no row ${at.row}.` : `${name} has no page ${at.page}.`,
} as const;

/** Whether `text` names the file `name` as a word of its own: not inside a longer name. */
function names(text: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w.-])${escaped}(?![\\w-]|\\.\\w)`, "i").test(text);
}

/**
 * The place `reply` offers to open. `asked` is the question it answers; `before` are the files
 * handed over in the conversation before that question, in order; `whole` says the conversation
 * is held from its start, so a file not among them is no longer in it.
 */
export function citedPlace(
  reply: string,
  asked: string | null,
  before: readonly Handed[],
  whole: boolean,
): Cited | null {
  if (asked === null || PLACES.test(reply)) return null;
  const found = new Set<string>();
  for (const match of reply.matchAll(PLACE))
    found.add(`${match[1]!.toLowerCase()} ${Number(match[2])}`);
  if (found.size !== 1) return null;
  const [kind, written] = [...found][0]!.split(" ") as ["row" | "page", string];
  const number = Number(written);
  if (number < 1) return null;
  const quoted = [...new Set(splitQuotes(asked).quotes.map((quote) => quote.title))];
  const fits = quoted.filter((name) => (kind === "row" ? HAS_ROWS : HAS_PAGES).test(name));
  // The file named in the answer, when it names any: it must be one of those that fit.
  const others = new Set([...quoted, ...before.map((each) => each.file.name)]);
  const named = [...others].filter((name) => names(reply, name));
  const name = fits.length === 1 && named.length === 0 ? fits[0]! : named[0];
  if (name === undefined || named.length > 1 || !fits.includes(name)) return null;
  // The file by what the record holds: the one of that name before the question.
  const same = before.filter((each) => each.file.name === name);
  if (same.length === 0) return whole ? { kind: "not-here", name } : null;
  if (same.length > 1 || same[0]!.file.artifactId === null) return null;
  return {
    kind: "open",
    name,
    handed: same[0]!,
    at: kind === "row" ? { row: number } : { page: number },
  };
}

/**
 * The handed-over files the engine answered are gone, by their message, id and name, for this
 * session: at most `MAX_GONE`, the first found going first.
 */
const gone = new Set<string>();
const MAX_GONE = 200;
const listeners = new Set<() => void>();
const keyOf = (file: ChatFile) => `${file.messageId ?? ""}\0${file.artifactId ?? ""}\0${file.name}`;

/** The engine answered that the file's content is no longer kept: it is never offered again. */
export function markGone(file: ChatFile): void {
  const key = keyOf(file);
  if (gone.has(key)) return;
  gone.add(key);
  if (gone.size > MAX_GONE) gone.delete(gone.values().next().value!);
  for (const listener of [...listeners]) listener();
}

/** Whether the engine answered that `file` is gone, drawn again when it does. */
export function useGone(file: ChatFile | null): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => file !== null && gone.has(keyOf(file)),
    () => false,
  );
}
