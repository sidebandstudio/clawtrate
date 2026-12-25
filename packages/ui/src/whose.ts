// With a team, what the engine says this person can't do with a bot, and who sent a message: read
// from the record's own fields (`cantChat`, `from`), never from a role. A chat's are in its menu's
// one list (`task-menu.ts`). With one person only what names a message from Slack or Discord applies.
import type {
  Bot,
  BotHome,
  ChatServiceName,
  ClawtrateState,
  ConnectionState,
  PersonShown,
  Transcript,
} from "@clawtrate/core";
import { SERVICE_NAMES } from "./connections/service-words.ts";

/** Whether the bot takes a new chat, or a message, of this person's. */
export const takesChats = (bot: Pick<Bot, "cantChat">): boolean => bot.cantChat !== true;

/** Whether a new chat with it may be started from here: never on a device nobody marked. */
export const startsChats = (
  { onlyReads }: Pick<ConnectionState, "onlyReads">,
  bot: Pick<Bot, "cantChat">,
): boolean => onlyReads !== true && takesChats(bot);

/** Why it takes none, in the engine's own words. */
export const CANT_ASK_WORDS =
  "This bot can't ask before it makes changes, so only Managers and the owner can use it.";

/** A message taken back while such a bot's box is away: its words wait there as the draft. */
export const TAKEN_BACK_WORDS = "Your message is kept as a draft.";

/** Whether this person may make a bot where these are, as the engine says it or marks their bots. */
export const makesBots = ({
  bots,
  cantMakeBots,
}: Pick<BotHome, "bots" | "cantMakeBots">): boolean =>
  cantMakeBots !== true && !bots.some((bot) => bot.cantStartMain === true);

/** What an engine with no bot says to who can't make one. */
export const NO_BOTS_WORDS = {
  title: "There are no bots here yet.",
  who: "A Manager or the owner can make the first one.",
};

/** The same of any connected computer: New bot asks where. */
export const makesBotsSomewhere = (
  state: Pick<ClawtrateState, "bots" | "cantMakeBots" | "botHomes">,
): boolean =>
  makesBots(state) ||
  state.botHomes?.some((home) => !home.current && home.connected && makesBots(home)) === true;

/**
 * Whether Settings lists what every bot used and what is allowed without asking: not where the
 * engine tells this person nothing of a plan's use, or lets them make no bot. A device nobody marked
 * makes none and is told both.
 */
export const runsBots = (
  state: Pick<ClawtrateState, "bots" | "cantMakeBots" | "usage" | "connection">,
): boolean =>
  (state.connection.onlyReads === true || makesBots(state)) &&
  !state.usage?.limits.providers.some((each) => each.notTold === true);

/** Who sent a message that is someone else's, by name where it is known; null for one's own. */
export const sentBy = (from: PersonShown | undefined): string | null =>
  from === undefined || from.you === true
    ? null
    : from.unknown === true
      ? "Someone else"
      : (from.name ?? "The owner");

/** The same inside a sentence. */
export const sentByInside = (from: PersonShown | undefined): string | null => {
  const by = sentBy(from);
  return by === null || from?.name !== undefined ? by : by.charAt(0).toLowerCase() + by.slice(1);
};

/** What a person's message says of where it is from: who sent it, and the service it came through. */
export type Sent = {
  from?: PersonShown | undefined;
  via?: ChatServiceName | undefined;
  /** It isn't known who wrote it: it is no one's by name, and never the person's own. */
  writerUnknown?: true | undefined;
};

const written = ({ from, via }: Sent, by: string | null, own: string, nobodys: string) =>
  via === undefined
    ? by
    : `${by === null ? own : from?.unknown === true ? nobodys : `${by}'s`} ${SERVICE_NAMES[via]} account`;

/**
 * Who a person's message says wrote it. One from Slack or Discord names the account it came from,
 * one's own too, and never by the name that service gives. Null for one's own from Clawtrate.
 */
export const writtenBy = (sent: Sent): string | null =>
  written(sent, sentBy(sent.from), "Your", "A");

/** Who a person's message is by where it is quoted or named: one's own says You. */
export const quotedAs = (sent: Sent): string =>
  sent.writerUnknown ? "Message" : (writtenBy(sent) ?? "You");

/** Such a name, `quoted`, inside a sentence: one nobody knows the writer of is "a message". */
export const quotedInside = (sent: Sent, quoted: string): string =>
  sent.writerUnknown ? "a message" : quoted;

/** Who wrote it, inside a sentence. */
export const writtenByInside = (sent: Sent): string | null =>
  written(sent, sentByInside(sent.from), "your", "a");

/**
 * The name over a waiting message: someone else's, on the first of theirs in a row, and the account
 * on each from Slack or Discord. One's own from Clawtrate right after such a one says so.
 */
export const namedAfter = (message: Sent, before: Sent | undefined): string | null => {
  const by = writtenBy(message);
  if (message.via !== undefined) return by;
  if (by === null) return before?.via === undefined ? null : "You";
  return by === writtenBy(before ?? {}) ? null : by;
};

/** Such a message, inside a sentence. */
export const messageOfWords = (sent: Sent): string => {
  if (sent.writerUnknown) return "message";
  const by = writtenByInside(sent);
  if (by === null) return "your message";
  return sent.via === undefined ? `${by}'s message` : `the message from ${by}`;
};

/** Whether the message a run answers is someone else's: only its own sender is offered it again. */
export const isElses = (transcript: Transcript, itemId: string | null): boolean =>
  sentBy(transcript.items.find((item) => item.id === itemId)?.from) !== null;
