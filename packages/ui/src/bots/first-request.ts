// New bot's optional first request (#3734), and first setup's: something for the new bot to do
// now, apart from its job (what it does over time, kept as its instructions) and from the
// subscription it runs on. Create makes the bot and sends nothing; Create and ask makes it and
// sends the request, exactly as written, once, in its main conversation. A Create whose answer was
// lost is tried again under the same id, so the engine answers it with the bot it made, never a
// second one; a try that goes by itself sends what its press sent, never an edit made since. Every
// try of it goes to the engine its press sent it to, with what that press chose to create. Neither
// closing New bot nor a switch to another engine ends it: it finishes once the window is on its
// engine, in New bot while that is open on it, or by itself (`held-creates.ts`, #3931).

import {
  CHANGED_WHILE_CHOOSING,
  HostReplyLost,
  MADE_THEN_REMOVED,
  MAX_MESSAGE_CHARS,
  randomId,
  STARTER_BOTS,
  withModelsOf,
  type AccountsState,
  type Bot,
  type BotMade,
  type BotTeamPress,
  type BotHome,
  type CatalogModel,
  type ClawtrateBridge,
  type ConnectionState,
  type CreatedBot,
  type DiscoveryState,
  type GatewayStamp,
  type StarterBotId,
} from "@clawtrate/core";
import { keepWords, keptWords } from "../kept-drafts.ts";
import { recall, remember } from "./memory.ts";
import { engineState, FIRST_BOT_NAME, modelsOf, NEW_BOT_ASKS } from "./words.ts";
import type { SetupAsk } from "./setup-ask.ts";

export const FIRST_REQUEST = "First request";
export const FILL_EXAMPLE = "Fill in an example";
/** The one example a press fills in: useful whatever the bot's job is, and safe to send as is. */
export const FIRST_REQUEST_EXAMPLE =
  "Tell me what you'll do first and what you need from me to start. Keep it short.";
/** For a bot without a job, or whose job wasn't read. */
export const NO_JOB_EXAMPLE =
  "Give me three examples of what you can do for me here. Keep it short.";
/** Each starter bot's own, while its job is still the starter's. All change nothing if sent as is. */
export const STARTER_EXAMPLES: Readonly<Record<StarterBotId, string>> = {
  scout: "How much sleep do adults need? Answer in a few sentences, with links to your sources.",
  sol: "What would you put in my morning brief, and what do you need from me to start? Keep it short.",
  patch: "How can you help with my code, and what do you need from me to start? Keep it short.",
  keeper: "How full is this computer's disk? Tell me in plain words, and don't change anything.",
};
/** The example a new bot's empty chat fills in, for the bot's job. */
export function chatExample(job: string | null | undefined): string {
  if (!job) return NO_JOB_EXAMPLE;
  const starter = STARTER_BOTS.find((each) => each.job === job);
  return starter ? STARTER_EXAMPLES[starter.id] : FIRST_REQUEST_EXAMPLE;
}
export const CREATE = "Create";
export const CREATE_AND_ASK = "Create and ask";
/** As long as a message the composer sends. */
export const MAX_FIRST_REQUEST_CHARS = MAX_MESSAGE_CHARS;

export const requestPlaceholder = (bot: string) => `Something for ${bot} to do now`;

/**
 * The line under the field: what each button sends. `plain`: the button that sends nothing.
 * `count`: the bots this Create makes, first setup's starters with it; only `bot` is asked.
 */
export const requestLine = (bot: string, request: string, plain = CREATE, count = 1) =>
  count > 1
    ? requestGiven(request)
      ? `Create ${count} and ask sends this to ${bot} once. The others get nothing.`
      : "Optional. Leave it empty and nothing is sent."
    : requestGiven(request)
      ? `${CREATE_AND_ASK} sends this to ${bot} once. ${plain} doesn't.`
      : `Optional. Leave it empty and ${plain} just opens ${bot}'s chat.`;

/** Create and ask, named for the bots it makes when first setup makes more than one. */
export const askLabel = (count: number, bot: string) =>
  count > 1 ? `Create ${count} and ask ${bot}` : CREATE_AND_ASK;

/** Said above Create when the last Create's answer never came. */
export const unconfirmedWords = (bot: string) =>
  `Couldn't confirm ${bot} was made. Try again: if it was, ${bot} opens and no second one is made. If you close this, Clawtrate tries again by itself.`;

/**
 * Said above Create, or by the shell once New bot is closed, when a Create made no bot (`said`, the
 * reason). One tried again after its answer was lost may find the bot it made removed since
 * (#4268): then it says that instead.
 */
export const createRefusedWords = (bot: string, said: string) =>
  said.includes(MADE_THEN_REMOVED)
    ? `${bot} was made, then removed.`
    : `Couldn't create ${bot}. ${said}`;

/** Said there instead while the subscription or model that Create was sent with can't be used. */
export const choiceGoneWords = (bot: string) =>
  `Couldn't confirm ${bot} was made, and the subscription it was sent with can't be used now. Nothing more was sent. Close this, and check your bots for ${bot} before you make it again.`;
