// Files a renderer hands to its host before sending them with a message. The
// bridge's own frames are small (64 KB on the web host), so files travel
// separately: the web host takes them on an upload path behind the same access
// token, the Electron host over IPC. Both put them here; a `sendMessage`
// command then names them by id. The gateway's ceilings are checked as they
// arrive (per image, per file) and again for the whole frame when sending.

import { nameRefusal } from "./file-names.ts";

/** A file sent with a message, as `chat.send` takes it: base64 content. */
export type OutgoingAttachment = {
  type: string;
  mimeType: string;
  fileName: string;
  content: string;
};

/** Decoded image ceiling `chat.send` enforces (6 MiB). */
export const MAX_IMAGE_BYTES = 6_291_456;
/** Decoded per-file ceiling `chat.send` enforces by default (20 MiB). */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Most files one message may name. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 20;
/** Most files the host keeps waiting at once, counting ones still arriving. */
export const MAX_PENDING_ATTACHMENTS = 64;
/** Most files a page may name as its drafts' and kept messages' (`sweepAttachments`). */
export const MAX_SWEPT_ATTACHMENTS = 1_024;
/**
 * Of files a host was to write to its disk, those that are `there`, and those the disk was too `full`
 * for; the rest aren't there for another reason. Null from a host with no place for any.
 */
export type StoredAttachments = { there: string[]; full: string[] } | null;
/** Bytes the host keeps waiting at once, counting ones still arriving. */
export const MAX_PENDING_ATTACHMENT_BYTES = 32 * 1024 * 1024;
/**
 * Decoded bytes of files kept for messages in outboxes, across every task, until history
 * confirms them or the user deletes them.
 */
export const MAX_RETAINED_ATTACHMENT_BYTES = 32 * 1024 * 1024;
/**
 * How long an added file waits for a message with no word from the page that shows it (`renew`),
 * unless its host is told when that page goes and gives no limit (`releasePage`).
 */
export const ATTACHMENT_TTL_MS = 15 * 60_000;

/** Room held for a file while its bytes arrive. Release it on failure, or commit it. */
export type AttachmentReservation = {
  commit(encode: () => string): AttachmentInfo;
  release(): void;
};

export type AttachmentInfo = { id: string; fileName: string; mimeType: string; sizeBytes: number };

export class AttachmentTooLargeError extends Error {
  readonly limit: number;
  constructor(fileName: string, size: number, limit: number, message?: string) {
    super(
      message ??
        `${fileName} is ${size} bytes; the gateway accepts at most ${limit} bytes for this kind of file.`,
    );
    this.name = "AttachmentTooLargeError";
    this.limit = limit;
  }
}

export function isImageType(mimeType: string): boolean {
  return mimeType.toLowerCase().startsWith("image/");
}

/** The decoded size the gateway allows for a file of this type. */
export function attachmentLimit(mimeType: string): number {
  return isImageType(mimeType) ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
}

const MIME_PATTERN = /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/;

/** Beside a file whose name can't be sent: a character it holds, or its length. */
export const NAME_NOT_SENT = "Its name can't be sent. Rename the file, then add it again.";

/** A file name and type a renderer may supply. Rejected, not rewritten, when malformed. */
export function validateAttachmentMeta(
  fileName: unknown,
  mimeType: unknown,
): { fileName: string; mimeType: string } {
  if (typeof fileName !== "string" || nameRefusal(fileName)) throw new Error(NAME_NOT_SENT);
  if (typeof mimeType !== "string" || !MIME_PATTERN.test(mimeType))
    throw new Error("invalid file type");
  return { fileName, mimeType };
}

type Entry = {
  homeId?: string;
  /** The page that handed it over, where its host is told when that goes. */
  page?: number;
  info: AttachmentInfo;
  attachment: OutgoingAttachment;
  expiresAt: number;
};

/** Why a message is refused when a file it names is no longer kept. */
export const FILE_NOT_KEPT = "A file is no longer available; add it again.";
/** Why a file is refused when there is no room left for it, unless the store is given its own. */
const NO_ROOM = "Too many files are waiting to be sent.";
/** Why a file isn't taken when as much waits in this app as it holds: both limits, in any chat. */
export const FILES_WAITING_FULL = `Up to ${MAX_PENDING_ATTACHMENTS} files and 128 MB can wait to be sent, in all chats together. Send or remove some first.`;

/** One ceiling for every file, whatever its type, and the words a file over it is refused with. */
export type AttachmentCeiling = { bytes: number; refusal(fileName: string): string };

