// Which files wait in the drafts of this window and in the browser's lists (`kept-files.ts`), for
// those that only read them, as Remove's question does (#6468). Nothing here asks the host for anything.
import { attachmentInfoOf, type AttachmentInfo } from "@clawtrate/core";
import { storedNames } from "./kept-drafts.ts";
import type { SavedFile } from "./private-files.ts";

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

/** The files of each draft, by its key, as this window has them. */
export const kept = new Map<string, readonly Attached[]>();

/** What the browser keeps of a draft's files, under a name each: the engine's, and the disk's. */
export const ENGINE_FILES = "clawtrate.draft-engine-files.";
export const HELD = "clawtrate.draft-held-files.";
/** What it keeps of those that could not be read, by their chips' keys: no host has them. */
export const UNREAD = "clawtrate.draft-unread-files.";

/** A removed page is still a question about this file. A damaged page must not invite
 * the file open in another window to take its place. */
export function restoredReading(value: unknown): Pick<Attached, "reading" | "missing"> {
  if (value === undefined) return {};
  if (value && typeof value === "object") {
    const { key, page } = value as { key?: unknown; page?: unknown };
    if (
      typeof key === "string" &&
      key &&
      (page === null || (typeof page === "number" && Number.isSafeInteger(page) && page > 0))
    )
      return { reading: { key, page } };
  }
  return { reading: { key: "", page: null }, missing: "gone" };
}

/** What is kept of a file, with the time that tells it from another of its name (#6575). */
export type StoredFile = SavedFile & Pick<Attached, "changed" | "recalled" | "reading" | "missing">;
function storedFileOf(value: unknown): StoredFile {
  const info = attachmentInfoOf(value);
  const { besideSecret, changed, recalled, reading, missing } = value as StoredFile;
  if (
    recalled &&
    typeof recalled.message === "string" &&
    Number.isSafeInteger(recalled.index) &&
    recalled.index >= 0
  )
    return { ...info, recalled, ...(besideSecret === true && { besideSecret }) };
  if (besideSecret === true) return { ...info, besideSecret };
  return {
    ...info,
    ...(typeof changed === "number" && Number.isFinite(new Date(changed).getTime()) && { changed }),
    ...restoredReading(reading),
    ...(reading && (missing === "gone" || missing === "sent") && { missing }),
  };
}
/** The browser let this page read what it keeps: where it no longer does, a file may be kept there. */
export let hasRead = false;
/** What the browser keeps under each of `names`; null where it doesn't let this page read them all. */
export function valuesAt(names: readonly string[]): (string | null)[] | null {
  try {
    const values = names.map((name) => localStorage.getItem(name));
    hasRead = true;
    return values;
  } catch {
    return null;
  }
}
/** The files that `value` lists; none where it can't be read as such. */
export function filesIn(value: string | null | undefined): StoredFile[] {
  try {
    const list: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(list) ? list.map(storedFileOf) : [];
  } catch {
    return [];
  }
}
/** The files kept in the browser under `name`; none it can't read as such. */
export const storedAt = (name: string): StoredFile[] => filesIn(valuesAt([name])?.[0]);

/** The keys that start with `start` of the drafts with a file still to send, another window's too. */
export const keysWithFiles = (start: string): string[] => [
  ...[...kept].flatMap(([key, files]) =>
    key.startsWith(start) && files.some((file) => !file.missing) ? [key] : [],
  ),
  ...[ENGINE_FILES, HELD, UNREAD].flatMap((list) =>
    storedNames(list + start)
      // A reading in the unread list restores as missing even without a saved reason.
      .filter((name) =>
        storedAt(name).some(
          (file) => !file.recalled && !file.missing && !(list === UNREAD && file.reading),
        ),
      )
      .map((name) => name.slice(list.length)),
  ),
];
