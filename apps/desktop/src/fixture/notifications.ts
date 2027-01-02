// A stand-in for the desktop host's notifications in the fixture mode (docs/design/notifications.md):
// no system notification is ever shown. `notify=` in the address chooses it: `on` (the system shows
// them), `off` (notifications turned off on this Mac), `system-off` (the system has them off for
// Clawtrate), `windows-failed` (Windows couldn't show one notification), `linux` (a Linux computer
// that shows them), `linux-failed` (Linux couldn't show one), `linux-unsupported` (Linux without
// libnotify, which shows none),
// `bot-off` (Otto's switch is off), `quiet` (quiet hours on, 22:00 to 08:00),
// `task-on` or `task-off` (the open task, Heat pump, has its own setting on the fixture's gateway),
// `paused` (off for a while: Juniper and the open task until tomorrow morning; Pip is off until turned on),
// `full` (as many tasks have their own setting as the host keeps, none of them the open one) or
// `failing` (every change fails, as a write the host couldn't make; `failing-off` with Otto's switch
// off). Without it the fixture has
// none, as the web preview, and a bot's settings show no row.

import {
  MAX_TASK_NOTIFY_CHOICES,
  offUntil,
  QUIET_HOURS_DEFAULT,
  type DesktopNotifications,
  type NoticeTarget,
  type NotificationsSnapshot,
  type NotifyTask,
  type TaskNotifyChoice,
} from "@clawtrate/core";

const PARAMS = [
  "on",
  "off",
  "system-off",
  "windows-failed",
  "linux",
  "linux-failed",
  "linux-unsupported",
  "bot-off",
  "quiet",
  "task-on",
  "task-off",
  "full",
  "failing",
  "failing-off",
  "paused",
];

/** What the system said, where `notify=` names it; otherwise it shows them. */
const SYSTEM_SAID: Partial<Record<string, NotificationsSnapshot["system"]>> = {
  "system-off": "off",
  "windows-failed": "failed",
  "linux-failed": "failed",
  "linux-unsupported": "unsupported",
};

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
  const paused = param === "paused" ? openTask() : null;
  const morning = offUntil("morning", new Date(), QUIET_HOURS_DEFAULT);
  const windowsFailed = param === "windows-failed";
  let snapshot: NotificationsSnapshot = {
    enabled: param !== "off",
    off:
      param === "bot-off" || param === "failing-off" ? ["otto"] : param === "paused" ? ["pip"] : [],
    system: SYSTEM_SAID[param] ?? "on",
    platform: windowsFailed ? "win32" : param.startsWith("linux") ? "linux" : "darwin",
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
    ...(param === "paused" && {
      forAWhile: {
        device: null,
        bots: [{ id: "clawtrate-main-bot", until: morning }],
        tasks: paused ? [{ ...paused, until: morning }] : [],
      },
    }),
  };
  const failing = param === "failing" || param === "failing-off";
  const take = (next: NotificationsSnapshot) => {
    if (failing) throw new Error("not kept");
    snapshot = next;
    for (const listener of listeners) listener(snapshot);
    return snapshot;
  };
  const forAWhile = () => snapshot.forAWhile ?? { device: null, bots: [], tasks: [] };
  const notThe = (task: NotifyTask) => (each: NotifyTask) =>
    each.gatewayId !== task.gatewayId ||
    each.taskKey !== task.taskKey ||
    each.sessionId !== task.sessionId;
  const listeners = new Set<(snapshot: NotificationsSnapshot) => void>();
  const openers = new Set<(target: NoticeTarget) => void>();
  const stand: FixtureNotifications = {
    openSystem: async () => false,
    shownBot: null,
    callingTask: null,
    get: async () => snapshot,
    async setEnabled(on) {
      return take({ ...snapshot, enabled: on, forAWhile: { ...forAWhile(), device: null } });
    },
    async setBot(botId, on) {
      const off = snapshot.off.filter((each) => each !== botId);
      const bots = forAWhile().bots.filter((each) => each.id !== botId);
      return take({
        ...snapshot,
        off: on ? off : [...off, botId],
        forAWhile: { ...forAWhile(), bots },
      });
    },
    async setQuiet(quiet) {
      return take({ ...snapshot, quiet });
    },
    async setTask(task, choice) {
      const others = snapshot.tasks.filter(notThe(task));
      return take({
        ...snapshot,
        tasks: choice === "bot" ? others : [...others, { ...task, on: choice === "on" }],
        forAWhile: { ...forAWhile(), tasks: forAWhile().tasks.filter(notThe(task)) },
      });
    },
    async setOffFor(what, offFor) {
      const until = offUntil(offFor, new Date(), snapshot.quiet);
      const now = forAWhile();
      if (what === "device")
        return take({ ...snapshot, enabled: true, forAWhile: { ...now, device: until } });
      if ("botId" in what) {
        const bots = now.bots.filter((each) => each.id !== what.botId);
        return take({
          ...snapshot,
          off: snapshot.off.filter((each) => each !== what.botId),
          forAWhile: { ...now, bots: [...bots, { id: what.botId, until }] },
        });
      }
      const others = now.tasks.filter(notThe(what.task));
      return take({
        ...snapshot,
        tasks: snapshot.tasks.filter((each) => each.on || notThe(what.task)(each)),
        forAWhile: { ...now, tasks: [...others, { ...what.task, until }] },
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
