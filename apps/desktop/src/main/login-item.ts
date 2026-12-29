// Bots on this Mac keep using it after a restart (#4123): once bots live on this Mac's own engine,
// Clawtrate adds itself to the login items, through macOS's own service, and opened at login it
// starts in the menu bar alone (`menu-bar.ts`), with no window and no Dock icon until one opens.
// macOS's Login Items setting turns it off. Clawtrate adds itself once, and keeps that it did, so
// a person who removed it there keeps it removed.

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClawtrateState } from "@clawtrate/core";
import { worksWithoutWindow } from "./menu-bar.ts";

/** The login item as macOS keeps it, and the way to add it (`app.setLoginItemSettings`). */
export type LoginItems = {
  status(): "not-registered" | "enabled" | "requires-approval" | "not-found";
  register(): void;
};

/** Whether Clawtrate added itself once, kept in its data folder: `mark` says whether it was kept. */
export type AddedOnce = { added(): boolean; mark(): boolean; unmark(): void };

/** What macOS counts as added: on, or waiting for the person's approval in System Settings. */
const isAdded = (status: ReturnType<LoginItems["status"]>): boolean =>
  status === "enabled" || status === "requires-approval";

/** Bots live on this Mac's own engine: it is the app's, it isn't another computer's, and it lists a bot. */
export function botsHere(state: Pick<ClawtrateState, "connection" | "bots" | "tasksByBot"> | null) {
  return state !== null && worksWithoutWindow("darwin", state) && state.bots.length > 0;
}

/**
 * Adds Clawtrate at login once bots live here, on a person's own installed Mac app (`realMac`):
 * once only. A login item already there is only noted. The mark is kept first, so Clawtrate never
 * adds an item it couldn't remember adding, and taken back when macOS doesn't take the item, so a
 * later start tries again.
 */
export function keepOpenAtLogin(
  realMac: boolean,
  state: Pick<ClawtrateState, "connection" | "bots" | "tasksByBot"> | null,
  items: LoginItems,
  once: AddedOnce,
): "added" | "failed" | "left" {
  if (!realMac || !botsHere(state) || once.added()) return "left";
  if (!once.mark()) return "failed";
  // Nothing to add, so nothing is read again: a removal from now on is the person's, and stays.
  if (isAdded(items.status())) return "added";
  items.register();
  if (isAdded(items.status())) return "added";
  once.unmark();
  return "failed";
}

/**
 * `keepOpenAtLogin` as the app runs it, on every change of this Mac's engine: tried once a run, so a
 * registration macOS doesn't take waits for the next start.
 */
export function loginItemKeeper(
  realMac: boolean,
  items: LoginItems,
  once: AddedOnce,
  // An existing engine with neither mark may predate the engine's copy. Wait for a window.
  ask?: () => Promise<boolean> | null,
): (state: Pick<ClawtrateState, "connection" | "bots" | "tasksByBot"> | null) => void {
  let tried = false;
  let latest: Parameters<typeof keepOpenAtLogin>[1] = null;
  return (state) => {
    latest = state;
    if (tried || !realMac || !botsHere(state)) return;
    if (once.added()) {
      tried = true;
      return;
    }
    if (!ask) {
      tried = true;
      keepOpenAtLogin(realMac, state, items, once);
      return;
    }
    if (isAdded(items.status())) {
      tried = true;
      once.mark();
      return;
    }
    const answer = ask();
    if (answer === null) return;
    tried = true;
    void answer
      .then((yes) => {
        if (yes) keepOpenAtLogin(realMac, latest, items, once);
        else once.mark();
      })
      .catch(() => {});
  };
}

/** Either folder can be restored alone. Backfill the other copy when one mark survives. */
export function loginItemHistory(userDir: string, home: string): AddedOnce {
  const app = addedOnceFile(join(userDir, "login-item-added"));
  const engine = addedOnceFile(join(home, "login-item-added"));
  return {
    added() {
      const here = app.added();
      const there = engine.added();
      if (here && !there) engine.mark();
      if (there && !here) app.mark();
      return here || there;
    },
    mark() {
      if (!app.mark()) return false;
      if (engine.mark()) return true;
      app.unmark();
      return false;
    },
    unmark() {
      app.unmark();
      engine.unmark();
    },
  };
}

/** A launch macOS made at login opens no window, on a person's own installed Mac app. */
export const opensWindow = (realMac: boolean, openedAtLogin: boolean): boolean =>
  !(realMac && openedAtLogin);

/**
 * What a launch at login does once Clawtrate has started: the window, when the person opened
 * Clawtrate meanwhile (`openAsked`); the menu bar, when bots keep it here (`stays`); else it goes.
 */
export const afterLoginStart = (
  openAsked: boolean,
  stays: boolean,
): "window" | "menu bar" | "quit" => (openAsked ? "window" : stays ? "menu bar" : "quit");

/** How long after a quit for an update the launch macOS makes of the new version may come. */
export const UPDATE_RELAUNCH_MS = 10 * 60_000;

/**
 * A quit for an update with no window open (#4317): the time, and `dock` when the app had its Dock
 * icon, kept as a file in the data folder, so the new version comes back as the app was. Not kept,
 * it opens its window. The versions before #5137 kept the time alone, with a window open too.
 */
export function closedForUpdate(path: string, dock: boolean, now = Date.now()): void {
  try {
    writeFileSync(path, `closed ${now}${dock ? " dock" : ""}`, { mode: 0o600 });
  } catch {
    // The new version opens its window, as after Restart to Update.
  }
}

/**
 * Whether this launch is the one that follows `closedForUpdate`: read once, and only within
 * `UPDATE_RELAUNCH_MS` of that quit, so a launch of the person's own later still opens the window.
 * Null when it isn't; else where the app was: in the Dock too, or in the menu bar alone.
 */
export function cameBackClosed(path: string, now = Date.now()): "dock" | "menu bar" | null {
  let kept: string[];
  try {
    kept = readFileSync(path, "utf8").split(" ");
    rmSync(path, { force: true });
  } catch {
    return null;
  }
  const at = Number(kept[1]);
  if (kept[0] !== "closed" || !(now >= at && now - at < UPDATE_RELAUNCH_MS)) return null;
  return kept[2] === "dock" ? "dock" : "menu bar";
}

/** Kept as a file in the data folder, there once Clawtrate added itself. */
export function addedOnceFile(path: string): AddedOnce {
  return {
    added: () => existsSync(path),
    mark: () => {
      try {
        writeFileSync(path, "", { mode: 0o600 });
        return true;
      } catch {
        return false;
      }
    },
    unmark: () => {
      try {
        rmSync(path, { force: true });
      } catch {
        // Kept: the next start reads it as added and adds nothing, which never re-adds a removal.
      }
    },
  };
}
