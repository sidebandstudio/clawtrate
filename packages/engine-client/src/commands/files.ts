// A person's files on a message: each file the host holds goes up to the engine a piece at a time,
// then one `message.send` names them all. A picture sent is read back with `task.file`.
import {
  fromBase64,
  isShownPictureType,
  MAX_PICTURE_BYTES,
  ownPictureRead,
  toBase64,
  type OutgoingAttachment,
  type SentPictureRead,
} from "@clawtrate/core";
import type { EngineClient } from "../client.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers, Viewer } from "../session.ts";

/** The words a screen already shows for a file this host cannot send. */
export const NO_FILES = "This host does not take files.";
/** The words a screen already shows for a message of more files than it may carry. */
export const TOO_MANY_FILES = "Too many files for one message.";
/** A file the engine stopped taking before it was all there: its upload is gone. */
export const FILE_STOPPED = "A file stopped before it was all sent. Send it again.";
export const fileTooLarge = (name: string) => `${name} is larger than 32 MB.`;

/** The most files the engine takes on one message. */
const MAX_MESSAGE_FILES = 10;
/** One piece: at most the engine's 1 MB, in whole groups of base64. */
const PIECE_BYTES = 1_048_575;
const PIECE_CHARS = (PIECE_BYTES / 3) * 4;

/** The engine's refusal of one file, in words that name it where it says only "a file". */
function refusalOf(error: unknown, name: string): unknown {
  if (!(error instanceof EngineRefusal)) return error;
  if (error.reason === "A file is at most 32 MB.") return new Error(fileTooLarge(name));
  if (error.reason === "That upload is not open.") return new Error(FILE_STOPPED);
  return error;
}

const sizeOf = (base64: string) =>
  (base64.length / 4) * 3 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);

/** One file put in the task, in order from its first byte: the engine's id for it. */
async function put(client: EngineClient, taskId: string, file: OutgoingAttachment) {
  const { fileName: name, mimeType: type, content } = file;
  try {
    const begun = await client.call("file.put.begin", {
      taskId,
      name,
      size: sizeOf(content),
      type,
    });
    const { uploadId } = begun as { uploadId: string };
    for (let at = 0; at < content.length; at += PIECE_CHARS) {
      const bytes = content.slice(at, at + PIECE_CHARS);
      await client.call("file.put.piece", { uploadId, offset: (at / 4) * 3, bytes });
    }
    const { fileId } = (await client.call("file.put.end", { uploadId })) as { fileId: string };
    return fileId;
  } catch (error) {
    throw refusalOf(error, name);
  }
}

/** Files put and not sent, removed; one already gone or sent stays as it is. */
const drop = (client: EngineClient, fileIds: readonly string[]) =>
  Promise.all(fileIds.map((fileId) => client.call("file.drop", { fileId }).catch(() => {})));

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
): Promise<string> {
  const { client, put: held, policy } = viewer;
  const store = policy.attachments;
  if (store === undefined) throw new Error(NO_FILES);
  if (ids.length > MAX_MESSAGE_FILES) throw new Error(TOO_MANY_FILES);
  const files = store.get(ids);
  const fileIds: string[] = [];
  try {
    for (const [index, file] of files.entries()) {
      const fileId = await put(client, taskId, file);
      fileIds.push(fileId);
      held.set(ids[index]!, fileId);
    }
    const { made } = await client.command("message.send", { taskId, text, files: fileIds });
    store.release(ids);
    return made[0]!;
  } catch (error) {
    await drop(client, fileIds);
    throw error;
  } finally {
    for (const id of ids) held.delete(id);
  }
}

/** Every byte of a file of the task, a read at a time. */
async function readWhole(client: EngineClient, taskId: string, fileId: string, size: number) {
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
  async releaseAttachments(command, { client, policy, put: held }) {
    policy.attachments?.release(command.attachmentIds);
    const fileIds = command.attachmentIds.flatMap((id) => held.get(id) ?? []);
    for (const id of command.attachmentIds) held.delete(id);
    await drop(client, fileIds);
  },
  /** A picture you sent, by its message and its place among the message's files. */
  async readSentPicture(command, viewer): Promise<SentPictureRead> {
    const { client, transfers, policy } = viewer;
    const key = viewer.mine(command.key);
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
