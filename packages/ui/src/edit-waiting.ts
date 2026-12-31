import {
  HostReplyLost,
  unsureSend,
  type BridgeCommand,
  type BridgeResultByType,
  type ClawtrateBridge,
} from "@clawtrate/core";
import type { KeptEdit } from "./Composer.tsx";
import { allPrivate, learnPrivate, mayBePrivate } from "./private-files.ts";

type Back = BridgeResultByType["takeBackMessage"];

export const NO_ROOM_TO_SETTLE =
  "Clawtrate has no room left to keep a copy of your waiting messages. Send or delete some unsent messages to make room.";

/** The engine can remove a waiting message even if its answer never reaches this device. */
export function requireKeptEdit(copy: KeptEdit | null | undefined): KeptEdit {
  if (copy?.kept()) return copy;
  copy?.settled();
  throw new Error(NO_ROOM_TO_SETTLE);
}

/**
 * Keep the draft before moving on to another waiting message or closing the chat. As with Edit
 * (#5884), `keep` has a copy on this device before the message leaves its chat, and until `restore`
 * has put it in the draft, or has left the copy to wait beside it. With the answer lost the copy
 * stays, and the chat asks for it once open.
 */
export async function editWaiting(
  bridge: Pick<ClawtrateBridge, "getState" | "invoke">,
  command: Extract<BridgeCommand, { type: "takeBackMessage" }>,
  keep: (back: Back) => KeptEdit | null,
  restore: (back: Back, kept: KeptEdit | null) => void,
): Promise<void> {
  const kept = requireKeptEdit(keep(await bridge.invoke({ ...command, look: true })));
  let back: Back;
  try {
    back = await bridge.invoke({ ...command, editId: kept.id });
  } catch (error) {
    // It may be out of the chat already, also by the command that went before under its id.
    const lost = kept.again || unsureSend(error) || error instanceof HostReplyLost;
    if (!(lost && kept.leaves())) kept.settled();
    throw error;
  }
  // The open chat may have asked under the same id, and have it in its box by now.
  if (!kept.gone()) restore(back, kept);
  // On the disk in the draft before it goes from beside it.
  kept.settled();
}

/**
 * Before the message `messageId` of the draft `key` is tried again: what goes then is known by its
 * id (`learnPrivate`), which may not be known here yet. Undefined, with nothing to wait for, in a
 * chat that has no private file. It never holds Try again back. `together`: others go along with it.
 */
export function beforeAgain(
  bridge: Pick<ClawtrateBridge, "invoke">,
  key: string,
  taskKey: string,
  messageId: string,
  together = false,
): Promise<void> | undefined {
  if (together) {
    allPrivate(key, messageId);
    return;
  }
  if (!mayBePrivate(key, messageId)) return;
  const look = { type: "takeBackMessage", key: taskKey, messageId, look: true } as const;
  return bridge
    .invoke({ ...look, replyQuotes: true })
    .then(({ sendId }) => learnPrivate(key, messageId, sendId))
    .catch(() => {});
}