/** Said there instead once the model that Create was sent with has another cost than its press showed. */
export const costChangedWords = (bot: string) =>
  `Couldn't confirm ${bot} was made, and OpenCode changed what its model costs since. Nothing more was sent. Check your bots for ${bot} before you make it again.`;
/** Why a Create ended with no bot, or a starter wasn't made, for the same. */
export const COST_CHANGED =
  "OpenCode changed what its model costs. Check the model, then try again.";
/** In short, by the shell once New bot is closed: New bot, opened from there, says the rest. */
export const choiceGoneAwayWords = (bot: string) =>
  `Couldn't confirm ${bot} was made. Check your bots before you make it again.`;

/** The new bot's chat, when its first request couldn't be sent: the request is kept, to send. */
export const requestNotSentWords = (bot: string) => `Your first request to ${bot} wasn't sent.`;
export const sendRequestWords = (bot: string) => `Ask ${bot}`;

/** What is sent: the request as the field shows it, without the blank lines around it. */
export const requestText = (request: string) => request.trim();
export const requestGiven = (request: string) => requestText(request) !== "";

/**
 * What a failed Create says of the bot. `unconfirmed`: it may have been made (the answer was
 * lost, or the first Create still waits). `not-sent`: this Create never reached the engine.
 * `refused`: the engine answered, and made nothing by it. Electron passes only an error's words,
 * after its own prefix, so the words decide too.
 */
export function createOutcome(error: unknown): "unconfirmed" | "not-sent" | "refused" {
  const name = error instanceof Error ? error.name : "";
  const words = error instanceof Error ? error.message : String(error);
  if (
    error instanceof HostReplyLost ||
    name === "OutcomeUnknownError" ||
    name === "HostReplyLost" ||
    /didn't confirm|already waiting for the engine's answer|Lost the preview host/.test(words)
  )
    return "unconfirmed";
  if (
    /Not connected to the (engine|preview host)/.test(words) ||
    words.includes(CHANGED_WHILE_CHOOSING)
  )
    return "not-sent";
  return "refused";
}

/**
 * What a Create's press chose to make: every try of it sends exactly these, whatever the dialog
 * shows by then. A reconnect, a list read again or a plan suggested since changes none of them.
 */
export type CreateChoices = {
  name: string;
  /** The subscription, and the agent it is of. */
  account: string;
  provider: string;
  model: string;
  /** What its press showed the model to cost (`shownCost`); neither where nothing was said of it. */
  note?: string;
  startingModelId?: string;
  effort: string | null;
  job?: string;
  /** Ask before changes. */
  permissions: "full" | "ask";
  /** The picture, as it was drawn for its first try; none for the one its id gives. */
  avatar?: string | null;
  /** First setup's starter bots, made once the bot is. */
  starters?: readonly StarterBotId[];
  /** The card New bot was opened from, on the engine this goes to: a bot's suggestion. */
  proposal?: BotTeamPress;
};

/** What a press shows of a model's cost: its line, and which model an agent's own pick is now. */
export const shownCost = (
  row: CatalogModel | undefined,
): Pick<CreateChoices, "note" | "startingModelId"> => ({
  ...(row?.note === undefined ? {} : { note: row.note }),
  ...(row?.startingModelId === undefined ? {} : { startingModelId: row.startingModelId }),
});

/**
 * Whether the model a Create was sent with now costs other than its press showed, under the same id.
 * Its request was written for the one shown: nothing of it goes by itself any more, and no bot is
 * made on it without another press.
 */
export function costChanged(choices: CreateChoices, accounts: AccountsState): boolean {
  const models = modelsOf(withModelsOf(accounts, choices.account), choices.provider);
  const row = models.find((each) => each.id === choices.model);
  return (
    row !== undefined &&
    (row.note !== choices.note || row.startingModelId !== choices.startingModelId)
  );
}

/** The Create as it goes: `id`, its own on the engine, is the same for every try. */
export const createCommand = (choices: CreateChoices, stamp: GatewayStamp, id?: string) => ({
  type: "createBot" as const,
  name: choices.name,
  avatar: choices.avatar ?? null,
  account: choices.account,
  provider: choices.provider,
  model: choices.model,
  effort: choices.effort,
  ...(choices.job === undefined ? {} : { job: choices.job }),
  permissions: choices.permissions,
  ...(choices.proposal === undefined ? {} : { proposal: choices.proposal }),
  // The host refuses it unless this is still the connection, and the target, it names.
  stamp,
  ...(id === undefined ? {} : { commandId: id }),
});

/**
 * One Create, from its first press until the engine's answer is known: its id, which every try
 * sends, and whether an answer was lost (`unconfirmed`). Kept until the app quits, for the engine
 * it was sent to (`on`, that engine's id), and tried only there. New bot's and first setup's
 * (`first`) are kept apart, one each on an engine.
 */
