// A person's files on a message: each file the host holds goes up to the engine a piece at a time,
// then one `message.send` names them all. A picture sent is read back with `task.file`.
import {
  type AttachmentInfo,
  type ReplyQuote,
  chunkBytesFor,
  fromBase64,
  isReducedPictureSize,
  isShownPictureType,
  type AttachmentStore,
  FILE_NOT_KEPT,
  FILES_WAITING_FULL,
  matchesType,
  MAX_PICTURE_BYTES,
  ownPictureRead,
  type PicturePiece,
  randomId,
  toBase64,
  type OutgoingAttachment,
  type OutgoingAttachmentInfo,
  type RefusedFiles,
  type RoutineFile,
  type SentPictureRead,
  unansweredSend,
  unsureSend,
} from "@clawtrate/core";
import {
  ENGINE_CLOSING,
  FAULT_UNKNOWN,
  MAX_MESSAGE_FILES,
  MAX_PUT_PIECE_BYTES,
  MAX_SENT_FILE_BYTES,
} from "@clawtrate/engine/wire";
import type { EngineClient, Outgoing } from "../client.ts";
import { monotonic } from "../clock.ts";
import { NotAvailable, OutcomeUnknownError } from "../errors.ts";
import { EngineRefusal, NOT_CONNECTED } from "../requests.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldTo } from "./bots.ts";
import { botOf, checkedLinks } from "./links.ts";
import { inTask } from "./task-list.ts";

/** The words a screen already shows for a file this host cannot send. */
export const NO_FILES = "This host does not take files.";
/** The words a screen already shows for a message of more files than it may carry. */
export const TOO_MANY_FILES = "Too many files for one message.";
const MB = 1024 * 1024;
export const fileTooLarge = (name: string) =>
  `${name} is too large. Files can be up to ${MAX_SENT_FILE_BYTES / MB} MB.`;
/** A file another message of the task took meanwhile, from another window: never sent twice unsaid. */
export const FILE_SENT = "A file of this message was already sent with another one.";
/** A file whose upload ended before it was all there: the engine no longer has it. */
export const fileStopped = (name: string) => `${name} stopped part way. Send the message again.`;

/**
 * One piece is as much as goes in about this long, as the last one went: whatever else this app
 * sends, its ping too, waits behind the piece on its way, and the engine is let go as silent after
 * `SILENT_MS`.
 */
const PIECE_MS = 2_000;
/** The first piece of a message, before anything is known of the connection: 6 seconds at 60 kbit/s. */
const FIRST_PIECE_BYTES = 32 * 1024;
const LEAST_PIECE_BYTES = 16 * 1024;
/** How large the next piece is, kept from one file of a message to the next. */
type Pace = { bytes: number };
const paced = (bytes: number, ms: number) =>
  Math.min(MAX_PUT_PIECE_BYTES, Math.max(LEAST_PIECE_BYTES, (bytes * PIECE_MS) / Math.max(1, ms)));

/**
 * The options of the store an engine host holds a person's files in until a message takes them:
 * every file up to the engine's ceiling, whatever its type, 128 MB waiting in all, in its words.
 */
export const ENGINE_ATTACHMENTS = {
  maxTotalBytes: 128 * MB,
  ceiling: { bytes: MAX_SENT_FILE_BYTES, refusal: fileTooLarge },
  noRoom: FILES_WAITING_FULL,
} satisfies Omit<ConstructorParameters<typeof AttachmentStore>[0], "newId">;

/**
 * Why one file didn't go up, in words that name it: the engine's own, except its size limit and an
 * upload that ended part way, by the engine or by a dropped connection.
 */
