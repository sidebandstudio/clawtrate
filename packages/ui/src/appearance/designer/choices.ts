// Who the theme designer can ask: the person's own subscriptions the engine says can answer a
// question, Claude Code's and Codex's first, each with the models it offers. What was
// chosen is remembered on this device as `clawtrate.themeDesigner`: a subscription and a model.

import type { AccountsState, AskableSubscriptions } from "@clawtrate/core";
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
      const models = (ownModels?.[account.subscription!] ?? accounts.models)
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

function remembered(): Choice | null {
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
export function choiceOf(askable: readonly Askable[]): Choice | null {
  const kept = remembered();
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
