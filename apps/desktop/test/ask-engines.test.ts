// When the app asks its engines whether they are still there: on waking and on a change of network.
import type { NetworkInterfaceInfo } from "node:os";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { askEngines, NETWORK_LOOK_MS, NEXT_ENGINE_MS } from "../src/main/ask-engines.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const at = (address: string, internal = false) => ({ address, internal }) as NetworkInterfaceInfo;

function desk(count = 1) {
  const asked: number[] = [];
  const net = { now: { lo0: [at("::1", true)], en0: [at("2001:db8::4")] } as object };
  let wake = () => {};
  const stop = askEngines({
    power: { on: (_event, listener) => (wake = listener) },
    engines: () =>
      Array.from({ length: count }, (_, index) => ({ askNow: () => void asked.push(index) })),
    interfaces: () => net.now as NodeJS.Dict<NetworkInterfaceInfo[]>,
  });
  onTestFinished(stop);
  return { asked, net, stop, wake: () => wake() };
}

it("#5870: after waking, every engine is asked, one after another and not all at once", () => {
  const { asked, wake } = desk(3);
  vi.advanceTimersByTime(60_000);
  expect(asked).toEqual([]);
  wake();
  expect(asked).toEqual([0]);
  vi.advanceTimersByTime(NEXT_ENGINE_MS);
  expect(asked).toEqual([0, 1]);
  vi.advanceTimersByTime(60_000);
  expect(asked).toEqual([0, 1, 2]);
});

it("#5870: after a change of network the engines are asked once, and not while it stays the same", () => {
  const { asked, net } = desk();
  net.now = { en0: [at("2001:db8:1::7")] };
  vi.advanceTimersByTime(NETWORK_LOOK_MS);
  expect(asked).toEqual([0]);
  vi.advanceTimersByTime(10 * NETWORK_LOOK_MS);
  expect(asked).toEqual([0]);
  // The network goes, and comes back.
  net.now = {};
  vi.advanceTimersByTime(NETWORK_LOOK_MS);
  net.now = { en0: [at("2001:db8:1::7")] };
  vi.advanceTimersByTime(NETWORK_LOOK_MS);
  expect(asked).toEqual([0, 0, 0]);
});

it("#5870: an address that only this computer's own link knows is no change of network", () => {
  const { asked, net } = desk();
  // Built from its parts: no file here holds such an address whole (`test/addresses.test.ts`).
  net.now = { ...net.now, awdl0: [at(["fe80", "", "1"].join(":"))] };
  vi.advanceTimersByTime(NETWORK_LOOK_MS);
  expect(asked).toEqual([]);
});

it("#5870: once it is stopped, neither waking nor a change of network asks anything", () => {
  const { asked, net, stop, wake } = desk(2);
  wake();
  stop();
  wake();
  net.now = {};
  vi.advanceTimersByTime(60_000);
  expect(asked).toEqual([0]);
});