function refusalOf(error: unknown, name: string, routine: boolean): unknown {
  if (
    error instanceof OutcomeUnknownError ||
    (error instanceof EngineRefusal && error.reason === "That upload is not open.")
  ) {
    return new Error(
      routine ? `Couldn't finish adding ${name}. Choose the file again.` : fileStopped(name),
    );
  }
  if (!(error instanceof EngineRefusal)) return error;
  if (error.reason === `A file is at most ${MAX_SENT_FILE_BYTES / MB} MB.`) {
    return new Error(fileTooLarge(name));
  }
  return error;
}

const sizeOf = (base64: string) =>
  (base64.length / 4) * 3 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);

/** Something on the engine `engineId` that takes room there until `free` is answered. */
interface ToFree {
  readonly engineId: string;
  readonly free: () => Promise<unknown>;
  /** Its try under way. */
  trying?: Promise<void> | undefined;
}
/** What a client still has to free, on any engine it was connected to. */
interface Freeing {
  readonly left: Set<ToFree>;
  /** Ends its one listener, which is there while anything is left. */
  unwatch?: (() => void) | undefined;
  stopped: boolean;
}
const freeings = new WeakMap<EngineClient, Freeing>();

function freeingOf(client: EngineClient): Freeing {
  const held = freeings.get(client);
  if (held !== undefined) return held;
  const freeing: Freeing = { left: new Set(), stopped: false };
  freeings.set(client, freeing);
  void client.stopped.then(() => {
    freeing.stopped = true;
    unwatch(freeing);
  });
  return freeing;
}

function unwatch(freeing: Freeing) {
  freeing.unwatch?.();
  freeing.unwatch = undefined;
}

/** Tries all that is left again at each new connection, with one listener for all of it. */
function watch(client: EngineClient, freeing: Freeing) {
  if (freeing.unwatch !== undefined || freeing.stopped) return;
  let sends = client.sendsNow();
  const look = () => {
    const before = sends;
    sends = client.sendsNow();
    if (sends && !before)
      for (const each of freeing.left) tryFree(client, freeing, each).catch(() => {});
  };
  try {
    freeing.unwatch = client.store.subscribe(look);
  } catch {
    // The store takes no more listeners: the next file still tries it again (`allFreed`).
  }
}

/** Whether the engine failed at a request, and can't tell whether it was done. */
const isUnknown = (error: unknown) =>
  error instanceof EngineRefusal && error.reason.endsWith(FAULT_UNKNOWN);

/**
 * Whether the engine failed at a request, or was closing, rather than refused it: what was to go may
 * still be there. Asked again, any other refusal would be the same.
 */
const isFault = (error: unknown) =>
  isUnknown(error) || (error instanceof EngineRefusal && error.reason === ENGINE_CLOSING);

/**
 * Whether the engine may have taken the message that ended with `error`. Its files may be that
 * message's then, or a draft's on another device since: nothing here removes them.
 */
const mayHaveArrived = (error: unknown) =>
  unsureSend(error) || error instanceof OutcomeUnknownError || isUnknown(error);

/**
 * Frees it now, never on another engine, where it stays left. It fails when no answer comes. One
 * the engine failed at stays left too, but fails nothing: a fault that lasts would stop every file.
 */
function tryFree(client: EngineClient, freeing: Freeing, each: ToFree): Promise<void> {
  const go = async () => {
    if (!client.sendsNow()) throw new Error(NOT_CONNECTED);
    if (client.state.connection.gatewayId !== each.engineId) return;
    try {
      await each.free();
    } catch (error) {
      if (isFault(error)) return;
      if (!(error instanceof EngineRefusal || error instanceof NotAvailable))
        throw new Error(NOT_CONNECTED, { cause: error });
    }
    freeing.left.delete(each);
    if (freeing.left.size === 0) unwatch(freeing);
  };
  return (each.trying ??= go().finally(() => (each.trying = undefined)));
}

/**
 * Runs `free` on the engine `engineId`: now, and again at each new connection to it and before
 * each file that goes up there, until it is answered. With no engine there is nothing to free.
 */
