import { z } from "zod";
import { cutAtWord } from "../tasks/commands.ts";
import { LINK_ARCHIVED } from "../turns/commands.ts";
import type { Message } from "../types.ts";
import { MAX_TOOL_RESULT_CHARS } from "./limits.ts";
import { defineTool, refuse } from "./tool.ts";

/** `read_task` returns at most this many of a task's last messages. */
export const READ_TASK_MESSAGES = 20;
/** And each message's text cut to this many characters. */
export const READ_TASK_MESSAGE_CHARS = 4000;

const NOT_YOURS = "That is not a task of yours or one you started.";
/** Why a task the person linked, deleted since, is not read. */
export const LINK_GONE = "That thread is no longer there.";

export const readTask = defineTool({
  name: "read_task",
  description:
    "Reads a task: one of your own, one you started with start_task or message_bot, or one the " +
    "person linked in a message of the task you are in, while that message is there. Returns " +
    `JSON: its id, title and status, and up to its last ${READ_TASK_MESSAGES} messages, oldest ` +
    "first, each with its role (person, bot or system), its text and when it was sent in " +
    "milliseconds since 1970. A message another bot sent has the role bot and from_bot, that " +
    "bot's id and name (null once it is removed). A run of a check-in you scheduled has the role " +
    "check-in and check_in, its id and name (null once it is removed). left_out says how many of the last messages " +
    "did not fit.",
  input: { task_id: z.string().min(1).max(256).describe("The task's id.") },
  run({ task_id: id }, context) {
    const { task, messages } = context.record.snapshot(id, READ_TASK_MESSAGES);
    const { botId, taskId } = context;
    const mine = task?.botId === botId || task?.startedBy?.botId === botId;
    // Read from the record at each call, never from what the agent was told.
    if (!mine) {
      const linked = context.record.view((state) => state.linksTask(botId, taskId, id));
      if (!linked) return refuse(NOT_YOURS);
      if (task?.archivedAt != null) return refuse(LINK_ARCHIVED);
    }
    if (task === undefined) return refuse(LINK_GONE);
    const { bots } = context.record.shell();
    const whose = (message: Message) => {
      if (message.fromBot === null) return { role: message.role };
      // A bot's own check-in, never the person's words.
      if (message.checkInId !== null && message.fromBot === task.botId) {
        const id = message.checkInId;
        const name = context.record.view((state) => state.checkIn(id))?.name ?? null;
        return { role: "check-in", check_in: { id, name } };
      }
      const name = bots.find((bot) => bot.id === message.fromBot)?.name ?? null;
      return { role: "bot", from_bot: { id: message.fromBot, name } };
    };
    const shown = messages.map((message) => ({
      ...whose(message),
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
