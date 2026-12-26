// The files added to a message in the app's window and not sent yet: in memory, and each on this
// device's disk too, so it is there again after the app ended.
import {
  AttachmentStore,
  attachmentInfoOf,
  MAX_PENDING_ATTACHMENTS,
  type AttachmentInfo,
  type BridgeCommand,
} from "@clawtrate/core";
import { ENGINE_ATTACHMENTS } from "@clawtrate/engine-client";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
} from "node:fs";
import { mkdir, open, rename } from "node:fs/promises";
import { join } from "node:path";

/** How long a file is kept on the disk, as words typed and not sent are. */
export const KEPT_FILE_MS = 30 * 24 * 60 * 60_000;
/** The ids this app makes, which name the files. The person's own name for one never does. */
const NAME = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** One that is still being written. Found at a start, it never was whole. */
const PART = ".part";

/** What stands ahead of a file's bytes, as one line. */
type Head = { info: AttachmentInfo; at: number; sha256: string; homeId?: string };
/** More than the longest such line: a name of 255 characters, each written as six. */
const MAX_HEAD_BYTES = 8_192;
const digestOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The file at `path` and what it says it is; null for one that isn't whole. */
function headOf(path: string): { head: Head; from: number } | null {
  let file: number | undefined;
  try {
    file = openSync(path, "r");
    const start = Buffer.alloc(MAX_HEAD_BYTES);
    const from = 1 + start.subarray(0, readSync(file, start, 0, MAX_HEAD_BYTES, 0)).indexOf("\n");
    if (from === 0) return null;
    const head = JSON.parse(start.toString("utf8", 0, from)) as Head;
    if (typeof head.at !== "number") return null;
    head.info = attachmentInfoOf(head.info);
    return fstatSync(file).size === from + head.info.sizeBytes ? { head, from } : null;
  } catch {
    return null;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

type Held = NonNullable<ReturnType<AttachmentStore["held"]>>;
/** The files kept in the folder `dir`, each whole under its id, with those there from before. */
function filesIn(dir: string) {
  const stored = new Map<string, { bytes: number; at: number }>();
  /** The one being written; null once it was let go meanwhile. */
  let writes: string | null = null;
  const names = () => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  const remove = (name: string) => {
    try {
      rmSync(join(dir, name), { force: true });
    } catch {
      // The next start removes it: nothing names it any more.
    }
  };
  const forget = (id: string) => {
    if (writes === id) writes = null;
    stored.delete(id);
    if (NAME.test(id)) remove(id);
  };
  /** The folder holds no more than waits in memory at most. */
  const hasRoom = (bytes: number) => {
    let used = bytes;
    for (const each of stored.values()) used += each.bytes;
    return stored.size < MAX_PENDING_ATTACHMENTS && used <= ENGINE_ATTACHMENTS.maxTotalBytes;
  };
  for (const name of names()) {
    if (name.endsWith(PART)) remove(name);
    else if (NAME.test(name)) {
      const head = headOf(join(dir, name))?.head;
      if (head?.info.id === name) stored.set(name, { bytes: head.info.sizeBytes, at: head.at });
    }
  }
  return {
    has: (id: string) => stored.has(id),
    forget,
    /** Writes one whole or not at all, and nothing else goes for it. */
    async write({ info, content, homeId }: Held): Promise<void> {
      const { id } = info;
      if (stored.has(id) || !NAME.test(id) || !hasRoom(info.sizeBytes)) return;
      const path = join(dir, id);
      const letGo = () => writes !== id;
      writes = id;
      try {
        const bytes = Buffer.from(content, "base64");
        const at = Date.now();
        const head: Head = { info, at, sha256: digestOf(bytes), ...(homeId && { homeId }) };
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const part = await open(path + PART, "w", 0o600);
        try {
          await part.writeFile(`${JSON.stringify(head)}\n`);
          await part.writeFile(bytes);
          await part.sync();
        } finally {
          await part.close();
        }
        if (letGo()) return;
        await rename(path + PART, path);
        // Let go in that very moment, it goes from there.
        if (letGo()) remove(id);
        else stored.set(id, { bytes: info.sizeBytes, at });
      } catch {
        // No room, or no such folder: it waits in memory alone.
      } finally {
        writes = null;
        remove(id + PART);
      }
    },
    /** One as it was written; null for one that isn't any more, which goes. */
    read(id: string): Held | null {
      const path = join(dir, id);
      const found = headOf(path);
      try {
        if (found !== null) {
          const { info, sha256, homeId } = found.head;
          const bytes = readFileSync(path).subarray(found.from);
          if (digestOf(bytes) === sha256)
            return { info, content: bytes.toString("base64"), ...(homeId && { homeId }) };
        }
      } catch {
        // Not to be read: gone.
      }
      forget(id);
      return null;
    },
    /** Removes all but those `named`, those a page has now (`held`) and any from too long ago. */
    sweep(named: readonly string[], held: (id: string) => boolean) {
      const since = Date.now() - KEPT_FILE_MS;
      for (const id of names()) {
        // One a page has may not be named yet.
        if (!NAME.test(id) || held(id) || writes === id) continue;
        if (!named.includes(id) || (stored.get(id)?.at ?? 0) < since) forget(id);
      }
    },
  };
}

/**
 * Holds them with no time limit: each stays until it is sent, taken off or let go with its draft,
 * and what is left goes from memory with the page that added it (`releasePage`). One the page had
 * written to the disk (`store`) outlives that and the app: it is known by its id again, and read
 * back once a message needs it (`bring`).
 */
export class WindowFiles extends AttachmentStore {
  private disk: ReturnType<typeof filesIn> | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor() {
    super({ newId: randomUUID, ...ENGINE_ATTACHMENTS, ttlMs: Infinity });
  }

  /** Keeps them in the folder `dir` too from now on. */
  keepIn(dir: string): void {
    this.disk = filesIn(dir);
  }

  /** Writes these to the disk, one after another, and answers those that are there by then. */
  async store(ids: readonly string[]): Promise<string[]> {
    const before = this.writing;
    this.writing = (async () => {
      await before;
      for (const id of ids) {
        const file = this.held(id);
        if (file) await this.disk?.write(file);
      }
    })();
    await this.writing;
    return ids.filter((id) => this.disk?.has(id));
  }

  /** Holds these in memory again for a message of `page`. One that is damaged is gone. */
  bring(ids: readonly string[], page: number): void {
    for (const id of ids) {
      if (!this.disk?.has(id) || this.held(id)) continue;
      const file = this.disk.read(id);
      if (file) this.holdAgain(file.info, file.content, file.homeId, page);
    }
  }

  /** As a page starts: what no draft and no kept message names (`named`) goes from the disk. */
  sweepDisk(named: readonly string[]): void {
    this.disk?.sweep(named, (id) => this.held(id) !== undefined);
  }

  override missing(ids: readonly string[]): string[] {
    return super.missing(ids).filter((id) => !this.disk?.has(id));
  }

  override renew(ids: readonly string[]): string[] {
    return super.renew(ids).filter((id) => !this.disk?.has(id));
  }

  /** Sent, taken off or let go: from the disk as well. */
  override release(ids: readonly string[]): void {
    super.release(ids);
    for (const id of ids) this.disk?.forget(id);
  }
}

export const windowFiles = (): WindowFiles => new WindowFiles();

/**
 * Answers a window's word about the files it added, which this app holds whichever computer is in
 * use by now: that it still shows them, that they go to the disk too, which its drafts name as it
 * starts, or, with another computer in use than theirs (`elsewhere`), that it lets them go.
 * Undefined for anything else, which the session answers.
 */
export function answerWaitingFiles(
  command: BridgeCommand,
  store: AttachmentStore,
  elsewhere: (ids: readonly string[]) => boolean,
): { answer: string[] | undefined | Promise<string[]> } | undefined {
  switch (command.type) {
    case "keepAttachments":
      return { answer: store.renew(command.attachmentIds) };
    case "storeAttachments":
      return { answer: store instanceof WindowFiles ? store.store(command.attachmentIds) : [] };
    case "sweepAttachments":
      if (store instanceof WindowFiles) store.sweepDisk(command.attachmentIds);
      return { answer: undefined };
    case "releaseAttachments":
      if (!elsewhere(command.attachmentIds)) return undefined;
      store.release(command.attachmentIds);
      return { answer: undefined };
    default:
      return undefined;
  }
}
