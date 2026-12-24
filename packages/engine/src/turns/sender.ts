import type { Command, Payload, StateView } from "../types.ts";

/**
 * Who sent a command, as an event's `speaker` names a person alone. In a file of its own, as what
 * `speaker.ts` imports needs it too.
 */
export const senderOf = ({ from }: Pick<Command, "from">): Payload =>
  from?.owner ? { owner: true } : from?.person === undefined ? {} : { person: from.person };

/** A device's id, and its name then: empty when that isn't known. */
export interface NobodysDevice {
  device?: string;
  deviceName?: string;
}

/** The device a command came from, only when nobody is known to have sent it. */
export function nobodysDevice(
  state: Pick<StateView, "deviceName">,
  { from }: Pick<Command, "from">,
): NobodysDevice {
  const { owner, person, device } = from ?? {};
  if (owner || person !== undefined || device === undefined) return {};
  return { device, deviceName: state.deviceName(device) ?? "" };
}
