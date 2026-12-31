import type { EngineClient } from "@clawtrate/engine-client";

export {
  connectionOf,
  failedWith,
  pairedDevicesHost,
  sameConnection,
  type JoinedDevice,
  type PairedDevicesHost,
} from "@clawtrate/engine-client";

/**
 * The client in use for the devices of its engine, and this app's own device there when the host
 * knows it for certain: none on this computer's own engine. `ssh`: for a computer reached over SSH,
 * its id in the app's list and the name `ssh` reaches it by. `thisMac`: for this Mac's background
 * engine, as the host found it at this Mac's own address, its id in that list.
 */
export type DevicesOn = {
  client: EngineClient;
  self: string | null;
  ssh?: { homeId: string; name: string };
  thisMac?: { homeId: string };
};
