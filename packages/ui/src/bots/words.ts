// The words the account screens use (docs/design/bots.md, sections 4 to 11),
// from the engine's state. Pure functions; nothing here reads the gateway.

import { asksAboutCommands, asksNotYetLine } from "@clawtrate/engine/ask-words";
import { PLAN_SERVICES } from "@clawtrate/engine/subscription-name";
import {
  accountWord,
  CLOCK_HOURS,
  DEFAULT_MODEL,
  labelKey,
  normalizeLabel,
  providerName,
  retainedOrder,
  withModelsOf,
  modelsThere,
  type WorkMachine,
  type AccountsState,
  type Bot,
  type BotBinding,
  type CatalogModel,
  type GatewayAccount,
  type SignInFlow,
  type SignInResult,
  type SignInState,
  type Task,
} from "@clawtrate/core";
import { FIRST_RUN_WORDS } from "../setup/first-run-words.ts";

export { providerName };

export const FIRST_BOT_NAME = "Juniper";

export const ASK_FIRST_LABEL = "Ask before changes";

/** New bot's and first setup's choice of whether the bot asks before changes. */
export const ASK_FIRST_CHOICES = [
  { id: "ask", name: "Ask me first" },
  { id: "full", name: "Let it work without asking" },
] as const;

/**
 * What a new bot, and one brought over, starts on until the person chooses. New bot always sends it,
 * never leaving it to the engine.
 */
export const NEW_BOT_ASKS = "full";

/**
 * Under "Let it work without asking", while it is chosen. `computer`: the one the bot runs on, as
 * inside a sentence. Where that isn't known by name, "this computer" could be read as the one in
 * front of the person, so none is named. `names`: the bots it is said of, beside others.
 */
export const worksFreeLine = (
  computer: string | undefined,
  names: readonly string[] = [],
): string =>
  `${names.length > 1 ? "The new bots" : (names[0] ?? "It")} can change or delete files and run commands on ${
    computer && computer !== "this computer"
      ? computer
      : `the computer ${names.length > 1 ? "these bots run" : "this bot runs"} on`
  } without checking with you.`;

/** First setup keeps the chosen permission in sight over Create. */
export const FIRST_PERMISSION = {
  full: "This bot can change or delete files and run commands without asking.",
  ask: "This bot asks before it changes files or runs commands.",
} as const;

/**
 * What a bot on `agent` asks about while Ask before changes is on. `isNew`: it isn't made yet. With
 * no agent given, only what every agent asks about.
 */
export const askFirstLine = (name: string, agent?: string | null, isNew = false): string =>
  `${name} asks${isNew ? " you" : ""} before it changes anything or ${asksAboutCommands(agent ?? "", isNew || !agent)}.`;
/** After it, where the bot's apps are and it changes their entries with no card. */
export const APPS_UNASKED =
  "It can change entries in its apps without asking. In a saved app, you can undo that under What changed.";
/** The same line with the switch off. */
export const neverAsksLine = (name: string): string =>
  `${name} can change or delete files and run commands without checking with you.`;
/** And for a bot that has a rule to ask. */
export const ruleAsksLine = (name: string): string =>
  `${neverAsksLine(name)} A rule can still make it ask.`;

/** After what the switch does: a run goes on as it began. */
export const ASK_FIRST_NEXT_RUN = "A change here applies from the next run.";
/** And while the bot is `inARun`. */
export const ASK_FIRST_STOP = "To end a run, open its chat and press Stop.";
/** A run of one of `tasks` goes on, or waits for the person. */
export const inARun = (tasks: readonly Task[]): boolean =>
  tasks.some(
    (task) =>
      task.status === "running" ||
      (task.status === "waiting" && (task.asking?.live || task.liveHiddenQuestion)),
  );

/** Under a skill in a bot's folder that the bot works without while it asks first. */
export const unusedLine = (bot: string) => `Not used while ${bot} asks first.`;

/**
 * An account's name. Labels reach admin connections only; below admin an
 * account is its provider and its id on the gateway, which is what tells two
 * accounts of one provider apart there (section 6). On admin an account
 * without a label, or with one it shares, is named by its id as well.
 */
export function accountName(
  account: GatewayAccount,
  accounts: Pick<AccountsState, "labels" | "accounts">,
): string {
  // An account the engine names in its own words goes by them everywhere.
  if (account.title !== undefined) return account.title;
  const provider = providerName(account.provider);
  const { label, id } = accountParts(account, accounts);
  return `${provider}${label ? ` · ${label}` : ""}${id ? ` ${id}` : ""}`;
}

/**
 * An account's name inside a sentence. The engine's own title for a plan starts lower-case there,
 * "finishes on your ChatGPT plan"; a name the person gave keeps its own.
 */
export function accountInSentence(
  account: GatewayAccount,
  accounts: Pick<AccountsState, "labels" | "accounts">,
): string {
  const name = accountName(account, accounts);
  const plan = account.title !== undefined && account.title !== account.label;
  return plan ? name.charAt(0).toLowerCase() + name.slice(1) : name;
}

