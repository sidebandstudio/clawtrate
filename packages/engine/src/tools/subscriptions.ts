// The Clawtrate tools of Settings › Subscriptions and a bot's model: a bot lists the subscriptions
// and their models, signs one in, moves a bot to another agent, subscription or model, and reads a
// subscription's models again. Each goes through the one engine command or call the app's own
// button sends (`agents.look`, `agent.sign-in`, `bot.update`), changes only what it names, and
// reads the result back. The sign-in is the agent program's own, which opens its page on this
// computer; the engine never sees what the person types there, and no tool takes a key.
import { z } from "zod";
import { botNamed } from "./message-bot.ts";
import { defineTool, refuse, type Tool, type ToolContext, type ToolPrograms } from "./tool.ts";
import { signedInBy } from "../agents/installers.ts";
import {
  AGENT_NAMES,
  isOffered,
  KNOWN_AGENTS,
  NOT_OFFERED_LINE,
  type BotAgent,
  type ShellAgent,
  type ShellModel,
} from "../wire/frames.ts";
import type { Subscription } from "../subscriptions/record.ts";
import { shownList } from "../agents/models.ts";

/** What a model id names for the agent's own choice, as the app's model menus name it. */
export const OWN_CHOICE = "default";

/** Every refusal these tools give: fixed sentences, none made of a call's input. */
export const SUBSCRIPTION_REFUSALS = {
  noPrograms: "Clawtrate doesn't look at agents' programs on this computer.",
  noBot: "No bot has that name. Call list_subscriptions for the bots.",
  noSubscription: "That subscription isn't listed. Call list_subscriptions for the ids.",
  noModel:
    "That model isn't on that subscription's list. Call list_subscriptions for its models, or " +
    "refresh_models to read them again.",
  notReady: "That bot isn't ready to change.",
  agentOwnSignIn: "That agent is signed in from its own terminal, not from Clawtrate.",
} as const;

const need = (context: ToolContext): ToolPrograms =>
  context.programs ?? refuse(SUBSCRIPTION_REFUSALS.noPrograms);

/** An engine call as the app sends it: its value, or its refusal in the engine's own words. */
async function called(
  programs: ToolPrograms,
  kind: string,
  payload: Record<string, unknown>,
  signal: AbortSignal,
): Promise<unknown> {
  const call = programs.callers[kind];
  if (call === undefined) return refuse(SUBSCRIPTION_REFUSALS.noPrograms);
  const answered = await call(payload, signal);
  return "refused" in answered ? refuse(answered.refused) : answered.value;
}

/** An agent offered here, or a refusal. */
function offered(agent: string): BotAgent {
  if (!isOffered(agent)) return refuse(NOT_OFFERED_LINE);
  return agent;
}

const agentRow = (programs: ToolPrograms, agent: BotAgent): ShellAgent | undefined =>
  programs.list().find((each) => each.agent === agent);

/** A subscription as a person names it: "Codex" for its own, "Codex (Work)" for a named one. */
const subscriptionName = (subscription: Pick<Subscription, "agent" | "name" | "isDefault">) =>
  `${AGENT_NAMES[subscription.agent]}${subscription.isDefault ? "" : ` (${subscription.name})`}`;

/**
 * The models a bot on `subscription` chooses from, as the app's menus list them: a named one's
 * own list when it has one, else its agent's. Never an id the program didn't list.
 */
function modelsOf(context: ToolContext, programs: ToolPrograms, subscription: Subscription) {
  if (!subscription.isDefault) {
    const kept = context.record.view((state) => state.subscriptionState(subscription.id));
    const own = shownList(kept?.models ?? null, kept?.modelsAt ?? null);
    if (own.modelsListed) return own.models;
  }
  const row = agentRow(programs, subscription.agent);
  return row?.modelsListed === true ? row.models : [];
}

/** A model as these tools name it: its id, then its name. */
const modelWords = (model: Pick<ShellModel, "id" | "name">) =>
  model.name === model.id ? model.id : `${model.id} (${model.name})`;

/** What a subscription's models are, in a sentence. */
function modelsSentence(agent: BotAgent, models: readonly ShellModel[]): string {
  const own = `${OWN_CHOICE} (${AGENT_NAMES[agent]} picks)`;
  if (models.length === 0) return `Models: ${own} only; it listed no others.`;
  return `Models: ${[own, ...models.map(modelWords)].join(", ")}.`;
}