export type CreateAttempt = {
  id: string;
  unconfirmed: boolean;
  /**
   * The request its last press sent, to go once the bot is made: the field's, for Create and ask;
   * none for Create. A try that goes by itself sends exactly this, never an edit made since.
   */
  request: string;
  /** The bots listed when its last try went. */
  listed: readonly string[];
  /** The engine its press sent it to: no other is ever sent it. */
  on: string;
  /** What its press chose to create: once its answer was lost, every try sends these. */
  choices: CreateChoices;
  /** The connection its last try went on (`connectionKey`): on a new one, it goes again. */
  tried?: string;
  /** It goes again at once: it was left, or answered where nothing could finish it. */
  again?: true;
  /** The shell said it can't go again (`choiceGoneAway`): it waits only for New bot to say why. */
  told?: true;
  /** The bot its engine answered with, where nothing could finish it: no longer in doubt. */
  made?: CreatedBot;
  /** While no dialog holds it: New bot's draft, or first setup's, as it was left. */
  typed?: unknown;
};

/** What New bot's draft and first setup's are kept under (`memory.ts`). */
export const DRAFT = "new-bot";
/** First setup's, one for each engine. */
export const firstDraft = (on: string | null) => `first-bot\n${on}`;
/** The first request a draft holds, of either kind. */
const typedRequest = (typed: unknown) => {
  const draft = typed as { request?: string; draft?: { request?: string } } | null | undefined;
  return draft?.draft?.request ?? draft?.request ?? "";
};
/**
 * New bot's drafts put by, the latest last: that of a Create that failed once New bot was closed,
 * and one another Create's took the place of. New bot opens with the latest once it holds none.
 */
const putBy: unknown[] = [];

/** `typed` is New bot's draft again; one in its place is put by. */
function takeUp(typed: unknown): void {
  const other = recall(DRAFT);
  if (other === typed) return;
  const at = putBy.indexOf(typed);
  if (at >= 0) putBy.splice(at, 1);
  if (other !== null && !isSuggested(other)) putBy.push(other);
  remember(DRAFT, typed);
}

/** A new bot as a bot suggested it: its card, and the engine `on` that has the card. */
export type SuggestedBot = {
  name: string;
  job: string;
  proposal: BotTeamPress;
  on: string | null;
};
/** Whether New bot's draft came from a card, which keeps its words: the draft goes with the dialog. */
export const isSuggested = (kept: unknown): boolean =>
  (kept as { draft?: { suggested?: unknown } } | null)?.draft?.suggested !== undefined;

/** New bot is opened from a bot's suggestion, filled in; a draft of the person's own is put by. */
export function openSuggested({ name, job, proposal, on }: SuggestedBot): void {
  takeUp({ draft: { name, job, suggested: { proposal, on } }, step: "look" });
}

/** New bot's draft as it opens on the engine `on`, the computer `homeId`, with those `bots`. */
export function openedDraft<T>(
  bots: readonly { name: string }[] = [],
  on: string | null = null,
  homeId?: string,
): T | null {
  if (recall(DRAFT) === null) {
    const typed = putBy.pop() ?? null;
    const before = typed === null ? takeTyped(on, bots) : null;
    // Its computer's from here on, wherever New bot opens next.
    remember(DRAFT, before === null ? typed : { draft: { ...before, homeId }, step: "look" });
  }
  return recall<T>(DRAFT);
}

/**
 * What was typed for a new bot on one engine, New bot's or first setup's, whichever was typed
 * last: its words and choices, kept across a restart or a quit (`keepWords`) until the bot is made, they
 * are emptied, or that computer is removed. They come back on that engine alone, with the person's
 * own choice of whether the bot asks before changes; "Ask me first" is kept with no words too, so
 * a restart never turns it into the other. `sent`: the name a Create went out with, so one whose
 * answer a quit cut off doesn't come back as a bot still to be made.
 */
type TypedBot = {
  name: string;
  job: string;
  request: string;
  permissions?: CreateChoices["permissions"];
  /** First setup's named choice only. The engine still decides whether free models are enabled. */
  firstOpenCodeModel?: string;
  firstOpenCodeEffort?: string;
};
const typedAt = (on: string) => `engine:${on}|new-bot`;
const typedIn = (draft: unknown): TypedBot => {
  const {
    name = "",
    job = "",
    request = "",
    permissions,
    firstOpenCodeModel,
    firstOpenCodeEffort,
  } = (draft ?? {}) as Partial<TypedBot>;
  return {
    name: name === FIRST_BOT_NAME ? "" : name,
    job,
    request,
    ...(typeof firstOpenCodeModel === "string" && firstOpenCodeModel && { firstOpenCodeModel }),
    ...(typeof firstOpenCodeEffort === "string" && firstOpenCodeEffort && { firstOpenCodeEffort }),
    ...((permissions === "ask" || permissions === "full") && { permissions }),
  };
};
const sameTyped = (a: TypedBot, b: TypedBot) =>
  a.name === b.name &&
  a.job === b.job &&
  a.request === b.request &&
  a.firstOpenCodeModel === b.firstOpenCodeModel &&
  a.firstOpenCodeEffort === b.firstOpenCodeEffort &&
  (a.permissions ?? NEW_BOT_ASKS) === (b.permissions ?? NEW_BOT_ASKS);