/**
 * What names an account after its provider: its label, and its id on the
 * gateway whenever the label alone does not tell it apart. No two accounts of
 * a provider ever read the same: below admin there are no labels; an account
 * with none shows its id; and one whose label another account of the provider
 * shares, as a person reads it (`labelKey`), shows its id too. The id is the
 * title's second line and never what gives way.
 */
export function accountParts(
  account: GatewayAccount,
  accounts: Pick<AccountsState, "labels" | "accounts">,
): { label: string | null; id: string | null } {
  const label = accounts.labels && account.label ? normalizeLabel(account.label) : null;
  if (!label) return { label: null, id: account.id };
  // Compared as a person reads them: trimmed, white space as one, without case.
  const shared = accounts.accounts.some(
    (other) =>
      other.id !== account.id &&
      other.provider === account.provider &&
      other.label !== null &&
      labelKey(other.label) === labelKey(label),
  );
  return { label, id: shared ? account.id : null };
}

export function kindWord(account: GatewayAccount): string {
  return account.kind === "subscription"
    ? "Subscription"
    : account.kind === "key"
      ? "API key"
      : "Added on the gateway";
}

/** How an account was made, for its page (section 7). */
export function howMade(account: GatewayAccount): string {
  return account.kind === "subscription"
    ? "A sign-in Clawtrate started"
    : account.kind === "key"
      ? account.made === "typed"
        ? "An API key, entered in Clawtrate"
        : account.made === "sign-in"
          ? "A sign-in that saves a key"
          : // Where the key was entered isn't known: nothing is claimed of it.
            "An API key"
      : "Added on the gateway";
}

const DAY = 86_400_000;
const CONNECTED = "Connected";

/** A subscription row's own words on Providers. */
export const PROVIDER_ROW_WORDS = {
  /** A named one no look of its own folder has finished on yet: nothing is known either way. */
  notCheckedYet: "Not checked yet",
  /** A named one's own folder is confirmed signed out: "Signed out", or "Signed out · 1 bot". */
  signedOut: "Signed out",
  /** One added in Clawtrate and never signed in: this alone, or with its bots, "· 1 bot". */
  notSignedInYet: "Not signed in yet",
  /** A named one's own program couldn't be reached, so its sign-out isn't confirmed. */
  unreachable: "Clawtrate can’t reach this sign-in.",
  /** A named one's own look finished, and nothing it gave says whether it is signed in. */
  unknown: "Sign-in status unknown",
  /** "Used up until 4:20 PM": its usage limit's reset, while still ahead. */
  usedUpUntil: (time: string) => `Used up until ${time}`,
  /** Its agent gave no time the limit resets. */
  usedUpForNow: "Used up for now",
};

/**
 * The state word for an account, as the gateway's status gives it (section
 * 4): nothing for `ok` and `static`; "Needs sign-in" for `missing`; an expiry
 * only for a kind the gateway cannot renew by itself (a `token`). A sign-in
 * that still works has no tone, its expiry plain words: amber only once it has
 * run out. On the engine (`computer`, the one its bots run on), an agent that
 * couldn't be checked says so, and one whose program isn't there says where.
 */
export function stateWord(
  account: GatewayAccount,
  now: number,
  computer?: string,
): { tone: "warn" | "danger" | null; word: string } {
  if (computer !== undefined && account.status === "unchecked")
    return { tone: "warn", word: uncheckedLine(account) };
  if (computer !== undefined && account.status === "not-found")
    return { tone: "warn", word: notThere(account, computer) };
  if (account.status === "missing" || account.status === "not-found")
    return { tone: "warn", word: "Needs sign-in" };
  if (account.type === "token" && account.status === "expired")
    return { tone: "danger", word: "Expired" };
  if (account.type === "token" && account.status === "expiring") {
    const days = account.expiresAt
      ? Math.max(1, Math.round((account.expiresAt - now) / DAY))
      : null;
    return {
      tone: null,
      word: days ? `Expires in ${days} day${days === 1 ? "" : "s"}` : "Expires soon",
    };
  }
  return { tone: null, word: CONNECTED };
}

/**
 * On the engine, an account whose agent's program couldn't be looked at: nothing is known of it,
 * so nothing is offered but to look again. One that is there and doesn't start says that.
 */
export function uncheckedLine(account: GatewayAccount): string {
  const agent = uncheckedAgent(account);
  return account.doesntStart ? FIRST_RUN_WORDS.doesntStart(agent) : `Couldn't check ${agent}.`;
}

/** The agent an engine's account runs through, as a person reads it. */
export const uncheckedAgent = (account: GatewayAccount): string =>
  ENGINE_AGENT_NAMES[account.provider] ?? providerName(account.provider);

/** On the engine, an account whose agent's program wasn't found on `computer`, or can't be started. */
export const notThere = (account: GatewayAccount, computer: string): string =>
  `${account.launcherRefused ? "Can't start" : "Not"} on ${computer}`;

/** On the engine, whether `agent` is there and can't be started: kept through a look, as its row isn't. */
export const cantStart = (accounts: readonly GatewayAccount[], agent: string): boolean =>
  accounts.some(
    (each) => each.provider === agent && each.status === "not-found" && each.launcherRefused,
  );

/** An agent with nothing but free models of its own, which nobody chose yet. */
export const NOT_SET_UP = "Not set up";

