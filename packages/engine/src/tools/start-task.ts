import { z } from "zod";
import { MAX_TASK_CHAIN } from "./record.ts";
import { defineTool, MAX_TASKS_PER_TURN, startCounted } from "./tool.ts";

export const startTask = defineTool({
  name: "start_task",
  description:
    "Starts a new task of your own, separate from this one, with a first message that you run " +
    "as its own turn. Use it for work that should go on by itself. Returns the new task's id, " +
    `which read_task reads. One turn can start at most ${MAX_TASKS_PER_TURN} tasks, with ` +
    `start_task and message_bot together, and tasks started from tasks go at most ` +
    `${MAX_TASK_CHAIN} deep.`,
  input: {
    message: z.string().min(1).max(20_000).describe("The new task's first message."),
    title: z
      .string()
      .max(200)
      .optional()
      .describe("A short name for the task; made from the message when left out."),
  },
  run({ message, title }, context) {
    const events = startCounted(
      context,
      {
        botId: context.botId,
        text: message,
        ...(title === undefined ? {} : { title }),
      },
      "start_task",
    );
    const taskId = String(events[0]?.taskId);
    return { text: `Started task ${taskId}.`, startedTaskId: taskId };
  },
});
