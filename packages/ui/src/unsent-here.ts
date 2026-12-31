// What a restart would lose: passages chosen with "Ask about this" and files added to a composer
// that the disk doesn't have live only in this window's memory, as do a dictation under way or a
// recording that waits for its words, and words typed in a field that keeps them nowhere
// (`followTyped`), such as a key. Words kept for the next start, a message's draft's among them
// (kept-drafts.ts), are lost by none, so they aren't counted, but for those the browser's storage
// didn't take. Files on the disk aren't lost either, but hold back an update that installs by
// itself, as all added files do.

import { useSyncExternalStore } from "react";
import { randomId, RECORDING_DRAFT } from "@clawtrate/core";
import { atRisk, onEntryCopy } from "./apps/entry-copy.ts";
import { isPageDraft } from "./bots/page-drafts.ts";
import { onUnkept, unkeptDrafts } from "./kept-drafts.ts";
import { heldQuoteCount, onQuotes, quotePlaces } from "./quotes.ts";
import { followTyped } from "./typed-words.ts";

/** Files waiting in each shown composer, by its draft's key. */
const files = new Map<string, number>();
/** Files a restart loses, by draft and chip. A chip key can contain a name. Only the mark leaves this window. */
const onlyHere = new Map<string, Map<string, string>>();
/** The forms holding words on a step that isn't drawn, and since when. */
const words = new Map<string, number>();
/** Those of them that the disk has too, as a routine's. */
const onDisk = new Set<string>();
const HOUR_MS = 60 * 60_000;
const pages = new Map<symbol, { at: number; mark: string }>();
/** The draft a recording waits for. A live dictation can be in a different chat. */
let recording: string | null = null;
let dictating = false;
const listeners = new Set<() => void>();
const tellAll = () => {
  for (const listener of [...listeners]) listener();
};

// Entries refused before they could wait have no disk copy. Count them once per app,
// however many places show its form.
const refused = new Map<string, number>();
export function holdRefused(app: string, count: number) {
  if ((refused.get(app) ?? 0) === count) return;
  if (count) refused.set(app, count);
  else refused.delete(app);
  tellAll();
}

/**
 * A composer's files not yet sent, and the chip keys of those a restart loses.
 * An update that installs by itself waits for all of them.
 */
export function holdFiles(key: string, count: number, lost: readonly string[] = []): void {
  const before = onlyHere.get(key);
  if (
    (files.get(key) ?? 0) === count &&
    (before?.size ?? 0) === lost.length &&
    lost.every((id) => before?.has(id))
  )
    return;
  if (count) files.set(key, count);
  else files.delete(key);
  if (lost.length)
    onlyHere.set(key, new Map(lost.map((id) => [id, before?.get(id) ?? randomId()])));
  else onlyHere.delete(key);
  tellAll();
}

/** Move the existing marks before the box clears. A disk reply while Send was
 * waiting for links may already have removed a mark. */
export function takeFileMarks(
  key: string,
  upload: string,
  taken: readonly { key: string; info: { id: string } | null }[],
): string[] {
  const marks = onlyHere.get(key);
  if (!marks) return [];
  const moving = new Map<string, string>();
  for (const file of taken) {
    const mark = marks.get(file.key);
    if (!mark || !file.info) continue;
    moving.set(file.info.id, mark);
    marks.delete(file.key);
  }
  if (moving.size) {
    onlyHere.set(upload, moving);
    files.set(upload, moving.size);
  }
  return [...moving.keys()];
}

/**
 * A shown form's words that no field on screen has; false once they are gone. Nothing keeps them,
 * unless the disk has them as they are now (`stored`).
 */
export function holdWords(key: string, holds: boolean, stored = false): void {
  if (words.has(key) === holds && onDisk.has(key) === stored) return;
  if (!holds) words.delete(key);
  else if (!words.has(key)) words.set(key, Date.now());
  if (stored) onDisk.add(key);
  else onDisk.delete(key);
  tellAll();
}

/** The messages on their way that the browser's storage didn't take, by id, each with its draft. */
const sends = new Map<string, string>();
/** The message `id` of the draft `key` is lost by a restart; null once it is kept, or over. */
export function holdSend(id: string, key: string | null): void {
  if ((sends.get(id) ?? null) === key) return;
  if (key === null) sends.delete(id);
  else sends.set(id, key);
  tellAll();
}

/** One frame, even when two show the same page. Main waits 24 hours from the reported hour.
 * Bound that wait to 72 hours from the first uncleared edit, even for a noisy frame. */
