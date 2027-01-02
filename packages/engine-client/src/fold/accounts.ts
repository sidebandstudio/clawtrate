// The engine's subscriptions, and how each agent's program was last found, as the state's accounts:
// one account a subscription; each agent's models, its own default first, then the models its
// program listed; and each bot's binding to the account it runs on.
import {
  modelsThere,
  unreadEvidence,
  type AccountsState,
  type BotBinding,
  type CatalogModel,
  type ClawtrateState,
  type GatewayAccount,
  type ReadStamp,
  type WorkMachine,
} from "@clawtrate/core";
import {
  CHOICE_REQUIRED,
  offeredBy,
  SUBSCRIPTION_NAME_MAX_CHARS,
  WHOLE_PLAN,
  type BotAgent,
  type MachineModels,
  type Shell,
  type ShellBot,
  type ShellModel,
  type ShellSubscription,
} from "@clawtrate/engine/wire";
import { DEFAULT_MODEL, needsModel, shownBots } from "./shell.ts";
export { DEFAULT_MODEL, needsModel } from "./shell.ts";

import { AGENT_NAMES } from "./agent-names.ts";
export { AGENT_NAMES } from "./agent-names.ts";

/** What that model is called: "Claude Code picks". */
export const defaultModelName = (agent: BotAgent): string => `${AGENT_NAMES[agent]} picks`;

/** A subscription's account id: `<agent>:<subscription id>`, the shape every account id has. */
export const accountIdOf = (subscription: Pick<ShellSubscription, "agent" | "id">): string =>
  `${subscription.agent}:${subscription.id}`;

/** When the last of the plan's own full limits resets; undefined with none full, or no time given. */
function fullUntil({ limits }: ShellSubscription): number | undefined {
  const resets = (limits?.windows ?? [])
    .filter(({ id, usedPercent = 0 }) => WHOLE_PLAN.includes(id) && usedPercent >= 100)
    .map(({ resetsAt = "" }) => Date.parse(resetsAt))
    .filter(Number.isFinite);
  return resets.length === 0 ? undefined : Math.max(...resets);
}

/** A default subscription's title: the plan it is signed in to, as the agent's program names it. */
const PLAN_TITLES: Readonly<Record<BotAgent, (max: boolean) => string>> = {
  claude: (max) => (max ? "Your Claude Max plan" : "Your Claude plan"),
  codex: () => "Your ChatGPT plan",
  // Its program names no plan: the subscription is the agent's.
  opencode: () => "OpenCode",
  kiro: () => "Kiro",
  copilot: () => "Your Copilot plan",
  // It signs in to many providers of models, and names no one plan.
  pi: () => "pi",
  antigravity: () => "Your Antigravity plan",
};

/**
 * An account's status from how its agent's program was last found: ready is usable; not signed
 * in is `missing`, as a signed-out account is, and not found is `not-found`. A look cut short with
 * nothing kept from an earlier one is `unchecked`: nothing is known against it. While a look runs
 * the account keeps what it had, and one new since takes what its agent's others have (null
 * before the first look). An engine that cannot look at an agent says nothing against it.
 */
function statusOf(
  shell: Shell,
  agent: BotAgent,
  held: GatewayAccount | undefined,
  agentHeld: GatewayAccount | undefined,
) {
  const found = shell.agents?.find((each) => each.agent === agent);
  if (found === undefined || found.state === "ready" || found.state === "needs-plan") return "ok";
  if (found.state === "looking") return (held ?? agentHeld)?.status ?? null;
  if (found.state === "unchecked") return "unchecked";
  // There, and nothing says whether it is signed in: neither signed out nor missing.
  if (found.state === "unknown") return "unknown";
  return found.state === "not-signed-in" ? "missing" : "not-found";
}

/** How an account's line ends once a look has found its program on the computer. */
const onComputer = (computer: string) => ` on ${computer}.`;

/** The accounts with the computer their lines name said as `computer`, where they said `was`. */
export function accountsOn(held: AccountsState, was: string, computer: string): AccountsState {
  const end = onComputer(was);
  return {
    ...held,
    accounts: held.accounts.map((each) =>
      each.detail?.endsWith(end)
        ? { ...each, detail: each.detail.slice(0, -end.length) + onComputer(computer) }
        : each,
    ),
  };
}

