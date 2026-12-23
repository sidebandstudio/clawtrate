// The words of Settings › Connections' "Set up a task", and what each of its jobs needs: which
// accounts it can be set up on, and what a bot is still missing there. Read from what the engine
// recorded, and nothing here ever turns sending on or off.
import type { Bot, GoogleAbility, GoogleAccount, GoogleGroup, GoogleOffer } from "@clawtrate/core";
import { GROUP_OF, groupToAdd } from "./connect-words.ts";
import {
  ABILITY_WORDS,
  ACCESS_WORDS,
  accountNeeds,
  accountState,
  allowedFor,
  listed,
  renewFor,
} from "./words.ts";

/** A starting point: a job a bot can be given just the access for. */
export type Job = "draft" | "calendar";

export const JOBS: Record<Job, { name: string; line: string; needs: readonly GoogleAbility[] }> = {
  draft: {
    name: "Prepare email drafts",
    line: "Read Gmail and save drafts. Sending stays as it is.",
    needs: ["read", "draft"],
  },
  calendar: {
    name: "Check availability",
    line: "Read calendar events and times.",
    needs: ["calendar-read"],
  },
};

export const TASK_WORDS = {
  start: "Get started",
  title: "Set up a task",
  titleLine: "Choose a job and review the access it needs.",
  pick: "Pick a starting point. You'll see each change before it takes effect.",
  account: "Account",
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
} as const;

/**
 * The job can be set up on the account: each access it needs is held by its sign-in or can be
 * added, and is one this build offers, where the engine says which it does.
 */
export const fits = (account: GoogleAccount, job: Job, offer: GoogleOffer | undefined): boolean =>
  accountState(account, offer) === null &&
  JOBS[job].needs.every(
    (ability) =>
      (offer === undefined || offer.groups.includes(GROUP_OF[ability])) &&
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
): Missing[] {
  const allowed = allowedFor(account, bot.id);
  const before = renewFor(account, bot.id);
  return JOBS[job].needs.flatMap((ability): Missing[] => {
    if (!account.offered.includes(ability)) {
      const add = groupToAdd(account, ability, offer);
      return [{ ability, line: ACCESS_WORDS.notHeld, renew: false, add }];
    }
    if (allowed.includes(ability)) return [];
    const renew = before.includes(ability);
    const line = renew ? ACCESS_WORDS.renew(bot.name) : ABILITY_WORDS[ability].line;
    return [{ ability, line, renew, add: null }];
  });
}

/** The list in short: any difference is one the owner hasn't seen. */
export const shortOf = (missing: readonly Missing[]) =>
  missing.map(({ ability, renew, add, line }) => `${ability} ${renew} ${add} ${line}`).join("\n");
