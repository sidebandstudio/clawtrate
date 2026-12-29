// Find in a PDF in the Work pane (#1370): every page's text, not only the pages drawn. A page far
// from the view has no text layer, so its text is read for the search alone, in the background,
// with the viewer's own streamed and bounded reader, and kept only as the folded string the search
// needs, within one budget for the whole document (`MAX_PDF_SEARCH_CHARS`). Matching ignores case
// as the reader's Find does (`foldCase`); a line end inside a page is a space, so a phrase broken
// across two lines is found; a page end is not, so nothing is found across two pages.

import { MAX_FIND_MATCHES, MAX_PDF_SEARCH_CHARS } from "@clawtrate/core";
import { foldCase } from "./reader-find.ts";

/** One match: its page, from 0, and where it is in that page's searched text. */
export type PdfMatch = { page: number; from: number; length: number };

/** A page's text as the search reads it: its items' strings, a line end as a space. */
export function searchedText(items: ReadonlyArray<{ str?: string; hasEOL?: boolean }>): string {
  let text = "";
  for (const item of items) {
    text += item.str ?? "";
    if (item.hasEOL) text += " ";
  }
  return text.replace(/\s+/g, " ");
}

/** A place in a page's drawn text: which of its parts, and how far into it. */
export type DrawnPlace = [part: number, offset: number];

/**
 * Where a page's matches are in its text as drawn: `parts` are the text layer's strings in order,
 * a line break as a line break, so they read as `searchedText` read the same page. A match past
 * the text drawn has no place.
 */
export function drawnPlaces(
  parts: readonly string[],
  matches: readonly PdfMatch[],
): Array<{ start: DrawnPlace; end: DrawnPlace } | null> {
  const drawn = parts.join("");
  // Where each character of the searched text is in the drawn text: a run of spaces is one.
  const places: number[] = [];
  for (const { index, 0: run } of drawn.matchAll(/\s+|\S+/g))
    if (run.trim() === "") places.push(index);
    else for (let at = 0; at < run.length; at += 1) places.push(index + at);
  const starts: number[] = [];
  let total = 0;
  for (const part of parts) {
    starts.push(total);
    total += part.length;
  }
  // The matches come in order, so the part only moves on.
  let part = 0;
  const placeOf = (searched: number): DrawnPlace | null => {
    const offset = places[searched];
    if (offset === undefined) return null;
    while (part + 1 < starts.length && starts[part + 1]! <= offset) part += 1;
    return [part, offset - starts[part]!];
  };
  return matches.map(({ from, length }) => {
    const start = placeOf(from);
    const last = placeOf(from + length - 1);
    return start && last && { start, end: [last[0], last[1] + 1] };
  });
}

/** Reading one page's searched text: done, or stopped at once. `cut` when its own limit cut it. */
export type PageRead = {
  done: Promise<{ text: string; cut: boolean }>;
  cancel: () => void;
};

/** Where a search is, for its count and its sentences. */
export type SearchState = {
  query: string;
  matches: PdfMatch[];
  /** More matches than `MAX_FIND_MATCHES` exist past those kept. */
  more: boolean;
  /** Pages searched so far, from the first. */
  searched: number;
  pages: number;
  done: boolean;
  /** The pages searched have no text at all. */
  noText: boolean;
  /** The pages the search covers, when the document's text was cut: by the budget, or a page's limit. */
  covered: number | null;
  /** Pages whose own text was cut at a page's limit, from 1. */
  pagesCut: number[];
  /** Pages whose text couldn't be read, from 1: not searched, and read again by the next search. */
  unread: number[];
  /**
   * Pages before the cut, or before a page kept, from 1, read again once they could be read but
   * past the budget by then: not searched, and said so; the pages kept stay searched.
   */
  leftOut: number[];
};

/** The query as the search matches it: trimmed, any run of spaces one. */
const searchedQuery = (query: string): string => query.trim().replace(/\s+/g, " ");

