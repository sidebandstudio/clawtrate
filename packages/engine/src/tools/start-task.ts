import { z } from "zod";
import { defineTool, refuse, runningTurn } from "./tool.ts";

/** One turn starts at most this many tasks with `start_task`. */
export const MAX_TASKS_PER_TURN = 5;

export const startTask = defineTool({
  name: "start_task",
  description:
    "Starts a new task of your own, separate from this one, with a first message that you run " +
    "as its own turn. Use it for work that should go on by itself. Returns the new task's id, " +
    `which read_task reads. One turn can start at most ${MAX_TASKS_PER_TURN} tasks.`,
  input: {
    message: z.string().min(1).max(20_000).describe("The new task's first message."),
    title: z
      .string()
      .max(200)
      .optional()
      .describe("A short name for the task; made from the message when left out."),
  },
  run({ message, title }, context) {
    const { botId, taskId } = context;
    const started = context.startedThisTurn(runningTurn(context));
    if (started.count >= MAX_TASKS_PER_TURN) {
      return refuse(`This turn has already started ${MAX_TASKS_PER_TURN} tasks.`);
    }
    const result = context.commit("task.start", {
      botId,
      text: message,
      ...(title === undefined ? {} : { title }),
      startedBy: { botId, taskId },
    });
    if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    started.count += 1;
    return `Started task ${String(result.events[0]?.taskId)}.`;
  },
});
