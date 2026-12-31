// The files a person sees as one message, and saving them from its menu (#4313). A bot's message
// carries one file at most, so a reply with several is several messages of its turn: they are the
// ones drawn under its bubble, down to the turn's next one. Files with no words above them in
// their turn are a message of their own. Only what is drawn there counts: a picture as a file, a
// document each of its formats, an interactive page once, where it is drawn.

import type { ChatFile, ClawtrateBridge, SavedPlace, TranscriptItem } from "@clawtrate/core";
import { hostReadsSave, saveChatFile } from "./BotFiles.tsx";
import { screenStamp, type ShownStamp } from "./stamp.ts";
import { interactivePage } from "./work/InteractivePage.tsx";
import {
  firstVersion,
  offeredVersions,
  pageFiles,
  versionGone,
  versionsOf,
} from "./work/page-edits.ts";
import { pictureFile } from "./work/reader-steps.ts";
import { placedParts, type ChatDocumentGroup } from "./work/sent-in-chat.ts";

/** The files of one message as the person sees it. */
export type MessageFiles = {
  /** The id of the message whose bubble they are under, or of the first item that carried one. */
  key: string;
  /** They stand with no words above them in their turn. */
  alone: boolean;
  /** In the order drawn, each one the engine kept. */
  files: ChatFile[];
  /** The items that carried the first and the last. */
  first: string;
  last: string;
};

/** What of a conversation is drawn, for `messageFiles`. */
export type DrawnConversation = {
  /** The documents of several formats, where each opens in the Work pane; null where none does. */
  documents: ReadonlyMap<ChatFile, ChatDocumentGroup> | null;
  /** The items not drawn as messages in the conversation. */
  hidden: ReadonlySet<string>;
  /** The items a turn's new attempt begins at: what came before them was an earlier one's. */
  restarts: ReadonlySet<string>;
};

/** The messages of a conversation that carry files to save, oldest first. */
export function messageFiles(
  items: readonly TranscriptItem[],
  { documents, hidden, restarts }: DrawnConversation,
): MessageFiles[] {
  const pages = pageFiles(items);
  // A page's later version is drawn in place of its first, and saved from there.
  const drawn = (file: ChatFile) =>
    file.artifactId !== null &&
    (!interactivePage(file) || firstVersion(pages, file.artifactId) === file.artifactId);
  const messages: MessageFiles[] = [];
  let turn: string | null = null;
  let current: MessageFiles | null = null;
  for (const item of items) {
    if (item.role === "user") turn = null;
    if (item.role !== "assistant" || hidden.has(item.id)) continue;
    const its = item.runId ?? item.id;
    if (its !== turn || restarts.has(item.id)) current = null;
    turn = its;
    const start = (key: string, alone: boolean): MessageFiles => {
      const message = { key, alone, files: [], first: item.id, last: item.id };
      messages.push(message);
      return message;
    };
    const own = new Map<string, MessageFiles>();
    for (const block of item.blocks)
      if (block.kind === "text" && block.text.trim() && block.messageId) {
        current = start(block.messageId, false);
        own.set(block.messageId, current);
      }
    const files = item.files ?? [];
    const parts = documents ? placedParts(files, documents) : files.map((file) => ({ file }));
    for (const file of [
      ...(item.pictures ?? []).filter((picture) => !picture.lookedAt).map(pictureFile),
      ...parts.flatMap((part) => ("document" in part ? part.files : [part.file])),
    ]) {
      if (!drawn(file)) continue;
      const message = own.get(file.messageId ?? "") ?? (current ??= start(item.id, true));
      if (message.files.length === 0) message.first = item.id;
      message.files.push(file);
      message.last = item.id;
    }
  }
  return messages.filter((message) => message.files.length > 0);
}

/** The menu's words for saving `count` files. */
export const saveFilesWord = (count: number) => (count === 1 ? "Save file" : `Save ${count} files`);

/** Where nothing says why a file wasn't saved. */
const TRY_AGAIN = "Try again.";

/** Said when one of a message's files is still being saved from an earlier press. */
export const STILL_SAVING = "This file is already being saved.";

/** One of them that wasn't saved, and why. */
type NotSaved = { name: string; why: string };

/** How a save ended, in words, and where its files are when this computer saved them. */
export type FilesEnd = { words: string; place?: SavedPlace | undefined };

/**
 * How a save of several files ended: `failed` are those that weren't saved. Why is said where it is
 * the same for all of them; where it isn't, a save of one says its own.
 */
export function savedFilesWords(
  count: number,
  failed: readonly NotSaved[],
  verb: "Saved" | "Downloaded",
): string {
  if (failed.length === 0) return `${verb} ${count} files`;
  const [{ name, why }, ...rest] = failed as [NotSaved, ...NotSaved[]];
  const saved = count - failed.length;
  const said = saved > 0 ? `${verb} ${saved} of ${count} files. ` : "";
  const others = rest.length > 0 ? ` and ${rest.length} more` : "";
  const same = rest.every((each) => each.why === why);
  return `${said}Couldn't save ${name}${others}. ${same ? why : "Save them one at a time to see why."}`;
}

/**
 * Save a message's files: one with the save its row has (`saveChatFile`); several into the one
 * folder the person chooses, by their ids, where the host saves them itself, and otherwise each as
 * a download. How it ended; null when the person closed the dialog.
 */
export async function saveMessageFiles(
  bridge: ClawtrateBridge,
  taskKey: string,
  files: readonly ChatFile[],
  shown: ShownStamp,
): Promise<FilesEnd | null> {
  const save = (file: ChatFile) => saveChatFile(bridge, taskKey, file, () => {}, shown);
  if (files.length === 1) {
    const end = await save(files[0]!);
    if (end === null) return null;
    if (end.ok) return { words: end.announcement, place: end.place };
    return { words: end.detail ? `${end.announcement} ${end.detail}` : end.announcement };
  }
  if (hostReadsSave(bridge, true) && bridge.saveHandedFiles) {
    try {
      const result = await bridge.saveHandedFiles({
        taskId: taskKey,
        fileIds: files.flatMap((file) => file.artifactId ?? []),
        stamp: await screenStamp(bridge, shown),
      });
      if (result.status === "cancelled") return null;
      if (result.status === "busy") return { words: result.message };
      const failed = files.flatMap(({ name }, index) => {
        const end = result.files[index];
        return end?.status === "saved" ? [] : [{ name, why: end?.message ?? TRY_AGAIN }];
      });
      return { words: savedFilesWords(files.length, failed, "Saved"), place: result.place };
    } catch {
      return { words: `Couldn't save the files. ${TRY_AGAIN}` };
    }
  }
  const failed: NotSaved[] = [];
  for (const file of files) {
    const end = await save(file);
    if (!end?.ok) failed.push({ name: file.name, why: end?.detail ?? TRY_AGAIN });
  }
  return {
    words: savedFilesWords(files.length, failed, bridge.save ? "Saved" : "Downloaded"),
  };
}

/** Save each page as the chat offers it, falling back past versions whose contents are gone. */
export function filesNow(files: readonly ChatFile[], items: readonly TranscriptItem[]): ChatFile[] {
  const pages = pageFiles(items);
  return files.map((file) => {
    if (!interactivePage(file)) return file;
    const versions = versionsOf(pages, file.artifactId!);
    const offered = offeredVersions(versions.map((each) => each.artifactId!));
    const last = offered.findLast((id) => !versionGone(id));
    return versions.find((each) => each.artifactId === last) ?? file;
  });
}