function freeOn(client: EngineClient, engineId: string | null, free: () => Promise<unknown>) {
  if (engineId === null) return;
  const freeing = freeingOf(client);
  const each: ToFree = { engineId, free };
  freeing.left.add(each);
  watch(client, freeing);
  tryFree(client, freeing, each).catch(() => {});
}

/**
 * Resolves once each thing left to free here was tried, so that no file is refused for the room its
 * own first try takes (#8761). It fails as soon as an answer can't come any more: the connection
 * ended, or the client was stopped.
 */
async function allFreed(client: EngineClient): Promise<void> {
  const freeing = freeings.get(client);
  if (freeing === undefined) return;
  await Promise.all([...freeing.left].map((each) => tryFree(client, freeing, each)));
}

/**
 * Files put on the engine `engineId` and not sent, removed there; one already gone or sent stays as
 * it is. After a drop they go once the connection is back, and the engine removes any left after an
 * hour.
 */
const drop = (client: EngineClient, engineId: string | null, fileIds: readonly string[]) => {
  for (const fileId of fileIds)
    freeOn(client, engineId, () => client.call("file.drop", { fileId }));
};

/**
 * An upload whose connection dropped before its last answer, or whose message was taken back: the
 * engine may still be taking it in, or hold its file. The same end, said as `lost`, removes the one
 * and names the other, which is dropped. After a drop, an engine from before `lost` keeps what
 * hasn't all come until it sees the drop itself. `begun`: its id, which such an engine may give.
 */
const dropLost = (client: EngineClient, begun: Promise<string>, engineId: string | null) =>
  freeOn(client, engineId, async () => {
    const uploadId = await begun;
    const ended = await client.call("file.put.end", { uploadId, lost: true });
    await client.call("file.drop", { fileId: (ended as { fileId: string }).fileId });
  });

/**
 * One file put in the task, in order from its first byte: the engine's id for it. `routine`: for a
 * routine's save. `over`: its message's (`Outgoing`). Once that ends, nothing more of the file goes
 * up, and its upload is given up as soon as the engine has answered its begin, so that it takes no
 * room from the next one (#8854).
 */
async function put(
  client: EngineClient,
  taskId: string,
  file: OutgoingAttachment,
  routine = false,
  pace: Pace = { bytes: FIRST_PIECE_BYTES },
  over?: Promise<never>,
) {
  const { fileName: name, mimeType: type, content } = file;
  const engineId = client.state.connection.gatewayId;
  const ownId = randomId();
  let givenUp = false;
  const end = over?.catch(() => {
    givenUp = true;
    throw new Error(NOT_CONNECTED);
  });
  const answer = <T>(asked: Promise<T>) => (end ? Promise.race([asked, end]) : asked);
  // An engine from before `uploadId` gives its own.
  const begun = client
    .call("file.put.begin", {
      taskId,
      uploadId: ownId,
      name,
      size: sizeOf(content),
      type,
      ...(routine && { routine }),
    })
    .then((made) => (made as { uploadId: string }).uploadId);
  try {
    const uploadId = await answer(begun);
    for (let at = 0; at < content.length;) {
      // Whole groups of base64.
      const chars = Math.floor(pace.bytes / 3) * 4;
      const bytes = content.slice(at, at + chars);
      const asked = monotonic();
      await answer(client.call("file.put.piece", { uploadId, offset: (at / 4) * 3, bytes }));
      // A short last piece says little of the pace: most of its time is the way there and back.
      if (bytes.length === chars) pace.bytes = paced(pace.bytes, monotonic() - asked);
      at += bytes.length;
    }
    const ended = await answer(client.call("file.put.end", { uploadId }));
    return (ended as { fileId: string }).fileId;
  } catch (error) {
    if (givenUp || error instanceof OutcomeUnknownError)
      dropLost(
        client,
        begun.catch(() => ownId),
        engineId,
      );
    throw refusalOf(error, name, routine);
  }
}

