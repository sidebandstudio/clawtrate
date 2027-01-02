// On the engine, what a bot runs on and the subscriptions it can run on: a bot's Runs on row, the
// sheet that moves it, and Settings › Providers. The Mac names a subscription by its agent's
// program and the name a person gave it ("Claude Code · Work", `providerName`), with its plan in the
// grey line; the iPhone by the plan a person pays for ("Your Claude plan · Work", `subscriptionName`).

import type {
  Bot,
  BotBinding,
  ClawtrateState,
  GatewayAccount,
  JobsOn,
  ProviderLimit,
  Task,
} from "@clawtrate/core";
import {
  DEFAULT_NAME,
  ownPart,
  planWordOf,
  subscriptionNameKey,
  subscriptionNameOf,
  type NamedSubscription,
  type NamePlace,
} from "@clawtrate/engine/subscription-name";
import { clockTime, daysAgo, fullDate } from "../format.ts";
import { hasReset, percentLeft, tooOld } from "../usage/limit-reading.ts";
import {
  canAnswer,
  cantAskLine,
  ENGINE_AGENT_NAMES,
  NOT_SET_UP,
  ownSignedOut,
  PLAN_SERVICES,
  planUsedUp,
  PROVIDER_ROW_WORDS as R,
  stateWord,
  uncheckedLine,
  notThere,
} from "./words.ts";