export function pageEditsHere() {
  const key = Symbol();
  let first: number | null = null;
  return (edited: boolean) => {
    if (edited) {
      const now = Date.now();
      first ??= now;
      const at = Math.min(now, first + 48 * HOUR_MS);
      // Two edits can arrive at the same time, or after the idle deadline stopped moving.
      pages.set(key, { at, mark: randomId() });
    } else {
      first = null;
      if (!pages.delete(key)) return;
    }
    tellAll();
  };
}

/** A recording that waits, on screen or elsewhere, and whether dictation is under way. */
export function holdRecording(key: string | null, live = false): void {
  if (recording === key && dictating === live) return;
  recording = key;
  dictating = live;
  tellAll();
}

/** The engines whose chats are listed here; null while one hasn't said which it is. */
let listed: ReadonlySet<string> | null = null;
/** The draft keys of tasks deleted here, each with its bot where the bot went too. */
const deleted = new Map<string, string | null>();
const engineKey = (engineId: string, taskKey: string) => `engine:${engineId}|${taskKey}`;

/** Tells which engines' chats are listed here (`listed`). */
export function listEngines(ids: readonly (string | null | undefined)[]): void {
  const known = ids.filter((id) => typeof id === "string");
  listed = known.length === ids.length ? new Set(known) : null;
  tellAll();
}

/** The task was deleted here: what still waits for it can't be sent or taken back any more. */
export function taskDeleted(
  engineId: string | null,
  taskKey: string,
  botId: string | null = null,
): void {
  if (engineId === null) return;
  deleted.set(engineKey(engineId, taskKey), botId);
  tellAll();
}

/** Undo brought a deleted bot back, and its tasks with it. */
export function botRestored(engineId: string | null, botId: string): void {
  for (const [key, its] of deleted)
    if (its === botId && key.startsWith(engineKey(engineId ?? "", ""))) deleted.delete(key);
  tellAll();
}

/** The tasks each engine listed in this window's time. */
const seen = new Map<string, Set<string>>();
/** The draft keys of tasks deleted elsewhere. */
const gone = new Set<string>();
const under = (key: string, task: string) =>
  `${key.replace(/^kept\//, "")}|`.startsWith(`${task}|`);

/**
 * The tasks `keys` are listed on the engine now, `whole` when that is all it has. Answers those it
 * listed before and doesn't any more, which something here still waits for, but those already
 * known as gone.
 */
export function tasksListed(engineId: string, keys: readonly string[], whole: boolean): string[] {
  const before = seen.get(engineId) ?? new Set<string>();
  seen.set(engineId, before);
  let back = false;
  for (const key of keys) {
    before.add(key);
    back = gone.delete(engineKey(engineId, key)) || back;
  }
  if (back) tellAll();
  if (!whole) return [];
  const now = new Set(keys);
  const waiting = [
    ...files.keys(),
    ...unkeptDrafts().keys(),
    ...(recording !== null ? [recording] : []),
    ...quotePlaces().map(({ gatewayId, taskKey }) => engineKey(gatewayId, taskKey)),
  ];
  return [...before].filter(
    (key) =>
      !now.has(key) &&
      !gone.has(engineKey(engineId, key)) &&
      waiting.some((each) => under(each, engineKey(engineId, key))),
  );
}

/** Those tasks were deleted, by another device or with their bot, until they are listed again. */
export function tasksGone(engineId: string, keys: readonly string[]): void {
  for (const key of keys) gone.add(engineKey(engineId, key));
  if (keys.length > 0) tellAll();
}

/** Whether the chat of a draft was deleted, here or elsewhere. */
export const isDeleted = (key: string): boolean =>
  [...deleted.keys(), ...gone].some((task) => under(key, task));

/** Whether the person can still open the chat of a draft: only then does it hold anything back. */
export const reachable = (key: string): boolean => {
  const engineId = /^(?:kept\/)?engine:([^|]*)\|/.exec(key)?.[1];
  if (isDeleted(key)) return false;
  return engineId === undefined || listed === null || listed.has(engineId);
};

/** Has `look` run after each change here: a chat may be there again (`reachable`). */
export const onReachable = (look: () => void): void => void listeners.add(look);

const waitingKey = () => (recording !== null && reachable(recording) ? recording : null);
const holdsAny = () =>
  dictating ||
  waitingKey() !== null ||
  [...files.keys()].some(reachable) ||
  quotePlaces().some(({ gatewayId, taskKey }) => reachable(engineKey(gatewayId, taskKey)));

