// Paired devices on the desktop host (`host/paired-devices.ts`). Renaming, removing or marking
// a device changes who can open the engine's bots, so these are answered here and not by a window's
// session: only for the app's own page while it is still there (`caller`), and always as a value.
// Nothing is thrown out of the IPC handler.

import type { BridgeCommand, BridgeResultFor } from "@clawtrate/core";
import type { PairedDevicesHost } from "../host/paired-devices.ts";

export type PairedDeviceCommand = Extract<
  BridgeCommand,
  {
    type:
      | "pairedDevices"
      | "pairedDeviceRename"
      | "pairedDeviceRemove"
      | "pairedDeviceMark"
      | "removeDeviceJoined";
  }
>;

export const isPairedDeviceCommand = (command: BridgeCommand): command is PairedDeviceCommand =>
  command.type === "pairedDevices" ||
  command.type === "pairedDeviceRename" ||
  command.type === "pairedDeviceRemove" ||
  command.type === "pairedDeviceMark" ||
  command.type === "removeDeviceJoined";

/** One of them, on `devices`; refused on a host without the engine. */
export async function answerPairedDeviceCommand<C extends PairedDeviceCommand>(
  command: C,
  devices: PairedDevicesHost | null,
  caller: () => boolean,
): Promise<BridgeResultFor<C>> {
  type Answer = BridgeResultFor<C>;
  // Refused before anything went: never sent.
  const refused = () =>
    (command.type === "pairedDevices"
      ? { kind: "failed" }
      : { kind: "failed", reason: "other" }) as Answer;
  if (devices === null || !caller()) return refused();
  try {
    switch (command.type) {
      case "pairedDevices":
        return (await devices.list(caller)) as Answer;
      case "pairedDeviceRename":
        return (await devices.rename(
          command.stamp,
          command.deviceId,
          command.name,
          caller,
        )) as Answer;
      case "pairedDeviceMark":
        return (await devices.mark(
          command.stamp,
          command.deviceId,
          command.mine,
          command.code,
          caller,
        )) as Answer;
      case "removeDeviceJoined":
        return (await devices.removeJoined(command.id, caller)) as Answer;
      default:
        return (await devices.remove(command.stamp, command.deviceId, caller)) as Answer;
    }
  } catch {
    // Nothing of the error. A list read sent nothing; a write that threw may have gone.
    return (command.type === "pairedDevices" ? { kind: "failed" } : { kind: "unknown" }) as Answer;
  }
}
