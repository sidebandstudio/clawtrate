// How the app tells that macOS holds it back from the local network, which macOS itself says nowhere.

import { isPrivateIpv4, privateAddresses } from "@clawtrate/engine/lan-addresses";
import { BlockList } from "node:net";
import { networkInterfaces, release, type NetworkInterfaceInfo } from "node:os";

/** Whether the system asks the person before an app reaches the local network: macOS from 15 on. */
export const asksForLan = (
  platform: NodeJS.Platform = process.platform,
  system: string = release(),
): boolean => platform === "darwin" && Number.parseInt(system, 10) >= 24;

/** How soon macOS fails a connection it holds back: after 1 to 11 ms, each time it was measured. */
export const HELD_BACK_MS = 1_000;

/**
 * Whether macOS held this app back from the local network, by how a connection to `address` failed:
 * it does so while it asks the person and after a no, and tells the app neither. It is at once, with
 * `EHOSTUNREACH`, for an address in one of this computer's own networks. The same for any other
 * address says only that there is no way to it, and a computer that sleeps or left answers late, by
 * another code, or never.
 */
export function isHeldBack(
  failed: { address: string; code: string | undefined; afterMs: number },
  platform: NodeJS.Platform = process.platform,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
  system: string = release(),
): boolean {
  const { address, code, afterMs } = failed;
  if (!asksForLan(platform, system)) return false;
  if (code !== "EHOSTUNREACH" || afterMs >= HELD_BACK_MS) return false;
  if (!isPrivateIpv4(address)) return false;
  const own = new Set(privateAddresses(interfaces));
  return Object.values(interfaces).some((infos) =>
    infos?.some((info) => {
      if (info.family !== "IPv4" || info.cidr === null || !own.has(info.address)) return false;
      const network = new BlockList();
      network.addSubnet(info.address, Number(info.cidr.split("/")[1]));
      return network.check(address);
    }),
  );
}
