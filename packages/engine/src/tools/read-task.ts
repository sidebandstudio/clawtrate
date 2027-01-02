import { z } from "zod";
import { guardMarks } from "@clawtrate/agents";
import { cantBeGiven, keptFromCall } from "../connections/google-models.ts";
import { writerTold } from "../moved-writer.ts";
import { NOT_GIVEN_TEXT, notRead, READ_NOTE } from "../turns/brought.ts";
import { withQuotes } from "../turns/quotes.ts";
import { chatNoteText } from "../turns/chat-note.ts";
import { isCutReply, linkRefusal, replyGiven } from "../turns/commands.ts";
import { LINK_GONE } from "../wire/frames.ts";
import type { Message, StateView } from "../types.ts";
import { MAX_TOOL_RESULT_CHARS } from "./limits.ts";
import { defineTool, refuse } from "./tool.ts";
import { askedFrom } from "./asked.ts";
import { ownWritten } from "./written.ts";
import { wordsElsewhere } from "../briefs/commands.ts";

/** `read_task` returns at most this many of a task's messages at a call. */
export const READ_TASK_MESSAGES = 20;
/** An older message's preview. Give the newest reply more room, and make every cut resumable. */
export const READ_TASK_MESSAGE_CHARS = 4000;

/** Of a chat brought over, what is read to tell whether a page's messages were answered there. */
const ANSWER_WITHIN = 200;

const NOT_YOURS =
  "That is not a task of yours or one you started. Leave task_id out to read the task you are in.";
const NOT_A_MARK = "That earlier mark is not one this task gave.";
const NOT_A_PIECE = "That message or offset is not available in this task.";
export { LINK_GONE };

// A bot that moved keeps its delivered words, without further access to the sender's task.
export function replyFrom(
  state: StateView,
  taskId: string | undefined,
  machine: string | undefined,
): boolean {
  const first = taskId === undefined ? undefined : state.handoffOf(taskId)?.turnId;
  return first != null && machine !== undefined && state.turn(first)?.worksOn === machine;
}

/** Offsets are in the guarded text. Splitting a mark must never expose its original spelling. */
function piece(message: Message, offset: number, room: number) {
  const text = guardMarks(withQuotes(message.text, message.quotes));
  const insidePair = (at: number) =>
    at > 0 && at < text.length && text.codePointAt(at - 1)! > 0xffff;
  if (offset > text.length || insidePair(offset)) return refuse(NOT_A_PIECE);
  let end = Math.min(text.length, offset + room);
  if (insidePair(end)) end--;
  return {
    text: text.slice(offset, end),
    ...(end < text.length && { message_id: message.id, next_offset: end }),
  };
}

const NO_OTHER_TASK =
  "From Slack or Discord you can read only this task. The person can ask you in Clawtrate for more.";

