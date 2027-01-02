// On macOS 26 the call that makes the menu bar icon sometimes never returns (#9494). The main
// thread stands in it, so nothing in the app answers any more, and nothing wakes it. The icon is
// made a moment after the start, when that was not seen. A thread beside it (icon-watch-thread.ts)
// still ends a start that stands and has the app opened again, once, with no icon.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { DesktopEngine } from "../engine/process.ts";
import { pausedAndRead } from "./menu-bar.ts";

/** How often a start may be ended for its icon: a start that stands again sooner is left as it is. */
export const REOPEN_ICON_MS = 10 * 60_000;

/** How long after the start the icon is made, where it can stand still. */
export const ICON_LATER_MS = 1_500;

/** The longest new runs are held for the icon (`holdForIcon`). */
export const HOLD_ICON_MS = 5_000;

/** What the thread needs to end this start and open the app again. */
export interface IconWatch {
  /** The running bundle. */
  app: string;
  /** Kept in the data folder for the next start (`afterIconStood`). */
  mark: string;
  /** With no window, as at login or after an update, or one put away: it comes back with none. */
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
 * Holds new runs from the start until its icon is made, and says then whether the start may be ended
 * for it: no bot was at work, by what the engine said (`read`) once none could start any more. They
 * start again in the turn after that answer, which makes the icon, whatever became of it. Only a
 * start that stands still never gets there. They are let go sooner when a bot is at work already or
 * the engine doesn't say, and after `most` at the latest: such a start isn't ended. While something
 * else holds them or ends the app (`held`), they are left to that. `stands`: this still holds them,
 * and lets them go itself, so that the end of another pause leaves them.
 */
export function holdForIcon(
  engine: Pick<DesktopEngine, "pauseRuns"> | null,
  read: () => Promise<boolean>,
  working: () => boolean,
  held: () => boolean,
  most = HOLD_ICON_MS,
): (() => Promise<boolean>) & { stands: () => boolean } {
  let over = held();
  const stands = () => !over;
  if (over) return Object.assign(async () => false, { stands });
  const letGo = () => {
    if (over) return;
    over = true;
    clearTimeout(limit);
    if (!held()) void engine?.pauseRuns(false);
  };
  const late = Promise.withResolvers<boolean>();
  const limit = setTimeout(() => {
    letGo();
    late.resolve(false);
  }, most);
  const none = pausedAndRead(async () => engine?.pauseRuns(true, true), read, 0)
    .catch(() => false)
    .then((said) => {
      if (said && !working()) return true;
      letGo();
      return false;
    });
  const mayEnd = async () => {
    const may = (await Promise.race([none, late.promise])) && !over && !working() && !held();
    setImmediate(letGo);
    return may;
  };
  return Object.assign(mayEnd, { stands });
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
