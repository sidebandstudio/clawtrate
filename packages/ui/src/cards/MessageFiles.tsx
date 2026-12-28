// The files of a message between bots, in every place it is shown: the card that asks, the Messaged
// card, the other bot's "Message from" card and the full exchange. Once they were sent, each opens
// and saves as a file a bot handed over does (`BotFiles`); before that, or when they never went,
// they are their names, with the size where it is known.

import type { MessageFile } from "@clawtrate/core";
import { BotFiles } from "../BotFiles.tsx";
import type { FileSender } from "../work/file-sender.ts";
import { formatSize } from "../work/files-format.ts";
import { FileIcon } from "./parts.tsx";

export function MessageFiles({
  taskKey,
  files,
  sender,
  sentAt = null,
}: {
  /** The task the files are read in: the one the card is in, or, in the exchange, the message's. */
  taskKey: string;
  files: readonly MessageFile[] | undefined;
  /** The bot whose message carried them, for their facts; null when the record names none. */
  sender: FileSender | null;
  /** When the message that carried them was sent, when the card knows. */
  sentAt?: number | null;
}) {
  if (files === undefined || files.length === 0) return null;
  if (files.every((file) => file.artifactId !== null))
    return <BotFiles taskKey={taskKey} files={files} sender={sender} sentAt={sentAt} />;
  return (
    <ul className="message-files" aria-label="Files">
      {files.map((file, index) => (
        <li key={index}>
          <FileIcon />
          <span className="message-file-name">{file.name}</span>
          {file.sizeBytes !== null && (
            <span className="message-file-size">{formatSize(file.sizeBytes)}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
