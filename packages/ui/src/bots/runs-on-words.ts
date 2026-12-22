// On the engine, what a bot runs on and the subscriptions it can run on: a bot's Runs on row, the
// sheet that moves it, and Settings › Subscriptions. A subscription is named by the plan a person
// pays for ("Your Claude plan"), and by its own name beside that ("Your Claude plan · Work"); the
// program it runs through goes in the grey line.

import type { BotBinding, GatewayAccount, ProviderLimit } from "@clawtrate/core";
import { clockTime, fullDate } from "../format.ts";
import {
  agentPlan,
  ENGINE_AGENT_NAMES,
  namedSubscription,
  PLAN_SERVICES,
  PROVIDER_ROW_WORDS as R,
  stateWord,
  uncheckedLine,
} from "./words.ts";

export const RUNS_ON_WORDS = {
  row: "Runs on",
  sheetTitle: (bot: string) => `${bot} runs on`,
  moves: (bot: string) =>
    `${bot} moves from its next task. A task that's running finishes where it started.`,
  section: "Subscriptions",
  name: "Name",
  plan: "Plan",
  botsOn: "Bots on it",
  remove: "Remove",
  removeAsk: "Remove…",
  removeTitle: (name: string) => `Remove ${name}?`,
  /** Asked before a subscription is removed: what it leaves on the machine its folder is on. */
  keepsFolders: (machine: string) =>
    `Clawtrate keeps folders that may contain your files. Sign-in data may stay on ${machine}.`,
  /**
   * Once a subscription's removal is confirmed, what became of its folder on the machine it was
   * removed from, one line an outcome; none says the person is signed out.
   */
  folderAfter: {
    deleted: (machine: string) =>
      `Subscription removed. Clawtrate deleted the empty folder on ${machine}. You may still be signed in.`,
    gone: (machine: string) =>
      `Subscription removed. Its folder on ${machine} was already gone. You may still be signed in.`,
    kept: (machine: string) =>
      `Subscription removed. Clawtrate kept the folder on ${machine} because it may contain your files. Sign-in data may still be there.`,
    given: (machine: string) =>
      `Subscription removed. Clawtrate left the folder you chose on ${machine} untouched. Sign-in data may still be there.`,
    unchecked: (machine: string) =>
      `Subscription removed. Clawtrate couldn't check the folder on ${machine}. You may still be signed in.`,
    unknown: (machine: string) =>
      `Subscription removed. Clawtrate couldn't confirm whether the folder on ${machine} was removed. You may still be signed in.`,
  },
  startsHere: "New bots start here",
  homeChanged: "Its folder has moved or changed.",
  /** "Your Claude plan · Personal is used up until 4:20 PM." */
  usedUp: (subscription: string, until: string) => `${subscription} is used up until ${until}.`,
  /** "Your Claude plan · Max is used up for now.": the agent gave no time it resets. */
  usedUpForNow: (subscription: string) => `${subscription} is used up for now.`,
  /** On the used-up card: that subscription's own page under Subscriptions. */
  viewInProviders: "View in Subscriptions",
  /** A subscription its own look found signed in, as its row's dot says. */
  signedIn: "Signed in",
  /** A usage-limited turn the used-up card doesn't take: the reason, which no account is named by. */
  turnUsageLimit: "This turn hit a usage limit.",
  /** "The reported reset time is 4:20 PM.": the time that turn reported, while still ahead. */
  reportedReset: (time: string) => `The reported reset time is ${time}.`,
  /** "Move to Your ChatGPT plan · Plus" */
  moveTo: (subscription: string) => `Move to ${subscription}`,
  /** "Otto now runs on Your ChatGPT plan · Plus." */
  nowRunsOn: (bot: string, subscription: string) => `${bot} now runs on ${subscription}.`,
  confirm: "Confirm",
  /** "Juniper moves to Your Claude plan · Personal.", "Juniper and Otto move to …" */
  movesTo: (bots: readonly string[], to: string) =>
    `${namesInLine(bots)} ${bots.length === 1 ? "moves" : "move"} to ${to}.`,
  done: "Done",
  noSubscriptions: "No subscriptions yet.",
  /** The row under the list that opens the page adding a named subscription. */
  add: "Add a subscription",
  /** That page's one filled button. */
  addButton: "Add",
  /** What its name box shows while it is empty. */
  namePlaceholder: "Work",
  /** The page's grey line: what comes after Add, and what it leaves alone. */
  addLine: "You sign in next. Your other subscriptions stay as they are.",
  /** Under the name, refused for one another of that plan has: "You already have a Claude plan …". */
  nameTaken: (plan: string, name: string) => `You already have a ${plan} called ${name}.`,
  nameEmpty: "Give it a name.",
  nameLong: (max: number) => `Up to ${max} characters.`,
} as const;

