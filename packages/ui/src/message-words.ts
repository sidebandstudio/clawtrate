// What a message's actions offer and say (parity F-066, F-067, F-283), apart from how any screen
// draws them: the reactions offered, the text a message's Copy takes, a reaction's name, the line
// above a reply, and what a reaction's result says. The desktop's `Messages.tsx` and the iPhone's
// message actions read the same words from here.

import {
  type ChatServiceName,
  GATEWAY_CUT_NOTE,
  OVERSIZED_PLACEHOLDER,
  saidErrorRows,
  textBlockCut,
  type MessageReaction,
  type PersonShown,
  type ReplyReference,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { sentence } from "./format.ts";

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
  /** What a person wrote on each passage the message quotes, in order. */
  comments?: readonly string[] | undefined;
  /** With a team, who sent a person's message. */
  from?: PersonShown | undefined;
  /** The service a person's message came through. */
  via?: ChatServiceName | undefined;
  /** It isn't known who wrote it. */
  writerUnknown?: true | undefined;
  /** The message is drawn only in part (#1257): Copy and the thread read it whole first. */
  cut?: CutRef | undefined;
  /** The words Make routine starts a routine from (`routineWords`). */
  routine?: string | undefined;
  /** It carried files, which such a routine is given too. */
  routineFiles?: boolean | undefined;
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

/** A quote that can't be drawn has its own notice (#1408): it must not take the message with it. */
export const commentsOf = (item: TranscriptItem) =>
  item.quotes?.map((quote) => quote?.comment ?? "").filter((comment) => comment.trim());

export const BRANCH_TASK = "New task from here";

export function branchReplies(transcript: Transcript): Set<string> {
  const ids = new Set<string>();
  for (const item of transcript.items) {
    if (item.via) return new Set();
    if (item.branchable && item.messageId) ids.add(item.messageId);
  }
  return ids;
}

export const MAKE_ROUTINE = "Make routine";

/** A line of a block quote, as a pasted quote or an "Ask about this" passage starts. */
const QUOTED = /^ {0,3}>/m;

/**
 * The words a new routine can start from (#5961): a message the engine says this person sent
 * (`directInstruction`), of plain words alone. One that leans on what came with it, its links,
 * quotes, app, a reply, an answer or a handoff, or that is drawn only in part, has none. With
 * `files`, one with files has its words: the routine is given those too.
 */
export function routineWords(item: TranscriptItem, files = false): string | null {
  if (
    item.role !== "user" ||
    item.directInstruction !== true ||
    (item.attachments?.length && !files) ||
    item.app ||
    item.pictures?.length ||
    item.files?.length ||
    item.links?.length ||
    item.quotes?.length ||
    item.replyTo ||
    item.answers ||
    item.handedTo ||
    userCut(item)
  )
    return null;
  const text = itemText(item);
  return text.trim() === "" || QUOTED.test(text) ? null : text;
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
  const hidden = saidErrorRows(transcript);
  for (const item of transcript.items) {
    if (hidden.has(item.id)) continue;
    if (item.role === "user" && item.messageId === messageId)
      return {
        messageId,
        role: "user",
        text: itemText(item),
        comments: commentsOf(item),
        cut: userCut(item),
        ...(item.from && { from: item.from }),
        ...(item.via && { via: item.via }),
        ...(item.writerUnknown && { writerUnknown: item.writerUnknown }),
      };
    if (item.role !== "assistant") continue;
    for (const [index, block] of item.blocks.entries()) {
      if (block.kind !== "text" || block.messageId !== messageId) continue;
      if (bubbleKey !== undefined && bubbleKey !== messageBubbleKey(item.id, index)) continue;
      return { messageId, role: "assistant", text: block.text, cut: cutOf(item, index) };
    }
  }
  return null;
}

/** Who gave a reaction, by name: past three people two of them, and oneself, then how many more. */
function reactors({ count, mine, others = [] }: MessageReaction): string {
  const names = others
    .slice(0, count > 3 ? 2 : 3)
    .map(({ name, owner }) => name ?? (owner ? "the owner" : "someone else"));
  if (mine) names.push("you");
  const more = count - names.length;
  if (more > 0) names.push(more === 1 ? "1 other" : `${more} others`);
  const last = names.pop()!;
  const all = names.length > 0 ? `${names.join(", ")} and ${last}` : last;
  return others[0]?.name === undefined ? all.charAt(0).toUpperCase() + all.slice(1) : all;
}

/** A reaction's name: what it is, how many or who gave it, and what choosing it does. */
export function reactionName(reaction: MessageReaction, canOperate: boolean): string {
  if (reaction.others !== undefined) {
    const who = `${reaction.emoji} ${reactors(reaction)}`;
    return canOperate ? `${who}. ${reaction.mine ? "Remove yours" : "Add yours"}` : who;
  }
  const count = `${reaction.count} ${reaction.count === 1 ? "reaction" : "reactions"}`;
  if (!canOperate) return `${reaction.emoji} ${count}`;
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

/** What the line above a reply says to a screen reader: its `words`, and what a press does. */
export const replyLineName = (words: string, open: boolean): string =>
  `Replying to ${sentence(words)} ${open ? "Open the thread" : "Not in the loaded history"}`;

/** What the line above the person's answer to a bot's question says to a screen reader. */
export function questionQuoteWords(question: string): string {
  return `Answer to: ${question}`;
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

/** The same words on the engine, where there is no gateway to name. */
export const ENGINE_CUT_WORDS = {
  ...CUT_WORDS,
  gone: "This message is no longer there.",
  gatewayCut: "Only the start of this message came through.",
  changed: "This conversation changed first. Try again.",
} as const;

/** The cut words for where the message was read: the engine's, or the gateway's. */
export const cutWords = (engine: boolean | undefined) =>
  engine === true ? ENGINE_CUT_WORDS : CUT_WORDS;

/** A text as shown, without the note the gateway put after a text it cut, when it is there. */
const withoutNote = (text: string, clipped: boolean | undefined) =>
  clipped && text.endsWith(GATEWAY_CUT_NOTE) ? text.slice(0, -GATEWAY_CUT_NOTE.length) : text;

/** Text blocks joined as a message shows them: the non-blank ones, a blank line between. */
const joined = (blocks: Array<{ text: string; clipped?: boolean | undefined }>) => ({
  text: blocks
    .map((block) => block.text)
    .filter((each) => each.trim())
    .join("\n\n"),
  clipped: blocks.some((block) => block.clipped === true),
});

/**
 * A message's words in an item read whole: for a person's message all its text; for a bot's
 * bubble the block at its place in its row (`part`), still beginning with the shown text (the
 * gateway's note left out of the comparison when the gateway marked the text cut). A row the
 * gateway left out shows only its placeholder, which the words read are not expected to begin
 * with: it is the row by its item and id, all of its text. `clipped` when the gateway cut what
 * the read gave too. Null when the item no longer holds it.
 */
export function wholeOf(
  whole: TranscriptItem,
  shown: {
    role: "user" | "assistant";
    text: string;
    messageId?: string | undefined;
    clipped?: boolean | undefined;
    part?: number | undefined;
  },
): { text: string; clipped: boolean } | null {
  const texts = whole.blocks.flatMap((block) => (block.kind === "text" ? [block] : []));
  const start = withoutNote(shown.text, shown.clipped);
  const leftOut = shown.clipped === true && shown.text === OVERSIZED_PLACEHOLDER;
  if (shown.role === "user") {
    const all = joined(texts);
    return leftOut || all.text.startsWith(start.trimEnd()) ? all : null;
  }
  // The row's text blocks, as `cutOf` counts `part`: those with its id, or with none when it has none.
  const row = texts.filter((block) => block.messageId === shown.messageId);
  if (leftOut) return row.length > 0 ? joined(row) : null;
  const found =
    shown.part === undefined
      ? row.find((block) => block.text.startsWith(start))
      : row[shown.part]?.text.startsWith(start)
        ? row[shown.part]
        : undefined;
  return found ? { text: found.text, clipped: found.clipped === true } : null;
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
  reads: {
    read(itemId: string): Promise<TranscriptItem | null>;
    /** Read from the engine: its own words. */
    readonly engine?: boolean | undefined;
  } | null,
): Promise<string> {
  const cut = message.cut;
  if (!cut) return message.text;
  const words = cutWords(reads?.engine);
  if (!reads) throw new Error(words.gone);
  const item = await reads.read(cut.itemId);
  if (item === null) throw new Error(words.gone);
  const whole = wholeOf(item, {
    ...message,
    messageId: cut.messageId,
    clipped: cut.clipped,
    part: cut.part,
  });
  if (whole === null) throw new Error(words.gone);
  if (whole.clipped) throw new Error(words.gatewayCut);
  return whole.text;
}
