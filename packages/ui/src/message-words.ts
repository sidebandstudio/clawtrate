// What a message's actions offer and say (parity F-066, F-067, F-283), apart from how any screen
// draws them: the reactions offered, the text a message's Copy takes, a reaction's name, the line
// above a reply, and what a reaction's result says. The desktop's `Messages.tsx` and the iPhone's
// message actions read the same words from here.

import {
  textBlockCut,
  type MessageReaction,
  type ReplyReference,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";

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
export type MessageRef = {
  messageId: string;
  role: "user" | "assistant";
  text: string;
  /** The message is drawn only in part (#1257): Copy and the thread read it whole first. */
  cut?: CutRef | undefined;
};

/** A message drawn in part: the history item it is in, and its bubble's row, if it has one. */
export type CutRef = {
  itemId: string;
  messageId?: string | undefined;
  /** The gateway sent only the start of the shown text (`clipped`), its note at its end. */
  clipped?: boolean | undefined;
  /**
   * The text block's place among its row's text blocks, from 0: a row can hold several that begin
   * alike, and a whole read gives the one at this place.
   */
  part?: number | undefined;
};

/**
 * The cut mark of the text block at `index` of a history item (`textBlockCut`), for its bubble
 * and its actions; undefined when it is whole.
 */
export function cutOf(item: TranscriptItem, index: number): CutRef | undefined {
  if (!textBlockCut(item, index)) return undefined;
  const block = item.blocks[index];
  const messageId = block?.kind === "text" ? block.messageId : undefined;
  const clipped = block?.kind === "text" && block.clipped === true;
  const part = item.blocks
    .slice(0, index)
    .filter((each) => each.kind === "text" && each.messageId === messageId).length;
  return {
    itemId: item.id,
    ...(messageId ? { messageId } : {}),
    ...(clipped ? { clipped } : {}),
    part,
  };
}

/** A person's message drawn only in part: any of its text blocks cut. */
export function userCut(item: TranscriptItem): CutRef | undefined {
  const cuts = item.blocks.map((_, index) => cutOf(item, index)).filter((each) => each);
  if (cuts.length === 0) return undefined;
  return { itemId: item.id, ...(cuts.some((each) => each!.clipped) ? { clipped: true } : {}) };
}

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
      return { messageId, role: "user", text: itemText(item), cut: userCut(item) };
    if (item.role !== "assistant") continue;
    for (const [index, block] of item.blocks.entries())
      if (block.kind === "text" && block.messageId === messageId)
        return { messageId, role: "assistant", text: block.text, cut: cutOf(item, index) };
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
