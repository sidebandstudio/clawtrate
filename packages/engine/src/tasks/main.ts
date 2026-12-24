// Each bot's main task: the conversation it opens on. Made with the bot, never archived or deleted,
// and replaced only by a new one, the old one staying as an ordinary task.
import { randomUUID } from "node:crypto";
import type { EngineRecord } from "../record.ts";
import { lineIn } from "../turns/commands.ts";
import { nextMain } from "../turns/speaker.ts";
import type { Decider, NewEvent } from "../types.ts";

/** Why a main task is not archived or deleted. */
export const MAIN_TASK_STAYS =
  "That is the bot's main conversation. Start a new main conversation instead.";

/** A new, empty main task for the bot; it is named by its first message, as any task is. */
export const mainTaskCreated = (botId: string, taskId: string): NewEvent => ({
  kind: "task.created",
  taskId,
  payload: { botId, title: "", main: true },
});

export const MAIN_TASK_DECIDERS: Record<string, Decider> = {
  /**
   * The bot's main task becomes an ordinary one, with all it had, and a new one is made, which with a
   * team stays the same person's (`nextMain`).
   */
  "task.main.new"(state, command, newId) {
    const { botId } = command.payload;
    const bot = typeof botId === "string" ? state.bot(botId) : undefined;
    if (bot === undefined) return { refused: "That bot does not exist." };
    if (bot.status === "removed") return { refused: "That bot is removed." };
    const old = state.mainTask(bot.id);
    const demoted: NewEvent[] =
      old === undefined ? [] : [{ kind: "task.demoted", taskId: old.id, payload: {} }];
    const { whose, said } = nextMain(state, old?.id, command.from);
    const taskId = newId();
    const { payload, ...made } = mainTaskCreated(bot.id, taskId);
    const line = said === undefined ? [] : [lineIn(state, taskId, said, newId())];
    const events = [...demoted, { ...made, payload: { ...payload, ...whose } }, ...line];
    return { events, effects: [] };
  },

  /** The engine's own, at start: every bot without a main task gets one. */
  "task.main.check"(state, _command, newId) {
    const events = state
      .bots()
      .filter((bot) => state.mainTask(bot.id) === undefined)
      .map((bot) => mainTaskCreated(bot.id, newId()));
    return { events, effects: [] };
  },
};

/** Gives every bot in the record without a main task one, in one commit. */
export function checkMainTasks(record: EngineRecord, at: number): void {
  record.commit({ id: `main-tasks:${randomUUID()}`, kind: "task.main.check", payload: {}, at });
}
