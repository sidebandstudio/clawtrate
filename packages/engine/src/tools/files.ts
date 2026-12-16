// The engine's own store of the files bots hand over: `<home>/files/<sha256>`, one copy of each
// content however many tasks hold it. A file no task holds any more is removed by `sweep`.
import { createHash, randomUUID } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  constants,
  copyFileSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { DirectRequest } from "../bots/work.ts";
import type { EngineRecord } from "../record.ts";
import { publishWindowsUpload } from "./windows-files.ts";
import { servedType } from "./send-file.ts";

/** A `task.file` read answers at most this many bytes of the file. */
export const TASK_FILE_CHUNK_BYTES = 512 * 1024;

const STORED = /^[0-9a-f]{64}$/;

/** A copy is read and written this many bytes at a time. */
const COPY_CHUNK_BYTES = 1024 * 1024;

/**
 * What a sweep tells the engine's log when a file no task holds can't be removed for a reason other
 * than another program holding it open on Windows: never the file's name or path, nor the
 * system's words. The file stays, and each later sweep tries it again.
 */
export const FILE_NOT_REMOVED_LINE =
  "A file no task needs any more could not be removed; the engine tries again later.";

export interface FileStore {
  /** Stores the bytes, kept from `sweep` until `release`; returns their hash. */
  hold(bytes: Uint8Array): string;
  /**
   * Stores the file at `from`, whose bytes hash to `hash`, by moving it in (`from` must be on the
   * store's disk); kept from `sweep` until `release`. `from` is gone afterwards either way.
   */
  holdFile(from: string, hash: string): void;
  /** Where a stored file is on disk. */
  path(hash: string): string;
  /** Copies a stored file's bytes to a new file at `to`. */
  copy(hash: string, to: string): void;
  release(hash: string): void;
  /**
   * Removes each stored file `used` says no task holds, and what a stopped write left. One another
   * program holds open on Windows stays, untold, for a later sweep; one that can't go for any other
   * reason stays too, and is told (`FileStoreOptions.log`).
   */
  sweep(used: (hash: string) => boolean): void;
  read(hash: string, offset: number, length: number): Uint8Array;
}

export interface FileStoreOptions {
  /**
   * A stored file that is a link, a folder or a file with another name besides is refused, and only
   * the file looked at is read or copied: for `serve` on Windows, whose home check
   * (`home-windows.ts`) judges the `files` folder but not each file in it. A copy then goes to a
   * file it makes new, and fails when anything is at `to`. The `files` folder itself is the one
   * there as the store starts (`keptFolder`), for every read, copy, store and sweep after.
   */
  linksRefused?: boolean;
  /** The system the store is on: `process.platform` unless said. */
  platform?: NodeJS.Platform;
  /**
   * Told `FILE_NOT_REMOVED_LINE` once a sweep when a file it removes can't go, and the sweep goes
   * on with the rest, even when this throws. Without it, the sweep throws that line at the first
   * such file.
   */
  log?: (line: string) => void;
}

const NOT_STORED = "Not a stored file.";
const NOT_KEPT = "The engine's folder is not the one it checked.";

/**
 * Keeps which folder is at `path` now, by its device and file numbers in full: as bigints, which
 * round none past 2^53, where two folders' numbers can differ by one. The check it gives throws
 * unless that same folder is still there, itself and not a link, so a junction or another folder
 * put in its place since is never read, written or swept through.
 */
export function keptFolder(path: string): () => BigIntStats {
  const kept = lstatSync(path, { bigint: true });
  const check = (): BigIntStats => {
    const found = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!found?.isDirectory() || found.dev !== kept.dev || found.ino !== kept.ino) {
      throw new Error(NOT_KEPT);
    }
    return found;
  };
  check();
  return check;
}

/**
 * Opens `path` to read only when it is a file with no other name, and only the file looked at:
 * one put in its place since, a link followed included, is refused before any of it is read.
 */
