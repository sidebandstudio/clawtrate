// The files added to a message in the app's window and not sent yet: in memory, and each on this
// device's disk too, so it is there again after the app ended.
import {
  AttachmentStore,
  attachmentInfoOf,
  MAX_PENDING_ATTACHMENTS,
  type AttachmentInfo,
  type BridgeCommand,
  type OutgoingAttachment,
  type StoredAttachments,
} from "@clawtrate/core";
import { ENGINE_ATTACHMENTS } from "@clawtrate/engine-client";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { mkdir, open, rename } from "node:fs/promises";
import { join } from "node:path";

/** Why a message doesn't go while a file of it on the disk can't be read; its name where known. */
const notReadNow = (name = "A file") => `${name} can't be read right now. Try again in a moment.`;
const DAY_MS = 24 * 60 * 60_000;
/** How long a file is kept on the disk, as words typed and not sent are. */
export const KEPT_FILE_MS = 30 * DAY_MS;
/** The ids this app makes, which name the files. The person's own name for one never does. */
const NAME = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** A write may be interrupted after the last byte but before the rename. */
const PART = ".part";
const idOf = (name: string) => (name.endsWith(PART) ? name.slice(0, -PART.length) : name);

/** What stands ahead of a file's bytes, as one line. */
type Head = { info: AttachmentInfo; at: number; sha256: string; homeId?: string };
/** More than the longest such line: a name of 255 characters, each written as six. */
const MAX_HEAD_BYTES = 8_192;
const digestOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function parsed(line: string): Head | null {
  try {
    const head = JSON.parse(line) as Head;
    return typeof head.at === "number" ? { ...head, info: attachmentInfoOf(head.info) } : null;
  } catch {
    return null;
  }
}
/**
 * What the copy at `path` says it is, where its bytes begin and how long it is; null for one that
 * doesn't say. Throws when it can't be read.
 */
function begun(path: string): { head: Head; from: number; size: number } | null {
  if (!lstatSync(path).isFile()) return null;
  const file = openSync(path, "r");
  try {
    const start = Buffer.alloc(MAX_HEAD_BYTES);
    const from = 1 + start.subarray(0, readSync(file, start, 0, MAX_HEAD_BYTES, 0)).indexOf("\n");
    const { size } = fstatSync(file);
    const head = from === 0 ? null : parsed(start.toString("utf8", 0, from));
    return head && { head, from, size };
  } finally {
    closeSync(file);
  }
}
/** The same of the file `id`, null for one that is damaged. */
function headOf(path: string, id: string) {
  const found = begun(path);
  if (found?.head.info.id !== id) return null;
  return found.size === found.from + found.head.info.sizeBytes ? found : null;
}

/** A complete copy has its own id, the expected length and the exact bytes that were saved. */
function wholeFile(path: string, id: string) {
  const found = headOf(path, id);
  if (!found || found.head.info.sizeBytes > ENGINE_ATTACHMENTS.ceiling.bytes) return null;
  const bytes = readFileSync(path).subarray(found.from);
  return digestOf(bytes) === found.head.sha256 ? { head: found.head, bytes } : null;
}
/**
 * Whether a file or folder that couldn't be read isn't there. Any other error says nothing of it:
 * another program, such as a virus scanner, can hold one for a moment.
 */
const isGone = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as { code?: string } | null)?.code ?? "");

type Held = NonNullable<ReturnType<AttachmentStore["held"]>>;
/** Whether a write failed as the disk, or the person's share of it, is used up. */
const isFull = (error: unknown) =>
  ["ENOSPC", "EDQUOT"].includes((error as { code?: string } | null)?.code ?? "");

/** `unchecked`: under its first name alone, and its bytes weren't looked at yet. */
type Stored = {
  bytes: number;
  at: number;
  name?: string;
  part?: true;
  unchecked?: true;
  unnamed?: true;
};

/**
 * The files kept in the folder `dir`, each whole under its id, with those there from before. Only
 * `forget`, for one that was sent or taken off, and `sweep` remove any.
 */