/**
 * A file this host holds, put in the task for a routine to be saved with: the engine's id for it. The
 * host lets its copy go; one no save names is removed by the engine after an hour.
 */
export async function putForRoutine(
  { client, policy }: Viewer,
  taskId: string,
  attachmentId: string,
): Promise<RoutineFile> {
  const store = policy.attachments;
  if (store === undefined) throw new Error(NO_FILES);
  if (store.missing([attachmentId]).length > 0) throw new Error(FILE_NOT_KEPT);
  const file = store.get([attachmentId])[0]!;
  try {
    await allFreed(client);
    const id = await put(client, taskId, file, true);
    return { id, name: file.fileName, type: file.mimeType, size: sizeOf(file.content) };
  } finally {
    store.release([attachmentId]);
  }
}

/**
 * What became of a refused message's files, all of them put (`putAs`, by the host's id): the engine
 * keeps them from now with the draft they go back to, and the host lets its own copies go. An engine
 * from before keeps none so: the ones put are removed, and the host's copies stay. Either way, each
 * file the engine held and no longer has is named.
 */
async function keepRefused(
  { client, policy, taken }: Viewer,
  taskId: string,
  ids: readonly string[],
  putAs: ReadonlyMap<string, string>,
  infoOf: ReadonlyMap<string, OutgoingAttachmentInfo>,
  engineId: string | null,
): Promise<RefusedFiles> {
  const held = ids.filter((id) => !putAs.has(id));
  const gone = await Promise.all(
    held.map(async (fileId) => {
      // Its end is read, never its bytes: whether it is there.
      const offset = infoOf.get(fileId)!.sizeBytes;
      try {
        await client.readNow("task.file", { taskId, fileId, offset });
        return false;
      } catch (error) {
        return error instanceof EngineRefusal;
      }
    }),
  );
  const missing = held.filter((_, at) => gone[at]).map((id) => ({ id, why: "gone" as const }));
  const put = [...putAs.values()];
  const fileIds = [...held.filter((_, at) => !gone[at]), ...put];
  try {
    if (fileIds.length > 0) await client.call("file.keep", { taskId, fileIds });
  } catch {
    drop(client, engineId, put);
    return { kept: [], missing };
  }
  policy.attachments?.release([...putAs.keys()]);
  const kept = [...putAs].map(([id, fileId]) => {
    const info = infoOf.get(id)!;
    taken.set(fileId, { info, engineId });
    return { id, file: { id: fileId, ...info } };
  });
  return { kept, missing };
}

/**
 * A message with the files the host holds for it, in one write: every file is put first, and if
 * one is refused nothing is sent and the ones put are removed. The host keeps its copies until the
 * message is taken, so the composer can put the files back and send again. For a composer that
 * keeps files with its draft (`engineFiles`), a message the engine refuses leaves them there
 * (`keepRefused`).
 */
