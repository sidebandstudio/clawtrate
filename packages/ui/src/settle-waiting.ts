import {
  ActiveRunError,
  type BridgeResultByType,
  type ClawtrateBridge,
  type GatewayStamp,
} from "@clawtrate/core";
import { draftHome, keepEdit, keepTakenBack, storeAgain } from "./Composer.tsx";
import { editWaiting } from "./edit-waiting.ts";
import { readDraftHandTo } from "./hand-to.ts";

export const NO_ROOM_APART =
  "Clawtrate has no room left to keep a waiting message apart from your draft. Send or delete some unsent messages to make room.";

/** Whether the draft of the chat `key` goes to another bot: what waits there can't go in with it. */
export const draftGoesElsewhere = ({ gatewayId }: GatewayStamp, key: string): boolean =>
  readDraftHandTo(draftHome(`engine:${gatewayId}|${key}`)) !== null;

/**
 * Edit prepends to the draft. Take the newest first, one confirmed removal at a time. Beside a draft
 * for another bot each waits by itself instead. `since`: when the person first asked, the same as
 * the question is asked again, so those taken back before and after a lost answer stay in order.
 */
export async function takeBackBeforeSettling(
  bridge: Pick<ClawtrateBridge, "getState" | "invoke">,
  key: string,
  stamp: GatewayStamp,
  asked: BridgeResultByType["waitingToSettle"],
  since = Date.now(),
): Promise<void> {
  const { gatewayId } = stamp;
  const read = () => bridge.invoke({ type: "waitingToSettle", key, stamp });
  // An older engine cannot guard the write. Check the open chat again at confirmation.
  if (asked.older && (await read()).count !== 0) throw new ActiveRunError();
  const scope = `engine:${gatewayId}`;
  const place = { gatewayId, taskKey: key, sessionId: key };
  let waiting = asked;
  for (let left = asked.count; left > 0; left--) {
    if (!waiting.last || waiting.count !== left) throw new ActiveRunError();
    const messageId = waiting.last;
    await editWaiting(
      bridge,
      { type: "takeBackMessage", key, messageId, replyQuotes: true, settling: stamp },
      (back) => {
        const kept = keepEdit(scope, key, { ...back, id: messageId }, back, null, since + left);
        if (kept?.kept() || !draftGoesElsewhere(stamp, key)) return kept;
        // Still in its chat: better there than in a message for another bot.
        kept?.settled();
        throw new Error(NO_ROOM_APART);
      },
      (back, kept) => {
        if (draftGoesElsewhere(stamp, key) && kept?.beside()) return;
        keepTakenBack(scope, place, back, back);
      },
    );
    storeAgain(draftHome(`${scope}|${key}`), place);
    if (left > 1) waiting = await read();
  }
}
