// An answer that names a row or a page of the file its question quoted offers to open the file
// there (#3880): "Open at row 4" under the answer opens the table with that row selected, or the
// PDF at that page. Only a plain mention of one place counts ("row 4", "page 2"), of the one file
// the question quoted, or, when it quoted several, of the one the answer names. An answer that
// names anything else that looks like a file, or a range or a list of places, offers nothing. The
// question is what the answer's run was given: the message it started from, and any sent into it
// on the way (`runQuestions`, #4223). The file is the one of that name sent before the question: a
// file sent after it never takes the answer over, and of several of one name before it, the person
// picks the one they mean once they press (#4223): a quote keeps only the file's name. Names are
// compared in the form a quote gives them (`quoteTitle`). Opening the wrong file is the one thing
// this never does: when in doubt, nothing is offered.

import {
  quoteTitle,
  splitQuotes,
  type ChatFile,
  type HandedFileList,
  type Run,
  type TranscriptItem,
} from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { itemText } from "../message-words.ts";
import { kindOf, sentDocument } from "./file-kind.ts";
import type { Handed } from "./reader-steps.ts";

/** A row as the question numbers them (the heading is row 1), or a page, from 1. */
export type CitedAt = { row: number } | { page: number };

/**
 * What an answer offers: the file to open and where; the line that says the file is no longer in
 * this conversation; or nothing (null). While the conversation's older part isn't loaded, the file
 * is chosen at the press, from the task's whole list (`check`): `handed` is the newest of its name
 * the loaded part holds before the question, if any. `earlier` are the loaded part's others of that
 * name, newest first, when it holds more than one, and `before` is the question's message.
 */
export type Cited =
  | ({
      kind: "open";
      name: string;
      at: CitedAt;
      earlier?: readonly Handed[];
      before: string;
    } & ({ handed: Handed; check: false } | { handed: Handed | null; check: true }))
  | { kind: "not-here"; name: string };

/** The files an offer's name may mean in the loaded part, newest first. */
export const loadedFiles = (cited: Cited): Handed[] =>
  cited.kind === "open" && cited.handed ? [cited.handed, ...(cited.earlier ?? [])] : [];

/** Use the same type as the reader once the file itself is known. */
function holds(file: string | ChatFile, at: CitedAt) {
  const kind =
    typeof file === "string" ? kindOf(file.trim(), null) : kindOf(file.name.trim(), file.mimeType);
  return "row" in at ? kind === "csv" || kind === "tsv" : kind === "pdf";
}
/**
 * Where a quote says it was made: in a table's rows (a workbook's name their sheet first), or in a
 * PDF's pages.
 */
const IN_ROWS = /^(?:rows? \d|\d+ rows?\b)/;
const IN_PAGES = /^pages? \d/;
/** "row 4", "page 2". */
const PLACE = /\b(row|page)\s+(\d{1,6})\b/gi;
/**
 * More than one place, anywhere in the answer: "rows 4, 6", "row 4–6", "row 4 to 6", "row 4
 * through 6", "row 4 until 6", "row 4 and 6", "row 4 or row 6", and "row 4.5", which is no row.
 */
const SEVERAL =
  /\b(?:rows|pages)\s+\d|\b(?:row|page)\s+\d+(?:[.,]\d|\s*\(?(?:[–—-]|to|through|thru|until|till|and|or|&|,|\/|\+)\s*(?:(?:row|page)\s+)?\d)/i;
/**
 * Where a file's name may end in an answer, with whatever goes on after it ("report.csv.bak"): a
 * dot and an ending that holds a letter, or three digits ("backup.001"). No list of kinds: a name no
 * one knows is still another file (#4223). A name without an ending isn't told from a word.
 */
const NAME_END =
  /(?<!\.\.)\.(?:(?=\p{N}*\p{L})[\p{L}\p{N}]+(?:[-_.][\p{L}\p{N}]+)*|\d{3}(?!\.?[\p{L}\p{N}]))/gu;
const FILE_LIKE = new RegExp(`(?:${NAME_END.source})$`, "u");
const HOLDS_FILE = new RegExp(NAME_END.source, "u");
/** What ends as a file's name does and is none: "e.g.", "10 a.m.", and a number, "1.200". */
const NO_NAME = /^[^\p{L}]*(?:e\.g|i\.e|a\.m|p\.m|n\.b|p\.s|u\.s|u\.k|a\.k\.a|ph\.d|\d\.\d{3})$/iu;
/** An amount, "7.5kg", unless marks stand right around it. */
const AMOUNT = /^[^\p{L}]*\d\.\d+\p{L}{1,3}$/u;
/**
 * The furthest a name, or an address, is looked for: a file's name is at most 255 characters. What
 * is longer is taken for another file, and an answer of any length is read in one short pass.
 */
const MAX_NAME = 300;
/** A web address in the answer's words, not behind a link's. */
const WEB = /\bhttps?:\/\/[^\s<>()[\]"'`*“”‘’–—…]{1,1000}/gi;
/** What stands between a link's brackets, after the link's text: its address, and maybe a title. */
const ADDRESS = /\]\(([^)\n]{0,1000})\)/g;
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
  more: (count: number) => `${count} more`,
  /** As Files says it. */
  unread: "Couldn't load this task's files.",
} as const;