export const readTask = defineTool({
  name: "read_task",
  description:
    "Reads your own tasks, defaulting to the current one. On another computer you can read " +
    "replies sent to you but not another bot's tasks. At home you can also read tasks you started " +
    "with message_bot or the person linked in this task while the linking message is there. Returns " +
    `JSON: its id, title and status, and up to its last ${READ_TASK_MESSAGES} messages, oldest ` +
    "first (a message still waiting, or one that could not be started, is not shown), each " +
    "with its role (person, bot or system), its text and when it was sent in " +
    "milliseconds since 1970. A message another bot sent has the role bot and from_bot, that " +
    "bot's id and name (null once it is removed); one you sent yourself with message_task from " +
    "another task of yours has your own. One with files carried or handed over those, by name; the " +
    "files themselves are not here. One with from was written by who from names, not by the " +
    "person. A run of a check-in you scheduled has the role " +
    "check-in and check_in, its id and name (null once it is removed). left_out says how many of the last messages " +
    "did not fit. earlier is a mark for the messages before the first one given, null when there " +
    "are none: call again with it as before to read them, as many again. " +
    "For any message with next_offset, call again with the same task_id, its message_id and " +
    "offset set to next_offset. Append that text and repeat until next_offset is absent. " +
    "This reads even a long reply in full. Do not pass before with message_id.",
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
    message_id: z.string().min(1).optional().describe("Continue just this message of this task."),
    offset: z.number().int().nonnegative().optional().describe("The message's next_offset."),
  },
  run({ task_id: asked, before, message_id, offset }, context) {
    const { botId, taskId } = context;
    const id = asked ?? taskId;
    if (context.work && id !== taskId) return refuse(NO_OTHER_TASK);
    const task = context.record.view((state) => state.task(id));
    if (context.elsewhere && task?.botId !== botId)
      return refuse("On another computer, a bot can read only its own tasks.");
    // Never a task another bot asked this one from, all the way up, whoever started that task or
    // linked it: only the brief travels.
    // Where the record can't tell all that is above, no other bot's task is read.
    const above = context.record.view((state) => askedFrom(state, botId, taskId));
    if (above.asked.has(id) || (above.unknown && task?.botId !== botId)) return refuse(NOT_YOURS);
    // Its own, or one it started.
    const mine = task?.botId === botId || task?.startedBy?.botId === botId;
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
    if (message_id === undefined && offset !== undefined) return refuse(NOT_A_PIECE);
    if (message_id !== undefined && before !== undefined) return refuse(NOT_A_PIECE);
    const one =
      message_id === undefined
        ? undefined
        : (context.record.givenMessage(id, message_id) ??
          (context.elsewhere && id === taskId && context.turnId !== undefined
            ? context.startedThisTurn(context.turnId).replies?.get(message_id)
            : undefined));
    if (message_id !== undefined && one === undefined) return refuse(NOT_A_PIECE);
    const read = one
      ? { messages: [one], earlier: false }
      : context.record.givenMessages(id, READ_TASK_MESSAGES, before);
    if (read === undefined) return refuse(NOT_A_MARK);
    // With each check-in's name, as `whose` gives it.
    const routines = context.record.view((state) =>
      read.messages.flatMap(({ checkInId, fromBot }) =>
        checkInId !== null && fromBot === task.botId && state.checkIn(checkInId) ? [checkInId] : [],
      ),
    );
    const held = keptFromCall(context, [id]);
    if (held !== undefined) return refuse(cantBeGiven(held));
    context.turnReads?.read(context, { chats: [id], routines });
    context.record.passGoogleRead([id], taskId);
    const { earlier } = read;
    const bots = context.record.view((state) => state.bots());
    const whose = (message: Message) => {
      // The person's message handed from the task straight to another bot: not to this one.
      if (message.handedTo !== undefined) {
        const { botId: id, taskId: task_id } = message.handedTo;
        const name = bots.find((bot) => bot.id === id)?.name ?? null;
        return { role: message.role, to_bot: { id, name, task_id } };
      }
      // In a chat moved here, one the person didn't write.
      const from = context.record.view((state) => writerTold(state, message));
      if (from !== undefined) return { role: message.role, from };
      if (message.fromBot === null) return { role: message.role };
      // The engine's word that a bot's run didn't finish, none of that bot's.
      if (message.unfinished !== undefined) return { role: "system" };
      // The engine's word on a T3 Code thread, with what was said there.
      if (message.t3Code !== undefined) return { role: "t3-code" };
      // A bot's own check-in, never the person's words.
      if (message.checkInId !== null && message.fromBot === task.botId) {
        const id = message.checkInId;
        const name = context.record.view((state) => state.checkIn(id))?.name ?? null;
        return { role: "check-in", check_in: { id, name } };
      }
      const name = bots.find((bot) => bot.id === message.fromBot)?.name ?? null;
      return { role: "bot", from_bot: { id: message.fromBot, name } };
    };
    // Of a chat brought over, what its bot isn't given is not read here either.
    const over = read.messages.find((message) => message.broughtOver);
    const notGiven =
      over && notRead(context.record, context.record.broughtSince(id, over.id, ANSWER_WITHIN));
    // Only a reply already given to this task can be expanded, and only from its bound first turn.
    const messages = read.messages.map((message) => {
      const { fromTask } = message;
      if (notGiven?.has(message.id)) {
        const { quotes: _, ...rest } = message;
        return { ...rest, text: NOT_GIVEN_TEXT, files: [], file: null };
      }
      // What was said in the bot team's open chat it was asked from, as this bot was given it.
      if (message.chatGiven !== undefined && task.botId === botId) {
        const { elsewhere = false } = context;
        const text = context.record.view((state) =>
          // Whether it may read the task was held before (`turn-reads.ts`).
          chatNoteText(state, message.id, { timeZone: "UTC", elsewhere, asks: true }),
        );
        return text === undefined ? message : { ...message, text };
      }
      if (!context.elsewhere) return message;
      // A message the bot sent itself from another of its tasks is whole: never a cut reply.
      const written = context.record.view((state) => ownWritten(state, message));
      if (
        fromTask === undefined ||
        written ||
        message.role !== "person" ||
        !isCutReply(message.text)
      )
        return { ...message, text: wordsElsewhere(message, botId) };
      const reply = context.record.view((state) => {
        if (
          context.turnId === undefined ||
          !replyFrom(state, fromTask, state.turn(context.turnId)?.worksOn)
        )
          return [];
        return state.messageBotReply(id, fromTask);
      });
      return reply.length === 0 ? message : { ...message, text: replyGiven(reply) };
    });
    const show = (message: Message, room: number) => {
      const files = [...message.files, ...(message.file === null ? [] : [message.file])];
      return {
        ...whose(message),
        ...piece(message, offset ?? 0, room),
        ...(files.length > 0 && !offset && { files: files.map(({ name }) => guardMarks(name)) }),
        at: message.createdAt,
      };
    };
    const last = messages.length - 1;
    let room = MAX_TOOL_RESULT_CHARS;
    const shown = messages.map((message, index) =>
      show(message, index === last ? room : READ_TASK_MESSAGE_CHARS),
    );
    // The newest messages that fit whole, so the result is valid JSON under the result limit; the
    // mark for those before is the first one given.
    const result = (from: number) =>
      JSON.stringify({
        id: task.id,
        title: task.title,
        status: task.status,
        messages: shown.slice(from),
        ...(over && { note: READ_NOTE }),
        left_out: from,
        earlier: from > 0 || earlier ? (messages[from]?.id ?? null) : null,
      });
    // JSON escaping can expand the text. Keep at least one piece, even for a reply
    // made entirely of control characters or one long word.
    while (last >= 0 && result(last).length > MAX_TOOL_RESULT_CHARS) {
      room = Math.floor(room / 2);
      if (room < 2) return refuse(NOT_A_PIECE);
      shown[last] = show(messages[last]!, room);
    }
    let from = 0;
    while (from < last && result(from).length > MAX_TOOL_RESULT_CHARS) from++;
    return { text: result(from), title: task.title };
  },
});
