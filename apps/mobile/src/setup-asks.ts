import {
  botMainConversation,
  randomId,
  sameStamp,
  unansweredSend,
  type Bot,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import * as Haptics from "expo-haptics";
import type { SetupAsk } from "../../../packages/ui/src/bots/setup-ask.ts";
import { botListStamp } from "../../../packages/ui/src/stamp.ts";
import type { Held } from "./drafts.ts";
import type { Runtime } from "./runtime.ts";

/** `held`: a first message's words, kept on this iPhone until they are in the chat. */
export type PhoneAsk = SetupAsk & { firstMessage?: true; held?: Held };

type Pending = PhoneAsk & {
  /** Every press sends under it, so a repeat of one that went is that message (`sendSetupMessage`). */
  id: string;
  key: string | null;
  sessionId: string | null;
  messageId: string | null;
  /**
   * When the engine made the bot: one made again under its id is another (#1604). Null when kept
   * before the bot list was read: the list's first one is taken. Undefined from an engine without.
   */
  createdAt: number | undefined | null;
};

/** A cached roster from a different connection cannot confirm either presence or removal. */
function listed(state: ClawtrateState, botId: string): Bot | false | null {
  if (!botListStamp(state.connection, state.discovery)) return null;
  return state.bots.find((bot) => bot.id === botId) ?? false;
}

const botListed = (state: ClawtrateState, ask: Pending) => {
  const bot = listed(state, ask.botId);
  // In place, so an ask already offered stays the one kept.
  if (bot && ask.createdAt === null) ask.createdAt = bot.createdAt;
  return bot && bot.createdAt === ask.createdAt;
};

/** An ask is kept by its engine's id, not the target: it outlives a Disconnect and Reconnect. */
const onItsEngine = (ask: Pending, state: ClawtrateState) =>
  state.connection.gatewayId !== null && ask.stamp?.gatewayId === state.connection.gatewayId;

function available(ask: Pending, state: ClawtrateState, key: string, sessionId: string | null) {
  const main = botMainConversation(ask.botId, state.tasksByBot[ask.botId]);
  const historySession = state.transcripts[key]?.sessionId;
  const session = historySession ?? main.sessionId;
  return (
    ask.state !== "sending" &&
    onItsEngine(ask, state) &&
    botListed(state, ask) === true &&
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
    created(botId: string, ask?: PhoneAsk) {
      const state = read();
      if (ask && (ask.botId !== botId || !sameStamp(ask.stamp, state.connection))) return;
      const bot = listed(state, botId);
      if (!ask || bot === false) {
        if (pending.delete(botId)) changed();
        return;
      }
      // The gateway may list the main conversation after Create returns.
      pending.set(ask.botId, {
        ...ask,
        id: ask.id ?? randomId(),
        key: null,
        sessionId: null,
        messageId: null,
        createdAt: bot ? bot.createdAt : null,
      });
      changed();
    },
    reconcile() {
      if (pending.size === 0) return;
      const state = read();
      for (const ask of pending.values()) {
        if (!onItsEngine(ask, state)) continue;
        const status = outgoing(ask, state)?.status;
        const settled =
          ask.messageId !== null &&
          (!status || status === "sent" || status === "handled" || status === "cancelled");
        if (settled || botListed(state, ask) === false) {
          ask.held?.release();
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
        ...(ask.firstMessage ? { firstMessage: ask.text } : {}),
        // On the engine, a made bot's whole job, shown before the ask is pressed.
        ...(ask.job !== undefined ? { job: ask.job } : {}),
        ...(ask.refused !== undefined && { refused: ask.refused }),
        ask: async () => {
          const now = read();
          if (pending.get(task.botId) !== ask || !available(ask, now, key, sessionId) || !ask.stamp)
            return;
          const sending: Pending = { ...ask, key, sessionId, state: "sending" };
          pending.set(task.botId, sending);
          changed();
          const pressed = ask.firstMessage || ask.state === "unasked";
          if (pressed) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
          let messageId = id;
          let unanswered = false;
          let refused: string | undefined;
          try {
            if (id) await send({ type: "retryMessage", key, messageId: id });
            else {
              const receipt = await send({
                type: "sendSetupMessage",
                key,
                text: ask.text,
                // Its engine's, checked above: the host sends it only on the connection there now.
                stamp: { ...ask.stamp, target: now.connection.target },
                id: ask.id,
              });
              messageId = receipt.messageId;
              ask.held?.sent(key, messageId);
            }
          } catch (error) {
            // A refusal leaves the same ask available for a press, with the engine's words, as the
            // composer's notice says them. One that went and whose answer was lost is in the chat
            // or on its way there, as the composer's: never offered again.
            unanswered = unansweredSend(error);
            if (unanswered) ask.held?.release();
            else refused = error instanceof Error ? error.message : String(error);
            if (pressed && !unanswered && pending.get(task.botId) === sending)
              void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
                () => {},
              );
          } finally {
            if (pending.get(task.botId) === sending) {
              // Only a queued message belongs to the conversation where it was sent.
              const { refused: _before, ...bound } = messageId !== null ? sending : ask;
              if (unanswered) pending.delete(task.botId);
              else
                pending.set(task.botId, {
                  ...bound,
                  state: "unasked",
                  messageId,
                  ...(refused !== undefined && { refused }),
                });
              changed();
            }
          }
        },
      };
    },
  };
}
