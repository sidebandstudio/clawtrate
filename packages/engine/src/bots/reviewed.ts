// What a person saw a bot would run on, as one choice: the computer, the agent, the subscription,
// the whole model id, the effort and whether it asks before changes. Create, a move to another
// subscription and each bot of an import carry it, and this one check holds them to it where the bot
// is made or moved. Whatever of it is gone or changed by then, no bot is made on something else: the
// refusal says what changed, and the person looks again. A request that carries none is decided as
// before: an app from before sends none.
import { freeModelLine } from "@clawtrate/agents";
import { shownList } from "../agents/models.ts";
import type { StateView } from "../types.ts";
import type { Command, Decider, Payload } from "../types.ts";
import type { BotRow } from "./record.ts";
import {
  AGENT_NAMES,
  CHOICE_REQUIRED,
  isOffered,
  REVIEW_AGAIN,
  type ReviewedStart,
} from "../wire/frames.ts";

const isObject = (value: unknown): value is Payload =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** The choice as it was sent; undefined for anything that isn't one whole. */
export function reviewedOf(value: unknown): ReviewedStart | undefined {
  if (!isObject(value)) return undefined;
  const { engine, agent, subscription, model, effort, permissions, note, unlisted } = value;
  if (!isText(engine) || !isOffered(agent) || !isText(subscription)) return undefined;
  if (!(model === null || isText(model)) || !(effort === null || isText(effort))) return undefined;
  if (permissions !== "full" && permissions !== "ask") return undefined;
  if (!(note === undefined || typeof note === "string")) return undefined;
  if (!(unlisted === undefined || (unlisted === true && model !== null))) return undefined;
  return {
    ...{ engine, agent, subscription, model, effort, permissions },
    ...(note === undefined ? {} : { note }),
    ...(unlisted === undefined ? {} : { unlisted }),
  };
}

/** A bot's agent as an import names it, with what the person saw when it says that. */
export function importChoice(choice: unknown): { agent: unknown; reviewed?: ReviewedStart } {
  if (!isObject(choice)) return { agent: choice };
  const reviewed = reviewedOf(choice);
  return reviewed === undefined ? { agent: undefined } : { agent: reviewed.agent, reviewed };
}

/** Where a choice is checked: this engine, and what it last found of a subscription's sign-in. */
export interface ReviewedAt {
  engine(): string;
  /** Its program was found signed out, or gone; false while nothing is known. */
  signedOut(subscription: string): boolean;
}

/** What of `reviewed` is gone or changed, said for the person; undefined while all of it stands. */
export function reviewedChange(
  state: StateView,
  reviewed: ReviewedStart,
  at: ReviewedAt,
  /** For a move: whether the bot asks before changes now. */
  permissions: ReviewedStart["permissions"] = reviewed.permissions,
): string | undefined {
  const { agent, model, effort, note } = reviewed;
  const name = AGENT_NAMES[agent];
  if (reviewed.engine !== at.engine()) return "This was chosen for another computer.";
  const subscription = state.subscription(reviewed.subscription);
  if (subscription === undefined || subscription.agent !== agent)
    return `The ${name} subscription that was chosen isn't here any more.`;
  if (subscription.homeChanged || at.signedOut(subscription.id))
    return `${name} isn't signed in any more on the subscription that was chosen.`;
  if (permissions !== reviewed.permissions)
    return "Whether the bot asks before changes was changed since.";
  // A named subscription with no list of its own runs on its agent's.
  const own = state.subscriptionState(subscription.id)?.models;
  const { models, modelsListed } = shownList(own ?? state.subscriptionState(agent)?.models, null);
  const listed = models.find((each) => (model === null ? each.isDefault : each.id === model));
  if (model === null) {
    // Only an agent that needs none chosen starts on its own pick, whichever that is by then.
    if (CHOICE_REQUIRED[agent] && models.length > 0) return `${name} lists its models now.`;
  } else if (
    listed === undefined &&
    reviewed.unlisted !== true &&
    // With no list ever read, an agent that needs no model chosen has said none is gone.
    (modelsListed || CHOICE_REQUIRED[agent])
  )
    return `${name} no longer lists ${model}.`;
  else {
    const now =
      listed === undefined && agent === "opencode" ? freeModelLine({ id: model }) : listed?.note;
    if (now !== note) return `What ${name} says ${model} costs has changed.`;
  }
  if (effort !== null && listed !== undefined && !listed.efforts.includes(effort))
    return `${model ?? name} no longer takes the effort that was chosen.`;
  return undefined;
}

/**
 * Whether a source an import names has its bot here, which keeps what it runs on. One being removed
 * is leaving: the import waits for that, and makes a new one.
 */
export function isHere(state: StateView, source: unknown): boolean {
  const botId = state.botOfSource(String(source));
  return (
    botId !== undefined && state.bot(botId)?.status !== "removed" && !state.botWorkWaiting(botId)
  );
}

/** Each choice a command makes a bot on, with how the bot stands where it moves one. */
function choicesOf(
  state: StateView,
  { kind, payload }: Command,
): { choice: unknown; bot?: BotRow | undefined }[] {
  if (kind === "bot.create") return [{ choice: payload.reviewed }];
  if (kind === "bot.update")
    return [{ choice: payload.reviewed, bot: state.bot(String(payload.botId)) }];
  if (kind === "import.bot")
    return state.botOfSource(String(payload.source)) === undefined
      ? [{ choice: isObject(payload.agent) ? payload.agent : undefined }]
      : [];
  // An import, before any of its bots is made. One already here keeps what it runs on.
  const { agent, bots } = payload;
  if (!isObject(agent) || !Array.isArray(bots)) return [];
  return bots
    .filter((source) => !isHere(state, source))
    .map((source) => ({ choice: isObject(agent[source]) ? agent[source] : undefined }));
}

/**
 * `decide`, held to what the person saw: refused with what changed, and otherwise given the choice
 * itself, so that no field beside it can say anything else.
 */
export const asReviewed =
  (decide: Decider, at: ReviewedAt): Decider =>
  (state, command, newId) => {
    let decided = command;
    for (const { choice, bot } of choicesOf(state, command)) {
      if (choice === undefined) continue;
      const reviewed = reviewedOf(choice);
      if (reviewed === undefined) {
        // An import says so itself, as of any agent it can't read.
        if (command.kind.startsWith("import.")) continue;
        return { refused: "That choice can't be read." };
      }
      const changed = reviewedChange(state, reviewed, at, bot?.permissions);
      if (changed !== undefined) return { refused: `${changed} ${REVIEW_AGAIN}` };
      if (command.kind !== "bot.create" && command.kind !== "bot.update") continue;
      const { agent, subscription, model, effort, permissions } = reviewed;
      const { reviewed: _, ...rest } = command.payload;
      decided = {
        ...command,
        payload: {
          ...{ ...rest, agent, subscription, model, effort },
          ...(command.kind === "bot.create" && { permissions }),
        },
      };
    }
    return decide(state, decided, newId);
  };