/**
 * Whether it has to be signed in first. An added subscription's `status` is its agent's: one whose
 * own last look found it signed in answers while its agent's own is signed out.
 */
const needsSignIn = ({ status, ownSignIn }: GatewayAccount): boolean =>
  status === "missing" && ownSignIn !== "ready";

/** On the engine, no look at its agent's program has ended yet: nothing is known of it. */
export const stillLooking = (account: GatewayAccount): boolean => account.status === null;

/**
 * On the engine, why a new bot can't start on an account: it is still being looked at, or its
 * agent's program isn't on `computer`
 * (the one its bots run on), is too old or not tried yet there, isn't signed in, couldn't be
 * checked, or has only free models that nobody chose yet. Null for one it can.
 */
export function engineState(account: GatewayAccount, computer: string): string | null {
  if (stillLooking(account)) return "Checking…";
  if (account.status === "unchecked") return uncheckedLine(account);
  if (account.status === "not-found") return notThere(account, computer);
  if (account.programNeeds === "runs") return "Needs an update";
  if (account.programUntried !== undefined)
    return `Version ${account.programUntried} doesn't work yet`;
  if (needsSignIn(account)) return "Not signed in";
  if (account.freeModels === "offered") return NOT_SET_UP;
  return null;
}

/**
 * What an added subscription's own last look has against a new bot on it, whatever its agent's own
 * sign-in is; null for nothing, and for an agent's own.
 */
function ownProblem({
  ownSignIn: own,
  ownSignedOutBecause: because,
  neverSignedIn,
}: GatewayAccount) {
  if (own === "not-found") return "not-found";
  if (own === "not-signed-in") return because === "unreachable" ? "unreachable" : "signed-out";
  if (own === "unchecked") return neverSignedIn ? "signed-out" : "unchecked";
  return null;
}

/**
 * An account as its agent's program alone has it. Where the engine keeps an added subscription's own
 * sign-in, its agent's says nothing of it: `ownProblem` has what is known.
 */
const programOnly = (account: GatewayAccount): GatewayAccount =>
  account.ownSignIn === undefined ? account : { ...account, ownSignIn: "ready" };

/**
 * Why New bot can't make a bot on it now: its agent's program, then its sign-in, an added
 * subscription's its own. One not looked at yet waits for its look: it may be signed out.
 */
export function newBotState(account: GatewayAccount, computer: string): string | null {
  const why = engineState(programOnly(account), computer);
  if (why !== null) return why;
  const own = ownProblem(account);
  if (own === "not-found") return `Not on ${computer}`;
  if (own === "signed-out") return "Not signed in";
  if (own === "unreachable") return PROVIDER_ROW_WORDS.unreachable;
  return own === "unchecked" ? PROVIDER_ROW_WORDS.notCheckedYet : null;
}

/** Only its own look, still to come, holds New bot up: nothing is known against it. */
export const awaitsLook = (account: GatewayAccount | undefined, computer: string): boolean =>
  account !== undefined &&
  ownProblem(account) === "unchecked" &&
  engineState(programOnly(account), computer) === null;

/** Whether New bot can make a bot on it, or may once its own look has ended. */
export const mayAnswer = (account: GatewayAccount, computer: string): boolean =>
  newBotState(account, computer) === null || awaitsLook(account, computer);

/**
 * The accounts a new bot is made from: ready once one of them can run it, while the first look at
 * another agent still runs, which can take 20 seconds (#8492). That one says so, and can't be chosen.
 */
export const accountsForNewBot = (accounts: AccountsState, computer: string): AccountsState =>
  accounts.status === "loading" &&
  accounts.accounts.some(stillLooking) &&
  accounts.accounts.some((each) => newBotState(each, computer) === null)
    ? { ...accounts, status: "ready", modelsStatus: "ready" }
    : accounts;

/** The engine's agents, as a person reads them: the engine client's `AGENT_NAMES`. */
export const ENGINE_AGENT_NAMES: Readonly<Record<string, string>> = {
  codex: "Codex",
  claude: "Claude Code",
  opencode: "OpenCode",
  kiro: "Kiro",
  copilot: "GitHub Copilot",
};

export { PLAN_SERVICES };

/**
 * On the engine, the line under Create while it is off for want of an account that can answer:
 * nothing chosen (`chosen` null), or the account chosen can't answer. Null otherwise. `named`: what
 * that account is called, where its own sign-in is the reason; else its agent.
 */
