// The words of Settings › App access: each Google account, what each bot may do on it, and today's
// attempts. Few and plain; a person is named "the owner".
import type { GoogleAbility, GoogleAccount, GoogleActivity } from "@clawtrate/core";
import { joinNames } from "../bots/SettingsFoot.tsx";

export const ACCESS_WORDS = {
  section: "App access",
  google: "Google",
  account: "Account",
  bot: "Bot",
  access: "Access",
  today: "Today",
  allowTo: (bot: string) => `Allow ${bot} to`,
  send: "Send email",
  sendLine: "Not offered here.",
  off: "Off",
  notHeld: "Connected without this permission.",
  renew: (bot: string) => `Turned off when ${bot}'s setup changed. Turn it on to allow it again.`,
  why: "Why?",
  close: "Close",
  whyLine: "Google's draft permission can mention sending.",
  whyNote:
    "Google words its draft permission as managing drafts and sending mail. Clawtrate only saves drafts here, and no bot can send.",
  remove: (bot: string) => `Remove ${bot}'s access`,
  disconnect: "Disconnect account",
  cancel: "Cancel",
  turnOff: "Turn off",
  removeAccess: "Remove access",
  disconnectNow: "Disconnect",
  others: "Other bots keep theirs.",
  disconnected: "Account disconnected",
  disconnectedLine: (address: string) =>
    `No bot has access to ${address}. Other accounts are unchanged.`,
  waiting: "Waiting to confirm this account",
  waitingLine: (address: string) =>
    `No bot gets access to ${address} until Google confirms whose account it is.`,
  signInAgain: "This account needs to sign in again",
  signInAgainLine: (address: string) => `No bot can use ${address} until it's signed in again.`,
  noBots: "No bots yet. A new bot starts with all access off.",
  noAttempts: "No attempts today",
  noAttemptsLine: "When a bot tries to use this account, it shows here, allowed or refused.",
  loading: "Reading today's attempts…",
  readFailed: "Today's attempts couldn't be read.",
  tryAgain: "Try again",
  ownerOnly: "Only the owner sees this. It never shows mail, events or drafts.",
  removedBot: "A removed bot",
} as const;

/** The abilities in the order Settings lists them. */
export const ABILITY_ORDER: readonly GoogleAbility[] = ["read", "draft", "calendar-read"];

export const ABILITY_WORDS: Record<GoogleAbility, { name: string; line: string; doing: string }> = {
  read: { name: "Read Gmail", line: "Find and read email.", doing: "reading Gmail" },
  draft: {
    name: "Save drafts",
    line: "Write a draft in Gmail. It is never sent.",
    doing: "saving drafts",
  },
  "calendar-read": {
    name: "Read calendar",
    line: "See events and their times.",
    doing: "reading the calendar",
  },
};

/** The account's state, under its name. */
export function accountLine(account: GoogleAccount): string {
  if (account.state === "disconnected") return "Disconnected";
  if (!account.confirmed) return "Waiting to confirm";
  if (account.state === "needs-reconnect") return "Needs to sign in again";
  return "Connected";
}

/** What the bot holds on the account: its one entry, or none. */
const accessOf = (account: GoogleAccount, botId: string) =>
  account.bots.find((each) => each.botId === botId);

/** The abilities a bot has set to Allow on the account, in Settings' order. */
export const allowedFor = (account: GoogleAccount, botId: string): GoogleAbility[] =>
  ABILITY_ORDER.filter((ability) => accessOf(account, botId)?.allowed.includes(ability));

/** Whether a bot holds any grant on the account, whatever its value: Remove has some to take. */
export const holdsAny = (account: GoogleAccount, botId: string): boolean =>
  accessOf(account, botId)?.stored === true;

/** The abilities a bot was allowed before it last changed, turned off until turned on again. */
export const renewFor = (account: GoogleAccount, botId: string): GoogleAbility[] =>
  ABILITY_ORDER.filter((ability) => accessOf(account, botId)?.renew.includes(ability));

/** What a bot may do on the account, in a few words, under the bot's name. */
export function botLine(account: GoogleAccount, botId: string): string {
  if (account.state === "disconnected") return "Account disconnected";
  if (!account.confirmed) return "No access until confirmed";
  // Any grant turned off by a change to the bot's setup is all the line says.
  const stale = renewFor(account, botId).length;
  if (stale > 0) return `${stale} to turn on again`;
  const count = allowedFor(account, botId).length;
  return count === 0 ? "All access off" : `${count} allowed · Sending off`;
}

/** The confirmation before one ability is turned off for a bot. */
export function turnOffWords(bot: string, ability: GoogleAbility, address: string) {
  return {
    title: `Turn off ${ABILITY_WORDS[ability].name} for ${bot}?`,
    body: `${bot} loses access to ${ABILITY_WORDS[ability].doing} on ${address}. ${ACCESS_WORDS.others}`,
  };
}

/** The confirmation before all of a bot's abilities on the account are turned off. */
export function removeWords(bot: string, abilities: readonly GoogleAbility[], address: string) {
  const names = joinNames(abilities.map((ability) => ABILITY_WORDS[ability].name));
  return {
    title: `Remove ${bot}'s access to ${address}?`,
    body: `${bot} loses ${names}. ${ACCESS_WORDS.others}`,
  };
}

/** The confirmation before the account is disconnected, naming every bot that loses access. */
export function disconnectWords(address: string, losing: readonly string[]) {
  return {
    title: `Disconnect ${address}?`,
    body:
      losing.length === 0
        ? "No bot has access to it now. If it's connected again, every bot starts with access off."
        : `${joinNames(losing)} ${losing.length === 1 ? "loses" : "lose"} access. If it's connected again, every bot starts with access off.`,
  };
}

/** An attempt's outcome, as its row says it. Ask is refused at use. */
export function outcomeWord(outcome: GoogleActivity["outcome"]): {
  word: string;
  tone: "ok" | "refused" | "failed" | "pending";
} {
  switch (outcome) {
    case "ok":
      return { word: "Allowed", tone: "ok" };
    case "blocked":
    case "denied":
    case "asked":
      return { word: "Refused", tone: "refused" };
    case "failed":
      return { word: "Failed", tone: "failed" };
    case "pending":
      return { word: "Trying", tone: "pending" };
  }
}

/** The start of the day `now` is in, on this device's clock. */
export function startOfDay(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** Today's attempts, newest first. */
export const todays = (activity: readonly GoogleActivity[], now: number): GoogleActivity[] =>
  activity.filter((each) => each.at >= startOfDay(now)).sort((a, b) => b.at - a.at || b.id - a.id);

/** The tab's name, with how many attempts today. */
export const todayTab = (count: number | null): string =>
  count === null ? ACCESS_WORDS.today : `${ACCESS_WORDS.today} · ${count}`;
