// What a message from Slack or Discord does to its bot's tasks (#4187): the engine's own commands,
// which no client may send. `Chat` decides whether a message is taken at all, and writes its own
// rows with them.
import type { Decider } from "../types.ts";
import { cancelRetriesForMessage } from "../turns/retry.ts";
import { namedBy, queueTurn, sendToTask } from "../turns/commands.ts";
import { carriedRoutine, chatOfRoutine, waitsForStart } from "../turns/speaker.ts";
import type { ChatService } from "../wire/frames.ts";

const GONE = { refused: "That message is gone." };

export const CHAT_DECIDERS: Record<string, Decider> = {
  /**
   * A message in its chat's task, `taskId`, or in a new one when there is none, or it is gone or
   * archived. It is from the person who linked the place, with `operate` at most, and starts its
   * turn, or with `waits` none until it is started.
   */
  "chat.message"(state, { payload }, newId) {
    const { botId, person, text, via, waits } = payload as {
      botId: string;
      person: string;
      text: string;
      via: ChatService;
      waits: boolean;
    };
    if (state.bot(botId)?.status !== "ready") return { refused: "That bot is not ready." };
    const known = typeof payload.taskId === "string" ? state.task(payload.taskId) : undefined;
    const open = known?.botId === botId && known.archivedAt === null ? known : undefined;
    const taskId = open?.id ?? newId();
    const made = { botId, title: "", ...chatOfRoutine(state, { person, allowed: null }) };
    const created = open ? [] : [{ kind: "task.created", taskId, payload: made }];
    const speaker = carriedRoutine(state, { person, allowed: "operate" });
    const from = { via, botId, ...(speaker && { speaker }) };
    const task = open ?? { id: taskId, titleSource: null };
    const sent = sendToTask(state, taskId, text, newId, from, task);
    if (!waits) return { ...sent, events: [...created, ...sent.events] };
    // The same message, with no turn yet, and it names nothing.
    const events = sent.events
      .filter((event) => event.kind === "message.sent")
      .map((event) => {
        const { startsTurn: _, ...rest } = event.payload;
        return { ...event, payload: rest };
      });
    return { events: [...created, ...events], effects: [] };
  },

  /** A message that waited gets its turn, and names its task as any other does. */
  "chat.start"(state, { payload }, newId) {
    const message = state.message(String(payload.messageId));
    if (message === undefined || !waitsForStart(state, message)) return GONE;
    const task = state.task(message.taskId);
    if (task === undefined || task.archivedAt !== null) return GONE;
    const retries = cancelRetriesForMessage(state, task.id);
    const queued = queueTurn(state, task.id, message.id, newId);
    const naming = namedBy(state, task, message.id, message.text);
    return {
      events: [...retries, ...queued.events, ...naming.events],
      effects: [...queued.effects, ...naming.effects],
    };
  },

  /** A message that waited goes, as one cancelled before its bot had it does. */
  "chat.dismiss"(state, { payload }) {
    const message = state.message(String(payload.messageId));
    if (message === undefined || !waitsForStart(state, message)) return GONE;
    const gone = { turnId: message.id, messageId: message.id };
    return {
      events: [{ kind: "turn.cancelled", taskId: message.taskId, payload: gone }],
      effects: [],
    };
  },
};
