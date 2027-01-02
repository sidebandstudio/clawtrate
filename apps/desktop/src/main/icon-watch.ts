// On macOS 26 the call that makes the menu bar icon sometimes never returns (#9494). The main
// thread stands in it, so the app has no window and no Quit, and nothing wakes it. A thread beside
// it (icon-watch-thread.ts) ends such a start and has the app opened again, once, with no icon.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { DesktopEngine } from "../engine/process.ts";
import { pausedAndRead } from "./menu-bar.ts";

/** How often a start may be ended for its icon: a start that stands again sooner is left as it is. */
export const REOPEN_ICON_MS = 10 * 60_000;

/** What the thread needs to end this start and open the app again. */
export interface IconWatch {
  /** The running bundle. */
  app: string;
  /** Kept in the data folder for the next start (`afterIconStood`). */
  mark: string;
  /** Opened with no window, at login or after an update: it comes back with none. */
  closed: boolean;
  /** The length of each of the thread's waits, and what opens the app; for tests. */
  step?: number;
  open?: string;
}

/** Whether macOS makes the menu bar icon the way that can stand still. */
export const iconCanStand = (platform: string, system: string): boolean =>
  platform === "darwin" && Number.parseInt(system, 10) >= 26;

/**
 * What an earlier start left here. `reopened`: this is the start the thread opened, which makes no
 * icon, and comes back as the one before it was (`closed`). `watch`: this start may be ended too.
 */
export function afterIconStood(
  mark: string,
  now = Date.now(),
): { reopened: boolean; closed: boolean; watch: boolean } {
  let kept: string[] = [];
  try {
    kept = readFileSync(mark, "utf8").split(" ");
  } catch {
    // None yet.
  }
  const at = Number(kept[1]);
  if (!(now >= at && now - at < REOPEN_ICON_MS))
    return { reopened: false, closed: false, watch: true };
  const reopened = kept[0] === "stood";
  try {
    if (reopened) writeFileSync(mark, `reopened ${at}`, { mode: 0o600 });
  } catch {
    // The next start makes no icon either.
  }
  return { reopened, closed: reopened && kept[2] === "closed", watch: false };
}

/**
 * Whether this start may be ended for its icon: no bot is at work, by what the engine says (`read`)
 * once none can start any more. They start again in the turn after the one this answers in, which
 * makes the icon, whatever became of it. Only a start that stands still never gets there. While
 * something else holds them or ends the app (`held`), they are left to that.
 */
export async function holdForIcon(
  engine: Pick<DesktopEngine, "pauseRuns"> | null,
  read: () => Promise<boolean>,
  working: () => boolean,
  held: () => boolean,
): Promise<boolean> {
  if (held()) return false;
  try {
    return (
      (await pausedAndRead(async () => engine?.pauseRuns(true, true), read, 0)) &&
      !working() &&
      !held()
    );
  } finally {
    setImmediate(() => {
      if (!held()) void engine?.pauseRuns(false);
    });
  }
}

/** Calls `make`, which makes the icon, with the thread beside it when `watch` is given. */
export function makeIcon(
  make: () => void,
  watch: IconWatch | null,
  thread = join(import.meta.dirname, "icon-watch-thread.js"),
): void {
  if (!watch) return make();
  const made = new Int32Array(new SharedArrayBuffer(4));
  try {
    new Worker(thread, { workerData: { ...watch, made } }).on("error", () => {}).unref();
  } catch {
    // Not watched, as before.
  }
  try {
    make();
  } finally {
    // 0 until one of the two threads settles it: 1, the app goes on, or 2, the thread ends it. Then
    // nothing goes on here either, as a bot could start, unless the thread gives that up with a 1.
    if (Atomics.compareExchange(made, 0, 0, 1) === 2) Atomics.wait(made, 0, 2);
    Atomics.notify(made, 0);
  }
}
