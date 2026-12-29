// The words of Settings › Connections' "Set up a task", and what each of its jobs needs: which
// accounts it can be set up on, and what a bot is still missing there. Read from what the engine
// recorded, and nothing here ever turns sending on or off.
import type { Bot, GoogleAbility, GoogleAccount, GoogleGroup, GoogleOffer } from "@clawtrate/core";
import { GROUP_OF, groupToAdd } from "./connect-words.ts";
import {
  ABILITY_WORDS,
  abilityLine,
  ACCESS_WORDS,
  accountNeeds,
  accountState,
  allowedFor,
  listed,
  renewFor,
  renewLine,
} from "./words.ts";

/** A starting point: a job a bot can be given just the access for. */
export type Job = "draft" | "calendar";

export const JOBS: Record<Job, { name: string; line: string; needs: readonly GoogleAbility[] }> = {
  draft: {
    name: "Prepare email drafts",
    line: "Save drafts in Gmail. Sending stays as it is.",
    needs: ["draft"],
  },
  calendar: {
    name: "Check availability",
    line: "Read calendar events and times.",
    needs: ["calendar-read"],
  },
};

/**
 * What the job needs. Drafts need no reading: `reads` is the owner's own choice to give that too, so
 * the bot can answer a message.
 */
const needsOf = (job: Job, reads: boolean): readonly GoogleAbility[] =>
  job === "draft" && reads ? ["read", ...JOBS.draft.needs] : JOBS[job].needs;

export const TASK_WORDS = {
  start: "Get started",
  title: "Set up a task",
  titleLine: "Choose a job and review the access it needs.",
  other: "Looking for another app?",
  otherLine: "Find a way to work with an app you haven't connected.",
  // Left open, for the person to finish: nothing is sent.
  otherAsk: "I want you to work with an app that isn't connected here. The app is ",
  pick: "Pick a starting point. You'll see each change before it takes effect.",
  account: "Account",
  readsLine: "Optional, so it can answer a message.",
  alreadyOn: "Already on",
  adds: "This only adds missing permissions. You can review and adjust them individually.",
  back: "Back",
  review: "Review access",
  sending: "Sending permissions won't change.",
  allow: "Allow access",
  allOn: (bot: string) => `Everything ${bot} needs is already on.`,
  view: "View settings",
  updated: (bot: string) => `Access updated for ${bot}.`,
  changed: "This access changed while you were looking. Review it again.",
  chooseAgain: "That bot or account can't be used now. Choose again.",
  on: (names: readonly string[], bot: string) =>
    `${listed(names)} ${names.length === 1 ? "is" : "are"} on for ${bot}.`,
  partly: (on: readonly string[], off: readonly string[], bot: string) =>
    `${listed(on)} ${on.length === 1 ? "is" : "are"} on for ${bot}, but ${listed(off)} ${off.length === 1 ? "isn't" : "aren't"}. The bot or the account changed just now. Check it, then allow access again.`,
  signInFirst: (bot: string, address: string) =>
    `Access isn't on for ${bot}. Sign in to ${address} again, then allow access.`,
} as const;

/**
 * The job can be set up on the account: each access it needs is one the engine offers to turn on
 * here, and is held by the account's sign-in or can be added. An engine that offers nothing here,
 * as to an owner who isn't on its own computer, refuses every Allow.
 */
export const fits = (
  account: GoogleAccount,
  job: Job,
  offer: GoogleOffer | undefined,
  reads = false,
): boolean =>
  accountState(account, offer) === null &&
  needsOf(job, reads).every(
    (ability) =>
      offer?.groups.includes(GROUP_OF[ability]) === true &&
      (account.offered.includes(ability) || groupToAdd(account, ability, offer) !== null),
  );

/** The jobs some account can be used for now: only these are listed. */
export const jobsFor = (
  accounts: readonly GoogleAccount[],
  offer: GoogleOffer | undefined,
): Job[] =>
  (Object.keys(JOBS) as Job[]).filter((job) => accounts.some((each) => fits(each, job, offer)));