export function engineCreateLine(
  chosen: GatewayAccount | null,
  anyReady: boolean,
  computer: string,
  named?: string,
): string | null {
  if (chosen === null)
    return anyReady ? "Choose what this bot runs on." : `No agent is ready on ${computer} yet.`;
  const agent = ENGINE_AGENT_NAMES[chosen.provider] ?? providerName(chosen.provider);
  if (stillLooking(chosen))
    return `${named ?? agent} is still being checked, so it can't run this bot yet.`;
  if (chosen.programNeeds === "runs")
    return `${agent} on ${computer} needs an update, so it can't run this bot.`;
  if (chosen.programUntried !== undefined && chosen.status !== "not-found")
    return `${agent} ${chosen.programUntried} can't run this bot yet.`;
  const signedOut = `${named ?? agent} isn't signed in on ${computer}, so it can't run this bot.`;
  if (needsSignIn(programOnly(chosen))) return signedOut;
  const own = ownProblem(chosen);
  if (chosen.status === "not-found" || own === "not-found")
    return chosen.launcherRefused
      ? `Clawtrate can't start ${agent} on ${computer}, so it can't run this bot.`
      : `${agent} isn't on ${computer}, so it can't run this bot.`;
  if (chosen.status === "unchecked")
    return chosen.doesntStart
      ? `${agent} doesn't start on ${computer}, so it can't run this bot.`
      : uncheckedLine(chosen);
  if (chosen.freeModels === "offered")
    return `${agent} isn't set up on ${computer}, so it can't run this bot.`;
  if (own === "signed-out") return signedOut;
  if (own === "unreachable") return PROVIDER_ROW_WORDS.unreachable;
  if (own === "unchecked")
    return `${named ?? agent} hasn't been checked yet, so it can't run this bot.`;
  return null;
}

/** Under Create, once the subscription it showed went: no other takes its place unseen. */
export const goneLine = (name: string): string =>
  `${name} isn't available right now. Choose a subscription.`;

export const updateToAsk = (name: string, computer: string) =>
  `Update ${name} on ${computer} to use ${ASK_FIRST_LABEL}.`;

/**
 * On the engine, why the bot `name` can't ask before changes on `account`: its agent doesn't do that
 * there yet, or its program on `computer` is too old for it. Null for one it can, and on an account
 * it can't run on at all.
 */
export const cantAskLine = (
  account: GatewayAccount | null,
  computer: string,
  name?: string,
): string | null =>
  account?.asksNotYet
    ? asksNotYetLine(ENGINE_AGENT_NAMES[account.provider] ?? providerName(account.provider), name)
    : account?.programNeeds === "asks"
      ? updateToAsk(
          ENGINE_AGENT_NAMES[account.provider] ?? providerName(account.provider),
          computer,
        )
      : null;

/** How old a lock's evidence is, against the connection it is shown on. */
export type EvidenceAge = { now: number; connected: boolean; connectedAt: number | null };

/** Evidence older than this, on an open page, is shown with its time. */
export const LOCK_OLD_MS = 30 * 60_000;

/**
 * Every claim that a bot is locked, from its evidence and the evidence's age
 * (section 10): null when it is not locked; otherwise the time to give it,
 * or null for a reading of the gateway as it is now. A lock last confirmed
 * before a read that failed or found status unavailable is "as of" that
 * confirmation; one read while offline, before this connection, or long
 * ago is "as of" that read.
 */
export function lockClaim(binding: BotBinding, age: EvidenceAge): { asOf: number | null } | null {
  if (accountWord(binding) !== "locked") return null;
  const e = binding.evidence;
  if ((e.status === "failed" || e.status === "unavailable") && e.lastMatchAt !== null)
    return { asOf: e.lastMatchAt };
  const old =
    e.checkedAt !== null &&
    (!age.connected ||
      (age.connectedAt !== null && e.checkedAt < age.connectedAt) ||
      age.now - e.checkedAt > LOCK_OLD_MS);
  return { asOf: old ? e.checkedAt : null };
}

/** A lock claim in words: "Locked", "Locked, as of 5:41 PM"; lower case inside a sentence. */
export function lockText(claim: { asOf: number | null }, inSentence = false): string {
  const word = inSentence ? "locked" : "Locked";
  return claim.asOf === null ? word : `${word}${inSentence ? "" : ","} as of ${clock(claim.asOf)}`;
}

/** The bots bound to an account in their settings: "Used by" (section 7), each with its lock claim. */
export function usedBy(
  accountId: string,
  bindings: readonly BotBinding[],
  bots: readonly Bot[],
  age: EvidenceAge,
): Array<{ bot: Bot; lock: { asOf: number | null } | null }> {
  return bindings
    .filter((binding) => binding.mode === "account" && binding.account === accountId)
    .map((binding) => ({
      bot: bots.find((bot) => bot.id === binding.botId),
      lock: lockClaim(binding, age),
    }))
    .filter(
      (each): each is { bot: Bot; lock: { asOf: number | null } | null } => each.bot !== undefined,
    );
}

/** The line under an account's title: its kind, a state that needs attention, who uses it. */
export function accountLine(
  account: GatewayAccount,
  accounts: AccountsState,
  bots: readonly Bot[],
  now: number,
): {
  kind: string;
  state: { tone: "warn" | "danger" | null; word: string } | null;
  users: string;
} {
  const { tone, word } = stateWord(account, now);
  const keeper = account.keptBy ? bots.find((bot) => bot.id === account.keptBy) : null;
  const users = accounts.bindings
    .filter((binding) => binding.mode === "account" && binding.account === account.id)
    .flatMap((binding) => bots.filter((bot) => bot.id === binding.botId).map((bot) => bot.name));
  return {
    kind: kindWord(account),
    // A state other than connected: with its tone, or plain words for an expiry still to come.
    state: tone || word !== CONNECTED ? { tone, word } : null,
    users: account.keptBy
      ? `Only ${keeper?.name ?? account.keptBy} can use it`
      : users.length > 0
        ? users.join(", ")
        : "Not used yet",
  };
}

