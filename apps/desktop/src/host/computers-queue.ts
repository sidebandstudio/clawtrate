// One Computers operation at a time across the host, for every window: an add over SSH or with a
// setup code, Connect again, a forget, a removal and a rename. Each one reads what is kept, decides
// and writes in its own turn, after the ones before it, so none works from a list another changes.

import type { MachineResult } from "@clawtrate/core";

/** What each operation answers, by the one point that changes anything: its write. */
export const REMOVED: MachineResult = { state: "removed" };
/** For an entry that isn't kept here (forgotten already, or never one): nothing ran. */
export const NOT_FOUND: MachineResult = { state: "not-found" };
/** What it would have kept couldn't be written: nothing here changed. */
export const SAVE_FAILED: MachineResult = { state: "save-failed" };
/** A setup was running: nothing ran. */
export const BUSY: MachineResult = { state: "busy" };

export type ComputersQueue = {
  /**
   * Runs `operation` in its turn, after the ones before it. Null, and it never runs, while a setup
   * runs: a setup can wait minutes on the person, as for Tailscale's check.
   */
  run<T>(operation: () => Promise<T>): Promise<T> | null;
  /**
   * Starts the setup `operation` now. Null, and it never runs, while any operation runs or waits.
   * `operation` may call `free` once what it shows has ended: a press after that is its own.
   */
  setup<T>(operation: (free: () => void) => Promise<T>): Promise<T> | null;
};

export function computersQueue(): ComputersQueue {
  let turn: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  let settingUp = false;
  const queued = <T>(operation: (free: () => void) => Promise<T>, setup: boolean): Promise<T> => {
    // With nothing ahead of it, it starts now, as the press comes; else once the one before ends.
    const idle = waiting === 0;
    waiting += 1;
    if (setup) settingUp = true;
    let freed = false;
    const free = () => {
      if (freed) return;
      freed = true;
      waiting -= 1;
      if (setup) settingUp = false;
    };
    // The queue is free again before anyone hears how the operation went. What comes next still
    // runs after the rest of this one.
    const started = idle
      ? new Promise<T>((resolve) => resolve(operation(free)))
      : turn.then(() => operation(free));
    const done = started.finally(free);
    turn = done.catch(() => {});
    return done;
  };
  return {
    run: (operation) => (settingUp ? null : queued(operation, false)),
    setup: (operation) => (waiting > 0 ? null : queued(operation, true)),
  };
}
