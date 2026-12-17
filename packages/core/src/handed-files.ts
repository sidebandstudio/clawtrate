// The files a bot handed over in a task, as the gateway lists them (F-635):
// `artifacts.list` for the task with `messageRole: "assistant"`, read-only
// (`operator.read`) on OpenClaw 2026.10.6 and 2026.11.12. Without a type, the
// gateway walks the task's whole history and lists every file, recording and
// video block of the bot's messages, older history the conversation hasn't
// loaded included, each with its message's place (`messageSeq`). It gives no
// time, and leaves out a file it couldn't hand over (`attachment_error`): the
// conversation holds both for the part it has loaded. Pictures are left out
// here: they open in the picture viewer, from the conversation.

import { MAX_HANDED_FILES, type FileReaderContext } from "./files.ts";
import type { ChatDocument } from "./types.ts";
import { cleanFileName } from "./file-names.ts";

/** The longest name a document is kept with: the engine's own limit on what a bot gives. */
export const MAX_DOCUMENT_NAME_CHARS = 120;
/** A document's id: the engine's, a UUID, always this long. */
export const DOCUMENT_ID_CHARS = 36;
const DOCUMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The document a file the engine handed over is one format of, as the client keeps it: an id of
 * the engine's fixed size and a name of at most `MAX_DOCUMENT_NAME_CHARS`; anything else, none.
 */
export function chatDocument(value: unknown): ChatDocument | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { id, name } = value as { id?: unknown; name?: unknown };
  if (typeof id !== "string" || !DOCUMENT_ID.test(id) || typeof name !== "string") return undefined;
  const kept = name.slice(0, MAX_DOCUMENT_NAME_CHARS);
  return kept === "" ? undefined : { id, name: kept };
}

/** One file the gateway lists for the task: its id for `readChatFile`, and its place. */
export type HandedFileEntry = {
  artifactId: string;
  name: string;
  mimeType: string | null;
  sizeBytes: number | null;
  /** The place of its message in the task's history: larger is newer. */
  seq: number;
  /** The document it is one format of, when the engine recorded it so (`ChatFile.document`). */
  document?: ChatDocument;
};

/** The task's handed-over files, newest first, at most `MAX_HANDED_FILES`; `total` counts all. */
export type HandedFileList = { files: HandedFileEntry[]; total: number };

const KINDS = new Set(["file", "audio", "video"]);
const ID = /^[\w.:-]{1,256}$/;
const MEDIA_TYPE = /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/;
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** One entry of the gateway's answer, or null for anything that isn't a readable file. */
export function handedFileEntry(value: unknown): HandedFileEntry | null {
  const entry = record(value);
  if (!entry) return null;
  const { id, type, title, mimeType, sizeBytes, messageSeq, source } = entry;
  if (typeof id !== "string" || !ID.test(id) || id.startsWith("preview_")) return null;
  if (typeof type !== "string" || !KINDS.has(type) || source !== "session-transcript") return null;
  if (typeof messageSeq !== "number" || !Number.isSafeInteger(messageSeq) || messageSeq < 1)
    return null;
  return {
    artifactId: id,
    name: cleanFileName(title),
    mimeType:
      typeof mimeType === "string" && MEDIA_TYPE.test(mimeType) ? mimeType.toLowerCase() : null,
    sizeBytes:
      typeof sizeBytes === "number" && Number.isSafeInteger(sizeBytes) && sizeBytes >= 0
        ? sizeBytes
        : null,
    seq: messageSeq,
  };
}

/** The gateway's answer as a list: newest message first, each message's files in their order. */
export function handedFileList(answer: unknown, maxChars?: number): HandedFileList {
  const listed = record(answer)?.artifacts;
  const entries = (Array.isArray(listed) ? listed : [])
    .map(handedFileEntry)
    .filter((entry): entry is HandedFileEntry => entry !== null);
  const newest = entries
    .map((entry, at) => ({ entry, at }))
    .sort((a, b) => b.entry.seq - a.entry.seq || a.at - b.at)
    .map(({ entry }) => entry);
  const files: HandedFileEntry[] = [];
  // What fits the viewer's channel, as a task's file list does.
  let used = 4_096;
  for (const entry of newest.slice(0, MAX_HANDED_FILES)) {
    const size = JSON.stringify(entry).length + 1;
    if (maxChars !== undefined && used + size > maxChars) break;
    used += size;
    files.push(entry);
  }
  return { files, total: newest.length };
}

/** The task's handed-over files, read fresh from the gateway. */
export async function listHandedFiles(
  ctx: FileReaderContext,
  key: string,
): Promise<HandedFileList> {
  const answer = await ctx.request("artifacts.list", { sessionKey: key, messageRole: "assistant" });
  return handedFileList(answer, ctx.maxChars);
}
