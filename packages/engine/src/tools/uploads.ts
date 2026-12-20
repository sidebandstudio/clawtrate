// A person's file, taken in a piece at a time: `file.put.begin`, `file.put.piece` in order, then
// `file.put.end`, which stores it in the engine's file store and puts it in its task, ready for a
// message to carry. An upload belongs to the connection that began it. Its bytes wait in
// a staging folder under the home. Once stored, its end may be said again by any
// caller who may operate its task, from any connection, and answers the same file while it is
// put and not sent. An answer lost on the way leaves no file the client cannot name.
import { createHash, randomUUID, type Hash } from "node:crypto";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Caller } from "../devices/devices.ts";
import type { DirectCall } from "../server.ts";
import type { EngineRecord } from "../record.ts";
import type { Payload } from "../types.ts";
import { ARCHIVED } from "../turns/commands.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import { sweepUnused, type FileStore } from "./files.ts";
import { checkWindowsFiles, prepareWindowsFiles } from "./windows-files.ts";
import { windowsUploads, type WindowsUpload } from "./windows-uploads.ts";
import {
  MAX_PUT_PIECE_BYTES,
  MAX_SENT_FILE_BYTES,
  MAX_TASK_FILE_BYTES,
  TOO_MUCH_WAITING,
} from "../wire/frames.ts";
import { MAX_UNSENT_FILE_BYTES, nameRefusal, PUT_FILE_KEEP_MINUTES } from "./put.ts";
import { typeOf } from "./send-file.ts";
/** One connection has at most this many uploads open at once. */
export const MAX_CONNECTION_UPLOADS = 4;
/** The engine has at most this many uploads open at once. */
export const MAX_ENGINE_UPLOADS = 16;
/** An upload not ended this long after it began is removed. */
export const UPLOAD_OPEN_MINUTES = 10;
/** An upload that has had no piece for this long is removed. */
export const UPLOAD_IDLE_SECONDS = 60;
/** Of the engine's upload places, this many are kept for the owner: devices never hold them. */
const OWNER_PLACES = 1;
/** How often files put and never sent are looked for. */
const EXPIRE_EVERY_MS = 60_000;
const MINUTE_MS = 60_000;
const MB = 1024 * 1024;
/** What a type is told from: a file's first bytes. */
const HEAD_BYTES = 16;
/** The events after which a file put may no longer be put and not sent. */
const FILE_LEAVES = new Set(["file.dropped", "message.sent", "task.deleted", "bot.purged"]);
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export interface UploadsOptions {
  record: EngineRecord;
  files: FileStore;
  /** Removes each stored file no task holds. */
  sweep(): void;
  /** The engine's own folder. */
  home: string;
  clock: { now(): number; after(ms: number, fn: () => void): () => void };
}

export interface Uploads {
  /** `file.put.begin`, `file.put.piece`, `file.put.end` and `file.drop`. */
  readonly callers: Record<string, DirectCall>;
  /** Ends every unfinished upload and stops looking for files to expire. */
  close(): void;
}

interface Upload {
  readonly staged: WindowsUpload | undefined;
  readonly id: string;
  readonly taskId: string;
  readonly name: string;
  readonly size: number;
  /** Its connection's: it aborts when that connection closes. */
  readonly owner: AbortSignal;
  readonly hash: Hash;
  received: number;
  head: Buffer;
  readonly stop: () => void;
  /** Cancels the removal of an upload that has had no piece for a while. */
  idle: () => void;
}

type Answered = { value: unknown } | { refused: string };

/** What an ended upload answered: its file, while that file is put and not sent. */
interface Ended {
  readonly fileId: string;
  readonly answer: { fileId: string; name: string; type: string; size: number };
}

const NOT_OPEN = "That upload is not open.";