function readTyped(on: string): (TypedBot & { sent?: unknown }) | null {
  try {
    const typed = JSON.parse(keptWords(typedAt(on)) || "null") as TypedBot | null;
    return [typed?.name, typed?.job, typed?.request].every((each) => typeof each === "string")
      ? typed
      : null;
  } catch {
    return null;
  }
}
/** The engines whose words from an earlier start this one has read, or written over. */
const taken = new Set<string>();
/** Keeps what was typed for the engine `on`; null ends it. */
export function keepTyped(draft: unknown, on: string | null, sent?: string): void {
  if (on === null) return;
  taken.add(on);
  const typed = typedIn(draft);
  const any =
    typed.firstOpenCodeModel !== undefined ||
    typed.permissions === "ask" ||
    [typed.name, typed.job, typed.request].some((words) => words.trim() !== "");
  const kept = any ? JSON.stringify(sent === undefined ? typed : { ...typed, sent }) : "";
  keepWords(typedAt(on), kept);
}
/**
 * Keeps what was typed for the engine `on` instead of `was`, and answers where it is kept: still
 * for `was` while it isn't known which engine the computer has.
 */
export function moveTyped(
  draft: unknown,
  was: string | null,
  on: string | null,
  sent?: string,
): string | null {
  const at = on ?? was;
  if (at !== was) keepTyped(null, was);
  keepTyped(draft, at, sent);
  return at;
}
/** The bot of `draft` was made on the engine `on`: what was typed goes, unless changed since. */
export function typedMade(draft: unknown, on: string): void {
  const typed = readTyped(on);
  if (typed && sameTyped(typed, typedIn(draft))) keepTyped(null, on);
}
/**
 * What an earlier start left for the engine `on`, once: for the first form that opens there.
 * `bots`: those it has now.
 */
export function takeTyped(
  on: string | null,
  bots: readonly { name: string }[] = [],
): TypedBot | null {
  if (on === null || taken.has(on)) return null;
  taken.add(on);
  const typed = readTyped(on);
  if (typed && !bots.some((bot) => bot.name === typed.sent)) return typedIn(typed);
  if (typed) keepTyped(null, on);
  return null;
}

const creates = new Map<string, CreateAttempt>();
/** The Creates sent and not answered yet, by their ids. */
const going = new Set<string>();
const keptAt = (on: string, first: boolean) => `${first ? "first" : "new"}\n${on}`;

let version = 0;
const listeners = new Set<() => void>();
function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}
export function onCreates(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const createsVersion = () => version;

function keep(attempt: CreateAttempt, first: boolean): CreateAttempt {
  creates.set(keptAt(attempt.on, first), attempt);
  changed();
  return attempt;
}

/** The Create kept for the engine `on`; none for another engine's, or before an engine is known. */
export const keptAttempt = (on: string | null, first = false): CreateAttempt | null =>
  (on === null ? undefined : creates.get(keptAt(on, first))) ?? null;

/** Whether `attempt` still stands: the one kept for its engine, not answered since. */
export const attemptStands = (attempt: CreateAttempt, first = false) =>
  keptAttempt(attempt.on, first)?.id === attempt.id;

/** Whether it was sent and its answer is still to come. */
export const createGoing = (attempt: CreateAttempt) => going.has(attempt.id);
/** Whether it waits to be finished: sent and not answered yet, or its answer was lost. */
export const createWaits = (attempt: CreateAttempt) => attempt.unconfirmed || createGoing(attempt);

/** The connection a try goes on: the engine, the target, and when it connected. */
export const connectionKey = (
  connection: Pick<ConnectionState, "gatewayId" | "target" | "connectedAt">,
) => `${connection.gatewayId}\n${connection.target}\n${connection.connectedAt}`;

/** The window is on the engine `on`: a Create of another goes again once it is back on that one. */
export function createsAway(on: string): void {
  for (const [at, attempt] of creates)
    if (attempt.on !== on && createWaits(attempt)) creates.set(at, { ...attempt, again: true });
  changed();
}

/** The attempt that stands on the engine `on`: none when it was sent to another. */
export const attemptOn = (attempt: CreateAttempt | null, on: string | null) =>
  attempt !== null && attempt.on === on ? attempt : null;

/**
 * The attempt a try sends under on the engine `on`, with the request it sends: the one standing
 * there, or a new one. One whose answer was lost goes with the choices its press made; any other
 * with those of this press.
 */
export function attemptFor(
  standing: CreateAttempt | null,
  request: string,
  listed: readonly string[],
  on: string,
  choices: CreateChoices,
  first = false,
  tried?: string,
): CreateAttempt {
  const own = attemptOn(standing, on);
  const attempt = {
    id: own?.id ?? randomId(),
    unconfirmed: own?.unconfirmed ?? false,
    request,
    listed,
    on,
    choices: own?.unconfirmed ? own.choices : choices,
    ...(own?.made === undefined ? {} : { made: own.made }),
    ...(tried === undefined ? {} : { tried }),
  };
  going.add(attempt.id);
  return keep(attempt, first);
}

/** The attempt sent again by itself, as it stands, with the bots listed as it goes. */
export function goAgain(
  attempt: CreateAttempt,
  listed: readonly string[],
  tried: string,
  first: boolean,
): CreateAttempt {
  const { again: _, ...stands } = attempt;
  going.add(attempt.id);
  return keep({ ...stands, listed, tried }, first);
}

/**
 * Whether the choices a Create was sent with can still be sent: its subscription listed, of the
 * same agent and able to answer, and its model still offered when the agent lists its models, at
 * the cost its press showed.
 * When they can't, a try would make a bot that differs from the one pressed for: none goes.
 */
export function choicesUsable(
  choices: CreateChoices,
  accounts: AccountsState,
  computer: string,
): boolean {
  if (accounts.status !== "ready") return false;
  const account = accounts.accounts.find((each) => each.id === choices.account);
  if (!account || account.provider !== choices.provider || engineState(account, computer) !== null)
    return false;
  const models = modelsOf(withModelsOf(accounts, choices.account), choices.provider);
  return (
    (models.length === 0 || models.some((each) => each.id === choices.model)) &&
    !costChanged(choices, accounts)
  );
}

/** How often, and how long, a bot still being made is looked at before that waits for a connection. */
const MAKING_LOOK_MS = 1_000;
const MAKING_LOOKS = 20;

/**
 * What became of a Create whose answer was lost and that can't go again as it was pressed
 * (`costChanged`): the engine is only asked, by the Create's id, and makes nothing. `made`: the bot
 * it made. `not-made`: it never made one. `later`: not known yet. `never`: this engine can't say.
 */
export async function createBecame(
  bridge: Pick<ClawtrateBridge, "getState" | "invoke">,
  attempt: CreateAttempt,
): Promise<{ made: CreatedBot } | "not-made" | "later" | "never"> {
  const { gatewayId, target } = bridge.getState().connection;
  if (gatewayId !== attempt.on) return "later";
  const read = (): Promise<BotMade> =>
    bridge
      .invoke({ type: "readBotMade", commandId: attempt.id, stamp: { gatewayId, target } })
      .catch(() => ({ kind: "unread" }) as const);
  let became = await read();
  for (let tries = 0; became.kind === "making" && tries < MAKING_LOOKS; tries += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, MAKING_LOOK_MS));
    became = await read();
  }
  if (became.kind === "made") {
    const { botId } = became;
    const createdAt = bridge.getState().bots.find((bot) => bot.id === botId)?.createdAt;
    return { made: { botId, missing: [], ...(createdAt === undefined ? {} : { createdAt }) } };
  }
  if (became.kind === "older") return "never";
  return became.kind === "making" || became.kind === "unread" ? "later" : "not-made";
}

