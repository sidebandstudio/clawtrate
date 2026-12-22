// A bot's own effort and fast mode, changed from its chat (#3873): each with the write the effort
// menu and the fast mode switch in its settings make (`bot.update`), in one commit with the line
// that says it (`run-setting-changed`). The line keeps what was there and what the change set, so
// its Undo puts back what was there, while the setting is still as the change left it. A bot turns
// its fast mode off only: turning it on uses the person's plan faster, which only the person does.
import { levelName } from "@clawtrate/agents";
import { effortOn, shownList } from "../agents/models.ts";
import type { BotRow } from "./record.ts";
import { BOT_DECIDERS } from "./record.ts";
import { SETTING_CHANGED_SINCE, SETTING_NOTHING_TO_UNDO } from "./own-settings.ts";
import type {
  Command,
  Decider,
  Decision,
  NewEvent,
  Payload,
  Projector,
  StateView,
} from "../types.ts";
import type { ShellModel, TaskLine } from "../wire/frames.ts";

export type RunSetting = "effort" | "fast";
type Line = Extract<TaskLine, { kind: "run-setting-changed" }>;
/** What a line keeps of one change: the setting, and what it was and became. */
type Shown = {
  [S in RunSetting]: Omit<Extract<Line, { setting: S }>, "kind" | "botId" | "changeId" | "undone">;
}[RunSetting];

/** Why Undo is refused when the bot's model no longer offers the effort it would put back. */
export const effortGoneRefusal = (level: string) =>
  `That bot's model doesn't offer ${levelName(level)} now, so it was left as it is.`;

const NOT_THE_BOTS = { refused: "That task is not the bot's." };
const NOT_A_SETTING = { refused: "That change is not one of a bot's own settings." };
/** An effort the bot's model doesn't list: the tool refuses it first, naming those it does. */
const NOT_OFFERED = { refused: "The bot's model doesn't offer that effort." };

/**
 * The models a bot chooses from, as its settings list them: its named subscription's own list when
 * that has one, else its agent's (`modelsOf` in `tools/subscriptions.ts`); none before a list.
 */
function modelsFor(state: StateView, bot: Pick<BotRow, "agent" | "subscription">) {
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
  bot: Pick<BotRow, "agent" | "subscription" | "model">,
): ShellModel | undefined =>
  modelsFor(state, bot).find((each) =>
    bot.model === null ? each.isDefault : each.id === bot.model,
  );

/** What a line says, as the task's text holds it. */
function lineText(line: Line, name: string): string {
  if (line.setting === "fast") return `${name} turned off fast mode.`;
  const [from, to] = [levelName(line.fromShown), levelName(line.to)];
  return `${name} changed how hard it thinks from ${from} to ${to}.`;
}

/** The bot's `bot.update`, as its settings send it, under this command. */
const update = (state: StateView, command: Command, payload: Payload, newId: () => string) =>
  (BOT_DECIDERS["bot.update"] as Decider)(state, { ...command, payload }, newId);

/** The update `payload` of `bot`, with the line that says it in `taskId`, in one commit. */
function changed(
  state: StateView,
  command: Command,
  newId: () => string,
  bot: BotRow,
  taskId: string,
  payload: Payload,
  shown: Shown,
): Decision {
  const put = update(state, command, { botId: bot.id, ...payload }, newId);
  if ("refused" in put) return put;
  // The change's own id: its receipt says when it was recorded, for Undo (`runSettingLine`).
  const line = {
    kind: "run-setting-changed",
    botId: bot.id,
    changeId: command.id,
    ...shown,
    undone: false,
  } as Line;
  const said: NewEvent = {
    kind: "message.sent",
    taskId,
    payload: {
      messageId: newId(),
      role: "system",
      text: lineText(line, bot.name),
      status: "whole",
      ordinal: (state.messages(taskId).at(-1)?.ordinal ?? 0) + 1,
      line,
    },
  };
  return { ...put, events: [...put.events, said] };
}

const NOTHING: Decision = { events: [], effects: [] };

export const RUN_SETTING_DECIDERS: Record<string, Decider> = {
  /**
   * The engine's, for a bot's own `set_effort` or `set_fast_mode` in its task `taskId`; no client
   * sends it. `effort` sets one its model offers; `fast` turns fast mode off. Nothing is written,
   * and no line goes in, when the setting is already as asked: for effort, when the effort menu
   * shows that level already.
   */
  "bot.run-setting.change"(state, command, newId) {
    const { botId, taskId, setting, effort } = command.payload;
    const bot = typeof botId === "string" ? state.bot(botId) : undefined;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (bot === undefined || task === undefined || task.botId !== bot.id) return NOT_THE_BOTS;
    if (setting === "fast") {
      if (!bot.fast) return NOTHING;
      const shown = { setting: "fast", from: true, to: false } as const;
      return changed(state, command, newId, bot, task.id, { fast: false }, shown);
    }
    if (setting !== "effort" || typeof effort !== "string") return NOT_A_SETTING;
    const model = modelOf(state, bot);
    if (!(model?.efforts ?? []).includes(effort)) return NOT_OFFERED;
    // The level the effort menu shows: the bot's own, or, with none its model offers, the model's.
    const fromShown = effortOn(model, bot.effort)!;
    if (fromShown === effort) return NOTHING;
    const shown = { setting: "effort", from: bot.effort, fromShown, to: effort } as const;
    return changed(state, command, newId, bot, task.id, { effort }, shown);
  },

  /**
   * Puts back what a bot's own change `changeId` of the bot `botId`'s effort or fast mode replaced,
   * with the same `bot.update` its settings send, while the setting is still as the change left
   * it; its line says so in the same commit. Refused for a line that isn't there, is another
   * bot's or is undone, or names a bot made after the change; and for an effort the bot's model no
   * longer offers, which is never set.
   */
  "bot.run-setting.undo"(state, command, newId) {
    const { botId, changeId } = command.payload;
    const found = typeof changeId === "string" ? state.runSettingLine(changeId) : undefined;
    const message = found === undefined ? undefined : state.message(found.messageId);
    const line = message?.line;
    if (line?.kind !== "run-setting-changed" || line.undone || line.botId !== botId) {
      return { refused: SETTING_NOTHING_TO_UNDO };
    }
    const bot = state.bot(line.botId);
    if (bot === undefined || bot.botSequence > found!.sequence) {
      return { refused: SETTING_NOTHING_TO_UNDO };
    }
    let back: Payload;
    if (line.setting === "fast") {
      if (bot.fast !== line.to) return { refused: SETTING_CHANGED_SINCE };
      back = { botId: bot.id, fast: line.from };
    } else {
      if (bot.effort !== line.to) return { refused: SETTING_CHANGED_SINCE };
      const offered = modelOf(state, bot)?.efforts ?? [];
      if (line.from !== null && !offered.includes(line.from)) {
        return { refused: effortGoneRefusal(line.from) };
      }
      back = { botId: bot.id, effort: line.from };
    }
    const put = update(state, command, back, newId);
    if ("refused" in put) return put;
    const undone: NewEvent = {
      kind: "bot.run-setting.undone",
      taskId: message!.taskId,
      payload: { changeId, messageId: found!.messageId },
    };
    return { ...put, events: [...put.events, undone] };
  },
};

export const RUN_SETTING_PROJECTORS: Record<string, Projector> = {
  "bot.run-setting.undone"(db, event) {
    db.prepare(
      "UPDATE messages SET line_json = json_set(line_json, '$.undone', json('true')) WHERE id = ?",
    ).run(String(event.payload.messageId));
    db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  },
};
