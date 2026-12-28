// What a bot's first chat says before anyone has written to it: what the bot does by itself and when
// it asks, as it is set now.
import type { Bot, ClawtrateState } from "@clawtrate/core";
import { doesByItself, notYetThere } from "@clawtrate/engine/ask-words";
import { botNotYet } from "./asks-not-yet.ts";
import { DECIDES_WORDS, decidesItself } from "./decides-itself.ts";
import { agentWord } from "./works-on-words.ts";

type Read = Pick<ClawtrateState, "connection" | "accounts" | "engineAgents" | "workMachines">;

/**
 * Show no line until the bot's agent is known, or when its computer can't run it under the
 * current settings. The bot's settings explain why.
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
  } else if (bot.worksOn != null) {
    const machine = state.workMachines?.find((each) => each.id === bot.worksOn);
    if (notYetThere(machine?.asksNotYet, agent) === "limited") return null;
  }
  return doesByItself(bot.name, {
    permissions,
    agent,
    ...(bot.rules && { rules: bot.rules }),
    ...(bot.askFirst && { askFirst: bot.askFirst }),
  });
}
