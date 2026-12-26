import {
  ActiveRunError,
  type BridgeResultByType,
  type ClawtrateBridge,
  type GatewayStamp,
} from "@clawtrate/core";
import { keepTakenBack } from "./Composer.tsx";
import { editWaiting } from "./edit-waiting.ts";

/** Edit prepends to the draft. Take the newest first, one confirmed removal at a time. */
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
  const place = { gatewayId, taskKey: key, sessionId: key };
  let waiting = asked;
  for (let left = asked.count; left > 0; left--) {
    if (!waiting.last || waiting.count !== left) throw new ActiveRunError();
    await editWaiting(
      bridge,
      { type: "takeBackMessage", key, messageId: waiting.last, replyQuotes: true, settling: stamp },
      (back) => keepTakenBack(`engine:${gatewayId}`, place, back, back),
    );
    if (left > 1) waiting = await read();
  }
}