function subscribe(listener: () => void) {
  listeners.add(listener);
  const stops = [onQuotes(listener), onUnkept(listener), onEntryCopy(listener)];
  return () => {
    listeners.delete(listener);
    for (const stop of stops) stop();
  };
}

/** A missing list or a bot that can be restored doesn't establish that a task was deleted. */
const waiting = (): "gone" | "elsewhere" | null =>
  recording !== null ? (gone.has(recording) ? "gone" : "elsewhere") : null;
export function useWaitingRecording() {
  return useSyncExternalStore(subscribe, waiting, waiting);
}

const lostFiles = () =>
  [...onlyHere].flatMap(([key, marks]) => (reachable(key) ? [...marks.values()] : []));
const read = () => `${lostFiles().length}|${heldQuoteCount()}|${pages.size}`;

/** What a restart would discard, drawn again as it changes. */
export function useUnsentHere() {
  const [count, passages, edited] = useSyncExternalStore(subscribe, read, read)
    .split("|")
    .map(Number);
  const waiting = useSyncExternalStore(subscribe, waitingKey, waitingKey);
  return { files: count!, passages: passages!, pages: edited!, recording: waiting };
}

/** Of `words`: a sheet's, until they are saved or discarded, and a bot's instructions with no room. */
const hasPlace = (key: string) =>
  /^(?:sheet |suggested-bot$|engine:)/.test(key) && !onDisk.has(key);

/**
 * The drafts this window alone holds, and since when: `Infinity` for one with no room to be kept, as
 * is a text on a page of Settings that is too long (`NOT_KEPT`). No secret is ever typed there.
 */
const unkeptHere = () =>
  [...unkeptDrafts()].map(([key, at]) => [key, isPageDraft(key) ? Infinity : at] as const);

/**
 * What a quit loses: words and passages that only this window keeps, and the draft key of a
 * waiting recording. A secret answer, never kept on purpose, isn't among them.
 */
const lostHere = (): string[] => {
  const drafts = unkeptHere().flatMap(([key, at]) => (at === Infinity ? [key] : []));
  const passages = quotePlaces().map(({ gatewayId, taskKey }) => engineKey(gatewayId, taskKey));
  const lost = [
    ...new Set([...drafts, ...passages, ...sends.values(), ...[...words.keys()].filter(hasPlace)]),
  ].filter(reachable);
  const key = waitingKey();
  if (key !== null) lost.push(RECORDING_DRAFT + key);
  return lost;
};

/**
 * Tells what a restart would lose now, then each change: `true` while files, passages, a recording
 * or words the browser's storage didn't take wait to be sent; else the hour words were last typed
 * in a field of the page `doc` that keeps them nowhere, in epoch ms; else false. With it, the keys
 * of the words that couldn't be kept (`lostHere`) and counts of unsaved entries, edited pages
 * and attachments with no copy for next time.
 */
export function followUnsent(
  tell: (
    unsent: boolean | number,
    lost: readonly string[],
    entries: number,
    edits: { pages: number; files: number; marks: string[] },
  ) => void,
  doc: Document | undefined = globalThis.document,
): () => void {
  let told: boolean | number | undefined;
  let toldLost = "";
  let toldEntries = 0;
  let toldMarks = "";
  const typed = doc && followTyped(doc, () => look());
  const look = () => {
    const unkept = unkeptHere().flatMap(([key, at]) => (reachable(key) ? [at] : []));
    const edited = [...pages.values()];
    const since = Math.max(
      typed?.since() ?? 0,
      ...words.values(),
      ...edited.map(({ at }) => at),
      ...unkept,
    );
    const lost = lostHere();
    const entries = atRisk() + [...refused.values()].reduce((sum, count) => sum + count, 0);
    const unsent =
      entries > 0 || holdsAny() || since === Infinity || (since > 0 && since - (since % HOUR_MS));
    const files = lostFiles();
    const marks = [...edited.map(({ mark }) => mark), ...files];
    const current = marks.join();
    if (
      unsent === told &&
      toldLost === lost.join("\n") &&
      toldEntries === entries &&
      toldMarks === current
    )
      return;
    toldLost = lost.join("\n");
    toldEntries = entries;
    toldMarks = current;
    tell((told = unsent), lost, entries, { pages: edited.length, files: files.length, marks });
  };
  look();
  const stop = subscribe(look);
  return () => {
    stop();
    typed?.stop();
  };
}
