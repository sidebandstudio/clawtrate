// Another network is noticed by this computer's own addresses.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NETWORK_LOOK_MS, onNetworkChange } from "../src/main/network-change.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("#5870: each change of this computer's network is told once, and nothing while it stays the same", () => {
  let now = "en0 home";
  const changed = vi.fn();
  const stop = onNetworkChange(changed, () => now);
  vi.advanceTimersByTime(3 * NETWORK_LOOK_MS);
  expect(changed).not.toHaveBeenCalled();
  now = "";
  vi.advanceTimersByTime(3 * NETWORK_LOOK_MS);
  expect(changed).toHaveBeenCalledOnce();
  now = "en0 office";
  vi.advanceTimersByTime(3 * NETWORK_LOOK_MS);
  expect(changed).toHaveBeenCalledTimes(2);
  stop();
  now = "";
  vi.advanceTimersByTime(NETWORK_LOOK_MS);
  expect(changed).toHaveBeenCalledTimes(2);
});
