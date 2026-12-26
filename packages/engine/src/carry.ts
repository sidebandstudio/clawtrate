// Files carried over the link between a home and a machine bots work on (`remote.ts`, `work.ts`),
// the same way in either direction. The sender reads each file a part at a time, and sends the next
// once the other side has taken the last. The receiver keeps them in a private folder of its own,
// never where a bot can see them, and gives each only once it is whole: every byte of the size and
// hash it was named with. Neither side knows here whose files they are or where they go.
import { createHash, type Hash } from "node:crypto";
import { closeSync, rmSync, writeFileSync } from "node:fs";
import {
  confirmFolders,
  confirmNewFile,
  type Folder,
  hashText,
  openNewFile,
  readSteadyBytes,
} from "./bots/files.ts";
import { freeBytes } from "./record-copy.ts";
import { nameRefusal } from "./tools/put.ts";
import { MAX_MESSAGE_FILES, MAX_SENT_FILE_BYTES } from "./wire/frames.ts";

/** One part, before base64: with it a frame stays within what either side takes from a socket. */
export const CARRY_PART_BYTES = 1024 * 1024;
/** The files carried together add up to at most this many bytes. */
export const MAX_CARRY_BYTES = 64 * 1024 * 1024;
/** A file's type is at most this many characters. */
const TYPE_CHARS = 255;
const HASH = /^[0-9a-f]{64}$/;
/** A file's id, as an engine makes it: a UUID, so it names a file of the receiver's own safely. */
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** A file as it is named before its bytes come. */
export interface CarriedFile {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly hash: string;
}

/** A file to send: its bytes from `offset`, fewer at its end. */
export interface FileToCarry extends CarriedFile {
  read(offset: number, length: number): Uint8Array;
}

const NOT_CARRIED = ["not-whole", "no-room", "not-placed", "changed"] as const;
/**
 * Why files didn't arrive: one wasn't whole, there is no room for it, it couldn't be put there, or
 * it isn't the file it was where it comes from.
 */
export type NotCarried = (typeof NOT_CARRIED)[number];

/** Files that didn't arrive: why, and the file it was for. */
export class NotCarriedError extends Error {
  readonly why: NotCarried;
  readonly fileId: string;

  constructor(why: NotCarried, fileId: string) {
    super("The files did not arrive.");
    this.why = why;
    this.fileId = fileId;
  }
}

/** The error the other side names, for one of `files`; undefined for anything else. */
export function notCarriedOf(said: unknown): NotCarriedError | undefined {
  if (typeof said !== "object" || said === null) return undefined;
  const { why, fileId } = said as Record<string, unknown>;
  if (!NOT_CARRIED.includes(why as NotCarried) || typeof fileId !== "string") return undefined;
  return new NotCarriedError(why as NotCarried, fileId);
}

/** A system's error as files it writes reports it: a full disk, or `otherwise`. */
export function writeFailed(error: unknown, otherwise: NotCarried, fileId: string) {
  if (error instanceof NotCarriedError) return error;
  const { code } = error as NodeJS.ErrnoException;
  return new NotCarriedError(
    code === "ENOSPC" || code === "EDQUOT" ? "no-room" : otherwise,
    fileId,
  );
}

/** The files the other side names, or undefined when they aren't ones this side takes together. */
export function carriedFilesOf(value: unknown): CarriedFile[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MESSAGE_FILES) {
    return undefined;
  }
  const files: CarriedFile[] = [];
  let total = 0;
  for (const each of value as unknown[]) {
    if (typeof each !== "object" || each === null) return undefined;
    const { id, name, type, size, hash } = each as Record<string, unknown>;
    const fits =
      typeof id === "string" &&
      ID.test(id) &&
      !files.some((file) => file.id === id) &&
      nameRefusal(name) === undefined &&
      typeof type === "string" &&
      type.length <= TYPE_CHARS &&
      Number.isSafeInteger(size) &&
      (size as number) >= 0 &&
      (size as number) <= MAX_SENT_FILE_BYTES &&
      typeof hash === "string" &&
      HASH.test(hash);
    if (!fits) return undefined;
    total += size as number;
    files.push({ id, name: name as string, type, size: size as number, hash });
  }
  return total <= MAX_CARRY_BYTES ? files : undefined;
}

/**
 * Sends the file's bytes in order with `part`, each once the one before was taken. `part` stops
 * waiting by itself; `signal` is read before each. What was read short is the receiver's to refuse.
 */
