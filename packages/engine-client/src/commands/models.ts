// The models a bot or a task runs on, from the agents' lists the shell carries: the lists as the
// screens read them, a look that reads them again, a bot's fast mode, and a task's own choice.
import {
  CHANGED_WHILE_CHOOSING,
  MAX_REFRESH_NAME_CHARS,
  MAX_REFRESH_NAMES,
  modelsThere,
  NO_FAST_MODE,
  type CatalogModel,
  type ModelRefresh,
} from "@clawtrate/core";
import type {
  MachineModels,
  Shell,
  ShellAgent,
  ShellBot,
  ShellSubscription,
} from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import {
  accountIdOf,
  agentModels,
  DEFAULT_MODEL,
  machineCatalog,
  needsModel,
  subscriptionModels,
} from "../fold/accounts.ts";
import { OutcomeUnknownError } from "../errors.ts";
import type { Handlers } from "../session.ts";
import { agentOf, heldTo } from "./bots.ts";

/** An agent's models as the accounts were last folded. */
const foldedModels = (client: EngineClient, agent: string): CatalogModel[] =>
  client.state.accounts.models.filter((each) => each.provider === agent);

/**
 * The models a bot's turns run on: its program's on the machine it works on, once that said them;
 * its named subscription's own list, else its agent's.
 */
const botModels = (client: EngineClient, bot: ShellBot): CatalogModel[] =>
  modelsThere(client.state.workMachines, bot.worksOn, bot.agent) ??
  subscriptionModels(bot, client.subscriptions()) ??
  foldedModels(client, bot.agent);

/** A bot on that subscription, as its models are read for one. */
const runsOn = ({ agent, id }: ShellSubscription) => ({ agent, subscription: id });

/** The models a look found that the list before it did not have, by name, and how many. */
function newIn(now: readonly CatalogModel[], before: readonly CatalogModel[]) {
  const had = new Set(before.map((each) => each.id));
  const found = now.filter((each) => !had.has(each.id));
  return {
    names: found
      .slice(0, MAX_REFRESH_NAMES)
      .map((each) => (each.name ?? each.id).slice(0, MAX_REFRESH_NAME_CHARS)),
    ids: found.map((each) => each.id),
  };
}

export const MODEL_COMMANDS = {
  // "View more" has nothing more on the engine: the whole list is the accounts' own.
  async loadModelCatalog(command, { client }) {
    const models = foldedModels(client, agentOf(command.provider)).map(
      ({ id, levels, defaultLevel }) => ({ id, levels, defaultLevel }),
    );
    return { status: "ready", models, total: models.length, partial: false };
  },
  async refreshModels(command, { client }) {
    heldTo(client, command.stamp);
    const agent = agentOf(command.provider);
    // A named subscription's program is asked itself: its list is its own, or its agent's.
    const named = client
      .subscriptions()
      ?.find((each) => !each.isDefault && accountIdOf(each) === command.account);
    const agents = foldedModels(client, agent);
    const { machine } = command;
    const there = modelsThere(client.state.workMachines, machine, agent);
    const before = there ?? (named && subscriptionModels(runsOn(named), [named])) ?? agents;
    let now: CatalogModel[];
    if (machine !== undefined) {
      const look = await client.call("machine.models", { machineId: machine, look: true });
      const found = machineCatalog((look as MachineModels).agents);
      now = found.filter((each) => each.provider === agent);
      // It lists none for this agent, so the menu stays as it was.
      if (now.length === 0) now = before;
    } else if (named) {
      const look = await client.call("agents.look", { subscription: named.id });
      const { models, modelsListed } = look as Pick<ShellSubscription, "models" | "modelsListed">;
      now = subscriptionModels(runsOn(named), [{ ...named, models, modelsListed }]) ?? agents;
    } else {
      const look = (await client.call("agents.look", {})) as { agents: ShellAgent[] };
      now = agentModels(agent, look as Shell);
    }
    const added = newIn(now, before);
    // Another computer's list never had what the menu showed before it was known.
    const unknown = machine !== undefined && there === undefined;
    const removed = newIn(unknown ? now : before, now);
    const result: ModelRefresh = {
      status: "done",
      provider: agent,
      added: added.names,
      addedCount: added.ids.length,
      removed: removed.names,
      removedCount: removed.ids.length,
      removedIds: removed.ids,
      outcome: "ready",
      configured: false,
      hostedList: null,
      counts: null,
      cut: null,
      partial: false,
      failed: false,
    };
    return result;
  },
  async setBotFastMode(command, { client }) {
    heldTo(client, command.stamp);
    if (command.on) {
      const bot = client.bot(command.botId);
      if (bot === undefined) throw new Error("This bot no longer exists.");
      const model = bot.model ?? DEFAULT_MODEL;
      const row = botModels(client, bot).find((each) => each.id === model);
      // While another computer hasn't said its models, this one's say nothing of the bot's.
      const known =
        bot.worksOn === undefined ||
        modelsThere(client.state.workMachines, bot.worksOn, bot.agent) !== undefined;
      if (known && row?.supportsFast !== true) throw new Error(NO_FAST_MODE);
    }
    await client.command("bot.update", { botId: command.botId, fast: command.on });
  },
  async listTaskModels(command, { client }) {
    heldTo(client, command.stamp);
    const bot = client.bot(command.task.botId);
    if (bot === undefined) throw new Error("This bot no longer exists.");
    // A task can't name the agent's default while its bot names a model: null is the bot's.
    const models = botModels(client, bot).filter(
      (each) => bot.model === null || each.id !== DEFAULT_MODEL,
    );
    return { status: "ready", models };
  },
  async setTaskModel(command, { client }) {
    heldTo(client, command.stamp);
    const { connectedAt } = command;
    if (connectedAt != null && connectedAt !== client.state.connection.connectedAt) {
      throw new Error(CHANGED_WHILE_CHOOSING);
    }
    const { key, botId } = command.task;
    const bot = client.bot(botId);
    if (bot === undefined) throw new Error("This bot no longer exists.");
    const { model, thinkingLevel, fastMode } = command.patch;
    // The bot's own model, or the agent's default, puts back the bot's choice, where it has one.
    const prefix = `${bot.agent}/`;
    const id =
      typeof model !== "string"
        ? null
        : model.startsWith(prefix)
          ? model.slice(prefix.length)
          : model;
    // The bot may have changed since the list was read. Null still asks for the bot's own.
    if (id === DEFAULT_MODEL && bot.model !== null) throw new Error(CHANGED_WHILE_CHOOSING);
    const own = id === null || id === DEFAULT_MODEL || (id === bot.model && !needsModel(bot));
    const before = client.state.tasksByBot[botId]?.find((each) => each.key === key);
    const change = {
      taskId: key,
      ...(model === undefined ? {} : { model: own ? null : id }),
      ...(thinkingLevel === undefined ? {} : { effort: thinkingLevel }),
      ...(fastMode === undefined ? {} : { fast: fastMode }),
    };
    const { at } = await client.command("task.model.set", change).catch((error: unknown) => {
      // Taken, though the connection was lost before the shell showed it.
      if (error instanceof OutcomeUnknownError && error.made !== undefined) return error;
      throw error;
    });
    // The engine's time, as its messages': this device's clock may be off, and the chat's line of
    // the change stands by it.
    return { at: at ?? Date.now(), patch: command.patch, previousEffort: before?.effort ?? null };
  },
} satisfies Handlers;
