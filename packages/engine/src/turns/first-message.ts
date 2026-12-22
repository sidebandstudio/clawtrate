// How many tasks one message can lead to, however deep. Every message the engine writes for a bot
// that starts a turn keeps the first message its work came from, the person's or a routine's run's
// (`messages.first_message_id`); a message with none is its own. The tasks each has started are
// counted in one row (`message_starts`), checked and raised in the write that starts the task, and
// kept when its task is deleted, so work it led to never starts from zero.
import type { StateView } from "../types.ts";
import type { Turn } from "../wire/frames.ts";
import { retriedTurns } from "../tools/tool.ts";

/** The most tasks one message, or one run of a routine, can lead to. */
export const MAX_TASKS_PER_MESSAGE = 30;

/** How the start of one more is refused, as the bot reads it. */
export const MESSAGE_FULL = `This message has already started ${MAX_TASKS_PER_MESSAGE} tasks. Ask again to start more.`;

/**
 * The first message a task the turn starts now counts for: that of the newest message the person
 * sent into it that its agent was given, else that of the message that started it. An answer to a
 * question is no such message. A retry has what joined the turns it retries too.
 */
export const firstMessageOf = (state: StateView, turn: Turn): string =>
  state.firstMessage(turn, [...retriedTurns(state, turn), turn.id]);