function openOwnFile(path: string): number {
  const looked = lstatSync(path, { bigint: true });
  if (!looked.isFile() || looked.nlink !== 1n) throw new Error(NOT_STORED);
  const fd = openSync(path, "r");
  try {
    const opened = fstatSync(fd, { bigint: true });
    const same =
      opened.isFile() &&
      opened.nlink === 1n &&
      opened.dev === looked.dev &&
      opened.ino === looked.ino;
    if (!same) throw new Error(NOT_STORED);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function digest(fd: number): string {
  const sha = createHash("sha256");
  const chunk = Buffer.alloc(COPY_CHUNK_BYTES);
  for (;;) {
    const read = readSync(fd, chunk);
    if (read === 0) return sha.digest("hex");
    sha.update(chunk.subarray(0, read));
  }
}

export function createFileStore(
  home: string,
  { linksRefused = false, platform = process.platform, log }: FileStoreOptions = {},
): FileStore {
  const folder = join(home, "files");
  /** With links refused, throws unless `files` is the folder kept as the store started. */
  let inFolder: (() => void) | undefined;
  if (linksRefused) {
    mkdirSync(folder, { recursive: true });
    inFolder = keptFolder(folder);
  }
  /** The folder, made when missing; with links refused, the kept one or none. */
  const ready = (): void => {
    if (inFolder === undefined) mkdirSync(folder, { recursive: true });
    else inFolder();
  };
  /**
   * Removes the file at `path`, never through a link: a link goes itself, and a read-only file goes
   * too. On Windows it is unlinked, which says `EBUSY` for a file another program holds open and
   * lets no one delete, and `EPERM` for a refusal; `rm` says `EPERM` for both. A file held open
   * that way stays, and one already gone is no failure. Anything else throws.
   */
  const remove = (path: string): void => {
    if (platform !== "win32") return rmSync(path, { force: true });
    try {
      unlinkSync(path);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== "ENOENT" && code !== "EBUSY") throw error;
    }
  };
  const held = new Map<string, number>();
  const path = (hash: string): string => {
    if (!STORED.test(hash)) throw new Error("Not a stored file.");
    return join(folder, hash);
  };
  const release = (hash: string): void => {
    const count = (held.get(hash) ?? 1) - 1;
    if (count > 0) held.set(hash, count);
    else held.delete(hash);
  };
  /** With links refused, the stored file opened as `openOwnFile` does, in the kept folder alone. */
  const openStored = (hash: string): number => {
    inFolder?.();
    const fd = openOwnFile(path(hash));
    try {
      inFolder?.();
      return fd;
    } catch (error) {
      closeSync(fd);
      throw error;
    }
  };
  return {
    release,
    path,
    holdFile(from, hash) {
      const to = path(hash);
      held.set(hash, (held.get(hash) ?? 0) + 1);
      try {
        ready();
        if (!linksRefused) return renameSync(from, to);
        const fd = openOwnFile(from);
        try {
          const opened = fstatSync(fd, { bigint: true });
          const same = (name: string) => {
            const found = lstatSync(name, { bigint: true });
            if (
              !found.isFile() ||
              found.nlink !== 1n ||
              found.dev !== opened.dev ||
              found.ino !== opened.ino
            ) {
              throw new Error(NOT_STORED);
            }
          };
          // Keep a duplicate's original file. Neither a duplicate nor a race to the name can
          // replace it. Both the upload and the earlier file must still have their own bytes.
          if (lstatSync(to, { throwIfNoEntry: false }) !== undefined) {
            const stored = openStored(hash);
            try {
              if (digest(fd) !== hash || digest(stored) !== hash) throw new Error(NOT_STORED);
              same(from);
              unlinkSync(from);
              return;
            } finally {
              closeSync(stored);
            }
          }
          if (process.platform === "win32") {
            const parent = lstatSync(folder, { bigint: true });
            inFolder?.();
            try {
              publishWindowsUpload(from, to, opened, parent);
            } catch {
              throw new Error(NOT_STORED);
            }
          } else {
            // Tests of the same store on systems without the Windows handle operations.
            same(from);
            linkSync(from, to);
            unlinkSync(from);
          }
          inFolder?.();
          same(to);
        } finally {
          closeSync(fd);
        }
      } catch (error) {
        release(hash);
        rmSync(from, { force: true });
        throw error;
      }
    },
    hold(bytes) {
      const hash = createHash("sha256").update(bytes).digest("hex");
      held.set(hash, (held.get(hash) ?? 0) + 1);
      try {
        ready();
        try {
          // With links refused, only a file of one name is taken as stored. The rename below puts
          // a new one in the place of any other, and never writes through a link.
          const found = linksRefused ? lstatSync(path(hash)) : statSync(path(hash));
          const own = !linksRefused || (found.isFile() && found.nlink === 1);
          if (own && found.size === bytes.byteLength) return hash;
        } catch {
          // Not stored yet.
        }
        const temp = join(folder, `.${hash}.${randomUUID()}.tmp`);
        const fd = openSync(temp, "wx", 0o600);
        try {
          writeFileSync(fd, bytes);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        inFolder?.();
        renameSync(temp, path(hash));
        return hash;
      } catch (error) {
        release(hash);
        throw error;
      }
    },
    sweep(used) {
      let names: string[];
      try {
        // Listed and then each removed only in the kept folder: one put in its place since is
        // left as it is, and so is what it holds.
        inFolder?.();
        names = readdirSync(folder);
        inFolder?.();
      } catch {
        return; // Nothing was ever stored.
      }
      let told = false;
      for (const name of names) {
        const stray = name.endsWith(".tmp") && held.size === 0;
        if (stray || (STORED.test(name) && !held.has(name) && !used(name))) {
          try {
            inFolder?.();
          } catch {
            return;
          }
          try {
            remove(join(folder, name));
          } catch {
            // Said without the file's name or the system's words; the next sweep tries it again.
            if (log === undefined) throw new Error(FILE_NOT_REMOVED_LINE);
            if (!told) {
              told = true;
              try {
                log(FILE_NOT_REMOVED_LINE);
              } catch {
                // A log that fails stops nothing: the sweep goes on with the rest.
              }
            }
          }
        }
      }
    },
    copy(hash, to) {
      if (!linksRefused) return copyFileSync(path(hash), to, constants.COPYFILE_FICLONE);
      const from = openStored(hash);
      try {
        const out = openSync(to, "wx", 0o600);
        try {
          const chunk = Buffer.alloc(COPY_CHUNK_BYTES);
          for (let at = 0; ;) {
            const read = readSync(from, chunk, 0, chunk.length, at);
            if (read === 0) break;
            writeFileSync(out, chunk.subarray(0, read));
            at += read;
          }
        } finally {
          closeSync(out);
        }
      } finally {
        closeSync(from);
      }
    },
    read(hash, offset, length) {
      const fd = linksRefused ? openStored(hash) : openSync(path(hash), "r");
      try {
        const bytes = new Uint8Array(length);
        let done = 0;
        while (done < length) {
          const read = readSync(fd, bytes, done, length - done, offset + done);
          if (read === 0) break;
          done += read;
        }
        return bytes.subarray(0, done);
      } finally {
        closeSync(fd);
      }
    },
  };
}

/** Removes each stored file no task holds any more. */
export function sweepUnused(record: EngineRecord, store: FileStore): void {
  store.sweep((hash) => {
    const used = record.readers()["file.used"]?.({ hash });
    return used === undefined || !("value" in used) || used.value === true;
  });
}

/**
 * `task.file`: a handed-over file's bytes, `TASK_FILE_CHUNK_BYTES` at most from `offset`, in
 * base64, with its name, type and size.
 */
export function taskFileReader(record: EngineRecord, store: FileStore): DirectRequest {
  return (payload) => {
    const { taskId, fileId, offset = 0 } = payload;
    if (typeof taskId !== "string" || typeof fileId !== "string") return { refused: "Bad read." };
    if (!Number.isSafeInteger(offset) || (offset as number) < 0) return { refused: "Bad read." };
    const found = record.readers()["file.stored"]?.({ taskId, fileId });
    const row = found && "value" in found ? (found.value as Record<string, unknown> | null) : null;
    if (row === null) return { refused: "That file is not in the task." };
    const size = Number(row.size);
    const from = Math.min(offset as number, size);
    const bytes = store.read(String(row.hash), from, Math.min(TASK_FILE_CHUNK_BYTES, size - from));
    return {
      value: {
        name: row.name,
        type: servedType(String(row.type)),
        size,
        offset: from,
        bytes: Buffer.from(bytes).toString("base64"),
        done: from + bytes.byteLength >= size,
      },
    };
  };
}
