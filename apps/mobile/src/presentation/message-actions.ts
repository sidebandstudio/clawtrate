// What touching and holding a message offers on iPhone (F-067's reply, F-243, F-260, F-283), and
// what each choice shows: Reply and React where the connection writes and the gateway has them,
// Reply never on an engine, which keeps no reply's reference, Copy and Select Text always, and
// Make routine on your own plain message where you may make routines (#5961). A reply names one
// message of the task it is written in; a reaction you chose shows at once and goes back if the
// gateway refuses it; a line of your message that starts with ">" reads as a block quote, and Add
// to Chat writes the words it is given that way. The words, the reactions offered and the text a
// Copy takes are the desktop's (`packages/ui/src/message-words.ts`). Pure, so the unit tests cover
// it.

import type { MessageReaction, ReplyReference, Transcript } from "@clawtrate/core";
import { fullDate } from "../../../../packages/ui/src/format.ts";
import {
  BRANCH_TASK,
  messageOf,
  REACTIONS,
  replyQuoteWords,
} from "../../../../packages/ui/src/message-words.ts";
import { quotedAs, quotedInside, type Sent } from "../../../../packages/ui/src/whose.ts";
import type { ChatMenuRow } from "./chat-menu.ts";

export const MESSAGE_ACTION_WORDS = {
  branch: BRANCH_TASK,
  reply: "Reply",
  react: "React",
  copy: "Copy",
  select: "Select Text",
  routine: "Make Routine",
  reading: "Reading…",
  tryAgain: "Try again",
  copyShown: "Copy shown text",
  copiedShown: "Copied part of the message",
  cancel: "Cancel",
  addToChat: "Add to Chat",
  done: "Done",
  /** What VoiceOver hears once Copy put the text on the clipboard, as the desktop's announcer says. */
  copied: "Copied text",
  notCopied: "Couldn't copy.",
  clearReply: "Clear reply",
  /** VoiceOver's name for the line under a message whose reaction the gateway refused. */
  reactionFailed: "Reaction not saved",
} as const;

/** One choice in a message's menu. */
export type MessageAction = "branch" | "reply" | "react" | "copy" | "select" | "routine";

/**
 * A message's menu, in its order: Reply and React only where the connection writes, Reply only
 * where a reply keeps what it answers, React only where the gateway has reactions; Copy and
 * Select Text always, on a connection that only reads too; then Make routine where it may.
 */
export function messageActions(can: {
  writes: boolean;
  reacts: boolean;
  /** A reply keeps the message it answers: not on an engine, whose messages carry no reference. */
  replies?: boolean;
  /** It has words to take: a message of files alone has none to copy or select. */
  words?: boolean;
  /** Your plain message, where you may make a routine from it (`routineWords`). */
  routine?: boolean;
  branch?: boolean;
}): MessageAction[] {
  const actions: MessageAction[] = [];
  if (can.writes && can.replies !== false) actions.push("reply");
  if (can.writes && can.reacts) actions.push("react");
  if (can.words !== false) actions.push("copy", "select");
  if (can.writes && can.words !== false && can.branch) actions.push("branch");
  if (can.routine) actions.push("routine");
  return actions;
}

const MESSAGE_SYMBOLS: Record<MessageAction, string> = {
  branch: "arrow.triangle.branch",
  reply: "arrowshape.turn.up.left",
  react: "face.smiling",
  copy: "doc.on.doc",
  select: "selection.pin.in.out",
  routine: "clock",
};

/**
 * The system's context menu for a held message, titled with when it was stored: its choices with
 * their symbols, React a submenu of the desktop's reactions.
 */
export function messageMenu(
  title: string,
  actions: MessageAction[],
): { title: string; rows: ChatMenuRow[] } {
  return {
    title,
    rows: actions.map((action) => ({
      id: `message:${action}`,
      title: MESSAGE_ACTION_WORDS[action],
      symbol: MESSAGE_SYMBOLS[action],
      ...(action === "react" && {
        rows: REACTIONS.map(({ emoji, name }) => ({
          id: `react:${emoji}` as const,
          title: `${emoji} ${name}`,
          symbol: "",
        })),
      }),
    })),
  };
}

/**
 * Whether the gateway has reactions for this task: it answered `session.reactions.list` for it
 * (core keeps `reactions` absent until then). `session.reactions.set` came with it, in the same
 * OpenClaw release, so a gateway that lists them takes them too.
 */
export const reactsIn = (transcript: Transcript | undefined): boolean =>
  transcript?.reactions !== undefined;

/** The message a reply names, as the composer shows it: who wrote it and its text. */
export type ReplyTarget = {
  messageId: string;
  sender: string;
  text: string;
  writerUnknown?: Sent["writerUnknown"];
};

/**
 * What a reply to a message names, from the loaded history; null when it no longer shows it. A
 * person's is "You", or with a team who sent it, or the account it came from (`quotedAs`).
 */
export function replyTarget(
  transcript: Transcript,
  messageId: string,
  botName: string,
): ReplyTarget | null {
  const message = messageOf(transcript, messageId);
  if (!message) return null;
  const sender = message.role === "user" ? quotedAs(message) : botName;
  return { messageId, sender, text: message.text, writerUnknown: message.writerUnknown };
}

/** The first line of the bar above the composer while a reply is being written. */
export const replyingTo = (target: Pick<ReplyTarget, "sender" | "writerUnknown">) =>
  `Replying to ${quotedInside(target, target.sender)}`;