export function createUploads(options: UploadsOptions): Uploads {
  const { record, files, sweep, home, clock } = options;
  const folder = join(home, "uploads");
  const staging =
    process.platform === "win32" ? windowsUploads(home, MAX_ENGINE_UPLOADS) : undefined;
  if (!staging) rmSync(folder, { recursive: true, force: true });
  const open = new Map<string, Upload>();
  /** Each ended upload whose file is put and not sent, by its id; nothing of it is kept after. */
  const ended = new Map<string, Ended>();
  const closing = new AbortController();

  const remove = (upload: Upload): void => {
    if (open.get(upload.id) !== upload) return;
    open.delete(upload.id);
    upload.stop();
    if (upload.staged) staging!.discard(upload.staged, upload.received);
    else rmSync(join(folder, upload.id), { force: true });
  };
  /** A piece or an end that breaks a rule ends its upload. */
  const refuse = (upload: Upload, reason: string): Answered => {
    remove(upload);
    return { refused: reason };
  };
  const commit = (kind: string, payload: Payload) =>
    record.commit({
      id: `${REPORT_ID_PREFIX}${kind}:${randomUUID()}`,
      kind,
      payload,
      at: clock.now(),
    });

  // Check admission without touching the staging folder. Quota and task state can
  // change while a Windows connection waits for the helper.
  const admission = (
    payload: Payload,
    owner: AbortSignal,
    caller?: Caller,
  ): { refused: string } | { taskId: string; name: string; size: number; room: number } => {
    const { taskId, name, size } = payload;
    if (closing.signal.aborted || owner.aborted) return { refused: "The engine is closing." };
    if (typeof taskId !== "string") return { refused: "That task does not exist." };
    const refusedName = nameRefusal(name);
    if (refusedName !== undefined) return { refused: refusedName };
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
      return { refused: "A file's size is a whole number of bytes." };
    }
    if (size > MAX_SENT_FILE_BYTES) {
      return { refused: `A file is at most ${MAX_SENT_FILE_BYTES / MB} MB.` };
    }
    const found = record.view((state) => {
      const task = state.task(taskId);
      const unsent = state.unsentFileBytes();
      const bytes = state.taskFileBytes(taskId);
      return task && { archived: task.archivedAt !== null, bytes, unsent };
    });
    if (found === undefined) return { refused: "That task does not exist." };
    if (found.archived) return { refused: ARCHIVED };
    const waiting = [...open.values()].filter((upload) => upload.taskId === taskId);
    const coming = waiting.reduce((sum, upload) => sum + upload.size, 0);
    if (found.bytes + coming + size > MAX_TASK_FILE_BYTES) {
      return { refused: "This task has no room for more files." };
    }
    const allComing = [...open.values()].reduce((sum, upload) => sum + upload.size, 0);
    const room = MAX_UNSENT_FILE_BYTES - found.unsent - allComing - size;
    if (room < 0) return { refused: TOO_MUCH_WAITING };
    const mine = [...open.values()].filter((upload) => upload.owner === owner).length;
    if (mine >= MAX_CONNECTION_UPLOADS) {
      return { refused: `At most ${MAX_CONNECTION_UPLOADS} files go up at once. Wait for one.` };
    }
    const places =
      caller?.deviceId === undefined ? MAX_ENGINE_UPLOADS : MAX_ENGINE_UPLOADS - OWNER_PLACES;
    if (open.size >= places) {
      return { refused: "Too many files are going up right now. Try again in a moment." };
    }
    return { taskId, name: name as string, size, room };
  };

  const begin: DirectCall = async (payload, owner, caller) => {
    let allowed = admission(payload, owner, caller);
    if ("refused" in allowed) return allowed;
    if (staging) {
      const ready = prepareWindowsFiles(AbortSignal.any([owner, closing.signal]));
      if (ready) {
        await ready;
        allowed = admission(payload, owner, caller);
        if ("refused" in allowed) return allowed;
      }
      // fits may reclaim abandoned files. Nothing below here can yield before
      // this upload takes its place and reserves its bytes.
      if (!staging.fits(allowed.room, open)) return { refused: TOO_MUCH_WAITING };
      checkWindowsFiles();
    }
    const { taskId, name, size } = allowed;
    const staged = staging?.create();
    const id = staged ? basename(staged.path) : randomUUID();
    if (!staged) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, id), new Uint8Array(), { flag: "wx", mode: 0o600 });
    }
    const gone = () => remove(upload);
    const cancel = clock.after(UPLOAD_OPEN_MINUTES * MINUTE_MS, gone);
    owner.addEventListener("abort", gone, { once: true });
    const stop = () => {
      cancel();
      upload.idle();
      owner.removeEventListener("abort", gone);
    };
    const upload: Upload = {
      id,
      taskId,
      name,
      size,
      owner,
      staged,
      hash: createHash("sha256"),
      received: 0,
      head: Buffer.alloc(0),
      stop,
      idle: clock.after(UPLOAD_IDLE_SECONDS * 1000, gone),
    };
    open.set(id, upload);
    return { value: { uploadId: id } };
  };

  /** The upload a piece or an end names, if the same connection began it. */
  const uploadOf = (payload: Payload, owner: AbortSignal): Upload | undefined => {
    const upload = open.get(String(payload.uploadId));
    return upload?.owner === owner ? upload : undefined;
  };

  const piece = (payload: Payload, owner: AbortSignal): Answered => {
    const upload = uploadOf(payload, owner);
    if (upload === undefined) return { refused: NOT_OPEN };
    const { offset, bytes } = payload;
    if (typeof bytes !== "string" || bytes === "" || !BASE64.test(bytes)) {
      return refuse(upload, "A piece is its bytes in base64.");
    }
    const data = Buffer.from(bytes, "base64");
    if (data.byteLength > MAX_PUT_PIECE_BYTES) {
      return refuse(upload, `A piece is at most ${MAX_PUT_PIECE_BYTES / MB} MB.`);
    }
    if (offset !== upload.received) {
      return refuse(upload, "Pieces go in order, each from where the last one ended.");
    }
    if (upload.received + data.byteLength > upload.size) {
      return refuse(upload, "That is more than the file's size.");
    }
    try {
      if (upload.staged) staging!.append(upload.staged, data);
      else appendFileSync(join(folder, upload.id), data);
    } catch (error) {
      remove(upload);
      throw error;
    }
    upload.hash.update(data);
    if (upload.head.byteLength < HEAD_BYTES) {
      upload.head = Buffer.concat([upload.head, data.subarray(0, HEAD_BYTES)]);
    }
    upload.received += data.byteLength;
    // A piece came: its idle time starts again.
    upload.idle();
    upload.idle = clock.after(UPLOAD_IDLE_SECONDS * 1000, () => remove(upload));
    return { value: { received: upload.received } };
  };

  /** Whether the file is in its task and not sent with a message. */
  const unsent = (fileId: string): boolean =>
    record.view((state) => state.storedFile(fileId)?.messageId === null);

  const end = (payload: Payload, owner: AbortSignal): Answered => {
    const again = ended.get(String(payload.uploadId));
    if (again !== undefined) {
      if (unsent(again.fileId)) return { value: again.answer };
      ended.delete(String(payload.uploadId));
      return { refused: NOT_OPEN };
    }
    const upload = uploadOf(payload, owner);
    if (upload === undefined) return { refused: NOT_OPEN };
    if (upload.received !== upload.size) return refuse(upload, "Not all of the file has come.");
    open.delete(upload.id);
    upload.stop();
    const { taskId, name, size } = upload;
    // The type is the bytes', never what the client said.
    const type = typeOf(upload.head, name);
    const hash = upload.hash.digest("hex");
    if (upload.staged)
      staging!.store(upload.staged, files, size, hash, (file) =>
        sweepUnused(record, files, { ...file, size }),
      );
    else files.holdFile(join(folder, upload.id), hash);
    try {
      const result = commit("file.put", { taskId, name, type, size, hash });
      if (result.receipt.status === "refused")
        return { refused: result.receipt.error ?? "Refused." };
      const fileId = result.receipt.made[0] as string;
      const answer = { fileId, name, type, size };
      ended.set(upload.id, { fileId, answer });
      return { value: answer };
    } finally {
      files.release(hash);
      // A refused file is not kept.
      sweep();
    }
  };

  const drop = (payload: Payload): Answered => {
    if (typeof payload.fileId !== "string") return { refused: "That file does not exist." };
    const result = commit("file.drop", { fileId: payload.fileId });
    if (result.receipt.status === "refused") return { refused: result.receipt.error ?? "Refused." };
    return { value: { dropped: payload.fileId } };
  };

  /** Files put and not sent in their time are removed; nothing is written when there are none. */
  let stopExpiring = () => {};
  const expire = (initial = false): void => {
    if (closing.signal.aborted) return;
    if (!initial) staging?.retry();
    const before = clock.now() - PUT_FILE_KEEP_MINUTES * MINUTE_MS;
    try {
      if (record.view((state) => state.unsentFiles(before).length > 0)) {
        commit("files.expire", { before });
      }
    } catch {
      // The record is closed: the engine is ending, and the next start looks again.
      return;
    }
    stopExpiring = clock.after(EXPIRE_EVERY_MS, expire);
  };
  expire(true);

  // An unfinished upload goes with its task; an ended one's id, once its file is sent or gone.
  const unsubscribe = record.subscribe((event) => {
    if (FILE_LEAVES.has(event.kind)) {
      for (const [id, { fileId }] of ended) if (!unsent(fileId)) ended.delete(id);
    }
    if (event.kind !== "task.deleted" && event.kind !== "bot.purged") return;
    for (const upload of [...open.values()]) {
      if (record.view((state) => state.task(upload.taskId)) === undefined) remove(upload);
    }
  });

  /** Each call answers when it ends; an error it throws is the server's to report. */
  const call =
    (answer: (payload: Payload, owner: AbortSignal, caller?: Caller) => Answered): DirectCall =>
    async (payload, owner, caller) =>
      answer(payload, owner, caller);
  return {
    callers: {
      "file.put.begin": begin,
      "file.put.piece": call(piece),
      "file.put.end": call(end),
      "file.drop": call(drop),
    },
    close() {
      closing.abort();
      stopExpiring();
      unsubscribe();
      staging?.retry();
      for (const upload of [...open.values()]) remove(upload);
      staging?.close();
      ended.clear();
    },
  };
}
