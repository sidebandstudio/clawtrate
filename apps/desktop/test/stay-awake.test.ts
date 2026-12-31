// The one hold that keeps a Mac awake while a bot works on it (#6095), with stand-ins for Electron's
// power parts: no computer is held here.
import { EventEmitter } from "node:events";
import type { PowerMonitor } from "electron";
import { describe, expect, it } from "vitest";
import { keepsAwakeOn, stayAwake } from "../src/main/stay-awake.ts";

/** A computer's power, plugged in unless `battery`, and the holds on its sleep that are open. */
function computer(battery = false) {
  const power = Object.assign(new EventEmitter(), { onBatteryPower: battery });
  const held = new Map<number, string>();
  let last = 0;
  const blocker = {
    start(type: string) {
      held.set((last += 1), type);
      return last;
    },
    stop(id: number) {
      if (!held.delete(id)) throw new Error("Not held.");
      return true;
    },
  };
  const plug = (battery: boolean, event = battery ? "on-battery" : "on-ac") => {
    power.onBatteryPower = battery;
    power.emit(event);
  };
  return {
    keep: stayAwake(power as unknown as PowerMonitor, blocker),
    blocker,
    plug,
    held: () => [...held.values()],
  };
}

describe("#6095: the hold on a computer's sleep", () => {
  it("#6095: is one, of idle sleep alone, however often it is asked for, and none once let go", () => {
    const { keep, held } = computer();
    keep(false);
    expect(held()).toEqual([]);
    keep(true);
    keep(true);
    // Never `prevent-display-sleep`: the screen still turns off and locks.
    expect(held()).toEqual(["prevent-app-suspension"]);
    keep(false);
    keep(false);
    expect(held()).toEqual([]);
  });

  it("#6095: is let go on battery and taken again once plugged in, only while a bot works", () => {
    const { keep, plug, held } = computer();
    keep(true);
    plug(true);
    expect(held()).toEqual([]);
    plug(false);
    plug(false);
    expect(held()).toHaveLength(1);
    // Unplugged while it slept.
    plug(true, "resume");
    expect(held()).toEqual([]);
    keep(false);
    plug(false);
    expect(held()).toEqual([]);
  });

  it("#6095: isn't taken on battery, until it is plugged in", () => {
    const { keep, plug, held } = computer(true);
    keep(true);
    expect(held()).toEqual([]);
    plug(false);
    expect(held()).toHaveLength(1);
  });

  it("#6095: plugging in after a run ended on battery never starts another hold", () => {
    for (const beganOnBattery of [true, false]) {
      const { keep, plug, held } = computer(beganOnBattery);
      keep(true);
      if (!beganOnBattery) plug(true);
      expect(held()).toEqual([]);
      keep(false);
      plug(false);
      plug(false, "resume");
      expect(held()).toEqual([]);
    }
  });

  it("#6095: leaves a voice call's own hold alone, and a call's end leaves this one", () => {
    const { keep, blocker, plug, held } = computer();
    let call = blocker.start("call");
    keep(true);
    keep(false);
    expect(held()).toEqual(["call"]);
    keep(true);
    plug(true);
    expect(held()).toEqual(["call"]);
    plug(false);
    blocker.stop(call);
    expect(held()).toEqual(["prevent-app-suspension"]);
    call = blocker.start("call");
    keep(false);
    expect(held()).toEqual(["call"]);
  });

  it("#6095: is a Mac's only", () => {
    expect((["darwin", "win32", "linux"] as const).filter(keepsAwakeOn)).toEqual(["darwin"]);
  });
});