/**
 * The search over a PDF's pages. Its pages' folded text is read once per open document, kept
 * within `budget` characters in all; past the budget no more pages are read and the search says
 * how far it covers. `run` searches for a query from the first page, reading what it hasn't read
 * yet; a new `run` or `stop` ends the one before at once, its reading included, and nothing of it
 * is reported after.
 */
export class PdfSearch {
  private texts: Array<string | undefined>;
  private cut = new Set<number>();
  private kept = 0;
  /** The first page past the budget, from 0: it and every page after it are not searched. */
  private cutAt: number | null = null;
  private run_ = 0;
  private reading: PageRead | null = null;

  private readonly pages: number;
  private readonly read: (page: number) => PageRead;
  private readonly budget: number;
  private readonly limit: number;

  constructor(
    pages: number,
    read: (page: number) => PageRead,
    budget = MAX_PDF_SEARCH_CHARS,
    limit = MAX_FIND_MATCHES,
  ) {
    this.pages = pages;
    this.read = read;
    this.budget = budget;
    this.limit = limit;
    this.texts = new Array<string | undefined>(pages);
  }

  /** Characters of text kept now, for the whole document. */
  get size(): number {
    return this.kept;
  }

  stop(): void {
    this.run_ += 1;
    this.reading?.cancel();
    this.reading = null;
  }

  run(query: string, onUpdate: (state: SearchState) => void): void {
    this.stop();
    const mine = this.run_;
    const needle = foldCase(searchedQuery(query));
    const state: SearchState = {
      query,
      matches: [],
      more: false,
      searched: 0,
      pages: this.pages,
      done: false,
      noText: false,
      covered: null,
      pagesCut: [],
      unread: [],
      leftOut: [],
    };
    if (!needle) return onUpdate({ ...state, done: true });
    let anyText = false;
    const finish = () => {
      state.done = true;
      state.noText =
        !anyText &&
        state.searched === this.pages &&
        state.unread.length === 0 &&
        state.leftOut.length === 0;
      state.pagesCut = [...this.cut].map((page) => page + 1).sort((a, b) => a - b);
      if (state.searched < this.pages || this.cut.size > 0) state.covered = state.searched;
      onUpdate({
        ...state,
        matches: [...state.matches],
        unread: [...state.unread],
        leftOut: [...state.leftOut],
      });
    };
    const step = async () => {
      for (let page = 0; page < this.pages; page += 1) {
        // Cut by its page, not by whether the budget was ever reached: a page before the cut that
        // couldn't be read is read again, and the pages kept before it are searched.
        if (this.cutAt !== null && page >= this.cutAt) break;
        let text = this.texts[page];
        if (text === undefined) {
          const reading = this.read(page);
          this.reading = reading;
          let got: { text: string; cut: boolean } | null;
          try {
            got = await reading.done;
          } catch {
            got = null;
          }
          if (mine !== this.run_) return;
          this.reading = null;
          if (got === null) {
            // Not kept as empty: the page is said to be unread, and the next search tries it again.
            state.unread.push(page + 1);
            state.searched = page + 1;
            onUpdate({
              ...state,
              matches: [...state.matches],
              unread: [...state.unread],
              leftOut: [...state.leftOut],
            });
            continue;
          }
          text = foldCase(got.text);
          if (this.kept + text.length > this.budget) {
            // A page read again that doesn't fit now, before the cut or before a page kept with no
            // cut yet, is left out alone: the cut stays where it was, or isn't made, and the pages
            // kept after it are still searched.
            if (
              (this.cutAt !== null && page < this.cutAt) ||
              this.texts.findLastIndex((kept) => kept !== undefined) > page
            ) {
              state.leftOut.push(page + 1);
              state.searched = page + 1;
              onUpdate({
                ...state,
                matches: [...state.matches],
                unread: [...state.unread],
                leftOut: [...state.leftOut],
              });
              continue;
            }
            // Past the budget: this page is not kept, and no page from it on is searched.
            this.cutAt = page;
            break;
          }
          this.texts[page] = text;
          this.kept += text.length;
          // Searched in part only once its text is kept: a cut page left out or past the budget
          // isn't searched at all.
          if (got.cut) this.cut.add(page);
        }
        if (text.length > 0) anyText = true;
        if (!state.more)
          for (
            let from = text.indexOf(needle);
            from !== -1;
            from = text.indexOf(needle, from + needle.length)
          ) {
            if (state.matches.length === this.limit) {
              state.more = true;
              break;
            }
            state.matches.push({ page, from, length: needle.length });
          }
        state.searched = page + 1;
        onUpdate({
          ...state,
          matches: [...state.matches],
          unread: [...state.unread],
          leftOut: [...state.leftOut],
        });
      }
      finish();
    };
    void step();
  }
}

