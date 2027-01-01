// A bot's own fast mode turned on from its chat, as an entry of `setting-changes.ts`. It costs the
// person more, so only their own message asks for it. Where the plan itself pays, it only runs out
// faster, and the change goes at once. Where it is billed on top of the plan, or nobody can tell, a
// card says so first. Turning it off is `bot.run-setting.change` (`run-settings.ts`).
//
// Who pays, as each program's own documentation has it. Claude Code bills it to usage credits, even
// while the plan has room (https://code.claude.com/docs/en/fast-mode). Codex signed in with ChatGPT
// takes it from the plan at a higher rate, and with an API key it is billed by use
// (https://developers.openai.com/codex/pricing, https://developers.openai.com/codex/speed).
import { FAST_MODE_COST } from "@clawtrate/core";
import type { SettingEntry } from "../setting-changes.ts";
import type { StateView } from "../types.ts";
import type { SubscriptionLimits } from "../wire/frames.ts";
import type { BotRow } from "./record.ts";

/** Whether the bot's subscription is a plan whose own limits its program reports to this engine. */
function onPlan(state: StateView, bot: BotRow): boolean {
  // What a sign-in on another computer is billed isn't known here.
  if (bot.worksOn !== null) return false;
  const kept = state.subscriptionState(bot.subscription)?.limits;
  if (kept == null) return false;
  const limits = JSON.parse(kept) as Partial<SubscriptionLimits>;
  return limits.none !== true && (limits.windows?.length ?? 0) > 0;
}

/** What fast mode costs the person whose bot this is, for the card. */
function cost(state: StateView, bot: BotRow): string {
  if (!onPlan(state, bot)) return "It can be billed at a higher price for each reply.";
  return bot.agent === "codex"
    ? "It uses your plan's limit faster."
    : "It is billed on top of your plan, even while your plan has room.";
}

export const FAST_MODE: SettingEntry = {
  command: "bot.update",
  place: "the bot's settings",
  personsOnly: true,
  billed(state, of) {
    const bot = state.bot(of);
    return bot === undefined || bot.agent !== "codex" || !onPlan(state, bot);
  },
  read: (state, of) => state.bot(of)?.fast,
  write: (of, value) => ({ botId: of, fast: value }),
  words(state, of, _from, to) {
    const bot = state.bot(of);
    if (bot === undefined || to !== true) return undefined;
    return {
      said: () => `${bot.name} turned on fast mode. ${FAST_MODE_COST}`,
      undone: "Fast mode is off again.",
      card: `Turn on fast mode for ${bot.name}?\n${cost(state, bot)}`,
    };
  },
};