/** "Marlow, Otto"; past three, "Marlow, Otto, Pip and 2 more"; "None yet" for none. */
export function botNames(names: readonly string[]): string {
  if (names.length === 0) return "None yet";
  if (names.length <= 3) return names.join(", ");
  return `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
}

/** In a sentence: "Juniper and Otto", "Juniper, Otto and Pip", "Juniper, Otto, Pip and 2 more". */
export function namesInLine(names: readonly string[]): string {
  const shown = names.length <= 3 ? [...names] : [...names.slice(0, 3), `${names.length - 3} more`];
  return shown.length <= 1
    ? (shown[0] ?? "")
    : `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

/** The engine's refusal of a name in use, as it words it (`subscriptions/record.ts`). */
const ENGINE_NAME_IN_USE = "Another subscription of that agent has that name.";

/**
 * Why Add was refused. A name in use, whatever its case, is said with the plan and the name as the
 * list has it, from `listed`, the names of that plan's; any other refusal is the engine's own.
 */
export function addRefusedWords(
  said: string,
  plan: string,
  name: string,
  listed: readonly string[],
): string {
  if (!said.includes(ENGINE_NAME_IN_USE)) return said;
  const key = name.trim().toLowerCase();
  const same = listed.find((each) => each.trim().toLowerCase() === key);
  return same === undefined ? said : RUNS_ON_WORDS.nameTaken(plan, same);
}

/** Why a name can't be kept, in the app's own words; null for one that can. */
export function nameProblem(name: string, max: number | undefined): string | null {
  const kept = name.trim();
  if (kept === "") return RUNS_ON_WORDS.nameEmpty;
  if (max !== undefined && kept.length > max) return RUNS_ON_WORDS.nameLong(max);
  return null;
}

/** The plans' short names an agent reports, as a person reads them; any other is not shown. */
const PLAN_WORDS: Readonly<Record<string, string>> = {
  free: "Free",
  go: "Go",
  plus: "Plus",
  pro: "Pro",
  max: "Max",
  team: "Team",
  business: "Business",
  enterprise: "Enterprise",
  edu: "Edu",
};

/** The one an agent is signed in to on its own, which the engine keeps no row of. */
export const isAgentsOwn = (account: GatewayAccount): boolean =>
  account.id === `${account.provider}:${account.provider}`;

/** The plan's name ("Max"), when the agent reported one this app knows. */
export const planWord = (account: GatewayAccount): string | null =>
  account.plan !== undefined && Object.hasOwn(PLAN_WORDS, account.plan)
    ? PLAN_WORDS[account.plan]!
    : null;

/** Its own name: the one given it, or for the agent's own, its plan's; null when it has none. */
export const ownName = (account: GatewayAccount): string | null =>
  isAgentsOwn(account) ? planWord(account) : account.label;

/** What the agent's own is called beside another of its agent's, with no plan's name to go by. */
export const DEFAULT_NAME = "Default";

export const agentName = (account: GatewayAccount): string =>
  ENGINE_AGENT_NAMES[account.provider] ?? account.provider;

/** "Claude plan", "ChatGPT plan": what a person pays for, by the agent that runs on it. */
export const servicePlan = (agent: "claude" | "codex"): string => `${PLAN_SERVICES[agent]} plan`;

/** "Your Claude plan", "Your ChatGPT plan"; another agent's by its program's name ("OpenCode"). */
export const planName = (account: GatewayAccount): string => agentPlan(account.provider);

/**
 * A subscription's one name, everywhere it is shown: its plan's ("Your Claude plan"), and beside it
 * a named one's own ("Your Claude plan · Work"). The agent's own alone is its plan's name only;
 * beside another of its agent's, it adds its reported plan ("Your ChatGPT plan · Plus"), or
 * "Default" when it reported none, or when a named one has that name: never a guessed plan, and
 * never two alike. No-break spaces around the "·", so a sentence never breaks a name there.
 */
export function subscriptionName(
  account: GatewayAccount,
  accounts: readonly GatewayAccount[],
): string {
  const name = shortName(account, accounts);
  return name === null ? planName(account) : namedSubscription(account.provider, name);
}

/** The part of its name after its plan's ("Work", "Plus", "Default"); null when it has none. */
export function shortName(
  account: GatewayAccount,
  accounts: readonly GatewayAccount[],
): string | null {
  const own = ownName(account);
  if (!isAgentsOwn(account)) return own;
  const alone = !accounts.some(
    (each) => each.provider === account.provider && each.id !== account.id,
  );
  if (alone) return null;
  const taken =
    own !== null &&
    accounts.some(
      // As the engine tells names apart: trimmed, whatever their case.
      (each) =>
        each.provider === account.provider &&
        !isAgentsOwn(each) &&
        each.label?.trim().toLowerCase() === own.toLowerCase(),
    );
  return own === null || taken ? DEFAULT_NAME : own;
}

/** The agent's own signed out: its bots wait. Only the agent's own is looked at by itself. */
export const signedOut = (account: GatewayAccount): boolean =>
  isAgentsOwn(account) && account.status === "missing";

/** "Signed out. Its bot waits." */
export function signedOutLine(bots: number): string {
  if (bots === 0) return "Signed out.";
  return bots === 1 ? "Signed out. Its bot waits." : "Signed out. Its bots wait.";
}

/** A row's spoken name: its parts, then "Open.", with no second full stop. */
export function openLabel(parts: ReadonlyArray<string | null | undefined>): string {
  const said = parts.filter(Boolean).join(", ");
  return `${said}${said.endsWith(".") ? "" : "."} Open.`;
}

/** "3 bots", "No bots yet". */
export const botsWord = (count: number): string =>
  count === 0 ? "No bots yet" : count === 1 ? "1 bot" : `${count} bots`;

/**
 * Whether `account` is said to be where new bots start: only when it is, and its agent has another
 * subscription new bots could start on instead.
 */
export const startsHereSaid = (
  account: GatewayAccount,
  accounts: readonly GatewayAccount[],
): boolean =>
  account.startsHere === true &&
  accounts.some((each) => each.provider === account.provider && each.id !== account.id);

/**
 * Where `account`'s bots move when it is removed: the one its agent's new bots start on, or, when
 * that is this one, its agent's own, where new bots start once it is gone.
 */
export function movesTo(
  account: GatewayAccount,
  accounts: readonly GatewayAccount[],
): GatewayAccount | undefined {
  const starts = accounts.find((each) => each.provider === account.provider && each.startsHere);
  if (starts !== undefined && starts.id !== account.id) return starts;
  return accounts.find((each) => each.provider === account.provider && isAgentsOwn(each));
}

/**
 * The subscription a run ran on, as the record kept it when the run began: never the bot's
 * current one. Undefined when the run doesn't name one, or that one is gone.
 */
export const ranOn = (
  run: { error: { subscription?: string } | null },
  accounts: readonly GatewayAccount[],
): GatewayAccount | undefined => {
  const named = run.error?.subscription;
  return named === undefined ? undefined : accounts.find((each) => each.subscription === named);
};

/**
 * A run its subscription's usage limit stopped, as the record says: the subscription the run ran
 * on, while it is still used up, until the time the run's failure gives (none given, for now);
 * still found after the bot moves off it. Null for any other run, one that names no subscription,
 * or once that reset, or the subscription's own mark's, is at or before `now`.
 */
export function usedUpOf(
  run: { error: { kind: string | null; resetsAt?: number; subscription?: string } | null },
  accounts: readonly GatewayAccount[],
  now: number,
): { account: GatewayAccount; until: number | null } | null {
  if (run.error?.kind !== "usage-limit") return null;
  const account = ranOn(run, accounts);
  if (account?.out === undefined) return null;
  // Its mark's own reset passed, though the record held here hasn't been read since: not used up.
  if (account.out.until !== null && account.out.until <= now) return null;
  const until = run.error.resetsAt ?? null;
  if (until !== null && until <= now) return null;
  return { account, until };
}

/**
 * Another subscription of `account`'s agent a bot can carry on with: not used up (out with no reset
 * time, or one still after `now`), signed out or with a moved folder; the one new bots start on
 * first. An added one is signed out when its own look confirms it, or found its program missing.
 * Undefined when there is none.
 */
export function carryOnWith(
  account: GatewayAccount,
  accounts: readonly GatewayAccount[],
  now: number,
): GatewayAccount | undefined {
  const usedUp = (each: GatewayAccount) =>
    each.out !== undefined && (each.out.until === null || each.out.until > now);
  const ownOut = (each: GatewayAccount) =>
    each.ownSignIn === "not-found" ||
    (each.ownSignIn === "not-signed-in" && each.ownSignedOutBecause !== "unreachable");
  const others = (
    subscriptionGroups(accounts).find((group) => group.agent === account.provider)?.accounts ?? []
  ).filter(
    (each) =>
      each.id !== account.id &&
      !usedUp(each) &&
      !signedOut(each) &&
      !ownOut(each) &&
      !each.homeChanged,
  );
  return others.find((each) => each.startsHere) ?? others[0];
}

/** The bots the bindings put on `account`. */
export const botsOn = (account: GatewayAccount, bindings: readonly BotBinding[]): string[] =>
  bindings.filter((each) => each.account === account.id).map((each) => each.botId);

/**
 * The limit with the least left, from the subscription's own limits; null with none read. A window
 * whose reset has passed is left out: what it says was used is no longer so.
 */
export function tightest(
  account: GatewayAccount,
  limits: readonly ProviderLimit[] | undefined,
  now: number,
): { left: number; resetAt: number | null } | null {
  const windows = (limits?.find((each) => each.account === account.id)?.windows ?? []).filter(
    (window) => window.resetAt === null || window.resetAt > now,
  );
  if (windows.length === 0) return null;
  const most = windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  return {
    left: Math.max(0, Math.min(100, Math.round(100 - most.usedPercent))),
    resetAt: most.resetAt,
  };
}

/** Amber at 20% left or less. */
export const LOW_LEFT = 20;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** "resets in 2 h 14 min", "resets in 38 min", "resets Thursday"; null once it has passed. */
export function resetWords(resetAt: number, now: number): string | null {
  const ms = resetAt - now;
  if (ms <= 0) return null;
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `resets in ${minutes} min`;
  if (ms < DAY) {
    const hours = Math.floor(minutes / 60);
    return `resets in ${hours} h ${String(minutes % 60).padStart(2, "0")} min`;
  }
  const at = new Date(resetAt);
  const day =
    ms < 7 * DAY
      ? at.toLocaleDateString("en-US", { weekday: "long" })
      : at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `resets ${day}`;
}

/** "62% left, resets in 2 h 14 min", and whether it is low; null with no limit read. */
export function limitLine(
  account: GatewayAccount,
  limits: readonly ProviderLimit[] | undefined,
  now: number,
): { text: string; low: boolean } | null {
  const found = tightest(account, limits, now);
  if (found === null) return null;
  const reset = found.resetAt === null ? null : resetWords(found.resetAt, now);
  return {
    text: `${found.left}% left${reset === null ? "" : `, ${reset}`}`,
    low: found.left <= LOW_LEFT,
  };
}

/**
 * The subscriptions a bot can run on, by agent in the order they come: every one but an agent's
 * own whose program is not on the computer, which is nothing a person has.
 */
export function subscriptionGroups(
  accounts: readonly GatewayAccount[],
): Array<{ agent: string; accounts: GatewayAccount[] }> {
  const groups: Array<{ agent: string; accounts: GatewayAccount[] }> = [];
  for (const account of accounts) {
    if (isAgentsOwn(account) && account.status === "not-found") continue;
    const group = groups.find((each) => each.agent === account.provider);
    if (group) group.accounts.push(account);
    else groups.push({ agent: account.provider, accounts: [account] });
  }
  return groups;
}

/** "4:20 PM" today; another day's with its date. */
export const untilWords = (until: number, now: number): string =>
  new Date(until).toDateString() === new Date(now).toDateString()
    ? clockTime(until)
    : fullDate(until);

/**
 * A subscription's own used-up mark, from the engine's record of it: until its reset, or for now
 * when its agent gave no time; null once that time has come.
 */
export function usedUpLine(account: GatewayAccount, now: number): string | null {
  const out = account.out;
  if (out === undefined) return null;
  if (out.until === null) return R.usedUpForNow;
  return out.until > now ? R.usedUpUntil(untilWords(out.until, now)) : null;
}

/**
 * What a subscription's row says under its name, whether in amber, and its sign-in as the row's
 * hook gives it. An agent's own row reads its agent's state, as ever. An added one reads only its
 * own evidence, looks of its own folder, never its agent's. From an engine that doesn't say, it
 * makes no sign-in claim, and only a program found missing from the computer is said. A moved or
 * changed folder is said first; then an added one never signed in, in grey until a bot is on it;
 * then its confirmed sign-out, unreachable sign-in or missing program; then a used-up mark; then an
 * added one's unknown or unchecked sign-in; else its plan (unless that is its name among
 * `siblings`), its bots and whether new bots start here.
 */
export function providerRowState(
  account: GatewayAccount,
  siblings: readonly GatewayAccount[],
  bots: number,
  computer: string,
  now: number,
): { line: string; warn: boolean; signIn: string | undefined } {
  const plain = (line: string) => ({ line, warn: false });
  const warn = (line: string) => ({ line, warn: true });
  const usedUp = usedUpLine(account, now);
  const normal = () =>
    plain(
      // The program it runs through, its plan unless that is already its name, then its bots.
      [
        agentName(account),
        planWord(account) !== shortName(account, siblings) ? planWord(account) : null,
        botsWord(bots),
        startsHereSaid(account, siblings) ? RUNS_ON_WORDS.startsHere : null,
      ]
        .filter(Boolean)
        .join(" · "),
    );
  if (isAgentsOwn(account)) {
    const signIn = account.status ?? undefined;
    // Its agent's program couldn't be looked at: nothing is known of it but that, with Check again.
    const said =
      account.status === "unchecked"
        ? warn(uncheckedLine(account))
        : account.status === "not-found"
          ? warn(stateWord(account, 0, computer).word)
          : account.homeChanged
            ? warn(RUNS_ON_WORDS.homeChanged)
            : signedOut(account)
              ? warn(signedOutLine(bots))
              : usedUp !== null
                ? warn(usedUp)
                : normal();
    return { ...said, signIn };
  }
  const own = account.ownSignIn;
  const signIn =
    own === "not-signed-in" && account.ownSignedOutBecause === "unreachable" ? "unreachable" : own;
  const said = account.homeChanged
    ? warn(RUNS_ON_WORDS.homeChanged)
    : signIn === "unreachable"
      ? warn(R.unreachable)
      : account.neverSignedIn && (own === "not-signed-in" || own === "unchecked")
        ? bots > 0
          ? warn(`${R.notSignedInYet} · ${botsWord(bots)}`)
          : plain(`${R.notSignedInYet}.`)
        : own === "not-signed-in"
          ? warn(bots > 0 ? `${R.signedOut} · ${botsWord(bots)}` : R.signedOut)
          : own === "not-found" || (own === undefined && account.status === "not-found")
            ? warn(`Not on ${computer}`)
            : usedUp !== null
              ? warn(usedUp)
              : own === "unknown"
                ? plain(R.unknown)
                : own === "unchecked"
                  ? plain(R.notCheckedYet)
                  : normal();
  return { ...said, signIn };
}

/**
 * A row's sign-in, as the dot beside it says it: only one its look found signed in. A sign-out is
 * the row's amber line, which says what it holds up; anything else says nothing here.
 */
export const signedInDot = (signIn: string | undefined): boolean =>
  signIn === "ok" || signIn === "ready";
