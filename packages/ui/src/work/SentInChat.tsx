// "Sent in chat", the first group of the Files tab (F-635): the files the bot
// handed over in this task, newest first, drawn as the tab's other rows are.
// Each opens in the reader; one that can't be opened says why, in the words
// its row in the conversation uses. Names are the gateway's, drawn as text.

import type { ReactNode } from "react";
import { fileNote } from "../BotFiles.tsx";
import { rowTime } from "../format.ts";
import { ChevronIcon, DocumentIcon, FileIcon, MediaIcon, PictureIcon } from "../icons.tsx";
import { kindOf, metaLine } from "./artifact.ts";
import { FileName, PinButton, type RowPin } from "./FileRow.tsx";
import { LIBRARY_KINDS } from "./library.ts";
import {
  isDocument,
  sentCut,
  sentRowKey,
  type SentDocument,
  type SentEntry,
  type SentList,
  type SentRow,
} from "./sent-in-chat.ts";
import "./sent-in-chat.css";

/** The kind's icon, from the one decision of a file's kind (`kindOf`). */
function SentIcon({ file }: { file: SentRow["file"] }) {
  switch (kindOf(file.name, file.mimeType)) {
    case "picture":
    case "svg":
      return <PictureIcon />;
    case "audio":
    case "video":
      return <MediaIcon />;
    case "pdf":
    case "word":
    case "markdown":
    case "text":
      return <DocumentIcon />;
    default:
      return <FileIcon />;
  }
}

/** Whether a time is on the same day as `now`, by this computer's clock. */
export const sameDay = (at: number | null, now: number) =>
  at !== null && new Date(at).toDateString() === new Date(now).toDateString();

/**
 * How the rows are grouped: while nothing narrows or reorders them, those sent today under
 * "Today" and the rest folded under "N earlier files"; with none from today, all of them under
 * "Recent files"; otherwise all of them under "Sent in chat".
 */
export function sentGroups<T extends { sentAt: number | null }>(
  rows: readonly T[],
  now: number,
  grouped: boolean,
): { title: string; shown: T[]; earlier: T[] } {
  if (!grouped) return { title: "Sent in chat", shown: [...rows], earlier: [] };
  const today = rows.filter((row) => sameDay(row.sentAt, now));
  if (today.length === 0) return { title: "Recent files", shown: [...rows], earlier: [] };
  return { title: "Today", shown: today, earlier: rows.filter((row) => !sameDay(row.sentAt, now)) };
}

/** One file the bot handed over, as its row in the group, or in Pinned, shows it. */
export function SentFileRow({
  row,
  now,
  hostReads,
  onOpen,
  pin,
}: {
  row: SentRow;
  now: number;
  hostReads: boolean;
  onOpen: (row: SentRow) => void;
  pin?: RowPin | undefined;
}) {
  const { file, sentAt } = row;
  const time = rowTime(sentAt, now);
  // Its kind in words and its size, as its row in the conversation says them.
  const size = metaLine(file) || null;
  const why = row.opens ? null : fileNote(file, { status: "ready" }, hostReads);
  const label = [file.name, time ? `sent ${time}` : null, why ?? size].filter(Boolean).join(", ");
  const key = sentRowKey(file);
  return (
    <li className={pin ? "file-item" : undefined}>
      <button
        type="button"
        className="file-row"
        data-row={key}
        title={file.name}
        aria-label={label}
        onClick={() => onOpen(row)}
      >
        <span className="file-icon" aria-hidden="true">
          <SentIcon file={file} />
        </span>
        <FileName name={file.name} />
        <span className="file-time">{time}</span>
        <span className="file-sub" data-why={why ? true : undefined}>
          {why ? <em>{why}</em> : size}
        </span>
      </button>
      {pin && <PinButton name={file.name} pin={pin} />}
    </li>
  );
}

/**
 * A format's mark on its chip: Word's, as a Word file's card in the conversation draws it; the
 * kind's icon for any other.
 */
function FormatMark({ file }: { file: SentRow["file"] }) {
  if (kindOf(file.name, file.mimeType) !== "word") return <SentIcon file={file} />;
  return (
    <span className="bot-file-icon file-format-mark" data-kind="word" aria-hidden="true">
      <FileIcon aria-hidden="true" />
      <b>W</b>
    </span>
  );
}

/** A format's word on its chip: the filter's own, else its ending. */
function formatWord(file: SentRow["file"]): string {
  const kind = kindOf(file.name, file.mimeType);
  const known = LIBRARY_KINDS.find((each) => each.id === kind);
  if (known) return known.label;
  const dot = file.name.lastIndexOf(".");
  return dot > 0 ? file.name.slice(dot + 1).toUpperCase() : "File";
}

/**
 * A document the bot sent in several formats, as one row: its cover, its name and time, a chip for
 * each format shown, and one pin. The cover and the name open the first format; the cover is not a
 * stop of its own for the keyboard, as the name opens the same. `compact`, for a document sent
 * before today or among a narrowed list, draws the first format's icon in a file row's tile in
 * place of the cover, its chips where a file's size line goes.
 */
