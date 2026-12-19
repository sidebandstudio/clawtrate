// A stand-in for the desktop host's notifications in the fixture mode (docs/design/notifications.md):
// no system notification is ever shown. `notify=` in the address chooses it: `on` (the system shows
// them), `off` (notifications turned off on this Mac), `system-off` (the system has them off for
// Clawtrate), `bot-off` (Otto's switch is off), `quiet` (quiet hours on, 22:00 to 08:00),
// `task-on` or `task-off` (the open task, Heat pump, has its own setting on the fixture's gateway),
// `full` (as many tasks have their own setting as the host keeps, none of them the open one) or
// `failing` (every change fails, as a write the host couldn't make). Without it the fixture has
// none, as the web preview, and a bot's settings show no row.

import {
  MAX_TASK_NOTIFY_CHOICES,
  QUIET_HOURS_DEFAULT,
  type DesktopNotifications,
  type NoticeTarget,
  type NotificationsSnapshot,
  type TaskNotifyChoice,
} from "@clawtrate/core";

const PARAMS = [
  "on",
  "off",
  "system-off",
  "bot-off",
  "quiet",
  "task-on",
  "task-off",
  "full",
  "failing",
];

export type FixtureNotifications = DesktopNotifications & {
  /** As if the person chose a notification for `target`. */
  choose(target: NoticeTarget): void;
  /** The bot the interface last said is on screen. */
  shownBot: string | null;
  /** The task the interface last said it has a call on. */
  callingTask: string | null;
};

export function fixtureNotifications(
  param: string | null,
  /** The open task, on the fixture's gateway, for `task-on` and `task-off`. */
  openTask: () => Omit<TaskNotifyChoice, "on"> | null = () => null,
): FixtureNotifications | undefined {
  if (param === null || !PARAMS.includes(param)) return undefined;
  const own = param === "task-on" || param === "task-off" ? openTask() : null;
  let snapshot: NotificationsSnapshot = {
    enabled: param !== "off",
    off: param === "bot-off" ? ["otto"] : [],
    system: param === "system-off" ? "off" : "on",
    platform: "darwin",
    quiet: { ...QUIET_HOURS_DEFAULT, on: param === "quiet" },
    tasks: own
      ? [{ ...own, on: param === "task-on" }]
      : param === "full"
        ? Array.from({ length: MAX_TASK_NOTIFY_CHOICES }, (_, n) => ({
            gatewayId: "fixture",
            taskKey: `agent:otto:kept-${n}`,
            sessionId: `kept-${n}`,
            on: false,
          }))
        : [],
  };
  const failing = param === "failing";
  const take = (next: NotificationsSnapshot) => {
    if (failing) throw new Error("not kept");
    snapshot = next;
    for (const listener of listeners) listener(snapshot);
    return snapshot;
  };
  const listeners = new Set<(snapshot: NotificationsSnapshot) => void>();
  const openers = new Set<(target: NoticeTarget) => void>();
  const stand: FixtureNotifications = {
    shownBot: null,
    callingTask: null,
    get: async () => snapshot,
    async setEnabled(on) {
      return take({ ...snapshot, enabled: on });
    },
    async setBot(botId, on) {
      const off = snapshot.off.filter((each) => each !== botId);
      return take({ ...snapshot, off: on ? off : [...off, botId] });
    },
    async setQuiet(quiet) {
      return take({ ...snapshot, quiet });
    },
    async setTask(task, choice) {
      const others = snapshot.tasks.filter(
        (each) =>
          each.gatewayId !== task.gatewayId ||
          each.taskKey !== task.taskKey ||
          each.sessionId !== task.sessionId,
      );
      return take({
        ...snapshot,
        tasks: choice === "bot" ? others : [...others, { ...task, on: choice === "on" }],
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    showing(botId) {
      stand.shownBot = botId;
    },
    calling(taskKey) {
      stand.callingTask = taskKey;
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
