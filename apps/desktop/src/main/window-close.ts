// What closing the window does on Windows (#5498): it is put away, and Clawtrate keeps running in the
// notification area, unless the person turned that off in Settings. Kept in the app's data folder
// with whether Clawtrate has said once, after a close, that it still runs.

import { readFileSync, writeFileSync } from "node:fs";

/** The one line Clawtrate says, the first time the window is put away, under its own name. */
export const STILL_RUNNING = "Still running in the notification area, by the clock.";

export type WindowClose = {
  /** Whether closing the window keeps Clawtrate running: on until the person turns it off. */
  keepsRunning(): boolean;
  /** Keeps the choice. False when it couldn't be written: the choice is then as it was. */
  setKeepsRunning(on: boolean): boolean;
  /** Whether Clawtrate has said that it still runs after a close. */
  told(): boolean;
  /** It has said so: never again, also when this can't be written. */
  markTold(): void;
};

type Kept = { keepRunning: boolean; told: boolean };

/** The two in the file at `path`. A file that is missing or can't be read keeps the defaults. */
export function windowCloseFile(path: string): WindowClose {
  let kept: Kept = { keepRunning: true, told: false };
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    kept = { keepRunning: raw.keepRunning !== false, told: raw.told === true };
  } catch {
    // The defaults.
  }
  const write = (next: Kept) => {
    try {
      writeFileSync(path, JSON.stringify(next), { mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  };
  return {
    keepsRunning: () => kept.keepRunning,
    setKeepsRunning(on) {
      if (!write({ ...kept, keepRunning: on })) return false;
      kept = { ...kept, keepRunning: on };
      return true;
    },
    told: () => kept.told,
    markTold() {
      kept = { ...kept, told: true };
      write(kept);
    },
  };
}
