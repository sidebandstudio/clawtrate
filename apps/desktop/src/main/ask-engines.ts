// When the app asks each engine it is connected to whether it is still there (`askNow`): after this
// computer wakes, and after its network changes, a connection can be dead and still look open.

import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

/** How often this computer's own addresses are looked at: Electron says no change of network. */
export const NETWORK_LOOK_MS = 5_000;
/** Between one engine and the next, so that many computers aren't all dialled at the same moment. */
export const NEXT_ENGINE_MS = 250;

/** The addresses this computer is reached by; one only its own link knows says nothing of a network. */
const addressesOf = (interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string =>
  Object.values(interfaces)
    .flatMap((each) => each ?? [])
    .filter(({ internal, address }) => !internal && !/^fe80:/i.test(address))
    .map(({ address }) => address)
    .sort()
    .join(" ");

/** Asks them all, one after another, on waking and on a change of network, until it is stopped. */
export function askEngines({
  power,
  engines,
  interfaces = networkInterfaces,
}: {
  power: { on(event: "resume", listener: () => void): unknown };
  /** The engines connected to now. */
  engines(): Iterable<{ askNow(): void }>;
  interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
}): () => void {
  let next: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const ask = () => {
    clearTimeout(next);
    if (stopped) return;
    const waiting = [...engines()];
    const one = () => {
      waiting.shift()?.askNow();
      if (waiting.length > 0) next = setTimeout(one, NEXT_ENGINE_MS);
    };
    one();
  };
  let had = addressesOf(interfaces());
  const looking = setInterval(() => {
    const has = addressesOf(interfaces());
    if (has === had) return;
    had = has;
    ask();
  }, NETWORK_LOOK_MS);
  power.on("resume", ask);
  return () => {
    stopped = true;
    clearInterval(looking);
    clearTimeout(next);
  };
}