/** How a subscription's sign-in stands, as its last look found it. */
function signInWords(state: string | undefined, plan: string | undefined): string {
  if (state === "ready") return plan === undefined ? "signed in" : `signed in (${plan})`;
  if (state === "not-signed-in") return "not signed in";
  if (state === "not-found") return "its program isn't on this computer";
  return "not checked yet";
}

/** Each subscription the bots can run on, with its sign-in, its models and the bots on it. */
function listed(context: ToolContext, programs: ToolPrograms): string {
  const { subscriptions, bots } = context.record.view((state) => ({
    subscriptions: state.subscriptions(),
    bots: state.bots().filter((bot) => bot.status === "ready"),
  }));
  // The agents the engine looks at here, as Settings › Subscriptions groups them.
  const shown = subscriptions.filter(
    (each) => isOffered(each.agent) && agentRow(programs, each.agent) !== undefined,
  );
  const lines = shown.map((subscription) => {
    const signIn = programs.signInOf(subscription);
    const row = agentRow(programs, subscription.agent);
    const state = subscription.isDefault ? row?.state : signIn?.state;
    const plan = subscription.isDefault ? row?.plan : signIn?.plan;
    const models = modelsOf(context, programs, subscription);
    const on = bots
      .filter((bot) => bot.subscription === subscription.id)
      .map((bot) => {
        const model = models.find((each) => each.id === bot.model);
        const which =
          bot.model === null
            ? `${AGENT_NAMES[subscription.agent]} picks`
            : (model?.name ?? bot.model);
        return `${bot.name} (${which})`;
      });
    return (
      `- ${subscriptionName(subscription)}, id ${subscription.id}: ` +
      `${signInWords(state, plan)}. ${modelsSentence(subscription.agent, models)} ` +
      `Bots on it: ${on.length === 0 ? "none" : on.join(", ")}.`
    );
  });
  return lines.join("\n");
}

export const listSubscriptions = defineTool({
  name: "list_subscriptions",
  description:
    "Lists the subscriptions the bots can run on, as Settings › Subscriptions shows them, after " +
    "the same look at the agents' programs: each one's agent, name and id, whether it is signed " +
    "in, the models it offers (each model's id, then its name) and the bots on it with their " +
    "models. Use its ids with set_bot_model and refresh_models.",
  input: {},
  async run(_input, context) {
    const programs = need(context);
    await called(programs, "agents.look", {}, context.signal);
    return listed(context, programs);
  },
});

/** Why a sign-in didn't start, as the engine's answer names it. */
const SIGN_IN_FAILED: Readonly<Record<string, (agent: string) => string>> = {
  "not-found": (agent) => `${agent} isn't installed on this computer.`,
  "not-supported": (agent) => `Clawtrate can't start ${agent}'s sign-in on this computer.`,
};

/**
 * Resolves once the agent's row says no sign-in the engine started runs, and the last that ended
 * is `id` when one is named; false when the call ends first.
 */
function signInEnded(
  programs: ToolPrograms,
  agent: BotAgent,
  id: string | undefined,
  signal: AbortSignal,
): Promise<boolean> {
  const ended = () => {
    const row = agentRow(programs, agent);
    return row !== undefined && !row.signingIn && (id === undefined || row.lastSignInId === id);
  };
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    if (ended()) return resolve(true);
    const done = (value: boolean) => {
      stop();
      signal.removeEventListener("abort", aborted);
      resolve(value);
    };
    const aborted = () => done(false);
    const stop = programs.subscribe(() => {
      if (ended()) done(true);
    });
    signal.addEventListener("abort", aborted);
  });
}

/** What a look found of an agent's own subscription, read back after a change to it. */
function foundWords(row: ShellAgent | undefined, agent: BotAgent): string {
  const name = AGENT_NAMES[agent];
  if (row?.state !== "ready") return `${name} is ${signInWords(row?.state, undefined)}.`;
  const plan = row.plan === undefined ? "" : ` (${row.plan})`;
  const models = row.modelsListed ? row.models : [];
  return `${name} is signed in${plan}. ${modelsSentence(agent, models)}`;
}

