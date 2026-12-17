import { z } from "zod";
import { cutAtWord } from "../tasks/commands.ts";
import { withQuotes } from "../turns/quotes.ts";
import { linkRefusal } from "../turns/commands.ts";
import { LINK_GONE } from "../wire/frames.ts";
import type { Message } from "../types.ts";
import { MAX_TOOL_RESULT_CHARS } from "./limits.ts";
import { defineTool, refuse } from "./tool.ts";

/** `read_task` returns at most this many of a task's messages at a call. */
export const READ_TASK_MESSAGES = 20;
/** And each message's text cut to this many characters. */
export const READ_TASK_MESSAGE_CHARS = 4000;

const NOT_YOURS =
  "That is not a task of yours or one you started. Leave task_id out to read the task you are in.";
const NOT_A_MARK = "That earlier mark is not one this task gave.";
export { LINK_GONE };

export const readTask = defineTool({
  name: "read_task",
  description:
    "Reads a task: the one you are in when task_id is left out, one of your own, one you started " +
    "with start_task or message_bot, the task another bot's message_bot call started the one you " +
    "are in from, or one the person linked in a message of the task you are in, while that " +
    "message is there. Returns " +
    `JSON: its id, title and status, and up to its last ${READ_TASK_MESSAGES} messages, oldest ` +
    "first (a message still waiting, or one that could not be started, is not shown), each " +
    "with its role (person, bot or system), its text and when it was sent in " +
    "milliseconds since 1970. A message another bot sent has the role bot and from_bot, that " +
    "bot's id and name (null once it is removed). A run of a check-in you scheduled has the role " +
    "check-in and check_in, its id and name (null once it is removed). left_out says how many of the last messages " +
    "did not fit. earlier is a mark for the messages before the first one given, null when there " +
    "are none: call again with it as before to read them, as many again.",
  input: {
    task_id: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe("The task's id; leave it out for the task you are in."),
    before: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe("The earlier mark a call for this task returned, to read the messages before."),
  },
  run({ task_id: asked, before }, context) {
    const { botId, taskId } = context;
    const id = asked ?? taskId;
    const task = context.record.view((state) => state.task(id));
    // The task the one it is in was started from, by its record: no other of that bot's.
    const startedFrom = context.record.view((state) => state.task(taskId)?.startedBy?.taskId);
    const mine = task?.botId === botId || task?.startedBy?.botId === botId || startedFrom === id;
    // Read from the record at each call, never from what the agent was told.
    if (!mine) {
      // What has become of the link, as the message shows it.
      const reach = context.record.view((state) => state.linkReach(botId, taskId, id));
      if (reach === undefined) return refuse(NOT_YOURS);
      const refusal = linkRefusal(reach);
      if (refusal !== undefined) return refuse(refusal);
    }
    if (task === undefined) return refuse(LINK_GONE);
    // Only what a bot's agent program was given.
    const read = context.record.givenMessages(id, READ_TASK_MESSAGES, before);
    if (read === undefined) return refuse(NOT_A_MARK);
    const { messages, earlier } = read;
    const bots = context.record.view((state) => state.bots());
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
      text: cutAtWord(withQuotes(message.text, message.quotes), READ_TASK_MESSAGE_CHARS),
      at: message.createdAt,
    }));
    // The newest messages that fit whole, so the result is valid JSON under the result limit; the
    // mark for those before is the first one given.
    const result = (from: number) =>
      JSON.stringify({
        id: task.id,
        title: task.title,
        status: task.status,
        messages: shown.slice(from),
        left_out: from,
        earlier: from > 0 || earlier ? (messages[from]?.id ?? null) : null,
      });
    let from = 0;
    while (from < shown.length && result(from).length > MAX_TOOL_RESULT_CHARS) from += 1;
    return { text: result(from), title: task.title };
  },
});
