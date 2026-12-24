// The models a bot or a task runs on, from the agents' lists the shell carries: the lists as the
// screens read them, a look that reads them again, a bot's fast mode, and a task's own choice.
import {
  CHANGED_WHILE_CHOOSING,
  MAX_REFRESH_NAME_CHARS,
  MAX_REFRESH_NAMES,
  NO_FAST_MODE,
  type CatalogModel,
  type ModelRefresh,
} from "@clawtrate/core";
import type { Shell, ShellAgent, ShellBot } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { agentModels, DEFAULT_MODEL, needsModel, subscriptionModels } from "../fold/accounts.ts";
import type { Handlers } from "../session.ts";
import { agentOf, heldTo } from "./bots.ts";

/** An agent's models as the accounts were last folded. */
const foldedModels = (client: EngineClient, agent: string): CatalogModel[] =>
  client.state.accounts.models.filter((each) => each.provider === agent);

/** The models a bot's turns run on: its named subscription's own list, else its agent's. */
const botModels = (client: EngineClient, bot: ShellBot): CatalogModel[] =>
  subscriptionModels(bot, client.subscriptions()) ?? foldedModels(client, bot.agent);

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
    const before = foldedModels(client, agent);
    const { agents } = (await client.call("agents.look", {})) as { agents: ShellAgent[] };
    const now = agentModels(agent, { agents } as Shell);
    const added = newIn(now, before);
    const removed = newIn(before, now);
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
      if (row?.supportsFast !== true) throw new Error(NO_FAST_MODE);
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
    const own = id === null || id === DEFAULT_MODEL || (id === bot.model && !needsModel(bot));
    const before = client.state.tasksByBot[botId]?.find((each) => each.key === key);
    await client.command("task.model.set", {
      taskId: key,
      ...(model === undefined ? {} : { model: own ? null : id }),
      ...(thinkingLevel === undefined ? {} : { effort: thinkingLevel }),
      ...(fastMode === undefined ? {} : { fast: fastMode }),
    });
    return { at: Date.now(), patch: command.patch, previousEffort: before?.effort ?? null };
  },
} satisfies Handlers;
