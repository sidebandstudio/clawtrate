import { checkInDeciders } from "./checkins/commands.ts";
import { TURN_DECIDERS } from "./turns/commands.ts";
import type { Command, Decider } from "./types.ts";

const text = (command: Command, key: string): string | undefined => {
  const value = command.payload[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
};

/** Built-in deciders, one a command kind. */
export const DECIDERS: Record<string, Decider> = {
  "task.create"(_state, command, newId) {
    const botId = text(command, "botId");
    if (botId === undefined) return { refused: "A task needs a bot." };
    const taskId = newId();
    const title = text(command, "title") ?? "";
    return { events: [{ kind: "task.created", taskId, payload: { botId, title } }], effects: [] };
  },

  ...TURN_DECIDERS,
  ...checkInDeciders(),
};
