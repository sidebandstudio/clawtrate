// The words of Settings › Connections by bot: the choice above the list, the one line that says
// what a bot can use across the Google accounts, and removing all of its access.
import type { GoogleAbility, GoogleAccount, GoogleOffer } from "@clawtrate/core";
import {
  ACCESS_WORDS,
  accountNeeds,
  allowedFor,
  holds,
  listed,
  renewFor,
  sendOf,
} from "./words.ts";

export const BY_WORDS = {
  choice: "Show connections",
  byApp: "By app",
  byBot: "By bot",
  bots: "Bots",
  turnedOff: "Turned off when its setup changed",
  noAccounts: "No Google account is connected.",
  removeAll: (bot: string) => `Remove all of ${bot}'s access`,
  removeAllLine: "Keep these accounts connected for other bots.",
  removeAllTitle: (bot: string) => `Remove all of ${bot}'s access?`,
  removedAll: (bot: string) => `All of ${bot}'s access removed`,
  notRemoved: (bot: string, address: string) => `${bot}'s access to ${address} wasn't removed.`,
  removeLost: (address: string) =>
    `No answer came for ${address}, so this may not have gone through. Check the access shown here before trying again.`,
} as const;

/** What an ability is on, as a bot's line names it. */
const SERVICE: Record<GoogleAbility, string> = {
  read: "Gmail",
  draft: "Gmail",
  "calendar-read": "Calendar",
};

/** A bot's line on the list, whether Google's logo goes before it, and whether it needs the owner. */
export type BotLine = { text: string; google: boolean; amber: boolean };

/**
 * What a bot can use, across the accounts: only what is in effect, an ability set to Allow or an
 * Ask to send. With none, an account it holds something on that needs to sign in again says that,
 * since the engine then names no ability; and access turned off as the bot's setup changed says
 * that. Where the engine offers nothing of Google, that is said of what it holds. Null while no
 * engine has said, or from one that can't say which grants work.
 */
export function botLine(
  accounts: readonly GoogleAccount[] | undefined,
  botId: string,
  offer?: GoogleOffer,
): BotLine | null {
  if (!accounts || accounts.some((each) => !each.grantsKnown)) return null;
  const confirmed = accounts.filter((each) => each.confirmed);
  if (offer?.groups.length === 0 && confirmed.some((each) => holds(each, botId)))
    return { text: ACCESS_WORDS.googleOff, google: true, amber: false };
  const connected = confirmed.filter((each) => each.state === "connected");
  const services = new Set(
    connected.flatMap((each) => [
      ...allowedFor(each, botId).map((ability) => SERVICE[ability]),
      ...(sendOf(each, botId) === "ask" ? ["Gmail"] : []),
    ]),
  );
  if (services.size > 0)
    return {
      text: listed(["Gmail", "Calendar"].filter((each) => services.has(each))),
      google: true,
      amber: false,
    };
  const waiting = confirmed.find((each) => each.state === "needs-reconnect" && holds(each, botId));
  const needs = waiting && accountNeeds(waiting);
  if (needs) return { text: needs.word, google: true, amber: needs.amber };
  if (connected.some((each) => renewFor(each, botId).length > 0 || sendOf(each, botId) === "stale"))
    return { text: BY_WORDS.turnedOff, google: false, amber: true };
  return { text: ACCESS_WORDS.noAccess, google: false, amber: false };
}

/** The accounts the bot holds something on, whatever its value: what removing all of it takes. */
export const heldAccounts = (accounts: readonly GoogleAccount[], botId: string): GoogleAccount[] =>
  accounts.filter((each) => each.grantsKnown && holds(each, botId));
