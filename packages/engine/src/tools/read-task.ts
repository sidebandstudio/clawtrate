import { z } from "zod";
import { cutAtWord } from "../tasks/commands.ts";
import { MAX_TOOL_RESULT_CHARS } from "./limits.ts";
import { defineTool, refuse } from "./tool.ts";

/** `read_task` returns at most this many of a task's last messages. */
export const READ_TASK_MESSAGES = 20;
/** And each message's text cut to this many characters. */
export const READ_TASK_MESSAGE_CHARS = 4000;

const NOT_YOURS = "That is not a task of yours or one you started.";

export const readTask = defineTool({
  name: "read_task",
  description:
    "Reads a task: one of your own, or one you started with start_task or message_bot. Returns " +
    `JSON: its id, title and status, and up to its last ${READ_TASK_MESSAGES} messages, oldest ` +
    "first, each with its role (person, bot or system), its text and when it was sent in " +
    "milliseconds since 1970. A message another bot sent has the role bot and from_bot, that " +
    "bot's id and name (null once it is removed). left_out says how many of the last messages " +
    "did not fit.",
  input: { task_id: z.string().min(1).max(256).describe("The task's id.") },
  run({ task_id: id }, context) {
    const { task, messages } = context.record.snapshot(id, READ_TASK_MESSAGES);
    const mine = task?.botId === context.botId || task?.startedBy?.botId === context.botId;
    if (task === undefined || !mine) return refuse(NOT_YOURS);
    const { bots } = context.record.shell();
    const shown = messages.map((message) => ({
      role: message.fromBot === null ? message.role : "bot",
      ...(message.fromBot === null
        ? {}
        : {
            from_bot: {
              id: message.fromBot,
              name: bots.find((bot) => bot.id === message.fromBot)?.name ?? null,
            },
          }),
      text: cutAtWord(message.text, READ_TASK_MESSAGE_CHARS),
      at: message.createdAt,
    }));
    // The newest messages that fit whole, so the result is valid JSON under the result limit.
    const result = (from: number) =>
      JSON.stringify({
        id: task.id,
        title: task.title,
        status: task.status,
        messages: shown.slice(from),
        left_out: from,
      });
    let from = 0;
    while (from < shown.length && result(from).length > MAX_TOOL_RESULT_CHARS) from += 1;
    return result(from);
  },
});