export const RUNS_ON_WORDS = {
  row: "Runs on",
  needsPaidPlan: "Needs a paid plan",
  sheetTitle: (bot: string) => `${bot} runs on`,
  /**
   * `kept`: what waits runs as it was sent (`waitsAsSent`). Unless it does, nothing is said of it.
   * `everyChat`: asked beside no chat, so what goes along is said of each (`nextHere` says it of one).
   */
  moves: (bot: string, kept: boolean, everyChat = false) =>
    kept
      ? `${bot} moves from your next message.${everyChat ? " In each chat, the conversation so far goes along." : ""} Messages you already sent finish where they started.`
      : `${bot} moves from its next run. A run that's going finishes where it started.`,
  retryOnMove: "When you change plans, Clawtrate resends your unanswered message once.",
  retrySeparately: "After you change plans, choose Try again to resend this message.",
  retryHere: (name: string) =>
    `Clawtrate resends your unanswered message once on ${name}. The conversation so far goes along.`,
  /** Before a switch, in a chat with something said in it. */
  nextHere: (name: string, context?: "offer") =>
    `${context === "offer" ? "If you move, your" : "Your"} next message in this chat uses ${name}. The conversation so far goes along.`,
  /** Before a move, with `chats` whose message waits for the reset: it ends each of those tries. */
  endsTries: (chats: number, other: boolean) =>
    chats === 1
      ? `${other ? "Another" : "One"} chat has a message waiting to be tried again. It won't be tried after this change.`
      : `${chats}${other ? " other" : ""} chats have a message waiting to be tried again. They won't be tried after this change.`,
  changeTitle: (name: string) => `Change to ${name}?`,
  change: "Change",
  /** Above the model a bot starts on, where the agent's own pick waits for a yes. */
  startsOn: (agent: string) => `${agent} · Model`,
  move: "Move",
  /** While a program that runs only on a chosen model lists none: as the engine refuses the move. */
  noModelYet: (agent: string, bot: string) =>
    `${agent} needs a model before ${bot} can switch. Try again once its models have loaded.`,
  /** What a change to another program does to the bot's chats with a model or effort of their own. */
  chatsGoBack: (bot: string, { chats, effort }: NonNullable<Bot["ownModels"]>) => {
    const own = effort ? "own model or effort" : "own model";
    return chats === 1
      ? `1 chat has its ${own}. It goes back to ${bot}'s.`
      : `${chats} chats have their ${own}. They go back to ${bot}'s.`;
  },
  /** Under a program that picks its own model, which that is now. */
  itsModel: (model: string) => `Model: ${model}`,
  /** Before a move to a subscription that doesn't list the bot's model, where none is asked for. */
  modelInstead: (subscription: string, model: string, bot: string, instead: string) =>
    `${subscription} doesn't list ${model}, so ${bot} will use ${instead} there.`,
  /** Under a model to move with that the other subscription doesn't list. */
  modelGone: (agent: string) => `${agent} no longer lists this model. Choose another model.`,
  modelAsk: (agent: string) =>
    `${agent} doesn't list this model. Keep it if you typed its id yourself, or choose another.`,
  keepModel: "Keep this model",
  /** The iPhone's name for its page of subscriptions; this app's Settings calls it Providers. */
  section: "Subscriptions",
  name: "Name",
  plan: "Plan",
  limitsRead: "Limits read",
  /** On a subscription's page: opens Usage with that one alone. */
  seeUsage: "See usage",
  botsOn: "Bots on it",
  remove: "Remove",
  removeAsk: "Remove…",
  removeTitle: (name: string) => `Remove ${name}?`,
  /**
   * Asked before a subscription is removed, on an engine that keeps what waits as it was sent
   * (`waitsAsSent`): the rule, since a chat that isn't open may have a message this app hasn't seen.
   */
  waitingAsks:
    "If a message is waiting for this subscription, the chat will ask before sending it with another one.",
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
  /** Under it while it is on: it is turned off only by another one's. */
  startsElsewhere: "To start them on another subscription, turn this on there.",
  homeChanged: "Its folder has moved or changed.",
  /** "Claude Code · Personal is used up until 4:20 PM." */
  usedUp: (subscription: string, until: string) => `${subscription} is used up until ${until}.`,
  /** "Claude Code is used up for now.": the agent gave no time it resets. */
  usedUpForNow: (subscription: string) => `${subscription} is used up for now.`,
  modelLimit: (model: string) => `The weekly limit for ${model} was reached.`,
  /** The same for an agent's own free models: "OpenCode's free models are used up until 7:00 PM." */
  freeUsedUp: (agent: string, until: string) =>
    `${agent}'s free models are used up until ${until}.`,
  freeUsedUpForNow: (agent: string) => `${agent}'s free models are used up for now.`,
  /** On the used-up card: the message goes again at the reset, once pressed for. */
  tryAt: (time: string) => `Try again at ${time}`,
  tryingAt: (time: string) => `Trying again at ${time}`,
  /** The same with what it takes: a computer asleep then sends nothing. */
  tryAtIfAwake: (time: string, computer: string) => `Try again at ${time}, if ${computer} is awake`,
  tryingAtIfAwake: (time: string, computer: string) =>
    `Trying again at ${time}, if ${computer} is awake`,
  /** Under the first of the two messages that then say the same. */
  triedAt: (time: string) => `Tried again at ${time}`,
  /** "Tried at 8:12 AM. Clawtrate wasn't running at 3:00 AM.": it went late, and why. */
  triedLate: (went: string, time: string, why: string) => `Tried at ${went}. ${why} at ${time}.`,
  /** `why`: Clawtrate wasn't running then (`notRunningWords`), or the bot couldn't run. */
  notTriedAt: (time: string, why: string) => `Not tried again: ${why} at ${time}.`,
  /** Before the sentence that says why, while that still holds the bot. */
  notTried: (time: string) => `Not tried again at ${time}.`,
  /** Given up before that time, or by a move whenever it was. */
  tryCancelled: (time: string, why: string) => `The try at ${time} was cancelled because ${why}.`,
  /** On the card of a promised try that didn't happen, in Try again's place. */
  tryNow: "Try now",
  /** On the used-up card: that subscription's own page under Providers. */
  viewInProviders: "View in Providers",
  /** A subscription its own look found signed in, as its row's dot says. */
  signedIn: "Signed in",
  /** A usage-limited turn the used-up card doesn't take: the reason, which no account is named by. */
  turnUsageLimit: "This turn hit a usage limit.",
  /** "The reported reset time is 4:20 PM.": the time that turn reported, while still ahead. */
  reportedReset: (time: string) => `The reported reset time is ${time}.`,
  /** "Move to Codex · Work" */
  moveTo: (subscription: string) => `Move to ${subscription}`,
  /** Where the bot's own program can't answer and another can: opens the sheet, and moves nothing. */
  goOnWith: (program: string) => `Use ${program} instead`,
  /** "Otto now runs on Codex · Work." */
  nowRunsOn: (bot: string, subscription: string) => `${bot} now runs on ${subscription}.`,
  confirm: "Confirm",
  /** "Juniper moves to Claude Code · Personal.", "Juniper and Otto move to …" */
  movesTo: (bots: readonly string[], to: string) =>
    `${namesInLine(bots)} ${bots.length === 1 ? "moves" : "move"} to ${to}.`,
  /** The same while a job still runs on the one removed. */
  newWorkTo: (bots: readonly string[], to: string) =>
    `New work for ${namesInLine(bots)} goes to ${to}.`,
  /** After either, where that one is signed out. `one`: one bot moves, or only new work does. */
  waitsForSignIn: (to: string, one: boolean) =>
    `${to} is signed out, so ${one ? "it waits" : "they wait"} until you sign in.`,
  /** "Moss's main task and task “Plan” keep running on Codex · Work until they end." */
  keepsRunning: (bot: string, tasks: readonly JobTask[], subscription: string) =>
    `${bot}'s ${namesInLine(tasks.map((task) => (task.isMain ? "main task" : `task “${task.title}”`)))} ${
      tasks.length === 1 ? "keeps" : "keep"
    } running on ${subscription} until ${tasks.length === 1 ? "it ends" : "they end"}.`,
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
  /** Under the name, refused for one its agent has already: "You already have Codex · Work." */
  nameTaken: (subscription: string) => `You already have ${subscription}.`,
  nameEmpty: "Give it a name.",
  nameLong: (max: number) => `Up to ${max} characters.`,
} as const;

