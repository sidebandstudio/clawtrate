// Saving a file the Work pane holds (work-pane.md, section 6, F-319): exactly
// the bytes the reader supplied, written beside the target and moved over it,
// then read back. When a write fails, the target is read again before anything
// is said about it: "unchanged" only when it still holds exactly its earlier
// bytes. A file a bot handed over on the engine arrives a piece at a time and is
// written the same way, each piece as it comes (`writePieces`). A file saved
// is marked as a download before it takes its name (`markDownloaded`), and a
// saved name never starts with a dot (`safeFileName`). Several files saved into
// one folder take only names that are free there (`writeNew`).

import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";

import {
  fitFileName,
  MAX_RAW_FILE_NAME_CHARS,
  numberedFileName,
  type SaveResult,
} from "@clawtrate/core";

export type { SaveResult };

/** The file operations a save uses, so a test can make any of them fail. */
export type SaveFs = {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array, options: { flag: "wx"; mode: number }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string, options: { force: true }): Promise<void>;
  stat(path: string): Promise<{ size: number; ino: number; isFile(): boolean }>;
};

/** What a save of pieces uses besides a save's own: a new file it writes to as they come. */
export type PiecesFs = SaveFs & {
  open(
    path: string,
    flags: "wx",
    mode: number,
  ): Promise<{
    write(data: Uint8Array, offset: number, length: number): Promise<{ bytesWritten: number }>;
    stat(): Promise<{ ino: number }>;
    close(): Promise<void>;
  }>;
};

/** What a save into a folder uses besides: a name given to a file only where none is there. */
export type NewFileFs = PiecesFs & { link(from: string, to: string): Promise<void> };

/** A save of a handed file with no piece for this long stops, and nothing is left of it. */
export const HANDED_SAVE_STALL_MS = 30_000;
/** Why a second save of a handed file is refused while one runs. */
export const ALREADY_SAVING = "This file is already being saved.";
/** Why a save of a handed file stopped when no piece came in time. */
export const HANDED_SAVE_STALLED = "The file stopped arriving.";
const INCOMPLETE = "The file's content arrived incomplete.";
const NOT_THE_FILE = "The file didn't load.";
const NAME_LOST = "Something else took the file's name.";
const NOT_SAME_BYTES = "The saved file does not hold the same bytes.";

/** A file larger than this that was already at the target is not read to remember it. */
export const MAX_REMEMBERED_BYTES = 64 * 1024 * 1024;

const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

/**
 * Format, ignorable and separator characters, the blank braille pattern and lone surrogates: they
 * don't show, or turn the text's order.
 */
const UNSEEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Cs}\p{Zl}\p{Zp}\u2800]/gu;

/**
 * A name safe to save under: its last part alone, never a folder; no character that doesn't show
 * or that turns the text's order; control characters and those a file system refuses as "_"; no
 * dot or space at its start, and one space for several, so its ending stays in view; at most
 * `MAX_FILE_NAME_BYTES` UTF-8 bytes, cut between characters with its extension kept
 * (`fitFileName`). "file" when nothing is left.
 */
export function safeFileName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.slice(0, MAX_RAW_FILE_NAME_CHARS) : "";
  const cleaned = basename(name.replace(UNSEEN, "").replaceAll("\\", "/"))
    .replace(/[<>:"|?*]/g, "_")
    .replace(/\p{Cc}/gu, "_")
    .replace(/^[\s.]+/u, "")
    .replace(/\s+/gu, " ")
    .trim();
  return cleaned ? fitFileName(cleaned) : "file";
}

/** Marks a file the save has written, before it takes its name. A save it rejects ends there. */
export type Mark = (path: string) => Promise<unknown>;

/** The longest the program that marks a saved file may take before it is given up. */
export const MARK_TIMEOUT_MS = 2_000;

/** Runs a program with its arguments, each its own, never through a shell. */
export type RunProgram = (program: string, args: string[], timeoutMs: number) => Promise<void>;

const runProgram: RunProgram = (program, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(program, args, { timeout: timeoutMs }, (error) => (error ? reject(error) : resolve()));
  });

/** The mark macOS keeps on a downloaded file: from elsewhere, when, and the app that saved it. */
export const downloadMark = (now: number) =>
  `0081;${Math.floor(now / 1000).toString(16)};Clawtrate;`;

/**
 * Mark a saved file as a download, as macOS marks a file a browser saved: on macOS only, by
 * `xattr` with the path as its own argument. Resolves once that ends, or after `limitMs`,
 * and never rejects: a file system that can't hold the mark keeps the file. False only when it was
 * given up after `limitMs`.
 */
export function markDownloaded(
  path: string,
  run: RunProgram = runProgram,
  platform: NodeJS.Platform = process.platform,
  now = Date.now(),
  limitMs = MARK_TIMEOUT_MS,
): Promise<boolean> {
  if (platform !== "darwin") return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), limitMs);
    const done = () => {
      clearTimeout(timer);
      resolve(true);
    };
    Promise.resolve()
      .then(() =>
        run(
          "/usr/bin/xattr",
          ["-w", "-s", "--", "com.apple.quarantine", downloadMark(now), path],
          limitMs,
        ),
      )
      .then(done, done);
  });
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

