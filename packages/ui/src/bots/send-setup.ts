import {
  HostReplyLost,
  refusedWeekLimit,
  unansweredSend,
  unsureSend,
  type BridgeCommand,
  type GatewayStamp,
} from "@clawtrate/core";
import { requestKept, requestLeft, requestSentAs } from "./request-kept.ts";
import type { SetupAsk } from "./setup-ask.ts";

/**
 * Send the first message once: on the dialog's connection for an ask that waits (`send`), on the
 * one a press of its button is made on (`now`) for one that wasn't sent. What it leaves: nothing
 * once sent, the line when it was refused or there was nowhere to send it. Never tried again.
 * On the engine (`engine`) a refusal is kept in its words, and the engine says why it can't send.
 * A first request that went and whose answer was lost is in the chat: it is never said to be unsent.
 * `past`: once anyway, though its bot has used its tokens for the week.
 */
export async function sendSetup(
  ask: SetupAsk,
  key: string,
  now: GatewayStamp | null,
  invoke: (command: Extract<BridgeCommand, { type: "sendSetupMessage" }>) => Promise<unknown>,
  engine = false,
  past = false,
): Promise<SetupAsk | null> {
  const { week: _before, ...asked } = ask;
  const unasked: SetupAsk = { ...asked, state: "unasked" };
  if (ask.state === "sending") return ask;
  const stamp = ask.state === "send" ? ask.stamp : now;
  if (!stamp || (stamp.gatewayId === null && !engine)) return unasked;
  try {
    const receipt = (await invoke({
      type: "sendSetupMessage",
      key,
      text: ask.text,
      stamp,
      ...(!ask.request && { setup: true as const }),
      ...(ask.id ? { id: ask.id } : {}),
      ...(requestKept(ask.id) && { kept: true as const }),
      ...(ask.unsure && { again: true as const }),
      ...(past && { pastWeekLimit: true as const }),
    })) as { messageId: string; sent?: false } | undefined;
    // An offer's ask the gateway didn't take: its next press goes under the id this one ended on.
    if (ask.request && receipt?.sent !== false) requestSentAs(ask.id, receipt?.messageId);
    return receipt?.sent === false ? { ...unasked, id: receipt.messageId } : null;
  } catch (error) {
    if (ask.request && unansweredSend(error)) {
      requestSentAs(ask.id, undefined);
      return null;
    }
    // It may have arrived: the bot's chat says so, and asks its engine until it can say.
    if (ask.request && (ask.unsure || unsureSend(error) || error instanceof HostReplyLost)) {
      if (requestLeft(ask.id)) return null;
      unasked.unsure = true;
    }
    if (!engine) return unasked;
    const week = refusedWeekLimit(error);
    const reason = error instanceof Error ? error.message : String(error);
    return { ...unasked, refused: reason, ...(week && { week }) };
  }
}
