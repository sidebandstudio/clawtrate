// What the message box says of a file it can't take, beside the size limits of `file-limits.ts`
// (#7027): a folder, and which file keeps the message from going.
import type { Attached } from "./kept-files.ts";

/** What a dropped folder's own chip says. */
export const FOLDER = "Folders can't be added. Add the files in it instead.";

/** A folder arrives as a file that can't be read; only its drop tells it apart. */
const folders = new WeakSet<File>();

/** The files of a drop, in its order, each folder among them marked for `isFolder`. */
export function droppedFiles(transfer: { files: FileList; items?: DataTransferItemList }): File[] {
  const files = Array.from(transfer.files);
  const items = Array.from(transfer.items ?? []).filter(({ kind }) => kind === "file");
  // One item for each file, in the same order.
  if (items.length === files.length)
    for (const [at, item] of items.entries())
      if (item.webkitGetAsEntry?.()?.isDirectory) folders.add(files[at]!);
  return files;
}

/** Whether `file` is a dropped folder. */
export const isFolder = (file: File): boolean => folders.has(file);

/** Why Send waits for the files that weren't taken, by name; null when all were. */
export function refusedFilesReason(
  files: readonly Pick<Attached, "name" | "error">[],
): string | null {
  const refused = files.filter(({ error }) => error !== null);
  const [first] = refused;
  if (first === undefined) return null;
  if (refused.length === 1) return `Remove ${first.name}. ${first.error}`;
  const names = new Intl.ListFormat("en").format(refused.map(({ name }) => name));
  return `Remove ${names}. They can't be sent.`;
}
