// Tells when this computer's network changed: another Wi-Fi, a cable, a VPN on or off. Electron's main
// process has no event for it, so the addresses are looked at.
import { networkInterfaces } from "node:os";

export const NETWORK_LOOK_MS = 5_000;

const addresses = (): string =>
  Object.entries(networkInterfaces())
    .flatMap(([name, all]) =>
      (all ?? []).filter((each) => !each.internal).map((each) => `${name} ${each.address}`),
    )
    .sort()
    .join("\n");

/** Calls `changed` once for each look that finds other addresses than the one before. */
export function onNetworkChange(changed: () => void, network = addresses): () => void {
  let was = network();
  const look = setInterval(() => {
    const now = network();
    if (now === was) return;
    was = now;
    changed();
  }, NETWORK_LOOK_MS);
  look.unref?.();
  return () => clearInterval(look);
}