/**
 * Pending files, held in the host's memory until a message uses them or they
 * expire. Bounded in count and total bytes.
 */
export class AttachmentStore {
  private readonly entries = new Map<string, Entry>();
  /** Bytes held for files still arriving, by reservation. */
  private readonly reserved = new Map<object, number>();
  private readonly options: {
    newId: () => string;
    now: () => number;
    ttlMs: number;
    maxTotalBytes: number;
    ceiling: AttachmentCeiling | null;
    noRoom: string;
  };

  constructor(options: {
    newId: () => string;
    now?: () => number;
    ttlMs?: number;
    maxTotalBytes?: number;
    /** Every file's ceiling, whatever its type; without it, the gateway's for each type. */
    ceiling?: AttachmentCeiling;
    /** Why a file is refused when there is no room left; without it, the gateway's words. */
    noRoom?: string;
  }) {
    this.options = {
      newId: options.newId,
      now: options.now ?? (() => Date.now()),
      ttlMs: options.ttlMs ?? ATTACHMENT_TTL_MS,
      maxTotalBytes: options.maxTotalBytes ?? MAX_PENDING_ATTACHMENT_BYTES,
      ceiling: options.ceiling ?? null,
      noRoom: options.noRoom ?? NO_ROOM,
    };
  }

  /** The most a file of this type may be. */
  private limitOf(mimeType: string): number {
    return this.options.ceiling?.bytes ?? attachmentLimit(mimeType);
  }

  /** Room left for new files, after dropping expired ones and counting files still arriving. */
  available(): number {
    this.sweep();
    let used = 0;
    for (const entry of this.entries.values()) used += entry.info.sizeBytes;
    for (const bytes of this.reserved.values()) used += bytes;
    return Math.max(0, this.options.maxTotalBytes - used);
  }

