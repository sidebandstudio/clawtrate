// Files in a task can come from another bot. Keep the sender separate from the bot
// answering questions about the file.
import type { Bot } from "@clawtrate/core";

export type FileSender = { id: string } | { id: null; name: string };

/** The engine records an id. The name on a loaded message can predate a rename or removal. */
export function fileSender(id: string | null, label: string | null): FileSender | null {
  if (id !== null) return { id };
  return label ? { id: null, name: label } : null;
}

/** Undefined is a file the task's own bot handed over. Null means no known sender. */
export function senderName(
  sender: FileSender | null | undefined,
  own: string,
  bots: readonly Bot[],
): string | null {
  if (sender === undefined) return own;
  if (sender === null) return null;
  if (sender.id === null) return sender.name;
  return bots.find((bot) => bot.id === sender.id)?.name ?? null;
}
