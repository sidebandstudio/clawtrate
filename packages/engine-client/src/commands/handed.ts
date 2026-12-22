// The files a bot handed over in a task (`send_file`), read as a gateway's are: a picture to draw,
// a file to open or save, and the task's list of them for "Sent in chat". Each is a file of the
// task's own messages, read with `task.file` only while the engine the screen drew it from is still
// the connected one. Nothing a file holds is logged.
import {
  chatDocument,
  cleanFileName,
  fromBase64,
  type GatewayStamp,
  isReducedPictureSize,
  MAX_CHAT_FILE_BYTES,
  MAX_HANDED_FILES,
  ownPictureRead,
  type ChatFileRead,
  type ChatPictureRead,
  type HandedFileList,
} from "@clawtrate/core";
import { FILE_GONE, type HandedFile, type Message, type TaskFile } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { isHandedPicture } from "../fold/transcript.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldTo } from "./bots.ts";
import { exchangedFile } from "./exchange.ts";
import { picturePiece, readWhole, taskFileFrom } from "./files.ts";

const PICTURE_FAILED = "The picture didn't load.";
const FILE_FAILED = "The file didn't load.";

const NO_MESSAGES: readonly Message[] = [];

/** The task's messages this client holds: the same array until one of them changes. */
const messagesOf = (viewer: Viewer, key: string) =>
  viewer.client.record(key)?.messages ?? NO_MESSAGES;

/** A file the bot handed over in one of the task's messages this client holds. */
const handedFile = (viewer: Viewer, key: string, id: string): TaskFile | undefined =>
  messagesOf(viewer, key).find((message) => message.role === "bot" && message.file?.id === id)
    ?.file ?? undefined;

/** Each task's whole list as last read, so a Save from it finds a file older than those held. */
const listed = new WeakMap<EngineClient, Map<string, readonly HandedFile[]>>();

/** At most this many pages of `task.handed` are read for one list: 10,000 files. */
const MAX_HANDED_PAGES = 50;

/**
 * Every file the task's bot handed over, newest first, paged from the engine (`task.handed`): those
 * of messages older than the ones this client holds too.
 */
async function allHanded(client: EngineClient, key: string): Promise<HandedFile[]> {
  const all: HandedFile[] = [];
  let after: number | null = null;
  for (let page = 0; page < MAX_HANDED_PAGES; page += 1) {
    const read = (await client.read("task.handed", {
      taskId: key,
      ...(after === null ? {} : { after }),
    })) as { files: HandedFile[]; next: number | null };
    all.push(...read.files);
    if (read.next === null) break;
    after = read.next;
  }
  const byTask = listed.get(client) ?? new Map<string, readonly HandedFile[]>();
  listed.set(client, byTask.set(key, all));
  return all;
}

/**
 * A file the bot handed over in the task, for the host to save: its name as the conversation shows
 * it, its size as the engine gave it, and its bytes from the first, a `task.file` read at a time.
 * The task must be one this client follows, or one an exchange read here gave the file of, and every
 * read is held to the engine `stamp` names: once another engine or none is connected, the next read
 * throws, as do a refused read, a piece that isn't where the last one ended and one that isn't
 * base64. Counting the bytes against the size is the caller's.
 */
export function handedForSave(
  client: EngineClient,
  stamp: GatewayStamp,
  taskId: string,
  fileId: string,
): { name: string; size: number; pieces(): AsyncGenerator<Uint8Array> } {
  heldTo(client, stamp);
  const messages = client.record(taskId)?.messages ?? NO_MESSAGES;
  // One of the messages held, else one "Sent in chat" listed from the task's older messages.
  const file =
    messages.find((message) => message.role === "bot" && message.file?.id === fileId)?.file ??
    listed
      .get(client)
      ?.get(taskId)
      ?.find((each) => each.id === fileId) ??
    exchangedFile(client, taskId, fileId);
  if (file === undefined || file === null) throw new Error(FILE_FAILED);
  return {
    name: cleanFileName(file.name),
    size: file.size,
    async *pieces() {
      for (let at = 0; ;) {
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
    if (isReducedPictureSize(file.size)) {
      const picture = {
        mimeType: file.type,
        size: file.size,
        offset: command.offset ?? 0,
        maxChars: viewer.policy.maxResultChars,
      };
      const piece = await picturePiece(picture, taskFileFrom(viewer.client, key, file.id));
      return typeof piece === "object" && piece !== null
        ? piece
        : { status: "failed", message: PICTURE_FAILED };
    }
    const bytes = await readWhole(viewer.client, key, file.id, file.size);
    if (bytes === null) return { status: "failed", message: PICTURE_FAILED };
    const read = ownPictureRead({ mimeType: file.type, content: bytes }, (whole) =>
      viewer.transfers.start(viewer, whole, viewer.policy.maxResultChars),
    );
    return read.status === "content" || read.status === "failed"
      ? read
      : { status: "failed", message: PICTURE_FAILED };
  },
  /** A file the bot handed over, its bytes as the engine serves them, up to what a viewer takes. */
  async readChatFile(command, viewer): Promise<ChatFileRead> {
    heldTo(viewer.client, command.stamp);
    // One an exchange gave is in the other bot's task, which this viewer needn't have open.
    const exchanged = exchangedFile(viewer.client, command.key, command.artifactId);
    const key = exchanged ? command.key : viewer.mine(command.key);
    // One of a message older than those held is found in the task's whole list.
    const file =
      exchanged ??
      handedFile(viewer, key, command.artifactId) ??
      (await allHanded(viewer.client, key)).find((each) => each.id === command.artifactId);
    if (file === undefined) return { status: "failed", message: FILE_FAILED };
    if (file.size > MAX_CHAT_FILE_BYTES) return { status: "too-large", limit: MAX_CHAT_FILE_BYTES };
    let bytes: Uint8Array | null;
    try {
      bytes = await readWhole(viewer.client, key, file.id, file.size);
    } catch (error) {
      // Its bytes are no longer kept: it says so, and a second try would find nothing (#3864).
      if (error instanceof EngineRefusal && error.reason === FILE_GONE)
        return { status: "failed", message: FILE_GONE, gone: true };
      throw error;
    }
    if (bytes === null) return { status: "failed", message: FILE_FAILED };
    const { transfers, policy } = viewer;
    return {
      status: "content",
      mimeType: file.type.toLowerCase(),
      bytes: bytes.length,
      transfer: transfers.start(viewer, bytes, policy.maxResultChars),
    };
  },
  /** Every file the task's bot handed over, newest first. */
  async listHandedFiles(command, viewer): Promise<HandedFileList> {
    heldTo(viewer.client, command.stamp);
    const key = viewer.mine(command.key);
    // A list is kept by its task's messages: with no record yet there are none, so it isn't kept.
    const messages = viewer.client.record(key)?.messages;
    const known = messages === undefined ? undefined : lists.get(messages);
    if (known !== undefined) return known;
    const files = (await allHanded(viewer.client, key)).map((file) => {
      const document = chatDocument(file.document);
      return {
        artifactId: file.id,
        name: cleanFileName(file.name),
        mimeType: file.type,
        sizeBytes: file.size,
        seq: file.ordinal,
        ...(document && { document }),
      };
    });
    const list = { files: files.slice(0, MAX_HANDED_FILES), total: files.length };
    if (messages !== undefined) lists.set(messages, list);
    return list;
  },
} satisfies Handlers;
