import type { Message, StateView, Turn } from "../types.ts";
import { askedIn } from "./tool.ts";

/** The tool a bot sends with to a task of its own that it started (`message_task`). */
export const WRITE_TOOL = "message_task";

/** What a turn's each `message_task` to the task `taskId` is asked with, for its receipt. */
export const writeAsk = (taskId: string) => ({ taskId });

/**
 * Whether the message is one its own bot sent from another task of its own with `message_task`:
 * a person's role, from its own task's bot, from a task, and no check-in's. No reply that comes
 * back has this shape: a bot never messages itself with `message_bot`.
 */
export const ownWritten = (state: StateView, message: Message): boolean =>
  message.role === "person" &&
  message.checkInId === null &&
  message.fromBot !== null &&
  message.fromTask !== undefined &&
  state.task(message.taskId)?.botId === message.fromBot;

/**
 * The turn whose `message_task` call sent the message, found by the receipt of the command that
 * wrote it, which is never pruned: among the turns of the task it was sent from that were at work
 * when it was written. Undefined for any other message.
 */
export function writtenFrom(state: StateView, message: Message): Turn | undefined {
  if (!ownWritten(state, message) || message.fromTask === undefined) return undefined;
  const same = writeAsk(message.taskId);
  return state
    .turnsAt(message.fromTask, message.createdAt)
    .find((turn) =>
      askedIn(state, WRITE_TOOL, turn.id, same).made.some((made) => made[0] === message.id),
    );
}

/**
 * Whether a message the bot sent itself from another task of its own started the turn, or another
 * bot's reply to a turn it started did.
 */
export function startedByOwn(state: StateView, turn: Pick<Turn, "messageId">): boolean {
  const message = state.message(turn.messageId);
  if (message?.fromTask === undefined) return false;
  if (ownWritten(state, message)) return true;
  const asked = askedForReply(state, message.fromTask);
  return asked !== undefined && startedByOwn(state, asked);
}

/** The turn that asked another bot for what it answered in the task `fromTask`. */
const askedForReply = (state: StateView, fromTask: string): Turn | undefined =>
  state.turn(state.handoffOf(fromTask)?.sourceTurnId ?? "");

/**
 * How deep a turn is in its chain: the depth of its task, or, whichever is more, one deeper than the
 * turn that sent it for a message the bot sent from another task of its own, and as deep as the turn
 * that asked for another bot's reply that came back.
 */
export function turnDepth(state: StateView, turn: Turn): number {
  const own = state.task(turn.taskId)?.startedBy?.depth ?? 0;
  const message = state.message(turn.messageId);
  if (message?.fromTask === undefined) return own;
  if (ownWritten(state, message)) {
    const sender = writtenFrom(state, message);
    return sender === undefined ? own : Math.max(own, turnDepth(state, sender) + 1);
  }
  const asked = askedForReply(state, message.fromTask);
  return asked === undefined ? own : Math.max(own, turnDepth(state, asked));
}
