// A draft's files while its composer is away (Settings, Routines, another task, a reconnect), and
// only for a draft keyed by a known engine's id. A gateway's draft, one keyed by an address alone
// and one with no scope let their files go as the composer leaves, as before.
//
// A file added here is held by the host, and in the desktop app written to this device's disk too
// (#6134): never by this page, which knows its id. One the engine keeps with the draft (a message
// taken back or refused, #4791) needs only the engine's id. Of both, the id and what the file is
// are kept in the browser's storage beside the draft's words, and outlive the window. A file that
// the disk doesn't have goes with it.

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
import { holdFiles, reachable } from "./unsent-here.ts";

export type Attached = {
  /** Local key for the chip. */
  key: string;
  name: string;
  bytes: number;
  /** Its type, as the request will name it. */
  mimeType: string;
  /** The file itself, while the host does not hold it: handed over once the limits admit it. */
  file: File | null;
  /** The host's id once it holds the file, or the engine's (`onEngine`). */
  info: AttachmentInfo | null;
  /** The engine keeps it with this draft, under `info`'s id. */
  onEngine?: true;
  /** This device's disk has it under `info`'s id: it is there after a restart. */
  onDisk?: true;
  /** Added while a secret was asked for: it is never written to the disk. */
  besideSecret?: true;
  /** Nothing is left of it to send: gone from where it was kept, or sent with another message. */
  missing?: "gone" | "sent";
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
export const attachedAs = (info: AttachmentInfo): Attached => ({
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
});

/** A file that lives in this window alone: a restart loses it. */
export const isOnlyHere = (file: Attached) => !file.onEngine && !file.onDisk;
/** One that waits on this device, and is still there. */
export const isHere = (file: Attached) => !file.onEngine && !file.missing;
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
const LASTING: readonly {
  start: string;
  lasts(file: Attached): boolean;
  as: Pick<Attached, "onEngine" | "onDisk">;
}[] = [
  {
    start: "clawtrate.draft-engine-files.",
    lasts: (file) => file.onEngine === true,
    as: { onEngine: true },
  },
  { start: HELD, lasts: (file) => file.onDisk === true && isHere(file), as: { onDisk: true } },
];

/** The files kept in the browser under `name`; none it can't read as such. */
function storedAt(name: string): AttachmentInfo[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(name) ?? "[]");
    return Array.isArray(list) ? list.map(attachmentInfoOf) : [];
  } catch {
    return [];
  }
}

const infosOf = (files: readonly Attached[]) => files.flatMap(({ info }) => (info ? [info] : []));
const without = (files: readonly AttachmentInfo[], gone: readonly AttachmentInfo[]) =>
  files.filter(({ id }) => !gone.some((each) => each.id === id));

/** The files kept for the draft of `taskKey` in `scope`; none outside an engine's scope. */
export function keptFilesOf(scope: string | null | undefined, taskKey: string): Attached[] {
  if (!keepsFilesAway(scope)) return [];
  const key = `${scope}|${taskKey}`;
  const here = kept.get(key) ?? [];
  const stored = LASTING.flatMap(({ start, as }) =>
    without(storedAt(start + key), infosOf(here)).map((info) => ({ ...attachedAs(info), ...as })),
  );
  if (stored.length === 0) return [...here];
  // Known here from now on, so a change this window makes (taken off, sent, moved) counts for them.
  const files = [...stored, ...here];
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
function setKept(key: string, files: readonly Attached[]): void {
  const were = kept.get(key) ?? [];
  if (files.length > 0) kept.set(key, files);
  else kept.delete(key);
  for (const { start, lasts } of LASTING) {
    const [was, now] = [infosOf(were.filter(lasts)), infosOf(files.filter(lasts))];
    if (was.length === 0 && now.length === 0) continue;
    // Only this window's own change: a file another window put in the same draft stays there.
    const stored = [...without(without(storedAt(start + key), was), now), ...now];
    try {
      if (stored.length > 0) localStorage.setItem(start + key, JSON.stringify(stored));
      else localStorage.removeItem(start + key);
    } catch {
      // Storage may be unavailable; the draft still lives for this page.
    }
  }
  storeFiles();
  // One that is new here may have come back with its message: whether it is there still.
  if (without(infosOf(files.filter(isHere)), infosOf(were)).length > 0) askSoon();
}

type Change = (files: Attached[]) => Attached[];
const readers = new Set<(key: string, change: Change) => void>();
/** Tells a composer what happened to its draft's files while they waited, by the draft's key. */
export function onFilesChanged(reader: (key: string, change: Change) => void): () => void {
  readers.add(reader);
  return () => void readers.delete(reader);
}
function changeKept(key: string, change: Change) {
  const files = change([...(kept.get(key) ?? [])]);
  setKept(key, files);
  holdFilesOf(key, files);
  for (const tell of [...readers]) tell(key, change);
}
/** Marks those of these ids, wherever they wait by now. */
function markKept(ids: readonly string[], mark: Pick<Attached, "missing" | "onDisk">): void {
  const isOne = (file: Attached) => heldIds([file]).some((id) => ids.includes(id));
  for (const [key, files] of [...kept])
    if (files.some(isOne))
      changeKept(key, (all) => all.map((file) => (isOne(file) ? { ...file, ...mark } : file)));
}

type Host = Pick<ClawtrateBridge, "invoke" | "send" | "info">;
let host: Host | null = null;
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
  if (name.startsWith(HELD)) return (JSON.parse(value) as AttachmentInfo[]).map(({ id }) => id);
  return isKeptSend(name) ? heldOf((JSON.parse(value) as { files: KeptSendFile[] }).files) : [];
}
// A draft's files go with it, with its chat, its bot or its computer, and so do those of its
// messages that wait or are on their way.
onDropped((which, dropped) => {
  for (const [name, value] of dropped)
    try {
      letGoIds(idsIn(name, value));
    } catch {
      // Not as this app wrote it: the next start finds nothing that names its files.
    }
  for (const [key, files] of [...kept]) {
    if (!which(key)) continue;
    letGoFiles(files);
    changeKept(key, () => []);
  }
});

/** Those the host is writing to the disk now. */
const storing = new Set<string>();
/** Has the host write the files that wait here to the disk, but for one added beside a secret. */
function storeFiles(): void {
  // Another host has no place for them.
  if (host?.info.kind !== "desktop") return;
  const waits = [...kept.values()].flat().filter((file) => !file.onDisk && !file.besideSecret);
  for (const id of heldIds(waits)) {
    if (storing.has(id)) continue;
    storing.add(id);
    void host
      .invoke({ type: "storeAttachments", attachmentIds: [id] })
      .then((there) => {
        // Only now a restart finds it.
        if (there.includes(id)) markKept([id], { onDisk: true });
      })
      .catch(() => {})
      .finally(() => storing.delete(id));
  }
}

let swept = false;
/** Once in a page: files on the disk that nothing the browser keeps names any more go. */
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
  sweepFiles(bridge);
  const look = async () => {
    letGoOfGoneChats(Date.now());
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