/**
 * Whether a Create can be finished: its choices can still be sent, or its bot was made already, so
 * nothing has to be (`madeAlready`).
 */
export const canFinish = (attempt: CreateAttempt, accounts: AccountsState, computer: string) =>
  attempt.made !== undefined || choicesUsable(attempt.choices, accounts, computer);

/**
 * The bot a Create made, where its choices can't be sent any more: the answer it had stands for
 * the one a try would get. Null while they can: the engine is asked again.
 */
export const madeAlready = (
  attempt: CreateAttempt | null,
  accounts: AccountsState,
  computer: string,
): CreatedBot | null =>
  attempt?.made !== undefined && !choicesUsable(attempt.choices, accounts, computer)
    ? attempt.made
    : null;

/**
 * Whether an unconfirmed Create should be tried again by itself: a bot is listed that wasn't when
 * its last try went, so it may be the one it made. Nothing listed says which Create made a bot, so
 * the try asks the engine, under the Create's own id: the engine answers with the bot that id
 * made, never one matched by name.
 */
export const listedSince = (attempt: CreateAttempt | null, bots: readonly { id: string }[]) =>
  attempt?.unconfirmed === true && bots.some((bot) => !attempt.listed.includes(bot.id));

/**
 * Whether a Create that waits goes again by itself now, on its engine: a bot was listed since
 * (`listedSince`), the engine is on a new connection, or it was left (`again`).
 */
export const comesDue = (
  attempt: CreateAttempt,
  bots: readonly { id: string }[],
  connection: Pick<ConnectionState, "gatewayId" | "target" | "connectedAt">,
) =>
  attempt.again === true ||
  (attempt.tried !== undefined && attempt.tried !== connectionKey(connection)) ||
  (createWaits(attempt) && listedSince({ ...attempt, unconfirmed: true }, bots));

/**
 * What stands after a Create failed: nothing once the engine refused it, so the next press is a
 * new Create; the same attempt when this try never went; marked unconfirmed when the answer was
 * lost, until a later try is answered.
 */
export function attemptAfter(
  attempt: CreateAttempt,
  error: unknown,
  first = false,
): CreateAttempt | null {
  const outcome = createOutcome(error);
  const next =
    outcome === "refused"
      ? null
      : outcome === "unconfirmed"
        ? { ...attempt, unconfirmed: true }
        : attempt;
  if (next === null) {
    attemptDone(attempt, first);
    return null;
  }
  going.delete(attempt.id);
  // The window left its engine while it went: it still goes again.
  const left = keptAttempt(attempt.on, first)?.again === true;
  return keep(left ? { ...next, again: true } : next, first);
}

