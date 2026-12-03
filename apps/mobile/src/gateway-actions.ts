import type { BridgeCommand } from "@clawtrate/core";
import type { Drafts } from "./drafts.ts";

type Send = (command: Extract<BridgeCommand, { type: "retry" | "disconnect" }>) => Promise<unknown>;

export async function checkPairing(send: Send): Promise<"checked" | "failed"> {
  try {
    await send({ type: "retry" });
    return "checked";
  } catch {
    return "failed";
  }
}

/**
 * Forget the gateway, and with it the drafts written for it; one that stays keeps them. True once
 * both are gone. A disconnect that succeeded stays done, so pressed again with no gateway left,
 * only the drafts' deletion is tried again.
 */
export async function forgetGateway(
  send: Send,
  gatewayUrl: string | null,
  onForgotten: () => void,
  drafts: Pick<Drafts, "forget">,
): Promise<boolean> {
  try {
    if (gatewayUrl !== null) await send({ type: "disconnect", gatewayUrl });
    await drafts.forget();
  } catch {
    return false;
  }
  onForgotten();
  return true;
}
