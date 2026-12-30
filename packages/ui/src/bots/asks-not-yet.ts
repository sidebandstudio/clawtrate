// An agent whose bots can't ask before changes where they run yet (`EngineAgent.asksNotYet`): a bot
// that is to ask doesn't run there. Its switch and New bot's choice stay in sight, turned off, and
// say so; nothing turns the setting off by itself.
import type { Bot, ClawtrateState } from "@clawtrate/core";
import {
  asksNotYetFact,
  asksNotYetLine,
  forOthers,
  notYetLine,
  notYetThere,
} from "@clawtrate/engine/ask-words";
import { agentWord } from "./works-on-words.ts";

export { asksNotYetFact, asksNotYetLine };

/**
 * What adding a bot from a file says there, where nothing chooses its agent. It is always added to
 * this engine's own computer, which has no limit below full access.
 */
export const addNotYetLine = (program: string, name = "this bot"): string =>
  `${asksNotYetFact(program)} To add ${name} here, give it full access.`;

type Read = {
  connection: Pick<ClawtrateState["connection"], "canManage">;
  accounts: Pick<ClawtrateState["accounts"], "accounts" | "bindings">;
  workMachines?: ClawtrateState["workMachines"];
};

/** The agent `agent` by its name, where its bots can't ask yet on `worksOn` (none: this engine's computer). */
export function notYetOn(
  {
    accounts,
    workMachines,
  }: Pick<Read, "workMachines"> & { accounts: Pick<Read["accounts"], "accounts"> },
  agent: string | null | undefined,
  worksOn: string | null | undefined,
): string | null {
  if (!agent) return null;
  const cant =
    worksOn == null
      ? accounts.accounts.find((each) => each.provider === agent)?.asksNotYet === true
      : notYetThere(saidOf(workMachines, worksOn), agent) !== false;
  return cant ? agentWord(agent) : null;
}

const saidOf = (machines: Read["workMachines"], id: string) =>
  machines?.find((each) => each.id === id)?.asksNotYet;

/**
 * What a bot's Ask before changes says where its agent can't yet; null where it can. Someone who can't
 * change the bot is told whom to ask.
 */
export function botNotYet(
  state: Read,
  bot: Pick<Bot, "id" | "name" | "worksOn" | "permissions">,
): string | null {
  const agent = state.accounts.bindings.find((each) => each.botId === bot.id)?.provider;
  const program = notYetOn(state, agent, bot.worksOn);
  if (program === null) return null;
  const limited = bot.worksOn != null && saidOf(state.workMachines, bot.worksOn)?.limited === true;
  if (!limited && bot.permissions !== "ask") return asksNotYetFact(program);
  const line = notYetLine(limited ? "limited" : true, program, bot.name);
  return state.connection.canManage ? line : forOthers(line);
}

/**
 * Why the bot, which asks first, can't be put on `agent` on this engine's computer, where a copy of
 * it goes too; null for one that can.
 */
export function cantGoHere(
  accounts: Pick<ClawtrateState["accounts"], "accounts">,
  bot: Pick<Bot, "name" | "permissions">,
  agent: string | null | undefined,
): string | null {
  const program = bot.permissions === "ask" ? notYetOn({ accounts }, agent, null) : null;
  return program === null ? null : asksNotYetLine(program, bot.name);
}
