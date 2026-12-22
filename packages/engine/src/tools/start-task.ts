import { z } from "zod";
import { MAX_TASK_CHAIN } from "./record.ts";
import { defineTool, MAX_TASKS_PER_TURN, startCounted, startRefusal } from "./tool.ts";

/** The task a call starts: the bot's own, with its first message, title and hand-off. */
const startOf = (botId: string, text: string, title: string | undefined, handoff: string) => ({
  botId,
  text,
  ...(handoff !== "background" && { handoff }),
  ...(title === undefined ? {} : { title }),
});

export const startTask = defineTool({
  name: "start_task",
  description:
    "Starts a new task of your own, separate from this one, with a first message that you run " +
    "as its own turn. When the person asks for a task to do the work, give it the whole job " +
    "with 'here' or 'task'. Brief it fully, including constraints. The person's attached files " +
    "go with the brief and this turn ends on success. Only use 'background' for independent " +
    "work when you still have a different job here. Returns the new task's id, " +
    `which read_task reads. One turn can start at most ${MAX_TASKS_PER_TURN} tasks, with ` +
    `start_task, message_bot and message_task together, and tasks started from tasks go at most ` +
    `${MAX_TASK_CHAIN} deep.`,
  input: {
    handoff: z
      .enum(["here", "task", "background"])
      .describe(
        "Choose 'here' to return the final reply and files to this chat automatically, or 'task' " +
          "to keep the result in the new task. Both end this turn. 'background' leaves this turn " +
          "running for separate work, without copying attachments or returning a result.",
      ),
    message: z.string().min(1).max(20_000).describe("The new task's first message."),
    title: z
      .string()
      .max(200)
      .optional()
      .describe("A short name for the task; made from the message when left out."),
  },
  refusal({ message, title, handoff }, context) {
    return startRefusal(context, startOf(context.botId, message, title, handoff), "start_task");
  },
  run({ message, title, handoff }, context) {
    const { taskId, found } = startCounted(
      context,
      startOf(context.botId, message, title, handoff),
      "start_task",
    );
    const next =
      handoff === "here"
        ? " The task owns the work. Its result will appear here automatically. End this turn now."
        : handoff === "task"
          ? " The work and result stay in that task. End this turn now."
          : "";
    // One an earlier attempt of this turn started is named by the call that started it, alone.
    const text = `Started task ${taskId}.${next}`;
    return found ? text : { text, startedTaskId: taskId };
  },
});
