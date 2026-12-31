// Machines reached over SSH, on the desktop host. Adding one runs commands on the person's own
// machine, so these are answered here and not by a window's session: only for the app's own page
// while it is still there (`caller`), and always as a value. Nothing is thrown out of the IPC handler.

import type { BridgeCommand, BridgeResultFor } from "@clawtrate/core";
import type { MachinesRuntime } from "../host/machines.ts";
import { isTailscaleCheckLink } from "./machines/tailscale-check.ts";

export type MachineCommand = Extract<
  BridgeCommand,
  {
    type:
      | "machinesFound"
      | "machineAdd"
      | "machineConnectAgain"
      | "machineRemove"
      | "machineForget"
      | "machineUse"
      | "machinePhoneRemove"
      | "machineVerify"
      | "machineUpdateEngine";
  }
>;

/** The commands answered here, by their exact types. */
export function isMachineCommand(command: BridgeCommand): command is MachineCommand {
  switch (command.type) {
    case "machinesFound":
    case "machineAdd":
    case "machineConnectAgain":
    case "machineRemove":
    case "machineForget":
    case "machineUse":
    case "machinePhoneRemove":
    case "machineVerify":
    case "machineUpdateEngine":
      return true;
    default:
      return false;
  }
}

/**
 * One of them, for the page `caller` says is still the app's own; refused on a host without the
 * engine, and once the app is quitting. `openExternal` opens a Tailscale check's page in the
 * browser, only once it is checked again here.
 */
export async function answerMachineCommand<C extends MachineCommand>(
  command: C,
  machines: MachinesRuntime | null,
  caller: () => boolean,
  openExternal: (link: string) => Promise<void>,
): Promise<BridgeResultFor<C>> {
  type Answer = BridgeResultFor<C>;
  // Refused, as a value of the command's own kind: a removal may have been done all the same.
  const refused = () =>
    (command.type === "machinesFound"
      ? []
      : command.type === "machineRemove" || command.type === "machineForget"
        ? { state: "unconfirmed" }
        : command.type === "machinePhoneRemove"
          ? { kind: "failed" }
          : command.type === "machineConnectAgain" || command.type === "machineAdd"
            ? { state: "stopped" }
            : undefined) as Answer;
  if (machines === null || machines.closed || !caller()) return refused();
  try {
    switch (command.type) {
      case "machinesFound":
        return (await machines.found()).map((found) => ({
          ...found,
          from: [...found.from],
        })) as Answer;
      case "machineAdd":
        return machines.add(command.name, command.by, command.trust) as Answer;
      case "machineConnectAgain":
        if (command.newKey && !command.cancel)
          return (await machines.makeKey(command.homeId, command.by)) as Answer;
        return (
          command.cancel
            ? machines.cancelConnectAgain(command.homeId)
            : machines.connectAgain(command.homeId, command.by, command.trust)
        ) as Answer;
      case "machineRemove":
        return (await machines.remove(command.homeId)) as Answer;
      case "machineForget":
        return (await machines.forgetHere(command.homeId)) as Answer;
      case "machinePhoneRemove":
        return (await machines.phoneRemove(command.deviceId)) as Answer;
      case "machineVerify": {
        const link = machines.checkLink(command.homeId, command);
        if (link !== null && isTailscaleCheckLink(link)) await openExternal(link);
        return undefined as Answer;
      }
      case "machineUpdateEngine":
        return machines.updateEngine(command.homeId, command.stops === true) as Answer;
      default:
        return (await machines.useMachine(command.computer, command.homeId)) as Answer;
    }
  } catch {
    // Nothing of the error: its words may be a machine's.
    return refused();
  }
}
