// Agents that decide by themselves when a bot asks (`EngineAgent.canAskFirst` false): the row in the
// place of Ask before changes, and what is said before a bot that asks first changes to one.
import type { Bot, ClawtrateState } from "@clawtrate/core";
import { agentWord } from "./works-on-words.ts";

export const DECIDES_WORDS = {
  row: (agent: string) => `${agent} decides this itself.`,
  /** The question's title, and its first sentence where a sheet has a button of its own. */
  title: (bot: string, agent: string) => `${bot} won't be held to asking first on ${agent}.`,
  text: (agent: string) => `${agent} decides by itself when it asks.`,
  change: (subscription: string) => `Change to ${subscription}`,
};

type Agents = ClawtrateState["engineAgents"];

/** Whether `agent` decides that by itself; an engine that doesn't say so holds every agent to it. */
export const decidesItself = (
  agents: Readonly<Agents>,
  agent: string | null | undefined,
): boolean => agents?.find((each) => each.agent === agent)?.canAskFirst === false;

type Read = {
  engineAgents?: Agents;
  accounts: Pick<ClawtrateState["accounts"], "bindings">;
};

/** The agent the bot runs on, where that one decides by itself when it asks. */
export const decidesThere = (state: Read, bot: Pick<Bot, "id">): string | undefined => {
  const agent = state.accounts.bindings.find((each) => each.botId === bot.id)?.provider;
  return agent && decidesItself(state.engineAgents, agent) ? agent : undefined;
};

/** Whether the bot asks before changes where it runs now. */
export const asksFirstNow = (state: Read, bot: Pick<Bot, "id" | "permissions">): boolean =>
  bot.permissions === "ask" && decidesThere(state, bot) === undefined;

/** Whether the bot never asks where it runs now. One made on an agent that decides that is kept as "full". */
export const neverAsksNow = (state: Read, bot: Pick<Bot, "id" | "permissions">): boolean =>
  bot.permissions === "full" && decidesThere(state, bot) === undefined;

/** Whether changing the bot to `agent` needs the person's yes: it is set to ask first, and `agent` decides that. */
export const needsYes = (
  state: Read,
  bot: Pick<Bot, "id" | "permissions"> | undefined,
  agent: string,
): boolean =>
  bot?.permissions === "ask" &&
  decidesItself(state.engineAgents, agent) &&
  state.accounts.bindings.find((each) => each.botId === bot.id)?.provider !== agent;

/** What the sheet or question says of it, whole. */
export const notHeldTo = (bot: string, agent: string): string =>
  `${DECIDES_WORDS.title(bot, agentWord(agent))} ${DECIDES_WORDS.text(agentWord(agent))}`;
