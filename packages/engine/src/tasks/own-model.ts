// The model one chat runs on for itself, changed by its bot when the person asks there, as an entry of
// `setting-changes.ts`. The value is the chat's own model and effort, each null where it goes by its
// bot's. A bot's own model is `bot.update` (`set_bot_model` in `tools/subscriptions.ts`).
import { levelName } from "@clawtrate/agents";
import { modelOf } from "../bots/effort.ts";
import type { SettingEntry } from "../setting-changes.ts";
import { billedByUse, MODEL_COST } from "../subscriptions/record.ts";
import type { StateView } from "../types.ts";
import { AGENT_NAMES } from "../wire/subscription-name.ts";

export interface ChatModel {
  readonly model: string | null;
  readonly effort: string | null;
}

/** What the chat's next run uses, as a sentence names it. */
function called(state: StateView, botId: string, { model }: ChatModel): string | undefined {
  const bot = state.bot(botId);
  if (bot === undefined) return undefined;
  const used = model ?? bot.model;
  return used === null
    ? `the model ${AGENT_NAMES[bot.agent]} picks`
    : (modelOf(state, { ...bot, model: used })?.name ?? used);
}

export const CHAT_MODEL: SettingEntry = {
  command: "task.model.set",
  place: "the chat's model menu",
  personsOnly: true,
  managers: true,
  billed(state, of, to) {
    const task = state.task(of);
    const bot = state.bot(task?.botId ?? "");
    // More effort alone only uses the plan.
    if (task?.model === (to as ChatModel).model) return false;
    return bot?.worksOn === null && billedByUse(state, bot.subscription);
  },
  read(state, of) {
    const task = state.task(of);
    return task && { model: task.model, effort: task.effort };
  },
  write: (of, value) => ({ taskId: of, ...(value as ChatModel) }),
  words(state, of, from, to) {
    const botId = state.task(of)?.botId;
    if (botId === undefined) return undefined;
    const [was, now] = [from as ChatModel, to as ChatModel];
    const [before, after] = [called(state, botId, was), called(state, botId, now)];
    if (before === undefined || after === undefined) return undefined;
    if (was.model === now.model && was.effort !== null && now.effort !== null)
      return {
        said: (bot) => `${bot} now thinks at ${levelName(now.effort!)}, in this chat only.`,
        undone: `This chat thinks at ${levelName(was.effort)} again.`,
        card: "",
      };
    return {
      said: (bot) =>
        now.model === null
          ? `This chat now uses ${after}, as ${bot} does everywhere.`
          : `${bot} now uses ${after}, in this chat only.`,
      undone: `This chat uses ${before} again.`,
      // Only where it can cost money: it is refused where another change would ask.
      card: `Use ${after} in this chat?\n${MODEL_COST}`,
    };
  },
};
