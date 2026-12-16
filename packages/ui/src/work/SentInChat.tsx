// "Sent in chat", the first group of the Files tab (F-635): the files the bot
// handed over in this task, newest first, drawn as the tab's other rows are.
// Each opens in the reader; one that can't be opened says why, in the words
// its row in the conversation uses. Names are the gateway's, drawn as text.

import { fileNote } from "../BotFiles.tsx";
import { rowTime } from "../format.ts";
import { ChevronIcon, DocumentIcon, FileIcon, MediaIcon, PictureIcon } from "../icons.tsx";
import { kindOf, metaLine } from "./artifact.ts";
import { FileName, PinButton, type RowPin } from "./FileRow.tsx";
import { sentCut, sentRowKey, type SentList, type SentRow } from "./sent-in-chat.ts";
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
export function sentGroups(
  rows: readonly SentRow[],
  now: number,
  grouped: boolean,
): { title: string; shown: SentRow[]; earlier: SentRow[] } {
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
}: {
  list: SentList;
  /** The rows shown: all of them, or those the filter matches. */
  rows: SentRow[];
  now: number;
  /** The host saves a handed file by its ids, as its row in the conversation does (`fileNote`). */
  hostReads?: boolean;
  onOpen: (row: SentRow) => void;
  /** Today's files apart from the earlier ones (`sentGroups`). */
  grouped?: boolean;
  earlierOpen?: boolean;
  onEarlier?: (open: boolean) => void;
  /** Each row's pin, in the Library. */
  pinFor?: ((row: SentRow) => RowPin | undefined) | undefined;
}) {
  if (rows.length === 0) return null;
  const cut = sentCut(list);
  const { title, shown, earlier } = sentGroups(rows, now, grouped);
  const item = (row: SentRow, index: number) => (
    <SentFileRow
      key={`${sentRowKey(row.file)}:${index}`}
      row={row}
      now={now}
      hostReads={hostReads}
      onOpen={onOpen}
      pin={pinFor?.(row)}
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
