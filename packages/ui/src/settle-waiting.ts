import { type BridgeResultByType, type ClawtrateBridge, type GatewayStamp } from "@clawtrate/core";
import { draftHome, keepEdit, keepTakenBack, leaveEdit, storeAgain } from "./Composer.tsx";
import { editWaiting, NO_ROOM_TO_SETTLE } from "./edit-waiting.ts";
import { editing } from "./editing.ts";
import { readDraftHandTo } from "./hand-to.ts";
import { editsKept, lookAgain, settleOver } from "./kept-sends.ts";
import { takeBackWaiting } from "./take-back-waiting.ts";

export { NO_ROOM_TO_SETTLE } from "./edit-waiting.ts";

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
  const scope = `engine:${gatewayId}`;
  // With no session, as the box has it on an engine: passages under one never show there (#6800).
  const place = { gatewayId, taskKey: key };
  const home = () => draftHome(`${scope}|${key}`);
  // One that is edited there is out already: what was made of it waits by itself, as nothing else
  // goes in with it.
  while (editing(home()) !== null) if (!leaveEdit(home())) throw new Error(NO_ROOM_TO_SETTLE);
  let written = Infinity;
  await takeBackWaiting(bridge, key, stamp, asked, async (command, left) => {
    const { messageId } = command;
    await editWaiting(
      bridge,
      command,
      (back) => {
        const taken = editsKept(home());
        // Asked for before, and waiting still: again under the same id, which the engine answers
        // once and for all, so there is one copy of it.
        const same = taken.find(({ edit, unsure }) => unsure && edit === messageId);
        const others = taken.filter((each) => each !== same);
        written = back.at ?? same?.at ?? Math.min(written, byPlace(left, others));
        // With the same time, what waits still is the earlier.
        while (others.some(({ at }) => at === written)) written -= 1;
        return keepEdit(scope, key, { ...back, id: messageId }, back, null, {
          ...(same && { id: same.id }),
          at: written,
          paragraph: true,
          ...(back.at === undefined && { left }),
        });
      },
      (back, kept) => {
        const behind = editsKept(home()).some(({ at, unsure }) => unsure && at > written);
        if (behind && kept?.leaves()) return lookAgain();
        if (draftGoesElsewhere(stamp, key) && kept?.beside()) return;
        keepTakenBack(scope, place, { ...back, id: messageId }, back, kept);
      },
    );
    storeAgain(home(), place);
  });
  settleOver(home());
}
