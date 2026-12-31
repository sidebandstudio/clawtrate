// The engine's own store of the files bots hand over: `<home>/files/<sha256>`, one copy of each
// content however many tasks hold it. A file no task holds any more is removed by `sweep`.
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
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
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { DirectRequest } from "../bots/work.ts";
import type { EngineRecord } from "../record.ts";
import { FILE_GONE } from "../wire/frames.ts";
import { FILE_NOT_REMOVED_LINE } from "./file-not-removed.ts";
import { servedType } from "./send-file.ts";

export { FILE_NOT_REMOVED_LINE };

/** A `task.file` read answers at most this many bytes of the file. */
export const TASK_FILE_CHUNK_BYTES = 512 * 1024;

const STORED = /^[0-9a-f]{64}$/;

export interface FileStore {
  /** Stores the bytes, kept from `sweep` until `release`; returns their hash. */
  hold(bytes: Uint8Array): string;
  /**
   * Stores the file at `from`, whose bytes hash to `hash`, by moving it in (`from` must be on the
   * store's disk, and written through to it), and writes its new place through too, where the
   * system can; kept from `sweep` until `release`. One that fails is not kept: what is left at
   * `from` is the caller's, and what was moved is the next sweep's.
   */
  holdFile(from: string, hash: string): Promise<void>;
  /** Where a stored file is on disk. */
  path(hash: string): string;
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
  /** The system the store is on: `process.platform` unless said. */
  platform?: NodeJS.Platform;
  /**
   * Told `FILE_NOT_REMOVED_LINE` once a sweep when a file it removes can't go, and the sweep goes
   * on with the rest, even when this throws. Without it, the sweep throws that line at the first
   * such file.
   */
  log?: (line: string) => void;
  /** The folder in the home the store keeps its files in: `files` unless said. */
  under?: string;
}

/** What a system says that can't write a folder through. Anything else is the disk's own failure. */
const NO_FOLDER_SYNC = new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);

/** Writes a folder's names through to the disk, off the engine's own thread. */
async function syncFolder(path: string): Promise<void> {
  // The store's own folders, which a person may have put elsewhere by a link: it is followed.
  const { O_RDONLY, O_DIRECTORY, O_NONBLOCK } = constants;
  const folder = await open(path, O_RDONLY | O_DIRECTORY | O_NONBLOCK);
  try {
    await folder.sync();
  } catch (error) {
    if (!NO_FOLDER_SYNC.has(String((error as NodeJS.ErrnoException).code))) throw error;
  } finally {
    await folder.close();
  }
}

export function createFileStore(
  home: string,
  { platform = process.platform, log, under = "files" }: FileStoreOptions = {},
): FileStore {
  const folder = join(home, under);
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
  /** Whether the store's own folder is known to be on the disk, in the home. */
  let folderKept = false;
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
    async holdFile(from, hash) {
      const to = path(hash);
      held.set(hash, (held.get(hash) ?? 0) + 1);
      try {
        mkdirSync(folder, { recursive: true });
        renameSync(from, to);
        // Windows opens no folder to write it through.
        if (platform === "win32") return;
        await syncFolder(folder);
        if (!folderKept) await syncFolder(home);
        folderKept = true;
      } catch (error) {
        release(hash);
        throw error;
      }
    },
    hold(bytes) {
      const hash = createHash("sha256").update(bytes).digest("hex");
      held.set(hash, (held.get(hash) ?? 0) + 1);
      try {
        mkdirSync(folder, { recursive: true });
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
    sweep(used) {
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

/** Removes each stored file no task holds any more. Those held are read once for all (#7257). */
export function sweepUnused(record: EngineRecord, store: FileStore): void {
  let used: Set<string> | undefined;
  store.sweep((hash) => (used ??= record.usedFiles()).has(hash));
}

/** What `task.file` says of a file the task doesn't have, or that isn't shown to the one who asks. */
export const NOT_IN_TASK = "That file is not in the task.";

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
    if (row === null) return { refused: NOT_IN_TASK };
    const size = Number(row.size);
    const from = Math.min(offset as number, size);
    let bytes: Uint8Array;
    try {
      bytes = store.read(String(row.hash), from, Math.min(TASK_FILE_CHUNK_BYTES, size - from));
    } catch (error) {
      // Its bytes are no longer in the store: the file is gone, and says so (#3864).
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { refused: FILE_GONE };
      throw error;
    }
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
