import { whyNotReady } from "../bots/record.ts";
import type { Decider, NewEvent } from "../types.ts";
import { reachesComputer } from "../wire/frames.ts";
import { chatNoteEvents } from "./chat-note.ts";
import {
  ARCHIVED,
  checkedMessage,
  firstMessage,
  nextOrdinal,
  whyCommandRefused,
  whyNotRunnable,
} from "./commands.ts";
import { personPastWeek } from "./week-limit.ts";

/** Why a message handed to another bot is refused with what it can't carry yet. */
export const CARRIES_ONLY = "A message to another bot can carry only words and links.";

/** What a message to its own task may carry and one handed to another bot can't, yet. */
const NOT_CARRIED = ["files", "quotes", "replyTo", "call", "app"] as const;

/** Why a message is not handed to the bot of the task it is sent from. */
export const ownBotLine = (name: string): string =>
  `${name} is this task's own bot. Send the message here instead.`;

/** Why a message is not handed to a bot on another computer than the task's own works on. */
export const elsewhereLine = (name: string): string =>
  `${name} works on another computer now, so this can't be handed over from here.`;

export const HAND_TO_DECIDERS: Record<string, Decider> = {
  /**
   * A person's message sent from a task straight to another bot, in one write. A new task of that
   * bot opens with it, as the person's own message, which starts its turn: no other bot's message,
   * so that bot's "Messages from other bots" never refuses it. From a bot that works on another
   * computer it goes only to one there (`reachesComputer`). The task it was sent from keeps it,
   * the person's too, with where it went (`handedTo`) and no turn: its bot runs for none of it. The
   * hand-off is bound to that message (`handOff` in `state.ts`), and the new task's first answer
   * comes back to it with no turn of its own. Its next ordinary turn is given both. Refused, with
   * nothing written, as a message to that bot's own task would be, for a bot that is not ready, and
   * with anything but words and links.
   */
  "task.handTo"(state, command, newId) {
    const { taskId, botId, text, links } = command.payload;
    // Refused whole, never carried without them: nothing the person sent is lost unsaid.
    if (NOT_CARRIED.some((key) => command.payload[key] !== undefined)) {
      return { refused: CARRIES_ONLY };
    }
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (task === undefined) return { refused: "That task does not exist." };
    if (task.archivedAt !== null) return { refused: ARCHIVED };
    const target = typeof botId === "string" ? state.bot(botId) : undefined;
    if (target === undefined) return { refused: "That bot does not exist." };
    if (target.id === task.botId) return { refused: ownBotLine(target.name) };
    if (target.status !== "ready") return { refused: whyNotReady(target) };
    if (!reachesComputer(state.bot(task.botId)?.worksOn, target.worksOn)) {
      return { refused: elsewhereLine(target.name) };
    }
    // Refused as `message.send` refuses one, before anything is kept: a new task has no model.
    const unrunnable =
      whyNotRunnable(state, { botId: target.id, model: null }) ??
      whyCommandRefused(state, target.id, text);
    if (unrunnable !== undefined) return { refused: unrunnable };
    const handedId = newId();
    // The other bot's task may link the one it was sent from, so its bot can read it from there.
    const sent = firstMessage(state, target.id, handedId, "", { text, links }, newId);
    if ("refused" in sent) return sent;
    const others = Array.isArray(links) ? links.filter((id) => id !== task.id) : links;
    const here = checkedMessage(state, task.id, { text, links: others });
    if ("refused" in here) return here;
    // New work for that bot: refused at its weekly limit, last, before anything is kept.
    const pastWeek = personPastWeek(state, target, command);
    if (pastWeek !== undefined) return pastWeek;
    const keptId = newId();
    const kept: NewEvent = {
      kind: "message.sent",
      taskId: task.id,
      payload: {
        messageId: keptId,
        role: "person",
        text: here.body,
        ordinal: nextOrdinal(state, task.id),
        byClient: true,
        ...here.carries,
        handedTo: { botId: target.id, taskId: handedId, state: "open" },
      },
    };
    const created = {
      kind: "task.created",
      taskId: handedId,
      payload: { botId: target.id, title: "" },
    };
    // Sent from a bot team's open chat, it goes with what was said there before it.
    const chatNote = chatNoteEvents(
      state,
      {
        ...{ source: task, target, taskId: handedId, text: here.body },
        ordinal:
          Number(sent.events.find(({ kind }) => kind === "message.sent")?.payload.ordinal) + 1,
        chatOrdinal: Number(kept.payload.ordinal) + 1,
        request: command.from,
      },
      newId,
    );
    // The kept message is named first, as a sent message is: the one this task's client shows.
    const events = [created, ...sent.events, kept, ...chatNote];
    return { events, effects: sent.effects, made: [keptId] };
  },
};
