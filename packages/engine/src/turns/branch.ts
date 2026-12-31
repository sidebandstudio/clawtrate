import { ownFiles } from "../tools/put.ts";
import type { Decider, NewEvent, TaskLine } from "../types.ts";
import { ARCHIVED } from "./commands.ts";
import { HANDOFF_READ_MESSAGES } from "./handoff.ts";
import { withQuotes } from "./quotes.ts";
import { keptSpeaker, readOthers, readService, SEVERAL, usedAccount } from "./speaker.ts";

export const branchTask: Decider = (state, { payload }, newId) => {
  const { taskId, messageId } = payload;
  const source = typeof taskId === "string" ? state.task(taskId) : undefined;
  if (!source) return { refused: "That task does not exist." };
  if (source.archivedAt !== null) return { refused: ARCHIVED };
  if (state.botTeamChat(source.id)) return { refused: "You can't start a task from a team chat." };
  if (state.chatService(source.id))
    return { refused: "You can't start a task from a Slack or Discord chat." };
  const bot = state.bot(source.botId);
  if (bot?.status !== "ready" || bot.failure === "missing")
    return { refused: "That bot is not ready." };
  const reply = typeof messageId === "string" ? state.message(messageId) : undefined;
  if (
    !reply ||
    reply.taskId !== source.id ||
    reply.role !== "bot" ||
    reply.status !== "whole" ||
    reply.progress ||
    reply.file ||
    reply.fromTask ||
    reply.importedReply ||
    !reply.text.trim() ||
    (reply.turnId !== null && state.turn(reply.turnId)?.status !== "finished")
  )
    return { refused: "Choose a finished reply from this task." };

  // Wait out a run's temporary restrictions before giving its conversation a fresh start.
  const running = state.runningTurn(source.id);
  if (
    running &&
    (readService(state, running) || readOthers(state, running) || usedAccount(state, running.id))
  )
    return { refused: "Wait for this run to finish before starting a new task from here." };

  const reset = state.anewFrom(source.id);
  if (reset !== undefined && reply.ordinal <= reset)
    return { refused: "Choose a reply after this conversation started over." };

  // Leave room for the source line and the first request in the handoff's history page.
  const limit = HANDOFF_READ_MESSAGES - 2;
  const history = state.branchMessages(source.id, reply.ordinal, reset ?? -1, limit + 1);
  const id = newId();
  const events: NewEvent[] = [
    { kind: "task.created", taskId: id, payload: { botId: source.botId, title: "" } },
  ];
  const copied = new Map<string, string>();
  let ordinal = 0;
  for (const { message, speaker } of history.slice(-limit)) {
    const { role, text, file, files, quotes, replyTo } = message;
    const parent = replyTo && copied.get(replyTo.messageId);
    // A quote whose original fell outside the page still carries the person's comment.
    const flatten = quotes?.some((quote) => !copied.has(quote.messageId));
    const sent = {
      messageId: newId(),
      ordinal: ++ordinal,
      text: flatten ? withQuotes(text, quotes) : text,
      speaker: keptSpeaker(state, speaker),
      copiedFromTask: source.id,
    };
    copied.set(message.id, sent.messageId);
    if (file) {
      const { id: from, name, type, size } = file;
      const copy = newId();
      events.push({
        kind: "file.sent",
        taskId: id,
        payload: {
          ...sent,
          file: { id: copy, name, type, size },
          copies: [{ id: copy, from }],
        },
      });
    } else {
      const copies = files.length
        ? ownFiles(
            files.map((file) => ({ ...file, from: file.id })),
            newId,
          )
        : {};
      events.push({
        kind: "message.sent",
        taskId: id,
        payload: {
          ...sent,
          role,
          ...(role === "bot" && { status: "whole" }),
          ...copies,
          ...(parent && { replyTo: { ...replyTo, messageId: parent } }),
          ...(quotes &&
            !flatten && {
              quotes: quotes.map((quote) => ({
                ...quote,
                messageId: copied.get(quote.messageId)!,
              })),
            }),
        },
      });
      if (role === "person")
        events.push({ kind: "message.handed", taskId: id, payload: { messageId: sent.messageId } });
    }
  }
  // Provenance includes the title, other writers and returned results, even outside the page.
  const writers = state.peopleIn(source.id);
  const person = writers.length === 1 ? (writers[0] ?? SEVERAL) : SEVERAL;
  const speaker = keptSpeaker(state, {
    person,
    allowed: person === SEVERAL || state.membersIn(source.id).length ? "operate" : "manage",
    unproven:
      person === SEVERAL ||
      !state.allFrom(source.id, person) ||
      !state.namedFrom(source.id, person),
  });
  const line: TaskLine = {
    kind: "branched-from",
    taskId: source.id,
    messageId: reply.id,
    title: source.title,
    state: "open",
    earlier: reset !== undefined || history.length > limit,
  };
  events.push({
    kind: "message.sent",
    taskId: id,
    payload: {
      messageId: newId(),
      role: "system",
      ordinal: ++ordinal,
      line,
      text: `Started from “${source.title}”`,
      speaker,
      googleFrom: [source.id],
    },
  });
  return { events, effects: [] };
};
