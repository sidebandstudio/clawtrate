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
import { createReadStream } from "node:fs";
import type { Stats } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { numberedFileName, type SaveResult } from "@clawtrate/core";
import { safeFileName } from "@clawtrate/engine/safe-file-name";

export { safeFileName };
export type { SaveResult };

/** The file operations a save uses, so a test can make any of them fail. */
export type SaveFs = {
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array, options: { flag: "wx"; mode: number }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string, options: { force: true }): Promise<void>;
  stat(path: string): Promise<Stats>;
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

/** The mark Windows keeps with a downloaded file, as text in a stream of the file: from the internet. */
export const WINDOWS_MARK = "[ZoneTransfer]\r\nZoneId=3\r\n";

/** Writes the mark on Windows. */
export type WriteMark = (path: string, text: string) => Promise<void>;

/** A Linux disk Windows shows as a folder. It would keep the mark as a second file beside the first. */
const LINUX_DISK = /^[\\/]{2}(?:[?.][\\/]UNC[\\/])?wsl(?:\$|\.localhost)[\\/]/iu;

/**
 * Mark a saved file as a download, as the system marks a file a browser saved: on macOS by `xattr`
 * with the path as its own argument, on Windows in the file's own `Zone.Identifier` stream. Resolves
 * once that ends, or after `limitMs`, and never rejects: a file system that can't hold the mark
 * keeps the file. False only when it was given up after `limitMs`.
 */
export function markDownloaded(
  path: string,
  run: RunProgram = runProgram,
  platform: NodeJS.Platform = process.platform,
  now = Date.now(),
  limitMs = MARK_TIMEOUT_MS,
  write: WriteMark = writeFile,
): Promise<boolean> {
  if (platform !== "darwin" && (platform !== "win32" || LINUX_DISK.test(path)))
    return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), limitMs);
    const done = () => {
      clearTimeout(timer);
      resolve(true);
    };
    Promise.resolve()
      .then(() =>
        platform === "win32"
          ? write(`${path}:Zone.Identifier`, WINDOWS_MARK)
          : run(
              "/usr/bin/xattr",
              ["-w", "-s", "--", "com.apple.quarantine", downloadMark(now), path],
              limitMs,
            ),
      )
      .then(done, done);
  });
}

