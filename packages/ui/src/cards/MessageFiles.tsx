// The files of a message between bots, in every place it is shown: the card that asks, the Messaged
// card, the other bot's "Message from" card and the full exchange. Once they were sent, each opens
// and saves as a file a bot handed over does (`BotFiles`); before that, or when they never went,
// they are their names, with the size where it is known.

import type { MessageFile, PluginApprovalDetail } from "@clawtrate/core";
import { BotFiles } from "../BotFiles.tsx";
import type { FileSender } from "../work/file-sender.ts";
import { formatSize } from "../work/files-format.ts";
import { RowsIcon } from "../icons.tsx";
import { FileIcon } from "./parts.tsx";

export function MessageFiles({
  taskKey,
  openTask = taskKey,
  files,
  sender,
  sentAt = null,
}: {
  /** The task the files are read in: the one the card is in, or, in the exchange, the message's. */
  taskKey: string;
  /** The task the page has open, where that is another (`BotFiles`). */
  openTask?: string;
  files: readonly MessageFile[] | undefined;
  /** The bot whose message carried them, for their facts; null when the record names none. */
  sender: FileSender | null;
  /** When the message that carried them was sent, when the card knows. */
  sentAt?: number | null;
}) {
  if (files === undefined || files.length === 0) return null;
  if (files.every((file) => file.artifactId !== null))
    return (
      <BotFiles
        taskKey={taskKey}
        openTask={openTask}
        files={files}
        sender={sender}
        sentAt={sentAt}
      />
    );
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

/**
 * On the card that asks before a message goes to another bot: how much of the conversation goes with
 * it, listed as its files are. Nothing where none does.
 */
export function ConversationSent({ toBot }: { toBot: PluginApprovalDetail["toBot"] }) {
  const chat = toBot?.chat;
  if (chat === undefined) return null;
  const count = chat.messages === 1 ? "1 message" : `${chat.messages} messages`;
  return (
    <ul className="message-files" aria-label="From this chat">
      <li>
        <RowsIcon />
        <span className="message-file-name">
          {chat.part ? "Part of the conversation so far" : "The conversation so far"}
        </span>
        <span className="message-file-size">{chat.part ? `newest ${count}` : count}</span>
      </li>
    </ul>
  );
}