/** The bot was made, or the Create ended: the next New bot, or first setup, is a new Create. */
export function attemptDone(attempt: CreateAttempt, first = false): void {
  going.delete(attempt.id);
  if (attemptStands(attempt, first)) creates.delete(keptAt(attempt.on, first));
  changed();
}

/**
 * A Create answered where nothing can finish it (the window on another engine, or on a new
 * connection to its own), or left before it was: held as one whose answer was lost, so it goes
 * again on its engine under the same id, and finishes as the press would have. `made`: the bot it
 * was answered with.
 */
export function attemptHeld(
  attempt: CreateAttempt,
  first = false,
  made: CreatedBot | undefined = attempt.made,
): CreateAttempt {
  const { told: _, ...stands } = attempt;
  going.delete(attempt.id);
  return keep(
    { ...stands, unconfirmed: true, again: true, ...(made === undefined ? {} : { made }) },
    first,
  );
}

/** The Create the open New bot holds, by its id: that dialog finishes it, and nothing else does. */
let holder: string | null = null;
export const createHeld = (attempt: CreateAttempt) => holder === attempt.id;

/**
 * New bot, or first setup, holds the Create `attempt` while it is open: the draft it was left with
 * is New bot's again. Returns how it lets go: a Create that still waits keeps its draft with it,
 * so New bot opened on another engine meanwhile starts empty.
 */
export function holdCreate(attempt: CreateAttempt, first: boolean): () => void {
  holder = attempt.id;
  if (!first && attempt.typed !== undefined) takeUp(attempt.typed);
  return () => {
    holder = null;
    const kept = keptAttempt(attempt.on, first);
    if (kept?.id === attempt.id && createWaits(kept)) {
      const typed = recall(first ? firstDraft(attempt.on) : DRAFT) ?? undefined;
      if (!first) remember(DRAFT, null);
      keep({ ...kept, typed }, first);
    } else changed();
  };
}

/**
 * A try of `tried` answered with no dialog there to finish it (#3932, #3931): one its dialog sent
 * before it closed, or one that went by itself (`alone`). The bot made, its request and its unsent
 * words go to it by the shell, which leaves the person where they are. Refused, the shell says so,
 * and New bot opens with what was typed. A lost answer, or any that came with the window on another
 * engine, a refusal too, holds it to go again there; New bot opened on it since does that itself.
 */
export function answeredAway(
  tried: CreateAttempt,
  first: boolean,
  answer: { made: CreatedBot } | { error: unknown },
  now: Pick<ConnectionState, "gatewayId" | "target">,
  alone = false,
  /** Its model's cost changed since the press: its request waits in the bot's message field. */
  changed = false,
): void {
  // What its last press sent: New bot may have been opened, pressed and closed again since.
  const kept = keptAttempt(tried.on, first);
  if (kept?.id !== tried.id) return;
  const made = "made" in answer ? answer.made : undefined;
  if (createHeld(kept)) return void attemptHeld(kept, first, made);
  if ("made" in answer) {
    const { botId, createdAt } = answer.made;
    const request = changed ? "" : kept.request;
    const given =
      now.gatewayId === kept.on &&
      madeAway.give({
        bot: { on: kept.on, botId, made: createdAt },
        ask: firstRequestAsk(botId, request, { gatewayId: kept.on, target: now.target }, kept),
        draft: unsentDraft(botId, request, typedRequest(kept.typed) || kept.request),
      });
    if (!given) return void attemptHeld(kept, first, made);
    attemptDone(kept, first);
    if (first) remember(firstDraft(kept.on), null);
    const { typed } = kept as { typed?: { draft?: unknown } };
    typedMade(typed?.draft ?? typed, kept.on);
    return;
  }
  const { error } = answer;
  if (createOutcome(error) === "refused") {
    const why = error instanceof Error ? error.message : String(error);
    // Sent again under its id, its engine refuses it again, and that is said there.
    const said =
      now.gatewayId === kept.on &&
      failAway(kept, first, createRefusedWords(kept.choices.name, why));
    if (!said) attemptHeld(kept, first);
  } else if (alone) attemptAfter({ ...kept, unconfirmed: true }, error, first);
  else attemptHeld(kept, first);
}

/**
 * A Create no dialog holds ends with no bot: the shell says `why`, and New bot, or first setup,
 * opens with what was typed.
 */
function failAway(attempt: CreateAttempt, first: boolean, why: string): boolean {
  const { on, typed } = attempt;
  if (!createFailed.give({ why, on, first, typed })) return false;
  attemptDone(attempt, first);
  // A card keeps its own words.
  if (typed === undefined || isSuggested(typed)) return true;
  keepTyped((typed as { draft?: unknown }).draft ?? typed, on);
  if (first) remember(firstDraft(on), typed);
  else putBy.push(typed);
  return true;
}

/**
 * A lost Create no dialog holds, whose subscription can't be used any more: the shell says it
 * once, and it never goes by itself. It stands until New bot, which says why, is opened and closed.
 */
export function choiceGoneAway(attempt: CreateAttempt, first: boolean): void {
  const why = choiceGoneAwayWords(attempt.choices.name);
  if (createFailed.give({ why, on: attempt.on, first, waits: attempt.id }))
    keep({ ...attempt, told: true }, first);
}

