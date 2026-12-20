// An upload belongs to the file and folder made for it. Windows can refuse to move or
// remove that file for as long as another program has it open.
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  rmdirSync,
  writeFileSync,
  type BigIntStats,
} from "node:fs";
import { dirname, join } from "node:path";
import type { FileStore } from "./files.ts";
import { changeWindowsFile, prepareWindowsFiles, type WindowsFile } from "./windows-files.ts";

const RETRIES_PER_MINUTE = 4;
const RETRIES_PER_FILE = 10;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const NOT_OPEN = "That upload is not open.";

const entry = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const identity = ({ dev, ino, birthtimeNs }: BigIntStats): string => `${dev}:${ino}:${birthtimeNs}`;
const folderId = (path: string) => {
  const info = entry(path);
  return info?.isDirectory() && info.birthtimeNs !== 0n ? identity(info) : undefined;
};
const fileId = (info: BigIntStats | undefined) =>
  info?.isFile() && info.nlink === 1n && info.birthtimeNs !== 0n ? identity(info) : undefined;

export type WindowsUpload = WindowsFile;

// The random id carries a fingerprint of both identities. A restart can check it without
// following a link, reading any bytes, or treating an old UUID alone as permission to delete.
function nameOf(nonce: string, original: Pick<WindowsUpload, "folder" | "file">): string {
  const tag = createHash("sha256")
    .update(`${nonce}:${original.folder}:${original.file}`)
    .digest("base64url");
  return `${nonce}.${tag}`;
}

function ownedEntry({ path, folder, file }: WindowsFile) {
  if (folderId(dirname(path)) !== folder) return;
  const info = entry(path);
  return fileId(info) === file ? info : undefined;
}

function readVerified(upload: WindowsUpload, bytes: Buffer, hash: string): void {
  const size = bytes.length;
  if (!ownedEntry(upload)) throw new Error(NOT_OPEN);
  const fd = openSync(upload.path, "r");
  try {
    const info = fstatSync(fd, { bigint: true });
    if (fileId(info) !== upload.file || info.size !== BigInt(size) || !ownedEntry(upload))
      throw new Error(NOT_OPEN);
    let done = 0;
    while (done < size) {
      const count = readSync(fd, bytes, done, size - done, null);
      if (!count) throw new Error(NOT_OPEN);
      done += count;
    }
    if (
      createHash("sha256").update(bytes).digest("hex") !== hash ||
      fstatSync(fd, { bigint: true }).size !== info.size ||
      !ownedEntry(upload)
    )
      throw new Error(NOT_OPEN);
  } finally {
    closeSync(fd);
  }
}