type JobTask = Pick<Task, "key" | "isMain" | "title">;

/** Of a bot's `tasks`, those that run on one of its `jobsOn`. */
export const jobsThere = <T extends JobTask>(tasks: readonly T[], on: JobsOn | undefined): T[] =>
  on === undefined ? [] : tasks.filter((task) => on.tasks.includes(task.key));

/**
 * Of a bot's `tasks`, those still running on another subscription than `account`, the one its new
 * work goes to: "Main task still running on Codex · Work (removed)". Null for none.
 */
export function stillRunning(
  jobsOn: Bot["jobsOn"],
  tasks: readonly JobTask[],
  account: GatewayAccount,
  accounts: readonly GatewayAccount[],
): string | null {
  const jobs = new Map<string, JobTask[]>();
  for (const on of jobsOn ?? []) {
    if (on.id === account.subscription) continue;
    const { removed } = on;
    const there = accounts.find((each) => each.subscription === on.id);
    const name = removed
      ? `${removedName(removed.agent, removed.name)}${REMOVED}`
      : there && providerName(there, accounts);
    const here = jobsThere(tasks, on);
    if (name && here.length > 0) jobs.set(name, [...(jobs.get(name) ?? []), ...here]);
  }
  const lines = [...jobs].map(([name, [first, ...more]]) => {
    const what = first!.isMain ? "Main task" : `“${first!.title}”`;
    return `${more.length > 0 ? `${more.length + 1} tasks` : what} still running on ${name}`;
  });
  return lines.length === 0 ? null : lines.join(" · ");
}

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
 * Why Add was refused. A name in use is said with its agent's `program` and the
 * name as the list has it, from `listed`, the names of that agent's; any other refusal is the
 * engine's own.
 */
export function addRefusedWords(
  said: string,
  program: string,
  name: string,
  listed: readonly string[],
): string {
  if (!said.includes(ENGINE_NAME_IN_USE)) return said;
  const key = subscriptionNameKey(name);
  const same = listed.find((each) => subscriptionNameKey(each) === key);
  return same === undefined ? said : RUNS_ON_WORDS.nameTaken(titled(program, same));
}

/** Why a name can't be kept, in the app's own words; null for one that can. */
export function nameProblem(name: string, max: number | undefined): string | null {
  const kept = name.trim();
  if (kept === "") return RUNS_ON_WORDS.nameEmpty;
  if (max !== undefined && kept.length > max) return RUNS_ON_WORDS.nameLong(max);
  return null;
}

/** The one an agent is signed in to on its own, which the engine keeps no row of. */
export const isAgentsOwn = (account: GatewayAccount): boolean =>
  account.id === `${account.provider}:${account.provider}`;

/** The plan's name ("Max"), when the agent reported one this app knows. */
export const planWord = (account: GatewayAccount): string | null => planWordOf(account.plan);

export const agentName = (account: GatewayAccount): string =>
  ENGINE_AGENT_NAMES[account.provider] ?? account.provider;

/** "Claude plan", "ChatGPT plan": what a person pays for, by the agent that runs on it. */
export const servicePlan = (agent: "claude" | "codex"): string => `${PLAN_SERVICES[agent]} plan`;

/**
 * A subscription's name as the iPhone shows it (`subscriptionNameOf`): "Your Claude plan", or
 * "Your Claude plan · Work" for a named one; "your Claude plan · Work" `inside` a sentence.
 */
