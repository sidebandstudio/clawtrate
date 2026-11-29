// What a message's actions offer and say (parity F-066, F-067, F-283), apart from how any screen
// draws them: the reactions offered, the text a message's Copy takes, a reaction's name, the line
// above a reply, and what a reaction's result says. The desktop's `Messages.tsx` and the iPhone's
// message actions read the same words from here.

import {
  GATEWAY_CUT_NOTE,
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
  /** The bubble's position when one gateway row drew several blocks. */
  blockIndex?: number | undefined;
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
  return { itemId: item.id, ...(messageId ? { messageId } : {}), ...(clipped ? { clipped } : {}) };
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

/** The chat's key for each bot bubble in a grouped history item. */
export const messageBubbleKey = (itemId: string, index: number) => `${itemId}:t${index}`;

/**
 * The message a transcript shows under an id: the user's item, or the bot's bubble whose row it
 * is. Null when the loaded history does not show it.
 */
export function messageOf(
  transcript: Transcript,
  messageId: string,
  bubbleKey?: string,
): MessageRef | null {
  for (const item of transcript.items) {
    if (item.role === "user" && item.messageId === messageId)
      return { messageId, role: "user", text: itemText(item), cut: userCut(item) };
    if (item.role !== "assistant") continue;
    for (const [index, block] of item.blocks.entries()) {
      if (block.kind !== "text" || block.messageId !== messageId) continue;
      if (bubbleKey !== undefined && bubbleKey !== messageBubbleKey(item.id, index)) continue;
      const cut = cutOf(item, index);
      return {
        messageId,
        role: "assistant",
        text: block.text,
        cut: cut && bubbleKey !== undefined ? { ...cut, blockIndex: index } : cut,
      };
    }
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

/** The words beside a message shown only in part. */
export const CUT_WORDS = {
  notice: "Only the start of this message is shown.",
  showAll: "Show all",
  /** After it, the reason in Clawtrate's words: core's, or the gateway's own answer as said. */
  readFailed: "Couldn't read the rest:",
  copyFailed: "Couldn't copy:",
  gone: "The gateway no longer has this message.",
  /** A whole read the gateway cut too: past what any read gives, or a row it leaves out. */
  gatewayCut: "The gateway sends only the start of this message.",
  /** A read whose answer came after the conversation changed. */
  changed: "This conversation changed before the gateway answered. Try again.",
  live: "Only the start shows until the reply ends.",
} as const;

/** A text as shown, without the note the gateway put after a text it cut, when it is there. */
const withoutNote = (text: string, clipped: boolean | undefined) =>
  clipped && text.endsWith(GATEWAY_CUT_NOTE) ? text.slice(0, -GATEWAY_CUT_NOTE.length) : text;

/**
 * A message's words in an item read whole: for a person's message all its text; for a bot's
 * bubble the block of its row that the shown text begins (the gateway's note left out of the
 * comparison when the gateway marked the text cut). `clipped` when the gateway cut what the
 * read gave too. Null when the item no longer holds it.
 */
export function wholeOf(
  whole: TranscriptItem,
  shown: {
    role: "user" | "assistant";
    text: string;
    messageId?: string | undefined;
    clipped?: boolean | undefined;
    blockIndex?: number | undefined;
  },
): { text: string; clipped: boolean } | null {
  const texts = whole.blocks.flatMap((block) => (block.kind === "text" ? [block] : []));
  const start = withoutNote(shown.text, shown.clipped);
  if (shown.role === "user") {
    const text = texts
      .map((block) => block.text)
      .filter((each) => each.trim())
      .join("\n\n");
    return text.startsWith(start.trimEnd())
      ? { text, clipped: texts.some((block) => block.clipped === true) }
      : null;
  }
  const matches = (block: (typeof texts)[number]) =>
    (shown.messageId === undefined || block.messageId === shown.messageId) &&
    block.text.startsWith(start);
  const found =
    shown.blockIndex === undefined ? texts.find(matches) : whole.blocks[shown.blockIndex];
  if (found?.kind !== "text" || !matches(found)) return null;
  return { text: found.text, clipped: found.clipped === true };
}

/**
 * What Copy takes of a message: its text, or for one drawn in part its whole text, read first.
 * Rejects with the reason, in words, when it can't be read whole: nothing shortened is copied
 * instead.
 */
export async function wholeMessageText(
  message: {
    role: "user" | "assistant";
    text: string;
    cut?: CutRef | undefined;
  },
  reads: { read(itemId: string): Promise<TranscriptItem | null> } | null,
): Promise<string> {
  const cut = message.cut;
  if (!cut) return message.text;
  if (!reads) throw new Error(CUT_WORDS.gone);
  const item = await reads.read(cut.itemId);
  if (item === null) throw new Error(CUT_WORDS.gone);
  const whole = wholeOf(item, {
    ...message,
    messageId: cut.messageId,
    clipped: cut.clipped,
    blockIndex: cut.blockIndex,
  });
  if (whole === null) throw new Error(CUT_WORDS.gone);
  if (whole.clipped) throw new Error(CUT_WORDS.gatewayCut);
  return whole.text;
}