  /**
   * Refuse a file before its bytes are read or kept: a malformed name or type,
   * a size over the gateway's ceiling for its type, or no room left.
   */
  check(
    meta: { fileName: unknown; mimeType: unknown },
    sizeBytes: number,
  ): { fileName: string; mimeType: string } {
    const valid = validateAttachmentMeta(meta.fileName, meta.mimeType);
    const limit = this.limitOf(valid.mimeType);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) throw new Error("invalid file size");
    if (sizeBytes > limit) {
      const words = this.options.ceiling?.refusal(valid.fileName);
      throw new AttachmentTooLargeError(valid.fileName, sizeBytes, limit, words);
    }
    if (
      sizeBytes > this.available() ||
      this.entries.size + this.reserved.size >= MAX_PENDING_ATTACHMENTS
    ) {
      throw new Error(this.options.noRoom);
    }
    return valid;
  }

  /**
   * Hold room for a file before reading its bytes, so files arriving at the
   * same time cannot together exceed the bounds. Throws as `check` does.
   */
  reserve(
    meta: { fileName: unknown; mimeType: unknown },
    sizeBytes: number,
  ): AttachmentReservation {
    const { fileName, mimeType } = this.check(meta, sizeBytes);
    const handle = {};
    this.reserved.set(handle, sizeBytes);
    return {
      commit: (encode) => {
        if (!this.reserved.delete(handle)) throw new Error("The reservation was released.");
        return this.keep(fileName, mimeType, sizeBytes, encode());
      },
      release: () => {
        this.reserved.delete(handle);
      },
    };
  }

  /** Add a file once its bytes are in. `encode` gives its base64 and runs only after the checks pass. */
  add(
    meta: { fileName: unknown; mimeType: unknown },
    sizeBytes: number,
    encode: () => string,
    homeId?: string,
    page?: number,
  ): AttachmentInfo {
    const { fileName, mimeType } = this.check(meta, sizeBytes);
    return this.keep(fileName, mimeType, sizeBytes, encode(), homeId, page);
  }

  private keep(
    fileName: string,
    mimeType: string,
    sizeBytes: number,
    base64: string,
    homeId?: string,
    page?: number,
    id = this.options.newId(),
  ): AttachmentInfo {
    const info: AttachmentInfo = { id, fileName, mimeType, sizeBytes };
    this.entries.set(info.id, {
      ...(homeId && { homeId }),
      ...(page !== undefined && { page }),
      info,
      attachment: {
        type: isImageType(mimeType) ? "image" : "file",
        mimeType,
        fileName,
        content: base64,
      },
      expiresAt: this.options.now() + this.options.ttlMs,
    });
    return info;
  }

  /** A file the store holds and whose it is, for a host that keeps it elsewhere too (`holdAgain`). */
  held(id: string): { info: AttachmentInfo; content: string; homeId?: string } | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    const { info, attachment, homeId } = entry;
    return { info, content: attachment.content, ...(homeId && { homeId }) };
  }

  /** Holds such a file again under the id it had. Checked as a new one is. */
  holdAgain(info: AttachmentInfo, content: string, homeId?: string, page?: number): void {
    const { fileName, mimeType } = this.check(info, info.sizeBytes);
    this.keep(fileName, mimeType, info.sizeBytes, content, homeId, page, info.id);
  }

  /** Engine-held files are checked by their own viewer. Only host-held files share this store. */
  belongTo(ids: readonly string[], homeId: string | undefined): boolean {
    return ids.every((id) => !this.entries.has(id) || this.entries.get(id)?.homeId === homeId);
  }

  /** Those of these ids the store holds no file for: unknown, or expired. */
  missing(ids: readonly string[]): string[] {
    this.sweep();
    return ids.filter((id) => !this.entries.has(id));
  }

  /**
   * The page that shows these files is still there: each waits its whole time again, also one whose
   * time ran out while the computer slept, if it is still here. Those that aren't are answered.
   */
  renew(ids: readonly string[]): string[] {
    const expiresAt = this.options.now() + this.options.ttlMs;
    return ids.filter((id) => {
      const entry = this.entries.get(id);
      if (entry) entry.expiresAt = expiresAt;
      return !entry;
    });
  }

  /** The files for these ids, in order. Throws if any is unknown or expired. */
  get(ids: readonly string[]): OutgoingAttachment[] {
    this.sweep();
    if (ids.length > MAX_ATTACHMENTS_PER_MESSAGE)
      throw new Error("Too many files for one message.");
    return ids.map((id) => {
      const entry = this.entries.get(id);
      if (!entry) throw new Error(FILE_NOT_KEPT);
      return entry.attachment;
    });
  }

  /**
   * Take files for a message: they leave the store, so the message's owner
   * counts them from now on. `restore` puts them back, unchanged, when the
   * message is refused.
   */
  take(ids: readonly string[]): { attachments: OutgoingAttachment[]; restore(): void } {
    const attachments = this.get(ids);
    const taken = ids.map((id) => [id, this.entries.get(id)!] as const);
    for (const [id] of taken) this.entries.delete(id);
    return {
      attachments,
      restore: () => {
        for (const [id, entry] of taken) this.entries.set(id, entry);
      },
    };
  }

  /**
   * Whether these files, taken together, can be held again: each valid and
   * within its type's ceiling, and the whole batch within the bytes and the
   * number of files left, counting files still arriving.
   */
  fits(attachments: readonly OutgoingAttachment[]): boolean {
    this.sweep();
    if (this.entries.size + this.reserved.size + attachments.length > MAX_PENDING_ATTACHMENTS)
      return false;
    let bytes = 0;
    for (const each of attachments) {
      const size = decodedSize(each.content);
      try {
        validateAttachmentMeta(each.fileName, each.mimeType);
      } catch {
        return false;
      }
      if (size > this.limitOf(each.mimeType)) return false;
      bytes += size;
    }
    return bytes <= this.available();
  }

  /**
   * Hold files again that a message gave back (taken back to be edited), as
   * new entries the composer names by their new ids. The batch is checked
   * whole, bytes and count (`fits`); if it does not fit, none is kept.
   */
  restore(attachments: readonly OutgoingAttachment[]): AttachmentInfo[] {
    if (!this.fits(attachments)) throw new Error(this.options.noRoom);
    return attachments.map((each) =>
      this.keep(each.fileName, each.mimeType, decodedSize(each.content), each.content),
    );
  }

  /** Forget files once a message has taken them. */
  release(ids: readonly string[]): void {
    for (const id of ids) this.entries.delete(id);
  }

  /** Forget what a page handed over and no message took: it is gone, and nothing else names it. */
  releasePage(page: number): void {
    for (const [id, entry] of this.entries) if (entry.page === page) this.entries.delete(id);
  }

  private sweep(): void {
    const now = this.options.now();
    for (const [id, entry] of this.entries) if (entry.expiresAt <= now) this.entries.delete(id);
  }
}

/** Bytes a base64 text decodes to. */
function decodedSize(base64: string): number {
  const clean = base64.replace(/\s+/g, "");
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}