/**
 * The accounts to choose from for a job: each it can be set up on, and each that can't be used at
 * all until the owner sees to it, with what it needs.
 */
export const choicesFor = (
  accounts: readonly GoogleAccount[],
  job: Job,
  offer: GoogleOffer | undefined,
): { account: GoogleAccount; needs: string | null }[] =>
  accounts.flatMap((account) => {
    const needs = accountNeeds(account, offer)?.word ?? null;
    return needs !== null || fits(account, job, offer) ? [{ account, needs }] : [];
  });

/** Settings' row that opens Connections on giving a bot the calendar, and the bot of such a row. */
const CALENDAR_ROW = "calendar-for:";
export const calendarRow = (botId: string) => CALENDAR_ROW + botId;
export const calendarRowBot = (row: string | null): string | null =>
  row?.startsWith(CALENDAR_ROW) ? row.slice(CALENDAR_ROW.length) : null;

/** An access the job needs and the bot doesn't have: turned on here, or first `add`ed at Google. */
export interface Missing {
  ability: GoogleAbility;
  line: string;
  /** It was allowed before the bot's setup changed. */
  renew: boolean;
  add: GoogleGroup | null;
}

/** What the bot is missing on the account for the job, in Settings' order and words. */
export function missingFor(
  account: GoogleAccount,
  bot: Pick<Bot, "id" | "name">,
  job: Job,
  offer: GoogleOffer | undefined,
  reads = false,
): Missing[] {
  const allowed = allowedFor(account, bot.id);
  const before = renewFor(account, bot.id);
  return needsOf(job, reads).flatMap((ability): Missing[] => {
    if (!account.offered.includes(ability)) {
      const add = groupToAdd(account, ability, offer);
      return [{ ability, line: ACCESS_WORDS.notHeld, renew: false, add }];
    }
    if (allowed.includes(ability)) return [];
    const renew = before.includes(ability);
    const line = renew ? renewLine(account, bot, ability) : abilityLine(account, ability);
    return [{ ability, line, renew, add: null }];
  });
}

/** The list in short: any difference is one the owner hasn't seen. */
export const shortOf = (missing: readonly Missing[]) =>
  missing.map(({ ability, renew, add, line }) => `${ability} ${renew} ${add} ${line}`).join("\n");

/** The list as it is now has a row the one before, `was`, didn't: both in short. */
export const rowAdded = (was: string, now: string): boolean => {
  const before = was.split("\n");
  return now !== "" && now.split("\n").some((row) => !before.includes(row));
};

/** An Allow that didn't all go through: where, what it asked for, and why it ended. */
export interface TaskFailed {
  accountId: string;
  botId: string;
  asked: readonly GoogleAbility[];
  text: string;
}

/** The engine's refusal of an Allow made on a bot or account that has changed since. */
const MOVED_ON = "The bot or account has changed.";

/**
 * What is on of what it asked for, as recorded now, and then why it ended and what to do. An
 * account that needs to sign in again took every bot's access with it.
 */
export function failedWords(
  { asked, text }: Pick<TaskFailed, "asked" | "text">,
  account: GoogleAccount | undefined,
  bot: Pick<Bot, "id" | "name"> | undefined,
): string {
  if (!account || !bot) return text;
  if (account.state === "needs-reconnect") return TASK_WORDS.signInFirst(bot.name, account.address);
  const allowed = allowedFor(account, bot.id);
  const names = (on: boolean) =>
    asked
      .filter((ability) => allowed.includes(ability) === on)
      .map((ability) => ABILITY_WORDS[ability].name);
  const [on, off] = [names(true), names(false)];
  if (on.length === 0) return text;
  return off.length > 0 && text.includes(MOVED_ON)
    ? TASK_WORDS.partly(on, off, bot.name)
    : `${TASK_WORDS.on(on, bot.name)} ${text}`;
}
