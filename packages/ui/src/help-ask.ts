// "Ask ‹bot› to fix this" in Get help on the engine (#1649): which bot takes the problem over, from
// what the app already has of each (its subscription, its folder, the computer it works on) and what
// the panel just found. The bot that failed comes first, when it can answer; else the first in the
// sidebar that can. The press is the person's own message, in one fixed sentence.
import {
  listedBots,
  type Bot,
  type BotBinding,
  type ClawtrateState,
  type HelpCheck,
} from "@clawtrate/core";
import { canStartOn } from "./bots/runs-on-words.ts";

export const HELP_ASK_WORDS = {
  ask: (bot: string) => `Ask ${bot} to fix this`,
  message: (bot: string) =>
    `Get help found a problem with ${bot}. Find out what's wrong, fix what you can and check that it worked.`,
  /** No bot can take it over: the panel's own repairs come first, where it has one to press. */
  none: (fixable: boolean) =>
    `No bot can answer right now.${fixable ? " Fix this here first." : ""}`,
} as const;

/** The programs that run a bot with no model chosen (`CHOICE_REQUIRED` in the engine's frames). */
const PICKS_ITS_MODEL: ReadonlySet<string | null> = new Set(["claude", "codex"]);

/** What of the panel's checks keeps the bot it is about from answering. */
const STOPS_IT: ReadonlySet<HelpCheck["id"]> = new Set([
  "computer",
  "program",
  "subscription",
  "folder",
]);

/** The bot to ask and the message it gets; "none" when no bot can answer; null for no button. */
export type HelpAsk = { bot: Bot; text: string } | "none" | null;

export function helpAsk(
  state: Pick<
    ClawtrateState,
    "connection" | "bots" | "tasksByBot" | "accounts" | "help" | "engineAgents"
  >,
): HelpAsk {
  const { connection, bots, accounts, help, engineAgents } = state;
  // An engine from before `check_bot` gives a bot nothing to find the problem with. A bot's repairs
  // are its settings', so the button is for whom those are.
  if (connection.status !== "connected" || !connection.checksBots || !connection.canManage)
    return null;
  const failed = bots.find((each) => each.id === help?.subject?.botId);
  const wrong = help?.checks.filter((check) => check.outcome === "problem") ?? [];
  if (!help || failed === undefined || wrong.length === 0) return null;
  const bindingOf = (bot: Bot): BotBinding | undefined =>
    accounts.bindings.find((each) => each.botId === bot.id);
  const its = bindingOf(failed);
  // What the panel looked at just now holds for each bot on the same subscription here, and a
  // missing program for each bot on it, whatever the app was told before.
  const here = failed.worksOn === undefined;
  const missing = here && wrong.some((check) => check.fix === "install");
  const down = here && wrong.some(({ id }) => id === "program" || id === "subscription");
  const stopped = wrong.some((check) => STOPS_IT.has(check.id) || check.fix === "model");
  const canAnswer = (bot: Bot): boolean => {
    if (bot.id === failed.id && stopped) return false;
    if (
      bot.worksOn !== undefined ||
      bot.missingFolder !== undefined ||
      bot.needsSubscription ||
      bot.arriving ||
      bot.cantChat
    )
      return false;
    const on = bindingOf(bot);
    const account = accounts.accounts.find((each) => each.id === on?.account);
    if (on === undefined || account === undefined) return false;
    if ((missing && on.provider === its?.provider) || (down && on.account === its?.account))
      return false;
    if (on.model === "default" && !PICKS_ITS_MODEL.has(on.provider)) return false;
    return account.status !== "not-found" && canStartOn(account, help.checkedAt ?? 0);
  };
  // A program that asks as its own settings say puts up a card for each step, and one more ahead of
  // the engine's own for a move: its bots aren't asked.
  const asksItself = (bot: Bot) =>
    engineAgents?.find((each) => each.agent === bindingOf(bot)?.provider)?.canAskFirst === false;
  const able = [failed, ...listedBots(state)].filter(canAnswer);
  const bot = able.find((each) => !asksItself(each));
  if (bot !== undefined) return { bot, text: HELP_ASK_WORDS.message(failed.name) };
  return able.length === 0 ? "none" : null;
}
