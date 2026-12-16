// Who the theme designer can ask: the person's own subscriptions the engine says can answer a
// question, Claude Code's and Codex's first, each with the models it offers. What was
// chosen is remembered on this device as `clawtrate.themeDesigner`: a subscription and a model.

import type {
  AccountsState,
  AskableSubscriptions,
  ClawtrateBridge,
  ClawtrateState,
} from "@clawtrate/core";
import { ENGINE_AGENT_NAMES } from "../../bots/words.ts";
import { readPreference, writePreference } from "../../preferences.ts";

export type AskableModel = { id: string; name: string };
export type Askable = {
  subscription: string;
  /** How the person knows it: its agent, and a named subscription's own name after it. */
  name: string;
  models: AskableModel[];
};
export type Choice = { subscription: string; model: string };

const PREFERENCE = "themeDesigner";
/** The engine's stand-in for an agent's own default model: a question names a real one. */
const DEFAULT_MODEL = "default";
const AGENT_ORDER = ["claude", "codex"];

const rank = (agent: string) => {
  const at = AGENT_ORDER.indexOf(agent);
  return at === -1 ? AGENT_ORDER.length : at;
};

function plainObject(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function modelList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (model) =>
        plainObject(model) &&
        typeof model.provider === "string" &&
        typeof model.id === "string" &&
        (model.name === null || typeof model.name === "string"),
    )
  );
}

/** Snapshots cross the bridge by value. Only a fresh accounts read or connection needs a lookup. */
export function askableKey({ connection, accounts }: ClawtrateState): string {
  return JSON.stringify([
    connection.gatewayId,
    connection.connectedAt,
    connection.status,
    accounts.readAt,
  ]);
}

/** A host without the call can return nothing instead of refusing it. Neither enables the designer. */
export async function readAskableSubscriptions(
  bridge: ClawtrateBridge,
): Promise<AskableSubscriptions | null> {
  try {
    const answer = await bridge.invoke({ type: "listAskableSubscriptions" });
    if (!plainObject(answer)) return null;
    const { subscriptions, ownModels } = answer;
    if (!Array.isArray(subscriptions) || !subscriptions.every((id) => typeof id === "string"))
      return null;
    if (
      ownModels !== undefined &&
      (!plainObject(ownModels) || !Object.values(ownModels).every(modelList))
    )
      return null;
    return answer;
  } catch {
    return null;
  }
}

/** The subscriptions `askable` names that the accounts list, with their own models or their agent's. */
export function askableOf(
  accounts: AccountsState,
  { subscriptions, ownModels }: AskableSubscriptions,
): Askable[] {
  return accounts.accounts
    .filter(
      (account) =>
        account.subscription !== undefined && subscriptions.includes(account.subscription),
    )
    .map((account, index) => ({ account, index }))
    .sort((a, b) => rank(a.account.provider) - rank(b.account.provider) || a.index - b.index)
    .flatMap(({ account }) => {
      const agent = ENGINE_AGENT_NAMES[account.provider] ?? account.provider;
      const own =
        ownModels && Object.hasOwn(ownModels, account.subscription!)
          ? ownModels[account.subscription!]
          : undefined;
      const models = (own ?? accounts.models)
        .filter((model) => model.provider === account.provider && model.id !== DEFAULT_MODEL)
        .map((model) => ({ id: model.id, name: model.name ?? model.id }));
      if (models.length === 0) return [];
      // Only an added subscription has a name of its own (`nameMax`); a default one is its agent.
      const named = account.nameMax !== undefined && account.label !== null;
      return [
        {
          subscription: account.subscription!,
          name: named ? `${agent} · ${account.label}` : agent,
          models,
        },
      ];
    });
}

export function remembered(): Choice | null {
  try {
    const parsed: unknown = JSON.parse(readPreference(PREFERENCE) ?? "null");
    if (typeof parsed !== "object" || parsed === null) return null;
    const { subscription, model } = parsed as Record<string, unknown>;
    return typeof subscription === "string" && typeof model === "string"
      ? { subscription, model }
      : null;
  } catch {
    return null;
  }
}

/** The choice in force: the one remembered while it can still be asked, else the first there is. */
export function choiceOf(askable: readonly Askable[], kept = remembered()): Choice | null {
  const subscription = askable.find((each) => each.subscription === kept?.subscription);
  if (kept && subscription?.models.some((model) => model.id === kept.model)) return kept;
  const first = askable[0];
  return first ? { subscription: first.subscription, model: first.models[0]!.id } : null;
}

export function rememberChoice(choice: Choice): void {
  writePreference(
    PREFERENCE,
    JSON.stringify({ subscription: choice.subscription, model: choice.model }),
  );
}
