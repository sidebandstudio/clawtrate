// A person's message whose answer was lost: an app gives its words back only once the message can't
// come any more, so it closes the id it was sent under (`message.settle`).
import type { Decider, StateView } from "../types.ts";
import { isMessageSendId, messageSettleIdOf, type Payload } from "../wire/frames.ts";

/** The refusal a message settled before it came is given, under its id. */
export const MESSAGE_SETTLED = "That message was given back before it arrived, so it wasn't sent.";
/**
 * For every message `message.settle` can't settle, the same words whatever is kept: another form of
 * id, a chat that is archived or gone, another kind's receipt, or a message that isn't in that chat.
 */
export const MESSAGE_NOT_SETTLEABLE = "That isn't a message that can be settled.";

/**
 * Whether the settle `id` may say what became of the message it names in the chat it names. The
 * server asks at every settle, a repeat too, so a receipt kept for one chat is never read in another.
 */
export function mayBeSettled(
  state: StateView,
  id: string,
  { taskId, commandId }: Payload,
): boolean {
  if (!isMessageSendId(commandId) || id !== messageSettleIdOf(commandId)) return false;
  if (typeof taskId !== "string" || state.task(taskId)?.archivedAt !== null) return false;
  const receipt = state.receipt(commandId);
  if (receipt === undefined || receipt.kind === "message.settled") return true;
  if (receipt.kind !== "message.send") return false;
  // One refused is in no chat, as one settled is, and is answered alike.
  return receipt.status === "refused" || state.message(receipt.made[0]!)?.taskId === taskId;
}

export const MESSAGE_SETTLE_DECIDERS: Record<string, Decider> = {
  /**
   * One taken is reported with its message (`made`); one refused, or settled before, is left as it
   * is; none yet is settled now (`seal`). No event, no work.
   */
  "message.settle"(state, { id, payload }) {
    if (!mayBeSettled(state, id, payload)) return { refused: MESSAGE_NOT_SETTLEABLE };
    const commandId = String(payload.commandId);
    const receipt = state.receipt(commandId);
    const nothing = { events: [], effects: [] };
    if (receipt === undefined) return { ...nothing, seal: commandId };
    return receipt.status === "accepted" ? { ...nothing, made: receipt.made.slice(0, 1) } : nothing;
  },
};