export async function sendWithFiles(
  viewer: Viewer,
  taskId: string,
  text: string,
  ids: readonly string[],
  linkKeys?: readonly string[],
  replyTo?: string,
  quotes?: ReplyQuote[],
  queue = false,
  engineFiles?: readonly AttachmentInfo[],
  past?: true,
  sendId?: string,
  app?: string,
): Promise<string> {
  const { client, put: held, policy, taken } = viewer;
  const store = policy.attachments;
  if (store === undefined) throw new Error(NO_FILES);
  if (ids.length > MAX_MESSAGE_FILES) throw new Error(TOO_MANY_FILES);
  // Kept with a draft from before this viewer, as after a restart.
  const { gatewayId } = client.state.connection;
  for (const { id, ...info } of engineFiles ?? [])
    if (!taken.has(id)) taken.set(id, { info, engineId: gatewayId });
  // A file taken back is on the engine already, under the id the composer names it by.
  const own = ids.filter((id) => !taken.has(id));
  const lost = store.missing(own);
  const inMessage = (fileId: string) => {
    const from = taken.get(fileId)?.from;
    const messages = client.record(taskId)?.messages ?? [];
    return messages.some(({ id, files }) => id !== from && files.some(({ id }) => id === fileId));
  };
  const sent = ids.filter((id) => taken.has(id) && inMessage(id));
  // One let go while older messages are read counts too, while the engine still has it.
  for (const { messageId, fileId } of client.record(taskId)?.filesLetGo ?? []) {
    if (!ids.includes(fileId) || sent.includes(fileId)) continue;
    const from = taken.get(fileId);
    if (from && from.from !== messageId && (await inTask(client, taskId, messageId)))
      sent.push(fileId);
  }
  if (lost.length > 0 || sent.length > 0) {
    const missing = [
      ...lost.map((id) => ({ id, why: "gone" as const })),
      ...sent.map((id) => ({ id, why: "sent" as const })),
    ];
    const files: RefusedFiles = { kept: [], missing };
    throw Object.assign(new Error(lost.length > 0 ? FILE_NOT_KEPT : FILE_SENT), { files });
  }
  const files = store.get(own);
  // As it shows while it goes, in the order sent: each file by this host's copy, or a file taken
  // back by the engine's, which still holds it.
  const ownFile = new Map(own.map((id, at) => [id, files[at]!]));
  const shown = ids.map((id) => {
    const file = ownFile.get(id);
    if (file !== undefined) {
      const { fileName, mimeType, content } = file;
      return { info: { fileName, mimeType, sizeBytes: sizeOf(content) }, from: { content } };
    }
    return { info: taken.get(id)!.info, from: { fileId: id } };
  });
  const attachments = shown.map(({ info }) => info);
  const sources = shown.map(({ from }) => from);
  const going = {
    text,
    attachments,
    files: sources,
    ...(app && { app }),
    ...(quotes?.length && { quotes }),
    ...(replyTo && { replyToId: replyTo }),
    ...(queue && { queue: true as const }),
  };
  // Taken, or sent with no answer: either way the composer keeps nothing to send again.
  const letGo = () => {
    store.release(own);
    for (const id of ids) taken.delete(id);
  };
  const go = async (outgoing: Outgoing) => {
    const links = await checkedLinks(client, botOf(client, taskId), linkKeys);
    const fileIds: string[] = [];
    /** What this send put, by the host's id: the composer may let a file go meanwhile. */
    const putAs = new Map<string, string>();
    const pace: Pace = { bytes: FIRST_PIECE_BYTES };
    /** The engine its files go up to: a message never goes on to another. */
    let engineId: string | null = null;
    /** `file` put, from its start again each time the app's own pause cut it off (#8487). */
    const putThrough = async (file: OutgoingAttachment): Promise<string> => {
      for (;;) {
        try {
          await allFreed(client);
          // Taken back while it waited: nothing more of it goes up.
          if (client.going(taskId, outgoing.id) === undefined) throw new Error(NOT_CONNECTED);
          engineId = client.state.connection.gatewayId;
          return await put(client, taskId, file, false, pace, outgoing.over);
        } catch (error) {
          const again = client.goesAgain(outgoing.id);
          if (again === null) throw error;
          await again;
        }
      }
    };
    try {
      for (const [index, file] of files.entries()) {
        const fileId = await putThrough(file);
        fileIds.push(fileId);
        putAs.set(own[index]!, fileId);
        held.set(own[index]!, fileId);
      }
      const sent = ids.map((id) => putAs.get(id) ?? id);
      const reply = replyTo === undefined ? {} : { replyTo };
      const payload = {
        taskId,
        text,
        files: sent,
        ...links,
        ...reply,
        ...(app && { app }),
        ...(quotes?.length && { quotes }),
        ...(queue && !outgoing.now && { queue: true as const }),
        ...(past && { pastWeekLimit: true as const }),
      };
      // The message may have them from here on: a file let go here meanwhile is no longer removed.
      for (const id of own) held.delete(id);
      const { made } = await client.command("message.send", payload, outgoing);
      return made[0]!;
    } catch (error) {
      // The engine removes them after an hour if nothing has taken them.
      if (mayHaveArrived(error)) throw error;
      // Refused with every file there: they stay with the draft, for as long as its words do.
      if (engineFiles && error instanceof EngineRefusal && putAs.size === own.length) {
        const infoOf = new Map(ids.map((id, at) => [id, attachments[at]!]));
        const files = await keepRefused(viewer, taskId, ids, putAs, infoOf, engineId);
        throw Object.assign(error, { files });
      }
      drop(client, engineId, fileIds);
      throw error;
    } finally {
      for (const id of own) held.delete(id);
    }
  };
  return client.sending(taskId, going, go, sendId).then(
    (messageId) => {
      letGo();
      return messageId;
    },
    (error: unknown) => {
      // A refusal keeps them: the composer puts the draft back from them.
      if (unansweredSend(error)) letGo();
      throw error;
    },
  );
}