/** What is at `path` now: absent, a digest of its bytes, or present but not read. */
async function look(
  fs: SaveFs,
  path: string,
  written = false,
): Promise<"absent" | "unreadable" | string> {
  try {
    const info = await fs.stat(path);
    if (!info.isFile()) return "unreadable";
    if (info.size > MAX_REMEMBERED_BYTES) {
      if (!written) return "unreadable";
      const hash = createHash("sha256");
      for await (const part of createReadStream(path, { end: info.size - 1 })) hash.update(part);
      return fileVersion(info) === (await versionOf(fs, path)) ? hash.digest("hex") : "unreadable";
    }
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

const CHANGED = "The file or its folder changed. Choose where to save it again.";
const HELD = "Another program may have this file open. Close it there and try again.";
const CHECK_FAILED = "Couldn't check the file. Choose where to save it again.";

function held(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "EBUSY" || code === "EPERM" || code === "EACCES";
}

// A folder's reported birth time can change when we create the part file inside it.
const identity = (entry: Stats) => `${entry.dev}:${entry.ino}`;

async function folderOf(fs: SaveFs, target: string) {
  try {
    const folder = await fs.stat(dirname(target));
    return folder.isDirectory() ? identity(folder) : null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

/** One folder for the whole batch. Once it goes away, never continue at its old name. */
export async function chosenFolder(fs: Pick<SaveFs, "stat">, folder: string) {
  const current = async () => {
    const info = await fs.stat(folder).catch(() => null);
    return info?.isDirectory() ? identity(info) : null;
  };
  let chosen = await current();
  return async () => {
    if (chosen === null || (await current()) !== chosen) {
      chosen = null;
      throw new Error(CHANGED);
    }
  };
}

type CheckFolder = () => Promise<void>;

/** The identity and last edit are available even for a file too large to read back. */
const fileVersion = (file: Stats) =>
  `${identity(file)}:${file.birthtimeMs}:${file.size}:${file.mtimeMs}:${file.ctimeMs}`;

async function versionOf(fs: SaveFs, target: string) {
  try {
    return fileVersion(await fs.stat(target));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    if (held(error)) throw error;
    throw new Error(CHECK_FAILED, { cause: error });
  }
}

/** Only the final check and rename take turns. Other saves can finish during a retry's wait. */
const replacing = new Map<string, Promise<void>>();

async function replace(
  fs: SaveFs,
  temp: string,
  target: string,
  original: { folder: string; version: string; before: string },
  signal?: AbortSignal,
): Promise<void> {
  const check = async () => {
    if (
      (await folderOf(fs, target)) !== original.folder ||
      (await versionOf(fs, target)) !== original.version
    )
      throw new Error(CHANGED);
  };
  const name = basename(target);
  const key =
    original.folder + "/" + (process.platform === "linux" ? name : name.normalize().toLowerCase());
  for (let retries = 0; ; retries++) {
    signal?.throwIfAborted();
    const previous = replacing.get(key);
    const turn = Promise.withResolvers<void>();
    // A cancelled waiter can clean up now. The next save still waits for the one ahead of it.
    const tail = previous?.then(() => turn.promise) ?? turn.promise;
    replacing.set(key, tail);
    try {
      if (previous && signal) {
        const cancelled = Promise.withResolvers<void>();
        const stop = () => cancelled.resolve();
        signal.addEventListener("abort", stop, { once: true });
        try {
          await Promise.race([previous, cancelled.promise]);
        } finally {
          signal.removeEventListener("abort", stop);
        }
      } else await previous;
      signal?.throwIfAborted();
      await check();
      let current = original.before;
      if (retries > 0 && original.before !== "unreadable") {
        current = await look(fs, target);
        if (current !== "unreadable" && current !== original.before) throw new Error(CHANGED);
        // A read can return the old bytes even after another program replaced the file.
        await check();
      }
      signal?.throwIfAborted();
      if (current === original.before) return await fs.rename(temp, target);
      // An exclusive hold can prevent a second read. Wait until the bytes can be checked again.
      if (retries === 5) throw new Error(HELD);
    } catch (error) {
      if (!held(error)) throw error;
      if (retries === 5) throw new Error(HELD, { cause: error });
    } finally {
      turn.resolve();
      void tail.then(() => {
        if (replacing.get(key) === tail) replacing.delete(key);
      });
    }
    await delay(100, undefined, { signal });
  }
}

/** Remember the chosen destination before a write starts, including while pieces are arriving. */
async function save(
  fs: SaveFs,
  target: string,
  mark: Mark,
  signal: AbortSignal | undefined,
  write: (temp: string) => Promise<string | void>,
  wanted = "",
): Promise<SaveResult> {
  const folder = await folderOf(fs, target);
  if (folder == null) {
    return { status: "failed", message: CHANGED, target: folder === null ? "absent" : "unknown" };
  }
  let version: string;
  try {
    version = await versionOf(fs, target);
  } catch (error) {
    return { status: "failed", message: held(error) ? HELD : CHECK_FAILED, target: "unknown" };
  }
  const before = await look(fs, target);
  const temp = besideOf(target);
  let failure: unknown = null;
  try {
    signal?.throwIfAborted();
    wanted = (await write(temp)) ?? wanted;
    await mark(temp);
    await replace(fs, temp, target, { folder, version, before }, signal);
  } catch (error) {
    if ((await folderOf(fs, target)) !== folder)
      return { status: "failed", message: CHANGED, target: "unknown" };
    failure = error;
    await fs.rm(temp, { force: true }).catch(() => {});
  }
  return outcome(fs, target, before, wanted, failure);
}

/** Write exactly the supplied bytes, marked before taking the chosen name. */
export async function writeExactly(
  fs: SaveFs,
  target: string,
  data: Uint8Array,
  mark: Mark,
  signal?: AbortSignal,
): Promise<SaveResult> {
  return save(
    fs,
    target,
    mark,
    signal,
    (temp) => fs.writeFile(temp, data, { flag: "wx", mode: 0o644 }),
    digest(data),
  );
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
  size: number | null,
  pieces: AsyncIterable<Uint8Array>,
): Promise<string> {
  const hash = createHash("sha256");
  const file = await fs.open(path, "wx", 0o644);
  try {
    let at = 0;
    for await (const piece of pieces) {
      at += piece.length;
      if (size !== null && at > size) throw new Error(NOT_THE_FILE);
      await writeAll(file, piece);
      hash.update(piece);
    }
    if (size !== null && at !== size) throw new Error(INCOMPLETE);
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
async function nameNew(
  fs: NewFileFs,
  from: string,
  target: string,
  check: CheckFolder,
): Promise<boolean> {
  await check();
  try {
    await fs.link(from, target);
    return true;
  } catch (error) {
    if (taken(error)) return false;
  }
  await check();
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
    await check();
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
  checkFolder?: CheckFolder,
): Promise<string> {
  const check = checkFolder ?? (await chosenFolder(fs, folder));
  await check();
  const temp = besideOf(join(folder, name));
  const clean = async () => {
    // A namesake in a replacement folder is never ours to clean up.
    await check();
    await fs.rm(temp, { force: true }).catch(() => {});
  };
  try {
    const wanted = await receive(fs, temp, size, pieces);
    await check();
    if ((await look(fs, temp)) !== wanted) throw new Error(NOT_SAME_BYTES);
    await check();
    await mark(temp);
    for (let number = 1; ; number += 1) {
      const next = number === 1 ? name : numberedFileName(name, number);
      if (await nameNew(fs, temp, join(folder, next), check)) {
        // If the folder moves now, stop cleanup and later saves. This file moved with it.
        await clean().catch(() => {});
        return next;
      }
    }
  } catch (error) {
    await clean();
    throw error;
  }
}

/**
 * For a generated export, size is null: only the generator knows when the last page arrives.
 * Write a file that arrives a piece at a time to `target`: each piece to a new file beside it as it
 * comes, marked (`mark`) and moved over the target only once exactly `size` bytes have come, then
 * read back. A piece that fails, fewer bytes than `size` or more, and the file beside it is removed
 * and the target is as it was.
 */
export async function writePieces(
  fs: PiecesFs,
  target: string,
  size: number | null,
  pieces: AsyncIterable<Uint8Array>,
  mark: Mark,
  signal?: AbortSignal,
): Promise<SaveResult> {
  return save(fs, target, mark, signal, (temp) => receive(fs, temp, size, pieces));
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

const NO_ROOM =
  "There isn't enough room on the disk. Free some space or choose another disk, then save it again.";
const NO_QUOTA =
  "You've used up your space on that disk. Free some of it or choose another disk, then save it again.";
const NOT_ALLOWED = "Clawtrate isn't allowed to write there. Choose where to save it again.";
const FOLDER_GONE = "The folder isn't there anymore. Choose where to save it again.";
const SAID: Readonly<Record<string, string>> = {
  ENOSPC: NO_ROOM,
  EDQUOT: NO_QUOTA,
  EACCES: NOT_ALLOWED,
  EPERM: NOT_ALLOWED,
  EROFS: "That disk can only be read. Choose a folder on another one.",
  ENOENT: FOLDER_GONE,
  ENOTDIR: FOLDER_GONE,
  ENAMETOOLONG: "Its name is too long to save there. Save it under a shorter one.",
  EBUSY: HELD,
};

/** Words with a path or a system's error code in them: no sentence of the app's or the engine's. */
const NOT_OURS = /[\\/]|\bE[A-Z]{3,}\b/;

/**
 * Why a save failed, and what to do about it. The system's own words name the call and the folder,
 * so they are never shown, also where they come without their code, as from the read of the file.
 * Windows refuses a file another program holds open with `EPERM` too.
 */
export function saveFailure(
  failure: unknown,
  platform: NodeJS.Platform = process.platform,
): string {
  const code = (failure as { code?: unknown } | null)?.code;
  if (typeof code !== "string" || !/^E[A-Z0-9]+$/.test(code)) {
    const said = failure instanceof Error ? failure.message : String(failure);
    return NOT_OURS.test(said) ? NOT_THE_FILE : said;
  }
  if (platform === "win32" && held(failure)) return HELD;
  return SAID[code] ?? "Something went wrong as it was saved. Choose where to save it again.";
}

/** How a write ended, said from what is at `target` now. */
async function outcome(
  fs: SaveFs,
  target: string,
  before: string,
  wanted: string,
  failure: unknown,
): Promise<SaveResult> {
  const after = await look(fs, target, failure === null);
  if (failure === null && after === wanted) return { status: "saved", name: basename(target) };
  return {
    status: "failed",
    message: failure === null ? NOT_SAME_BYTES : saveFailure(failure),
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