export const subscriptionName = (
  account: GatewayAccount,
  accounts: readonly GatewayAccount[],
  place: NamePlace = "start",
): string => subscriptionNameOf(account.provider, shortName(account, accounts), place);

/** The part of its name after its plan's ("Work", "Plus", "Default"); null when it has none. */
export const shortName = (
  account: GatewayAccount,
  accounts: readonly GatewayAccount[],
): string | null =>
  isAgentsOwn(account) ? ownPart(asNamed(account), accounts.map(asNamed)) : account.label;

const asNamed = (account: GatewayAccount): NamedSubscription => ({
  id: account.id,
  agent: account.provider,
  name: isAgentsOwn(account) ? null : account.label,
  plan: account.plan,
});

/**
 * A subscription's one name on the Mac, the same at a sentence's start and inside one: its agent's
 * program, then the name a person gave it ("Codex · Work"), never one given for them. Where two
 * would read alike, use `subscriptionName`, then the reported plan if they still read alike.
 */
export function providerName(account: GatewayAccount, accounts: readonly GatewayAccount[]): string {
  const title = (each: GatewayAccount) =>
    isAgentsOwn(each) || each.label === null
      ? agentName(each)
      : titled(agentName(each), each.label);
  const mine = title(account);
  const key = subscriptionNameKey(mine);
  const others = accounts.filter(
    (each) => each.id !== account.id && subscriptionNameKey(title(each)) === key,
  );
  if (others.length === 0) return mine;
  const fallback = subscriptionName(account, accounts);
  const plan = planWord(account);
  const fallbackKey = subscriptionNameKey(fallback);
  return plan &&
    others.some((each) => subscriptionNameKey(subscriptionName(each, accounts)) === fallbackKey)
    ? titled(fallback, plan)
    : fallback;
}

/** "Codex · Work": no-break spaces, so a sentence never breaks a name there. */
const titled = (program: string, name: string): string => `${program}\u00a0·\u00a0${name}`;

/** A removed subscription's name as it was, before `REMOVED`: a new one can have the same. */
export const removedName = (agent: string, name: string | undefined): string => {
  const program = ENGINE_AGENT_NAMES[agent] ?? agent;
  return name === undefined ? program : titled(program, name);
};
/** After its name, wherever a removed subscription is named. */
export const REMOVED = " (removed)";

/**
 * The same name for a line in a chat, from what the line kept. A line with the subscription's id
 * tells the agent's own by it. One without has only the last part of its name: "Default" or a
 * plan's word is the agent's own, unless one of its agent's has that name now.
 */
export function programNames(accounts: readonly GatewayAccount[]) {
  return (agent: string, name: string | null, _place?: NamePlace, id?: string): string => {
    const program = ENGINE_AGENT_NAMES[agent] ?? agent;
    const given =
      name !== null &&
      (id === undefined
        ? !(name === DEFAULT_NAME || planWordOf(name.toLowerCase()) === name) ||
          accounts.some(
            (each) => each.provider === agent && !isAgentsOwn(each) && each.label === name,
          )
        : id !== agent);
    return given ? titled(program, name) : program;
  };
}

/**
 * What a switch to `name` does in the chat `chat`, said before it. Null in one with nothing said yet,
 * where nothing goes along, and beside a run an older engine puts the next message into.
 */
export function nextHereLine(
  { transcripts, connection }: Pick<ClawtrateState, "transcripts" | "connection">,
  chat: string | undefined,
  name: string,
  context?: "offer",
): string | null {
  const said = chat === undefined ? undefined : transcripts[chat];
  if (!said?.items.length) return null;
  const joins =
    connection.waitsAsSent !== true &&
    said.runs.some(({ state }) => ["running", "waiting", "stopping"].includes(state));
  return joins ? null : RUNS_ON_WORDS.nextHere(name, context);
}

/**
 * What a move of `bots` to another subscription does to the messages that wait in their chats for a
 * reset, said before it. Null with none waiting. `besides`: a chat that says so itself.
 */
export function endsTriesLine(
  tasksByBot: ClawtrateState["tasksByBot"],
  bots: readonly string[],
  besides?: string,
): string | null {
  const waiting = bots
    .flatMap((id) => tasksByBot[id] ?? [])
    .filter((task) => task.waitsForReset && task.key !== besides);
  return waiting.length === 0
    ? null
    : RUNS_ON_WORDS.endsTries(waiting.length, besides !== undefined);
}

