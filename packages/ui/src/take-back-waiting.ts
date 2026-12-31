import {
  ActiveRunError,
  type BridgeCommand,
  type BridgeResultByType,
  type ClawtrateBridge,
  type GatewayStamp,
} from "@clawtrate/core";

/**
 * Stop and settle's way with the person's waiting messages in `key` (#5883): `put` takes each out
 * and puts it ahead of the draft, with `left` still waiting, it included, so take the newest first, one confirmed removal at a time. Apart
 * from what reaches the draft, the desktop and the iPhone share it.
 */
export async function takeBackWaiting(
  bridge: Pick<ClawtrateBridge, "invoke">,
  key: string,
  stamp: GatewayStamp,
  asked: BridgeResultByType["waitingToSettle"],
  put: (
    command: Extract<BridgeCommand, { type: "takeBackMessage" }>,
    left: number,
  ) => Promise<void>,
): Promise<void> {
  const read = () => bridge.invoke({ type: "waitingToSettle", key, stamp });
  // An older engine cannot guard the write. Check the open chat again at confirmation.
  if (asked.older && (await read()).count !== 0) throw new ActiveRunError();
  let waiting = asked;
  for (let left = asked.count; left > 0; left--) {
    if (!waiting.last || waiting.count !== left) throw new ActiveRunError();
    const messageId = waiting.last;
    await put(
      { type: "takeBackMessage", key, messageId, replyQuotes: true, settling: stamp },
      left,
    );
    if (left > 1) waiting = await read();
  }
}
