import {
  ActiveRunError,
  type BridgeResultByType,
  type ClawtrateBridge,
  type GatewayStamp,
} from "@clawtrate/core";
import { draftHome, keepEdit, keepTakenBack, storeAgain } from "./Composer.tsx";
import { editWaiting } from "./edit-waiting.ts";
import { readDraftHandTo } from "./hand-to.ts";
import { editsKept, lookAgain } from "./kept-sends.ts";

export const NO_ROOM_APART =
  "Clawtrate has no room left to keep a waiting message apart from your draft. Send or delete some unsent messages to make room.";

/** Whether the draft of the chat `key` goes to another bot: what waits there can't go in with it. */
export const draftGoesElsewhere = ({ gatewayId }: GatewayStamp, key: string): boolean =>
  readDraftHandTo(draftHome(`engine:${gatewayId}|${key}`)) !== null;

/**
 * Edit prepends to the draft. Take the newest first, one confirmed removal at a time. Beside a draft
 * for another bot each waits by itself instead. One written before a message whose answer was lost
 * stays kept with that one: the chat asks for both once it is open, and has them back in order.
 */
export async function takeBackBeforeSettling(
  bridge: Pick<ClawtrateBridge, "getState" | "invoke">,
  key: string,
  stamp: GatewayStamp,
  asked: BridgeResultByType["waitingToSettle"],
): Promise<void> {
  const { gatewayId } = stamp;
  const read = () => bridge.invoke({ type: "waitingToSettle", key, stamp });
  // An older engine cannot guard the write. Check the open chat again at confirmation.
  if (asked.older && (await read()).count !== 0) throw new ActiveRunError();
  const scope = `engine:${gatewayId}`;
  const place = { gatewayId, taskKey: key, sessionId: key };
  const home = () => draftHome(`${scope}|${key}`);
  let waiting = asked;
  let written = Infinity;
  for (let left = asked.count; left > 0; left--) {
    if (!waiting.last || waiting.count !== left) throw new ActiveRunError();
    const messageId = waiting.last;
    await editWaiting(
      bridge,
      { type: "takeBackMessage", key, messageId, replyQuotes: true, settling: stamp },
      (back) => {
        // What waits still is before those taken out already: also with the same time, or with an
        // engine that doesn't say when.
        const taken = editsKept(home());
        const unsure = taken.flatMap((each) => (each.unsure ? [each.at] : []));
        written = back.at ?? Math.min(Date.now(), written, ...unsure);
        while (taken.some(({ at }) => at === written)) written -= 1;
        const kept = keepEdit(scope, key, { ...back, id: messageId }, back, null, written);
        if (kept?.kept() || !draftGoesElsewhere(stamp, key)) return kept;
        // Still in its chat: better there than in a message for another bot.
        kept?.settled();
        throw new Error(NO_ROOM_APART);
      },
      (back, kept) => {
        const behind = editsKept(home()).some(({ at, unsure }) => unsure && at > written);
        if (behind && kept?.leaves()) return lookAgain();
        if (draftGoesElsewhere(stamp, key) && kept?.beside()) return;
        keepTakenBack(scope, place, back, back);
      },
    );
    storeAgain(home(), place);
    if (left > 1) waiting = await read();
  }
}