export async function sendParts(
  file: FileToCarry,
  part: (offset: number, bytes: string) => Promise<unknown>,
  signal: AbortSignal,
): Promise<void> {
  for (let offset = 0; offset < file.size;) {
    signal.throwIfAborted();
    const bytes = file.read(offset, Math.min(CARRY_PART_BYTES, file.size - offset));
    if (bytes.byteLength === 0) return;
    await part(offset, Buffer.from(bytes).toString("base64"));
    offset += bytes.byteLength;
  }
}

/** Files coming in, in the order they were named. A part or an end refused leaves nothing of them. */
export interface Receiving {
  /** Takes the next part: of the file under way, from where its last one ended. */
  part(id: unknown, offset: unknown, bytes: unknown): void;
  /**
   * What reads each file, by its id, once all of them are whole: every read is checked to be the
   * bytes it was named with, and from the file that came.
   */
  whole(): (id: string) => Uint8Array;
  /** Removes all that came. */
  drop(): void;
}

/**
 * Takes `files` into the last of `folders`, a new one with nothing in it, and removes it at the
 * end. Each part is written only while those are the same folders and the file is the one it made
 * there. Refused at once when the disk can't hold them twice, as they are here and then where they
 * go.
 */
export function receiveParts(folders: readonly Folder[], files: readonly CarriedFile[]): Receiving {
  const folder = folders.at(-1)!.path;
  let coming: { file: CarriedFile; fd: number; hash: Hash; received: number } | undefined;
  const came = new Set<string>();
  /** Never throws: why the files didn't arrive is what is said, not what went wrong here. */
  const drop = (): void => {
    const fd = coming?.fd;
    coming = undefined;
    came.clear();
    try {
      if (fd !== undefined) closeSync(fd);
    } catch {
      // The folder still goes.
    }
    try {
      // With something else on the way there now, nothing is removed through it.
      confirmFolders(folders.slice(0, -1));
      rmSync(folder, { recursive: true, force: true });
    } catch {
      // Removed at the next start.
    }
  };
  const refusing = <T>(fileId: string, otherwise: NotCarried, take: () => T): T => {
    try {
      return take();
    } catch (error) {
      drop();
      throw writeFailed(error, otherwise, fileId);
    }
  };
  const close = (): void => {
    const { file, fd, hash } = coming!;
    closeSync(fd);
    coming = undefined;
    if (hash.digest("hex") !== file.hash) throw new NotCarriedError("not-whole", file.id);
    came.add(file.id);
  };
  /** Opens the next file, and past each that is empty: no part comes for one. */
  const next = (): void => {
    while (coming === undefined && came.size < files.length) {
      const file = files[came.size]!;
      const fd = openNewFile(folders, file.id);
      coming = { file, fd, hash: createHash("sha256"), received: 0 };
      if (file.size === 0) close();
    }
  };
  const first = files[0]!.id;
  refusing(first, "not-placed", () => {
    let left = freeBytes(folder);
    for (const { id, size } of files) {
      left -= 2 * size;
      if (left < 0) throw new NotCarriedError("no-room", id);
    }
    next();
  });
  return {
    part(id, offset, bytes) {
      refusing(coming?.file.id ?? first, "not-placed", () => {
        if (coming === undefined) throw new NotCarriedError("not-whole", first);
        const { file, fd, hash, received } = coming;
        const data = Buffer.from(typeof bytes === "string" ? bytes : "", "base64");
        const fits =
          id === file.id &&
          offset === received &&
          data.byteLength > 0 &&
          data.byteLength <= CARRY_PART_BYTES &&
          received + data.byteLength <= file.size;
        if (!fits) throw new NotCarriedError("not-whole", file.id);
        confirmNewFile(folders, file.id, fd);
        writeFileSync(fd, data);
        hash.update(data);
        coming.received += data.byteLength;
        if (coming.received === file.size) close();
        next();
      });
    },
    whole() {
      const missing = files.find(({ id }) => !came.has(id));
      if (missing !== undefined) {
        drop();
        throw new NotCarriedError("not-whole", missing.id);
      }
      return (id) => {
        const file = files.find((each) => each.id === id)!;
        const bytes = readSteadyBytes(folders, id, file.size);
        if (bytes === undefined || hashText(bytes) !== file.hash) {
          throw new NotCarriedError("not-whole", id);
        }
        return bytes;
      };
    },
    drop,
  };
}
