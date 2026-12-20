// An answer that names a row or a page of a file the person asked about says how to open the file
// there (#3864): "Open at row 4" under the answer opens the file in the Work pane with that row
// selected, or at that page. The file is the one the question quoted ("Ask about this"), or one
// the answer names that the bot handed over in this conversation; only a table has rows to open
// at, and only a PDF pages. A file whose content is no longer kept is never offered: it says so.

import { splitQuotes, type ChatFile } from "@clawtrate/core";
import { useSyncExternalStore } from "react";

/** Where an answer points: the file's name, and its row (the heading is row 1) or page, from 1. */
export type Cited = { name: string; at: { row: number } | { page: number } };

/** "row 4", "rows 3–4", "page 2": the first one an answer names is the one offered. */
const CITED = /\b(row|page)s?\s+(\d{1,6})\b/i;
/** A table the reader draws with rows numbered as the file's: a CSV or TSV file. */
const HAS_ROWS = /\.(csv|tsv)$/i;
const HAS_PAGES = /\.pdf$/i;

export const CITED_WORDS = {
  open: (at: Cited["at"]) => ("row" in at ? `Open at row ${at.row}` : `Open at page ${at.page}`),
  openName: (name: string, at: Cited["at"]) =>
    "row" in at ? `Open ${name} at row ${at.row}` : `Open ${name} at page ${at.page}`,
  notHere: (name: string) => `${name} is no longer in this conversation.`,
  gone: (name: string) => `${name} is gone.`,
} as const;

/**
 * The place `reply` points to, in the one file it can be: of the files the question `asked`
 * quoted and those of `handed` the reply names, the one of the kind the place belongs to. Null
 * when the reply names no row or page, or when no file, or more than one, could be meant.
 */
export function citedPlace(
  reply: string,
  asked: string | null,
  handed: readonly string[],
): Cited | null {
  const found = CITED.exec(reply);
  if (!found) return null;
  const number = Number(found[2]);
  if (number < 1) return null;
  const rows = found[1]!.toLowerCase() === "row";
  const quoted = asked ? splitQuotes(asked).quotes.map((quote) => quote.title) : [];
  const named = handed.filter((name) => reply.includes(name));
  const fits = (name: string) => (rows ? HAS_ROWS : HAS_PAGES).test(name);
  const names = [...new Set([...quoted, ...named])].filter(fits);
  if (names.length !== 1) return null;
  return { name: names[0]!, at: rows ? { row: number } : { page: number } };
}

/**
 * The handed-over files read and found gone, by their message, id and name, for this session: at
 * most `MAX_GONE`, the first found going first.
 */
const gone = new Set<string>();
const MAX_GONE = 200;
const listeners = new Set<() => void>();
const keyOf = (file: ChatFile) => `${file.messageId ?? ""}:${file.artifactId ?? ""}:${file.name}`;

/** A read found the file's content no longer kept: it is never offered to open again. */
export function markGone(file: ChatFile): void {
  const key = keyOf(file);
  if (gone.has(key)) return;
  gone.add(key);
  if (gone.size > MAX_GONE) gone.delete(gone.values().next().value!);
  for (const listener of [...listeners]) listener();
}

/** Whether a read found the file gone, drawn again when one does. */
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
