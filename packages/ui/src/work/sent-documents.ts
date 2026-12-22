// A document a bot sent in several formats, as the Library lists it on the desktop and the iPhone:
// the files the record says are one document (`ChatFile.document`) as one entry. It imports
// nothing of the reader, so the iPhone app uses it as it is.

import type { ChatFile } from "@clawtrate/core";

/** A row of the Library's list of files sent in chat: the file and when its message was sent. */
type Sent = { file: ChatFile; sentAt: number | null };

/**
 * A document the bot sent in several formats, as the record says (`ChatFile.document`): every
 * format in the order sent, and those the Library's search and filter keep. It sits where its
 * newest format would, with that format's time.
 */
export type SentDocumentOf<R extends Sent> = {
  id: string;
  name: string;
  formats: R[];
  shown: R[];
  sentAt: number | null;
};

export const isDocument = <R extends Sent>(
  entry: R | SentDocumentOf<R>,
): entry is SentDocumentOf<R> => "formats" in entry;

/**
 * Rows of the list (newest message first, each message's files in their order) in the order they
 * were sent: the first is the one the bot sent first.
 */
function sentOrder<R extends Sent>(rows: readonly R[]): R[] {
  const messages: R[][] = [];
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
export function sentEntries<R extends Sent>(rows: readonly R[]): (R | SentDocumentOf<R>)[] {
  const byId = new Map<string, R[]>();
  for (const row of rows) {
    const id = row.file.document?.id;
    if (id === undefined) continue;
    const formats = byId.get(id);
    if (formats) formats.push(row);
    else byId.set(id, [row]);
  }
  const placed = new Set<string>();
  const entries: (R | SentDocumentOf<R>)[] = [];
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