// The engine holds this hash until the caller records the file. A direct write
// already has the final bytes in memory. Only a staged upload needs a move.
export function storeWindowsBytes(
  to: string,
  bytes: Buffer,
  hash: string,
  staging?: {
    create(): WindowsUpload;
    discard(upload: WindowsUpload, size: number): boolean;
    publishing(file: WindowsFile): void;
  },
): void {
  const folder = folderId(dirname(to));
  if (!folder) throw new Error(NOT_OPEN);
  const existing = entry(to);
  if (existing) {
    const file = fileId(existing);
    if (!file) throw new Error(NOT_OPEN);
    return readVerified({ path: to, folder, file }, bytes, hash);
  }

  if (!staging) {
    // Create exclusively, even if a file arrived after entry(). The caller cannot
    // record the hash until the write and readback both succeed. An interrupted
    // write is unreferenced and belongs to the store's ordinary sweep.
    const fd = openSync(to, "wx", 0o600);
    let file: string | undefined;
    try {
      file = fileId(fstatSync(fd, { bigint: true }));
      if (!file || !ownedEntry({ path: to, file, folder })) throw new Error(NOT_OPEN);
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return readVerified({ path: to, folder, file }, bytes, hash);
  }

  const candidate = staging.create();
  const published = { path: to, folder, file: candidate.file };
  try {
    append(candidate, bytes, true);
    // If the reply is lost, only the original identity can authorize a sweep.
    staging.publishing(published);
    const moved = changeWindowsFile(candidate, { path: to, folder }, { hash, size: bytes.length });
    if (!moved) throw new Error(NOT_OPEN);
    published.file = moved;
  } catch (error) {
    staging.discard(candidate, bytes.length);
    throw error;
  }
  // After the move only a reference-aware store sweep can delete the hash. Even
  // if this read fails, another task may successfully reuse it before a retry.
  readVerified(published, bytes, hash);
}

function emptyFile(path: string, folder: string): WindowsFile {
  const fd = openSync(path, "wx", 0o600);
  try {
    const file = fileId(fstatSync(fd, { bigint: true }));
    if (!file || folderId(dirname(path)) !== folder) throw new Error(NOT_OPEN);
    return { path, folder, file };
  } finally {
    closeSync(fd);
  }
}

function append(upload: WindowsFile, bytes: Buffer, flush = false): void {
  if (!ownedEntry(upload)) throw new Error(NOT_OPEN);
  // Never recreate a missing file. Check the handle as well as the name.
  const fd = openSync(upload.path, constants.O_WRONLY | constants.O_APPEND);
  try {
    if (fileId(fstatSync(fd, { bigint: true })) !== upload.file || !ownedEntry(upload))
      throw new Error(NOT_OPEN);
    writeFileSync(fd, bytes);
    if (flush) fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function windowsUploads(home: string, maxRetriesQueued: number) {
  // Only the retry queue holds paths. All bytes still on disk count, including those that
  // no longer have a retry, and no retry holds a connection or any upload data.
  type Pending = WindowsUpload & { movedTo?: string };
  const busy: { upload: Pending; remaining: number; size: number }[] = [];
  let waiting = 0;
  const keep = (upload: Pending, size: number, remaining: number) => {
    waiting += size;
    if (remaining && busy.length < maxRetriesQueued) busy.push({ upload, remaining, size });
  };
  const discard = (upload: Pending, size: number, remaining = RETRIES_PER_FILE): boolean => {
    // Start with the bytes already received. Even looking up a busy file or its
    // parent can fail, including on the very first attempt to remove it.
    try {
      // A lost reply can leave the same file under either name. Check the old
      // name first in case the move is still in flight. Keep one retry and charge.
      let info = ownedEntry(upload);
      if (!info && upload.movedTo) {
        upload = { path: upload.movedTo, folder: upload.folder, file: upload.file };
        info = ownedEntry(upload);
      }
      if (!info) return false;
      size = Number(info.size);
      changeWindowsFile(upload);
      return true;
    } catch {
      // Keep the last known charge until we can check the file again. The
      // Windows helper bounds the wait for its own failure across the batch.
    }
    keep(upload, size, remaining);
    return false;
  };
  let nextScan: "count" | "reclaim" | undefined;
  const retry = () => {
    // One scan per minute on demand. If the queue gets this minute's retries,
    // the scan may still finish the startup count without attempting removals.
    nextScan = busy.length === 0 ? "reclaim" : "count";
    for (const { upload, remaining, size } of busy.splice(0, RETRIES_PER_MINUTE)) {
      waiting -= size;
      discard(upload, size, remaining - 1);
    }
  };

  const usual = join(home, "uploads");
  let folder = usual;
  let parent: string | undefined;
  const removeEmpty = (path: string, original: string) => {
    try {
      if (folderId(path) === original) rmdirSync(path);
    } catch {
      // A busy or nonempty folder stays. Never remove its contents recursively.
    }
  };

  const startup = new AbortController();
  let recovering = false;
  // Wait only when the scan finds an abandoned file. A cold start must not
  // hold up the engine or use a file operation's shorter deadline.
  function startRecovery(): "reclaim" | "count" | "waiting" {
    const resume = (mode: "reclaim" | "count") => {
      recovering = false;
      if (!startup.signal.aborted) accounted = scan(mode);
    };
    try {
      const ready = prepareWindowsFiles(startup.signal);
      if (!ready) return "reclaim";
      // Nothing has been discarded or admitted yet. Check all names and
      // identities again after the wait, even on a launch failure.
      recovering = true;
      void ready.then(
        () => resume("reclaim"),
        () => resume("count"),
      );
      return "waiting";
    } catch {
      return "count";
    }
  }

  // At startup check every abandoned upload. At the limit, use an otherwise idle
  // minute's four retries to reclaim space from files outside the queue. Rotate so a
  // permanent lock can't hide a released file, and never touch a live upload.
  let cursor = 0;
  function scan(mode: "startup" | "count" | "reclaim", open?: ReadonlyMap<string, unknown>) {
    let index = 0;
    let nextCursor = cursor;
    let complete = true;
    function inspect<T>(read: () => T): T | undefined {
      try {
        return read();
      } catch {
        complete = false;
        return undefined;
      }
    }
    for (const name of inspect(() => readdirSync(home)) ?? []) {
      if (name !== "uploads" && !(name.startsWith("uploads-") && UUID.test(name.slice(8))))
        continue;
      const path = join(home, name);
      const original = inspect(() => folderId(path));
      if (!original) continue;
      const names = inspect(() => readdirSync(path));
      if (!names) continue;
      let owned = false;
      for (const id of names) {
        const nonce = id.slice(0, 36);
        if (!UUID.test(nonce) || id[36] !== ".") continue;
        if (inspect(() => folderId(path)) !== original) {
          complete = false;
          break;
        }
        const source = join(path, id);
        const info = inspect(() => entry(source));
        const file = fileId(info);
        if (!info || !file || open?.has(id)) continue;
        const upload = { path: source, folder: original, file };
        if (id !== nameOf(nonce, upload)) continue;
        owned = true;
        const size = Number(info.size);
        if (mode === "startup") {
          const action = startRecovery();
          if (action === "waiting") return false;
          mode = action;
        }
        if (!open) {
          if (mode === "reclaim") discard(upload, size);
          else keep(upload, size, RETRIES_PER_FILE);
        } else if (mode === "count") {
          // The queue retains its charge even if a file has disappeared since
          // the last retry. Count a visible queued file just once, at its new size.
          const queued = busy.find((item) => item.upload.path === source);
          if (queued) {
            waiting -= queued.size;
            queued.size = size;
          }
          waiting += size;
        } else {
          if (index >= cursor && index < cursor + RETRIES_PER_MINUTE) {
            // Only a file left in place occupies a slot on the next pass.
            if (!discard(upload, size, 0)) nextCursor++;
          } else waiting += size;
          index++;
        }
      }
      if (!open && (path === usual || owned)) removeEmpty(path, original);
    }
    cursor = cursor + RETRIES_PER_MINUTE < index ? nextCursor : 0;
    return complete;
  }
  let accounted = scan("startup");

  function fits(room: number, open: ReadonlyMap<string, unknown>): boolean {
    if (recovering) return false;
    const reclaim = nextScan === "reclaim" && !busy.length;
    if (room >= 0 && nextScan && (!accounted || (reclaim && waiting > room))) {
      nextScan = undefined;
      const before = waiting;
      waiting = busy.reduce((sum, item) => sum + item.size, 0);
      // Only a full scan establishes the initial count. Later partial scans
      // cannot establish that a previously charged file is gone.
      if (scan(reclaim ? "reclaim" : "count", open)) accounted = true;
      else waiting = Math.max(before, waiting);
    }
    return accounted && waiting <= room;
  }

  function close(): void {
    startup.abort();
    if (folder !== usual && parent) removeEmpty(folder, parent);
  }

  function create(): WindowsUpload {
    if (!parent || !entry(folder)) {
      try {
        mkdirSync(folder);
      } catch (error) {
        // An old folder may contain unrelated files or have different access
        // rules. Only use a folder we just made under the private home.
        if (parent || folder !== usual) throw error;
        folder = join(home, `uploads-${randomUUID()}`);
        mkdirSync(folder);
      }
      parent = folderId(folder);
    }
    if (!parent || folderId(folder) !== parent) throw new Error(NOT_OPEN);
    const nonce = randomUUID();
    const original = emptyFile(join(folder, nonce), parent);
    const path = join(folder, nameOf(nonce, original));
    // Only an empty file can be left without its fingerprint.
    changeWindowsFile(original, { path, folder: parent });
    return { ...original, path };
  }

  function store(
    upload: WindowsUpload,
    files: FileStore,
    size: number,
    hash: string,
    sweepFailed: (file: WindowsFile) => void,
  ) {
    // Claim the source before reading it. A reader may prevent the move, and even a
    // successful move may have carried different bytes. Only the verified private copy
    // in memory goes to the store, never the file a writer can still have open.
    let source: Pending = upload;
    const bytes = Buffer.alloc(size);
    let removed: boolean;
    try {
      if (!ownedEntry(upload)) throw new Error(NOT_OPEN);
      const path = join(folder, nameOf(randomUUID(), upload));
      source = { ...upload, movedTo: path };
      changeWindowsFile(upload, { path, folder: upload.folder });
      source = { ...upload, path };
      readVerified(source, bytes, hash);
    } finally {
      removed = discard(source, size);
    }
    if (!removed) throw new Error(NOT_OPEN);

    // A move can succeed before the reply or the final read fails. Once the
    // store has released its hold, let it check for other references. Never
    // put a published path in the staging retry queue.
    let published: WindowsFile | undefined;
    try {
      files.holdFile(
        (to) =>
          storeWindowsBytes(to, bytes, hash, {
            create,
            discard,
            publishing: (file) => {
              published = file;
            },
          }),
        hash,
      );
    } catch (error) {
      if (published && ownedEntry(published)) sweepFailed(published);
      throw error;
    }
  }

  return { create, append, store, discard, retry, fits, close };
}
