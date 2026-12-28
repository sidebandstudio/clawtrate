// What a bot's first chat says before anyone has written to it: what the bot does by itself and when
// it asks, as it is set now.
import type { Bot, ClawtrateState } from "@clawtrate/core";
import { doesByItself } from "@clawtrate/engine/ask-words";
import { botNotYet } from "./asks-not-yet.ts";
import { DECIDES_WORDS, decidesItself } from "./decides-itself.ts";
import { agentWord } from "./works-on-words.ts";

type Read = Pick<ClawtrateState, "connection" | "accounts" | "engineAgents" | "workMachines">;

/**
 * Null where it isn't known, as from a gateway or before the bot's agent is read, and for a bot that
 * is to ask where its program can't yet: its runs don't start there, and its settings say why.
 */
export function byItselfLine(state: Read, bot: Bot): string | null {
  const { permissions } = bot;
  const binding = state.accounts.bindings.find((each) => each.botId === bot.id);
  if (permissions === undefined || !binding?.provider) return null;
  const agent = binding.provider;
  if (decidesItself(state.engineAgents, agent)) return DECIDES_WORDS.text(agentWord(agent));
  if (permissions === "ask") {
    if (botNotYet(state, bot) !== null) return null;
    // What is known of its program is of the one on this computer.
    const account = state.accounts.accounts.find((each) => each.id === binding.account);
    if (bot.worksOn == null && account?.programNeeds === "asks") return null;
  }
  return doesByItself(bot.name, {
    permissions,
    agent,
    ...(bot.rules && { rules: bot.rules }),
    ...(bot.askFirst && { askFirst: bot.askFirst }),
  });
}
