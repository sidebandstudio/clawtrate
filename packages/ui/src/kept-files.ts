// A draft's files while its composer is away (Settings, Routines, another task, a reconnect), and
// only for a draft keyed by a known engine's id. A gateway's draft, one keyed by an address alone
// and one with no scope let their files go as the composer leaves, as before.
//
// A file added here is held by the host, and in the desktop app written to this device's disk too
// (#6134): never by this page, which knows its id. One the engine keeps with the draft (a message
// taken back or refused, #4791) needs only the engine's id. Of both, the id and what the file is
// are kept in the browser's storage beside the draft's words, and outlive the window. A file that
// the disk doesn't have goes with it, but one that could not be read leaves what it was (#6648), so
// it is chosen again or removed in its place. The names of all, in the order the box shows them, are
// kept as well: Remove at a place takes off the same file after a restart.

import {
  ATTACHMENT_TTL_MS,
  attachmentInfoOf,
  MAX_PENDING_ATTACHMENTS,
  MAX_SWEPT_ATTACHMENTS,
  type AttachmentInfo,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { onDropped, storage, unkeptDrafts } from "./kept-drafts.ts";
import {
  ENGINE_FILES,
  filesIn,
  hasRead,
  HELD,
  kept,
  storedAt,
  UNREAD,
  valuesAt,
  type Attached,
  type StoredFile,
} from "./kept-file-lists.ts";
import { isKeptSend, savedUpload, type KeptSendFile } from "./kept-sends.ts";
import { unnamed, type SavedFile } from "./private-files.ts";
import { holdFiles, reachable } from "./unsent-here.ts";

export { restoredReading, type Attached } from "./kept-file-lists.ts";

/** A file given back to a draft, held where `info` names it. */
export const attachedAs = ({ besideSecret, ...info }: SavedFile): Attached => ({
  key: info.id,
  name: info.fileName,
  bytes: info.sizeBytes,
  mimeType: info.mimeType,
  file: null,
  info,
  error: null,
  preview: null,
  drawing: null,
  picture: null,
  ...(besideSecret && { besideSecret }),
});

/** What the browser keeps of a file: as the engine or the host holds it, or as one never read was. */
function entryOf(file: Attached): AttachmentInfo | null {
  if (file.recalled && file.besideSecret)
    return unnamed({
      id: file.key,
      fileName: "",
      mimeType: "application/octet-stream",
      sizeBytes: 0,
    });
  if (!file.unreadable && !file.recalled && (file.info || !file.reading)) return file.info;
  try {
    return attachmentInfoOf({
      ...{ id: file.key, fileName: file.name },
      ...{ mimeType: file.mimeType, sizeBytes: file.bytes },
    });
  } catch {
    // A name no list may hold: with it there, none of the others would be read back.
    return null;
  }
}
/** A sent file still to be added again, or a file that could not be read. */
const staysUnread = (file: Attached) =>
  (!!file.recalled || (file.unreadable === true && !file.besideSecret)) && entryOf(file) !== null;
/** A file that lives in this window alone: a restart loses it. */
export const isOnlyHere = (file: Attached) =>
  !file.onEngine && (file.unkept !== undefined || (!file.onDisk && !staysUnread(file)));
/** One that waits on this device, and is still there. */
export const isHere = (file: Attached) => !file.onEngine && !file.missing;
/** Still being read or written: the host hasn't confirmed a local copy for the next start. */
export const savingFile = (file: Attached, from: Pick<ClawtrateBridge, "info"> | null) =>
  from?.info.kind === "desktop" &&
  isHere(file) &&
  !file.onDisk &&
  !file.besideSecret &&
  !file.unkept;
/** Tells what a restart holds back for, and loses, of a draft's files (`holdFiles`). */
export const holdFilesOf = (key: string, files: readonly Attached[]) => {
  const here = files.filter(isHere);
  holdFiles(
    key,
    here.length,
    here.filter(isOnlyHere).map((file) => file.key),
  );
};
/** The ids of those the host holds for this window. */
export const heldIds = (files: readonly Attached[]): string[] =>
  files.flatMap((file) => (file.info && isHere(file) ? [file.info.id] : []));
/** The ids of a kept message's files that the host holds. */
export const heldOf = (files: readonly KeptSendFile[]): string[] =>
  files.flatMap(({ held }) => (held ? [held.id] : []));

// Across all drafts in this window, keep at most the engine host's 128 MiB for
// opening pictures. Count a File once while drawing it, and allow two bytes
// per character for the thumbnail and reduced copy. The upload is separate.
const PREVIEW_BYTES = 128 * 1024 * 1024;

const previewBytes = (file: Attached) =>
  ((file.drawing ?? file.picture)?.size ?? 0) +
  2 * ((file.preview?.length ?? 0) + (file.opened?.length ?? 0));

export function limitPreviews(
  scope: string | null | undefined,
  taskKey: string,
  files: readonly Attached[],
): Attached[] {
  const key = `${scope ?? ""}|${taskKey}`;
  let room = PREVIEW_BYTES;
  for (const [other, draft] of kept) {
    if (other !== key) for (const file of draft) room -= previewBytes(file);
  }
  return files.map((file) => {
    const bytes = previewBytes(file);
    if (bytes > room) return { ...file, preview: null, opened: null, drawing: null, picture: null };
    room -= bytes;
    return file;
  });
}

/** Whether a draft scope keeps its files while the composer is away: `engine:<id>` only. */
export const keepsFilesAway = (scope: string | null | undefined): boolean =>
  typeof scope === "string" && scope.startsWith("engine:") && scope.length > "engine:".length;

export const isHeldFileList = (name: string): boolean => name.startsWith(HELD);
export const isUnreadFileList = (name: string): boolean => name.startsWith(UNREAD);
/** The ids of all of them, as the box shows them. */
const ORDER = "clawtrate.draft-file-order.";
export const isFileOrder = (name: string): boolean => name.startsWith(ORDER);
// Named before each try to write it, also after one that failed. The app can end between
// the write and its answer. Only the answer counts as proof that the file is safe.
const namedHere = (file: Attached) =>
  isHere(file) &&
  !file.besideSecret &&
  (file.onDisk === true || file.wasNamed === true || (hasDisk() && file.info !== null));
const LASTING: readonly {
  start: string;
  lasts(file: Attached): boolean;
  as: Partial<Attached>;
}[] = [
  {
    start: ENGINE_FILES,
    lasts: (file) => file.onEngine === true,
    as: { onEngine: true },
  },
  { start: HELD, lasts: namedHere, as: { onDisk: true } },
  {
    start: UNREAD,
    // Even when the bytes can't follow the question, keep its own missing file in the box.
    lasts: (file) =>
      staysUnread(file) ||
      (!!file.reading && !file.besideSecret && !file.onEngine && !namedHere(file)),
    as: { info: null, unreadable: true },
  },
];

/** The ids in the order `value`. */
function orderIn(value: string | null | undefined): string[] {
  try {
    const ids: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}
/** What the browser keeps of a draft's files, read all at one time: a list for each `LASTING`. */
type Saved = { lists: StoredFile[][]; files: StoredFile[]; order: string[]; asks: boolean };
/** The same of the draft `key`; null where any part can't be read, which says nothing of the rest. */
function savedAt(key: string): Saved | null {
  const values = valuesAt([...LASTING.map(({ start }) => start + key), ORDER + key]);
  if (!values) return null;
  const lists = LASTING.map((_, at) => filesIn(values[at]));
  const [files, order] = [lists.flat(), orderIn(values[LASTING.length])];
  // Whether a start is to ask of them. Each is in the order before it is in a list, so an order
  // without one of them is an old one that the storage didn't let change. One alone needs no order.
  const least = values[LASTING.length] === ASK ? 0 : 1;
  const asks = files.length > least && files.some(({ id }) => !order.includes(id));
  return { lists, files, order, asks };
}
/** An order that names no file, while the draft has some: a start is to ask of them. */
const ASK = "[]";

const infosOf = (files: readonly Attached[]) => files.flatMap((file) => entryOf(file) ?? []);
/** The same as they are kept: one added beside a secret, which the engine has, without its name. */
const savedOf = (files: readonly Attached[]): StoredFile[] =>
  files.flatMap((file) =>
    infosOf([file]).map((info) => {
      if (file.recalled)
        return {
          ...info,
          recalled: file.recalled,
          ...(file.besideSecret && { besideSecret: true as const }),
        };
      if (file.besideSecret) return { ...unnamed(info), besideSecret: true as const };
      return {
        ...info,
        ...(file.changed !== undefined && { changed: file.changed }),
        ...(file.reading && { reading: file.reading }),
        ...(file.reading && file.missing && { missing: file.missing }),
      };
    }),
  );
const without = <T extends AttachmentInfo>(files: readonly T[], gone: readonly AttachmentInfo[]) =>
  files.filter(({ id }) => !gone.some((each) => each.id === id));

/**
 * What left a draft here while the storage took no shorter list, by the draft's key: a start would
 * have it back, and send it (#8608). It is off here all the same, and each later write tries again.
 */
const stuck = new Map<string, readonly AttachmentInfo[]>();
/**
 * The files of each draft that may have left it before, by id, until the person says that they are
 * the ones to send. True for one the storage still names, which says it with an order that names none
 * (`mark`). False for one that another window took off: nothing here names it for a start again.
 */
const unsure = new Map<string, ReadonlyMap<string, boolean>>();
/** What the person took off a draft that could be neither saved nor marked: it is on it still. */
const refused = new Map<string, readonly AttachmentInfo[]>();
const NONE: readonly AttachmentInfo[] = [];
const stuckReaders = new Set<() => void>();
/** Told as any of these changes. */
export function onStuckFiles(reader: () => void): () => void {
  stuckReaders.add(reader);
  return () => void stuckReaders.delete(reader);
}
const tellStuck = () => {
  for (const tell of [...stuckReaders]) tell();
};
/** The files that left the draft `key`, and that the next start would have back. */
export const stuckFilesOf = (key: string): readonly AttachmentInfo[] => stuck.get(key) ?? NONE;
/** The files of the draft `key` that couldn't be taken off it (`takesOff`), until that is settled. */
export const refusedFilesOf = (key: string): readonly AttachmentInfo[] => refused.get(key) ?? NONE;
function setRefused(key: string, files: readonly AttachmentInfo[]): void {
  if (files.length === refusedFilesOf(key).length) return;
  if (files.length > 0) refused.set(key, files);
  else refused.delete(key);
  tellStuck();
}
/** The person keeps `files` on the draft `key` after all. */
export function keepRefused(key: string, files: readonly AttachmentInfo[]): void {
  setRefused(key, without(refusedFilesOf(key), files));
  setKept(key, kept.get(key) ?? []);
}
const SURE: ReadonlyMap<string, boolean> = new Map();
/** Those files of the draft `key` that may have left it before, by id. */
export const unsureFilesOf = (key: string): ReadonlyMap<string, boolean> => unsure.get(key) ?? SURE;
/** Whether the files of the draft `key` may include one that had left it. */
export const isUnsure = (key: string): boolean => unsure.has(key);
/** Whether the storage is to ask of one of `files`. */
const asksOf = (key: string, files: readonly AttachmentInfo[]): boolean =>
  files.some(({ id }) => unsureFilesOf(key).get(id) === true);
function setUnsure(key: string, ids: ReadonlyMap<string, boolean>): void {
  const was = unsureFilesOf(key);
  if (ids.size === was.size && [...ids].every(([id, named]) => was.get(id) === named)) return;
  if (ids.size > 0) unsure.set(key, ids);
  else unsure.delete(key);
  // Once what called this is through: a box may be being drawn.
  void Promise.resolve().then(tellStuck);
}
function setStuck(key: string, files: readonly AttachmentInfo[]): void {
  if (files.length === 0 && !stuck.has(key)) return;
  if (files.length > 0) stuck.set(key, files);
  else stuck.delete(key);
  tellStuck();
}
/**
 * The person looked: the files of the draft `key` that show here are the ones to send. One that
 * another window put there is asked of once it shows.
 */
export function sureOfFiles(key: string): void {
  const asked = unsureFilesOf(key);
  const lender = lent.get(key);
  if (lender) sureOfFiles(lender);
  if (asked.size === 0) return;
  // One that another window has taken off by now wasn't asked of yet.
  if (catchUp(key)) looked.delete(key);
  else looked.set(key, [...asked.keys()]);
  setUnsure(key, new Map([...unsureFilesOf(key)].filter(([id]) => !asked.has(id))));
  setKept(key, kept.get(key) ?? []);
}
/** Whether the browser says all it keeps of the files of the draft `key`, if this page can read any. */
export const canReadFiles = (key: string): boolean => catchUp(key) !== null || !hasRead;
export const isSavedFile = (key: string, file: Attached): boolean =>
  !!savedAt(key)?.files.some(({ id }) => id === entryOf(file)?.id);
/** By a draft's key, the one its box shows files of that are still kept there, and only there. */
const lent = new Map<string, string>();
/**
 * Keeps `files`, those of both drafts, for `to` with what is asked of them, while they are kept for
 * `from` still. False where the browser didn't take it all.
 */
export function moveFiles(from: string, to: string, files = kept.get(to) ?? []): boolean {
  const saved = savedAt(from);
  lent.delete(to);
  // Ahead of the files: an order kept there gives way to the mark as they are written.
  setUnsure(to, new Map([...unsureFilesOf(to), ...unsureFilesOf(from)]));
  const [gone, still] = [stuckFilesOf(from), refusedFilesOf(from)];
  setStuck(to, [...without(stuckFilesOf(to), gone), ...gone]);
  setRefused(to, [...without(refusedFilesOf(to), still), ...still]);
  setKept(to, files);
  if (!hasRead) return true;
  const now = savedAt(to);
  const named = without(saved?.files ?? [], gone);
  if (!saved || !now || without(named, now.files).length > 0) return false;
  return now.asks || !asksOf(to, now.files);
}
/** The box of `to` shows the files of `from`, and nothing of that is kept for `to`. */
export function lendFiles(from: string, to: string): void {
  lent.set(to, from);
  setKept(to, kept.get(to) ?? []);
}
/** The files of `from` are those of `to` from now on, or once the browser takes them. */
export function settleFiles(from: string, to: string): void {
  // Of files that are at `to` already, that they left `from` says nothing.
  if (lent.has(to)) catchUp(from);
  if (moveFiles(from, to)) setKept(from, []);
  else lendFiles(from, to);
}
const isAsked = (key: string): boolean => valuesAt([ORDER + key])?.[0] === ASK;
/**
 * The order that gave way to what this window asks of the draft `key`: another window's file that it
 * names isn't in question.
 */
const gaveWay = new Map<string, readonly string[]>();
function putAsk(key: string): boolean {
  const order = orderIn(valuesAt([ORDER + key])?.[0]);
  if (order.length > 0) gaveWay.set(key, order);
  return putAs(ORDER + key, ASK);
}
/**
 * Has the next start ask of the `count` files that the draft `key` has kept; false if it wouldn't. A
 * storage that takes no value may still let one go, and two files with no order are asked of too.
 */
const mark = (key: string, count: number): boolean =>
  putAsk(key) || (put(ORDER + key, []) && count > 1);
/**
 * Whether a start is to ask of files that this window doesn't `know`: they haven't shown here, so no
 * answer is theirs.
 */
const hidesMarked = (key: string, saved: Saved, know: readonly AttachmentInfo[]) =>
  saved.asks && without(saved.files, know).some(({ id }) => !gaveWay.get(key)?.includes(id));

/** What the storage named of each draft as this window last read or wrote it, and whether it asked. */
const seen = new Map<string, { ids: readonly string[]; asks: boolean }>();
const remember = (key: string, { files, asks }: Saved): void =>
  void seen.set(key, { ids: files.map(({ id }) => id), asks });
/** The files a person kept while the storage couldn't be read: they aren't held back for it again. */
const looked = new Map<string, readonly string[]>();
/** The files that came from a read that failed in part, until a whole one says what became of them. */
const unchecked = new Map<string, readonly string[]>();
/**
 * What another window did to the files that show here since, ahead of anything this one writes or
 * sends of them: one that was named and isn't any more was taken off there, and where the storage
 * asks and didn't before, it asks of these too (#8608). Its own new files aren't touched. Gives what
 * was read for it. Null, with all as it was, where a part of that can't be read.
 */
function catchUp(key: string): Saved | null {
  const saved = savedAt(key);
  if (!saved) return null;
  const last = seen.get(key);
  const asks = !last?.asks && saved.asks;
  const ids = new Map(unsureFilesOf(key));
  for (const { id } of infosOf(kept.get(key) ?? [])) {
    const isNamedStill = saved.files.some((each) => each.id === id);
    const isNew = unchecked.get(key)?.includes(id) === true;
    const isAskedOf = isNew && saved.asks && !gaveWay.get(key)?.includes(id);
    if (isNamedStill && (asks || isAskedOf)) ids.set(id, true);
    else if (isNamedStill && ids.get(id) === false) ids.delete(id);
    else if (!isNamedStill && (isNew || last?.ids.includes(id))) ids.set(id, false);
  }
  unchecked.delete(key);
  setUnsure(key, ids);
  remember(key, saved);
  return saved;
}
/**
 * Whether the files of the draft `key` wait for the person, as a message is about to take them. Where
 * the storage can't say what became of them, they are asked of as well, once.
 */
export function mayHaveLeft(key: string): boolean {
  const lender = lent.get(key);
  if (lender && mayHaveLeft(lender))
    setUnsure(key, new Map([...unsureFilesOf(key), ...unsureFilesOf(lender)]));
  if (catchUp(key)) looked.delete(key);
  else if (hasRead) {
    const [last, sure] = [seen.get(key)?.ids, looked.get(key)];
    const named = last && [...last, ...(unchecked.get(key) ?? [])];
    const ids = infosOf(kept.get(key) ?? []).map(({ id }) => id);
    const asked = ids.filter((id) => !sure?.includes(id) && (!named || named.includes(id)));
    setUnsure(key, new Map([...asked.map((id) => [id, true] as const), ...unsureFilesOf(key)]));
  }
  return isUnsure(key);
}

/**
 * Writes down that the person takes `file` off the draft `key`, before anything else goes of it. A
 * start then has it off, or asks. False where neither can be written: then it must stay on the
 * draft, or it would be back with nothing said (#8608).
 */
export function takesOff(key: string, file: Attached): boolean {
  const info = entryOf(file);
  if (!info || !keepsFilesAway(key.slice(0, key.indexOf("|")))) return true;
  const names = LASTING.map(({ start }) => start + key);
  const gone = [...without(stuckFilesOf(key), [info]), info];
  const others = without(refusedFilesOf(key), [info]);
  const lender = lent.get(key);
  if (lender && !takesOff(lender, file)) {
    setRefused(key, [...others, info]);
    return false;
  }
  let done = !hasRead;
  const saved = catchUp(key);
  if (saved) {
    const known = [...infosOf(kept.get(key) ?? []), ...gone];
    // What the next start is to ask is no less a question with fewer files.
    const asks = asksOf(key, saved.files) || others.length > 0 || hidesMarked(key, saved, known);
    const rest = without(saved.files, gone);
    if (!saved.files.some(({ id }) => id === info.id)) done = true;
    else {
      if (!asks || rest.length !== 1 || putAsk(key))
        for (const [at, name] of names.entries()) {
          const left = without(saved.lists[at]!, gone);
          if (left.length < saved.lists[at]!.length) put(name, left);
        }
      const after = savedAt(key);
      const listed = after?.files ?? saved.files;
      const back = without(listed, without(listed, gone));
      const isOff = back.length === 0 && !asks;
      done = listed.length === 0 || isOff || mark(key, listed.length);
      if (done && back.length > 0) setStuck(key, back);
      // Nothing is left to ask.
      if (isOff && listed.length > 0 && isAsked(key))
        put(
          ORDER + key,
          listed.map(({ id }) => id),
        );
      const now = savedAt(key);
      if (now) remember(key, now);
    }
  }
  setRefused(key, done ? others : [...others, info]);
  // What was written for it before the refusal is as it was again.
  if (!done) setKept(key, kept.get(key) ?? []);
  return done;
}

/** The files kept for the draft of `taskKey` in `scope`; none outside an engine's scope. */
export function keptFilesOf(scope: string | null | undefined, taskKey: string): Attached[] {
  if (!keepsFilesAway(scope)) return [];
  const key = `${scope}|${taskKey}`;
  const saved = catchUp(key);
  const here = kept.get(key) ?? [];
  const known = [...infosOf(here), ...stuckFilesOf(key)];
  const asks = saved !== null && hidesMarked(key, saved, known);
  const stored = LASTING.flatMap(({ start, as }, at) =>
    without(saved ? saved.lists[at]! : storedAt(start + key), known).map(
      ({ changed, recalled, reading, missing, ...info }) => ({
        ...attachedAs(info),
        ...(changed !== undefined && { changed }),
        ...(reading && { reading }),
        ...(start === UNREAD && recalled
          ? { recalled, info: null, missing: "sent" as const }
          : reading && start === UNREAD
            ? { missing: missing ?? ("gone" as const) }
            : as),
        ...(missing && { missing }),
      }),
    ),
  );
  if (stored.length === 0) return [...here];
  // Known here from now on, so a change this window makes (taken off, sent, moved) counts for them.
  const order = saved?.order ?? orderIn(valuesAt([ORDER + key])?.[0]);
  const found = infosOf(stored);
  if (!saved) unchecked.set(key, [...(unchecked.get(key) ?? []), ...found.map(({ id }) => id)]);
  if (asks)
    setUnsure(key, new Map([...unsureFilesOf(key), ...found.map(({ id }) => [id, true] as const)]));
  // Once what called this is through: a box is being drawn with them. One open already shows them
  // too, or its next change would take them off unseen. One that has gone meanwhile stays gone.
  void Promise.resolve().then(() => {
    const isIn = (all: readonly AttachmentInfo[], file: Attached) =>
      infosOf([file]).some(({ id }) => all.some((each) => each.id === id));
    const left = (kept.get(key) ?? []).filter((file) => isIn(found, file));
    if (left.length === 0) return;
    for (const tell of [...readers])
      tell(key, (files) => [...files, ...left.filter((file) => !isIn(infosOf(files), file))]);
  });
  // One from before the order was kept has no place there: it stays where it was, after the rest.
  const placeOf = (file: Attached) => order.indexOf(entryOf(file)?.id ?? "") + 1 || Infinity;
  const files = [...stored, ...here].toSorted((a, b) =>
    placeOf(a) === placeOf(b) ? 0 : placeOf(a) - placeOf(b),
  );
  kept.set(key, files);
  askSoon();
  return files;
}

/** Keeps `files` for the draft of `taskKey` in `scope`, or lets them go when none are left. */
export function keepFiles(
  scope: string | null | undefined,
  taskKey: string,
  files: readonly Attached[],
): void {
  setKept(
    `${scope ?? ""}|${taskKey}`,
    keepsFilesAway(scope) ? limitPreviews(scope, taskKey, files) : [],
  );
}
/** Writes a list the browser keeps, where it changed; none when it is empty. False if it couldn't. */
const put = (name: string, list: readonly unknown[]): boolean =>
  putAs(name, list.length > 0 ? JSON.stringify(list) : null);
function putAs(name: string, now: string | null): boolean {
  try {
    if (localStorage.getItem(name) === now) return true;
    if (now === null) localStorage.removeItem(name);
    else localStorage.setItem(name, now);
    return true;
  } catch {
    // Storage may be unavailable; the draft still lives for this page.
    return false;
  }
}
/**
 * The order kept so far with `mine` in this window's order, in the places those had, and the new
 * ones after. The others the lists name (`listed`), another window's or just taken off, stay put.
 */
function inPlace(order: readonly string[], listed: readonly string[], mine: readonly string[]) {
  const before = [...new Set([...order.filter((id) => listed.includes(id)), ...listed])];
  const next = [...mine];
  const placed = before.map((id) => (mine.includes(id) ? next.shift()! : id));
  return [...placed, ...next];
}
function setKept(key: string, files: readonly Attached[]): void {
  const saved = catchUp(key);
  const were = kept.get(key) ?? [];
  if (files.length > 0) kept.set(key, files);
  else kept.delete(key);
  const had = [...infosOf(were), ...stuckFilesOf(key)];
  const off = without(had, infosOf(files));
  const ids = infosOf(files).map(({ id }) => id);
  setRefused(
    key,
    refusedFilesOf(key).filter(({ id }) => ids.includes(id)),
  );
  // It ends with the last file it is about, and with no other: a list that is empty, or that can't
  // be read, is no answer.
  setUnsure(key, new Map([...unsureFilesOf(key)].filter(([id]) => ids.includes(id))));
  if (!saved && hasRead) {
    // Nothing is known of what is kept there, so nothing is written over it. A later write has it.
    const named = seen.get(key)?.ids ?? [];
    setStuck(
      key,
      off.filter(({ id }) => named.includes(id)),
    );
    markUnread(key, files);
    storeFiles();
    return;
  }
  // What another window took off stays off there, unless the person keeps it.
  const lender = lent.get(key);
  const theirs = infosOf(lender ? (kept.get(lender) ?? []) : []);
  // One taken off or sent here goes from where it is still kept too.
  if (lender && without(theirs, infosOf(files)).length > 0)
    changeKept(lender, (all) =>
      all.filter((file) => infosOf([file]).some((i) => ids.includes(i.id))),
    );
  const isOwn = (info: AttachmentInfo) =>
    unsureFilesOf(key).get(info.id) !== false && without([info], theirs).length > 0;
  const own = files.filter((file) => infosOf([file]).every(isOwn));
  const lists = LASTING.map(({ start, lasts }, at) => {
    const now = savedOf(own.filter(lasts));
    const was = saved?.lists[at] ?? [];
    // Only this window's own change: a file another window put in the same draft stays there.
    return { name: start + key, was, now: [...without(without(was, had), now), ...now] };
  });
  // A draft can get a file before a box has read it, and another window can add one: the mark stays.
  const listed = lists.flatMap(({ was }) => was);
  const hides = saved !== null && hidesMarked(key, saved, had);
  const last = infosOf(own.filter((file) => LASTING.some(({ lasts }) => lasts(file))));
  const order = inPlace(
    saved?.order ?? [],
    listed.map(({ id }) => id),
    last.map(({ id }) => id),
  );
  const waits = stuck.has(key);
  const asksWith = (named: readonly AttachmentInfo[]) =>
    hides || refused.has(key) || asksOf(key, named);
  const asks = asksWith([...listed, ...last]);
  const isAny = lists.some(({ now }) => now.length > 0);
  // Ahead of the lists: where the app ends in between, each file named by then has its place, or is
  // asked of.
  const asked = isAny && asks && putAsk(key);
  if (isAny && asks && !asked) put(ORDER + key, []);
  if (order.length > 1 && !waits && !asks) put(ORDER + key, order);
  const back: AttachmentInfo[] = [];
  // Of one file alone a start asks only where the storage took that.
  const holds = asks && !asked && lists.reduce((count, { now }) => count + now.length, 0) === 1;
  for (const { name, was, now } of lists) {
    const others = holds ? without(was, now) : [];
    if (others.length > 0) {
      put(name, [...others, ...now]);
      back.push(...without(others, without(others, off)));
      continue;
    }
    if (was.length + now.length === 0 || put(name, now)) continue;
    // A full storage has no room for one added since, but takes a shorter list. One taken off here
    // must not be back at the next start (#8608); every other keeps its name.
    const left = without(was, off);
    if (left.length < was.length && !put(name, left)) back.push(...without(was, left));
  }
  setStuck(key, back);
  // Where it can't be read again, what was there and what was to be is what may be there.
  const after = savedAt(key)?.files ?? [...listed, ...last];
  const count = after.length;
  if (count > 0 && (asksWith(after) || back.length > 0)) mark(key, count);
  else if (count === 0) put(ORDER + key, []);
  // Settled: it is an order again, or none where that isn't taken.
  else if (waits || isAsked(key))
    if (!put(ORDER + key, order.length > 1 ? order : [])) put(ORDER + key, []);
  if (!asksWith(after) && back.length === 0) gaveWay.delete(key);
  const now = savedAt(key);
  if (now) remember(key, now);
  markUnread(key, files);
  storeFiles();
  // One that is new here may have come back with its message: whether it is there still.
  if (without(infosOf(files.filter(isHere)), infosOf(were)).length > 0) askSoon();
}

/** Marks those that could not be read by whether the browser took what they were just now. */
function markUnread(key: string, files: readonly Attached[]): void {
  const named = storedAt(UNREAD + key).map(({ id }) => id);
  const isWrong = (file: Attached) =>
    staysUnread(file) && named.includes(file.key) === (file.unkept !== undefined);
  if (!files.some(isWrong)) return;
  // Once what called this is through: a box is being drawn with them.
  void Promise.resolve().then(() =>
    changeKept(key, (all) =>
      all.map((file) =>
        isWrong(file) ? { ...file, unkept: file.unkept ? undefined : "other" } : file,
      ),
    ),
  );
}

/** Writes what the browser keeps of the draft `key`'s files once more, as it has room again. */
export const storeFilesAgain = (key: string): void => setKept(key, kept.get(key) ?? []);

type Change = (files: Attached[]) => Attached[];
const readers = new Set<(key: string, change: Change) => void>();
/** Tells a composer what happened to its draft's files while they waited, by the draft's key. */
export function onFilesChanged(reader: (key: string, change: Change) => void): () => void {
  readers.add(reader);
  return () => void readers.delete(reader);
}
/** Changes the files kept for the draft `key`, drawn or not. */
export function changeKept(key: string, change: Change): void {
  const files = change([...(kept.get(key) ?? [])]);
  setKept(key, files);
  holdFilesOf(key, files);
  for (const tell of [...readers]) tell(key, change);
}
/** Marks those of these ids, wherever they wait by now. */
function markKept(
  ids: readonly string[],
  mark: Pick<Attached, "missing" | "onDisk" | "unkept">,
): void {
  const fields = Object.keys(mark) as (keyof typeof mark)[];
  const isOne = (file: Attached) =>
    heldIds([file]).some((id) => ids.includes(id)) &&
    fields.some((field) => file[field] !== mark[field]);
  for (const [key, files] of [...kept])
    if (files.some(isOne))
      changeKept(key, (all) => all.map((file) => (isOne(file) ? { ...file, ...mark } : file)));
}

type Host = Pick<ClawtrateBridge, "invoke" | "send" | "info">;
let host: Host | null = null;
/** The host said that it has no folder to write them to. */
let diskless = false;
const hasDisk = () => host?.info.kind === "desktop" && !diskless;
/** The host lets go of the files `ids`: nothing here sends them any more. */
export function letGoIds(ids: readonly string[], from: Pick<Host, "send"> | null = host): void {
  for (let at = 0; at < ids.length; at += MAX_PENDING_ATTACHMENTS) {
    const attachmentIds = ids.slice(at, at + MAX_PENDING_ATTACHMENTS);
    void from?.send({ type: "releaseAttachments", attachmentIds });
  }
}
/** The same for those of `files` the host holds. */
export const letGoFiles = (files: readonly Attached[], from?: Pick<Host, "send">): void =>
  letGoIds(heldIds(files), from);

/** The ids of the files on this device that what the browser keeps under `name` names. */
function idsIn(name: string, value: string): string[] {
  if (isHeldFileList(name)) return (JSON.parse(value) as AttachmentInfo[]).map(({ id }) => id);
  return isKeptSend(name) ? heldOf((JSON.parse(value) as { files: KeptSendFile[] }).files) : [];
}
// A draft's files go with it, with its chat, its bot or its computer, and so do those of its
// messages that wait or are on their way.
onDropped((which, dropped) => {
  for (const [name, value] of dropped)
    try {
      letGoIds(idsIn(name, value));
    } catch {
      // Unreadable draft data gives no evidence that any of its files can be removed.
    }
  for (const key of [...stuck.keys()]) if (which(key)) setStuck(key, []);
  for (const key of [...refused.keys()]) if (which(key)) setRefused(key, []);
  for (const key of [...unsure.keys()]) if (which(key)) setUnsure(key, SURE);
  for (const all of [seen, looked, unchecked])
    for (const key of [...all.keys()]) if (which(key)) all.delete(key);
  for (const key of [...lent.keys()]) if (which(key)) lent.delete(key);
  for (const [key, files] of [...kept]) {
    if (!which(key)) continue;
    letGoFiles(files);
    changeKept(key, () => []);
  }
});

/** Whether what the browser keeps names the file `id`: a start finds one only by that. */
const isNamed = (id: string) =>
  [...kept.keys()].some((key) => storedAt(HELD + key).some((info) => info.id === id));

/** Those the host is writing to the disk now. */
const storing = new Set<string>();
/** Has the host write the files that wait here to the disk, but for one added beside a secret. */
function storeFiles(): void {
  // Another host has no place for them.
  if (host?.info.kind !== "desktop") return;
  const every = [...kept.values()].flat();
  const all = every.filter((file) => !file.onDisk);
  const secret = heldIds(all.filter((file) => file.besideSecret && !file.unkept));
  // On the disk before, and named for the next start only now.
  const named = heldIds(every.filter((file) => file.onDisk && file.unkept)).filter(isNamed);
  const others = heldIds(all.filter((file) => !file.besideSecret));
  // None is written that the next start couldn't find.
  const nameless = diskless ? [] : others.filter((id) => !isNamed(id));
  // Once what called this is through: a box is being drawn with them.
  if (secret.length + named.length + nameless.length > 0)
    void Promise.resolve().then(() => {
      markKept(secret, { unkept: "other" });
      markKept(named, { unkept: undefined });
      markKept(nameless, { unkept: "other" });
    });
  for (const id of others) {
    if (nameless.includes(id)) continue;
    if (storing.has(id)) continue;
    storing.add(id);
    void host
      .invoke({ type: "storeAttachments", attachmentIds: [id] })
      .then((stored) => {
        if (stored === null) {
          diskless = true;
          markKept([id], { unkept: "other" });
          return;
        }
        const { there, full } = stored;
        // Only now a restart finds it.
        if (there.includes(id)) {
          markKept([id], { onDisk: true, unkept: undefined });
          savedUpload(id);
        }
        if (!there.includes(id) || !isNamed(id))
          markKept([id], { unkept: full.includes(id) ? "full" : "other" });
      })
      .catch(() => markKept([id], { unkept: "other" }))
      .finally(() => storing.delete(id));
  }
}

let swept = false;
/**
 * Tell the host which files this page still names. Only those files can expire.
 */
function sweepFiles(bridge: Host): void {
  if (swept || bridge.info.kind !== "desktop") return;
  swept = true;
  const attachmentIds: string[] = [];
  try {
    const store = storage();
    // With nothing in it, it was lost, and with it what named them.
    if (store.length === 0) return;
    for (let at = 0; at < store.length; at += 1) {
      const name = store.key(at) ?? "";
      attachmentIds.push(...idsIn(name, store.getItem(name) ?? ""));
    }
  } catch {
    // Not to be read whole: then nothing says that a file isn't named.
    return;
  }
  if (attachmentIds.length <= MAX_SWEPT_ATTACHMENTS)
    void bridge.invoke({ type: "sweepAttachments", attachmentIds }).catch(() => {});
}

/** Since when the chat of a draft with files is gone, though Undo may still bring it back. */
const goneSince = new Map<string, number>();
function letGoOfGoneChats(now: number) {
  for (const key of goneSince.keys()) if (!kept.has(key) || reachable(key)) goneSince.delete(key);
  for (const [key, files] of [...kept]) {
    // What the disk has stays as long as the draft's words do.
    const ids = heldIds(files.filter(isOnlyHere));
    if (reachable(key) || ids.length === 0) continue;
    const since = goneSince.get(key) ?? now;
    goneSince.set(key, since);
    if (now - since < ATTACHMENT_TTL_MS) continue;
    letGoIds(ids);
    markKept(ids, { missing: "gone" });
  }
}

const LOOK_MS = 60_000;
/** Asks the host whether it still has the files that wait here. */
let ask = () => {};
/** The same once this step is through: a box is being drawn with them. */
const askSoon = () => void Promise.resolve().then(() => ask());
/**
 * While the app is drawn, the host hears each minute which files still wait here, in every chat.
 * One it doesn't have any more says so on its chip then, not only at Send.
 */
export function followHeldFiles(bridge: Host): () => void {
  host = bridge;
  diskless = false;
  sweepFiles(bridge);
  const look = async () => {
    letGoOfGoneChats(Date.now());
    // Those the browser didn't take the names of: it may by now, and only then are they written.
    for (const [key, files] of [...kept])
      if (files.some((file) => isHere(file) && (file.unkept || !file.onDisk))) setKept(key, files);
    // Nor what waits to be asked of at the next start.
    for (const key of new Set([...stuck.keys(), ...unsure.keys(), ...refused.keys()]))
      setKept(key, kept.get(key) ?? []);
    // Not ahead of the words they are with.
    for (const [to, from] of [...lent])
      if (unkeptDrafts().get(to) !== Infinity) settleFiles(from, to);
    storeFiles();
    // Past what a host holds at most, the first are ones it lost: the next look asks for the rest.
    const attachmentIds = [...kept.values()].flatMap(heldIds).slice(0, MAX_PENDING_ATTACHMENTS);
    if (attachmentIds.length === 0) return;
    const lost = await bridge.invoke({ type: "keepAttachments", attachmentIds });
    if (lost.length > 0) markKept(lost, { missing: "gone" });
  };
  // No answer says nothing of the files: they are asked for again.
  const now = () => void look().catch(() => {});
  ask = now;
  now();
  const timer = setInterval(now, LOOK_MS);
  return () => {
    clearInterval(timer);
    if (host === bridge) host = null;
    if (ask === now) ask = () => {};
  };
}
