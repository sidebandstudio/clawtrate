// Where a task's conversation was made, as the record keeps it with its id.

import { ownSettingsOnly, type BotRules } from "@clawtrate/agents";

/** Ends the text of one made with the person's own settings alone; no subscription's id holds a `#`. */
const OWN = "#own";

/**
 * The subscription, and for a conversation on a machine bots work on, that machine. A conversation
 * goes on only where it was made. One made here with the person's own settings alone
 * (`ownSettingsOnly`) was given the bot's `AGENTS.md` by the engine, and any other by its program:
 * neither goes on as the other, so each has that text once.
 */
export function madeOn(
  subscription: string,
  machine: string | undefined,
  bot: { readonly agent: string; readonly botRules?: BotRules },
): string {
  if (machine !== undefined) return `${subscription}@${machine}`;
  return ownSettingsOnly(bot.agent, bot.botRules) ? subscription + OWN : subscription;
}

/** The subscription of a conversation made here, whose folder is kept with it. */
export const subscriptionOf = (made: string): string =>
  made.endsWith(OWN) ? made.slice(0, -OWN.length) : made;