export function SentDocumentRow({
  document,
  now,
  onOpen,
  pin,
  cover,
  compact = false,
}: {
  document: SentDocument;
  now: number;
  onOpen: (row: SentRow) => void;
  pin?: RowPin | undefined;
  /** The cover drawn from its first PDF, given the icon to show until then. */
  cover?: ((icon: ReactNode) => ReactNode) | undefined;
  compact?: boolean;
}) {
  const first = document.shown[0]!;
  const time = rowTime(document.sentAt, now);
  return (
    <li
      className="file-item file-document"
      data-document={document.id}
      data-compact={compact || undefined}
    >
      <button
        type="button"
        className={compact ? "file-icon file-document-icon" : "file-jacket"}
        tabIndex={-1}
        aria-label={`Preview ${first.file.name}`}
        onClick={() => onOpen(first)}
      >
        {compact || !cover ? <SentIcon file={first.file} /> : cover(<SentIcon file={first.file} />)}
      </button>
      <div className="file-document-body">
        <div className="file-document-head">
          <button
            type="button"
            className="file-row file-document-name"
            data-row={sentRowKey(first.file)}
            title={first.file.name}
            onClick={() => onOpen(first)}
          >
            {document.name}
          </button>
          <span className="file-time">{time}</span>
        </div>
        <div className="file-document-foot">
          <div className="file-formats">
            {document.shown.map((row, index) => (
              <button
                key={`${sentRowKey(row.file)}:${index}`}
                type="button"
                className="file-format"
                data-row={sentRowKey(row.file)}
                aria-label={`Open ${row.file.name}`}
                title={[row.file.name, metaLine(row.file)].filter(Boolean).join(" · ")}
                onClick={() => onOpen(row)}
              >
                <FormatMark file={row.file} />
                <span className="file-format-word">{formatWord(row.file)}</span>
              </button>
            ))}
          </div>
          {pin && <PinButton name={document.name} pin={pin} />}
        </div>
      </div>
    </li>
  );
}

/**
 * One entry of the Library's list: a file as its row, a document sent today as its own row with
 * its cover, and one sent before today as a compact row of its name and chips.
 */
export function SentEntryRow({
  entry,
  now,
  hostReads,
  onOpen,
  pin,
  cover,
}: {
  entry: SentEntry;
  now: number;
  hostReads: boolean;
  onOpen: (row: SentRow) => void;
  pin?: RowPin | undefined;
  cover: (document: SentDocument, icon: ReactNode) => ReactNode;
}) {
  if (!isDocument(entry))
    return <SentFileRow row={entry} now={now} hostReads={hostReads} onOpen={onOpen} pin={pin} />;
  return (
    <SentDocumentRow
      document={entry}
      now={now}
      onOpen={onOpen}
      pin={pin}
      cover={(icon) => cover(entry, icon)}
      compact={!sameDay(entry.sentAt, now)}
    />
  );
}

/** A cover that is its icon alone. */
const plainCover = (_: SentDocument, icon: ReactNode) => <span className="file-cover">{icon}</span>;

/** An entry's key among its group's. */
export const entryKey = (entry: SentEntry) =>
  isDocument(entry) ? `document:${entry.id}` : sentRowKey(entry.file);

export function SentInChat({
  list,
  rows,
  now,
  hostReads = false,
  onOpen,
  grouped = false,
  earlierOpen = false,
  onEarlier = () => {},
  pinFor,
  cover = plainCover,
}: {
  list: SentList;
  /** The rows shown: all of them, or those the filter matches; a document as one. */
  rows: SentEntry[];
  now: number;
  /** The host saves a handed file by its ids, as its row in the conversation does (`fileNote`). */
  hostReads?: boolean;
  onOpen: (row: SentRow) => void;
  /** Today's files apart from the earlier ones (`sentGroups`). */
  grouped?: boolean;
  earlierOpen?: boolean;
  onEarlier?: (open: boolean) => void;
  /** Each row's pin, in the Library. */
  pinFor?: ((entry: SentEntry) => RowPin | undefined) | undefined;
  /** A document's cover, given the icon to show until it is drawn. */
  cover?: (document: SentDocument, icon: ReactNode) => ReactNode;
}) {
  if (rows.length === 0) return null;
  const cut = sentCut(list);
  const { title, shown, earlier } = sentGroups(rows, now, grouped);
  const item = (entry: SentEntry, index: number) => (
    <SentEntryRow
      key={`${entryKey(entry)}:${index}`}
      entry={entry}
      now={now}
      hostReads={hostReads}
      onOpen={onOpen}
      pin={pinFor?.(entry)}
      cover={cover}
    />
  );
  const count = earlier.length;
  return (
    <>
      <h3>{title}</h3>
      <ul className="file-list" aria-label={title} data-testid="sent-in-chat">
        {shown.map(item)}
      </ul>
      {count > 0 && (
        <button
          type="button"
          className="files-earlier"
          aria-expanded={earlierOpen}
          aria-controls="files-sent-earlier"
          onClick={() => onEarlier(!earlierOpen)}
        >
          <ChevronIcon />
          {count} earlier {count === 1 ? "file" : "files"}
        </button>
      )}
      {count > 0 && earlierOpen && (
        <ul
          className="file-list"
          id="files-sent-earlier"
          aria-label="Earlier"
          data-testid="sent-earlier"
        >
          {earlier.map(item)}
        </ul>
      )}
      {cut && <p className="files-note">{cut}</p>}
    </>
  );
}
