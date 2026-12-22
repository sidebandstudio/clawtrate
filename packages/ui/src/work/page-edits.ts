// Edits a person marks on an interactive page (#3866): each a note on a part of the page they
// pointed at, listed and counted before anything is sent, then applied together as one message to
// the bot, sent as a reply to the version on screen. The notes, and the one still being written, are
// kept per version for this window, as a draft is, so a view that changes keeps them: they go only
// when the person removes or sends them. Nothing starts until Apply. What became
// of a request is read from the conversation's record: a page that names the version as the one it
// revises, or the bot's turn ending with none.

import type { ChatFile, TranscriptItem } from "@clawtrate/core";
import { useSyncExternalStore } from "react";

/** What the person pointed at: the page's own element, its kind and its words, cut short. */
export type PagePart = { id: number; kind: "heading" | "figure" | "row" | "part"; label: string };
export type PageEdit = { part: PagePart; text: string };

/** Edits one page holds; past it, no part can be picked until one is applied or removed. */
export const MAX_PAGE_EDITS = 12;
/** Characters of one edit's note. */
export const MAX_PAGE_EDIT_CHARS = 1000;
/** Characters of a part's words that the list and the request name it by. */
export const MAX_PART_LABEL_CHARS = 80;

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
  full: `This page has ${MAX_PAGE_EDITS} edits, the most it can hold. Remove one to add another.`,
  apply: (count: number) => `Apply ${count} ${count === 1 ? "edit" : "edits"}`,
  applying: (count: number) => `Applying ${count} ${count === 1 ? "edit" : "edits"} to this page…`,
  applied: (count: number) => `${count} ${count === 1 ? "edit" : "edits"} applied.`,
  noPage: "No revised page came back. Your edits are still here.",
  notStarted: "The revised page didn't start. This is the last version that worked.",
  revisedHere: (title: string) => `Revised “${title}” in place.`,
  show: "Show page",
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

/** How the list and the request name a part: its kind, then its words in quotes. */
export const partName = (part: PagePart) =>
  part.label ? `${KIND_WORDS[part.kind]} “${part.label}”` : KIND_WORDS[part.kind];

/**
 * The one message Apply sends: the page by its title, then each edit with the part it was marked
 * on, in the order they were added. The person's own words only: the version goes with it as the
 * message it replies to, and the page tool tells the bot how to revise.
 */
export function editRequest(title: string, edits: readonly PageEdit[]): string {
  const count = edits.length === 1 ? "this edit" : `these ${edits.length} edits`;
  return [
    `Revise “${title}” with ${count}:`,
    ...edits.map((edit, n) => `${n + 1}. ${partName(edit.part)}: ${edit.text.trim()}`),
  ].join("\n");
}

// The edits waiting on each version.
const held = new Map<string, readonly PageEdit[]>();
const listeners = new Set<() => void>();
const NONE: readonly PageEdit[] = [];