function filesIn(dir: string) {
  // A temporary lock can keep a complete copy under its first name until the next start.
  const stored = new Map<string, Stored>();
  const pathOf = (id: string, part = false) => join(dir, part ? id + PART : id);
  /** The one being written; null once it was let go meanwhile. */
  let writes: string | null = null;
  /** Something here couldn't be listed or read since the start: until the next, nothing is swept. */
  let unsure = false;
  /** Until the first successful listing, skip files already found damaged by direct reads. */
  const damaged = new Set<string>();
  const remove = (path: string) => {
    try {
      rmSync(path, { force: true });
    } catch {
      // Leave the copy in place if the disk refuses removal.
    }
  };
  const forget = (id: string) => {
    if (writes === id) writes = null;
    if (NAME.test(id)) for (const part of [false, true]) remove(pathOf(id, part));
    stored.delete(id);
    damaged.delete(id);
  };
  /** The folder holds no more than waits in memory at most, but for what no message names. */
  const hasRoom = (bytes: number) => {
    const named = [...stored.values()].filter(({ unnamed }) => !unnamed);
    const used = named.reduce((sum, each) => sum + each.bytes, bytes);
    return named.length < MAX_PENDING_ATTACHMENTS && used <= ENGINE_ATTACHMENTS.maxTotalBytes;
  };
  /**
   * What the copy at one of its names takes up, and since when; null for a damaged one or none.
   * `checks`: whether one under its first name is read whole for that.
   */
  const sizeUp = (id: string, part: boolean, checks: boolean): Stored | null => {
    const path = pathOf(id, part);
    // The name on the disk as it is, while a read or the rename is blocked.
    const pending = part ? { part: true as const } : {};
    try {
      const head = (part && checks ? wholeFile(path, id) : headOf(path, id))?.head;
      return head
        ? { bytes: head.info.sizeBytes, at: head.at, name: head.info.fileName, ...pending }
        : null;
    } catch (error) {
      if (isGone(error)) return null;
    }
    unsure = true;
    try {
      const { size, mtimeMs } = statSync(path);
      return { bytes: size, at: mtimeMs, ...pending };
    } catch (error) {
      return isGone(error) ? null : { bytes: 0, at: Date.now(), ...pending };
    }
  };
  /** Looks for one from before under both its names. */
  const find = (id: string, checks = true): boolean => {
    if (!NAME.test(id) || id === writes || damaged.has(id)) return false;
    let found = sizeUp(id, false, checks);
    if (!found) {
      found = sizeUp(id, true, checks);
      if (found?.name !== undefined && !checks) found.unchecked = true;
      else if (found?.name !== undefined)
        try {
          renameSync(pathOf(id, true), pathOf(id));
          delete found.part;
        } catch {
          // It stays under its first name until the next start.
        }
    }
    if (found) stored.set(id, found);
    else stored.delete(id);
    return found !== null;
  };
  /** Whether the folder was read for those from before. */
  let looked = false;
  const look = () => {
    if (looked) return;
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch (error) {
      if (!isGone(error)) {
        unsure = true;
        return;
      }
    }
    looked = true;
    // A start takes no longer for what nothing asks for: `has` checks one once something does.
    for (const id of new Set(names.map(idOf))) if (!stored.has(id)) find(id, false);
    damaged.clear();
  };
  const has = (id: string) => {
    look();
    const file = stored.get(id);
    return file?.unchecked || (!file && !looked) ? find(id) : file !== undefined;
  };
  look();
  return {
    has,
    /** The person's name for one, where it could be read. */
    nameOf: (id: string) => stored.get(id)?.name,
    forget,
    /** Writes one whole or not at all, and nothing else goes for it: "full" when the disk is. */
    async write({ info, content, homeId }: Held): Promise<"full" | void> {
      const { id } = info;
      if (has(id) || !NAME.test(id) || !hasRoom(info.sizeBytes)) return;
      const letGo = () => writes !== id;
      writes = id;
      let whole = false;
      try {
        const bytes = Buffer.from(content, "base64");
        const at = Date.now();
        const head: Head = { info, at, sha256: digestOf(bytes), ...(homeId && { homeId }) };
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const part = await open(pathOf(id, true), "w", 0o600);
        try {
          await part.writeFile(`${JSON.stringify(head)}\n`);
          await part.writeFile(bytes);
          await part.sync();
        } finally {
          await part.close();
        }
        if (letGo()) return;
        const saved: Stored = { bytes: info.sizeBytes, at, name: info.fileName };
        const renamed = await rename(pathOf(id, true), pathOf(id)).then(
          () => true,
          (error: unknown) => {
            if (isGone(error)) throw error;
            return false;
          },
        );
        whole = true;
        damaged.delete(id);
        // Let go in that very moment, it goes from there.
        if (letGo()) forget(id);
        else stored.set(id, { ...saved, ...(!renamed && { part: true as const }) });
      } catch (error) {
        // No room, or no such folder: it waits in memory alone.
        if (isFull(error)) return "full";
      } finally {
        writes = null;
        if (!whole) remove(pathOf(id, true));
      }
    },
    /** One as it was written; null for one that isn't, or can't be read just now. */
    read(id: string): Held | null {
      const first = stored.get(id)?.part === true;
      let unread = false;
      for (const part of [first, !first])
        try {
          const found = wholeFile(pathOf(id, part), id);
          if (found === null) continue;
          const { info, homeId } = found.head;
          return { info, content: found.bytes.toString("base64"), ...(homeId && { homeId }) };
        } catch (error) {
          if (!isGone(error)) unread = unsure = true;
        }
      if (unread) return null;
      if (!looked) damaged.add(id);
      stored.delete(id);
      return null;
    },
    /**
     * As a page starts, with what its drafts and kept messages name, and what it has now (`held`).
     * A lost reference can be the only thing missing after a crash, so only named files expire. Of
     * the others goes what can't be the last complete copy of a file: a second one of the very same
     * bytes, and a write that was interrupted 24 hours ago or more. If a read or listing failed, this
     * start removes nothing.
     */
    sweep(named: readonly string[], held: (id: string) => boolean) {
      look();
      const now = Date.now();
      const gone: string[] = [];
      for (const [id, file] of stored) {
        delete file.unnamed;
        if (!named.includes(id) && !held(id)) file.unnamed = true;
      }
      try {
        const names = existsSync(dir) ? readdirSync(dir) : [];
        for (const name of names) {
          const [id, path] = [idOf(name), join(dir, name)];
          if (!NAME.test(id) || !named.includes(id) || id === writes || held(id)) continue;
          const stat = lstatSync(path);
          if (!stat.isFile()) continue;
          const found = headOf(path, id);
          const second = name !== id && names.includes(id) && wholeFile(pathOf(id), id) !== null;
          if (!found || second || found.head.at < now - KEPT_FILE_MS) gone.push(path);
        }
        const there = new Set(names);
        /** What may still be read to tell, both copies of a file: the rest waits for the next start. */
        let left = 2 * ENGINE_ATTACHMENTS.ceiling.bytes;
        for (const name of names) {
          const [id, path] = [idOf(name), join(dir, name)];
          if (name === id || !NAME.test(id) || id === writes) continue;
          if (named.includes(id) || held(id)) continue;
          const found = begun(path);
          // One that was renamed, or that another version of the app wrote.
          if (found?.head.info.id !== id) continue;
          const { info, sha256 } = found.head;
          if (found.size < found.from + info.sizeBytes) {
            if (lstatSync(path).mtimeMs <= now - DAY_MS) gone.push(path);
            continue;
          }
          const both = 2 * info.sizeBytes;
          if (!there.has(id) || both > left) continue;
          if (headOf(pathOf(id), id)?.head.sha256 !== sha256) continue;
          left -= both;
          // What each says of its bytes isn't enough: they are read, and are the same.
          const second = wholeFile(path, id)?.bytes;
          if (second && wholeFile(pathOf(id), id)?.bytes.equals(second)) gone.push(path);
        }
      } catch {
        unsure = true;
      }
      if (unsure) return;
      for (const path of gone) remove(path);
      for (const [id, { part }] of [...stored])
        if (gone.includes(pathOf(id, part))) stored.delete(id);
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

  /**
   * Writes these to the disk, one after another, and answers which are there by then, and which the
   * disk is too full for; null with no folder for any.
   */
  async store(ids: readonly string[]): Promise<StoredAttachments> {
    if (this.disk === null) return null;
    const full: string[] = [];
    const before = this.writing;
    this.writing = (async () => {
      await before;
      for (const id of ids) {
        const file = this.held(id);
        if (file && (await this.disk?.write(file)) === "full") full.push(id);
      }
    })();
    await this.writing;
    return { there: ids.filter((id) => this.disk?.has(id)), full };
  }

  /** Holds these in memory again for a message of `page`. One that is damaged is gone. */
  bring(ids: readonly string[], page: number): void {
    for (const id of ids) {
      if (!this.disk?.has(id) || this.held(id)) continue;
      const file = this.disk.read(id);
      if (file) this.holdAgain(file.info, file.content, file.homeId, page);
    }
  }

  /** As the page starts, with the files it names: only those can expire. */
  sweepDisk(named: readonly string[]): void {
    this.disk?.sweep(named, (id) => this.held(id) !== undefined);
  }

  override missing(ids: readonly string[]): string[] {
    return super.missing(ids).filter((id) => !this.disk?.has(id));
  }

  override renew(ids: readonly string[]): string[] {
    return super.renew(ids).filter((id) => !this.disk?.has(id));
  }

  /** One on the disk that couldn't be read just now (`bring`) isn't lost. */
  override get(ids: readonly string[]): OutgoingAttachment[] {
    const unread = super.missing(ids).find((id) => this.disk?.has(id));
    if (unread !== undefined) throw new Error(notReadNow(this.disk?.nameOf(unread)));
    return super.get(ids);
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
): { answer: string[] | undefined | null | Promise<StoredAttachments> } | undefined {
  switch (command.type) {
    case "keepAttachments":
      return { answer: store.renew(command.attachmentIds) };
    case "storeAttachments":
      return { answer: store instanceof WindowFiles ? store.store(command.attachmentIds) : null };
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
