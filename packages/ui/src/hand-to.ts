// A person's message sent from a task straight to another bot (`task.handTo`), chosen with "@" at
// the very start of the message where the engine offers it. Anywhere else "@" names a bot in the
// words for the task's own bot, as ever. Only words and links go.
import {
  parseThreadLinkMarkdown,
  type LinkedThread,
  type MenuRow,
  type TranscriptItem,
} from "@clawtrate/core";
import type { MenuAt } from "./menu-rows.ts";

/** The bot a message goes to instead of the task's own, and the mention it was chosen as. */
export type HandTo = { botId: string; name: string; insert: string };

/**
 * The bot a row chosen from "@" takes the message to: a bot's, chosen with nothing before it in
 * the message, where the engine `offered` it. Null for every other choice, which stays a mention.
 */
export function handToOf(row: MenuRow, at: MenuAt, text: string, offered: boolean): HandTo | null {
  if (!offered || at.trigger !== "@" || row.kind !== "bot" || row.botId === undefined) return null;
  if (text.slice(0, at.start).trim() !== "") return null;
  return { botId: row.botId, name: row.name, insert: row.insert };
}

/** The field once the message goes to the task's own bot after all: the bot named in front. */
export function sentHere(handTo: HandTo, text: string): { text: string; caret: number } {
  const named = `${handTo.insert} `;
  return { text: named + text, caret: named.length };
}

// Beside a draft's words, the bot it goes to instead of the task's own: kept the same way and as long
// as the words, so they never come back for another bot than the one chosen, also when that bot is
// gone meanwhile (the engine then refuses the send). With none kept, a draft goes to the task's own.
// What storage held as this window wrote it is remembered beside it: anything else there since is
// another window's, and counts.
const draftHandTo = new Map<string, { raw: string | null; handTo: HandTo | null }>();
const keptAt = (key: string) => `clawtrate.draft-hand-to.${key}`;
const stored = (key: string): string | null => {
  try {
    return localStorage.getItem(keptAt(key));
  } catch {
    // Storage may be unavailable; the draft still lives for this page.
    return null;
  }
};

export function readDraftHandTo(key: string): HandTo | null {
  const raw = stored(key);
  const here = draftHandTo.get(key);
  if (here?.raw === raw) return here.handTo;
  try {
    const kept = JSON.parse(raw ?? "null") as HandTo | null;
    const whole = [kept?.botId, kept?.name, kept?.insert].every((each) => typeof each === "string");
    return whole ? kept : null;
  } catch {
    return null;
  }
}

export function writeDraftHandTo(key: string, handTo: HandTo | null): void {
  try {
    if (handTo) localStorage.setItem(keptAt(key), JSON.stringify(handTo));
    else localStorage.removeItem(keptAt(key));
  } catch {
    // Storage may be full or unavailable; the draft still lives for this page.
  }
  draftHandTo.set(key, { raw: stored(key), handTo });
}

type Meant = { text: string; handTo: HandTo | null };

/**
 * A refused send given back to a field that holds `typed` since. For the same bot, or with no words
 * typed, it is as it was. Meant for two bots, both go to the task's own, each part that was another
 * bot's naming it in front: nobody's words reach a bot they weren't written to unsaid.
 */
export function givenBack(
  refused: Meant,
  typed: Meant,
): { refused: string; typed: string; handTo: HandTo | null } {
  if (typed.text.trim() === "" || refused.handTo?.botId === typed.handTo?.botId)
    return { refused: refused.text, typed: typed.text, handTo: refused.handTo };
  const named = ({ text, handTo }: Meant) => (handTo ? sentHere(handTo, text).text : text);
  return { refused: named(refused), typed: named(typed), handTo: null };
}

/**
 * The conversation's rows without the answers its cards hold (`HandedCard`): one whose message sent
 * straight to that bot isn't among them keeps its own "Message from" row. The same list with none.
 */
export function withoutCardAnswers(items: TranscriptItem[]): TranscriptItem[] {
  const inCards = new Set(items.flatMap((item) => item.handedTo?.answer?.messageId ?? []));
  return inCards.size === 0 ? items : items.filter((item) => !inCards.has(item.id));
}

/** A message's text as its words and the tasks it links (`withThreadLinks`), in order. */
export function linkPieces(text: string): (string | LinkedThread)[] {
  return text
    .split(/(\[[^[\]\\\r\n]*\]\([^()\s]+\))/)
    .map((piece) => parseThreadLinkMarkdown(piece) ?? piece)
    .filter((piece) => piece !== "");
}

export const HAND_TO_WORDS = {
  line: (to: string, bot: string) =>
    `Only this message goes to ${to}. ${bot} reads it on its next run.`,
  instead: (bot: string) => `Send to ${bot} instead`,
  /** The engine's own words for a message to another bot with more than that (`CARRIES_ONLY`). */
  carriesOnly: "A message to another bot can carry only words and links.",
  chip: "Goes to",
  sent: (to: string) => `Sent to ${to}`,
} as const;
