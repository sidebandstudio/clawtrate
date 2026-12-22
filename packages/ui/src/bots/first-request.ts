// New bot's optional first request (#3734), and first setup's: something for the new bot to do
// now, apart from its job (what it does over time, kept as its instructions) and from the
// subscription it runs on. Create makes the bot and sends nothing; Create and ask makes it and
// sends the request, exactly as written, once, in its main conversation. A Create whose answer was
// lost is tried again under the same id, so the engine answers it with the bot it made, never a
// second one; a try that goes by itself sends what its press sent, never an edit made since. Every
// try of it goes to the engine its press sent it to, with what that press chose to create.

import {
  CHANGED_WHILE_CHOOSING,
  HostReplyLost,
  MAX_MESSAGE_CHARS,
  randomId,
  type AccountsState,
  type Bot,
  type ConnectionState,
  type DiscoveryState,
  type GatewayStamp,
  type StarterBotId,
} from "@clawtrate/core";
import { recall, remember } from "./memory.ts";
import { engineState, modelsOf } from "./words.ts";
import type { SetupAsk } from "./setup-ask.ts";

export const FIRST_REQUEST = "First request";
export const FILL_EXAMPLE = "Fill in an example";
/** The one example a press fills in: useful whatever the bot's job is, and safe to send as is. */
export const FIRST_REQUEST_EXAMPLE =
  "Tell me what you'll do first and what you need from me to start. Keep it short.";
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
  `Couldn't confirm ${bot} was made. Try again: if it was, ${bot} opens and no second one is made.`;

/** Said there instead while the subscription or model that Create was sent with can't be used. */
export const choiceGoneWords = (bot: string) =>
  `Couldn't confirm ${bot} was made, and the subscription it was sent with can't be used now. Nothing more was sent. Close this, and check your bots for ${bot} before you make it again.`;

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
  effort: string | null;
  job?: string;
  /** Ask before changes. */
  permissions: "full" | "ask";
  /** First setup's starter bots, made once the bot is. */
  starters?: readonly StarterBotId[];
};

/**
 * One Create, from its first press until the engine's answer is known: its id, which every try
 * sends, and whether an answer was lost (`unconfirmed`). Kept until the app quits, as the draft
 * is, so a dialog closed while it waits tries the same Create when it opens again: only on the
 * engine it was sent to (`on`, that engine's id), and only while the window stays on that engine.
 * Once it is on another, the Create ends there (`createsLeftFor`). New bot's and first setup's
 * (`first`) are kept apart, one each.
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
};

const KEPT = "new-bot-create";
const FIRST_KEPT = "first-bot-create";
const keptAt = (first: boolean) => (first ? FIRST_KEPT : KEPT);

/** The Create kept for the engine `on`; none for another engine's, or before an engine is known. */
export function keptAttempt(on: string | null, first = false): CreateAttempt | null {
  const kept = recall<CreateAttempt>(keptAt(first));
  return on !== null && kept?.on === on ? kept : null;
}

/** Whether `attempt` still stands: the one kept, not ended by a switch or answered since. */
export const attemptStands = (attempt: CreateAttempt, first = false) =>
  recall<CreateAttempt>(keptAt(first))?.id === attempt.id;

/**
 * The window is on the engine `on`: a Create sent to another engine, New bot's or first setup's,
 * ends here, whatever its answer (#3734). Nothing is tried, offered or sent for it later, on any
 * engine. New bot's words and choices stay in its own draft; first setup's go nowhere else.
 */
export function createsLeftFor(on: string): void {
  for (const which of [false, true]) {
    const kept = recall<CreateAttempt>(keptAt(which));
    if (kept !== null && kept.on !== on) remember(keptAt(which), null);
  }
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
): CreateAttempt {
  const own = attemptOn(standing, on);
  const attempt = {
    id: own?.id ?? randomId(),
    unconfirmed: own?.unconfirmed ?? false,
    request,
    listed,
    on,
    choices: own?.unconfirmed ? own.choices : choices,
  };
  remember(keptAt(first), attempt);
  return attempt;
}

/**
 * Whether the choices a Create was sent with can still be sent: its subscription listed, of the
 * same agent and able to answer, and its model still offered when the agent lists its models.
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
  const models = modelsOf(accounts, choices.provider);
  return models.length === 0 || models.some((each) => each.id === choices.model);
}

/**
 * Whether an unconfirmed Create should be tried again by itself: a bot is listed that wasn't when
 * its last try went, so it may be the one it made. Nothing listed says which Create made a bot, so
 * the try asks the engine, under the Create's own id: the engine answers with the bot that id
 * made, never one matched by name.
 */
export const listedSince = (attempt: CreateAttempt | null, bots: readonly { id: string }[]) =>
  attempt?.unconfirmed === true && bots.some((bot) => !attempt.listed.includes(bot.id));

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
  remember(keptAt(first), next);
  return next;
}

/**
 * The bot was made, or the Create ended: the next New bot, or first setup, is a new Create. Only
 * the Create with this id ends: a late answer for an older one leaves a newer one standing.
 */
export function attemptDone(attempt: Pick<CreateAttempt, "id">, first = false): void {
  if (recall<CreateAttempt>(keptAt(first))?.id === attempt.id) remember(keptAt(first), null);
}

/**
 * A Create answered while the window is on its engine, on a connection the dialog can't finish it
 * on (a reconnect to that same engine): held as one whose answer was lost, so New bot sends it
 * again there under the same id, and finishes it as the press would have.
 */
export function attemptHeld(attempt: CreateAttempt, first = false): CreateAttempt {
  const held = { ...attempt, unconfirmed: true };
  remember(keptAt(first), held);
  return held;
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
    (each) =>
      !placed.has(each.draft) && !(each.bot.on === bot.on && each.bot.botId === bot.botId),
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
/** New bot opened again on a Create still waiting, by the Create's id: it finishes it itself. */
export const createAnswered = taker<string>();

/**
 * What the shell holds once a bot is made, or asked from its Settings (`ask`, none for a bot made
 * with nothing to send): `ask` in place of that bot's own on that engine. A first request that
 * wasn't sent yet stays, for its engine and bot, until it goes: another bot never clears it. Any
 * other ask gives way, as the one ask held always did.
 */
export function askTaken(held: readonly HeldAsk[], ask: SetupAsk | null, bot: MadeBot): HeldAsk[] {
  const kept = held.filter(
    (each) =>
      each.ask.request === true && !(ask && each.bot.on === bot.on && each.bot.botId === bot.botId),
  );
  return ask ? [...kept, { ask, bot }] : kept;
}

/**
 * The ask held for `botId` that the window may offer now: only while its bot is `here`
 * (`madeBotNow`). One for a bot removed, or made again under its id, is never offered.
 */
export const heldAskFor = (held: readonly HeldAsk[], now: Listing, botId: string) =>
  held.find((each) => each.bot.botId === botId && madeBotNow(each.bot, now) === "here") ?? null;

/** What is held once the ask `was` became `now`: let go once sent (null). */
export const askBecame = (held: readonly HeldAsk[], was: SetupAsk, now: SetupAsk | null) =>
  now === null
    ? held.filter((each) => each.ask !== was)
    : held.map((each) => (each.ask === was ? { ...each, ask: now } : each));
