// What the app hears as Linux shuts down, through a stand-in for Electron 45's powerMonitor
// (lib/browser/api/power-monitor.ts): it asks logind to say a shutdown only for a `shutdown`
// listener added after its first listener of any kind, which it counts before that one is in place.
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { onQuitSignal, onShutdown } from "../src/main/session-end.ts";

/** A powerMonitor as Electron 45 makes one on Linux, and logind's word that it shuts down. */
function powerMonitor() {
  const power = new EventEmitter();
  let listening = false;
  power.once("newListener", () => {
    listening = power.listenerCount("shutdown") > 0;
    power.on("newListener", (event) => {
      if (event === "shutdown") listening = power.listenerCount("shutdown") + 1 > 0;
    });
    power.on("removeListener", (event) => {
      if (event === "shutdown") listening = power.listenerCount("shutdown") > 0;
    });
  });
  return Object.assign(power, { shutsDown: () => listening && power.emit("shutdown") });
}

it("#6985: a Linux shutdown is heard, also when it is the first thing powerMonitor is asked for", () => {
  for (const before of [[], ["suspend", "resume"]]) {
    const power = powerMonitor();
    for (const event of before) power.on(event, () => {});
    const ending = vi.fn();
    onShutdown(power, ending);
    power.shutsDown();
    expect(ending, before.join() || "first").toHaveBeenCalledOnce();
  }
  // A listener of its own, first, would never hear it.
  const power = powerMonitor();
  const alone = vi.fn();
  power.on("shutdown", alone);
  power.shutsDown();
  expect(alone).not.toHaveBeenCalled();
});

it("#6985: each signal to quit is heard once, so the same signal again ends the process at once", () => {
  const proc = new EventEmitter();
  const ending = vi.fn();
  onQuitSignal(proc, ending);
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    expect(proc.listenerCount(signal), signal).toBe(1);
    proc.emit(signal);
    // With no listener left, the system's own handling ends the process.
    expect(proc.listenerCount(signal), signal).toBe(0);
  }
  expect(ending).toHaveBeenCalledTimes(3);
});