/** The word of `text` that ends at `end`; one past `MAX_NAME` cut and marked so: it is no known name. */
function wordAt(text: string, end: number): string {
  let start = end;
  while (start > 0 && !NOT_IN_WORD.test(text[start - 1]!)) {
    if (end - start === MAX_NAME) return `…${text.slice(start, end)}`;
    start -= 1;
  }
  return text.slice(start, end);
}

/** Whether marks that quote a name, or code marks, stand right around the word before `end`. */
function marked(text: string, end: number, word: string): boolean {
  const close = text[end] ?? "";
  return /["'`”’]/.test(close) && text[end - word.length - 1] === CLOSES[close];
}

/**
 * The file `text` names where a name ends at `end`: what marks around it hold (quotation marks,
 * code marks, bold, a link's text); else the longest of `forms` written whole there, not the end
 * of a longer name; else the word that ends there, a name no one knows.
 */
function nameAt(all: string, at: number, forms: readonly string[]): string {
  const cutAt = Math.max(0, at - MAX_NAME);
  const text = all.slice(cutAt, at + 2);
  const end = at - cutAt;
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
  return wordAt(all, at);
}

/** Where `text` holds `name` on its own, not inside a longer name. */
function spots(text: string, name: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(name); name !== "" && at >= 0; at = text.indexOf(name, at + 1)) {
    const after = text.slice(at + name.length, at + name.length + 2);
    if (!IN_NAME.test(text[at - 1] ?? " ") && !/^(?:[\p{L}\p{N}_-]|\.[\p{L}\p{N}])/u.test(after))
      found.push(at);
  }
  return found;
}

/**
 * The files the address of a link names: its last part, and what its query holds. A web address is a
 * file, whole, only when one of them holds a file's name: a page or a site isn't one.
 */