function accountOf(
  subscription: ShellSubscription,
  shell: Shell,
  held: AccountsState,
  computer: string,
): GatewayAccount {
  const { agent } = subscription;
  const id = accountIdOf(subscription);
  const models = ownModels(subscription, shell);
  const own = held.accounts.find((each) => each.id === id);
  const found = shell.agents?.find((each) => each.agent === agent);
  // A look under way says nothing of its version: what was known stays.
  const {
    programNeeds: needs,
    programUntried: untried,
    launcherRefused: refused,
    doesntStart,
  } = (found?.state === "looking" ? own : found) ?? {};
  // The plan is reported only while ready: a look under way keeps the title it had.
  const max =
    found?.state === "looking" ? own?.title === PLAN_TITLES[agent](true) : found?.plan === "max";
  // A default one's plan is its program's, as last looked at; a named one's, as a look of its own
  // folder read it, else as its sessions said.
  const plan = subscription.isDefault
    ? found?.state === "looking"
      ? own?.plan
      : found?.plan
    : (subscription.plan ?? subscription.limits?.plan);
  const freeModels = found?.state === "looking" ? own?.freeModels : found?.freeModels;
  const status = statusOf(
    shell,
    agent,
    own,
    held.accounts.find((each) => each.provider === agent),
  );
  const full = fullUntil(subscription);
  return {
    id,
    provider: agent,
    label: subscription.name,
    type: null,
    status,
    expiresAt: null,
    kind: "subscription",
    made: null,
    keptBy: null,
    logoutSupported: false,
    title: subscription.isDefault ? PLAN_TITLES[agent](max) : subscription.name,
    // The line places the program on the computer only once a look has found it there: not
    // before the first look ends, after one cut short, or where it isn't. An added one's own look
    // says so for it, when the engine gives one.
    detail:
      // An added one's own finished look places its program; before one has, its agent's does.
      (
        !subscription.isDefault &&
        subscription.state !== undefined &&
        subscription.state !== "unchecked"
          ? subscription.state !== "not-found"
          : status === "ok" || status === "missing" || status === "unknown"
      )
        ? `Through ${AGENT_NAMES[agent]}${onComputer(computer)}`
        : `Through ${AGENT_NAMES[agent]}.`,
    ...(plan === undefined ? {} : { plan }),
    ...(subscription.namesNoPaidPlan && { namesNoPaidPlan: true as const }),
    ...(subscription.isDefault ? {} : { nameMax: SUBSCRIPTION_NAME_MAX_CHARS }),
    ...(subscription.startsHere ? { startsHere: true as const } : {}),
    ...(subscription.homeChanged ? { homeChanged: true as const } : {}),
    // A look under way says nothing of them: what was known stays.
    ...(freeModels === undefined ? {} : { freeModels }),
    ...(needs === undefined ? {} : { programNeeds: needs }),
    ...(found?.asksNotYet === true && { asksNotYet: true as const }),
    ...(untried === undefined ? {} : { programUntried: untried }),
    ...(refused === true && { launcherRefused: true as const }),
    ...(doesntStart === true && { doesntStart: true as const }),
    ...(subscription.out
      ? {
          out: {
            until: subscription.out.until,
            ...(subscription.out.skips ? { skips: true as const } : {}),
          },
        }
      : {}),
    ...(full === undefined ? {} : { fullUntil: full }),
    ...(!subscription.isDefault && subscription.state !== undefined
      ? {
          ownSignIn: subscription.state,
          ...(subscription.state === "not-signed-in" && subscription.signedOutBecause
            ? { ownSignedOutBecause: subscription.signedOutBecause }
            : {}),
          ...(subscription.neverSignedIn ? { neverSignedIn: true as const } : {}),
          ...(subscription.signingIn ? { ownSigningIn: true as const } : {}),
          ...(subscription.lastSignIn == null ? {} : { ownLastSignIn: subscription.lastSignIn }),
          ...(subscription.lastSignInId == null
            ? {}
            : { ownLastSignInId: subscription.lastSignInId }),
          ...(subscription.signingInId === undefined
            ? {}
            : { ownSigningInId: subscription.signingInId }),
          ...(subscription.signInSlow ? { ownSignInSlow: true as const } : {}),
          ...(subscription.lookedAt === undefined ? {} : { ownLookedAt: subscription.lookedAt }),
        }
      : {}),
    subscription: subscription.id,
    ...(models === null ? {} : { models }),
    ...(subscription.noGoogle === true && { noGoogle: true as const }),
  };
}