/**
 * A new name beside `target`, for the bytes until they are all there: short whatever the target's
 * name, so a name the disk takes is never refused for its file beside it.
 */
const besideOf = (target: string) =>
  join(dirname(target), `.${randomBytes(6).toString("hex")}.part`);

/**
 * Write `data` to `target` exactly, marked (`mark`) before it takes its name, and say what is
 * there afterwards when it fails.
 */
export async function writeExactly(
  fs: SaveFs,
  target: string,
  data: Uint8Array,
  mark: Mark,
): Promise<SaveResult> {
  const wanted = digest(data);
  const before = await look(fs, target);
  const temp = besideOf(target);
  let failure: unknown = null;
  try {
    await fs.writeFile(temp, data, { flag: "wx", mode: 0o644 });
    await mark(temp);
    await fs.rename(temp, target);
  } catch (error) {
    failure = error;
    await fs.rm(temp, { force: true }).catch(() => {});
  }
  return outcome(fs, target, before, wanted, failure);
}

/** Write all of `data` where `file` is at. */
async function writeAll(file: Awaited<ReturnType<PiecesFs["open"]>>, data: Uint8Array) {
  for (let done = 0; done < data.length;) {
    done += (await file.write(data, done, data.length - done)).bytesWritten;
  }
}

/**
 * Write a file as it arrives to `path`, a new file: exactly `size` bytes, or this throws and what
 * was written is the caller's to remove. The digest of its bytes.
 */
async function receive(
  fs: PiecesFs,
  path: string,
  size: number,
  pieces: AsyncIterable<Uint8Array>,
): Promise<string> {
  const hash = createHash("sha256");
  const file = await fs.open(path, "wx", 0o644);
  try {
    let at = 0;
    for await (const piece of pieces) {
      at += piece.length;
      if (at > size) throw new Error(NOT_THE_FILE);
      await writeAll(file, piece);
      hash.update(piece);
    }
    if (at !== size) throw new Error(INCOMPLETE);
  } finally {
    await file.close();
  }
  return hash.digest("hex");
}

/** Whether a name was refused because something is there. */
const taken = (error: unknown) => (error as { code?: string } | null)?.code === "EEXIST";

/**
 * Give the whole file at `from` the name `target`, only where nothing has it: false when something
 * does, and nothing there is touched. The disk says so in the same step as it gives the name, so
 * two names it holds to be one, in capitals alone say, are one here. The name is a second one for
 * the file (a hard link). On a disk with none it is claimed first with an empty file, made only
 * where none is, and the whole file is moved over that: what a save that dies part way leaves under
 * the name is that empty file, never a part of this one. Something else there by then is kept, and
 * this throws.
 */
async function nameNew(fs: NewFileFs, from: string, target: string): Promise<boolean> {
  try {
    await fs.link(from, target);
    return true;
  } catch (error) {
    if (taken(error)) return false;
  }
  let claim: number;
  try {
    const file = await fs.open(target, "wx", 0o644);
    try {
      claim = (await file.stat()).ino;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (taken(error)) return false;
    throw error;
  }
  const stillClaimed = async () => {
    const now = await fs.stat(target).catch(() => null);
    return now !== null && now.ino === claim && now.size === 0;
  };
  if (!(await stillClaimed())) throw new Error(NAME_LOST);
  try {
    await fs.rename(from, target);
  } catch (error) {
    if (await stillClaimed()) await fs.rm(target, { force: true }).catch(() => {});
    throw error;
  }
  return true;
}

/**
 * Save a file that arrives a piece at a time into `folder` as `name`, or as the next name free
 * there (`numberedFileName`): never over anything. It is written to a new file beside, read back
 * and marked (`mark`) before it takes a name. The name it took; throws when it isn't saved, and
 * nothing of it is left.
 */
export async function writeNew(
  fs: NewFileFs,
  folder: string,
  name: string,
  size: number,
  pieces: AsyncIterable<Uint8Array>,
  mark: Mark,
): Promise<string> {
  const temp = besideOf(join(folder, name));
  try {
    const wanted = await receive(fs, temp, size, pieces);
    if ((await look(fs, temp)) !== wanted) throw new Error(NOT_SAME_BYTES);
    await mark(temp);
    for (let number = 1; ; number += 1) {
      const next = number === 1 ? name : numberedFileName(name, number);
      if (await nameNew(fs, temp, join(folder, next))) return next;
    }
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}

/**
 * Write a file that arrives a piece at a time to `target`: each piece to a new file beside it as it
 * comes, marked (`mark`) and moved over the target only once exactly `size` bytes have come, then
 * read back. A piece that fails, fewer bytes than `size` or more, and the file beside it is removed
 * and the target is as it was.
 */
export async function writePieces(
  fs: PiecesFs,
  target: string,
  size: number,
  pieces: AsyncIterable<Uint8Array>,
  mark: Mark,
): Promise<SaveResult> {
  const before = await look(fs, target);
  const temp = besideOf(target);
  let wanted = "";
  let failure: unknown = null;
  try {
    wanted = await receive(fs, temp, size, pieces);
    await mark(temp);
    await fs.rename(temp, target);
  } catch (error) {
    failure = error;
    await fs.rm(temp, { force: true }).catch(() => {});
  }
  return outcome(fs, target, before, wanted, failure);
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
        ? NOT_SAME_BYTES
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
