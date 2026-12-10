// The computer's addresses on the local network: its private IPv4 addresses, read from its
// interfaces. Node has no signal for a change of network, so they are read again on a timer.
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

/** How often the addresses are read again while the local network is on. */
export const LAN_ADDRESS_LOOK_MS = 10_000;

/**
 * Interfaces a virtual machine, a container or a tunnel makes, by the start of their names: their
 * private addresses are not the local network a phone is on.
 */
const VIRTUAL =
  /^(docker|br-|veth|virbr|vmnet|vboxnet|bridge|utun|tun|tap|tailscale|wg|zt|lxc|lxd|podman|cni|flannel|awdl|llw)/i;

/** Whether `address` is a private IPv4 address: 10/8, 172.16/12 or 192.168/16. */
export function isPrivateIpv4(address: string): boolean {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address)?.slice(1).map(Number);
  if (parts === undefined || parts.some((part) => part > 255)) return false;
  const [a, b] = parts as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** The private IPv4 addresses on `interfaces`, in their order, once each. */
export function privateAddresses(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string[] {
  const found = new Set<string>();
  for (const [name, infos] of Object.entries(interfaces)) {
    if (VIRTUAL.test(name)) continue;
    for (const info of infos ?? []) {
      if (info.family === "IPv4" && !info.internal && isPrivateIpv4(info.address)) {
        found.add(info.address);
      }
    }
  }
  return [...found];
}
