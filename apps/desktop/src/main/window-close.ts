// What closing the window does on Windows (#5498): it is put away, and Clawtrate keeps running in the
// notification area, unless the person turned that off in Settings. Kept in the app's data folder
// with whether Clawtrate has said once, after a close, that it still runs.

import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

/** The one line Clawtrate says, the first time the window is put away, under its own name. */
export const STILL_RUNNING =
  "Clawtrate is still running. To quit, use Exit on its icon in the notification area.";

export type WindowClose = {
  /** Whether closing the window keeps Clawtrate running: on until the person turns it off. */
  keepsRunning(): boolean;
  /** The same as far as it is known: null when the choice is there and can't be read. */
  choice(): boolean | null;
  /** Keeps the choice. False when it couldn't be written: the choice is then as it was. */
  setKeepsRunning(on: boolean): boolean;
  /** Whether Clawtrate has said that it still runs after a close. */
  told(): boolean;
  /** Windows showed it: never again, also when this can't be written. */
  markTold(): void;
};

type Kept = { keepRunning: boolean | null; told: boolean };

/** The two in the file at `path`. A file that is missing or can't be read keeps the defaults. */
export function windowCloseFile(path: string): WindowClose {
  let kept: Kept = { keepRunning: true, told: false };
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const keepRunning = typeof raw.keepRunning === "boolean" ? raw.keepRunning : null;
    kept = { keepRunning, told: raw.told === true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") kept = { ...kept, keepRunning: null };
  }
  // Whole or not at all: a crash while writing leaves the file before it.
  const write = (next: Kept) => {
    const writing = `${path}.writing`;
    try {
      writeFileSync(writing, JSON.stringify(next), { mode: 0o600 });
      renameSync(writing, path);
      return true;
    } catch {
      rmSync(writing, { force: true });
      return false;
    }
  };
  return {
    keepsRunning: () => kept.keepRunning !== false,
    choice: () => kept.keepRunning,
    setKeepsRunning(on) {
      if (!write({ ...kept, keepRunning: on })) return false;
      kept = { ...kept, keepRunning: on };
      return true;
    },
    told: () => kept.told,
    markTold() {
      kept = { ...kept, told: true };
      // A choice that can't be read is left there: it may be read at the next start.
      if (kept.keepRunning !== null) write(kept);
    },
  };
}
