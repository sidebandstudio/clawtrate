// A person's files on a message: each file the host holds goes up to the engine a piece at a time,
// then one `message.send` names them all. A picture sent is read back with `task.file`.
import {
  fromBase64,
  isShownPictureType,
  type AttachmentStore,
  MAX_PICTURE_BYTES,
  ownPictureRead,
  toBase64,
  type OutgoingAttachment,
  type SentPictureRead,
} from "@clawtrate/core";
import {
  MAX_MESSAGE_FILES,
  MAX_PUT_PIECE_BYTES,
  MAX_SENT_FILE_BYTES,
  TOO_MUCH_WAITING,
} from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { OutcomeUnknownError } from "../errors.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldTo } from "./bots.ts";
import { botOf, checkedLinks } from "./links.ts";

/** The words a screen already shows for a file this host cannot send. */
export const NO_FILES = "This host does not take files.";
/** The words a screen already shows for a message of more files than it may carry. */
export const TOO_MANY_FILES = "Too many files for one message.";
const MB = 1024 * 1024;
export const fileTooLarge = (name: string) =>
  `${name} is too large. Files can be up to ${MAX_SENT_FILE_BYTES / MB} MB.`;
/** A file whose upload ended before it was all there: the engine no longer has it. */
export const fileStopped = (name: string) => `${name} stopped part way. Send the message again.`;

/** One piece: at most the engine's piece, in whole groups of base64. */
const PIECE_BYTES = MAX_PUT_PIECE_BYTES - (MAX_PUT_PIECE_BYTES % 3);
const PIECE_CHARS = (PIECE_BYTES / 3) * 4;

/**
 * The options of the store an engine host holds a person's files in until a message takes them:
 * every file up to the engine's ceiling, whatever its type, 128 MB waiting in all, in its words.
 */
export const ENGINE_ATTACHMENTS = {
  maxTotalBytes: 128 * MB,
  ceiling: { bytes: MAX_SENT_FILE_BYTES, refusal: fileTooLarge },
  noRoom: TOO_MUCH_WAITING,
} satisfies Omit<ConstructorParameters<typeof AttachmentStore>[0], "newId">;

/**
 * Why one file didn't go up, in words that name it: the engine's own, except its size limit and an
 * upload that ended part way, by the engine or by a dropped connection.
 */
function refusalOf(error: unknown, name: string): unknown {
  if (error instanceof OutcomeUnknownError) return new Error(fileStopped(name));
  if (!(error instanceof EngineRefusal)) return error;
  if (error.reason === `A file is at most ${MAX_SENT_FILE_BYTES / MB} MB.`) {
    return new Error(fileTooLarge(name));
  }
  if (error.reason === "That upload is not open.") return new Error(fileStopped(name));
  return error;
}

const sizeOf = (base64: string) =>
  (base64.length / 4) * 3 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);

/**
 * Files put and not sent, removed; one already gone or sent stays as it is. Never waited on: after
 * a drop they go once the connection is back, and the engine removes any left after an hour.
 */
export const drop = (client: EngineClient, fileIds: readonly string[]) => {
  for (const fileId of fileIds) client.call("file.drop", { fileId }).catch(() => {});
};

/**
 * An upload whose end was answered on a connection that dropped first: the engine may hold its
 * file. Once connected again, and only to the engine the upload went to, the same end names it,
 * and it is dropped; one the engine refuses (sent, dropped, expired, or an engine that started
 * again) leaves nothing to drop.
 */
function dropLost(client: EngineClient, uploadId: string, engineId: string | null) {
  const check = () => {
    const { status, gatewayId } = client.state.connection;
    if (status !== "connected") return;
    stop();
    if (gatewayId !== engineId) return;
    client.call("file.put.end", { uploadId }).then(
      (ended) => drop(client, [(ended as { fileId: string }).fileId]),
      () => {},
    );
  };
  const stop = client.store.subscribe(check);
  check();
}

/** A file's content in pieces of at most the engine's, each its own base64. */
function* slices(content: string) {
  for (let at = 0; at < content.length; at += PIECE_CHARS)
    yield content.slice(at, at + PIECE_CHARS);
}

async function* toAsync<T>(items: Iterable<T>) {
  yield* items;
}

/** One file put in the task, in order from its first byte: the engine's id for it. */
const put = (client: EngineClient, taskId: string, file: OutgoingAttachment) =>
  putPieces(
    client,
    taskId,
    { name: file.fileName, type: file.mimeType, size: sizeOf(file.content) },
    slices(file.content),
  );

