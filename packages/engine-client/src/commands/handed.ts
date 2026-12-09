// The files a bot handed over in a task (`send_file`), read as a gateway's are: a picture to draw,
// a file to open or save, and the task's list of them for "Sent in chat". Each is a file of the
// task's own messages, read with `task.file` only while the engine the screen drew it from is still
// the connected one. Nothing a file holds is logged.
import {
  cleanFileName,
  fromBase64,
  type GatewayStamp,
  MAX_CHAT_FILE_BYTES,
  MAX_HANDED_FILES,
  ownPictureRead,
  toBase64,
  type ChatFileRead,
  type ChatPictureRead,
  type HandedFileList,
} from "@clawtrate/core";
import type { Message, TaskFile } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { isHandedPicture } from "../fold/transcript.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldTo } from "./bots.ts";
import { readWhole } from "./files.ts";

const PICTURE_FAILED = "The picture didn't load.";
const FILE_FAILED = "The file didn't load.";

const NO_MESSAGES: readonly Message[] = [];

/** The task's messages this client holds: the same array until one of them changes. */
const messagesOf = (viewer: Viewer, key: string) =>
  viewer.client.record(key)?.messages ?? NO_MESSAGES;

/** The files the bot handed over in the task, oldest first, each with its message's place. */
function handed(messages: readonly Message[]): { file: TaskFile; seq: number }[] {
  return messages.flatMap((message) =>
    message.role === "bot" && message.file !== null
      ? [{ file: message.file, seq: message.ordinal }]
      : [],
  );
}

const handedFile = (viewer: Viewer, key: string, id: string) =>
  handed(messagesOf(viewer, key)).find(({ file }) => file.id === id)?.file;

/**
 * A file the bot handed over in the task, for the host to save: its size as the engine gave it, and
 * its bytes from the first, a `task.file` read at a time. The task must be one this client follows,
 * and every read is held to the engine `stamp` names: once another engine or none is connected,
 * the next read throws, as do a refused read, a piece that isn't where the last one ended and one
 * that isn't base64. Counting the bytes against the size is the caller's.
 */
export function handedForSave(
  client: EngineClient,
  stamp: GatewayStamp,
  taskId: string,
  fileId: string,
): { size: number; pieces(): AsyncGenerator<Uint8Array> } {
  heldTo(client, stamp);
  const messages = client.record(taskId)?.messages ?? NO_MESSAGES;
  const file = handed(messages).find((each) => each.file.id === fileId)?.file;
  if (file === undefined) throw new Error(FILE_FAILED);
  return {
    size: file.size,
    async *pieces() {
      for (let at = 0; ; ) {
        heldTo(client, stamp);
        const read = (await client.read("task.file", { taskId, fileId, offset: at })) as {
          offset: number;
          bytes: string;
          done: boolean;
        };
        const bytes = fromBase64(read.bytes);
        if (bytes === null || read.offset !== at) throw new Error(FILE_FAILED);
        if (bytes.length > 0) yield bytes;
        at += bytes.length;
        if (read.done || bytes.length === 0) return;
      }
    },
  };
}

/** "Sent in chat" of a task's messages: the same list for the same messages. */
const lists = new WeakMap<readonly Message[], HandedFileList>();

export const HANDED_COMMANDS = {
  /** A picture the bot handed over, drawn only from bytes of a type drawn. */
  async readChatPicture(command, viewer): Promise<ChatPictureRead> {
    // Only a picture drawn from this engine is read from it: one with no stamp is never read.
    if (command.stamp === undefined) return { status: "failed", message: PICTURE_FAILED };
    heldTo(viewer.client, command.stamp);
    const key = viewer.mine(command.key);
    const file = handedFile(viewer, key, command.artifactId);
    if (file === undefined || !isHandedPicture(file)) {
      return { status: "failed", message: PICTURE_FAILED };
    }
    const bytes = await readWhole(viewer.client, key, file.id, file.size);
    if (bytes === null) return { status: "failed", message: PICTURE_FAILED };
    const read = ownPictureRead({ mimeType: file.type, content: toBase64(bytes) }, (whole) =>
      viewer.transfers.start(viewer, whole, viewer.policy.maxResultChars),
    );
    return read.status === "content" || read.status === "failed"
      ? read
      : { status: "failed", message: PICTURE_FAILED };
  },
  /** A file the bot handed over, its bytes as the engine serves them, up to what a viewer takes. */
  async readChatFile(command, viewer): Promise<ChatFileRead> {
    heldTo(viewer.client, command.stamp);
    const key = viewer.mine(command.key);
    const file = handedFile(viewer, key, command.artifactId);
    if (file === undefined) return { status: "failed", message: FILE_FAILED };
    if (file.size > MAX_CHAT_FILE_BYTES) return { status: "too-large", limit: MAX_CHAT_FILE_BYTES };
    const bytes = await readWhole(viewer.client, key, file.id, file.size);
    if (bytes === null) return { status: "failed", message: FILE_FAILED };
    const { transfers, policy } = viewer;
    return {
      status: "content",
      mimeType: file.type.toLowerCase(),
      bytes: bytes.length,
      transfer: transfers.start(viewer, bytes, policy.maxResultChars),
    };
  },
  /**
   * "Sent in chat": the files that aren't pictures, built from the task's messages this client
   * holds, newest first. Pictures open from the conversation, as on a gateway.
   */
  async listHandedFiles(command, viewer): Promise<HandedFileList> {
    heldTo(viewer.client, command.stamp);
    const key = viewer.mine(command.key);
    const messages = messagesOf(viewer, key);
    const known = lists.get(messages);
    if (known !== undefined) return known;
    const files = handed(messages)
      .filter(({ file }) => !isHandedPicture(file))
      .reverse()
      .map(({ file, seq }) => ({
        artifactId: file.id,
        name: cleanFileName(file.name),
        mimeType: file.type,
        sizeBytes: file.size,
        seq,
      }));
    const list = { files: files.slice(0, MAX_HANDED_FILES), total: files.length };
    lists.set(messages, list);
    return list;
  },
} satisfies Handlers;
