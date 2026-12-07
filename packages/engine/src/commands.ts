import { BOT_DECIDERS } from "./bots/record.ts";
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

  "message.send"(state, command, newId) {
    const taskId = text(command, "taskId");
    const body = text(command, "text");
    if (taskId === undefined || state.task(taskId) === undefined) {
      return { refused: "That task does not exist." };
    }
    if (body === undefined) return { refused: "A message needs text." };
    const messageId = newId();
    const ordinal = (state.messages(taskId).at(-1)?.ordinal ?? 0) + 1;
    return {
      events: [
        {
          kind: "message.sent",
          taskId,
          payload: { messageId, role: "person", text: body, ordinal },
        },
      ],
      // A turn runs inside the agent process, so it cannot outlive it.
      effects: [{ kind: "turn.start", taskId, payload: { messageId }, diesWithAgent: true }],
    };
  },
  ...BOT_DECIDERS,
};