function store(version: string, edits: readonly PageEdit[]) {
  if (edits.length > 0) held.set(version, edits);
  else held.delete(version);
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

// The note being written on each version: the part it is on and its words so far.
const drafts = new Map<string, PageEdit>();

export const draftOf = (version: string): PageEdit | null => drafts.get(version) ?? null;

/**
 * Opens the note field on a part just picked. A note with words in it stays as it is, and a page
 * that holds the most edits it can opens none.
 */
export function pickPart(version: string, part: PagePart) {
  if (draftOf(version)?.text.trim() || editsOf(version).length >= MAX_PAGE_EDITS) return;
  drafts.set(version, { part: { ...part, label: partLabel(part.label) }, text: "" });
  tell();
}

export function writeDraft(version: string, text: string) {
  const draft = drafts.get(version);
  if (!draft) return;
  drafts.set(version, { ...draft, text });
  tell();
}

/** Adds the note being written to the list. One the list doesn't take stays in its field. */
export function addDraft(version: string) {
  const draft = drafts.get(version);
  if (draft && addEdit(version, draft.part, draft.text)) dropDraft(version);
}

export function dropDraft(version: string) {
  if (drafts.delete(version)) tell();
}

/** Closes the note field when nothing is written in it. */
export function dropEmptyDraft(version: string) {
  if (!draftOf(version)?.text.trim()) dropDraft(version);
}

/** The note being written on `version`, kept up to date. */
export const usePageDraft = (version: string) =>
  useSyncExternalStore(
    subscribe,
    () => draftOf(version),
    () => null,
  );

/** The page files of a conversation, in its order. */
export function pageFiles(items: readonly TranscriptItem[]): ChatFile[] {
  return items.flatMap((item) =>
    (item.files ?? []).filter(
      (file) => file.mimeType === "application/vnd.clawtrate.page" && file.artifactId !== null,
    ),
  );
}

/**
 * The page `id` revises at the start of its line: the earliest page in `files` its `updates`
 * reach. Itself when it revises none, or none this conversation has loaded.
 */
export function firstVersion(files: readonly ChatFile[], id: string): string {
  const byId = new Map(files.map((file) => [file.artifactId!, file]));
  let at = id;
  const seen = new Set<string>();
  for (;;) {
    seen.add(at);
    const before = byId.get(at)?.updates;
    if (!before || !byId.has(before) || seen.has(before)) return at;
    at = before;
  }
}

/** The versions of the page that starts at `first`, oldest first. */
export function versionsOf(files: readonly ChatFile[], first: string): ChatFile[] {
  return files.filter((file) => firstVersion(files, file.artifactId!) === first);
}

/** A request on its way: the version it was for, how many edits, and where the record stood. */
export type EditRun = {
  version: string;
  count: number;
  /** How many items the conversation had as it was sent. */
  after: number;
  /** A reply has been seen working since. */
  ran: boolean;
};

const runs = new Map<string, EditRun>();
/** What became of the last request on each page, by its first version. */
export type EditOutcome = {
  kind: "applied" | "no-page" | "not-started";
  count: number;
  /** The version the request was for. */
  from: string;
};
const outcomes = new Map<string, EditOutcome>();
const tell = () => {
  for (const listener of [...listeners]) listener();
};

export const editRunOf = (first: string) => runs.get(first) ?? null;
export const editOutcomeOf = (first: string) => outcomes.get(first) ?? null;

/** A request that didn't go: nothing is waited for. */
export function dropEditRun(first: string) {
  if (runs.delete(first)) tell();
}

export function startEditRun(first: string, run: EditRun) {
  outcomes.delete(first);
  runs.set(first, run);
  tell();
}

/**
 * Follows a request in the conversation's record: a page made after it that revises its version
 * applies it; the bot's reply ending without one leaves the version as it was.
 */
export function settleEditRun(
  first: string,
  items: readonly TranscriptItem[],
  working: boolean,
): void {
  const run = runs.get(first);
  if (!run) return;
  const later = pageFiles(items.slice(run.after));
  if (later.some((file) => file.updates === run.version)) {
    // The edits stay with the version they were marked on: shown again if the revision fails.
    runs.delete(first);
    outcomes.set(first, { kind: "applied", count: run.count, from: run.version });
  } else if (working) {
    if (!run.ran) runs.set(first, { ...run, ran: true });
    return;
  } else if (run.ran && items.slice(run.after).some((item) => item.role === "assistant")) {
    runs.delete(first);
    outcomes.set(first, { kind: "no-page", count: run.count, from: run.version });
  } else return;
  tell();
}

/** Versions that started, and versions that stopped before they started, here, in this window. */
const started = new Set<string>();
const failed = new Set<string>();
const MAX_VERSIONS = 256;
const add = (set: Set<string>, version: string) => {
  set.add(version);
  if (set.size > MAX_VERSIONS) set.delete(set.values().next().value!);
};
export const versionStarted = (version: string) => started.has(version);
export const versionFailed = (version: string) => failed.has(version);
export function startVersion(version: string) {
  if (started.has(version)) return;
  add(started, version);
  tell();
}
/**
 * A revision that stopped before it started: never drawn again in this window. One that started
 * here before stays, with the edits marked on it, and its frame offers to try again.
 */
export function failVersion(version: string, first: string) {
  if (started.has(version)) return;
  add(failed, version);
  const before = outcomes.get(first);
  outcomes.set(first, { kind: "not-started", count: before?.count ?? 0, from: before?.from ?? "" });
  tell();
}

/** A tick that changes with any of the above, for a component that reads them directly. */
let tick = 0;
listeners.add(() => void tick++);
export const useEditsTick = () =>
  useSyncExternalStore(
    subscribe,
    () => tick,
    () => 0,
  );
