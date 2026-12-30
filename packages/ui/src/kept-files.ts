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
import { onDropped, storage } from "./kept-drafts.ts";
import { isKeptSend, type KeptSendFile } from "./kept-sends.ts";
import { unnamed, type SavedFile } from "./private-files.ts";
import { holdFiles, reachable } from "./unsent-here.ts";

export type Attached = {
  /** Local key for the chip. */
  key: string;
  name: string;
  bytes: number;
  /** When the file was last changed, as this device had it: it tells files of one name apart. */
  changed?: number;
  /** Its type, as the request will name it. */
  mimeType: string;
  /** The file itself, while the host does not hold it: handed over once the limits admit it. */
  file: File | null;
  /** The host's id once it holds the file, or the engine's (`onEngine`). */
  info: AttachmentInfo | null;
  /** A question refused at the weekly limit keeps the file and page it was written for. */
  reading?: { key: string; page: number | null };
  /** The engine keeps it with this draft, under `info`'s id. */
  onEngine?: true;
  /** This device's disk has it under `info`'s id: it is there after a restart. */
  onDisk?: true;
  /** Back with a message that named it for the disk: the draft names it before the host has said. */
  wasNamed?: true;
  /** Added while a secret was asked for: neither it nor its name is ever written to the disk. */
  besideSecret?: true;
  /**
   * It is not kept over a restart: the disk is `full`, or can't take it for another reason, or the
   * browser has no room for what one that could not be read was.
   */
  unkept?: "full" | "other" | undefined;
  /** Nothing is left of it to send: gone from where it was kept, or sent with another message. */
  missing?: "gone" | "sent";
  /** Up left a place for this sent file. Only its own message can supply a private name again. */
  recalled?: { message: string; index: number };
  /** It could not be read, so the host never got it: only the person can choose it again. */
  unreadable?: true;
  /** Why the host did not take it. The gateway's limits are checked as the chip is drawn. */
  error: string | null;
  /** A picture's thumbnail (`previewOf`): it is shown as a tile, not a chip. */
  preview: string | null;
  /**
   * The picture whose thumbnail is still to be made: the tile holds its place until it is drawn.
   * Kept apart from `file`, which is let go once the host holds it.
   */
  drawing: File | null;
  /** The picture itself, while its tile is shown: the thumbnail opens it larger (#1369). */
  picture: File | null;
  /** For a picture over 5 MB, the reduced copy its tile opens larger instead of the file. */
  opened?: string | null;
};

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
  if (!file.unreadable && !file.recalled) return file.info;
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
  holdFiles(key, here.length, here.filter(isOnlyHere).length);
};
/** The ids of those the host holds for this window. */
export const heldIds = (files: readonly Attached[]): string[] =>
  files.flatMap((file) => (file.info && isHere(file) ? [file.info.id] : []));
/** The ids of a kept message's files that the host holds. */
export const heldOf = (files: readonly KeptSendFile[]): string[] =>
  files.flatMap(({ held }) => (held ? [held.id] : []));

const kept = new Map<string, readonly Attached[]>();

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

/** What the browser keeps of a draft's files, under a name each: the engine's, and the disk's. */
const HELD = "clawtrate.draft-held-files.";
export const isHeldFileList = (name: string): boolean => name.startsWith(HELD);
/** What it keeps of those that could not be read, by their chips' keys: no host has them. */
const UNREAD = "clawtrate.draft-unread-files.";
export const isUnreadFileList = (name: string): boolean => name.startsWith(UNREAD);
/** The ids of all of them, as the box shows them. */
const ORDER = "clawtrate.draft-file-order.";
export const isFileOrder = (name: string): boolean => name.startsWith(ORDER);
const LASTING: readonly {
  start: string;
  lasts(file: Attached): boolean;
  as: Partial<Attached>;
}[] = [
  {
    start: "clawtrate.draft-engine-files.",
    lasts: (file) => file.onEngine === true,
    as: { onEngine: true },
  },
  {
    start: HELD,
    // Named before each try to write it, also after one that failed: the app can end between the
    // write and its answer. Only the answer counts as proof that the file is safe.
    lasts: (file) =>
      isHere(file) &&
      !file.besideSecret &&
      (file.onDisk === true || file.wasNamed === true || (hasDisk() && file.info !== null)),
    as: { onDisk: true },
  },
  { start: UNREAD, lasts: staysUnread, as: { info: null, unreadable: true } },
];