/** The next match from `current` by `by`, wrapping round; 0 with no matches. */
export const stepMatch = (current: number, by: number, total: number): number =>
  total === 0 ? 0 : (((current + by) % total) + total) % total;

const count = (value: number) => value.toLocaleString("en-US");

/** What the count beside the field says. */
export function searchCount(state: SearchState | null, current: number): string {
  if (!state || !state.query.trim()) return "";
  if (!state.done)
    return state.matches.length > 0
      ? `${count(current + 1)} of ${count(state.matches.length)}, searching… page ${count(state.searched + 1)} of ${count(state.pages)}`
      : `Searching… page ${count(state.searched + 1)} of ${count(state.pages)}`;
  // A page that couldn't be read may hold the words: never "No matches" while one is unread.
  if (state.matches.length === 0)
    return state.unread.length > 0 || state.leftOut.length > 0
      ? "No matches in the pages read"
      : "No matches";
  const total = count(state.matches.length);
  return `${count(current + 1)} of ${state.more ? `the first ${total}` : total}`;
}

/** What Find couldn't search. The full PDF may have more pages than the preview. */
export function searchNote(state: SearchState | null, totalPages?: number): string | null {
  if (!state?.done || !state.query.trim()) return null;
  const { unread, leftOut } = state;
  const sentences = [
    unread.length === 0
      ? null
      : unread.length === 1
        ? `Page ${unread[0]} couldn't be read, so it isn't searched.`
        : `Pages ${unread.join(", ")} couldn't be read, so they aren't searched.`,
    leftOut.length === 0
      ? null
      : leftOut.length === 1
        ? `Page ${leftOut[0]} is past the text Clawtrate reads of a document, so it isn't searched.`
        : `Pages ${leftOut.join(", ")} are past the text Clawtrate reads of a document, so they aren't searched.`,
    ...limitNotes(state, totalPages),
  ].filter((each): each is string => each !== null);
  return sentences.length > 0 ? sentences.join(" ") : null;
}

/** What the preview, document and page limits leave out of the search. */
function limitNotes(state: SearchState, totalPages = state.pages): Array<string | null> {
  const { covered, pages, pagesCut } = state;
  const preview =
    totalPages > pages
      ? `Find searches only the preview, which shows the first ${count(pages)} of ${count(totalPages)} pages.`
      : null;
  if (state.noText)
    return [
      preview,
      preview ? "This preview has no text to search." : "This PDF has no text to search.",
    ];
  return [
    preview,
    covered !== null && covered < pages
      ? `The search covers pages 1 to ${covered} of ${pages}: the rest is past the text Clawtrate reads of a document.`
      : null,
    pagesCut.length === 0
      ? null
      : pagesCut.length === 1
        ? `The search covers the first part of page ${pagesCut[0]}'s text, as much as Clawtrate reads of a page.`
        : `The search covers the first part of the text of pages ${pagesCut.join(", ")}, as much as Clawtrate reads of a page.`,
  ];
}
