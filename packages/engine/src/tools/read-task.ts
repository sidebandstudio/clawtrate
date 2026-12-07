import { z } from "zod";
import { cutAtWord } from "../tasks/commands.ts";
import { defineTool, refuse } from "./tool.ts";

/** `read_task` returns at most this many of a task's last messages. */
export const READ_TASK_MESSAGES = 20;
/** And each message's text cut to this many characters. */
export const READ_TASK_MESSAGE_CHARS = 4000;

const NOT_YOURS = "That is not a task of yours or one you started.";

export const readTask = defineTool({
  name: "read_task",
  description:
    "Reads a task: one of your own, or one you started with start_task. Returns its title, its " +
    `status and its last ${READ_TASK_MESSAGES} messages, oldest first, as JSON; each message ` +
    "has its role (person, bot or system), its text and when it was sent in milliseconds since 1970.",
  input: { task_id: z.string().min(1).max(256).describe("The task's id.") },
  run({ task_id: id }, context) {
    const { task, messages } = context.record.snapshot(id, READ_TASK_MESSAGES);
    const mine = task?.botId === context.botId || task?.startedBy?.botId === context.botId;
    if (task === undefined || !mine) return refuse(NOT_YOURS);
    return JSON.stringify({
      id: task.id,
      title: task.title,
      status: task.status,
      messages: messages.map((message) => ({
        role: message.role,
        text: cutAtWord(message.text, READ_TASK_MESSAGE_CHARS),
        at: message.createdAt,
      })),
    });
  },
});
