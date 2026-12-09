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
import type { TaskFile } from "@clawtrate/engine/wire";
import { isHandedPicture } from "../fold/transcript.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldTo } from "./bots.ts";
import { readWhole } from "./files.ts";

const PICTURE_FAILED = "The picture didn't load.";
const FILE_FAILED = "The file didn't load.";

/** The files the bot handed over in the task, oldest first, each with its message's place. */
function handed(viewer: Viewer, key: string): { file: TaskFile; seq: number }[] {
  return (viewer.client.record(key)?.messages ?? []).flatMap((message) =>
    message.role === "bot" && message.file !== null
      ? [{ file: message.file, seq: message.ordinal }]
      : [],
  );
}

const handedFile = (viewer: Viewer, key: string, id: string) =>
  handed(viewer, key).find(({ file }) => file.id === id)?.file;

export const HANDED_COMMANDS = {
  /** A picture the bot handed over, drawn only from bytes of a type drawn. */
  async readChatPicture(command, viewer): Promise<ChatPictureRead> {
    const key = viewer.mine(command.key);
    if (command.stamp !== undefined) heldTo(viewer.client, command.stamp);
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
    const key = viewer.mine(command.key);
    heldTo(viewer.client, command.stamp);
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
    const key = viewer.mine(command.key);
    heldTo(viewer.client, command.stamp);
    const files = handed(viewer, key)
      .filter(({ file }) => !isHandedPicture(file))
      .reverse()
      .map(({ file, seq }) => ({
        artifactId: file.id,
        name: cleanFileName(file.name),
        mimeType: file.type,
        sizeBytes: file.size,
        seq,
      }));
    return { files: files.slice(0, MAX_HANDED_FILES), total: files.length };
  },
} satisfies Handlers;
