// Who the theme designer can ask: the person's own subscriptions the engine says can answer a
// question, Claude Code's and Codex's first, each with the models it offers and the quality levels
// each lists. What was chosen is remembered on this device as `clawtrate.themeDesigner`: a
// subscription and a model, with the subscription's name as the picker showed it then, and the
// level last chosen for that model, if one was.

import type { ArtworkChoice } from "./illustration.ts";
import { readAskCapabilities } from "@clawtrate/core";
import type {
  LongWait,
  AccountsState,
  AskableSubscriptions,
  ClawtrateBridge,
  ClawtrateState,
  GatewayAccount,
} from "@clawtrate/core";
import { ENGINE_AGENT_NAMES } from "../../bots/words.ts";
import { readPreference, writePreference } from "../../preferences.ts";

export type AskableModel = {
  id: string;
  name: string;
  /** The quality levels the model lists, in its order; absent when it lists fewer than two. */
  levels?: string[];
  /** The model's own default among `levels`, when it names one. */
  defaultLevel?: string;
};
export type Askable = {
  subscription: string;
  /** How the person knows it: its agent, and a named subscription's own name after it. */
  name: string;
  models: AskableModel[];
  illustration?: true;
  recipient?: string;
  long?: LongWait;
  /** The engine takes a quality level on a question to this subscription's agent. */
  effort?: true;
};
export type Choice = {
  artwork?: ArtworkChoice;
  subscription: string;
  model: string;
  modelName?: string;
  recipient?: string;
  long?: LongWait;
  /** The quality level a question carries: one the model lists, on an engine that takes one. */
  effort?: string;
};
/** A choice as remembered: with its subscription's name as the picker showed it, when kept. */
export type Remembered = Choice & { name?: string };

const PREFERENCE = "themeDesigner";
/** The engine's stand-in for an agent's own default model: a question names a real one. */
const DEFAULT_MODEL = "default";
const AGENT_ORDER = ["claude", "codex"];
/** The longest level kept or read: the engine's own bound on a model's text. */
const LEVEL_MAX_CHARS = 100;

/** A level as kept and read: plain, bounded text. */
const plainLevel = (value: unknown): value is string =>
  typeof value === "string" &&
  value !== "" &&
  value.length <= LEVEL_MAX_CHARS &&
  ![...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);

/**
 * A catalog model's levels as the scale offers them: plain, each once, in the model's order. One
 * level is no choice: such a model is offered no scale and sent no level, as one with none.
 */
function levelsOf(model: {
  levels?: unknown;
  defaultLevel?: unknown;
}): Pick<AskableModel, "levels" | "defaultLevel"> {
  const levels = Array.isArray(model.levels) ? [...new Set(model.levels.filter(plainLevel))] : [];
  if (levels.length < 2) return {};
  const own = model.defaultLevel;
  return { levels, ...(plainLevel(own) && levels.includes(own) ? { defaultLevel: own } : {}) };
}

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
    connection.onlyReads === true,
    accounts.readAt,
  ]);
}

