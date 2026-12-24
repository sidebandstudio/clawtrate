// With a team, what the engine says this person can't do with a bot, and who sent a message: read
// from the record's own fields (`cantChat`, `from`), never from a role. A chat's are in its menu's
// one list (`task-menu.ts`). With one person nothing here applies.
import type {
  Bot,
  BotHome,
  ClawtrateState,
  ConnectionState,
  PersonShown,
  Transcript,
} from "@clawtrate/core";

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

/** The name over a waiting message: someone else's, on the first of theirs in a row. */
export const namedAfter = (
  message: { from?: PersonShown | undefined },
  before: { from?: PersonShown | undefined } | undefined,
): string | null => {
  const by = sentBy(message.from);
  return by === sentBy(before?.from) ? null : by;
};

/** Such a message, inside a sentence. */
export const messageOfWords = (from: PersonShown | undefined): string => {
  const by = sentByInside(from);
  return by === null ? "your message" : `${by}'s message`;
};

/** Whether the message a run answers is someone else's: only its own sender is offered it again. */
export const isElses = (transcript: Transcript, itemId: string | null): boolean =>
  sentBy(transcript.items.find((item) => item.id === itemId)?.from) !== null;
