// What the person sees a bot would run on, as one choice: the computer, the agent, the subscription,
// the whole model id, the effort and whether it asks before changes. New bot, first setup, Runs on
// and bringing bots over all send it, and the engine makes or moves the bot on exactly that, or says
// what changed (`bots/reviewed.ts` there). Then the person looks again: nothing is chosen for them.
import { freeModelLine } from "@clawtrate/agents/opencode-free";
import {
  DEFAULT_MODEL,
  withModelsOf,
  type CatalogModel,
  type ClawtrateState,
  type EngineAgentKind,
  type ReviewedStart,
} from "@clawtrate/core";
import { refusalWords } from "../live.ts";
import { modelsOf } from "./words.ts";

/** Ends each of the engine's refusals of a choice that is gone or changed (held equal by a test). */
export const REVIEW_AGAIN = "Look again before you choose.";
/** The engine's sentences when `said` is such a refusal, without what a host puts before them. */
export const changedSince = (said: string): string | undefined =>
  said.includes(REVIEW_AGAIN) ? refusalWords(said) : undefined;

/** A model of OpenCode's own that its list doesn't have, as it is typed: nothing says its price. */
export function typedModel(provider: string | null, model: string | null) {
  const note = provider === "opencode" && model !== null ? freeModelLine({ id: model }) : undefined;
  if (note === undefined) return undefined;
  const row: CatalogModel = {
    ...{ provider: provider!, id: model!, name: model, available: true, note },
    ...{ levels: [], defaultLevel: null },
  };
  return row;
}

/** What is on screen for a bot: `typed` where the person wrote a model the list doesn't have. */
export type OnScreen = {
  account: string;
  provider: string;
  model: string;
  effort: string | null;
  permissions: ReviewedStart["permissions"];
  typed?: boolean;
};

/** The same as the one choice it is sent as; undefined where no engine holds a bot to one. */
export function reviewedStart(
  { connection, accounts }: Pick<ClawtrateState, "connection" | "accounts">,
  { account, provider, model, effort, permissions, typed }: OnScreen,
): ReviewedStart | undefined {
  if (connection.engine !== true || connection.gatewayId === null) return undefined;
  const rows = modelsOf(withModelsOf(accounts, account), provider);
  // An agent's own pick, where it needs one chosen, is the model that pick is as this is read.
  const exact = rows.find((each) => each.id === model)?.startingModelId ?? model;
  const listed = rows.find((each) => each.id === exact);
  // Off its list and not typed, a model of OpenCode's is one it no longer has.
  const unlisted = listed === undefined && (typed === true || provider !== "opencode");
  const note = (listed ?? (unlisted ? typedModel(provider, exact) : undefined))?.note;
  const none = exact === DEFAULT_MODEL;
  return {
    ...{ engine: connection.gatewayId, agent: provider as EngineAgentKind },
    subscription: account.slice(provider.length + 1),
    model: none ? null : exact,
    ...{ effort, permissions },
    ...(!none && note !== undefined && { note }),
    ...(!none && unlisted && { unlisted: true as const }),
  };
}
