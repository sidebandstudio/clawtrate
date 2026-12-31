// Edits a person marks on an interactive page (#3866): each a note on a part of the page they
// pointed at, listed and counted before anything is sent, then applied together as one message to
// the bot, sent as a reply to the version on screen. Nothing starts until Apply.
//
// A page is all its versions: the first, and each the bot revised it into. The notes, and the one
// still being written, belong to the page and are kept as a message's draft is, so they are there on
// whichever version is drawn: they go only when the person removes or sends them. Each remembers
// the version it was written on, the only one its part can be pointed out in: on another, the same
// part may be gone, or be something else.
//
// What became of a request is read from the conversation's record (`followEditRuns`). Its notes
// are held as sent until then: gone once a page that answers it starts, back in the list otherwise.

import {
  activeRun,
  isActive,
  newSendId,
  type ChatFile,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { keepWords, keptWords, onDropped, wordKeys } from "../kept-drafts.ts";

/** What the person pointed at: the page's own element, its kind and its words, cut short. */
export type PagePart = {
  id: number;
  kind: "heading" | "figure" | "row" | "part";
  label: string;
  at?: PartPlace;
};
/**
 * What finds a part again once its page has started over and its ids are others: the start of the
 * page it was picked in, its place, its element's own name, its words and how many parts had
 * them. Made and read by the page's frame alone (packages/engine/pages/display.js).
 */
export type PartPlace = {
  start: string;
  place: string;
  name: string;
  words: string;
  same: number;
};
export type PageEdit = { part: PagePart; text: string };
/** A note: `on` is the version it was written on, `home` the engine and the task that version is in. */
export type MarkedEdit = PageEdit & { id: number; on: string; home: string };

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
  lost: "Can't find this part on the page now.",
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

/**
 * Words to stand between “ and ”, their own double quotes made single, so the two around them are
 * where they begin and end. A straight one closes the one open before it. With none open it opens,
 * and after a digit it is inches.
 */
function insideQuotes(words: string): string {
  let open = "";
  return words.replace(/["＂“”„‟]/g, (mark, at: number) => {
    if (mark === "„" || mark === "‟") {
      open = mark;
      return mark === "„" ? "‚" : "‛";
    }
    // It opens a quotation, or closes one that a low mark opened.
    if (mark === "“") {
      open = open === "„" ? "" : mark;
      return "‘";
    }
    if (mark !== "”" && !open && /\d/.test(words[at - 1] ?? "")) return "″";
    open = mark === "”" || open ? "" : mark;
    return open ? "‘" : "’";
  });
}

/** How the list and the request name a part: its kind, then its words in quotes. */
export const partName = (part: PagePart) =>
  part.label ? `${KIND_WORDS[part.kind]} “${insideQuotes(part.label)}”` : KIND_WORDS[part.kind];

/**
 * The one message Apply sends: the page by its title, then each edit with the part it was marked
 * on, in the order they were added. The person's own words only: the version goes with it as the
 * message it replies to, and the page tool tells the bot how to revise.
 */
export function editRequest(title: string, edits: readonly PageEdit[]): string {
  const count = edits.length === 1 ? "this edit" : `these ${edits.length} edits`;
  return [
    `Revise “${insideQuotes(title)}” with ${count}:`,
    ...edits.map((edit, n) => `${n + 1}. ${partName(edit.part)}: ${edit.text.trim()}`),
  ].join("\n");
}

// The notes listed, those being written and the requests on their way, kept by the engine and the
// task they are in (`home`), so they are back after a restart; the page each version revises and
// the first version of its page, as met here.
const KEPT = "|page-edits";
const isEdit = (value: unknown): value is MarkedEdit => {
  const { id, on, part, text } = (value ?? {}) as Partial<MarkedEdit>;
  return (
    Number.isInteger(id) &&
    typeof on === "string" &&
    typeof text === "string" &&
    typeof part?.label === "string" &&
    Number.isInteger(part.id) &&
    Object.hasOwn(KIND_WORDS, part.kind)
  );
};
type KeptRun = Omit<EditRun, "notes" | "before"> & { notes: number[]; before: string[] };
const isRun = (value: unknown): value is KeptRun => {
  const { version, sendId, notes, before } = (value ?? {}) as Partial<KeptRun>;
  return (
    typeof version === "string" &&
    typeof sendId === "string" &&
    Array.isArray(notes) &&
    Array.isArray(before)
  );
};
let listed: readonly MarkedEdit[] = [];
let drafts: readonly MarkedEdit[] = [];
let runs: readonly EditRun[] = [];
/** This window's last copy of each chat. Another window may have changed it since. */
const homes = new Map<string, string>();
let lastId = 0;
let isRead = false;
/**
 * Reads what is kept, once, as something first asks for it. Never as this module loads: a storage
 * that was lost has its words back only once the app has started (`draftCopy`).
 */
function readKept(): void {
  if (isRead) return;
  isRead = true;
  for (const key of wordKeys()) if (key.endsWith(KEPT)) homes.set(key.slice(0, -KEPT.length), "");
  for (const home of homes.keys())
    try {
      const kept: unknown = JSON.parse(keptWords(home + KEPT));
      const [notes, written, sent] = [0, 1, 2].map((at): unknown[] =>
        Array.isArray(kept) && Array.isArray(kept[at]) ? kept[at] : [],
      ) as [unknown[], unknown[], unknown[]];
      listed = [...listed, ...notes.filter(isEdit)];
      drafts = [...drafts, ...written.filter(isEdit)];
      // One no answer came for is only followed, as one whose send was never confirmed is.
      runs = [
        ...runs,
        ...sent.filter(isRun).map((run) => ({
          ...run,
          notes: new Set(run.notes),
          before: new Set(run.before),
          held: run.held && run.messageId !== null,
        })),
      ];
    } catch {
      // Not notes this page wrote.
    }
  for (const home of homes.keys()) homes.set(home, notesAt(home));
  // A request still on its way has the ids of notes taken off the list since too.
  lastId = Math.max(
    0,
    ...[...listed, ...drafts].map(({ id }) => id),
    ...runs.flatMap(({ notes }) => [...notes]),
  );
}
const nextId = (): number => {
  readKept();
  return ++lastId;
};
const revised = new Map<string, string>();
const firsts = new Map<string, string>();

const listeners = new Set<() => void>();
function notesAt(home: string): string {
  const notes = listed.filter((note) => note.home === home);
  const open = drafts.filter((note) => note.home === home && note.text.trim() !== "");
  if (!notes.length && !open.length) return "";
  const sent = runs
    .filter(({ notes: carried }) => notes.some(({ id }) => carried.has(id)))
    .map((run) => ({ ...run, notes: [...run.notes], before: [...run.before] }));
  return JSON.stringify([notes, open, sent]);
}

const tell = () => {
  readKept();
  for (const { home } of [...listed, ...drafts]) if (!homes.has(home)) homes.set(home, "");
  for (const [home, before] of homes) {
    const now = notesAt(home);
    // Opening a page also notifies readers. Only a change here should write to storage.
    if (now !== before) keepWords(home + KEPT, now);
    if (now) homes.set(home, now);
    else homes.delete(home);
  }
  for (const listener of [...listeners]) listener();
};
// Its task, its bot or its computer is gone.
onDropped((which) => {
  if (!isRead) return;
  const stays = ({ home }: MarkedEdit) => !which(`kept/${home}${KEPT}`);
  if ([...listed, ...drafts].every(stays)) return;
  listed = listed.filter(stays);
  drafts = drafts.filter(stays);
  tell();
});
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * The page a version is of, named by its first version when the engine names it, and otherwise by
 * the earliest version this window has met. An earlier one no longer loaded still counts, so its
 * notes are still found, and so does one never loaded here that the engine names.
 */
export function pageOf(version: string): string {
  let at = version;
  const seen = new Set<string>();
  for (;;) {
    seen.add(at);
    const before = firsts.get(at) ?? revised.get(at);
    if (before === undefined || seen.has(before)) return at;
    at = before;
  }
}
/** Whether `version` is `answer` or, by what each version revises, a revision of it. */
function follows(version: string, answer: string): boolean {
  let at = version;
  const seen = new Set<string>();
  for (;;) {
    if (at === answer) return true;
    seen.add(at);
    const before = revised.get(at);
    if (before === undefined || seen.has(before)) return false;
    at = before;
  }
}
const samePage = (a: string, b: string) => pageOf(a) === pageOf(b);

/** The edits listed on the page `version` is of, in the order they were added. */
export const editsOf = (version: string): readonly MarkedEdit[] => {
  readKept();
  return listed.filter((note) => samePage(note.on, version));
};

/** Adds an edit, false when the page holds the most it can or the note is empty. */
export function addEdit(
  version: string,
  part: PagePart,
  text: string,
  id: number = nextId(),
  home = "",
): boolean {
  const note = text.trim().slice(0, MAX_PAGE_EDIT_CHARS);
  if (!note || editsOf(version).length >= MAX_PAGE_EDITS) return false;
  const label = partLabel(part.label);
  listed = [...listed, { id, on: version, home, part: { ...part, label }, text: note }];
  tell();
  return true;
}

export function removeEdit(id: number) {
  readKept();
  listed = listed.filter((note) => note.id !== id);
  tell();
}

export function clearEdits(version: string) {
  readKept();
  listed = listed.filter((note) => !samePage(note.on, version));
  tell();
}

/** The note being written on the page `version` is of. */
export const draftOf = (version: string): MarkedEdit | null => {
  readKept();
  return drafts.find((note) => samePage(note.on, version)) ?? null;
};

/**
 * Opens the note field on a part just picked. A note with words in it stays as it is, and a page
 * that holds the most edits it can opens none.
 */
export function pickPart(version: string, part: PagePart, home = "") {
  const open = draftOf(version);
  if (open?.text.trim() || editsOf(version).length >= MAX_PAGE_EDITS) return;
  const label = partLabel(part.label);
  drafts = [
    ...drafts.filter((note) => note !== open),
    { id: nextId(), on: version, home, part: { ...part, label }, text: "" },
  ];
  tell();
}

export function writeDraft(version: string, text: string) {
  const open = draftOf(version);
  if (!open) return;
  drafts = drafts.map((note) => (note === open ? { ...note, text } : note));
  tell();
}

/** Adds the note being written to the list, as itself. One the list doesn't take stays in its field. */
export function addDraft(version: string) {
  const open = draftOf(version);
  if (open && addEdit(open.on, open.part, open.text, open.id, open.home)) dropDraft(version);
}

export function dropDraft(version: string) {
  const open = draftOf(version);
  if (!open) return;
  drafts = drafts.filter((note) => note !== open);
  tell();
}

/** Closes the note field when nothing is written in it. */
export function dropEmptyDraft(version: string) {
  if (!draftOf(version)?.text.trim()) dropDraft(version);
}

/** The page files of a conversation, in its order. */
export function pageFiles(items: readonly TranscriptItem[]): ChatFile[] {
  return items.flatMap((item) =>
    (item.files ?? []).filter(
      (file) => file.mimeType === "application/vnd.clawtrate.page" && file.artifactId !== null,
    ),
  );
}

/**
 * Keeps which page each of `files` revises, and the first version of its page, so a page's notes
 * are found on all its versions, also with the versions between them not loaded.
 */
export function meetVersions(files: readonly ChatFile[]): readonly ChatFile[] {
  for (const { artifactId, updates, page } of files) {
    if (artifactId && updates) revised.set(artifactId, updates);
    if (artifactId && page && page !== artifactId) firsts.set(artifactId, page);
  }
  return files;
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

/** A request sent: the version it was sent from and the notes it carries. */
export type EditRun = {
  version: string;
  notes: Set<number>;
  /** The id it was sent under: its row's while it goes, and its message's `idempotencyKey`. */
  sendId: string;
  /** Its message's own id, once the send or the record has said it. */
  messageId: string | null;
  /**
   * Its notes are held as sent. Not while its send was never confirmed, once it was taken back, or
   * while its answer can't be drawn: the person has them back, and it is only followed, in case it
   * turns out to have arrived, or its answer comes back.
   */
  held: boolean;
  /** The page's versions from before the bot was given it. */
  before: Set<string>;
  /** Its row or its message has been seen in the conversation. */
  seen: boolean;
};

/** What became of a request, by the page's latest version then. */
export type EditOutcome = { kind: "applied" | "no-page"; count: number };
const outcomes = new Map<string, EditOutcome>();

const runsOf = (version: string) => {
  readKept();
  return runs.filter((run) => samePage(run.version, version));
};
/** The request whose notes are held for the page `version` is of. */
export const editRunOf = (version: string) => runsOf(version).find((run) => run.held) ?? null;
/** How many of the page's notes are held as sent. */
export const heldEdits = (version: string) => {
  const held = runsOf(version).filter((run) => run.held);
  return listed.filter((note) => held.some((run) => run.notes.has(note.id))).length;
};
/** What became of the last request, while `latest` is still the page's latest version. */
export const editOutcomeOf = (latest: string) => outcomes.get(latest) ?? null;

type Conversation = Pick<Transcript, "status" | "items" | "outbox" | "runs">;
const versionsIn = (items: readonly TranscriptItem[], page: string) =>
  pageFiles(items)
    .map((file) => file.artifactId!)
    .filter((version) => samePage(version, page));

/**
 * Holds every note listed on the page as sent from `version`. Null when there are none, or others
 * are held already.
 */
export function startEditRun(
  version: string,
  { items }: Pick<Conversation, "items">,
): EditRun | null {
  const notes = new Set(editsOf(version).map((note) => note.id));
  if (notes.size === 0 || editRunOf(version)) return null;
  const versions = versionsIn(items, version);
  const run: EditRun = {
    version,
    notes,
    sendId: newSendId(),
    messageId: null,
    held: true,
    before: new Set(versions),
    seen: false,
  };
  runs = [...runs, run];
  outcomes.delete(versions.at(-1) ?? version);
  tell();
  return run;
}

/**
 * What the send said: null when it didn't go, its message's id, or a null id when no answer came.
 * Sent again, a note is this request's: an earlier one that turns out to have arrived leaves it.
 * One taken back before its send answered takes no note from a later one, and holds none.
 */
export function settleEditRun(run: EditRun, sent: { messageId: string | null } | null) {
  if (!runs.includes(run)) return;
  if (sent === null) return endEditRun(run);
  for (const earlier of runs.slice(0, runs.indexOf(run)))
    for (const note of run.notes) earlier.notes.delete(note);
  runs = runs.filter((other) => other === run || other.notes.size > 0);
  if (run.messageId === null) {
    run.messageId = sent.messageId;
    if (sent.messageId === null) run.held = false;
  }
  tell();
}

/** The request is over: its notes are listed again, unless it was applied. */
export function endEditRun(run: EditRun, outcome?: { kind: EditOutcome["kind"]; latest: string }) {
  if (!runs.includes(run)) return;
  // A note on its way again in a later request is that one's.
  const later = runs.slice(runs.indexOf(run) + 1);
  runs = runs.filter((each) => each !== run);
  const own = ({ id }: MarkedEdit) =>
    run.notes.has(id) && !later.some((other) => other.notes.has(id));
  const count = listed.filter(own).length;
  if (outcome?.kind === "applied") listed = listed.filter((note) => !own(note));
  if (outcome && count > 0) outcomes.set(outcome.latest, { kind: outcome.kind, count });
  tell();
}

/** Holds a request's notes, or gives them back. One whose notes the person has removed holds none. */
function hold(run: EditRun, wanted: boolean) {
  const held = wanted && listed.some((note) => run.notes.has(note.id));
  if (run.held === held) return;
  run.held = held;
  tell();
}

/**
 * Follows the page's requests in the conversation's record, `shown` the version drawn. `reopened`:
 * the conversation was opened again since they were sent.
 */
export function followEditRuns(shown: string, conversation: Conversation, reopened = false) {
  if (conversation.status !== "ready") return;
  for (const run of runsOf(shown)) follow(run, shown, conversation, reopened);
}

/**
 * One request, known by its ids and never by its words. It is applied once a page that answers it,
 * or a revision of that page, has started: a page from a turn its own message began or joined,
 * never a version made for anything else, and a revision by what it revises, never by where it
 * came. The page's last version has to hold its edits too: an earlier one drawn because the last
 * can't be read takes nothing the last hasn't. Its turn ending with no page that starts gives its
 * notes back. So does its turn ending when the version drawn next doesn't hold its edits, but then
 * it is still followed: an answer whose contents come back applies it. Its message being neither
 * waiting nor in the record gives them back as well: taken back before the bot had it, or, in a
 * long conversation opened much later, further back than what is loaded. That one is followed too:
 * its message may have reached the bot after all, or load later.
 */
function follow(run: EditRun, shown: string, conversation: Conversation, reopened: boolean) {
  const { items, outbox } = conversation;
  const versions = versionsIn(items, shown);
  const names = (id: string, key: string | undefined) => id === run.messageId || key === run.sendId;
  const row = outbox.find((each) => each.id === run.sendId || names(each.id, each.idempotencyKey));
  const at = items.findIndex((item) => item.role === "user" && names(item.id, item.idempotencyKey));
  const asked = items[at];
  if (row || asked) run.seen = true;
  if (row?.unanswered) return hold(run, false);
  if (row || asked?.steerWaiting) {
    // The bot hasn't been given it: no page so far answers it.
    for (const version of versions) run.before.add(version);
    return hold(run, true);
  }
  if (!asked) {
    if (run.seen || (reopened && run.messageId !== null)) hold(run, false);
    return;
  }
  run.messageId = asked.id;

  const after = items.slice(at + 1);
  // The turns that answer it: its own, or the one it joined, which had begun by then.
  const joined = asked.steered ? after.find((item) => item.runId)?.runId : undefined;
  const turns = conversation.runs.filter((turn) =>
    asked.steered
      ? turn.id === joined && !((turn.startedAt ?? 0) > (asked.timestamp ?? Infinity))
      : turn.anchorItemId === asked.id,
  );
  const made = versionsIn(
    after.filter(({ runId }) => turns.some((turn) => turn.id === runId)),
    shown,
  ).filter((version) => !run.before.has(version));
  // One past its time to start may still start.
  const answers = made.filter((version) => !failed.has(version) || late.has(version));
  const holds = (version: string | undefined) =>
    version !== undefined && answers.some((answer) => follows(version, answer));
  const latest = versions.at(-1) ?? shown;
  // The page's last version, and the one drawn when that one's contents are gone, as
  // `InteractivePage` draws them: the last offered, and the last of those there is to read.
  const offered = offeredVersions(versions);
  const last = offered.at(-1);
  const next = offered.filter((version) => !gone.has(version)).at(-1);
  if (versionStarted(shown) && holds(shown) && holds(last))
    return endEditRun(run, { kind: "applied", latest });
  const over = turns.length
    ? !turns.some((turn) => isActive(turn.state))
    : activeRun(conversation as Transcript) === undefined;
  if (over && answers.length === 0)
    return endEditRun(run, made.length > 0 ? undefined : { kind: "no-page", latest });
  if (over && !(holds(last) && holds(next))) return hold(run, false);
  hold(run, true);
}

/**
 * Versions that started, versions that stopped before they started or haven't in their time, of
 * those the ones that may still start, and versions whose contents were gone when last read, here,
 * in this window.
 */
const started = new Set<string>();
const failed = new Set<string>();
const late = new Set<string>();
const gone = new Set<string>();
const MAX_VERSIONS = 256;
const add = (set: Set<string>, version: string) => {
  set.add(version);
  if (set.size > MAX_VERSIONS) set.delete(set.values().next().value!);
};
export const versionStarted = (version: string) => started.has(version);
export const versionFailed = (version: string) => failed.has(version);
export const versionLate = (version: string) => late.has(version);
export const versionGone = (version: string) => gone.has(version);
export function startVersion(version: string) {
  if (started.has(version)) return;
  add(started, version);
  if (late.delete(version)) failed.delete(version);
  tell();
}
/**
 * A revision that stopped before it started: never drawn again in this window. One only past its
 * time to start (`mayStart`) goes on starting out of sight, and is drawn if it starts after all.
 * One that started here before stays, and its frame offers to try again.
 */
export function failVersion(version: string, mayStart = false) {
  if (started.has(version)) return;
  if (mayStart) add(late, version);
  else late.delete(version);
  add(failed, version);
  tell();
}
/**
 * A version only past its time to start is tried again: drawn as before. One that stopped stays
 * failed. The iPhone, which stops a late version, tries it again when its page is drawn anew.
 */
export function retryVersion(version: string) {
  if (!late.delete(version)) return;
  failed.delete(version);
  tell();
}
/**
 * The versions of a page that can be drawn, oldest first, as `InteractivePage` offers them: those
 * that haven't failed. Once the latest has, none after the last that started: the version that
 * worked comes back, not one that was still starting.
 */
export function offeredVersions(versions: readonly string[]): string[] {
  const offered = versions.filter((version) => !failed.has(version));
  const worked = offered.findLastIndex((version) => started.has(version));
  return failed.has(versions.at(-1) ?? "") && worked >= 0 ? offered.slice(0, worked + 1) : offered;
}
/**
 * What a read of a version found: its contents gone, so a request it answers waits no more, or
 * there, also after they were gone. A read that only failed this time says neither.
 */
export function goneVersion(version: string, isGone = true) {
  if (gone.has(version) === isGone) return;
  if (isGone) add(gone, version);
  else gone.delete(version);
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
