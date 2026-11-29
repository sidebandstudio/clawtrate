// What a message's actions offer and say (parity F-066, F-067, F-283), apart from how any screen
// draws them: the reactions offered, the text a message's Copy takes, a reaction's name, the line
// above a reply, and what a reaction's result says. The desktop's `Messages.tsx` and the iPhone's
// message actions read the same words from here.

import type { MessageReaction, ReplyReference, Transcript, TranscriptItem } from "@clawtrate/core";

/** The reactions offered by the react button: one emoji each, as the gateway takes them. */
export const REACTIONS: Array<{ emoji: string; name: string }> = [
  { emoji: "👍", name: "Thumbs up" },
  { emoji: "❤️", name: "Heart" },
  { emoji: "😂", name: "Laughing" },
  { emoji: "🎉", name: "Party" },
  { emoji: "👀", name: "Looking" },
  { emoji: "🙏", name: "Thank you" },
];

/**
 * One message the person can act on: a bubble and the gateway's id of the row it shows. A bot's
 * turn of several rows is several of them, so each action names the bubble it was chosen on.
 */
export type MessageRef = { messageId: string; role: "user" | "assistant"; text: string };

/** The text a message shows, for Copy text. */
export function itemText(item: TranscriptItem): string {
  return item.blocks
    .map((block) => (block.kind === "text" ? block.text : ""))
    .filter((text) => text.trim())
    .join("\n\n");
}

/**
 * The message a transcript shows under an id: the user's item, or the bot's bubble whose row it
 * is. Null when the loaded history does not show it.
 */
export function messageOf(transcript: Transcript, messageId: string): MessageRef | null {
  for (const item of transcript.items) {
    if (item.role === "user" && item.messageId === messageId)
      return { messageId, role: "user", text: itemText(item) };
    if (item.role !== "assistant") continue;
    for (const block of item.blocks)
      if (block.kind === "text" && block.messageId === messageId)
        return { messageId, role: "assistant", text: block.text };
  }
  return null;
}

/** A reaction's name: what it is, how many, and what choosing it does. */
export function reactionName(reaction: MessageReaction, canWrite: boolean): string {
  const count = `${reaction.count} ${reaction.count === 1 ? "reaction" : "reactions"}`;
  if (!canWrite) return `${reaction.emoji} ${count}`;
  return reaction.mine
    ? `${reaction.emoji} ${count}, yours among them. Remove yours`
    : `${reaction.emoji} ${count}. Add yours`;
}

/** What a reaction the person chose became: added or removed. */
export const reactionSaid = (emoji: string, removed: boolean): string =>
  removed ? `Removed ${emoji}` : `Reacted ${emoji}`;

/** A reaction the gateway refused, in its words. */
export const reactionRefused = (error: unknown): string =>
  `Couldn't react: ${error instanceof Error ? error.message : error}`;

/** The line above a reply: who wrote what it answers, and the gateway's preview of its text. */
export function replyQuoteWords(reference: Pick<ReplyReference, "text" | "sender">): string {
  return `${reference.sender ?? "A message"}: ${reference.text ?? "a message no longer shown"}`;
}