/** Its plan as a person pays for it ("ChatGPT Pro"); null while its agent reported none. */
export function providerPlan(account: GatewayAccount): string | null {
  const plan = planWord(account);
  if (plan === null || !Object.hasOwn(PLAN_SERVICES, account.provider)) return plan;
  return `${PLAN_SERVICES[account.provider]} ${plan}`;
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
 * current one. Another computer's default can have the same id as an account here.
 */
export const ranOn = (
  run: { failedOn?: string; error: { subscription?: string; worksOn?: string } | null },
  accounts: readonly GatewayAccount[],
): GatewayAccount | undefined => {
  if (run.failedOn !== undefined || run.error?.worksOn !== undefined) return undefined;
  const named = run.error?.subscription;
  return named === undefined ? undefined : accounts.find((each) => each.subscription === named);
};

/**
 * A run its subscription's usage limit stopped, as the record says: the subscription the run ran
 * on, while it is still used up, until the time the run's failure gives (none given, for now);
 * still found after the bot moves off it. `free`: its agent's own free models are what is used up;
 * where the agent can run others the subscription has no mark, and the run's own time says until
 * when. Null for any other run, one that names no subscription, or once that reset, or the
 * subscription's own mark's, is at or before `now`.
 */
export function usedUpOf(
  run: {
    failedOn?: string;
    error: {
      kind: string | null;
      resetsAt?: number;
      free?: true;
      subscription?: string;
      choice?: string;
      worksOn?: string;
    } | null;
  },
  accounts: readonly GatewayAccount[],
  now: number,
  options?: { modelLimits: true },
): {
  account: GatewayAccount;
  until: number | null;
  free?: true;
  model?: "Opus" | "Sonnet";
} | null {
  if (run.error?.kind !== "usage-limit") return null;
  const account = ranOn(run, accounts);
  const free = run.error.free === true;
  if (account === undefined) return null;
  const { choice, resetsAt } = run.error;
  const model =
    choice === "seven_day_opus" ? "Opus" : choice === "seven_day_sonnet" ? "Sonnet" : undefined;
  if (
    options?.modelLimits &&
    account.provider === "claude" &&
    model &&
    resetsAt !== undefined &&
    resetsAt > now
  )
    return { account, until: resetsAt, model };
  if (account.out === undefined && !(free && run.error.resetsAt !== undefined)) return null;
  // Its mark's own reset passed, though the record held here hasn't been read since: not used up.
  if (account.out && account.out.until !== null && account.out.until <= now) return null;
  const until = run.error.resetsAt ?? null;
  if (until !== null && until <= now) return null;
  return { account, until, ...(free ? { free } : {}) };
}

/**
 * Whether OpenCode's `model` ("provider/model", by its id) is another provider's than its own, the
 * one with its free models. False while none is chosen.
 */
export const onOtherProvider = (model: string | null | undefined): boolean =>
  model != null && model.includes("/") && !model.startsWith("opencode/");

/**
 * Whether nothing known keeps a run from starting on `account`: not used up (out with no reset
 * time, or one still after `now`, or a limit of its plan last read as full), not signed out and no moved folder. An added one is signed out
 * when its own look confirms it, or found its program missing.
 */
export function canStartOn(account: GatewayAccount, now: number): boolean {
  return (
    !account.namesNoPaidPlan &&
    !planUsedUp(account, now) &&
    !signedOut(account) &&
    !ownSignedOut(account) &&
    !account.homeChanged
  );
}

/**
 * Another subscription of `account`'s agent a bot can carry on with (`canStartOn`), the one new
 * bots start on first. Undefined when there is none.
 */
export function carryOnWith(
  account: GatewayAccount,
  accounts: readonly GatewayAccount[],
  now: number,
): GatewayAccount | undefined {
  const others = (
    subscriptionGroups(accounts).find((group) => group.agent === account.provider)?.accounts ?? []
  ).filter((each) => each.id !== account.id && canStartOn(each, now));
  return others.find((each) => each.startsHere) ?? others[0];
}

/**
 * Another program's subscription `bot` can go on with while the program of `account` can't answer:
 * ready for a new bot, not used up, and nothing known keeps this bot off it. The first program that
 * has one, and there the one new bots start on. Undefined when there is none, and for a bot that
 * works on another computer: `accounts` says nothing of the programs there.
 */
export function carryOnElsewhere(
  bot: Pick<Bot, "permissions" | "worksOn" | "google">,
  account: GatewayAccount,
  accounts: readonly GatewayAccount[],
  now: number,
): GatewayAccount | undefined {
  if (bot.worksOn !== undefined) return undefined;
  const takes = (each: GatewayAccount) =>
    each.provider !== account.provider &&
    canAnswer(each, "") &&
    canStartOn(each, now) &&
    !(bot.permissions === "ask" && cantAskLine(each, "") !== null) &&
    !(each.noGoogle && (bot.google?.agents?.[each.provider] ?? bot.google?.choice) !== undefined);
  for (const group of subscriptionGroups(accounts)) {
    const ready = group.accounts.filter(takes);
    if (ready.length > 0) return ready.find((each) => each.startsHere) ?? ready[0];
  }
  return undefined;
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
    (window) => !hasReset(window, now),
  );
  // As in Usage, a single old reading prevents a comparison across the plan's live windows.
  if (windows.length === 0 || windows.some((window) => tooOld(window, now))) return null;
  const most = windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  return {
    left: percentLeft(most.usedPercent),
    resetAt: most.resetAt,
  };
}