export type Group = { title: string; accounts: GatewayAccount[] };

/** The account blocks: subscriptions, API keys, added on the gateway, kept by one bot. */
export function accountGroups(list: readonly GatewayAccount[], keptToo: boolean): Group[] {
  const shared = list.filter((account) => account.keptBy === null);
  const groups: Group[] = [
    { title: "Subscriptions", accounts: shared.filter((a) => a.kind === "subscription") },
    { title: "API keys", accounts: shared.filter((a) => a.kind === "key") },
    { title: "Added on the gateway", accounts: shared.filter((a) => a.kind === "gateway") },
  ];
  if (keptToo)
    groups.push({ title: "Kept by one bot", accounts: list.filter((a) => a.keptBy !== null) });
  return groups.filter((group) => group.accounts.length > 0);
}

const readyPlan = (account: GatewayAccount, computer: string) =>
  Object.hasOwn(PLAN_SERVICES, account.provider) && mayAnswer(account, computer);

/**
 * On the engine, New bot's blocks: the Claude and ChatGPT plans that can answer, then "Other": a
 * plan that can't, and every other program. One untitled block when either is empty.
 */
export function planGroups(list: readonly GatewayAccount[], computer: string): Group[] {
  const plans = list.filter((account) => readyPlan(account, computer));
  const other = list.filter((account) => !readyPlan(account, computer));
  return plans.length === 0 || other.length === 0
    ? [{ title: "", accounts: [...list] }]
    : [
        { title: "", accounts: plans },
        { title: "Other", accounts: other },
      ];
}

/**
 * Whether an added subscription's own last look found it signed out, or its program gone. Its
 * `status` is its agent's, and says nothing of that.
 */
export const ownSignedOut = (account: GatewayAccount): boolean =>
  account.ownSignIn === "not-found" ||
  (account.ownSignIn === "not-signed-in" && account.ownSignedOutBecause !== "unreachable");

/**
 * Whether a new bot can start on it unasked: signed in where it signs in, and never moved. One
 * whose own look is still to come is suggested too, and Create waits for that look.
 */
export const canAnswer = (account: GatewayAccount, computer: string): boolean =>
  mayAnswer(account, computer) && !account.neverSignedIn && !account.homeChanged;

/** A run hit its limit, or the plan itself last reported a full limit. */
export const planUsedUp = ({ out, fullUntil }: GatewayAccount, now: number): boolean =>
  (out !== undefined && (out.until === null || out.until > now)) ||
  (fullUntil !== undefined && fullUntil > now);

/**
 * The accounts with a paid plan named, then those without one (`namesNoPaidPlan`). Those can still
 * be chosen, as Claude Code doesn't always name a plan somebody pays for, and only a run tells.
 */
const planNamedFirst = (list: readonly GatewayAccount[]): GatewayAccount[] => [
  ...list.filter((each) => !each.namesNoPaidPlan),
  ...list.filter((each) => each.namesNoPaidPlan),
];

/**
 * The plan New bot starts on. The last bot's agent says which agent, else the first Claude or
 * ChatGPT plan that can answer does. On that agent it is the one Providers says new bots start on,
 * while it can answer and isn't used up. Keep the old suggestion if every plan is full.
 */
export function startingPlan(
  accounts: AccountsState,
  computer: string,
  now: number,
): string | null {
  const answers = (each: GatewayAccount) => canAnswer(each, computer);
  const last = accounts.accounts.find((each) => each.id === accounts.bindings.at(-1)?.account);
  // Another in its place would stay, once something is typed, after its look has ended.
  if (last !== undefined && stillLooking(last)) return null;
  const plans = planNamedFirst(accounts.accounts).filter(
    (each) => readyPlan(each, computer) && answers(each),
  );
  const plan = plans.find((each) => !planUsedUp(each, now)) ?? plans[0];
  let fallback: string | null = null;
  for (const from of [last, plan]) {
    if (from === undefined) continue;
    const marked = accounts.accounts.find(
      (each) => each.provider === from.provider && each.startsHere,
    );
    if (marked && answers(marked) && !planUsedUp(marked, now)) return marked.id;
    if (answers(from)) {
      if (!planUsedUp(from, now)) return from.id;
      fallback ??= from.id;
    }
  }
  return fallback;
}

/** What the person does in a sign-in, from the method's kind (section 5). */
export function flowWords(flow: SignInFlow): string {
  switch (flow) {
    case "code":
      return "Open a page and enter a code";
    case "paste":
      return "Open a page, then paste a code back here";
    case "host":
      return "Finishes in a browser on the gateway's machine";
    case "domain":
      return "Your company's GitHub address, then a code";
    case "key":
      return "Type a key, which goes to your gateway";
    case "token":
      return "Your Claude plan, with a token from Claude Code";
  }
}

