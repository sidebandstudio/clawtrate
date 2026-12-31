// Save (work-pane.md, section 6, F-319): exactly the bytes the reader
// supplied, under the file's own name. The desktop app saves through its main
// process; a browser downloads. On the engine, the desktop app saves a file a
// bot handed over by its ids alone, and reads its bytes itself.

import type { ClawtrateBridge, HandedSaveResult, SavedPlace } from "@clawtrate/core";

export type DownloadOutcome =
  | { ok: true; announcement: string; alreadyThere?: true; place?: SavedPlace }
  /** `busy`: the host is still saving this file from an earlier press; `announcement` says so, alone. */
  | { ok: false; announcement: string; detail: string | null; busy?: true };

export function browserDownload(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function downloadBytes(
  bridge: ClawtrateBridge,
  name: string,
  data: Uint8Array,
): Promise<DownloadOutcome | null> {
  if (!bridge.save) {
    browserDownload(name, new Blob([new Uint8Array(data)], { type: "application/octet-stream" }));
    return { ok: true, announcement: `Downloaded ${name}` };
  }
  const buffer = new ArrayBuffer(data.length);
  new Uint8Array(buffer).set(data);
  return hostSave(name, () => bridge.save!({ name, data: buffer }));
}

/** Save a file a bot handed over on the engine: the host reads it from the engine as it writes it. */
export function saveHandedFile(
  bridge: ClawtrateBridge,
  file: Parameters<NonNullable<ClawtrateBridge["saveHanded"]>>[0],
): Promise<DownloadOutcome | null> {
  return hostSave(file.name, () => bridge.saveHanded!(file));
}

/** Save a file of a bot's folder on the engine, the same way. */
export function saveWorkFile(
  bridge: ClawtrateBridge,
  file: Parameters<NonNullable<ClawtrateBridge["saveWorkFile"]>>[0],
): Promise<DownloadOutcome | null> {
  return hostSave(file.name, () => bridge.saveWorkFile!(file));
}

/** How a save the host made ended, in words; null when its dialog was closed. */
export async function hostSave(
  name: string,
  save: () => Promise<HandedSaveResult>,
): Promise<DownloadOutcome | null> {
  try {
    const result = await save();
    if (result.status === "cancelled") return null;
    if (result.status === "busy")
      return { ok: false, busy: true, announcement: result.message, detail: null };
    if (result.status === "saved")
      return {
        ok: true,
        announcement: `Saved ${result.name}`,
        ...(result.place && { place: result.place }),
      };
    if (result.target === "saved-anyway")
      return {
        ok: true,
        alreadyThere: true,
        announcement: "The file already there has the same contents.",
      };
    const where =
      result.target === "unchanged"
        ? "The file that was there is unchanged."
        : result.target === "absent"
          ? "Nothing was saved."
          : "The file there may be incomplete.";
    return {
      ok: false,
      announcement: `Couldn't save ${name}.`,
      detail: `${result.message} ${where}`,
    };
  } catch (error) {
    return {
      ok: false,
      announcement: `Couldn't save ${name}.`,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
