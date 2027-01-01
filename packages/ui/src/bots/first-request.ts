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
  ENGINE_AWAY,
  HostReplyLost,
  MADE_THEN_REMOVED,
  CONNECTION_CHANGED,
  MAX_MESSAGE_CHARS,
  STARTER_BOTS,
  withModelsOf,
  type AccountsState,
  type BotTeamPress,
  type CreatedBot,
  type GatewayStamp,
  type ReviewedStart,
  type StarterBotId,
} from "@clawtrate/core";
import { sentText } from "../menu-rows.ts";
import { modelsOf } from "./words.ts";

export const FIRST_REQUEST = "First request";
export const FILL_EXAMPLE = "Fill in an example";
/** The example a press fills in for a job of the person's own: safe to send as is. */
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
/** The example New bot and a new bot's empty chat fill in, for the bot's job. */
export function chatExample(job: string | null | undefined): string {
  if (!job) return NO_JOB_EXAMPLE;
  const starter = STARTER_BOTS.find((each) => each.job === job);
  return starter ? STARTER_EXAMPLES[starter.id] : FIRST_REQUEST_EXAMPLE;
}
export const CREATE = "Create";
export const CREATE_AND_ASK = "Create and ask";
export const CREATE_ONLY = "Create only";
/** As long as a message the composer sends. */
export const MAX_FIRST_REQUEST_CHARS = MAX_MESSAGE_CHARS;

export const requestPlaceholder = (bot: string) => `Something for ${bot} to do now`;

/**
 * The line under the field: what each button sends. `plain`: the button when the field is empty.
 * `count`: the bots this Create makes, first setup's starters with it; only `bot` is asked.
 */
export const requestLine = (bot: string, request: string, plain = CREATE, count = 1) =>
  count > 1
    ? requestGiven(request)
      ? `Create ${count} and ask sends this to ${bot} once. The others get nothing.`
      : "Optional. Leave it empty and nothing is sent."
    : requestGiven(request)
      ? `${CREATE_AND_ASK} sends this to ${bot} once. ${CREATE_ONLY} doesn't.`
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
/** Why a Create ended with no bot, when the look at its subscription ended with no result. */
export const NOT_CHECKED =
  "Its subscription couldn't be checked. Check it again, or choose another.";
/** In short, by the shell once New bot is closed: New bot, opened from there, says the rest. */
export const choiceGoneAwayWords = (bot: string) =>
  `Couldn't confirm ${bot} was made. Check your bots before you make it again.`;

/** The new bot's chat, when its first request couldn't be sent: the request is kept, to send. */
export const requestNotSentWords = (bot: string) => `Your first request to ${bot} wasn't sent.`;
export const sendRequestWords = (bot: string) => `Ask ${bot}`;

/** What is sent: the request as the field shows it, without the blank lines around it. */
export const requestText = (request: string) => sentText([], request);
export const requestGiven = (request: string) => request.trim() !== "";

/**
 * What a failed Create says of the bot. `unconfirmed`: it may have been made (the answer was
 * lost, or the first Create still waits). `not-sent`: this Create never reached the engine.
 * `refused`: the engine answered, and made nothing by it. The web host passes only an error's words,
 * so the words decide too.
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
    words.includes(ENGINE_AWAY) ||
    words.includes("Not connected to the preview host") ||
    words.includes(CHANGED_WHILE_CHOOSING) ||
    words.includes(CONNECTION_CHANGED)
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
  /** All of it as its press showed it, which the engine holds the bot to (`reviewedStart`). */
  reviewed?: ReviewedStart | undefined;
  effort: string | null;
  job?: string;
  instructions?: string;
  /** Ask before changes. */
  permissions: "full" | "ask";
  /** The picture, as it was drawn for its first try; none for the one its id gives. */
  avatar?: string | null;
  /** First setup's starter bots, made once the bot is. */
  starters?: readonly StarterBotId[];
  /** The card New bot was opened from, on the engine this goes to: a bot's suggestion. */
  proposal?: BotTeamPress;
};

/**
 * Whether the model a Create was sent with now costs other than its press showed, under the same id.
 * Its request was written for the one shown: nothing of it goes by itself any more, and no bot is
 * made on it without another press.
 */
export function costChanged(choices: CreateChoices, accounts: AccountsState): boolean {
  const { reviewed } = choices;
  const models = modelsOf(withModelsOf(accounts, choices.account), choices.provider);
  const row = models.find((each) => each.id === reviewed?.model);
  return row !== undefined && row.note !== reviewed?.note;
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
  ...(choices.instructions === undefined ? {} : { instructions: choices.instructions }),
  permissions: choices.permissions,
  ...(choices.reviewed && { reviewed: choices.reviewed }),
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
  /** The form it was pressed in, by its id (`bot-forms.ts`): what is kept of it is found by that. */
  form?: string | undefined;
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
  /** Why its engine was asked to close its id (`endLost`): it never goes again, and is only asked about. */
  ending?: string;
  /** The bot its engine answered with, where nothing could finish it: no longer in doubt. */
  made?: CreatedBot;
  /** While no dialog holds it: New bot's draft, or first setup's, as it was left. */
  typed?: unknown;
};

/** What New bot's draft and first setup's are kept under (`memory.ts`). */
export const DRAFT = "new-bot";
/** First setup's, one for each engine. */
export const firstDraft = (on: string | null) => `first-bot\n${on}`;

/** A new bot as a bot suggested it: its card, and the engine `on` that has the card. */
export type SuggestedBot = {
  name: string;
  job: string;
  proposal: BotTeamPress;
  on: string | null;
};