/**
 * One file put in the task from its pieces in order, each base64 of at most the engine's piece:
 * the engine's id for it. No piece is held longer than it takes to put it.
 */
export async function putPieces(
  client: EngineClient,
  taskId: string,
  file: { name: string; type: string; size: number },
  pieces: Iterable<string> | AsyncIterable<string>,
) {
  const { name, type, size } = file;
  const engineId = client.state.connection.gatewayId;
  const next = (Symbol.asyncIterator in pieces ? pieces : toAsync(pieces))[Symbol.asyncIterator]();
  // Its first piece is there before the upload begins: a file that can't be read begins none.
  let piece = await next.next();
  try {
    const begun = await client.call("file.put.begin", { taskId, name, size, type });
    const { uploadId } = begun as { uploadId: string };
    for (let offset = 0; piece.done !== true; piece = await next.next()) {
      await client.call("file.put.piece", { uploadId, offset, bytes: piece.value });
      offset += sizeOf(piece.value);
    }
    const ended = client.call("file.put.end", { uploadId }) as Promise<{ fileId: string }>;
    ended.catch((error: unknown) => {
      if (error instanceof OutcomeUnknownError) dropLost(client, uploadId, engineId);
    });
    return (await ended).fileId;
  } catch (error) {
    throw refusalOf(error, name);
  }
}

/**
 * A message with the files the host holds for it, in one write: every file is put first, and if
 * one is refused nothing is sent and the ones put are removed. The host keeps its copies until the
 * message is taken, so the composer can put the files back and send again.
 */
export async function sendWithFiles(
  viewer: Viewer,
  taskId: string,
  text: string,
  ids: readonly string[],
  linkKeys?: readonly string[],
): Promise<string> {
  const { client, put: held, policy, taken } = viewer;
  const store = policy.attachments;
  if (store === undefined) throw new Error(NO_FILES);
  if (ids.length > MAX_MESSAGE_FILES) throw new Error(TOO_MANY_FILES);
  // A file taken back is on the engine already, under the id the composer names it by.
  const own = ids.filter((id) => !taken.has(id));
  const files = store.get(own);
  const links = await checkedLinks(client, botOf(client, taskId), linkKeys);
  const fileIds: string[] = [];
  /** What this send put, by the host's id: the composer may let a file go meanwhile. */
  const putAs = new Map<string, string>();
  try {
    for (const [index, file] of files.entries()) {
      const fileId = await put(client, taskId, file);
      fileIds.push(fileId);
      putAs.set(own[index]!, fileId);
      held.set(own[index]!, fileId);
    }
    const { made } = await client.command("message.send", {
      taskId,
      text,
      files: ids.map((id) => putAs.get(id) ?? id),
      ...links,
    });
    store.release(own);
    for (const id of ids) taken.delete(id);
    return made[0]!;
  } catch (error) {
    drop(client, fileIds);
    throw error;
  } finally {
    for (const id of own) held.delete(id);
  }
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

export const FILE_COMMANDS = {
  async releaseAttachments(command, { client, policy, put: held, taken }) {
    policy.attachments?.release(command.attachmentIds);
    const fileIds = command.attachmentIds.flatMap((id) =>
      taken.delete(id) ? [id] : (held.get(id) ?? []),
    );
    for (const id of command.attachmentIds) held.delete(id);
    drop(client, fileIds);
  },
  /** A picture you sent, by its message and its place among the message's files. */
  async readSentPicture(command, viewer): Promise<SentPictureRead> {
    const { client, transfers, policy } = viewer;
    const key = viewer.mine(command.key);
    // Drawn on an earlier connection: never read on this one.
    if (command.stamp !== undefined) {
      try {
        heldTo(client, command.stamp);
      } catch {
        return { status: "gone" };
      }
    }
    const message = client.record(key)?.messages.find((each) => each.id === command.messageKey);
    const file = message?.files[command.index];
    if (file === undefined) return { status: "gone" };
    if (!isShownPictureType(file.type) || file.size > MAX_PICTURE_BYTES) {
      return { status: "not-a-picture" };
    }
    const bytes = await readWhole(client, key, file.id, file.size);
    if (bytes === null) return { status: "failed", message: "The picture didn't load." };
    return ownPictureRead({ mimeType: file.type, content: toBase64(bytes) }, (whole) =>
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
