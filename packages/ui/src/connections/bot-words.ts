// The words of Settings › Connections by bot: the choice above the list, the one line that says
// what a bot can use across the Google accounts and where it answers, and removing all of its access.
import type {
  Bot,
  ChatServiceName,
  GoogleAbility,
  GoogleAccount,
  GoogleOffer,
} from "@clawtrate/core";
import { SERVICE_NAMES } from "./service-words.ts";
import { ACCESS_WORDS, allowedFor, holds, isPaused, listed, renewFor, sendOf } from "./words.ts";

/**
 * The bots under names that tell them apart: one that shares its name has its label after it, as in
 * the sidebar, and those that share both have their place among them first. That goes by the order
 * of the list, which is the order they were made in. A bot whose own name reads like one so counted
 * is counted with them, so no two read the same. For what is shown only: the ids stay.
 */
export function botsToldApart(bots: readonly Bot[]): readonly Bot[] {
  const folded = (name: string) =>
    name.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
  const named = Map.groupBy(bots, (bot) => folded(bot.name));
  if (named.size === bots.length) return bots;
  const labelled = bots.map((bot) => {
    const label = bot.theme?.trim();
    return label && named.get(folded(bot.name))!.length > 1
      ? { ...bot, name: `${bot.name} · ${label}` }
      : bot;
  });
  let groups = labelled.map((bot) => folded(bot.name));
  for (;;) {
    const shown = labelled.map((bot, at) => {
      const same = labelled.filter((_, other) => groups[other] === groups[at]);
      return same.length > 1
        ? { ...bot, name: `${same.indexOf(bot) + 1} of ${same.length} · ${bot.name}` }
        : bot;
    });
    // Two of one group never read the same, so this joins two groups each time, until none do.
    const seen = new Map<string, string>();
    const clash = shown.findIndex(({ name }, at) => {
      const read = folded(name);
      if (seen.has(read)) return true;
      seen.set(read, groups[at]!);
      return false;
    });
    if (clash === -1) return shown;
    const [from, into] = [groups[clash]!, seen.get(folded(shown[clash]!.name))!];
    groups = groups.map((group) => (group === from ? into : group));
  }
}

export const BY_WORDS = {
  choice: "Show connections",
  byApp: "By app",
  byBot: "By bot",
  bots: "Bots",
  loading: "Loading access…",
  turnedOff: "Turned off when its setup changed",
  noAccounts: "No Google account is connected.",
  /** Only what is on the Google accounts goes: said where the bot answers in Slack or Discord too. */
  removeAll: (bot: string, googleOnly: boolean) =>
    `Remove all of ${bot}'s ${googleOnly ? "Google access" : "access"}`,
  removeAllLine: "Keep these accounts connected for other bots.",
  removedAll: (bot: string) => `All of ${bot}'s access removed`,
  removedFrom: (bot: string, addresses: readonly string[]) =>
    `${bot}'s access to ${listed(addresses)} removed`,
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
 * Ask to send. While the engine can't open the bot's settings file, that it is paused. With none,
 * access turned off as the bot's setup changed says that. An account that stops being connected
 * keeps no grant, so it gives none. Where the engine offers nothing of
 * Google, that is said of what it holds. Then the `services` it answers in, which stand alone where
 * no engine has said which accounts there are. Null with neither, or from an engine that can't say
 * which grants work.
 */
export function botLine(
  accounts: readonly GoogleAccount[] | undefined,
  botId: string,
  offer?: GoogleOffer,
  services: readonly ChatServiceName[] = [],
): BotLine | null {
  if (accounts ? accounts.some((each) => !each.grantsKnown) : services.length === 0) return null;
  const confirmed = (accounts ?? []).filter((each) => each.confirmed);
  const off = offer?.groups.length === 0;
  if (off && services.length === 0 && confirmed.some((each) => holds(each, botId)))
    return { text: ACCESS_WORDS.googleOff, google: true, amber: false };
  const connected = confirmed.filter((each) => each.state === "connected");
  const used = new Set(
    (off ? [] : connected).flatMap((each) => [
      ...allowedFor(each, botId).map((ability) => SERVICE[ability]),
      ...(sendOf(each, botId) === "ask" ? ["Gmail"] : []),
    ]),
  );
  if (used.size > 0 && connected.some((each) => isPaused(each, botId)))
    return { text: ACCESS_WORDS.paused, google: true, amber: true };
  if (used.size > 0 || services.length > 0)
    return {
      text: listed([
        ...["Gmail", "Calendar"].filter((each) => used.has(each)),
        ...services.map((each) => SERVICE_NAMES[each]),
      ]),
      google: used.size > 0,
      amber: false,
    };
  if (connected.some((each) => renewFor(each, botId).length > 0 || sendOf(each, botId) === "stale"))
    return { text: BY_WORDS.turnedOff, google: false, amber: true };
  return { text: ACCESS_WORDS.noAccess, google: false, amber: false };
}

/** The accounts the bot holds something on, whatever its value: what removing all of it takes. */
export const heldAccounts = (accounts: readonly GoogleAccount[], botId: string): GoogleAccount[] =>
  accounts.filter((each) => each.grantsKnown && holds(each, botId));