function addressed(address: string): string[] {
  // "other.csv:4:12" is a place in the file.
  const at = address.replace(/(?::\d{1,9}){1,2}$/, "");
  if (/^(?:mailto|tel):/i.test(at)) return [];
  const web = /^https?:\/\/[^/?#]*(.*)$/i.exec(at);
  const [path = "", ...query] = (web ? web[1]! : at.replace(/^[a-z][a-z\d+.-]+:/i, "")).split(
    /[?#&=]/,
  );
  const last = path.split(/[\\/]/).findLast((part) => part !== "") ?? "";
  const parts = [last, ...query];
  if (web) return parts.some((part) => HOLDS_FILE.test(part)) ? [at] : [];
  return parts.map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
}

/** The address of a link, from what stands between its brackets, its title left out. */
function linkAddress(inside: string): string {
  const all = inside.trim();
  if (all.startsWith("<")) return all.slice(1).split(">", 1)[0]!;
  const title = all.search(/\s["']/);
  return title < 0 ? all : all.slice(0, title);
}

/**
 * Every file that `reply` names, in the form a quote gives a name: anything that looks like a
 * file's name, known or not, in its words or as a link's address, and any other file of `known`,
 * the names the conversation holds. A longer known name wins over a shorter one it holds.
 */
export function fileMentions(reply: string, known: readonly string[]): string[] {
  const linked = reply.replace(ADDRESS, "]");
  const text = linked.replace(WEB, " ");
  // Each name as it is and on one line, whole: the form a quote gives it comes after.
  const forms = [...new Set(known.flatMap((name) => [name, name.replace(/\s+/g, " ").trim()]))];
  forms.sort((a, b) => b.length - a.length);
  // Where the known name that covers each character ends: a dot in the middle of one ends no name.
  const covered = new Map<number, number>();
  for (const name of forms)
    for (const from of HOLDS_FILE.test(name) ? spots(text, name) : [])
      for (let at = from; at < from + name.length; at += 1)
        covered.set(at, Math.max(covered.get(at) ?? 0, from + name.length));
  const small = text.toLowerCase();
  return [
    ...[...text.matchAll(NAME_END)].flatMap((match) => {
      const end = match.index + match[0].length;
      if ((covered.get(match.index) ?? 0) > end) return [];
      const name = nameAt(text, end, forms);
      if (forms.includes(name)) return name;
      const word = wordAt(text, end);
      const none = NO_NAME.test(word) || (AMOUNT.test(word) && !marked(text, end, word));
      return none ? [] : name;
    }),
    ...[
      ...[...reply.matchAll(ADDRESS)].map((match) => linkAddress(match[1]!)),
      // The sentence's own mark after an address isn't its end.
      ...[...linked.matchAll(WEB)].map((match) => match[0].replace(/[.,;:!?]+$/, "")),
    ]
      .flatMap(addressed)
      .filter((name) => HOLDS_FILE.test(name) || forms.includes(name)),
    // Whatever its capitals: a word, not an ending, is all that says it is a file.
    ...forms.filter((name) => !FILE_LIKE.test(name) && spots(small, name.toLowerCase()).length > 0),
  ].map(quoteTitle);
}

export function* citableFiles(item: TranscriptItem): Generator<Handed> {
  for (const file of item.files ?? []) yield { file, sentAt: item.timestamp };
  for (const attachment of item.attachments ?? []) {
    const file = sentDocument(attachment, item.idempotencyKey ?? item.messageId);
    if (file) yield { file, sentAt: item.timestamp, sender: null };
  }
}

/** A message a run was given, by its id, and the files handed over before it, in order. */
export type Asked = { id: string; text: string; before: readonly Handed[] };

/**
 * What each run was given, by the run's id: the message it started from, then any sent into it on
 * the way (a steer its program took, or an answer to its question), by the run it names. An answer
 * given after its question's run starts a run of its own. A run whose first message isn't loaded has
 * nothing here, nor has the latest one before a message that names no run: what it was asked isn't
 * certain. A message sent straight to another bot asked this task's bot nothing.
 */
export function runQuestions(
  items: readonly TranscriptItem[],
  runs: readonly Pick<Run, "id" | "anchorItemId">[],
): ReadonlyMap<string, readonly Asked[]> {
  const started = new Map<string, string[]>();
  for (const { id, anchorItemId } of runs)
    if (anchorItemId !== null)
      started.set(anchorItemId, [...(started.get(anchorItemId) ?? []), id]);
  const given = new Map<string, Asked[]>();
  const handed: Handed[] = [];
  let latest: readonly string[] = [];
  for (const item of items) {
    if (item.role === "user" && !item.handedTo && !item.steerWaiting) {
      const asked = { id: item.id, text: itemText(item), before: handed.slice() };
      const starts = started.get(item.id);
      if (starts) {
        latest = starts;
        for (const id of starts) given.set(id, [asked]);
      } else if (item.intoRun !== undefined) given.get(item.intoRun)?.push(asked);
      else if (item.steered || item.answers) for (const id of latest) given.delete(id);
    }
    for (const each of citableFiles(item)) handed.push(each);
  }
  return given;
}

/**
 * The place `reply` offers to open. `asked` is what its run was given, in order (`runQuestions`): a
 * file quoted more than once is the one of its latest quote; `known` the names of all files handed
 * over in the loaded conversation up to the answer; `whole` says it is loaded from its start.
 */
export function citedPlace(
  reply: string,
  asked: readonly Asked[],
  known: readonly string[],
  whole: boolean,
): Cited | null {
  if (SEVERAL.test(reply)) return null;
  const found = new Set<string>();
  for (const match of reply.matchAll(PLACE))
    found.add(`${match[1]!.toLowerCase()} ${Number(match[2])}`);
  if (found.size !== 1) return null;
  const [kind, written] = [...found][0]!.split(" ") as ["row" | "page", string];
  const number = Number(written);
  if (number < 1) return null;
  const at = kind === "row" ? { row: number } : { page: number };
  const quotes = asked.flatMap((each) =>
    splitQuotes(each.text).quotes.map((quote) => ({ ...quote, each })),
  );
  const quotedIn = new Map(quotes.map(({ title, each }) => [title, each]));
  const quoted = [...quotedIn.keys()];
  if (quoted.length === 0) return null;
  const sameName = (name: string) =>
    quotedIn.get(name)!.before.filter((each) => quoteTitle(each.file.name) === name);
  // A quote may cut off the ending. Check the files themselves, and only with none loaded,
  // where the quote came from (#4223).
  const fits = (name: string) => {
    if (holds(name, at)) return true;
    const files = sameName(name);
    if (files.length > 0) return files.some((each) => holds(each.file, at));
    const quotedAt = kind === "row" ? IN_ROWS : IN_PAGES;
    return (
      name.endsWith("…") &&
      quotes.some(({ title, where }) => title === name && where !== null && quotedAt.test(where))
    );
  };
  // Any file the answer names must be the one quoted: another, known or not, offers nothing.
  const named = new Set(fileMentions(reply, [...quoted, ...known]));
  const name = named.size === 1 ? [...named][0]! : named.size === 0 ? null : undefined;
  const meant =
    name === null ? quoted.filter(fits) : name !== undefined && quoted.includes(name) ? [name] : [];
  if (meant.length !== 1 || !fits(meant[0]!)) return null;
  const title = meant[0]!;
  // The files by what the record holds: those of that name before the question. With another sent
  // since, while the bot worked, the answer may be about that one; with one of another kind, whose
  // name is cut to the same words, the question may be.
  const same = sameName(title);
  const all = known.filter((each) => quoteTitle(each) === title).length;
  const unclear = ({ file }: Handed) => file.artifactId === null || !holds(file, at);
  if (all > same.length || same.some(unclear)) return null;
  const [handed = null, ...earlier] = same.toReversed();
  if (whole && !handed) return { kind: "not-here", name: title };
  const offer = {
    kind: "open",
    name: title,
    at,
    ...(earlier.length > 0 && { earlier }),
    before: quotedIn.get(title)!.id,
  } as const;
  return whole && handed ? { ...offer, handed, check: false } : { ...offer, handed, check: true };
}

/**
 * What a press opens while the conversation's older part isn't loaded, from the task's files of
 * that name sent before the question, and beside one of those before the answer (`listHandedFiles`
 * with `named`, null when they couldn't be read): with the loaded ones, exactly one opens. Of more
 * than one, newest first, the person picks; none is no longer in this conversation. With files that
 * couldn't be read, or not all of them, nothing opens (null): the loaded one may not be the only
 * one. A name cut short may be another kind of file's too: a file that has no such places is never
 * one to pick, and with one beside it nothing opens by itself, since the question may be about that
 * one.
 */
export function pressChoice(
  cited: Extract<Cited, { check: true }>,
  list: HandedFileList | null,
): { open: Handed } | { many: Handed[] } | { notHere: true } | null {
  if (list === null) return null;
  const loaded = loadedFiles(cited);
  const ids = new Set(loaded.map((each) => each.file.artifactId));
  const older = list.files
    .filter((each) => !ids.has(each.artifactId) && quoteTitle(each.name) === cited.name)
    .map((each): Handed => ({
      file: {
        artifactId: each.artifactId,
        name: each.name,
        mimeType: each.mimeType,
        sizeBytes: each.sizeBytes,
        ...(each.document && { document: each.document }),
      },
      sentAt: each.at ?? null,
      ...(each.own && { sender: null }),
    }));
  // The list is newest first, and what is loaded is newer than what isn't.
  const all = [...loaded, ...older];
  const fitting = all.filter((each) => holds(each.file, cited.at));
  if (all.length > 1 && fitting.length > 0) return { many: fitting };
  if (list.total > list.files.length) return null;
  return fitting.length === 1 ? { open: fitting[0]! } : { notHere: true };
}

/**
 * The handed-over files the engine answered are gone, by their id and name, for this session: at
 * most `MAX_GONE`, the first found going first.
 */
const gone = new Set<string>();
const MAX_GONE = 200;
const listeners = new Set<() => void>();
let revision = 0;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A reader's neighbours can change even when the list stays the same size at MAX_GONE. */
export function useGoneChanges(): void {
  useSyncExternalStore(
    subscribe,
    () => revision,
    () => 0,
  );
}

/** The task's list gives a file's id and not its message: the same file, loaded later, is still gone. */
const keyOf = (file: ChatFile) => `${file.artifactId ?? `\0${file.messageId ?? ""}`}\0${file.name}`;
export const isGone = (file: ChatFile) => gone.has(keyOf(file));

/** The engine answered that the file's content is no longer kept: it is never offered again. */
export function markGone(file: ChatFile): void {
  const key = keyOf(file);
  if (gone.has(key)) return;
  gone.add(key);
  if (gone.size > MAX_GONE) gone.delete(gone.values().next().value!);
  revision += 1;
  for (const listener of [...listeners]) listener();
}

/** Those of `files` the engine hasn't answered are gone, drawn again when it does. */
export function useKept(files: readonly Handed[]): Handed[] {
  useSyncExternalStore(
    subscribe,
    () => files.filter((each) => isGone(each.file)).length,
    () => 0,
  );
  return files.filter((each) => !isGone(each.file));
}