/** A host without the call can return nothing instead of refusing it. Neither enables the designer. */
export async function readAskableSubscriptions(
  bridge: ClawtrateBridge,
): Promise<AskableSubscriptions | null> {
  // A device nobody marked asks none: the engine refuses it.
  if (bridge.getState().connection.onlyReads) return null;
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

/** An agent's name, by the engine's id for it; undefined for one the app doesn't name. */
const agentName = (agent: string): string | undefined =>
  Object.hasOwn(ENGINE_AGENT_NAMES, agent) ? ENGINE_AGENT_NAMES[agent] : undefined;

/** How the picker names a subscription: its agent, and an added one's own name after it. */
function pickerName(account: GatewayAccount): string {
  const agent = agentName(account.provider) ?? account.provider;
  // Only an added subscription has a name of its own (`nameMax`); a default one is its agent.
  const named = account.nameMax !== undefined && account.label !== null;
  return named ? `${agent} · ${account.label}` : agent;
}

/** Codex reports a plan only for a ChatGPT sign-in. A named subscription has its own
 * sign-in state. The program checks the plan again immediately before each illustration. */
function canIllustrate(account: GatewayAccount): boolean {
  return (
    account.provider === "codex" &&
    account.type !== "api_key" &&
    !account.homeChanged &&
    !!account.plan &&
    account.plan !== "free" &&
    account.plan !== "unknown" &&
    (account.ownSignIn ? account.ownSignIn === "ready" : account.status === "ok")
  );
}

/** The subscriptions `askable` names that the accounts list, with their own models or their agent's. */
export function askableOf(
  accounts: AccountsState,
  { subscriptions, ownModels, asks }: AskableSubscriptions,
): Askable[] {
  const offers = readAskCapabilities(asks);
  return accounts.accounts
    .filter(
      (account) =>
        account.subscription !== undefined && subscriptions.includes(account.subscription),
    )
    .map((account, index) => ({ account, index }))
    .sort((a, b) => rank(a.account.provider) - rank(b.account.provider) || a.index - b.index)
    .flatMap(({ account }) => {
      const own =
        ownModels && Object.hasOwn(ownModels, account.subscription!)
          ? ownModels[account.subscription!]
          : undefined;
      const models = (own ?? accounts.models)
        .filter((model) => model.provider === account.provider && model.id !== DEFAULT_MODEL)
        .map((model) => ({ id: model.id, name: model.name ?? model.id, ...levelsOf(model) }));
      if (models.length === 0) return [];
      const offer = offers?.[account.provider];
      return [
        {
          subscription: account.subscription!,
          name: pickerName(account),
          ...(offer?.images ? { recipient: agentName(account.provider) ?? account.provider } : {}),
          models,
          ...(offer?.illustration && offer.long && canIllustrate(account)
            ? { illustration: true as const }
            : {}),
          ...(offer?.long ? { long: offer.long } : {}),
          ...(offer?.effort ? { effort: true as const } : {}),
        },
      ];
    });
}

export function remembered(): Remembered | null {
  try {
    const parsed: unknown = JSON.parse(readPreference(PREFERENCE) ?? "null");
    if (typeof parsed !== "object" || parsed === null) return null;
    const { subscription, model, name, effort } = parsed as Record<string, unknown>;
    if (typeof subscription !== "string" || typeof model !== "string") return null;
    return {
      subscription,
      model,
      ...(typeof name === "string" && name !== "" ? { name } : {}),
      ...(plainLevel(effort) ? { effort } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * What the person knows a remembered subscription as, where it can't be asked now: as the picker
 * names it while the accounts list it; else its name when it was chosen; else its agent's name, by
 * its id (a default subscription's is its agent's) or its model's. Never an id: undefined when
 * none of those is known.
 */
export function rememberedName(accounts: AccountsState, kept: Remembered): string | undefined {
  const account = accounts.accounts.find((each) => each.subscription === kept.subscription);
  if (account) return pickerName(account);
  if (kept.name !== undefined) return kept.name;
  const model = accounts.models.find((each) => each.id === kept.model);
  return agentName(kept.subscription) ?? (model ? agentName(model.provider) : undefined);
}

/**
 * The choice in force: the one remembered while it can still be asked, else the first there is;
 * with the level chosen for its model while the model lists it and the engine takes one.
 */
export function choiceOf(
  askable: readonly Askable[],
  kept: Choice | null = remembered(),
): Choice | null {
  const subscription = askable.find((each) => each.subscription === kept?.subscription);
  const model = kept ? subscription?.models.find((each) => each.id === kept.model) : undefined;
  const current = model ? subscription : askable[0];
  if (!current) return null;
  const effort = kept?.effort;
  return {
    subscription: current.subscription,
    ...(current.recipient ? { recipient: current.recipient } : {}),
    model: model ? model.id : current.models[0]!.id,
    modelName: (model ?? current.models[0]!).name,
    ...(current.long ? { long: current.long } : {}),
    ...(effort !== undefined && current.effort && model?.levels?.includes(effort)
      ? { effort }
      : {}),
  };
}

/**
 * Where the scale stands for a model when no level was chosen for it. This is the one place that
 * default is decided: the model's own default; where it names none, Medium if it lists that, else
 * its lowest level.
 */
function startLevel(levels: readonly string[], own: string | undefined): string {
  return own ?? (levels.includes("medium") ? "medium" : levels[0]!);
}

/**
 * The scale for `choice`: the levels its model lists, in its order, and the one it stands at, the
 * level chosen while the model lists it, else where it starts. Null where the model lists fewer
 * than two or the engine takes no level for its agent.
 */
export function scaleOf(
  askable: readonly Askable[],
  choice: Choice,
): { levels: readonly string[]; level: string } | null {
  const subscription = askable.find((each) => each.subscription === choice.subscription);
  const model = subscription?.models.find((each) => each.id === choice.model);
  if (!subscription?.effort || !model?.levels) return null;
  const { levels, defaultLevel } = model;
  const { effort } = choice;
  return {
    levels,
    level:
      effort !== undefined && levels.includes(effort) ? effort : startLevel(levels, defaultLevel),
  };
}

export function rememberChoice(choice: Remembered): void {
  writePreference(
    PREFERENCE,
    JSON.stringify({
      subscription: choice.subscription,
      model: choice.model,
      name: choice.name,
      effort: choice.effort,
    }),
  );
}

/**
 * Forgets, without a word, a level kept for a model that no longer lists it, while that model is
 * listed: a level is never sent, nor shown, where the model doesn't offer it.
 */
export function forgetDroppedLevel(askable: readonly Askable[]): void {
  const kept = remembered();
  if (kept?.effort === undefined) return;
  const model = askable
    .find((each) => each.subscription === kept.subscription)
    ?.models.find((each) => each.id === kept.model);
  if (model === undefined || model.levels?.includes(kept.effort)) return;
  rememberChoice({
    subscription: kept.subscription,
    model: kept.model,
    ...(kept.name === undefined ? {} : { name: kept.name }),
  });
}