type Quoted = Pick<ReplyReference, "text" | "sender"> & Pick<Sent, "writerUnknown">;

/** A reply's line inside a sentence, as VoiceOver says it after "Replying to". */
export const replyQuoteInside = (quoted: Quoted) =>
  replyQuoteWords({ ...quoted, sender: quoted.sender && quotedInside(quoted, quoted.sender) });

/**
 * The line above a reply still in the outbox: what it answers, as the history's line will say it
 * once the gateway holds the reply, from what this device shows of that message (`shown`); `say`
 * puts it inside a sentence for VoiceOver (`replyQuoteInside`).
 */
export function outboxQuoteWords(
  transcript: Transcript,
  replyToId: string,
  botName: string,
  shown: (text: string) => string,
  say: (quoted: Quoted) => string = replyQuoteWords,
): string {
  const target = replyTarget(transcript, replyToId, botName);
  return say(target ? { ...target, text: shown(target.text) } : { sender: null, text: null });
}

/** When the gateway stored a message, as a long press shows it; "" when it didn't say. */
export function messageTime(transcript: Transcript, messageId: string): string {
  const item = transcript.items.find(
    (each) =>
      each.messageId === messageId ||
      each.blocks.some((block) => block.kind === "text" && block.messageId === messageId),
  );
  return fullDate(item?.timestamp ?? null);
}

/**
 * A reaction the person chose, on its way to the gateway. Core keeps the gateway's answer before
 * the choice settles, so from then on the gateway's own count shows it.
 */
export type PendingReaction = { id: number; emoji: string; remove: boolean };

/**
 * A message's reactions as they show: the gateway's, with each reaction the person chose and the
 * gateway has not yet answered on top. One that already shows as chosen changes nothing, so the
 * gateway's own count is never counted twice; one the gateway refused is no longer pending, and
 * the badge goes back.
 */
export function shownReactions(
  listed: readonly MessageReaction[] | undefined,
  pending: readonly PendingReaction[],
): MessageReaction[] {
  let shown = [...(listed ?? [])];
  for (const each of pending) {
    const at = shown.findIndex((reaction) => reaction.emoji === each.emoji);
    const was = shown[at];
    if (each.remove) {
      if (!was?.mine) continue;
      shown =
        was.count > 1
          ? shown.map((reaction, i) =>
              i === at ? { ...reaction, count: reaction.count - 1, mine: false } : reaction,
            )
          : shown.filter((_, i) => i !== at);
    } else if (!was) {
      shown = [...shown, { emoji: each.emoji, count: 1, mine: true }];
    } else if (!was.mine) {
      shown = shown.map((reaction, i) =>
        i === at ? { ...reaction, count: reaction.count + 1, mine: true } : reaction,
      );
    }
  }
  return shown;
}

/** A line that starts with ">", after at most three spaces, is a block quote's, as in Markdown. */
const QUOTE_LINE = /^ {0,3}> ?/;

/** A code fence's line, as in Markdown: its mark, then the rest; "```a```" is inline code. */
const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})(.*)$/;

/**
 * Your message as it reads: runs of lines that start with ">" are block quotes, shown without
 * the mark, and the lines between are the text, as written. Blank lines at either end of a run
 * are the gap between the two. A fenced code block is text, whatever its lines start with.
 */
export function quoteParts(text: string): Array<{ quote: boolean; text: string }> {
  const lines = text.split("\n");
  if (!lines.some((line) => QUOTE_LINE.test(line))) return [{ quote: false, text }];
  const parts: Array<{ quote: boolean; lines: string[] }> = [];
  let fence: string | null = null;
  for (const line of lines) {
    const quote = fence === null && QUOTE_LINE.test(line);
    if (!quote) {
      const [, mark, rest = ""] = FENCE.exec(line) ?? [];
      if (fence === null) fence = mark ?? null;
      // Closed by a run of its own mark at least as long, alone on its line.
      else if (mark?.startsWith(fence) && rest.trim() === "") fence = null;
    }
    const shown = quote ? line.replace(QUOTE_LINE, "") : line;
    const last = parts.at(-1);
    if (last?.quote === quote) last.lines.push(shown);
    else parts.push({ quote, lines: [shown] });
  }
  return parts
    .map((part) => ({ quote: part.quote, text: part.lines.join("\n").replace(/^\n+|\n+$/g, "") }))
    .filter((part) => part.text.trim() !== "");
}

/** Words as a block quote: each line after "> ", a blank one as ">" alone. */
export function asQuote(words: string): string {
  return words
    .replace(/\s+$/, "")
    .split("\n")
    .map((line) => (line.trim() === "" ? ">" : `> ${line}`))
    .join("\n");
}

/**
 * A draft with words added as a block quote (Add to Chat): after what it holds, and followed by
 * a blank line, so what is typed next is the message's own text and not part of the quote.
 */
export function withQuote(draft: string, words: string): string {
  const before = draft.replace(/\s+$/, "");
  return `${before === "" ? "" : `${before}\n\n`}${asQuote(words)}\n\n`;
}

/** The part of a message's text that is selected, as `take` gives it; all of it when nothing is. */
export function selectedText(
  text: string,
  selection: { start: number; end: number } | null,
  take = (whole: string, start: number, end: number) => whole.slice(start, end),
) {
  if (!selection) return take(text, 0, text.length);
  const start = Math.max(0, Math.min(selection.start, selection.end));
  const end = Math.min(text.length, Math.max(selection.start, selection.end));
  return end > start ? take(text, start, end) : take(text, 0, text.length);
}
