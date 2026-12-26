// A draft's files while its composer is away (Settings, Routines, another task, a reconnect), and
// only for a draft keyed by a known engine's id. A gateway's draft, one keyed by an address alone
// and one with no scope let their files go as the composer leaves, as before.
//
// A file only added here is kept in this window's memory, and its bytes are never written anywhere.
// One the engine keeps with the draft (a message taken back or refused, #4791) needs only the
// engine's id and what it is: that is kept in the browser's storage beside the draft's words, and
// outlives the window.

import { attachmentInfoOf, type AttachmentInfo } from "@clawtrate/core";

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
