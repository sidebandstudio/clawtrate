import {
  ActiveRunError,
  type BridgeResultByType,
  type ClawtrateBridge,
  type GatewayStamp,
} from "@clawtrate/core";
import { draftHome, keepEdit, keepTakenBack, storeAgain } from "./Composer.tsx";
import { editWaiting } from "./edit-waiting.ts";
import { readDraftHandTo } from "./hand-to.ts";
import { editsKept, lookAgain, settleOver } from "./kept-sends.ts";

export const NO_ROOM_TO_SETTLE =
  "Clawtrate has no room left to keep a copy of your waiting messages. Send or delete some unsent messages to make room.";

/** Whether the draft of the chat `key` goes to another bot: what waits there can't go in with it. */
export const draftGoesElsewhere = ({ gatewayId }: GatewayStamp, key: string): boolean =>
  readDraftHandTo(draftHome(`engine:${gatewayId}|${key}`)) !== null;

/**
 * When a message was written, as an engine that doesn't say has it: by its place among those that
 * wait (`left`). Before those that a settle cut short took from behind it, after the others.
 */
function byPlace(left: number, taken: readonly { at: number; left: number | undefined }[]): number {
  const of = (is: (place: number) => boolean) =>
    taken.flatMap((each) => (each.left !== undefined && is(each.left) ? [each.at] : []));
  const after = Math.max(Date.now(), ...of((place) => place <= left)) + left;
  return Math.min(after, ...of((place) => place > left));
}

/**
 * Edit prepends to the draft. Take the newest first, one confirmed removal at a time. Beside a draft
 * for another bot each waits by itself instead. One written before a message whose answer was lost
 * stays kept with that one: the chat asks for both once it is open, and has them back in order. With
 * no room for a copy a message stays in its chat, as its answer may be lost.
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
  // With no session, as the box has it on an engine: passages under one never show there (#6800).
  const place = { gatewayId, taskKey: key };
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
        const taken = editsKept(home());
        // Asked for before, and waiting still: again under the same id, which the engine answers
        // once and for all, so there is one copy of it.
        const same = taken.find(({ edit, unsure }) => unsure && edit === messageId);
        const others = taken.filter((each) => each !== same);
        written = back.at ?? same?.at ?? Math.min(written, byPlace(left, others));
        // With the same time, what waits still is the earlier.
        while (others.some(({ at }) => at === written)) written -= 1;
        const kept = keepEdit(scope, key, { ...back, id: messageId }, back, null, {
          ...(same && { id: same.id }),
          at: written,
          ...(back.at === undefined && { left }),
        });
        if (kept?.kept()) return kept;
        kept?.settled();
        throw new Error(NO_ROOM_TO_SETTLE);
      },
      (back, kept) => {
        const behind = editsKept(home()).some(({ at, unsure }) => unsure && at > written);
        if (behind && kept?.leaves()) return lookAgain();
        if (draftGoesElsewhere(stamp, key) && kept?.beside()) return;
        keepTakenBack(scope, place, { ...back, id: messageId }, back, kept);
      },
    );
    storeAgain(home(), place);
    if (left > 1) waiting = await read();
  }
  settleOver(home());
}
