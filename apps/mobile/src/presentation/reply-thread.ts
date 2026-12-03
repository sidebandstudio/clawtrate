// History groups a bot's rows into turns. Only a text block's own row can name its parent.
import {
  GATEWAY_CUT_NOTE,
  textBlockCut,
  type OutgoingMessage,
  type ReplyReference,
  type TranscriptItem,
} from "@clawtrate/core";
import { messageBubbleKey } from "../../../../packages/ui/src/message-words.ts";
import { shownSource } from "../markdown.ts";

export type ThreadRow = { key: string; item: TranscriptItem; block?: number };
export type ReplyThread = {
  parent: ThreadRow[];
  preview?: ReplyReference;
  replies: ThreadRow[];
  pending: OutgoingMessage[];
  count: number;
};

export const replyCount = (count: number) => (count === 1 ? "1 reply" : `${count} replies`);

export function replyThreads(items: TranscriptItem[], outbox: OutgoingMessage[]) {
  const threads = new Map<string, ReplyThread>();
  const countedReplyIds = new Map<string, Set<string>>();
  function thread(id: string) {
    let found = threads.get(id);
    if (!found) {
      found = { parent: [], replies: [], pending: [], count: 0 };
      threads.set(id, found);
    }
    return found;
  }
  function record(row: ThreadRow, id: string | undefined, parentId: string | undefined) {
    if (id) thread(id).parent.push(row);
    if (parentId) {
      const target = thread(parentId);
      target.replies.push(row);
      // A gateway row can supply several bubbles. Without its ID, each reference stands alone.
      if (id) {
        const counted = countedReplyIds.get(parentId);
        if (counted?.has(id)) return;
        if (counted) counted.add(id);
        else countedReplyIds.set(parentId, new Set([id]));
      }
      target.count++;
    }
  }
  for (const item of items) {
    if (item.role === "user") {
      record({ key: item.id, item }, item.messageId, item.replyTo?.id);
      if (item.replyTo?.text) thread(item.replyTo.id).preview ??= item.replyTo;
    } else if (item.role === "assistant") {
      item.blocks.forEach((block, index) => {
        if (block.kind === "text" && block.text.trim())
          record(
            { key: messageBubbleKey(item.id, index), item, block: index },
            block.messageId,
            block.replyToId,
          );
      });
    }
  }
  for (const message of outbox) {
    if (!message.replyToId || message.status === "handled" || message.status === "cancelled")
      continue;
    const target = thread(message.replyToId);
    target.pending.push(message);
    if (message.status === "sent" || message.status === "unconfirmed") target.count++;
  }
  return threads;
}

export function threadRowWords(
  row: ThreadRow,
  redact: (text: string) => string,
  excerpt: (text: string) => string,
) {
  const parts: string[] = [];
  let shortened = false;
  const add = (index: number) => {
    const block = row.item.blocks[index];
    if (block?.kind !== "text") return;
    const cut = textBlockCut(row.item, index);
    shortened ||= cut;
    const text =
      block.clipped && block.text.endsWith(GATEWAY_CUT_NOTE)
        ? block.text.slice(0, -GATEWAY_CUT_NOTE.length)
        : block.text;
    if (text.trim())
      parts.push(shownSource(cut || row.item.truncated ? excerpt(text) : text, redact));
  };
  if (row.block === undefined) row.item.blocks.forEach((_, index) => add(index));
  else add(row.block);
  const files = (row.item.attachments ?? []).map((file) => excerpt(file.fileName));
  return { text: parts.join("\n\n"), files, shortened };
}
