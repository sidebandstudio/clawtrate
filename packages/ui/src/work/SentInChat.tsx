// "Sent in chat", the first group of the Files tab (F-635): the files the bot
// handed over in this task, newest first, drawn as the tab's other rows are.
// Each opens in the reader; one that can't be opened says why, in the words
// its row in the conversation uses. Names are the gateway's, drawn as text.

import { fileNote } from "../BotFiles.tsx";
import { rowTime } from "../format.ts";
import { DocumentIcon, FileIcon, MediaIcon, PictureIcon } from "../icons.tsx";
import { kindOf, metaLine } from "./artifact.ts";
import { FileName } from "./FileRow.tsx";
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

export function SentInChat({
  list,
  rows,
  now,
  hostReads = false,
  onOpen,
}: {
  list: SentList;
  /** The rows shown: all of them, or those the filter matches. */
  rows: SentRow[];
  now: number;
  /** The host saves a handed file by its ids, as its row in the conversation does (`fileNote`). */
  hostReads?: boolean;
  onOpen: (row: SentRow) => void;
}) {
  if (rows.length === 0) return null;
  const cut = sentCut(list);
  return (
    <>
      <h3>Sent in chat</h3>
      <ul className="file-list" aria-label="Sent in chat" data-testid="sent-in-chat">
        {rows.map((row, index) => {
          const { file, sentAt } = row;
          const time = rowTime(sentAt, now);
          // Its kind in words and its size, as its row in the conversation says them.
          const size = metaLine(file) || null;
          const why = row.opens ? null : fileNote(file, { status: "ready" }, hostReads);
          const label = [file.name, time ? `sent ${time}` : null, why ?? size]
            .filter(Boolean)
            .join(", ");
          const key = sentRowKey(file);
          return (
            <li key={`${key}:${index}`}>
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
            </li>
          );
        })}
      </ul>
      {cut && <p className="files-note">{cut}</p>}
    </>
  );
}