/** A named subscription's own models, where they aren't the ones its agent lists. */
function ownModels({ agent, id }: ShellSubscription, shell: Shell): CatalogModel[] | null {
  const own = subscriptionModels({ agent, subscription: id }, shell.subscriptions);
  return JSON.stringify(own) === JSON.stringify(agentModels(agent, shell)) ? null : own;
}

/** A model the agent's program listed, as the screens read a row of a gateway's catalog. */
const catalogOf = (agent: BotAgent, model: ShellModel): CatalogModel => ({
  provider: agent,
  id: model.id,
  name: model.name,
  available: true,
  levels: model.efforts,
  defaultLevel: model.defaultEffort,
  supportsFast: model.fast,
  ...(model.price === undefined ? {} : { price: model.price }),
  ...(model.note === undefined ? {} : { note: model.note }),
  ...(model.noGoogle === true && { noGoogle: true as const }),
});

/**
 * An agent's models: its own default first, which takes the efforts and speed of the model its
 * program marks as its default, then each model the program listed, in its order. A program that
 * listed none offers its default alone, with no effort and no fast mode, as a turn runs it.
 *
 * A bot on a named subscription runs on that subscription's own list when it has one
 * (`modelsListed`), and on its agent's otherwise. The accounts' `models` hold one list an agent; a
 * subscription's own is on its account (`GatewayAccount.models`), and the checks this client makes
 * for a bot (its fast mode, a task's models) read the bot's own (`subscriptionModels`).
 */
export function agentModels(agent: BotAgent, shell: Shell): CatalogModel[] {
  const found = shell.agents?.find((each) => each.agent === agent);
  return listModels(agent, found?.modelsListed === true ? found.models : []);
}

/**
 * A named subscription's own models, as a bot on it runs on them; null while it has none, when the
 * bot runs on its agent's.
 */
export function subscriptionModels(
  bot: Pick<ShellBot, "agent" | "subscription">,
  subscriptions: readonly ShellSubscription[] | null,
): CatalogModel[] | null {
  const own = subscriptions?.find(
    (each) => each.id === bot.subscription && each.agent === bot.agent && !each.isDefault,
  );
  return own?.modelsListed === true ? listModels(bot.agent, own.models) : null;
}

/** The models a machine's programs list, as `machine.models` answers, of the agents known here. */
export const machineCatalog = (agents: MachineModels["agents"]): CatalogModel[] =>
  agents.flatMap(({ agent, models }) =>
    AGENT_NAMES[agent] === undefined ? [] : listModels(agent, models),
  );

function listModels(agent: BotAgent, listed: readonly ShellModel[]): CatalogModel[] {
  const own = listed.find((each) => each.isDefault);
  // What a bot made on it with no model named starts on, as the engine chooses it (`startingModel`).
  const starts = own ?? (CHOICE_REQUIRED[agent] ? listed[0] : undefined);
  return [
    {
      ...catalogOf(agent, {
        id: DEFAULT_MODEL,
        name: defaultModelName(agent),
        isDefault: true,
        efforts: own?.efforts ?? [],
        defaultEffort: own?.defaultEffort ?? null,
        fast: own?.fast === true,
        ...(starts?.pickNote === undefined ? {} : { note: starts.pickNote }),
        ...(starts?.noGoogle === true && { noGoogle: true as const }),
      }),
      ...(own ? { today: own.name } : {}),
      ...(CHOICE_REQUIRED[agent] && starts && { startingModelId: starts.id }),
    },
    ...listed.map((each) => catalogOf(agent, each)),
  ];
}

/**
 * The levels the bot's model offers now, as the engine reads them for Undo of its effort (`modelOf`
 * in its `bots/run-settings.ts`): none for a model its list doesn't have. Undefined where the
 * engine doesn't look at its agent, and while the machine it works on hasn't said its models.
 */
