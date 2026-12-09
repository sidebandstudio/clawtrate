// The Files tab on the engine: the files a bot changed in a task, its own folder, and a file of
// either. A name is shown as the engine gives it and its path only ever goes back; each read stays
// on the connection it began on.
import {
  fromBase64,
  gatewayStamp,
  GATEWAY_CHANGED_MESSAGE,
  MAX_TRANSFER_BYTES,
  sameStamp,
  sha256Hex,
  utf8Strict,
  type FileFacts,
  type FileKind,
  type FileRead,
  type GatewayStamp,
  type TaskFile,
  type WorkspaceEntry,
} from "@clawtrate/core";
import type { FolderEntry, FolderFilePiece, TaskChangedFile } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import type { Handlers, Viewer } from "../session.ts";
import { heldTo } from "./bots.ts";

/** Holds a read to the connection it began on: after each wait, it goes on only if that is still it. */
function holdHere(client: EngineClient): () => void {
  const stamp = gatewayStamp(client.state.connection);
  return () => heldTo(client, stamp);
}

/** A name as the engine shows one: each control or format character as U+FFFD. */
const shown = (name: string) => name.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "\ufffd");

const taskFileOf = (file: TaskChangedFile): TaskFile => ({
  path: file.path,
  // Its folder is drawn from the engine's name for its path, never from the path.
  workspacePath: file.outside ? null : file.name,
  name: file.name.split("/").at(-1)!,
  kind: "modified",
  missing: !file.present,
  size: file.size,
  updatedAt: file.at,
});

/** Room kept in an answer for what is not a file, as a gateway's list keeps it. */
const ANSWER_ROOM = 4_096;

/** The files that fit the viewer's channel, newest change first; the rest are counted. */
function fitting(files: TaskFile[], maxChars: number | undefined) {
  if (maxChars === undefined) return { kept: files, omitted: 0 };
  let used = ANSWER_ROOM;
  const kept: TaskFile[] = [];
  for (const file of files) {
    used += JSON.stringify(file).length + 1;
    if (used > maxChars) break;
    kept.push(file);
  }
  return { kept, omitted: files.length - kept.length };
}

const entryOf = (entry: FolderEntry): WorkspaceEntry => ({
  path: entry.path,
  name: entry.name,
  kind: entry.kind === "folder" ? "directory" : "file",
  size: entry.kind === "folder" ? null : entry.size,
  updatedAt: entry.changedAt,
});

/**
 * Of each connection: the engine's mark for each page of a folder the screen may ask for by its
 * number, and the folder read under way. The engine reads one folder at a time a connection, so
 * each read waits for the one before it.
 */
type Folders = { stamp: GatewayStamp; marks: Map<string, string>; reading: Promise<unknown> };
const folders = new WeakMap<EngineClient, Folders>();

/** The client's folders; its marks are forgotten when its connection is another. */
function foldersOf(client: EngineClient): Folders {
  const stamp = gatewayStamp(client.state.connection);
  const held = folders.get(client);
  if (held !== undefined && sameStamp(held.stamp, stamp)) return held;
  const fresh = { stamp, marks: new Map(), reading: held?.reading ?? Promise.resolve() };
  folders.set(client, fresh);
  return fresh;
}

const pageKey = (botId: string, path: string, offset: number) =>
  JSON.stringify([botId, path, offset]);

const PICTURES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** What the reader draws of a file, by the engine's type; a file of no type is text if it reads as text. */
function kindOf(type: string, bytes: Uint8Array): { kind: FileKind; mimeType: string } | null {
  if (PICTURES.has(type)) return { kind: "image", mimeType: type };
  if (type === "text/plain") return { kind: "text", mimeType: type };
  if (type !== "application/octet-stream" || bytes.includes(0) || utf8Strict(bytes) === null) {
    return null;
  }
  return { kind: "text", mimeType: "text/plain" };
}

