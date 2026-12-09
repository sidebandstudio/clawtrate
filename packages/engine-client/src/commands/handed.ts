// The files a bot handed over in a task (`send_file`), read as a gateway's are: a picture to draw,
// a file to open or save, and the task's list of them for "Sent in chat". Each is a file of the
// task's own messages, read with `task.file` only while the engine the screen drew it from is still
// the connected one. Nothing a file holds is logged.
import {
  cleanFileName,
  MAX_CHAT_FILE_BYTES,
  MAX_HANDED_FILES,
  ownPictureRead,
  toBase64,
  type ChatFileRead,
  type ChatPictureRead,
  type HandedFileList,
} from "@clawtrate/core";
import type { HandedFile, Message, TaskFile } from "@clawtrate/engine/wire";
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

/** A file the bot handed over in one of the task's messages this client holds. */
const handedFile = (viewer: Viewer, key: string, id: string): TaskFile | undefined =>
  messagesOf(viewer, key).find((message) => message.role === "bot" && message.file?.id === id)
    ?.file ?? undefined;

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
  return all;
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
    // One of a message older than those held is found in the task's whole list.
    const file =
      handedFile(viewer, key, command.artifactId) ??
      (await allHanded(viewer.client, key)).find((each) => each.id === command.artifactId);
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
   * "Sent in chat": every file the task's bot handed over that isn't a picture, newest first, read
   * from the engine. Pictures open from the conversation, as on a gateway.
   */
  async listHandedFiles(command, viewer): Promise<HandedFileList> {
    heldTo(viewer.client, command.stamp);
    const key = viewer.mine(command.key);
    const messages = messagesOf(viewer, key);
    const known = lists.get(messages);
    if (known !== undefined) return known;
    const files = (await allHanded(viewer.client, key))
      .filter((file) => !isHandedPicture(file))
      .map((file) => ({
        artifactId: file.id,
        name: cleanFileName(file.name),
        mimeType: file.type,
        sizeBytes: file.size,
        seq: file.ordinal,
      }));
    const list = { files: files.slice(0, MAX_HANDED_FILES), total: files.length };
    lists.set(messages, list);
    return list;
  },
} satisfies Handlers;
