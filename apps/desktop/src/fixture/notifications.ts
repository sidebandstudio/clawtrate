// A stand-in for the desktop host's notifications in the fixture mode (docs/design/notifications.md):
// no system notification is ever shown. `notify=` in the address chooses it: `on` (the system shows
// them), `system-off` (the system has them off for Clawtrate) or `bot-off` (Otto's switch is off).
// Without it the fixture has none, as the web preview, and a bot's settings show no row.

import type { DesktopNotifications, NoticeTarget, NotificationsSnapshot } from "@clawtrate/core";

export type FixtureNotifications = DesktopNotifications & {
  /** As if the person chose a notification for `target`. */
  choose(target: NoticeTarget): void;
  /** The bot the interface last said is on screen. */
  shownBot: string | null;
};

export function fixtureNotifications(param: string | null): FixtureNotifications | undefined {
  if (param !== "on" && param !== "system-off" && param !== "bot-off") return undefined;
  let snapshot: NotificationsSnapshot = {
    off: param === "bot-off" ? ["otto"] : [],
    system: param === "system-off" ? "off" : "on",
    platform: "darwin",
  };
  const listeners = new Set<(snapshot: NotificationsSnapshot) => void>();
  const openers = new Set<(target: NoticeTarget) => void>();
  const stand: FixtureNotifications = {
    shownBot: null,
    get: async () => snapshot,
    async setBot(botId, on) {
      const off = snapshot.off.filter((each) => each !== botId);
      snapshot = { ...snapshot, off: on ? off : [...off, botId] };
      for (const listener of listeners) listener(snapshot);
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    showing(botId) {
      stand.shownBot = botId;
    },
    onOpen(listener) {
      openers.add(listener);
      return () => openers.delete(listener);
    },
    choose(target) {
      for (const opener of openers) opener(target);
    },
  };
  return stand;
}
