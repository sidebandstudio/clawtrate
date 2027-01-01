// A person's file, taken in a piece at a time: `file.put.begin`, `file.put.piece` in order, then
// `file.put.end`, which stores it in the engine's file store and puts it in its task, ready for a
// message to carry. An upload belongs to the connection that began it; its bytes wait in
// `<home>/uploads` until it ends, and an unfinished one closes with its connection, its
// time, its task or the engine. Once its end is said, that may be said again, by any caller who
// may operate its task and from any connection, and answers the same file while that file is put
// and not sent: an answer lost on the way leaves no file the client cannot name. A client whose
// connection was lost, or that gives the upload up, says so with its next end (`lost`), and what had
// not all come is removed.
import { createHash, randomUUID, type Hash } from "node:crypto";
import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { open as openFile } from "node:fs/promises";
import { join } from "node:path";
import type { Caller } from "../devices/devices.ts";
import type { DirectCall } from "../server.ts";
import type { EngineRecord } from "../record.ts";
import { shownName } from "../bots/index.ts";
import { NothingKept } from "../nothing-kept.ts";
import { isFull } from "../record-copy.ts";
import type { From } from "../turns/speaker.ts";
import type { Payload } from "../types.ts";
import { ARCHIVED } from "../turns/commands.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import type { FileStore } from "./files.ts";
import { NO_ROOM } from "./no-room.ts";
import {
  APP_KEEP_DAYS,
  FAULT_LINE,
  MAX_FILE_NAME_BYTES,
  MAX_PUT_PIECE_BYTES,
  MAX_SENT_FILE_BYTES,
  MAX_TASK_FILE_BYTES,
  TOO_MUCH_WAITING,
} from "../wire/frames.ts";
import {
  KEPT_FILE_DAYS,
  MAX_UNSENT_FILE_BYTES,
  nameRefusal,
  PUT_FILE_KEEP_MINUTES,
} from "./put.ts";
import { typeOf } from "./send-file.ts";
/** One connection has at most this many uploads open at once. */
export const MAX_CONNECTION_UPLOADS = 4;
/** The engine has at most this many uploads open at once. */
export const MAX_ENGINE_UPLOADS = 16;
/**
 * An upload that brings less than this in this long is removed: about 4 kbit/s, slower than any
 * connection a person sends on, so a few bytes a minute never hold a place for days.
 */
export const UPLOAD_LEAST_BYTES = 256 * 1024;
export const UPLOAD_LEAST_MINUTES = 10;
/** An upload that has had no piece for this long is removed. */
export const UPLOAD_IDLE_SECONDS = 60;
/** Of the engine's upload places, this many are kept for the owner: devices never hold them. */
const OWNER_PLACES = 1;
/** How often files put and never sent are looked for. */
const EXPIRE_EVERY_MS = 60_000;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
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
  /** Does what clears away once a copied engine's bots work here (`copied.ts`). */
  later?(work: () => void): void;
}

export interface Uploads {
  /** `file.put.begin`, `file.put.piece`, `file.put.end`, `file.keep` and `file.drop`. */
  readonly callers: Record<string, DirectCall>;
  /** Removes every unfinished upload and stops looking for files to expire. */
  close(): void;
}

interface Upload {
  readonly id: string;
  readonly taskId: string;
  readonly name: string;
  readonly size: number;
  /** For a routine's save, not a message. */
  readonly forRoutine: boolean;
  /** Its connection's: it aborts when that connection closes. */
  readonly owner: AbortSignal;
  /** The device that began it: only that one can say that it is lost. */
  readonly device: string | undefined;
  readonly path: string;
  readonly hash: Hash;
  received: number;
  head: Buffer;
  readonly stop: () => void;
  /** Ends its times alone, once every byte has come: a slow disk is no slow upload. */
  readonly allCome: () => void;
  /** Cancels the removal of an upload that has had no piece for a while. */
  idle: () => void;
  /** Its end's answer, from when its end is said. */
  ending?: Promise<Answered>;
}