/** The word on a bot's account row (section 10). It never shortens. */
export function bindingWord(binding: BotBinding, age: EvidenceAge): string {
  switch (accountWord(binding)) {
    case "locked":
      return lockText(lockClaim(binding, age)!);
    case "stale":
      return "Lock out of date";
    case "no-account":
      return "No account";
    case "gateway":
      return "Gateway chooses";
    case "default-model":
      return "Gateway's default model";
    case "waiting":
      return "Waiting to apply";
    case "bound":
      return "Bound";
  }
}

/** A time as the evidence line gives it: "5:41 PM". */
export function clock(at: number): string {
  return new Date(at).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    ...CLOCK_HOURS,
  });
}

/** The provider and model a bot set to "Let the gateway choose" or on the default model uses. */
export function defaultRef(accounts: AccountsState): { provider: string; model: string } | null {
  const primary = accounts.defaultModel;
  if (!primary) return null;
  const slash = primary.indexOf("/");
  if (slash <= 0) return null;
  const rest = primary.slice(slash + 1);
  const at = rest.lastIndexOf("@");
  return { provider: primary.slice(0, slash), model: at > 0 ? rest.slice(0, at) : rest };
}

/** The account the gateway's default model names, if it names one (section 4). */
export function defaultAccount(accounts: AccountsState): string | null {
  const primary = accounts.defaultModel;
  if (!primary) return null;
  const at = primary.lastIndexOf("@");
  return at > 0 ? primary.slice(at + 1) : null;
}

/** The programs that run a bot with no model chosen (`CHOICE_REQUIRED` in the engine's frames). */
export const PICKS_ITS_MODEL: ReadonlySet<string | null> = new Set(["claude", "codex"]);

/** The models the gateway lists for a provider. */
export function modelsOf(accounts: AccountsState, provider: string) {
  return accounts.models.filter((model) => model.provider === provider);
}

export type RunModels = {
  accounts: AccountsState;
  botId: string;
  workMachines: readonly WorkMachine[] | undefined;
};

/**
 * The refused model from the turn, even if the bot has since changed models. `there`: the other
 * computer it ran on, never named from this one's list. `remoteAgent`: the program it ran there.
 */
export function refusedModelReason(
  choice: string | undefined,
  fallback: string | null,
  context?: RunModels,
  there?: string,
  account?: string,
  remoteAgent?: string,
): string | null {
  if (!choice) return fallback;
  let name = choice;
  if (context) {
    const { accounts, botId, workMachines } = context;
    const binding = accounts.bindings.find((each) => each.botId === botId);
    const provider = remoteAgent ?? binding?.provider;
    const list = withModelsOf(
      accounts,
      there === undefined ? (account ?? binding?.account) : undefined,
      modelsThere(workMachines, there, provider),
    );
    name = modelsOf(list, provider ?? "").find((m) => m.id === choice)?.name ?? choice;
  }
  return `The agent wouldn't run ${name} for this turn.`;
}

/**
 * Under a fast mode switch left on for a model that can't run fast: the engine runs it at the usual
 * speed. Null where the model runs fast, and where nothing is known against it: while its agent has
 * listed no models, or doesn't say which one its own pick is today.
 */
export function noFastLine(accounts: AccountsState, provider: string, model: string) {
  const models = modelsOf(accounts, provider);
  const row = models.find((each) => each.id === model);
  if (row?.supportsFast === true || models.every((each) => each.id === DEFAULT_MODEL)) return null;
  const name = model === DEFAULT_MODEL ? row?.today : (row?.name ?? model);
  return name === undefined ? null : `${name} has no fast mode, so runs go at the usual speed.`;
}

/**
 * The model chosen at first for a provider: the gateway's default model when
 * it belongs to that provider, else the provider's first model (section 4).
 */
export function firstModel(
  accounts: AccountsState,
  provider: string,
  availableOnly = false,
  /** Only one a bot that is held to it can have (`CatalogModel.noGoogle`). */
  held = false,
): string | null {
  const models = modelsOf(accounts, provider).filter((each) => !held || !each.noGoogle);
  const own = defaultRef(accounts);
  if (
    own &&
    own.provider === provider &&
    models.some((m) => m.id === own.model && (!availableOnly || m.available))
  )
    return own.model;
  return models.find((m) => m.available)?.id ?? (availableOnly ? null : (models[0]?.id ?? null));
}

/** Time before an interrupted first setup offers a retry. */
export const FIRST_BOT_RECONNECT_WAIT_MS = 45_000;

/**
 * The model a first bot starts on in OpenCode with nobody choosing one: the one OpenCode itself
 * names as its default, where that is known to be paid for, or a free one once the person said yes
 * to those and it lists no other. Null leaves it to the person. Nothing is taken from the order of
 * the list, or from a price that OpenCode didn't say.
 */
function openCodeStart(account: GatewayAccount, rows: CatalogModel[], pick: CatalogModel) {
  const saidYes =
    account.freeModels === "chosen" && rows.every((row) => row === pick || row.note !== undefined);
  const known = pick.note === undefined || saidYes;
  return pick.today !== undefined && known ? (pick.startingModelId ?? null) : null;
}

/**
 * Who a first bot's messages go to on the OpenCode model `row`, and what that costs. Null for one
 * whose `note`, shown under the menu, says so.
 */