/** What is kept of a file, with the time that tells it from another of its name (#6575). */
type StoredFile = SavedFile & Pick<Attached, "changed" | "recalled">;
function storedFileOf(value: unknown): StoredFile {
  const info = attachmentInfoOf(value);
  const { besideSecret, changed } = value as { besideSecret?: unknown; changed?: unknown };
  const { recalled } = value as StoredFile;
  if (
    recalled &&
    typeof recalled.message === "string" &&
    Number.isSafeInteger(recalled.index) &&
    recalled.index >= 0
  )
    return { ...info, recalled, ...(besideSecret === true && { besideSecret }) };
  if (besideSecret === true) return { ...info, besideSecret };
  return typeof changed === "number" && Number.isFinite(new Date(changed).getTime())
    ? { ...info, changed }
    : info;
}
/** The files kept in the browser under `name`; none it can't read as such. */
function storedAt(name: string): StoredFile[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(name) ?? "[]");
    return Array.isArray(list) ? list.map(storedFileOf) : [];
  } catch {
    return [];
  }
}

function storedOrder(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(ORDER + key) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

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
      return file.changed === undefined ? info : { ...info, changed: file.changed };
    }),
  );
const without = <T extends AttachmentInfo>(files: readonly T[], gone: readonly AttachmentInfo[]) =>
  files.filter(({ id }) => !gone.some((each) => each.id === id));

/** The files kept for the draft of `taskKey` in `scope`; none outside an engine's scope. */
export function keptFilesOf(scope: string | null | undefined, taskKey: string): Attached[] {
  if (!keepsFilesAway(scope)) return [];
  const key = `${scope}|${taskKey}`;
  const here = kept.get(key) ?? [];
  const stored = LASTING.flatMap(({ start, as }) =>
    without(storedAt(start + key), infosOf(here)).map(({ changed, recalled, ...info }) => ({
      ...attachedAs(info),
      ...(changed !== undefined && { changed }),
      ...(start === UNREAD && recalled ? { recalled, info: null, missing: "sent" as const } : as),
    })),
  );
  if (stored.length === 0) return [...here];
  // Known here from now on, so a change this window makes (taken off, sent, moved) counts for them.
  const order = storedOrder(key);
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
/** Writes a list the browser keeps, where it changed; none when it is empty. */
function put(name: string, list: readonly unknown[]): void {
  try {
    const now = list.length > 0 ? JSON.stringify(list) : null;
    if (localStorage.getItem(name) === now) return;
    if (now === null) localStorage.removeItem(name);
    else localStorage.setItem(name, now);
  } catch {
    // Storage may be unavailable; the draft still lives for this page.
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
  const were = kept.get(key) ?? [];
  if (files.length > 0) kept.set(key, files);
  else kept.delete(key);
  const had = infosOf(were);
  const lists = LASTING.map(({ start, lasts }) => {
    const now = savedOf(files.filter(lasts));
    const was = storedAt(start + key);
    // Only this window's own change: a file another window put in the same draft stays there.
    return { name: start + key, was, now: [...without(without(was, had), now), ...now] };
  });
  const last = infosOf(files.filter((file) => LASTING.some(({ lasts }) => lasts(file))));
  const order = inPlace(
    storedOrder(key),
    lists.flatMap(({ was }) => was.map(({ id }) => id)),
    last.map(({ id }) => id),
  );
  // Ahead of the lists: where the app ends in between, each file named by then has its place.
  if (order.length > 1) put(ORDER + key, order);
  for (const { name, was, now } of lists) if (was.length + now.length > 0) put(name, now);
  if (lists.every(({ now }) => now.length === 0)) put(ORDER + key, []);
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
        if (there.includes(id)) markKept([id], { onDisk: true, unkept: undefined });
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