type Answered = { value: unknown } | { refused: string };

/** What an ended upload answered: its file, while that file is put and not sent. */
interface Ended {
  readonly fileId: string;
  readonly answer: { fileId: string; name: string; type: string; size: number };
}

const NOT_OPEN = "That upload is not open.";
/** An upload's id as a client may give it: it also names the file its bytes wait in. */
const UPLOAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** `nameRefusal` for a person, whose message may have several files: which one, and what to do. */
function uploadNameRefusal(name: unknown): string | undefined {
  const refused = nameRefusal(name);
  if (refused === undefined || typeof name !== "string" || name.trim() === "") return refused;
  const shown = shownName(name, 80);
  const why =
    Buffer.byteLength(name) > MAX_FILE_NAME_BYTES
      ? `${shown} has a name that's too long.`
      : `${shown} has a character in its name that can't be sent, such as : or /.`;
  return `${why} Rename the file, then add it again.`;
}

/** The refusal for `error` where the disk is full; any other says that it can be tried again. */
function whenFull(error: unknown, name: string): { refused: string } {
  if (!isFull(error)) throw new NothingKept(FAULT_LINE, { cause: error });
  // The person may sit at another computer than the one the engine runs on.
  const where = "The computer that keeps this chat is full.";
  return {
    refused: `${shownName(name, 80)} couldn't be saved. ${where} Make some room there, then send it again.`,
  };
}

