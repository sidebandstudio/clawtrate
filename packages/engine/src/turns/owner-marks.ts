// Which messages came over a connection that held `owner`, for a tool that acts only for the owner
// (`sign_in_agent`). The record keeps that a person sent a message, not what their connection could
// do, so this is held in memory alone, told by the server and never read from what a client sent. A
// message this engine process was not told of is nobody's: after a restart every one is.
import type { EngineRecord } from "../record.ts";
import type { StoredEvent } from "../types.ts";

/** At most this many messages are held; the oldest go, which only refuses more. */
export const MAX_OWNER_MARKS = 1000;

export interface OwnerMarks {
  /** The events of a command newly accepted from a connection that held `owner`. */
  sent(events: readonly StoredEvent[]): void;
  /**
   * Whether the running turn `turnId` has only the owner's words: the message that started it and
   * every message and answer that joined it since. False for anything not known.
   */
  only(turnId: string): boolean;
  /** How many messages are held. */
  readonly size: number;
  close(): void;
}

export function createOwnerMarks(record: EngineRecord): OwnerMarks {
  /** Each marked message's task. A mark goes once its message neither waits nor is in a live turn. */
  const marks = new Map<string, string>();

  const live = (messageId: string): boolean =>
    record.view((state) => {
      const message = state.message(messageId);
      if (message === undefined) return false;
      const unfinished = (status: string | undefined) =>
        status === "queued" || status === "running";
      if (state.turnsOfMessage(messageId).some((turn) => unfinished(turn.status))) return true;
      if (message.turnId === null) return false;
      // Sent into a turn that ended before it was given: it is about to get a turn of its own.
      return unfinished(state.turn(message.turnId)?.status) || !state.given(messageId);
    });

  const stop = record.subscribe((event) => {
    if (!["turn.ended", "turn.cancelled", "task.deleted"].includes(event.kind)) return;
    for (const [id, taskId] of marks) {
      if (taskId === event.taskId && !live(id)) marks.delete(id);
    }
  });

  return {
    sent(events) {
      for (const { kind, taskId, payload } of events) {
        if (kind !== "message.sent" || payload.byClient !== true || taskId === null) continue;
        marks.set(String(payload.messageId), taskId);
        if (marks.size > MAX_OWNER_MARKS) marks.delete(marks.keys().next().value!);
      }
    },
    only: (turnId) =>
      record.view((state) => {
        const turn = state.turn(turnId);
        if (turn?.status !== "running" || !marks.has(turn.messageId)) return false;
        return state
          .messages(turn.taskId)
          .filter((message) => message.role === "person" && message.turnId === turnId)
          .every((message) => marks.has(message.id));
      }),
    get size() {
      return marks.size;
    },
    close() {
      stop();
      marks.clear();
    },
  };
}
