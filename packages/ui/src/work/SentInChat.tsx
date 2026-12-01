// "Sent in chat", the first group of the Files tab (F-635): the files the bot
// handed over in this task, newest first, drawn as the tab's other rows are.
// Each opens in the reader; one that can't be opened says why, in the words
// its row in the conversation uses. Names are the gateway's, drawn as text.

import { fileNote } from "../BotFiles.tsx";
import { rowTime } from "../format.ts";
import { FileName, KindIcon } from "./FileRow.tsx";
import { formatSize } from "./files-format.ts";
import { sentCut, sentRowKey, type SentList, type SentRow } from "./sent-in-chat.ts";
import "./sent-in-chat.css";

export function SentInChat({
  list,
  rows,
  now,
  onOpen,
}: {
  list: SentList;
  /** The rows shown: all of them, or those the filter matches. */
  rows: SentRow[];
  now: number;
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
          const size = formatSize(file.sizeBytes) || null;
          const why = row.opens ? null : fileNote(file, { status: "ready" });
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
                  <KindIcon name={file.name} />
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