/** Every byte of a file of the task, a read at a time. */
export async function readWhole(
  client: EngineClient,
  taskId: string,
  fileId: string,
  size: number,
) {
  const whole = new Uint8Array(size);
  let at = 0;
  for (;;) {
    const read = (await client.read("task.file", { taskId, fileId, offset: at })) as {
      bytes: string;
      done: boolean;
    };
    const bytes = fromBase64(read.bytes);
    if (bytes === null || at + bytes.length > size) return null;
    whole.set(bytes, at);
    at += bytes.length;
    if (read.done || bytes.length === 0) return at === size ? whole : null;
  }
}

/**
 * One piece of a picture read a piece at a time (`PicturePiece`), from `offset`: at most what one
 * answer to a viewer carries (`maxChars`), so the host holds no more of the picture than that.
 * `from` gives the bytes from `offset` on, as many as it has. The first piece must start as its
 * type does, or it is no picture; anything else wrong with the read is null.
 */
export async function picturePiece(
  picture: { mimeType: string; size: number; offset: number; maxChars: number | undefined },
  from: (offset: number) => Promise<Uint8Array | null>,
): Promise<PicturePiece | "not-a-picture" | null> {
  const { size, offset } = picture;
  const mimeType = picture.mimeType.toLowerCase();
  if (offset >= size) return null;
  const bytes = await from(offset);
  if (bytes === null || bytes.length === 0) return null;
  const piece = bytes.subarray(
    0,
    Math.min(bytes.length, chunkBytesFor(picture.maxChars), size - offset),
  );
  if (offset === 0 && !matchesType(mimeType, piece)) return "not-a-picture";
  return {
    status: "piece",
    mimeType,
    bytes: size,
    offset,
    data: toBase64(piece),
    done: offset + piece.length >= size,
  };
}

/** A file of the task's bytes from `offset`, as many as one `task.file` read gives; null if not. */
export const taskFileFrom =
  (client: EngineClient, taskId: string, fileId: string) =>
  async (offset: number): Promise<Uint8Array | null> => {
    const read = (await client.read("task.file", { taskId, fileId, offset })) as {
      bytes: string;
      offset: number;
    };
    return read.offset === offset ? fromBase64(read.bytes) : null;
  };

/** What a piece read answers a viewer: the piece, or why there is none. */
const pieceAnswer = (piece: PicturePiece | "not-a-picture" | null): SentPictureRead =>
  piece === null
    ? { status: "failed", message: "The picture didn't load." }
    : piece === "not-a-picture"
      ? { status: "not-a-picture" }
      : piece;

