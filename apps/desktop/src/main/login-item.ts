// Bots on this Mac keep using it after a restart (#4123): once bots live on this Mac's own engine,
// Clawtrate adds itself to the login items, through macOS's own service, and opened at login it
// starts as it is after its last window closes (`menu-bar.ts`), with no window and no Dock icon.
// macOS's Login Items setting turns it off. Clawtrate adds itself once, and keeps that it did, so
// a person who removed it there keeps it removed.

import { existsSync, rmSync, writeFileSync } from "node:fs";
import type { ClawtrateState } from "@clawtrate/core";
import { staysOnLastClose } from "./menu-bar.ts";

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
  return state !== null && staysOnLastClose("darwin", state) && state.bots.length > 0;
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
): (state: Pick<ClawtrateState, "connection" | "bots" | "tasksByBot"> | null) => void {
  let tried = false;
  return (state) => {
    if (!tried && keepOpenAtLogin(realMac, state, items, once) !== "left") tried = true;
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