/**
 * Whether what the shell says of a Create is still so: one it couldn't confirm waits, told, and
 * hasn't gone again or ended since. A refused one stays refused.
 */
export function notMadeStill({ on, first, waits }: NotMade): boolean {
  if (waits === undefined) return true;
  const kept = keptAttempt(on, first);
  return kept?.id === waits && kept.told === true;
}

/**
 * New bot is opened from what the shell said of a Create: with what was typed for that one, never
 * a draft begun since, which is put by. One that still waits brings its own (`holdCreate`), and
 * first setup keeps its own for each engine.
 */
export function openFrom({ first, typed }: NotMade): void {
  if (!first && typed !== undefined) takeUp(typed);
}

/**
 * Words typed in the request field that a press didn't send (#3734): a filled field with Create,
 * which sends nothing; words typed while a Create waited, for the Create that went by itself; an
 * edit made since a Create and ask press. Never sent by itself, they wait in the new bot's message
 * field for a press of their own. None when the field holds what was sent, or nothing.
 */
export type UnsentDraft = { botId: string; text: string };

export function unsentDraft(botId: string, sent: string, field: string): UnsentDraft | undefined {
  return requestGiven(field) && requestText(field) !== requestText(sent)
    ? { botId, text: requestText(field) }
    : undefined;
}

const placed = new WeakSet<UnsentDraft>();

/**
 * The words to put in the message field, once: the first time this carrier is placed, and null
 * every time after, so a conversation drawn again never puts them there twice.
 */
export function placeOnce(draft: UnsentDraft): string | null {
  if (placed.has(draft)) return null;
  placed.add(draft);
  changed();
  return draft.text;
}

/**
 * The first request of a bot made with Create and ask, sent once in its main conversation as soon
 * as it opens, on the connection New bot was read on (`setup-ask.ts`). On the engine its message
 * id comes from the Create's (`attempt`), so the same Create never sends it twice. None for a
 * blank request. Words the press didn't send go apart from it (`unsentDraft`).
 */
export function firstRequestAsk(
  botId: string,
  request: string,
  stamp: GatewayStamp,
  attempt: Pick<CreateAttempt, "id"> | null,
): SetupAsk | undefined {
  const text = requestText(request);
  if (text === "") return undefined;
  const id = attempt ? `${attempt.id}:ask` : randomId();
  return { botId, text, stamp, state: "send", id, request: true };
}

/**
 * A bot as its engine made it (#3734): that engine (`on`), the bot's id, and when the engine made
 * it (`made`). A held Create's bot and a kept ask's bot are this one only.
 */
export type MadeBot = { on: string | null; botId: string; made: number | undefined };

/** What the window holds that says which bots there are, and on which engine. */
export type Listing = {
  connection: Pick<ConnectionState, "gatewayId">;
  bots: readonly Pick<Bot, "id" | "createdAt">[];
  discovery: Pick<DiscoveryState, "botsRead">;
};

/**
 * Where `bot` stands in the window now: the one check a held Create and a kept ask go through
 * before either is offered or sent (#3734). `here`: the window is on its engine, with that
 * engine's list, which lists it as it was made. `other`: that list has no such bot: it was
 * removed, or another was made under its id. `unknown`: the window isn't on its engine's list.
 * Only `here` is ever sent to. Where a gateway keeps no record of when it made a bot (`made`
 * unknown), its id alone is matched.
 */
export function madeBotNow(bot: MadeBot, now: Listing): "here" | "other" | "unknown" {
  const read = now.discovery.botsRead?.gatewayId ?? now.connection.gatewayId;
  if (bot.on !== now.connection.gatewayId || read !== bot.on) return "unknown";
  return now.bots.some(
    (each) => each.id === bot.botId && (bot.made === undefined || each.createdAt === bot.made),
  )
    ? "here"
    : "other";
}

/** The bot `botId` as the window lists it now, on its engine: what an ask taken now is for. */
export const madeBotOf = (botId: string, on: string | null, now: Listing): MadeBot => ({
  on,
  botId,
  made: now.bots.find((each) => each.id === botId)?.createdAt,
});

/** Words the shell holds for a new bot's message field, with the bot they are for. */
export type HeldDraft = { draft: UnsentDraft; bot: MadeBot };

/**
 * The words held once a bot is made with some unsent (`draft`): each bot's own, on its engine,
 * until they are put in its message field (`placeOnce`). Another bot made never clears them.
 */
export const draftTaken = (
  held: readonly HeldDraft[],
  draft: UnsentDraft,
  bot: MadeBot,
): HeldDraft[] => [
  ...held.filter(
    (each) => !placed.has(each.draft) && !(each.bot.on === bot.on && each.bot.botId === bot.botId),
  ),
  { draft, bot },
];

/**
 * The words for the main conversation of `botId` now: only the bot they were typed for, listed on
 * its engine as it was made (`madeBotNow`). A bot made again under its id gets none.
 */
