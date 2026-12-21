// Bots on this Mac keep using it after a restart (#4123): once bots live on this Mac's own engine,
// Clawtrate adds itself to the login items, through macOS's own service, and opened at login it
// starts as it is after its last window closes (`menu-bar.ts`), with no window and no Dock icon.
// macOS's Login Items setting turns it off. Clawtrate adds itself once, and keeps that it did, so
// a person who removed it there keeps it removed.

import { existsSync, writeFileSync } from "node:fs";
import type { ClawtrateState } from "@clawtrate/core";
import { staysOnLastClose } from "./menu-bar.ts";

/** The login item as macOS keeps it, and the way to add it (`app.setLoginItemSettings`). */
export type LoginItems = {
  status(): "not-registered" | "enabled" | "requires-approval" | "not-found";
  register(): void;
};

/** Whether Clawtrate added itself once, kept in its data folder. */
export type AddedOnce = { added(): boolean; mark(): void };

/** Bots live on this Mac's own engine: it is the app's, it isn't another computer's, and it lists a bot. */
export function botsHere(state: Pick<ClawtrateState, "connection" | "bots" | "tasksByBot"> | null) {
  return state !== null && staysOnLastClose("darwin", state) && state.bots.length > 0;
}

/**
 * Adds Clawtrate at login once bots live here, on a person's own installed Mac app (`realMac`):
 * once only. A login item already there is only noted.
 */
export function keepOpenAtLogin(
  realMac: boolean,
  state: Pick<ClawtrateState, "connection" | "bots" | "tasksByBot"> | null,
  items: LoginItems,
  once: AddedOnce,
): "added" | "left" {
  if (!realMac || !botsHere(state) || once.added()) return "left";
  if (items.status() !== "enabled") items.register();
  once.mark();
  return "added";
}

/** A launch macOS made at login opens no window, on a person's own installed Mac app. */
export const opensWindow = (realMac: boolean, openedAtLogin: boolean): boolean =>
  !(realMac && openedAtLogin);

/** Kept as a file in the data folder, there once Clawtrate added itself. */
export function addedOnceFile(path: string): AddedOnce {
  return {
    added: () => existsSync(path),
    mark: () => {
      try {
        writeFileSync(path, "", { mode: 0o600 });
      } catch {
        // Not kept: the next start adds nothing while macOS lists it, and asks again only if not.
      }
    },
  };
}