/** Writes the file at `path` through to the disk, off the engine's own thread. */
async function flushFile(path: string): Promise<void> {
  // Windows flushes only a file opened to be written.
  const file = await openFile(path, "r+");
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

export function createUploads(options: UploadsOptions): Uploads {
  const { record, files, sweep, home, clock } = options;
  const folder = join(home, "uploads");
  const open = new Map<string, Upload>();
  /** Each ended upload whose file is put and not sent, by its id; nothing of it is kept after. */
  const ended = new Map<string, Ended>();
  let closed = false;

  // The first expiry clears unfinished uploads. Later ones retry while a file is held.
  let leftovers = true;
  const clear = (): void => {
    if (!leftovers) return;
    const root = lstatSync(folder, { throwIfNoEntry: false });
    if (root?.isDirectory()) {
      let retry = false;
      for (const id of readdirSync(folder)) {
        if (open.has(id)) continue;
        try {
          rmSync(join(folder, id), { force: true });
        } catch {
          retry = true;
        }
      }
      if (retry) return;
      if (!open.size) rmdirSync(folder);
    } else if (root) rmSync(folder, { force: true });
    leftovers = false;
  };

  const remove = (upload: Upload): void => {
    if (open.get(upload.id) !== upload) return;
    open.delete(upload.id);
    upload.stop();
    try {
      rmSync(upload.path, { force: true });
    } catch {
      leftovers = true;
    }
  };
  /** Removes what no task holds; what can't go now, a later sweep takes. */
  const clean = (): void => {
    // The home may be another engine's by now: its own start sweeps.
    if (closed) return;
    try {
      sweep();
    } catch {
      // It hides neither the answer nor the error before it.
    }
  };
  /** A piece or an end that breaks a rule ends its upload: nothing of it is left. */
  const refuse = (upload: Upload, reason: string): Answered => {
    remove(upload);
    return { refused: reason };
  };
  const commit = (kind: string, payload: Payload, from?: From) =>
    record.commit({
      id: `${REPORT_ID_PREFIX}${kind}:${randomUUID()}`,
      kind,
      payload,
      at: clock.now(),
      ...(from && { from }),
    });

  const begin = (payload: Payload, owner: AbortSignal, caller?: Caller): Answered => {
    const { taskId, name, size } = payload;
    if (closed || owner.aborted) return { refused: "The engine is closing." };
    if (typeof taskId !== "string") return { refused: "That task does not exist." };
    const refusedName = uploadNameRefusal(name);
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
    if (found.bytes + coming + size > MAX_TASK_FILE_BYTES) return { refused: NO_ROOM };
    const allComing = [...open.values()].reduce((sum, upload) => sum + upload.size, 0);
    if (found.unsent + allComing + size > MAX_UNSENT_FILE_BYTES)
      return { refused: TOO_MUCH_WAITING };
    const mine = [...open.values()].filter((upload) => upload.owner === owner).length;
    if (mine >= MAX_CONNECTION_UPLOADS) {
      return { refused: `At most ${MAX_CONNECTION_UPLOADS} files go up at once. Wait for one.` };
    }
    const places =
      caller?.deviceId === undefined ? MAX_ENGINE_UPLOADS : MAX_ENGINE_UPLOADS - OWNER_PLACES;
    if (open.size >= places) {
      return { refused: "Too many files are going up right now. Try again in a moment." };
    }
    // The client's own, so that it can name an upload whose answer it never got.
    const given = String(payload.uploadId);
    const free = UPLOAD_ID.test(given) && !open.has(given) && !ended.has(given);
    let id: string;
    let path: string;
    try {
      mkdirSync(folder, { recursive: true });
      if (!lstatSync(folder).isDirectory()) throw new Error("Upload folder unavailable.");
      id =
        free && !lstatSync(join(folder, given), { throwIfNoEntry: false }) ? given : randomUUID();
      path = join(folder, id);
      writeFileSync(path, new Uint8Array(), { flag: "wx", mode: 0o600 });
    } catch (error) {
      return whenFull(error, name as string);
    }
    const gone = () => remove(upload);
    let cancel = () => {};
    const measure = (from: number) => {
      cancel = clock.after(UPLOAD_LEAST_MINUTES * MINUTE_MS, () => {
        if (upload.received - from < UPLOAD_LEAST_BYTES) gone();
        else measure(upload.received);
      });
    };
    owner.addEventListener("abort", gone, { once: true });
    const allCome = () => {
      cancel();
      upload.idle();
    };
    const stop = () => {
      allCome();
      owner.removeEventListener("abort", gone);
    };
    const upload: Upload = {
      id,
      taskId,
      name: name as string,
      size,
      forRoutine: payload.routine === true,
      owner,
      device: caller?.deviceId,
      path,
      hash: createHash("sha256"),
      received: 0,
      head: Buffer.alloc(0),
      stop,
      allCome,
      idle: clock.after(UPLOAD_IDLE_SECONDS * 1000, gone),
    };
    measure(0);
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
    // One whose end was said takes no more, and goes on.
    if (upload === undefined || upload.ending !== undefined) return { refused: NOT_OPEN };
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
      appendFileSync(upload.path, data);
    } catch (error) {
      remove(upload);
      return whenFull(error, upload.name);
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

  const end = async (payload: Payload, owner: AbortSignal, caller?: Caller): Promise<Answered> => {
    const again = ended.get(String(payload.uploadId));
    if (again !== undefined) {
      if (unsent(again.fileId)) return { value: again.answer };
      ended.delete(String(payload.uploadId));
      return { refused: NOT_OPEN };
    }
    // Said again before the first has its answer, it waits for that one, as from any connection.
    const ending = open.get(String(payload.uploadId))?.ending;
    if (ending !== undefined) {
      const first = await ending;
      return "refused" in first ? first : end(payload, owner, caller);
    }
    if (payload.lost === true) {
      // Its client is on another connection by now, or gave it up, and sends no more of it: it takes
      // no room.
      const left = open.get(String(payload.uploadId));
      if (left !== undefined && left.device === caller?.deviceId) remove(left);
      return { refused: NOT_OPEN };
    }
    const upload = uploadOf(payload, owner);
    if (upload === undefined) return { refused: NOT_OPEN };
    if (upload.received !== upload.size) return refuse(upload, "Not all of the file has come.");
    return (upload.ending = finish(upload, caller).finally(clean));
  };

  /**
   * Stores the file and puts it in its task. Its bytes and its place are on the disk before the
   * record names it (#8659); Windows writes only the bytes through. The upload stays open until
   * then: it still counts, and still goes with its connection, its task or the engine.
   */
  const finish = async (upload: Upload, caller?: Caller): Promise<Answered> => {
    const { taskId, name, size, forRoutine } = upload;
    const gone = () => open.get(upload.id) !== upload;
    upload.allCome();
    const hash = upload.hash.digest("hex");
    try {
      await flushFile(upload.path);
      // Else it would make the store's folder again in a home the closed engine has left.
      if (gone()) return { refused: NOT_OPEN };
      await files.holdFile(upload.path, hash);
    } catch (error) {
      if (gone()) return { refused: NOT_OPEN };
      remove(upload);
      return whenFull(error, name);
    }
    try {
      if (gone()) return { refused: NOT_OPEN };
      open.delete(upload.id);
      upload.stop();
      // The type is the bytes', never what the client said.
      const type = typeOf(upload.head, name);
      const result = commit(
        "file.put",
        { taskId, name, type, size, hash, ...(forRoutine && { forRoutine }) },
        caller?.from,
      );
      if (result.receipt.status === "refused")
        return { refused: result.receipt.error ?? "Refused." };
      const fileId = result.receipt.made[0] as string;
      const answer = { fileId, name, type, size };
      ended.set(upload.id, { fileId, answer });
      return { value: answer };
    } catch (error) {
      // Another failure of the record's own may have come after it was written.
      if (!isFull(error)) throw error;
      return whenFull(error, name);
    } finally {
      files.release(hash);
    }
  };

  const drop = (payload: Payload): Answered => {
    if (typeof payload.fileId !== "string") return { refused: "That file does not exist." };
    const result = commit("file.drop", { fileId: payload.fileId });
    if (result.receipt.status === "refused") return { refused: result.receipt.error ?? "Refused." };
    return { value: { dropped: payload.fileId } };
  };

  const keep = ({ taskId, fileIds }: Payload, _owner: AbortSignal, caller?: Caller): Answered => {
    const result = commit("file.keep", { taskId, fileIds }, caller?.from);
    if (result.receipt.status === "refused") return { refused: result.receipt.error ?? "Refused." };
    return { value: { kept: fileIds } };
  };

  /**
   * Files put and not sent in their time are removed, and so are apps removed long enough ago;
   * nothing is written when there are none.
   */
  let stopExpiring = () => {};
  const expire = (): void => {
    // With the record closed the engine is ending, and the next start looks again.
    if (closed || !record.isOpen) return;
    const before = clock.now() - PUT_FILE_KEEP_MINUTES * MINUTE_MS;
    const keptBefore = clock.now() - KEPT_FILE_DAYS * DAY_MS;
    const appsBefore = clock.now() - APP_KEEP_DAYS * DAY_MS;
    const looks = [
      clear,
      () => {
        if (record.view((state) => state.unsentFiles(before, keptBefore).length > 0))
          commit("files.expire", { before, keptBefore });
      },
      () => {
        if (record.view((state) => state.oldApps(appsBefore)))
          commit("apps.expire", { before: appsBefore });
      },
    ];
    for (const look of looks) {
      try {
        look();
      } catch {
        // Such as a full disk: the next look tries again, and the other is not held up.
      }
    }
    stopExpiring = clock.after(EXPIRE_EVERY_MS, expire);
  };
  if (options.later) options.later(expire);
  else expire();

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
    (
      answer: (
        payload: Payload,
        owner: AbortSignal,
        caller?: Caller,
      ) => Answered | Promise<Answered>,
    ): DirectCall =>
    async (payload, owner, caller) =>
      answer(payload, owner, caller);
  return {
    callers: {
      "file.put.begin": call(begin),
      "file.put.piece": call(piece),
      "file.put.end": call(end),
      "file.keep": call(keep),
      "file.drop": call(drop),
    },
    close() {
      closed = true;
      stopExpiring();
      unsubscribe();
      for (const upload of [...open.values()]) remove(upload);
      ended.clear();
    },
  };
}
