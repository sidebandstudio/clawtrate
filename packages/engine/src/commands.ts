import { BOT_COMMANDS_DECIDERS } from "./bots/agent-commands.ts";
import { BOT_DECIDERS } from "./bots/record.ts";
import { CHECKIN_DECIDERS } from "./checkins/commands.ts";
import { subscriptionDeciders } from "./subscriptions/record.ts";
import { TASK_DECIDERS } from "./tasks/commands.ts";
import { MAIN_TASK_DECIDERS } from "./tasks/main.ts";
import { IMPORT_DECIDERS, IMPORT_WORK_DECIDERS } from "./import/record.ts";
import { PUT_DECIDERS } from "./tools/put.ts";
import { TOOL_DECIDERS } from "./tools/record.ts";
import { TURN_DECIDERS } from "./turns/commands.ts";
import type { Command, Decider } from "./types.ts";

const text = (command: Command, key: string): string | undefined => {
  const value = command.payload[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
};

/** Built-in deciders, one a command kind. */
export const DECIDERS: Record<string, Decider> = {
  "task.create"(state, command, newId) {
    const botId = text(command, "botId");
    if (botId === undefined) return { refused: "A task needs a bot." };
    if (state.bot(botId)?.status !== "ready") return { refused: "That bot is not ready." };
    const taskId = newId();
    const title = text(command, "title") ?? "";
    return { events: [{ kind: "task.created", taskId, payload: { botId, title } }], effects: [] };
  },

  ...TURN_DECIDERS,

  /** A message reaches only a ready bot's task. */
  "message.send"(state, command, newId) {
    const taskId = text(command, "taskId");
    const task = taskId === undefined ? undefined : state.task(taskId);
    if (task !== undefined && state.bot(task.botId)?.status !== "ready") {
      return { refused: "That bot is not ready." };
    }
    return (TURN_DECIDERS["message.send"] as Decider)(state, command, newId);
  },

  ...TASK_DECIDERS,
  ...MAIN_TASK_DECIDERS,
  ...BOT_DECIDERS,
  ...BOT_COMMANDS_DECIDERS,
  ...IMPORT_DECIDERS,
  ...IMPORT_WORK_DECIDERS,
  ...TOOL_DECIDERS,
  ...PUT_DECIDERS,
  ...CHECKIN_DECIDERS,
  ...subscriptionDeciders(),
};
