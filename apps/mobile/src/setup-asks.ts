import { botMainConversation, sameStamp, type ClawtrateState, type Task } from "@clawtrate/core";
import type { SetupAsk } from "../../../packages/ui/src/bots/setup-ask.ts";
import type { Runtime } from "./runtime.ts";

type Pending = SetupAsk & {
  key: string | null;
  sessionId: string | null;
  messageId: string | null;
};

function available(ask: Pending, state: ClawtrateState, key: string, sessionId: string | null) {
  const main = botMainConversation(ask.botId, state.tasksByBot[ask.botId]);
  const historySession = state.transcripts[key]?.sessionId;
  const session = historySession ?? main.sessionId;
  return (
    ask.state !== "sending" &&
    sameStamp(ask.stamp, state.connection) &&
    main.key === key &&
    (ask.key === null || ask.key === key) &&
    (!main.sessionId || main.sessionId === session) &&
    (sessionId === null || session === sessionId) &&
    (!ask.messageId || outgoing(ask, state)?.status === "failed")
  );
}

const outgoing = (ask: Pending, state: ClawtrateState) =>
  ask.key !== null
    ? state.transcripts[ask.key]?.outbox.find((message) => message.id === ask.messageId)
    : undefined;

/** The phone keeps each new bot's first message until core settles or removes it. */
export function createSetupAsks(
  read: () => ClawtrateState,
  send: Runtime["send"],
  changed: () => void,
) {
  const pending = new Map<string, Pending>();
  return {
    keep(ask: SetupAsk) {
      const state = read();
      if (!sameStamp(ask.stamp, state.connection)) return;
      // The gateway may list the main conversation after Create returns.
      pending.set(ask.botId, { ...ask, key: null, sessionId: null, messageId: null });
      changed();
    },
    reconcile() {
      if (pending.size === 0) return;
      const state = read();
      for (const ask of pending.values()) {
        const status = outgoing(ask, state)?.status;
        if (
          ask.stamp?.target !== state.connection.target ||
          (ask.messageId &&
            sameStamp(ask.stamp, state.connection) &&
            (!status || status === "sent" || status === "handled" || status === "cancelled"))
        ) {
          pending.delete(ask.botId);
          changed();
        }
      }
    },
    forTask(task: Task | undefined, state: ClawtrateState) {
      if (!task?.isMain) return null;
      const ask = pending.get(task.botId);
      if (!ask) return null;
      const key = task.key;
      const sessionId =
        ask.sessionId ?? task.sessionId ?? state.transcripts[task.key]?.sessionId ?? null;
      if (!available(ask, state, key, sessionId)) return null;
      const id = ask.messageId;
      return {
        state: ask.state,
        ask: async () => {
          const now = read();
          if (pending.get(task.botId) !== ask || !available(ask, now, key, sessionId) || !ask.stamp)
            return;
          const sending: Pending = { ...ask, key, sessionId, state: "sending" };
          pending.set(task.botId, sending);
          changed();
          let messageId = id;
          try {
            if (id) await send({ type: "retryMessage", key, messageId: id });
            else {
              const receipt = await send({
                type: "sendSetupMessage",
                key,
                text: ask.text,
                stamp: ask.stamp,
              });
              messageId = receipt.messageId;
            }
          } catch {
            // A bridge refusal leaves the same ask available for a press.
          } finally {
            if (pending.get(task.botId) === sending) {
              // Only a queued message belongs to the conversation where it was sent.
              const bound = messageId !== null ? sending : ask;
              pending.set(task.botId, { ...bound, state: "unasked", messageId });
              changed();
            }
          }
        },
      };
    },
  };
}
