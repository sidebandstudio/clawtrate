import { shownList } from "../agents/models.ts";
import type { StateView } from "../types.ts";
import type { ShellModel } from "../wire/frames.ts";
import type { BotRow } from "./record.ts";

/** An effort the bot's model doesn't list: the tool refuses it first, naming those it does. */
export const EFFORT_NOT_OFFERED = { refused: "The bot's model doesn't offer that effort." };

/**
 * The models a bot chooses from, as its settings list them: its named subscription's own list when
 * that has one, else its agent's (`modelsOf` in `tools/subscriptions.ts`); none before a list. For
 * a bot on another computer, its program's own there, once that computer said it.
 */
export function modelsFor(
  state: StateView,
  bot: Pick<BotRow, "agent" | "subscription" | "worksOn">,
) {
  const there = bot.worksOn === null ? undefined : state.modelsThere(bot.worksOn, bot.agent);
  if (there !== undefined) return there;
  const listed = (id: string): readonly ShellModel[] | null => {
    const kept = state.subscriptionState(id);
    const shown = shownList(kept?.models, kept?.modelsAt);
    return shown.modelsListed ? shown.models : null;
  };
  return listed(bot.subscription) ?? listed(bot.agent) ?? [];
}

/**
 * The bot's model as its list has it: the one it names, or the list's default for the agent's own
 * choice; undefined when the list doesn't have it, which offers no effort and no fast mode.
 */
export const modelOf = (
  state: StateView,
  bot: Pick<BotRow, "agent" | "subscription" | "model" | "worksOn">,
): ShellModel | undefined =>
  modelsFor(state, bot).find((each) =>
    bot.model === null ? each.isDefault : each.id === bot.model,
  );

/** A menu can show this computer's list while another is away. Only its own list can refuse a save. */
export function effortRefused(
  state: StateView,
  on: Pick<BotRow, "agent" | "subscription" | "model" | "worksOn">,
  effort: string,
) {
  if (on.worksOn !== null && state.modelsThere(on.worksOn, on.agent) === undefined) return false;
  const model = modelOf(state, on);
  return model !== undefined && !model.efforts.includes(effort);
}
