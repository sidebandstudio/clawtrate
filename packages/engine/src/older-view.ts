// What a connection that hasn't said it understands retries is sent of a task: its turns and
// events as an app from before retries folds them. Such an app files a queued turn under its
// message and draws that message, then, as one waiting to be sent, with controls the engine
// refuses for a retry; and it never removes a queued retry that is cancelled. So, for it alone, a
// retry's own turn names its own id where it would name its message, which no message of the task
// has: the original stays once, in history, never waiting, and a queued retry's cancellation
// removes that turn the way the app removes any queued turn.
// - A RUNNING retry is drawn at the conversation's end, with its Stop, on that run alone.
// - An ENDED retry (failed, handed or not) is drawn ABOVE the original message on 0.2.18 and
//   0.2.25, live and reopened: those releases place a run whose anchor matches no message before
//   the first user message. Its Try again is refused by the app itself before anything is sent.
//   A safe representation of an ended retry is required before retries are offered to anyone.
// Nothing else changes: not the record, not a real message's id, not a receipt, and not an
// ordinary queued message.
import type { StoredEvent } from "./types.ts";
import type { Turn } from "./wire/frames.ts";

/** A turn as such a connection is sent it: a retry's own names its own id as its message. */
export function olderTurn(turn: Turn): Turn {
  return turn.retryOf === undefined ? turn : { ...turn, messageId: turn.id };
}

/**
 * An event as such a connection is sent it, with its sequence and ids as stored:
 * - a retry's own turn queued names its own id as its message;
 * - a queued retry cancelled is that turn cancelled, its id as both turn and message.
 */
export function olderEvent(event: StoredEvent): StoredEvent {
  const { kind, payload } = event;
  if (kind === "turn.queued" && typeof payload.retryOf === "string") {
    return { ...event, payload: { ...payload, messageId: payload.turnId } };
  }
  if (kind === "turn.retry.cancelled" && typeof payload.retryTurnId === "string") {
    const turnId = payload.retryTurnId;
    return { ...event, kind: "turn.cancelled", payload: { turnId, messageId: turnId } };
  }
  return event;
}

/** A snapshot or a page of history, its turns as such a connection is sent them. */
export function olderTurns<T extends { turns: Turn[] }>(held: T): T {
  return held.turns.some((turn) => turn.retryOf !== undefined)
    ? { ...held, turns: held.turns.map(olderTurn) }
    : held;
}