/** A whole file by its exact path, a piece at a time, as the reader takes it. */
async function readFile(
  viewer: Viewer,
  kind: "task.files.file" | "bot.workspace.file",
  asked: Record<string, string>,
): Promise<FileRead> {
  const { client, transfers, policy } = viewer;
  const hold = holdHere(client);
  const parts: Uint8Array[] = [];
  let facts: FileFacts | null = null;
  for (let at = 0; ;) {
    const piece = (await client.read(kind, { ...asked, offset: at })) as FolderFilePiece;
    hold();
    facts = {
      name: shown(piece.name),
      path: asked.path!,
      size: piece.size,
      updatedAt: piece.changedAt,
      mimeType: piece.type,
    };
    if (piece.bytes === null || piece.size > MAX_TRANSFER_BYTES) {
      const limit = {
        code: "text-too-large",
        size: piece.size,
        limit: MAX_TRANSFER_BYTES,
      } as const;
      return { status: "cannot-show", facts, limit };
    }
    const bytes = fromBase64(piece.bytes);
    if (bytes === null)
      return { status: "failed", message: "The file's content could not be read." };
    parts.push(bytes);
    at += bytes.length;
    if (piece.done || bytes.length === 0) break;
  }
  const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    data.set(part, at);
    at += part.length;
  }
  const drawn = kindOf(facts.mimeType!, data);
  if (drawn === null) {
    return { status: "cannot-show", facts, limit: { code: "not-text-or-media", mimeType: null } };
  }
  return {
    status: "content",
    facts: { ...facts, mimeType: drawn.mimeType },
    reader: kind === "task.files.file" ? "sessions.files.get" : "agents.workspace.get",
    ...drawn,
    bytes: data.length,
    hash: sha256Hex(data),
    transfer: transfers.start(viewer, data, policy.maxResultChars),
  };
}

export const WORK_FILE_COMMANDS = {
  /** Every file the task's list holds, a page at a time to its end. */
  async listTaskFiles(command, { client, mine, policy }) {
    const key = mine(command.key);
    const hold = holdHere(client);
    const files: TaskFile[] = [];
    for (let after: number | null = null; ;) {
      const page = (await client.read("task.files", { taskId: key, after })) as {
        files: TaskChangedFile[];
        next: number | null;
      };
      hold();
      files.push(...page.files.map(taskFileOf));
      if (page.next === null) break;
      after = page.next;
    }
    const { kept, omitted } = fitting(files, policy.maxResultChars);
    return {
      key,
      root: null,
      // A task's files are in its bot's own folder.
      folder: { kind: "workspace", sameAsWorkspace: true },
      gitCheckout: null,
      files: kept,
      omitted,
      checkedAt: Date.now(),
    };
  },
  async readTaskFile(command, viewer) {
    const taskId = viewer.mine(command.key);
    return readFile(viewer, "task.files.file", { taskId, path: command.path });
  },
  /**
   * A page of a folder by its number: the first from the folder's start, any other from the mark
   * the page before it gave on this connection. One asked by a number this connection gave no mark
   * for was drawn on an earlier one, and is never read here.
   */
  async listWorkspace(command, { client }) {
    const { botId, path, offset } = command;
    const held = foldersOf(client);
    const after = offset === 0 ? null : held.marks.get(pageKey(botId, path, offset));
    if (after === undefined) throw new Error(GATEWAY_CHANGED_MESSAGE);
    const hold = holdHere(client);
    const read = held.reading.then(() => client.read("bot.workspace", { botId, path, after }));
    held.reading = read.catch(() => {});
    const page = (await read) as { entries: FolderEntry[]; next: string | null };
    hold();
    const entries = page.entries.map(entryOf);
    const nextOffset = offset + entries.length;
    if (page.next !== null) held.marks.set(pageKey(botId, path, nextOffset), page.next);
    return {
      botId,
      path,
      entries,
      // Its whole count is known once its last page is read; until then, that there are more.
      totalEntries: page.next === null ? nextOffset : nextOffset + 1,
      offset,
      nextOffset,
      checkedAt: Date.now(),
      missing: false,
    };
  },
  async readWorkspaceFile(command, viewer) {
    return readFile(viewer, "bot.workspace.file", { botId: command.botId, path: command.path });
  },
} satisfies Handlers;