/** Amber at 20% left or less. */
export const LOW_LEFT = 20;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * "resets in 2 h 14 min", "resets in 38 min", "resets Thursday", and from a week away, where the
 * weekday alone would read as today, "resets Tue Jan 5"; null once it has passed.
 */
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
    -daysAgo(resetAt, now) < 7
      ? at.toLocaleDateString("en-US", { weekday: "long" })
      : at
          .toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })
          .replace(",", "");
  return `resets ${day}`;
}

/** "62% left, resets in 2 h 14 min", and whether it is low; null with no limit read. */
export function limitLine(
  account: GatewayAccount,
  limits: readonly ProviderLimit[] | undefined,
  now: number,
): { text: string; low: boolean } | null {
  // A turn can hit the limit after the last percentage was read.
  const out = account.out;
  if (out?.until === null) return { text: R.usedUpForNow, low: true };
  if (out && out.until > now)
    return { text: `Used up, resets at ${untilWords(out.until, now)}`, low: true };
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
    : fullDate(until, now);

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
 * hook gives it. An agent's own row reads its agent's state, as ever, and in grey that nobody set
 * it up until a bot is on it. An added one reads only its own evidence, looks of its own folder,
 * never its agent's. From an engine that doesn't say, it makes no sign-in claim, and only a program
 * found missing from the computer is said. A moved or changed folder is said first; then an added
 * one never signed in, in grey until a bot is on it; then its confirmed sign-out, unreachable sign-
 * in or missing program; then a used-up mark; then an added one's unknown or unchecked sign-in;
 * else its plan (unless that is its name among `siblings`), its bots and whether new bots start
 * here, which is `usual`.
 */
export function providerRowState(
  account: GatewayAccount,
  siblings: readonly GatewayAccount[],
  bots: number,
  computer: string,
  now: number,
): { line: string; warn: boolean; usual: boolean; signIn: string | undefined } {
  const plain = (line: string) => ({ line, warn: false, usual: false });
  const warn = (line: string) => ({ line, warn: true, usual: false });
  const usedUp = usedUpLine(account, now);
  const normal = () => ({
    ...plain(
      // The program it runs through, its plan unless that is already its name, then its bots.
      [
        agentName(account),
        planWord(account) !== shortName(account, siblings) ? planWord(account) : null,
        botsWord(bots),
        startsHereSaid(account, siblings) ? RUNS_ON_WORDS.startsHere : null,
      ]
        .filter(Boolean)
        .join(" · "),
    ),
    usual: true,
  });
  const available = () => (account.namesNoPaidPlan ? warn(RUNS_ON_WORDS.needsPaidPlan) : normal());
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
                : account.freeModels === "offered" && bots === 0
                  ? plain(NOT_SET_UP)
                  : available();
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
            ? warn(notThere(account, computer))
            : usedUp !== null
              ? warn(usedUp)
              : own === "unknown"
                ? plain(R.unknown)
                : own === "unchecked"
                  ? plain(R.notCheckedYet)
                  : available();
  return { ...said, signIn };
}

/**
 * A row's sign-in, as the dot beside it says it: only one its look found signed in. A sign-out is
 * the row's amber line, which says what it holds up; anything else says nothing here.
 */
export const signedInDot = (signIn: string | undefined): boolean =>
  signIn === "ok" || signIn === "ready";