export const FILE_COMMANDS = {
  async releaseAttachments(command, { client, policy, put: held, taken }) {
    // One the host doesn't hold is the engine's, kept with a draft from before this viewer.
    const engines = new Set(policy.attachments?.missing(command.attachmentIds));
    policy.attachments?.release(command.attachmentIds);
    const { gatewayId } = client.state.connection;
    for (const id of command.attachmentIds) {
      const put = held.get(id);
      const kept = taken.get(id);
      if (put !== undefined) drop(client, gatewayId, [put]);
      // One taken back or refused stays with the engine it was on then.
      else if (kept !== undefined) drop(client, kept.engineId ?? gatewayId, [id]);
      else if (engines.has(id)) drop(client, gatewayId, [id]);
      held.delete(id);
      taken.delete(id);
    }
  },
  async keepAttachments({ attachmentIds }, { policy }) {
    return policy.attachments?.renew(attachmentIds) ?? attachmentIds;
  },
  // The desktop app answers these two for its window before a session does. Any other host has no
  // place on a disk for them.
  async storeAttachments() {
    return null;
  },
  async sweepAttachments() {},
  /**
   * A picture you sent, by its message and its place among the message's files; while it is still
   * on its way, from where its bytes are meanwhile.
   */
  async readSentPicture(command, viewer): Promise<SentPictureRead> {
    const { client, transfers, policy } = viewer;
    const key = viewer.mine(command.key);
    const going = client.going(key, command.messageKey);
    if (going !== undefined) {
      const info = going.attachments[command.index];
      const from = going.files[command.index];
      if (info === undefined || from === undefined) return { status: "gone" };
      if (!isShownPictureType(info.mimeType)) return { status: "not-a-picture" };
      if (isReducedPictureSize(info.sizeBytes)) {
        const picture = {
          mimeType: info.mimeType,
          size: info.sizeBytes,
          offset: command.offset ?? 0,
          maxChars: policy.maxResultChars,
        };
        if ("content" in from) {
          const whole = fromBase64(from.content);
          return pieceAnswer(
            await picturePiece(picture, async (at) => whole?.subarray(at) ?? null),
          );
        }
        return pieceAnswer(await picturePiece(picture, taskFileFrom(client, key, from.fileId)));
      }
      if (info.sizeBytes > MAX_PICTURE_BYTES) return { status: "not-a-picture" };
      const content =
        "content" in from
          ? from.content
          : await readWhole(client, key, from.fileId, info.sizeBytes);
      if (content === null) {
        return { status: "failed", message: "The picture didn't load." };
      }
      return ownPictureRead({ mimeType: info.mimeType, content }, (whole) =>
        transfers.start(viewer, whole, policy.maxResultChars),
      );
    }
    // Drawn on an earlier connection: never read on this one.
    if (command.stamp !== undefined) {
      try {
        heldTo(client, command.stamp);
      } catch {
        return { status: "gone" };
      }
    }
    const message = client
      .record(key)
      ?.messages.find(
        (each) => each.id === command.messageKey || each.commandId === command.messageKey,
      );
    const file = message?.files[command.index];
    if (file === undefined) return { status: "gone" };
    if (!isShownPictureType(file.type)) return { status: "not-a-picture" };
    if (isReducedPictureSize(file.size)) {
      const picture = {
        mimeType: file.type,
        size: file.size,
        offset: command.offset ?? 0,
        maxChars: policy.maxResultChars,
      };
      return pieceAnswer(await picturePiece(picture, taskFileFrom(client, key, file.id)));
    }
    if (file.size > MAX_PICTURE_BYTES) return { status: "not-a-picture" };
    const bytes = await readWhole(client, key, file.id, file.size);
    if (bytes === null) return { status: "failed", message: "The picture didn't load." };
    return ownPictureRead({ mimeType: file.type, content: bytes }, (whole) =>
      transfers.start(viewer, whole, policy.maxResultChars),
    );
  },
  async readFileChunk(command, viewer) {
    return viewer.transfers.chunk(viewer, command.id, command.index);
  },
  async releaseFile(command, viewer) {
    viewer.transfers.release(viewer, command.id);
  },
} satisfies Handlers;