export function openCodeGoesTo(row: CatalogModel): string | null {
  if (row.note !== undefined) return null;
  const to = row.id.slice(0, row.id.indexOf("/"));
  return `Messages go to ${to === "opencode" ? "OpenCode" : to}. Its plan or usage rates apply.`;
}

/**
 * A shared, signed-in account and a model the gateway offers for its provider. `model` is null
 * where the person has to choose it: on OpenCode, whose own default isn't always theirs.
 */
export function firstBotModel(accounts: AccountsState, signedIn: string | null) {
  const named = signedIn ?? defaultAccount(accounts);
  const eligible = accounts.accounts.filter(
    (account) =>
      account.keptBy === null &&
      account.freeModels !== "offered" &&
      account.programNeeds !== "runs" &&
      account.programUntried === undefined &&
      ownProblem(account) === null &&
      (account.status === "ok" ||
        (account.status === "missing" && !needsSignIn(programOnly(account))) ||
        // The engine's, its program there with nothing said of its sign-in: usable, as OpenCode is.
        account.status === "unknown" ||
        account.status === "static" ||
        account.status === "expiring" ||
        (account.status === "expired" && account.type === "oauth")),
  );
  const withModel = (account: GatewayAccount | undefined) => {
    if (!account) return null;
    const offered = withModelsOf(accounts, account.id);
    const starts = accounts.firstBotModels
      ? (accounts.firstBotModels.find((row) => row.provider === account.provider)?.model ?? null)
      : firstModel(offered, account.provider, true);
    const rows = modelsOf(offered, account.provider);
    const pick = rows.find((row) => row.id === DEFAULT_MODEL);
    if (account.provider === "opencode" && pick)
      return { account, model: openCodeStart(account, rows, pick) };
    return starts ? { account, model: starts } : null;
  };
  const start = eligible.find((account) => account.id === named);
  const preferred = signedIn || !start?.namesNoPaidPlan ? withModel(start) : null;
  if (preferred || signedIn) return preferred;
  for (const account of planNamedFirst(eligible)) {
    const choice = withModel(account);
    if (choice) return choice;
  }
  return null;
}

/**
 * The first agent page previews the same choice as New bot. A subscription the person chose, or
 * one shown while they typed, stays chosen even if it can no longer answer. Without one, start
 * on a signed-in plan or the only usable account. With several others the person chooses.
 */
export function firstBotStart(
  accounts: AccountsState | null,
  computer: string,
  clock: number,
  {
    engine = true,
    signedIn = null,
    kept = null,
    gone = false,
  }: {
    engine?: boolean;
    signedIn?: string | null;
    kept?: string | null;
    gone?: boolean;
  } = {},
) {
  const candidates =
    accounts?.accounts.filter((account) => firstBotModel(accounts, account.id)) ?? [];
  const starting =
    kept ??
    (accounts && engine && signedIn === null && !gone
      ? startingPlan(accounts, computer, clock)
      : null);
  const startsOn =
    kept !== null ||
    candidates.some((each) => each.id === starting) ||
    awaitsLook(
      accounts?.accounts.find((each) => each.id === starting),
      computer,
    );
  const firstPick = signedIn ?? (startsOn ? starting : null);
  const firstChoice =
    accounts && !gone && (firstPick !== null || candidates.length <= 1)
      ? firstBotModel(accounts, firstPick)
      : null;
  return { candidates, starting, firstPick, firstChoice };
}

/**
 * The line under a connected sign-in saying where its account landed: from the read after the
 * sign-in when it has one (`landing`), else from the account list. Not known, because the read that
 * tells where couldn't be had (#1008), it is left unsaid (null): never guessed from the account
 * list, whose reads of the other bots may have failed the same way.
 */
export function landedLine(
  landing: SignInResult | null,
  account: GatewayAccount | null,
  bots: ReadonlyArray<Pick<Bot, "id" | "name">>,
): string | null {
  if (landing?.landed === "unknown") return null;
  const keeper = landing ? landing.keptBy : (account?.keptBy ?? null);
  const keptBy = keeper ? (bots.find((bot) => bot.id === keeper)?.name ?? keeper) : null;
  if (keptBy) return `Saved for ${keptBy} only. Other bots can't use it.`;
  if (landing?.landed === "shared" || (!landing && account))
    return "Every bot can use it: the gateway shows it to other bots as shared.";
  return "Clawtrate hasn't seen it in the gateway's lists yet, so it can't say which bots can use it.";
}

/**
 * Above the account list, when some bots' account reads failed (#1292): who, so the rows aren't taken
 * for all of them. One bot by name, two as "A and B", more as "A, B and 4 more", in the bots' own
 * order. Null when no bot's read failed. True of any failed read: it says nothing of why.
 */
export function failedReadsNote(
  accounts: Pick<AccountsState, "bindings">,
  bots: ReadonlyArray<Pick<Bot, "id" | "name">>,
): string | null {
  const place = (id: string) => {
    const at = bots.findIndex((bot) => bot.id === id);
    return at < 0 ? bots.length : at;
  };
  const names = accounts.bindings
    .filter((binding) => binding.evidence.status === "failed")
    .map((binding) => binding.botId)
    .sort((a, b) => place(a) - place(b))
    .map((id) => bots.find((bot) => bot.id === id)?.name ?? id);
  if (names.length === 0) return null;
  const who =
    names.length === 1
      ? names[0]
      : names.length === 2
        ? `${names[0]} and ${names[1]}`
        : `${names[0]}, ${names[1]} and ${names.length - 2} more`;
  return `Couldn't load the gateway's accounts for ${who}. The accounts below may not be all of them.`;
}

