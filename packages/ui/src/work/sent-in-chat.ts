// "Sent in chat" in the Files tab (F-635; work-pane.md, sections 3 and 13):
// the files the bot handed over in this task, newest first. The conversation
// the pane holds gives them with their message's time, a file the gateway
// couldn't hand over included; its older part may not be loaded, and for that
// part the gateway's own list of the task's files (`listHandedFiles`) adds
// what the conversation doesn't hold yet, older than all of it, with no time.

import {
  MAX_HANDED_FILES,
  type ChatFile,
  type HandedFileList,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { isKind, type LibraryFilter } from "./library.ts";
import { opens, pictureFile, type Handed } from "./reader-steps.ts";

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
      held.push(row(pictureFile(picture), picture.sentAt ?? item.timestamp));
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
              ...(entry.document && { document: entry.document }),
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

/**
 * A document the bot sent in several formats, as the record says (`ChatFile.document`): every
 * format in the order sent, and those the Library's search and filter keep. It sits where its
 * newest format would, with that format's time.
 */
export type SentDocument = {
  id: string;
  name: string;
  formats: SentRow[];
  shown: SentRow[];
  sentAt: number | null;
};

/** One row of the group: a file, or a document of several. */
export type SentEntry = SentRow | SentDocument;

export const isDocument = (entry: SentEntry): entry is SentDocument => "formats" in entry;

/**
 * Rows of the list (newest message first, each message's files in their order) in the order they
 * were sent: the first is the one the bot sent first.
 */
function sentOrder(rows: readonly SentRow[]): SentRow[] {
  const messages: SentRow[][] = [];
  for (const row of rows) {
    const last = messages.at(-1);
    const id = row.file.messageId;
    if (last && id !== undefined && last[0]!.file.messageId === id) last.push(row);
    else messages.push([row]);
  }
  return messages.reverse().flat();
}

/**
 * The rows (newest first) as the group shows them: the files the record says are one document
 * together, at the place of the newest; every other file as itself. A document named on one file
 * alone is that file. Nothing is grouped by a name.
 */
export function sentEntries(rows: readonly SentRow[]): SentEntry[] {
  const byId = new Map<string, SentRow[]>();
  for (const row of rows) {
    const id = row.file.document?.id;
    if (id === undefined) continue;
    const formats = byId.get(id);
    if (formats) formats.push(row);
    else byId.set(id, [row]);
  }
  const placed = new Set<string>();
  const entries: SentEntry[] = [];
  for (const row of rows) {
    const document = row.file.document;
    const formats = document && byId.get(document.id);
    if (!document || !formats || formats.length < 2) {
      entries.push(row);
      continue;
    }
    if (placed.has(document.id)) continue;
    placed.add(document.id);
    const sent = sentOrder(formats);
    entries.push({
      id: document.id,
      name: document.name,
      formats: sent,
      shown: sent,
      sentAt: row.sentAt,
    });
  }
  return entries;
}

/** What an entry is called in the Library: a document by its name, a file by its own. */
export const entryName = (entry: SentEntry) => (isDocument(entry) ? entry.name : entry.file.name);

/**
 * The entries the Library's search and filter keep, in the order chosen, as `shownFiles` keeps
 * files: a document when any of its formats is of the kind and holds the query, in its own name or
 * the document's, with only those formats shown.
 */
export function shownSent(entries: readonly SentEntry[], filter: LibraryFilter): SentEntry[] {
  const query = filter.query.trim().toLowerCase();
  const holds = (text: string) => !query || text.toLowerCase().includes(query);
  const kept = entries.flatMap((entry): SentEntry[] => {
    if (!isDocument(entry))
      return holds(entry.file.name) && isKind(entry.file.name, filter.kind) ? [entry] : [];
    const named = holds(entry.name);
    const shown = entry.formats.filter(
      (row) => isKind(row.file.name, filter.kind) && (named || holds(row.file.name)),
    );
    return shown.length > 0 ? [{ ...entry, shown }] : [];
  });
  return filter.sort === "name"
    ? kept.sort((a, b) => entryName(a).localeCompare(entryName(b), undefined, { numeric: true }))
    : kept;
}

/** One part of a message's files as its card shows them: a file, or a document of several. */
export type DeliveryPart =
  | { file: ChatFile }
  | { document: { id: string; name: string }; files: ChatFile[] };

/**
 * One message's files as the conversation draws them: the files the record says are one document
 * (`ChatFile.document`) together, at the place of the first, in the order sent; every other file
 * as itself. A document named on one file alone is that file. Nothing is grouped by a name, and
 * nothing across messages.
 */
export function deliveryParts(files: readonly ChatFile[]): DeliveryPart[] {
  const byId = new Map<string, ChatFile[]>();
  for (const file of files) {
    const id = file.document?.id;
    if (id === undefined) continue;
    const formats = byId.get(id);
    if (formats) formats.push(file);
    else byId.set(id, [file]);
  }
  const placed = new Set<string>();
  const parts: DeliveryPart[] = [];
  for (const file of files) {
    const document = file.document;
    const formats = document && byId.get(document.id);
    if (!document || !formats || formats.length < 2) parts.push({ file });
    else if (!placed.has(document.id)) {
      placed.add(document.id);
      parts.push({ document, files: formats });
    }
  }
  return parts;
}

/** A document of several formats in the conversation: its formats in the order they came. */
export type ChatDocumentGroup = { id: string; name: string; files: ChatFile[] };

/**
 * The documents of several formats in a conversation's loaded messages, by each of their files:
 * the files the record says are one document (`ChatFile.document`) within one turn, in the order
 * they came, each message its own when it has no turn. A bot hands each format over as a message
 * of its own, so a document's formats are gathered across the turn's messages; the card sits at
 * the first. A format on an earlier page not loaded yet joins once it loads. Pictures draw where
 * they are and are never a format here; a document left with one file is that file.
 */
export function chatDocuments(
  items: readonly TranscriptItem[],
): ReadonlyMap<ChatFile, ChatDocumentGroup> {
  const groups = new Map<string, ChatDocumentGroup>();
  for (const item of items)
    for (const file of item.files ?? []) {
      const document = file.document;
      if (!document) continue;
      const key = `${item.runId ?? `message:${item.id}`}\0${document.id}`;
      const group = groups.get(key);
      if (group) group.files.push(file);
      else groups.set(key, { id: document.id, name: document.name, files: [file] });
    }
  const byFile = new Map<ChatFile, ChatDocumentGroup>();
  for (const group of groups.values())
    if (group.files.length > 1) for (const file of group.files) byFile.set(file, group);
  return byFile;
}

/**
 * One delivery's files as the conversation draws them, given its documents (`chatDocuments`): a
 * document's card where its first format is, nothing where its later formats are, and every other
 * file as itself.
 */
export function placedParts(
  files: readonly ChatFile[],
  documents: ReadonlyMap<ChatFile, ChatDocumentGroup>,
): DeliveryPart[] {
  return files.flatMap((file): DeliveryPart[] => {
    const group = documents.get(file);
    if (!group) return [{ file }];
    return group.files[0] === file
      ? [{ document: { id: group.id, name: group.name }, files: group.files }]
      : [];
  });
}