export const draftHere = (
  held: readonly HeldDraft[],
  botId: string | undefined,
  now: Listing,
): UnsentDraft | null =>
  held.find((each) => each.bot.botId === botId && madeBotNow(each.bot, now) === "here")?.draft ??
  null;

/**
 * An ask the shell holds for a bot's main conversation, with the bot it is for. `away`: that bot
 * was made with New bot closed, so its conversation isn't opened, and the ask goes without it.
 */
export type HeldAsk = { ask: SetupAsk; bot: MadeBot; away?: true };

/** A bot made once New bot was closed: its first request and its unsent words, for the shell. */
export type MadeAway = { bot: MadeBot; ask: SetupAsk | undefined; draft: UnsentDraft | undefined };

/**
 * A Create that failed once New bot was closed: what is said, its engine, where it is said, and
 * whether it was first setup's. `typed`: the draft it was refused with. `waits`: the id of one that
 * couldn't be confirmed and still stands.
 */
export type NotMade = {
  why: string;
  on: string;
  first: boolean;
  typed?: unknown;
  waits?: string;
};

/** Whoever takes what a closed New bot leaves, one at a time; `give` is false when none takes it. */
function taker<T>() {
  let taking: ((given: T) => boolean) | null = null;
  return {
    set(take: (given: T) => boolean): () => void {
      taking = take;
      return () => {
        if (taking === take) taking = null;
      };
    },
    give: (given: T) => taking?.(given) ?? false,
  };
}

/** The shell, for a bot made with New bot closed (#3932). */
export const madeAway = taker<MadeAway>();
/** The shell, for a Create that failed with New bot closed (#3931). */
export const createFailed = taker<NotMade>();

/**
 * What the shell holds once a bot is made, or asked from its Settings (`ask`, none for a bot made
 * with nothing to send). A first request that wasn't sent yet stays, for its engine and bot, until
 * it goes or the person takes it away: neither another bot nor an ask to set its own bot up clears
 * it (#4436), only a newer request for that bot. Any other ask gives way, as the one ask held
 * always did.
 */
export function askTaken(held: readonly HeldAsk[], ask: SetupAsk | null, bot: MadeBot): HeldAsk[] {
  const kept = held.filter(
    (each) =>
      each.ask.request === true &&
      !(ask?.request && each.bot.on === bot.on && each.bot.botId === bot.botId),
  );
  return ask ? [...kept, { ask, bot }] : kept;
}

/**
 * The ask held for `botId` that the window may offer now: only while its bot is `here`
 * (`madeBotNow`). One for a bot removed, or made again under its id, is never offered. A bot can
 * have its first request and an ask to set up: one still to send goes first, once none is on its
 * way, and otherwise the request is the one offered.
 */
export function heldAskFor(held: readonly HeldAsk[], now: Listing, botId: string): HeldAsk | null {
  const its = held.filter(
    (each) => each.bot.botId === botId && madeBotNow(each.bot, now) === "here",
  );
  const next = its.some((each) => each.ask.state === "sending")
    ? undefined
    : its.find((each) => each.ask.state === "send");
  return next ?? its.find((each) => each.ask.request === true) ?? its[0] ?? null;
}

/** What is held once the ask `was` became `now`: let go once sent (null). */
export const askBecame = (held: readonly HeldAsk[], was: SetupAsk, now: SetupAsk | null) =>
  now === null
    ? held.filter((each) => each.ask !== was)
    : held.map((each) => (each.ask === was ? { ...each, ask: now } : each));

/**
 * Whether words of a new bot's first request wait where only this window's memory has them, so a
 * restart would lose them: an ask not sent, words not yet in the bot's message field, or a request
 * whose Create waits to go again. Not one on its way, which the app counts itself, nor one nobody
 * can send any more: its computer isn't listed, or its bot isn't there as it was made.
 */
export function requestWaits(
  asks: readonly HeldAsk[],
  drafts: readonly HeldDraft[],
  now: Listing & { botHomes?: readonly BotHome[] },
): boolean {
  const homes = now.botHomes ?? [{ gatewayId: now.connection.gatewayId }];
  const known = homes.every(({ gatewayId }) => typeof gatewayId === "string");
  const listed = (on: string | null) => !known || homes.some(({ gatewayId }) => gatewayId === on);
  const opens = (bot: MadeBot) => {
    if (!listed(bot.on)) return false;
    // Another computer's own list, read since it connected, says it as well as the one in use.
    const there = now.botHomes?.find(
      (home) => !home.current && home.gatewayId === bot.on && home.connected && home.tasksRead,
    );
    const at = there && {
      connection: { gatewayId: bot.on },
      bots: there.bots,
      discovery: { botsRead: null },
    };
    return madeBotNow(bot, at ?? now) !== "other";
  };
  return (
    asks.some(({ ask, bot }) => ask.request && ask.state !== "sending" && opens(bot)) ||
    drafts.some(({ draft, bot }) => !placed.has(draft) && opens(bot)) ||
    [...creates.values()].some(
      (attempt) =>
        attempt.unconfirmed &&
        !createGoing(attempt) &&
        [attempt.request, typedRequest(attempt.typed)].some(requestGiven) &&
        listed(attempt.on),
    )
  );
}
