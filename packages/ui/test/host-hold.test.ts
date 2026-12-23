// The one rule a moving wallpaper and the scenes' motion hold by (#3406): the Mac running hot or in
// Low Power Mode, never anything less, and nothing from a host that says nothing.
import type { ThermalState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { hostHolds, watchHostHold } from "../src/appearance/moving-play.ts";

/** A host whose thermal state and Low Power Mode a test sets, as the fixture's bridge does. */
function host() {
  const thermal = new Set<(state: ThermalState) => void>();
  const lowPower = new Set<(on: boolean) => void>();
  return {
    bridge: {
      onThermalState(listener: (state: ThermalState) => void) {
        thermal.add(listener);
        listener("nominal");
        return () => void thermal.delete(listener);
      },
      onLowPower(listener: (on: boolean) => void) {
        lowPower.add(listener);
        listener(false);
        return () => void lowPower.delete(listener);
      },
    },
    thermal: (state: ThermalState) => thermal.forEach((each) => each(state)),
    lowPower: (on: boolean) => lowPower.forEach((each) => each(on)),
    listening: () => thermal.size + lowPower.size,
  };
}

describe("#3406: what the host asks motion to hold for", () => {
  it("#3406: is Low Power Mode, or a thermal state of serious or critical, and nothing less", () => {
    expect(hostHolds("nominal", true)).toBe(true);
    expect(hostHolds("serious", false)).toBe(true);
    expect(hostHolds("critical", false)).toBe(true);
    for (const state of ["unknown", "nominal", "fair"] as const)
      expect(hostHolds(state, false)).toBe(false);
  });

  it("#3406: is told as Low Power Mode and the thermal state change, only when the hold changes", () => {
    const { bridge, thermal, lowPower, listening } = host();
    const told: boolean[] = [];
    const stop = watchHostHold(bridge, (held) => told.push(held));
    lowPower(true);
    // Running hot while already held changes nothing.
    thermal("serious");
    lowPower(false);
    thermal("fair");
    lowPower(true);
    lowPower(false);
    expect(told).toEqual([false, true, false, true, false]);
    stop();
    expect(listening()).toBe(0);
  });

  it("#3406: never holds for a host that says nothing, as the web preview and the iPhone", () => {
    const told: boolean[] = [];
    watchHostHold(null, (held) => told.push(held));
    watchHostHold({}, (held) => told.push(held));
    expect(told).toEqual([false, false]);
  });
});