function levelsOf(bot: ShellBot, shell: Shell, machines?: WorkMachine[]): string[] | undefined {
  const looked = shell.agents?.some((each) => each.agent === bot.agent) === true;
  const models =
    bot.worksOn === undefined
      ? (subscriptionModels(bot, shell.subscriptions) ??
        (looked ? agentModels(bot.agent, shell) : undefined))
      : modelsThere(machines, bot.worksOn, bot.agent);
  if (models === undefined) return undefined;
  return models.find((each) => each.id === (bot.model ?? DEFAULT_MODEL))?.levels ?? [];
}

/** A bot's binding: the account of its subscription, and its model or the agent's default. */
function bindingOf(
  bot: ShellBot,
  accounts: readonly GatewayAccount[],
  shell: Shell,
  machines?: WorkMachine[],
): BotBinding {
  const levels = levelsOf(bot, shell, machines);
  const account = accountIdOf({ agent: bot.agent, id: bot.subscription });
  const model = bot.model ?? DEFAULT_MODEL;
  return {
    botId: bot.id,
    primary: `${bot.agent}/${model}@${account}`,
    provider: bot.agent,
    model,
    ...(CHOICE_REQUIRED[bot.agent] && {
      modelChoice: needsModel(bot) ? ("needed" as const) : ("made" as const),
    }),
    account,
    mode: "account",
    fallbacks: null,
    suffixLost: false,
    accountMissing: !accounts.some((each) => each.id === account),
    effort: bot.effort,
    ...(levels === undefined ? {} : { levels }),
    fast: bot.fast,
    order: null,
    evidence: unreadEvidence,
    fallbacksUnwritten: false,
  };
}

/** `next`, with each binding equal to the one held for its bot kept; `held` itself when all are. */
function keepBindings(held: BotBinding[], next: BotBinding[]): BotBinding[] {
  const rows = next.map((row) => {
    const old = held.find((each) => each.botId === row.botId);
    return old !== undefined && JSON.stringify(old) === JSON.stringify(row) ? old : row;
  });
  return rows.length === held.length && rows.every((row, i) => row === held[i]) ? held : rows;
}

/**
 * The accounts as the shell has them, read on `read`. Ready once every account's program has been
 * found or not; the same object while nothing a screen reads has changed.
 */
export function foldAccounts(
  state: ClawtrateState,
  shell: Shell,
  read: ReadStamp,
  now: number,
  previous?: readonly ShellSubscription[] | null,
): ClawtrateState {
  const held = state.accounts;
  const computer = state.connection.computer ?? "this computer";
  // Only the subscriptions of agents the engine offers that this app knows: one of another is never
  // listed. A bot on it stays, its account missing, so it shows as unavailable and never runs here.
  const offers = offeredBy(shell);
  const offered = shell.subscriptions.filter((each) => offers(each.agent));
  const accounts = offered.map((subscription) => accountOf(subscription, shell, held, computer));
  const agents = [...new Set(offered.map((each) => each.agent))];
  const status = accounts.every((account) => account.status !== null) ? "ready" : "loading";
  const models = agents.flatMap((agent) => agentModels(agent, shell));
  const bindings = keepBindings(
    held.bindings,
    shownBots(shell).map((bot) => bindingOf(bot, accounts, shell, state.workMachines)),
  );
  const next: AccountsState = {
    ...held,
    status,
    error: null,
    readOn: read,
    labels: true,
    accounts,
    // The same list while no model in it changed.
    models: JSON.stringify(models) === JSON.stringify(held.models) ? held.models : models,
    modelsStatus: status,
    bindings,
  };
  const shown = (each: AccountsState) =>
    JSON.stringify([each.status, each.readOn, each.labels, each.accounts, each.models]);
  // The designer asks for the named catalogs again when the accounts change: also when one was only
  // read again, with nothing changed in what is shown.
  const ownModelsChanged =
    previous &&
    shell.subscriptions.some((row, index) => {
      const old = previous[index];
      return (
        !row.isDefault &&
        (old?.id !== row.id ||
          old.modelsAt !== row.modelsAt ||
          old.modelsListed !== row.modelsListed)
      );
    });
  if (
    !ownModelsChanged &&
    held.modelsStatus === next.modelsStatus &&
    held.bindings === bindings &&
    shown(held) === shown(next)
  )
    return state;
  return { ...state, accounts: { ...next, readAt: now } };
}
