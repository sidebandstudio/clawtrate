// "Ask ‹bot› to fix this" in Get help on the engine (#1649): which bot takes the problem over, from
// what the app already has of each (its subscription, its folder, the computer it works on) and what
// the panel just found. The bot that failed comes first, when it can answer; else the first in the
// sidebar that can. The press is the person's own message, in fixed words. Why the run failed goes
// in only for a screen that says so first (`cause`): the Mac's does, the iPhone's doesn't.
//
// On a subscription at its limit, the panel also says until when, and which other one the bot could
// use (`limitNote`): the card it was opened from names only one of the same program's.
import {
  chatsOwnModel,
  DEFAULT_MODEL,
  listedBots,
  type Bot,
  type BotBinding,
  type ClawtrateState,
  type HelpCheck,
} from "@clawtrate/core";
import { cantGoHere } from "./bots/asks-not-yet.ts";
import { canStartOn, providerName, untilWords } from "./bots/runs-on-words.ts";
import type { HelpCause } from "./help-reason.ts";

/** A bot's name in the person's own words: on one line, in quotes it can't end itself. */
const quoted = (name: string): string =>
  `"${name.replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]+/gu, " ").replace(/["“”]/gu, "'")}"`;

/** Each reason as the message says it. Never an error, a step or a check's line: they can hold a path. */
const CAUSES: Record<HelpCause, string> = {
  rules: "The agent couldn't enforce the bot's rules for that run. ",
  "free-models": "That run reached the limit for free models. ",
};

export const HELP_ASK_WORDS = {
  ask: (bot: string) => `Ask ${bot} to fix this`,
  message: (bot: string, cause: HelpCause | null = null) =>
    `Get help found a problem with ${quoted(bot)}. ${cause === null ? "" : CAUSES[cause]}` +
    "Find out what's wrong, fix what you can and check that it worked.",
  /** Under Ask, whose chat it opens, where that bot shares the failed one's name, and what it says. */
  opens: (bot: string, namesake: boolean, cause: HelpCause | null) =>
    `Asking opens a new chat with ${namesake ? "another bot named " : ""}${bot}` +
    (cause === null
      ? ", without attaching the error."
      : ". The message says why the run failed, but doesn't attach the error."),
  /** No bot can take it over: the panel's own repairs come first, where it has one to press. */
  none: (fixable: boolean) =>
    `No bot can answer right now.${fixable ? " Fix this here first." : ""}`,
  limitUntil: (until: string) => `The limit lasts until ${until}.`,
  couldUse: (bot: string, others: string) => `${bot} could use ${others}.`,
  noOther: (bot: string) => `There is no other subscription ${bot} could use now.`,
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

/** `cause`: why the run failed, sent only by a screen that says it goes along. */
export function helpAsk(
  state: Pick<
    ClawtrateState,
    "connection" | "bots" | "tasksByBot" | "transcripts" | "accounts" | "help" | "engineAgents"
  >,
  cause: HelpCause | null = null,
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
  // A chat's own model that was refused is the person's to change, with Change model on its line: no
  // bot has a tool for it. In a new chat the bot goes by its own. The run says which it was refused,
  // whatever the chat has now.
  const { key, runId } = help.subject?.run ?? {};
  const run = state.transcripts[key ?? ""]?.runs.find((each) => each.id === runId);
  const chats = run
    ? run.error?.kind === "model-refused" && (run.error.choice ?? DEFAULT_MODEL) !== its?.model
    : chatsOwnModel(state, failed.id, key);
  if (chats && wrong.every((check) => check.fix === "model")) return null;
  // What the panel looked at just now holds for each bot on the same subscription here, and a
  // missing program for each bot on it, whatever the app was told before.
  const here = failed.worksOn === undefined;
  const missing = here && wrong.some((check) => check.fix === "install");
  const down = here && wrong.some(({ id }) => id === "program" || id === "subscription");
  const stopped = wrong.some(
    (check) => STOPS_IT.has(check.id) || (check.fix === "model" && !chats),
  );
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
    // One that is to ask before changes doesn't run where its program can't do that yet.
    if (cantGoHere(accounts, bot, on.provider) !== null) return false;
    if (on.model === "default" && !PICKS_ITS_MODEL.has(on.provider)) return false;
    return account.status !== "not-found" && canStartOn(account, help.checkedAt ?? 0);
  };
  // A program that asks as its own settings say puts up a card for each step, and one more ahead of
  // the engine's own for a move: its bots aren't asked.
  const asksItself = (bot: Bot) =>
    engineAgents?.find((each) => each.agent === bindingOf(bot)?.provider)?.canAskFirst === false;
  const able = [failed, ...listedBots(state)].filter(canAnswer);
  const bot = able.find((each) => !asksItself(each));
  if (bot !== undefined) return { bot, text: HELP_ASK_WORDS.message(failed.name, cause) };
  return able.length === 0 ? "none" : null;
}

/** What the panel adds under a limit it found; null while the bot's subscription is at none. */
export function limitNote(
  state: Pick<ClawtrateState, "bots" | "accounts" | "help">,
): string | null {
  const { accounts, bots, help } = state;
  const now = help?.checkedAt ?? 0;
  const bot = bots.find((each) => each.id === help?.subject?.botId);
  const on = accounts.bindings.find((each) => each.botId === bot?.id)?.account;
  const out = accounts.accounts.find((each) => each.id === on)?.out;
  if (bot === undefined || out === undefined) return null;
  if (out.until !== null && out.until <= now) return null;
  const others = accounts.accounts
    .filter((each) => each.id !== on && each.status !== "not-found" && canStartOn(each, now))
    .map((each) => providerName(each, accounts.accounts));
  return [
    ...(out.until === null ? [] : [HELP_ASK_WORDS.limitUntil(untilWords(out.until, now))]),
    others.length === 0
      ? HELP_ASK_WORDS.noOther(bot.name)
      : HELP_ASK_WORDS.couldUse(
          bot.name,
          // Made here, not as the file loads: the iPhone imports `helpAsk`, and Hermes may lack it.
          new Intl.ListFormat("en-US", { type: "disjunction" }).format(others),
        ),
  ].join(" ");
}
