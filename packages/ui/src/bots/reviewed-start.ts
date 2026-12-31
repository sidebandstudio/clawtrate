// What the person sees a bot would run on, as one choice: the computer, the agent, the subscription,
// the whole model id, the effort and whether it asks before changes. New bot, first setup, Runs on
// and bringing bots over all send it, and the engine makes or moves the bot on exactly that, or says
// what changed (`bots/reviewed.ts` there). Then the person looks again: nothing is chosen for them.
import { freeModelLine } from "@clawtrate/agents/opencode-free";
import {
  DEFAULT_MODEL,
  withModelsOf,
  type AccountsState,
  type BotBinding,
  type CatalogModel,
  type ClawtrateState,
  type EngineAgentKind,
  type GatewayAccount,
  type ReviewedStart,
} from "@clawtrate/core";
import { refusalWords } from "../live.ts";
import { agentName, RUNS_ON_WORDS, subscriptionName } from "./runs-on-words.ts";
import { effortFor, firstModel, modelsOf } from "./words.ts";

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

/**
 * How hard a bot thinks once it is moved to `account`, of the agent it has, with its model kept:
 * the level shown beside the press, and the one it sends. The bot's own where that subscription's
 * model takes it, else the one the effort menu shows there. With no models known there, or not its
 * model, nothing says that its own is gone.
 */
export function movedEffort(
  accounts: AccountsState,
  account: GatewayAccount,
  { model, effort }: { model: string | null; effort: string | null },
): string | null {
  const rows = modelsOf(withModelsOf(accounts, account.id), account.provider);
  if (rows.every((each) => each.id === DEFAULT_MODEL && each.levels.length === 0)) return effort;
  const row = rows.find((each) => each.id === model);
  if (row === undefined && model !== null && model !== DEFAULT_MODEL) return effort;
  return effortFor(row, effort);
}

/**
 * How the bot's model stands on `account`, of the agent it has, where that doesn't list it: `gone`
 * where the subscription it is on does, so it is one that is listed. Where neither does, it was
 * typed, or it was listed once: nothing says which, so the person is asked (`ask`). Undefined where
 * it is listed, or nothing is known to be.
 */
export function leftOut(
  accounts: AccountsState,
  account: GatewayAccount,
  binding: BotBinding,
): "gone" | "ask" | undefined {
  const { provider, model } = binding;
  if (account.provider !== provider || model === null || model === DEFAULT_MODEL) return undefined;
  const on = (id: string | null) => modelsOf(withModelsOf(accounts, id), provider);
  const there = on(account.id);
  const known =
    binding.modelChoice !== undefined || there.some((each) => each.id !== DEFAULT_MODEL);
  if (!known || there.some((each) => each.id === model)) return undefined;
  return on(binding.account).some((each) => each.id === model) ? "gone" : "ask";
}

/**
 * What a bot moved to `account` starts on there where its own model is `gone`, and the line to say
 * before the press, for a move that asks for no model (iPhone). Null where it keeps its own.
 */
export function startInstead(
  accounts: AccountsState,
  account: GatewayAccount,
  binding: BotBinding,
  { bot, held }: { bot: string; held: boolean },
): { model: string; effort: string | null; line: string } | null {
  if (leftOut(accounts, account, binding) !== "gone") return null;
  const { provider } = account;
  const offered = withModelsOf(accounts, account.id);
  const row = rowOf(offered, provider, firstModel(offered, provider, false, held));
  const own = rowOf(withModelsOf(accounts, binding.account), provider, binding.model);
  if (row === undefined || own === undefined) return null;
  const starts =
    row.id === DEFAULT_MODEL
      ? (row.today ?? `the model ${agentName(account)} picks`)
      : (row.name ?? row.id);
  return {
    model: row.id,
    effort: effortFor(row, binding.effort),
    line: RUNS_ON_WORDS.modelInstead(
      subscriptionName(account, accounts.accounts),
      own.name ?? own.id,
      bot,
      starts,
    ),
  };
}

const rowOf = (accounts: AccountsState, provider: string, model: string | null) =>
  modelsOf(accounts, provider).find((each) => each.id === model);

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
  // Off its list and not typed, a model is one its agent no longer has: the engine says so.
  const unlisted = listed === undefined && typed === true;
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
