// Saving a file the Work pane holds (work-pane.md, section 6, F-319): exactly
// the bytes the reader supplied, written beside the target and moved over it,
// then read back. When a write fails, the target is read again before anything
// is said about it: "unchanged" only when it still holds exactly its earlier
// bytes. A file a bot handed over on the engine arrives a piece at a time and is
// written the same way, each piece as it comes (`writePieces`).

import { createHash, randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";

import type { SaveResult } from "@clawtrate/core";

export type { SaveResult };

/** The file operations a save uses, so a test can make any of them fail. */
export type SaveFs = {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array, options: { flag: "wx"; mode: number }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string, options: { force: true }): Promise<void>;
  stat(path: string): Promise<{ size: number; isFile(): boolean }>;
};

/** What a save of pieces uses besides a save's own: a new file it writes to as they come. */
export type PiecesFs = SaveFs & {
  open(
    path: string,
    flags: "wx",
    mode: number,
  ): Promise<{
    write(data: Uint8Array, offset: number, length: number): Promise<{ bytesWritten: number }>;
    close(): Promise<void>;
  }>;
};

/** A save of a handed file with no piece for this long stops, and nothing is left of it. */
export const HANDED_SAVE_STALL_MS = 30_000;
/** Why a second save of a handed file is refused while one runs. */
export const ALREADY_SAVING = "This file is already being saved.";
/** Why a save of a handed file stopped when no piece came in time. */
export const HANDED_SAVE_STALLED = "The file stopped arriving.";
const INCOMPLETE = "The file's content arrived incomplete.";
const NOT_THE_FILE = "The file didn't load.";

/** A file larger than this that was already at the target is not read to remember it. */
export const MAX_REMEMBERED_BYTES = 64 * 1024 * 1024;
/** The longest file name offered. */
const MAX_NAME_CHARS = 255;

const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

// Windows reserves the part before the first dot, even with spaces before the dot.
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?=\.|$)/i;

/** A name safe to offer in the save dialog: no folders, no control characters. */
export function safeFileName(raw: unknown, platform: NodeJS.Platform = process.platform): string {
  const name = typeof raw === "string" ? raw : "";
  const cleaned = basename(name.replaceAll("\\", "/"))
    .replace(/[<>:"|?*]/g, "_")
    .replace(/./gsu, (char) =>
      char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f ? "_" : char,
    )
    .replace(/^\.+$/, "")
    .trim()
    .slice(0, MAX_NAME_CHARS)
    .replace(/[\uD800-\uDBFF]$/u, "");
  if (platform !== "win32") return cleaned || "file";

  const windows = cleaned.replace(/[. ]+$/, "");
  const suggested = windows.replace(WINDOWS_DEVICE, "file");
  // Replacing a three-letter device can put the name over the limit. Keep the whole suffix.
  if (suggested.length > MAX_NAME_CHARS) return windows.replace(WINDOWS_DEVICE, "_");
  return suggested || "file";
}

/** What is at `path` now: absent, a digest of its bytes, or present but not read. */
async function look(fs: SaveFs, path: string): Promise<"absent" | "unreadable" | string> {
  try {
    const info = await fs.stat(path);
    if (!info.isFile() || info.size > MAX_REMEMBERED_BYTES) return "unreadable";
    return digest(await fs.readFile(path));
  } catch (error) {
    return (error as { code?: string }).code === "ENOENT" ? "absent" : "unreadable";
  }
}

/** The chosen name can already fill a whole path component. Keep the temporary name short. */
const besideOf = (target: string) =>
  join(dirname(target), `.clawtrate-${randomBytes(16).toString("hex")}.part`);

/** Write `data` to `target` exactly, and say what is there afterwards when it fails. */
export async function writeExactly(
  fs: SaveFs,
  target: string,
  data: Uint8Array,
): Promise<SaveResult> {
  const wanted = digest(data);
  const before = await look(fs, target);
  const temp = besideOf(target);
  let failure: unknown = null;
  try {
    await fs.writeFile(temp, data, { flag: "wx", mode: 0o644 });
    await fs.rename(temp, target);
  } catch (error) {
    failure = error;
    await fs.rm(temp, { force: true }).catch(() => {});
  }
  return outcome(fs, target, before, wanted, failure);
}

/**
 * Write a file that arrives a piece at a time to `target`: each piece to a new file beside it as it
 * comes, moved over the target only once exactly `size` bytes have come, then read back. A piece
 * that fails, fewer bytes than `size` or more, and the file beside it is removed and the target is
 * as it was.
 */
export async function writePieces(
  fs: PiecesFs,
  target: string,
  size: number,
  pieces: AsyncIterable<Uint8Array>,
): Promise<SaveResult> {
  const hash = createHash("sha256");
  const before = await look(fs, target);
  const temp = besideOf(target);
  let failure: unknown = null;
  try {
    const file = await fs.open(temp, "wx", 0o644);
    try {
      let at = 0;
      for await (const piece of pieces) {
        at += piece.length;
        if (at > size) throw new Error(NOT_THE_FILE);
        for (let done = 0; done < piece.length;) {
          done += (await file.write(piece, done, piece.length - done)).bytesWritten;
        }
        hash.update(piece);
      }
      if (at !== size) throw new Error(INCOMPLETE);
    } finally {
      await file.close();
    }
    await fs.rename(temp, target);
  } catch (error) {
    failure = error;
    await fs.rm(temp, { force: true }).catch(() => {});
  }
  return outcome(fs, target, before, hash.digest("hex"), failure);
}

/**
 * Pieces as they come, until `signal` aborts or none comes for `stallMs`: then the read stops and
 * this throws, the abort's reason or `HANDED_SAVE_STALLED`.
 */
export async function* untilStopped(
  pieces: AsyncGenerator<Uint8Array>,
  signal: AbortSignal,
  stallMs = HANDED_SAVE_STALL_MS,
): AsyncGenerator<Uint8Array> {
  const stopped = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  stopped.catch(() => {});
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stalled = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(HANDED_SAVE_STALLED)), stallMs);
      });
      const next = await Promise.race([pieces.next(), stopped, stalled]).finally(() =>
        clearTimeout(timer),
      );
      if (next.done) return;
      yield next.value;
    }
  } finally {
    // A read still on its way ends the pieces once it is answered.
    void pieces.return(undefined).catch(() => {});
  }
}

/** How a write ended, said from what is at `target` now. */
async function outcome(
  fs: SaveFs,
  target: string,
  before: string,
  wanted: string,
  failure: unknown,
): Promise<SaveResult> {
  const after = await look(fs, target);
  if (failure === null && after === wanted) return { status: "saved", name: basename(target) };
  const message =
    failure instanceof Error
      ? failure.message
      : failure === null
        ? "The saved file does not hold the same bytes."
        : String(failure);
  return {
    status: "failed",
    message,
    target:
      after === wanted
        ? "saved-anyway"
        : after === "absent" && before === "absent"
          ? "absent"
          : after !== "unreadable" && after !== "absent" && after === before
            ? "unchanged"
            : "unknown",
  };
}
