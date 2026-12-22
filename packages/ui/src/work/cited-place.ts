// An answer that names a row or a page of the file its question quoted offers to open the file
// there (#3880): "Open at row 4" under the answer opens the table with that row selected, or the
// PDF at that page. Only a plain mention of one place counts ("row 4", "page 2"), of the one file
// the question quoted, or, when it quoted several, of the one the answer names. An answer that
// names any other file, or a range or a list of places, offers nothing. The file is the one of
// that name sent before the question: a file sent after it never takes the answer over, and two
// files of one name before it can't be told apart, so neither is offered. Names are compared in
// the form a quote gives them (`quoteTitle`). Opening the wrong file is the one thing this never
// does: when in doubt, nothing is offered.

import { quoteTitle, splitQuotes, type ChatFile, type HandedFileList } from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import type { Handed } from "./reader-steps.ts";

/** A row as the question numbers them (the heading is row 1), or a page, from 1. */
export type CitedAt = { row: number } | { page: number };

/**
 * What an answer offers: the file to open and where; the line that says the file is no longer in
 * this conversation; or nothing (null). While the conversation's older part isn't loaded, the file
 * is chosen at the press, from the task's whole list (`check`): `handed` is the one of its name
 * the loaded part holds before the question, if any.
 */
export type Cited =
  | { kind: "open"; name: string; at: CitedAt; handed: Handed; check: false }
  | { kind: "open"; name: string; at: CitedAt; handed: Handed | null; check: true }
  | { kind: "not-here"; name: string };

/** A table the reader numbers as the question did: a CSV or TSV file, the heading row 1. */
const HAS_ROWS = /\.(csv|tsv)$/i;
const HAS_PAGES = /\.pdf$/i;
/** "row 4", "page 2". */
const PLACE = /\b(row|page)\s+(\d{1,6})\b/gi;
/**
 * More than one place, anywhere in the answer: "rows 4, 6", "row 4–6", "row 4 to 6", "row 4
 * through 6", "row 4 until 6", "row 4 and 6", "row 4 or row 6", and "row 4.5", which is no row.
 */
