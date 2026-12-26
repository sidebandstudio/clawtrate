// A draft's files while its composer is away (Settings, Routines, another task, a reconnect), and
// only for a draft keyed by a known engine's id. A gateway's draft, one keyed by an address alone
// and one with no scope let their files go as the composer leaves, as before.
//
// A file only added here is kept in this window's memory, and its bytes are never written anywhere.
// One the engine keeps with the draft (a message taken back or refused, #4791) needs only the
// engine's id and what it is: that is kept in the browser's storage beside the draft's words, and
// outlives the window.

import {
  ATTACHMENT_TTL_MS,
  attachmentInfoOf,
  MAX_PENDING_ATTACHMENTS,
  type AttachmentInfo,
  type ClawtrateBridge,
} from "@clawtrate/core";
import { onDropped } from "./kept-drafts.ts";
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
export const isOnlyHere = (file: Attached) => !file.onEngine;
/** One a quit would lose: only here, and still there. */
export const isLostOnQuit = (file: Attached) => isOnlyHere(file) && !file.missing;
/** The ids of those the host holds for this window. */
export const heldIds = (files: readonly Attached[]): string[] =>
  files.flatMap((file) => (file.info && isLostOnQuit(file) ? [file.info.id] : []));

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

const storageKey = (key: string) => `clawtrate.draft-engine-files.${key}`;

/** The engine's files kept in the browser for a draft; none it can't read as such. */
function storedFor(key: string): AttachmentInfo[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(storageKey(key)) ?? "[]");
    return Array.isArray(list) ? list.map(attachmentInfoOf) : [];
  } catch {
    return [];
  }
}

const onEngine = (files: readonly Attached[] = []) =>
  files.flatMap((file) => (file.onEngine && file.info ? [file.info] : []));
const without = (files: readonly AttachmentInfo[], gone: readonly AttachmentInfo[]) =>
  files.filter(({ id }) => !gone.some((each) => each.id === id));

/** The files kept for the draft of `taskKey` in `scope`; none outside an engine's scope. */
export function keptFilesOf(scope: string | null | undefined, taskKey: string): Attached[] {
  if (!keepsFilesAway(scope)) return [];
  const key = `${scope}|${taskKey}`;
  const here = kept.get(key) ?? [];
  const stored = without(storedFor(key), onEngine(here));
  if (stored.length === 0) return [...here];
  // Known here from now on, so a change this window makes (taken off, sent, moved) counts for them.
  const files = [
    ...stored.map((info) => ({ ...attachedAs(info), onEngine: true as const })),
    ...here,
  ];
  kept.set(key, files);
  return files;
}

/** Keeps `files` for the draft of `taskKey` in `scope`, or lets them go when none are left. */
export function keepFiles(
  scope: string | null | undefined,
  taskKey: string,
  files: readonly Attached[],
): void {
  const key = `${scope ?? ""}|${taskKey}`;
  const was = onEngine(kept.get(key));
  if (keepsFilesAway(scope) && files.length > 0)
    kept.set(key, limitPreviews(scope, taskKey, files));
  else kept.delete(key);
  const now = keepsFilesAway(scope) ? onEngine(files) : [];
  if (was.length === 0 && now.length === 0) return;
  // Only this window's own change: a file another window put in the same draft stays there.
  const stored = [...without(without(storedFor(key), was), now), ...now];
  try {
    if (stored.length > 0) localStorage.setItem(storageKey(key), JSON.stringify(stored));
    else localStorage.removeItem(storageKey(key));
  } catch {
    // Storage may be unavailable; the draft still lives for this page.
  }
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
  if (files.length > 0) kept.set(key, files);
  else kept.delete(key);
  holdFiles(key, files.filter(isLostOnQuit).length);
  for (const tell of [...readers]) tell(key, change);
}
/** Those files are gone: each one's chip says so. */
const lose =
  (ids: readonly string[]): Change =>
  (files) =>
    files.map((file): Attached =>
      heldIds([file]).some((id) => ids.includes(id)) ? { ...file, missing: "gone" } : file,
    );

type Host = Pick<ClawtrateBridge, "invoke" | "send">;
let host: Host | null = null;
/** The host lets go of what it holds of `files`: nothing here sends them any more. */
export function letGoFiles(files: readonly Attached[], from: Pick<Host, "send"> | null = host) {
  const attachmentIds = heldIds(files);
  if (attachmentIds.length > 0) void from?.send({ type: "releaseAttachments", attachmentIds });
}
// A draft's files go with it: with its chat, its bot or its computer.
onDropped((which) => {
  for (const [key, files] of [...kept]) {
    if (!which(key)) continue;
    letGoFiles(files);
    changeKept(key, () => []);
  }
});

/** Since when the chat of a draft with files is gone, though Undo may still bring it back. */
const goneSince = new Map<string, number>();
function letGoOfGoneChats(now: number) {
  for (const key of goneSince.keys()) if (!kept.has(key) || reachable(key)) goneSince.delete(key);
  for (const [key, files] of [...kept]) {
    if (reachable(key) || heldIds(files).length === 0) continue;
    const since = goneSince.get(key) ?? now;
    goneSince.set(key, since);
    if (now - since < ATTACHMENT_TTL_MS) continue;
    letGoFiles(files);
    changeKept(key, lose(heldIds(files)));
  }
}

const LOOK_MS = 60_000;
/**
 * While the app is drawn, the host hears each minute which files still wait here, in every chat.
 * One it doesn't have any more says so on its chip then, not only at Send.
 */
export function followHeldFiles(bridge: Host): () => void {
  host = bridge;
  const look = async () => {
    letGoOfGoneChats(Date.now());
    // Past what a host holds at most, the first are ones it lost: the next look asks for the rest.
    const attachmentIds = [...kept.values()].flatMap(heldIds).slice(0, MAX_PENDING_ATTACHMENTS);
    if (attachmentIds.length === 0) return;
    const lost = await bridge.invoke({ type: "keepAttachments", attachmentIds });
    if (lost.length === 0) return;
    for (const [key, files] of [...kept])
      if (heldIds(files).some((id) => lost.includes(id))) changeKept(key, lose(lost));
  };
  // No answer says nothing of the files: they are asked for again.
  const ask = () => void look().catch(() => {});
  ask();
  const timer = setInterval(ask, LOOK_MS);
  return () => {
    clearInterval(timer);
    if (host === bridge) host = null;
  };
}
