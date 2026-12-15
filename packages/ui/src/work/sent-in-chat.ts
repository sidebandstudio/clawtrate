// "Sent in chat" in the Files tab (F-635; work-pane.md, sections 3 and 13):
// the files the bot handed over in this task, newest first. The conversation
// the pane holds gives them with their message's time, a file the gateway
// couldn't hand over included; its older part may not be loaded, and for that
// part the gateway's own list of the task's files (`listHandedFiles`) adds
// what the conversation doesn't hold yet, older than all of it, with no time.

import {
  cleanFileName,
  MAX_HANDED_FILES,
  type ChatFile,
  type HandedFileList,
  type Transcript,
} from "@clawtrate/core";
import { opens, type Handed } from "./reader-steps.ts";

/** One row of the group: the file as its row opens it, and whether it can be opened. */
export type SentRow = Handed & { opens: boolean };

/** The group's rows, newest first, at most `MAX_HANDED_FILES`, and how many there are in all. */
export type SentList = { rows: SentRow[]; total: number };

const row = (file: ChatFile, sentAt: number | null): SentRow => ({
  file,
  sentAt,
  opens: opens(file),
});

/**
 * The rows of `transcript`'s task: its own files, newest message first and each message's files in
 * their order, then those of `listed` it doesn't hold, which are older. `listed` is used only while
 * the conversation's older part isn't loaded: once it is all there, it holds every file itself.
 */
export function sentList(
  transcript: Transcript | undefined,
  listed: HandedFileList | null,
): SentList {
  if (!transcript) return { rows: [], total: 0 };
  const held: SentRow[] = [];
  for (const item of [...transcript.items].reverse()) {
    for (const file of item.files ?? []) held.push(row(file, item.timestamp));
    for (const picture of item.pictures ?? []) {
      if (picture.lookedAt) continue;
      held.push(row({ ...picture, name: cleanFileName(picture.alt) }, item.timestamp));
    }
  }
  const older: SentRow[] = [];
  let olderTotal = 0;
  if (listed && transcript.hasMore) {
    const ids = new Set(held.map((each) => each.file.artifactId));
    const known = listed.files.filter((entry) => ids.has(entry.artifactId)).length;
    for (const entry of listed.files)
      if (!ids.has(entry.artifactId))
        older.push(
          row(
            {
              artifactId: entry.artifactId,
              name: entry.name,
              mimeType: entry.mimeType,
              sizeBytes: entry.sizeBytes,
            },
            null,
          ),
        );
    olderTotal = Math.max(older.length, listed.total - known);
  }
  const all = [...held, ...older];
  return { rows: all.slice(0, MAX_HANDED_FILES), total: held.length + olderTotal };
}

/** The key of a file's row in the group, for Back to come back to it. */
export const sentRowKey = (file: ChatFile) =>
  `sent:${file.messageId ?? ""}:${file.artifactId ?? `name:${file.name}`}`;

/** The line under a group that shows only part of the task's files. */
export const sentCut = (list: SentList): string | null =>
  list.total > list.rows.length
    ? `The newest ${list.rows.length.toLocaleString("en-US")} of ${list.total.toLocaleString("en-US")} files sent in chat are listed here.`
    : null;