const SEVERAL =
  /\b(?:rows|pages)\s+\d|\b(?:row|page)\s+\d+(?:[.,]\d|\s*\(?(?:[–—-]|to|through|thru|until|till|and|or|&|,|\/|\+)\s*(?:(?:row|page)\s+)?\d)/i;
/** Files an answer may name a row or a page of, by their endings: tables, documents, slides, text. */
const KINDS =
  "csv|tsv|pdf|xls[xmb]?|ods|numbers|docx?|odt|rtf|pages|pptx?|odp|key|txt|md|log|json|xml|ya?ml|html?";
/** Where such a file's name ends in an answer, with whatever goes on after it ("report.csv.bak"). */
const NAME_END = new RegExp(
  String.raw`\.(?:${KINDS})(?![\p{L}\p{N}])(?:[-_.][\p{L}\p{N}]+)*`,
  "giu",
);
const OF_KINDS = new RegExp(String.raw`\.(?:${KINDS})$`, "i");
/** A link's address, as it is or in angle brackets, after the link's text. */
const ADDRESS = /\]\(\s*(<[^>\n]*>|[^)\s]*)[^)\n]*\)/g;
/** Marks that close a name written between them, each with the mark that opens it. */
const CLOSES: Record<string, string> = {
  '"': '"',
  "'": "'",
  "`": "`",
  "*": "*",
  _: "_",
  "”": "“",
  "’": "‘",
  "]": "[",
};
/** What may come right before a name and still be part of it: a longer name, or a path. */
const IN_NAME = /[\p{L}\p{N}._~\\/-]/u;
/** A letter or a digit. */
const IN_WORD = /[\p{L}\p{N}]/u;
/** What ends a word of a name no one knows. */
const NOT_IN_WORD = /[\s"'`*[\]()<>“”‘’]/;

export const CITED_WORDS = {
  open: (at: CitedAt) => ("row" in at ? `Open at row ${at.row}` : `Open at page ${at.page}`),
  openName: (name: string, at: CitedAt) =>
    "row" in at ? `Open ${name} at row ${at.row}` : `Open ${name} at page ${at.page}`,
  notHere: (name: string) => `${name} is no longer in this conversation.`,
  gone: (name: string) => `${name} is gone.`,
  noPlace: (name: string, at: CitedAt) =>
    "row" in at ? `${name} has no row ${at.row}.` : `${name} has no page ${at.page}.`,
  many: (name: string) => `More than one ${name} was sent here. Open the one you mean.`,
  /** As Files says it. */
  unread: "Couldn't load this task's files.",
} as const;

/**
 * The file `text` names where a name ends at `end`: what marks around it hold (quotation marks,
 * code marks, bold, a link's text); else the longest of `forms` written whole there, not the end
 * of a longer name; else the word that ends there, a name no one knows.
 */
function nameAt(text: string, end: number, forms: readonly string[]): string {
  // A sentence's own mark may stand inside the closing one: "report.csv."
  const close = /[.,;:!?]/.test(text[end] ?? "") ? end + 1 : end;
  const opens = CLOSES[text[close] ?? ""];
  if (opens !== undefined) {
    const line = text.lastIndexOf("\n", end - 1) + 1;
    const from = text.lastIndexOf(opens, end - 1);
    // An opening mark starts a word: the apostrophe in "It's" opens nothing.
    if (from >= line && !IN_WORD.test(text[from - 1] ?? " "))
      return text.slice(from + 1, end).replace(/^[*_`]+/, "");
  }
  for (const form of forms) {
    const start = end - form.length;
    if (start >= 0 && text.slice(start, end) === form && !IN_NAME.test(text[start - 1] ?? " "))
      return form;
  }
  let start = end;
  while (start > 0 && !NOT_IN_WORD.test(text[start - 1]!)) start -= 1;
  return text.slice(start, end);
}

/** Whether `text` holds `name` on its own, not inside a longer name, whatever its capitals. */
function holds(text: string, name: string): boolean {
  const [all, one] = [text.toLowerCase(), name.toLowerCase()];
  for (let at = all.indexOf(one); one !== "" && at >= 0; at = all.indexOf(one, at + 1)) {
    const after = all.slice(at + one.length, at + one.length + 2);
    if (!IN_NAME.test(all[at - 1] ?? " ") && !/^(?:[\p{L}\p{N}_-]|\.[\p{L}\p{N}])/u.test(after))
      return true;
  }
  return false;
}

/** The file a link's address leads to: its last part, or a web address whole. */
function addressed(address: string): string {
  const path = address.replace(/^<|>$/g, "").replace(/[?#].*$/, "");
  const last = path.split(/[\\/]/).at(-1)!;
  if (/^https?:/i.test(path)) return OF_KINDS.test(last) ? path : "";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/**
 * Every file that `reply` names, in the form a quote gives a name: one of `KINDS`, known or not, in
 * its words or as a link's address, and any other file of `known`, the names the conversation
 * holds. A longer known name wins over a shorter one it ends with.
 */
export function fileMentions(reply: string, known: readonly string[]): string[] {
  const text = reply.replace(ADDRESS, "]");
  // Each name as it is and on one line, whole: the form a quote gives it comes after.
  const forms = [...new Set(known.flatMap((name) => [name, name.replace(/\s+/g, " ").trim()]))];
  forms.sort((a, b) => b.length - a.length);
  return [
    ...[...text.matchAll(NAME_END)].map((match) =>
      nameAt(text, match.index + match[0].length, forms),
    ),
    ...[...reply.matchAll(ADDRESS)]
      .map((match) => addressed(match[1]!))
      .filter((name) => OF_KINDS.test(name) || forms.includes(name)),
    ...forms.filter((name) => !OF_KINDS.test(name) && holds(text, name)),
  ].map(quoteTitle);
}

/**
 * The place `reply` offers to open. `asked` is the question it answers; `before` are the files
 * handed over in the loaded conversation before that question, in order; `known` the names of all
 * files handed over in it up to the answer; `whole` says the conversation is loaded from its start.
 */
export function citedPlace(
  reply: string,
  asked: string | null,
  before: readonly Handed[],
  known: readonly string[],
  whole: boolean,
): Cited | null {
  if (asked === null || SEVERAL.test(reply)) return null;
  const found = new Set<string>();
  for (const match of reply.matchAll(PLACE))
    found.add(`${match[1]!.toLowerCase()} ${Number(match[2])}`);
  if (found.size !== 1) return null;
  const [kind, written] = [...found][0]!.split(" ") as ["row" | "page", string];
  const number = Number(written);
  if (number < 1) return null;
  const at = kind === "row" ? { row: number } : { page: number };
  const quoted = [...new Set(splitQuotes(asked).quotes.map((quote) => quote.title))];
  if (quoted.length === 0) return null;
  const sameName = (name: string) => before.filter((each) => quoteTitle(each.file.name) === name);
  // A quoted name that may be of the place's kind: by its own ending, or by its files' when it
  // was cut.
  const fits = (name: string) => {
    const kindOf = kind === "row" ? HAS_ROWS : HAS_PAGES;
    return kindOf.test(name) || sameName(name).some((each) => kindOf.test(each.file.name));
  };
  // Any file the answer names must be the one quoted: another, known or not, offers nothing.
  const named = new Set(fileMentions(reply, [...quoted, ...known]));
  const name = named.size === 1 ? [...named][0]! : named.size === 0 ? null : undefined;
  const meant =
    name === null ? quoted.filter(fits) : name !== undefined && quoted.includes(name) ? [name] : [];
  if (meant.length !== 1 || !fits(meant[0]!)) return null;
  const title = meant[0]!;
  // The file by what the record holds: the one of that name before the question.
  const same = sameName(title);
  if (same.length > 1 || same[0]?.file.artifactId === null) return null;
  const handed = same[0] ?? null;
  if (whole)
    return handed
      ? { kind: "open", name: title, at, handed, check: false }
      : { kind: "not-here", name: title };
  return { kind: "open", name: title, at, handed, check: true };
}

/**
 * What a press opens while the conversation's older part isn't loaded, from the task's list of
 * files (`listHandedFiles`, null when it couldn't be read). The listed files the loaded part
 * doesn't hold (`held`, by id) are older than all of it, so they came before the question: with
 * the loaded one, exactly one file of the name opens. More than one is said; none, from a whole
 * list, is no longer in this conversation. With a list that couldn't be read, nothing opens (null):
 * the loaded one may not be the only one. One cut short counts the files it shows.
 */
export function pressChoice(
  cited: Extract<Cited, { check: true }>,
  list: HandedFileList | null,
  held: ReadonlySet<string>,
): { open: Handed } | { many: true } | { notHere: true } | null {
  if (list === null) return null;
  const older = list.files
    .filter((each) => !held.has(each.artifactId) && quoteTitle(each.name) === cited.name)
    .map((each): Handed => ({
      file: {
        artifactId: each.artifactId,
        name: each.name,
        mimeType: each.mimeType,
        sizeBytes: each.sizeBytes,
        ...(each.document && { document: each.document }),
      },
      sentAt: null,
    }));
  const all = cited.handed ? [...older, cited.handed] : older;
  if (all.length > 1) return { many: true };
  if (all.length === 1) return { open: all[0]! };
  return list.total > list.files.length ? null : { notHere: true };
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
