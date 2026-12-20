// The engine's own store of the files bots hand over: `<home>/files/<sha256>`, one copy of each
// content however many tasks hold it. A file no task holds any more is removed by `sweep`.
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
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
import { basename, join } from "node:path";
import type { DirectRequest } from "../bots/work.ts";
import type { EngineRecord } from "../record.ts";
import { changeWindowsFile, type WindowsFile } from "./windows-files.ts";
import { storeWindowsBytes } from "./windows-uploads.ts";
import { servedType } from "./send-file.ts";

/** A `task.file` read answers at most this many bytes of the file. */
export const TASK_FILE_CHUNK_BYTES = 512 * 1024;

const STORED = /^[0-9a-f]{64}$/;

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
   * Holds an upload until release. Move the source in from the same disk, or let the
   * caller publish its verified copy. Windows cleanup belongs to the caller that knows
   * the source identities.
   */
  holdFile(from: string | ((to: string) => void), hash: string): void;
  /** Where a stored file is on disk. */
  path(hash: string): string;
  release(hash: string): void;
  /**
   * Removes each stored file `used` says no task holds, and what a stopped write left. One another
   * program holds open on Windows stays, untold, for a later sweep; one that can't go for any other
   * reason stays too, and is told (`FileStoreOptions.log`).
   */
  sweep(used: (hash: string) => boolean, failedCopy?: WindowsFile & { size: number }): void;
  read(hash: string, offset: number, length: number): Uint8Array;
}

export interface FileStoreOptions {
  /** The system the store is on: `process.platform` unless said. */
  platform?: NodeJS.Platform;
  /**
   * Told `FILE_NOT_REMOVED_LINE` once a sweep when a file it removes can't go, and the sweep goes
   * on with the rest, even when this throws. Without it, the sweep throws that line at the first
   * such file.
   */
  log?: (line: string) => void;
}

export function createFileStore(
  home: string,
  { platform = process.platform, log }: FileStoreOptions = {},
): FileStore {
  const folder = join(home, "files");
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
  return {
    release,
    path,
    holdFile(from, hash) {
      const to = path(hash);
      held.set(hash, (held.get(hash) ?? 0) + 1);
      try {
        mkdirSync(folder, { recursive: true });
        if (typeof from === "function") from(to);
        else {
          if (platform === "win32") throw new Error("A Windows upload needs a verified copy.");
          renameSync(from, to);
        }
      } catch (error) {
        release(hash);
        if (typeof from === "string" && platform !== "win32") rmSync(from, { force: true });
        throw error;
      }
    },
    hold(bytes) {
      const hash = createHash("sha256").update(bytes).digest("hex");
      held.set(hash, (held.get(hash) ?? 0) + 1);
      try {
        mkdirSync(folder, { recursive: true });
        if (process.platform === "win32") {
          storeWindowsBytes(path(hash), Buffer.from(bytes), hash);
          return hash;
        }
        try {
          if (statSync(path(hash)).size === bytes.byteLength) return hash;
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
        renameSync(temp, path(hash));
        return hash;
      } catch (error) {
        release(hash);
        throw error;
      }
    },
    sweep(used, failedCopy) {
      if (failedCopy) {
        // This is the only copy the failed upload could have published. Both
        // the original file and its folder must still match at deletion.
        const hash = basename(failedCopy.path);
        if (
          platform !== "win32" ||
          !STORED.test(hash) ||
          path(hash) !== failedCopy.path ||
          held.has(hash) ||
          used(hash)
        )
          return;
        try {
          changeWindowsFile(failedCopy, undefined, { hash, size: failedCopy.size });
        } catch {
          // A later sweep checks references again if the file is still busy.
        }
        return;
      }
      let names: string[];
      try {
        names = readdirSync(folder);
      } catch {
        return; // Nothing was ever stored.
      }
      let told = false;
      for (const name of names) {
        const stray = name.endsWith(".tmp") && held.size === 0;
        if (stray || (STORED.test(name) && !held.has(name) && !used(name))) {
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
    read(hash, offset, length) {
      const fd = openSync(path(hash), "r");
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
export function sweepUnused(
  record: EngineRecord,
  store: FileStore,
  failedCopy?: WindowsFile & { size: number },
): void {
  store.sweep((hash) => {
    const used = record.readers()["file.used"]?.({ hash });
    return used === undefined || !("value" in used) || used.value === true;
  }, failedCopy);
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