export const addSubscription = defineTool({
  name: "add_subscription",
  description:
    "Signs in an agent's own subscription on this computer, as Sign in on Settings › " +
    "Subscriptions does: Clawtrate starts that agent program's own sign-in, which opens its " +
    "sign-in page in the browser on this computer, and this call waits while the person signs " +
    "in there. Say in your reply that the page is opening before you call it. Then it looks " +
    "again and returns what it found: signed in, the plan and the models it lists, or that the " +
    "sign-in didn't finish. A password or key is typed only on that page, never in the chat: " +
    "never ask for one. The task shows a line once it is signed in.",
  input: {
    agent: z.enum(KNOWN_AGENTS).describe("The agent to sign in, as list_subscriptions names it."),
  },
  async run(input, context) {
    const programs = need(context);
    const agent = offered(input.agent);
    if (signedInBy(agent) !== "engine") return refuse(SUBSCRIPTION_REFUSALS.agentOwnSignIn);
    const name = AGENT_NAMES[agent];
    const started = (await called(programs, "agent.sign-in", { agent }, context.signal)) as {
      result: string;
      id?: string;
      reason?: string;
    };
    if (started.result === "already") {
      await called(programs, "agents.look", { fresh: true }, context.signal);
      return `It was signed in already: nothing changed. ${foundWords(agentRow(programs, agent), agent)}`;
    }
    // One already under way is waited for as this call's own.
    if (started.result === "failed" && started.reason !== "signing-in") {
      return refuse(
        (SIGN_IN_FAILED[started.reason ?? ""] ?? ((each) => `${each}'s sign-in couldn't start.`))(
          name,
        ),
      );
    }
    const id = started.result === "started" ? started.id : undefined;
    if (!(await signInEnded(programs, agent, id, context.signal))) {
      return `You stopped waiting. ${name}'s sign-in page stays open; call list_subscriptions to see whether the person signed in.`;
    }
    await called(programs, "agents.look", { fresh: true }, context.signal);
    const row = agentRow(programs, agent);
    if (row?.state !== "ready") {
      return `The sign-in didn't finish: ${name} is ${signInWords(row?.state, undefined)}. Nothing changed.`;
    }
    context.commit("subscription.checked", {
      taskId: context.taskId,
      subscriptionId: agent,
      check: "signed-in",
    });
    return foundWords(row, agent);
  },
});

/**
 * The effort a bot keeps on a model, as the app's menus choose it: its own when the model takes
 * it, else the model's own, else the middle one; null for a model that takes none.
 */
function effortOn(
  model: Pick<ShellModel, "efforts" | "defaultEffort"> | undefined,
  keep: string | null,
) {
  const efforts = model?.efforts ?? [];
  if (efforts.length === 0) return null;
  if (keep !== null && efforts.includes(keep)) return keep;
  const own = model?.defaultEffort;
  if (own != null && efforts.includes(own)) return own;
  return efforts[Math.floor((efforts.length - 1) / 2)]!;
}

