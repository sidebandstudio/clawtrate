// Previous and Next in the reader of a handed-over file (F-633): the files the
// bot handed over in the open task's conversation, top to bottom as the
// conversation shows them, read from the transcript the pane already holds.
// Nothing is read from the gateway to make the list, and a file of another
// task is never in it.

import {
  cleanFileName,
  isTooLargeToSave,
  type ChatFile,
  type ChatPicture,
  type Transcript,
} from "@clawtrate/core";
import type { ArtifactRequest } from "./ArtifactReader.tsx";

/** A file a bot handed over, with when its message was sent, as its row opens it. */
export type Handed = { file: ChatFile; sentAt: number | null };

/** The files the bot handed over in `transcript`, in the order its conversation shows them. */
export function handedFiles(transcript: Transcript | undefined): Handed[] {
  if (!transcript) return [];
  return transcript.items.flatMap((item) =>
    (item.files ?? []).map((file) => ({ file, sentAt: item.timestamp })),
  );
}

/**
 * Whether a handed-over file can be opened: one the gateway never handed over, or one over the size
 * limit, says why in the reader, and Previous and Next pass it by (F-635).
 */
export const opens = (file: ChatFile) =>
  file.artifactId !== null && !isTooLargeToSave(file.sizeBytes);

/** The same file, read again: the same message, the same gateway id, the same name. */
export const sameFile = (a: ChatFile, b: ChatFile) =>
  a === b || (a.artifactId === b.artifactId && a.messageId === b.messageId && a.name === b.name);

/** Where the open file stands in its list, and the files before and after it. */
export type ReaderPlace = {
  at: number;
  count: number;
  previous: Handed | null;
  next: Handed | null;
};

/**
 * Where `request`'s file stands among the files handed over in `transcript`: null when the list is
 * another task's, when the file isn't in it, or when it is the only one (then nothing is shown).
 */
export function placeOf(
  transcript: Transcript | undefined,
  request: Pick<ArtifactRequest, "taskKey" | "file">,
): ReaderPlace | null {
  if (!transcript || transcript.sessionKey !== request.taskKey) return null;
  return placeIn(handedFiles(transcript), request.file);
}

/** Where `file` stands among the files of `list` that open; null as for `placeOf`. */
export function placeIn(handed: Handed[], file: ChatFile): ReaderPlace | null {
  const list = handed.filter((each) => opens(each.file));
  if (list.length < 2) return null;
  const request = { file };
  let at = list.findIndex((each) => each.file === request.file);
  if (at < 0) at = list.findIndex((each) => sameFile(each.file, request.file));
  if (at < 0) return null;
  return { at, count: list.length, previous: list[at - 1] ?? null, next: list[at + 1] ?? null };
}

/** "File 2 of 7": the place in words, named apart from a page's or a match's count. */
export const placeWords = (place: Pick<ReaderPlace, "at" | "count">) =>
  `File ${place.at + 1} of ${place.count}`;

/** The row each handed-over file was drawn in, for "Show in chat" after a move to it. */
const rows = new WeakMap<ChatFile, string>();

const asFiles = new WeakMap<ChatPicture, ChatFile>();

/**
 * A handed-over picture as a file of Files' list, the same object each time, so the row the
 * conversation notes for it (`noteRow`) is found again from the list.
 */
export function pictureFile(picture: ChatPicture): ChatFile {
  let file = asFiles.get(picture);
  if (!file) asFiles.set(picture, (file = { ...picture, name: cleanFileName(picture.alt) }));
  return file;
}

/** A file's row in the conversation, or "" when it isn't drawn there. */
export const rowOf = (file: ChatFile) => rows.get(file) ?? "";

/**
 * The row each handed-over file is drawn in now, by the task and the file's message and id: a file
 * drawn again in another row (a format joining its document's card) is found in its new one.
 */
const drawnRows = new Map<string, string>();
/** How many of them are kept: the oldest go first. */
const MAX_DRAWN_ROWS = 2_000;

const drawnKey = (taskKey: string, file: ChatFile) =>
  file.artifactId === null || file.messageId === undefined
    ? null
    : `${taskKey}\0${file.messageId}\0${file.artifactId}`;

/**
 * A file's row in the conversation, noted as the row is drawn; with its task, also by the file's
 * identity (`currentRow`).
 */
export function noteRow(file: ChatFile, rowId: string, taskKey?: string) {
  rows.set(file, rowId);
  const key = taskKey === undefined ? null : drawnKey(taskKey, file);
  if (key === null) return;
  drawnRows.delete(key);
  drawnRows.set(key, rowId);
  if (drawnRows.size > MAX_DRAWN_ROWS) drawnRows.delete(drawnRows.keys().next().value!);
}

/**
 * The row a file opened from `rowId` is drawn in now, for "Show in chat": the one last noted for the
 * task's file of the same message and id while it is in the page, else `rowId`. When neither is,
 * the conversation says the file isn't in the chat.
 */
export function currentRow(
  taskKey: string,
  file: ChatFile,
  rowId: string,
  inPage: (id: string) => boolean = (id) =>
    typeof document !== "undefined" && document.getElementById(id) !== null,
): string {
  const key = drawnKey(taskKey, file);
  const drawn = key === null ? undefined : drawnRows.get(key);
  return drawn !== undefined && drawn !== rowId && inPage(drawn) ? drawn : rowId;
}

/**
 * The request for the file a move lands on: the same task, the same gateway's stamps and the same
 * request number, so it stands exactly where the file it replaces stood; its own row and sent time.
 * The place an answer named belongs to the file it was named for: it never moves on (#3880).
 */
export function steppedRequest(request: ArtifactRequest, to: Handed): ArtifactRequest {
  const { at: _named, ...rest } = request;
  return { ...rest, file: to.file, sentAt: to.sentAt, rowId: rows.get(to.file) ?? "" };
}
