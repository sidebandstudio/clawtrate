// A phone on the same Wi-Fi, With Tailscale, Remove for the phone that joined, Turn off sharing,
// and a new key for the engine, on the desktop host. A code is a credential and these open or close
// this computer to others, so they are answered here and not by a window's session: only for the
// app's own page while it is still there (`caller`), on this computer's own engine, and always as a
// value with a kind. Nothing is thrown out of the IPC handler.

import type { BridgeCommand, BridgeResultFor } from "@clawtrate/core";
import type { PhoneWifiHost } from "../host/phone-wifi.ts";

export type PhoneWifiCommand = Extract<
  BridgeCommand,
  {
    type:
      | "phoneWifiCode"
      | "phoneWifiOn"
      | "phoneAddressCode"
      | "phoneRemove"
      | "sharingOff"
      | "engineKeyRenew"
      | "phoneTailscaleCode"
      | "phoneTailscaleOff"
      | "phoneTailscaleLook";
  }
>;

export const isPhoneWifiCommand = (command: BridgeCommand): command is PhoneWifiCommand =>
  command.type === "phoneWifiCode" ||
  command.type === "phoneWifiOn" ||
  command.type === "phoneAddressCode" ||
  command.type === "phoneRemove" ||
  command.type === "sharingOff" ||
  command.type === "engineKeyRenew" ||
  command.type === "phoneTailscaleCode" ||
  command.type === "phoneTailscaleOff" ||
  command.type === "phoneTailscaleLook";

/** One of them, on `phone`, this computer's own engine's; refused on a host without it. */
export async function answerPhoneWifiCommand<C extends PhoneWifiCommand>(
  command: C,
  phone: PhoneWifiHost | null,
  caller: () => boolean,
): Promise<BridgeResultFor<C>> {
  type Answer = BridgeResultFor<C>;
  if (phone === null || !caller()) {
    const tailscale =
      command.type === "phoneTailscaleCode" ||
      command.type === "phoneTailscaleOff" ||
      command.type === "phoneTailscaleLook";
    return (tailscale ? { kind: "failed", reason: "refused" } : { kind: "failed" }) as Answer;
  }
  switch (command.type) {
    case "phoneWifiCode":
      return (await phone.code(caller)) as Answer;
    case "phoneWifiOn":
      return (await phone.on(caller)) as Answer;
    case "phoneAddressCode":
      return (await phone.addressCode(command.address, caller)) as Answer;
    case "phoneRemove":
      return (await phone.remove(command.deviceId, caller)) as Answer;
    case "engineKeyRenew":
      return (await phone.renewKey(caller)) as Answer;
    case "phoneTailscaleCode":
      return (await phone.tailscaleCode(command.engineId, caller)) as Answer;
    case "phoneTailscaleOff":
      return (await phone.tailscaleOff(command.engineId, caller)) as Answer;
    case "phoneTailscaleLook":
      return (await phone.tailscaleLook(command.engineId, caller)) as Answer;
    default:
      return (await phone.sharingOff(caller)) as Answer;
  }
}

/** The renderer asks for this page by name and supplies no address. */
export async function openTailscaleCertificates(
  fromApp: boolean,
  open: (url: string) => Promise<void>,
): Promise<boolean> {
  if (!fromApp) return false;
  try {
    await open("https://login.tailscale.com/admin/dns");
    return true;
  } catch {
    return false;
  }
}