export const setBotModel = defineTool({
  name: "set_bot_model",
  description:
    "Moves a bot to another agent, subscription or model, as a bot's settings do: one change of " +
    "what it runs on, and nothing else. Both are fixed choices from list_subscriptions: the " +
    "subscription's id (an agent's own is that agent's id, such as claude or codex) and one of " +
    `its model ids, or ${OWN_CHOICE} for the agent's own choice. Its effort stays when the new ` +
    "model takes it. The task shows a line saying what changed, and the person can undo it. " +
    "Then it reads the bot back and returns what it runs on now, and whether that subscription " +
    "is signed in, or why it was refused.",
  input: {
    bot: z
      .string()
      .optional()
      .describe("The bot to move, by its name or id; leave it out for yourself."),
    subscription: z.string().describe("The subscription's id, from list_subscriptions."),
    model: z.string().describe(`A model id from that subscription's list, or ${OWN_CHOICE}.`),
  },
  async run(input, context) {
    const programs = need(context);
    const { bots, to } = context.record.view((state) => ({
      bots: state.bots().filter((each) => each.status !== "removed"),
      to: state.subscription(input.subscription),
    }));
    const row =
      input.bot === undefined
        ? bots.find((each) => each.id === context.botId)
        : botNamed(bots, input.bot);
    if (row === undefined) return refuse(SUBSCRIPTION_REFUSALS.noBot);
    if (row.status !== "ready") return refuse(SUBSCRIPTION_REFUSALS.notReady);
    if (to === undefined || !isOffered(to.agent))
      return refuse(SUBSCRIPTION_REFUSALS.noSubscription);
    const models = modelsOf(context, programs, to);
    const own = models.find((each) => each.isDefault);
    const chosen =
      input.model === OWN_CHOICE ? null : models.find((each) => each.id === input.model);
    if (chosen === undefined) return refuse(SUBSCRIPTION_REFUSALS.noModel);
    const model = chosen === null ? null : chosen.id;
    const effort = effortOn(chosen ?? own, row.effort);
    const moving = to.id !== row.subscription || to.agent !== row.agent;
    // It takes no effort: one that would change alone is no change asked for.
    if (!moving && model === row.model) {
      return `${row.name} already runs on that: nothing changed.`;
    }
    // The one write the bot's settings send: a move names the agent and subscription with it.
    const result = context.commit("bot.update", {
      botId: row.id,
      ...(moving ? { agent: to.agent, subscription: to.id } : {}),
      model,
      effort,
      by: "bot",
      taskId: context.taskId,
    });
    if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    // Read back from the record, and the subscription's sign-in as its last look found it.
    const now = context.record.view((state) => {
      const bot = state.bot(row.id);
      return bot && { bot, subscription: state.subscription(bot.subscription) };
    });
    if (now?.subscription === undefined) return refuse(SUBSCRIPTION_REFUSALS.noSubscription);
    const { bot, subscription } = now;
    const listedNow = modelsOf(context, programs, subscription);
    const runs =
      bot.model === null
        ? `${AGENT_NAMES[subscription.agent]}'s own choice of model`
        : modelWords(
            listedNow.find((each) => each.id === bot.model) ?? { id: bot.model, name: bot.model },
          );
    const signIn = subscription.isDefault
      ? agentRow(programs, subscription.agent)?.state
      : programs.signInOf(subscription)?.state;
    const effortWords = bot.effort === null ? "" : `, effort ${bot.effort}`;
    const ready =
      signIn === "ready"
        ? `${subscriptionName(subscription)} is signed in.`
        : `${subscriptionName(subscription)} is ${signInWords(signIn, undefined)}, so ${bot.name} ` +
          "can't answer until it is: add_subscription signs it in.";
    return `${bot.name} now runs on ${subscriptionName(subscription)}, ${runs}${effortWords}. ${ready}`;
  },
});

export const refreshModels = defineTool({
  name: "refresh_models",
  description:
    "Reads a subscription's models again, as Refresh in a model menu does: the agent's program " +
    "is looked at afresh and lists them. Returns the models it lists now and which are new or " +
    "gone, or that it isn't signed in. The task shows a line once they are read.",
  input: {
    subscription: z.string().describe("The subscription's id, from list_subscriptions."),
  },
  async run(input, context) {
    const programs = need(context);
    const subscription = context.record.view((state) => state.subscription(input.subscription));
    if (subscription === undefined || !isOffered(subscription.agent))
      return refuse(SUBSCRIPTION_REFUSALS.noSubscription);
    const before = modelsOf(context, programs, subscription);
    // An agent's own is looked at with the agents; a named one on its own folder, as Providers does.
    await called(
      programs,
      "agents.look",
      subscription.isDefault ? { fresh: true } : { subscription: subscription.id, fresh: true },
      context.signal,
    );
    const state = subscription.isDefault
      ? agentRow(programs, subscription.agent)?.state
      : programs.signInOf(subscription)?.state;
    const name = subscriptionName(subscription);
    if (state !== "ready") {
      return `${name} is ${signInWords(state, undefined)}, so it lists no models. Nothing changed.`;
    }
    const after = modelsOf(context, programs, subscription);
    const had = new Set(before.map((each) => each.id));
    const has = new Set(after.map((each) => each.id));
    const added = after.filter((each) => !had.has(each.id)).map(modelWords);
    const gone = before.filter((each) => !has.has(each.id)).map(modelWords);
    context.commit("subscription.checked", {
      taskId: context.taskId,
      subscriptionId: subscription.id,
      check: "models",
    });
    return (
      `${name} is signed in. ${modelsSentence(subscription.agent, after)} ` +
      `New: ${added.length === 0 ? "none" : added.join(", ")}. ` +
      `Gone: ${gone.length === 0 ? "none" : gone.join(", ")}.`
    );
  },
});

/** The tools of Settings and Computers, each an action there makes (`test/settings-parity.json`). */
export const SETTINGS_TOOLS: readonly Tool[] = [
  listSubscriptions,
  addSubscription,
  setBotModel,
  refreshModels,
];