/** The refreshed read after an interruption can still confirm a single new shared account. */
export function recoveredSignInAccount(
  signIn: Pick<SignInState, "stage" | "method" | "result"> | null,
  method: string,
): string | null {
  const result = signIn?.result;
  return signIn?.stage === "ended" &&
    signIn.method === method &&
    result?.landed === "shared" &&
    !result.readFailed &&
    result.added.length === 1
    ? result.added[0]!
    : null;
}

/**
 * The effort for a model: the model's own default level when the gateway
 * reports one, else the middle of its levels; null when it reports none.
 */
export function firstEffort(
  accounts: AccountsState,
  provider: string,
  model: string | null,
  keep?: string | null,
): string | null {
  return effortFor(
    modelsOf(accounts, provider).find((m) => m.id === model),
    keep,
  );
}

/** `firstEffort` for a model's row from either section of the menu. */
export function effortFor(model: CatalogModel | undefined, keep?: string | null): string | null {
  const levels = model?.levels ?? [];
  if (levels.length === 0) return null;
  if (keep && levels.includes(keep)) return keep;
  const own = model?.defaultLevel;
  if (own && levels.includes(own)) return own;
  return levels[Math.floor((levels.length - 1) / 2)]!;
}

/** Under "Codex picks" in a model menu, the model it runs now: "GPT A today". */
export const todayNote = (name: string): string => `${name} today`;

/**
 * Under a model in a menu: that it can't be chosen, else the model it runs now and what to know.
 * `held`: why the bot can't have one marked `noGoogle` (`Bot.google.choice`).
 */
export function modelNote(
  model: Pick<CatalogModel, "available" | "today" | "note" | "noGoogle">,
  held?: string,
): string | undefined {
  if (held !== undefined && model.noGoogle) return held;
  if (!model.available) return "Not available";
  const says = [
    ...(model.today ? [todayNote(model.today)] : []),
    ...(model.note ? [model.note] : []),
  ];
  return says.length === 0 ? undefined : says.join(" · ");
}

/** Under a bot's own model menu: which chats run on its model. */
export const BOT_MODEL_NOTE = "For new chats, and for chats without a model of their own.";

/** What a model's effort is called wherever a person sees it; its levels are `levelWord`'s. */
export const EFFORT_LABEL = "How hard it thinks";
export const EFFORT_SAVED = "Saved how hard it thinks";

/** A level as shown: "Low". */
export function levelWord(level: string | null): string {
  if (!level) return "Not offered";
  if (level === "xhigh") return "Extra high";
  return level.charAt(0).toUpperCase() + level.slice(1);
}

export { retainedOrder };

/** The one line of "Let the gateway choose" (section 4). */
export function gatewayLine(
  accounts: AccountsState,
  provider: string | null,
  model: string | null,
  own: { bot: string } | null,
): string {
  if (!provider || !model)
    return "No fixed account. The gateway picks an account for each run, as its account order allows.";
  const who = providerName(provider);
  const which = own ? `${own.bot}'s own model, ${model}` : `its default model, ${model}`;
  const any = accounts.accounts.some((a) => a.provider === provider && a.keptBy === null);
  return any
    ? `No fixed account. The gateway picks one of ${who}'s accounts for each run, as its account order allows, with ${which}.`
    : `No fixed account. The gateway uses what it has for ${who}, with ${which}.`;
}

export const GATEWAY_CHOICE = "__gateway";

export function sharedAccounts(accounts: AccountsState): GatewayAccount[] {
  return accounts.accounts.filter((account) => account.keptBy === null);
}

export function firstNewBotAccount(
  accounts: AccountsState,
  shared: readonly GatewayAccount[],
): string | null {
  const named = defaultAccount(accounts);
  return named && shared.some((account) => account.id === named) ? named : null;
}

/**
 * New bot on the engine, where it can't make a bot yet: the link to the engine dropped, this
 * device may not make bots, or the agents are still being looked for. `computer` is where the
 * bots run as the engine named it ("this Mac", or the computer's name for a paired app).
 */
export function engineWaitLine(
  why: "reconnecting" | "no-manage" | "looking",
  computer: string | undefined,
  platform: string | null,
): string {
  const where = computer ?? "this computer";
  if (why === "looking") return "Looking for your agents…";
  if (why === "reconnecting")
    return where.startsWith("this ")
      ? "Reconnecting. This carries on by itself."
      : `Reconnecting to ${where}. This carries on by itself.`;
  // As Settings › Computers names this computer. A phone, or a system not told, is a device.
  const device =
    platform === "macOS"
      ? "This Mac"
      : platform === "Windows"
        ? "This PC"
        : platform === "Linux"
          ? "This computer"
          : "This device";
  return `${device} can't make bots on ${where}. To change that, add it again there with a new setup code.`;
}
