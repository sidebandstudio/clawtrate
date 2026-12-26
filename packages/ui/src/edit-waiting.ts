import type { BridgeCommand, BridgeResultByType, ClawtrateBridge } from "@clawtrate/core";

/** Keep the draft before moving on to another waiting message or closing the chat. */
export async function editWaiting(
  bridge: Pick<ClawtrateBridge, "getState" | "invoke">,
  command: Extract<BridgeCommand, { type: "takeBackMessage" }>,
  restore: (back: BridgeResultByType["takeBackMessage"]) => void,
): Promise<void> {
  restore(await bridge.invoke(command));
}
