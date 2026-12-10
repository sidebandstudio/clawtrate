// A phone on the same Wi-Fi, Remove for the phone that joined, and Turn off sharing, on the desktop
// host. A code is a credential and these open or close this computer to others, so they are
// answered here and not by a window's session: only for the app's own page while it is still there
// (`caller`), on this computer's own engine, and always as a value with a kind. Nothing is thrown
// out of the IPC handler.

import type { BridgeCommand, BridgeResultFor } from "@clawtrate/core";
import { phoneWifiCode, removePhone, sharingOff, type OwnerCalls } from "../host/phone-wifi.ts";

export type PhoneWifiCommand = Extract<
  BridgeCommand,
  { type: "phoneWifiCode" | "phoneRemove" | "sharingOff" }
>;

export const isPhoneWifiCommand = (command: BridgeCommand): command is PhoneWifiCommand =>
  command.type === "phoneWifiCode" ||
  command.type === "phoneRemove" ||
  command.type === "sharingOff";

/** One of them, on `engine`, this computer's own; refused on a host without it. */
export async function answerPhoneWifiCommand<C extends PhoneWifiCommand>(
  command: C,
  engine: OwnerCalls | null,
  caller: () => boolean,
): Promise<BridgeResultFor<C>> {
  type Answer = BridgeResultFor<C>;
  if (engine === null || !caller()) return { kind: "failed" } as Answer;
  switch (command.type) {
    case "phoneWifiCode":
      return (await phoneWifiCode(engine, caller)) as Answer;
    case "phoneRemove":
      return (await removePhone(engine, command.deviceId, caller)) as Answer;
    default:
      return (await sharingOff(engine, caller)) as Answer;
  }
}
