// Edits a person marks on an interactive page (#3866): each a note on a part of the page they
// pointed at, listed and counted before anything is sent. The notes are kept per version for this
// window, as a draft is, so a view that changes keeps them.

import { useSyncExternalStore } from "react";

/**
 * Whether "Mark an edit" is shown on a page. Off until the edits can be applied: nobody marks an
 * edit they can't send. The fixture mode and the end-to-end build turn it on for their checks
 * (`markEditsForChecks`).
 */
export const MARK_EDITS = false;
let forChecks = false;
/** Shows "Mark an edit" in a build made for checks, never in one a person runs. */
export function markEditsForChecks(): void {
  forChecks = true;
}
export const markEditsShown = () => MARK_EDITS || forChecks;

/** What the person pointed at: the page's own element, its kind and its words, cut short. */
export type PagePart = { id: number; kind: "heading" | "figure" | "row" | "part"; label: string };
export type PageEdit = { part: PagePart; text: string };

/** Edits one page holds; past it, Add edit waits until one is removed. */
export const MAX_PAGE_EDITS = 12;
/** Characters of one edit's note. */
export const MAX_PAGE_EDIT_CHARS = 1000;
/** Characters of a part's words that the list names it by. */
export const MAX_PART_LABEL_CHARS = 80;
/** Versions whose edits one window keeps; past it, the one changed longest ago goes. */
const MAX_EDITED_PAGES = 16;

export const PAGE_EDIT_WORDS = {
  mark: "Mark an edit",
  done: "Done marking",
  hint: "Pick a part of the page to mark an edit there.",
  placeholder: "Describe the edit",
  add: "Add edit",
  cancel: "Cancel edit",
  pending: (count: number) => `Pending edits · ${count}`,
  remove: (n: number) => `Remove edit ${n}`,
  removeAll: "Remove all",
} as const;

const KIND_WORDS: Record<PagePart["kind"], string> = {
  heading: "The heading",
  figure: "The figure",
  row: "The row",
  part: "The part",
};

/** A part's words on one line, cut to `MAX_PART_LABEL_CHARS` with "…". */
export function partLabel(words: string): string {
  const line = words
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > MAX_PART_LABEL_CHARS
    ? `${line.slice(0, MAX_PART_LABEL_CHARS - 1).trimEnd()}…`
    : line;
}

/** How the list names a part: its kind, then its words in quotes. */
export const partName = (part: PagePart) =>
  part.label ? `${KIND_WORDS[part.kind]} “${part.label}”` : KIND_WORDS[part.kind];

// The edits waiting on each version, in the order each was last changed.
const held = new Map<string, readonly PageEdit[]>();
const listeners = new Set<() => void>();
const NONE: readonly PageEdit[] = [];

function store(version: string, edits: readonly PageEdit[]) {
  held.delete(version);
  if (edits.length > 0) held.set(version, edits);
  while (held.size > MAX_EDITED_PAGES) held.delete(held.keys().next().value!);
  for (const listener of [...listeners]) listener();
}

export const editsOf = (version: string): readonly PageEdit[] => held.get(version) ?? NONE;

/** Adds an edit, false when the page holds the most it can or the note is empty. */
export function addEdit(version: string, part: PagePart, text: string): boolean {
  const note = text.trim().slice(0, MAX_PAGE_EDIT_CHARS);
  const edits = editsOf(version);
  if (!note || edits.length >= MAX_PAGE_EDITS) return false;
  store(version, [...edits, { part: { ...part, label: partLabel(part.label) }, text: note }]);
  return true;
}

export const removeEdit = (version: string, at: number) =>
  store(
    version,
    editsOf(version).filter((_, n) => n !== at),
  );

export const clearEdits = (version: string) => store(version, NONE);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The edits waiting on `version`, kept up to date. */
export const usePageEdits = (version: string) =>
  useSyncExternalStore(
    subscribe,
    () => editsOf(version),
    () => NONE,
  );
