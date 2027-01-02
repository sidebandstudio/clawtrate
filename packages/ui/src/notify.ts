// The interface's side of system notifications (docs/design/notifications.md): the host's
// switches and the system's answer, the "i" words of a bot's Notifications row, and what a chosen
// notification opens.

import {
  endWords,
  MAX_NOTIFY_GATEWAY_ID_CHARS,
  MAX_NOTIFY_TASK_ID_CHARS,
  MAX_TASK_NOTIFY_CHOICES,
  type ClawtrateState,
  type ClockStyle,
  type ClockTime,
  type ConnectionState,
  type DesktopNotifications,
  type NoticeTarget,
  type NotificationsSnapshot,
  type NotifyTask,
  type OffFor,
  type ReadStamp,
  type Task,
  type TaskNotify,
} from "@clawtrate/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useBridge } from "./bridge.tsx";
import { liveRead } from "./TaskModel.tsx";

/** The host's switches and the system's answer, once read; null before, and where there are none. */
export function useNotificationsSnapshot(
  host: DesktopNotifications | undefined,
): NotificationsSnapshot | null {
  const [snapshot, setSnapshot] = useState<NotificationsSnapshot | null>(null);
  useEffect(() => {
    if (!host) return;
    let revision = 0;
    let warning = false;
    const show = (next: NotificationsSnapshot) => {
      revision++;
      warning = next.system === "off" || next.system === "failed";
      setSnapshot(next);
    };
    const read = () => {
      const mine = ++revision;
      void host.get().then(
        (next) => {
          if (mine === revision) show(next);
        },
        () => {},
      );
    };
    const returned = () => {
      if (warning) read();
    };
    const stop = host.subscribe(show);
    read();
    if (typeof window !== "undefined") window.addEventListener("focus", returned);
    return () => {
      revision++;
      if (typeof window !== "undefined") window.removeEventListener("focus", returned);
      stop();
    };
  }, [host]);
  return host ? snapshot : null;
}

/** This computer, as the notifications rows name it: on Linux, as Settings › Computers does. */
const DEVICE_NAME: Record<NotificationsSnapshot["platform"], string> = {
  darwin: "this Mac",
  linux: "this computer",
  win32: "this PC",
  other: "this computer",
};

/** This computer as a heading over its notifications: "This Mac". */
export function notificationsDeviceHeading(platform: NotificationsSnapshot["platform"]): string {
  const name = DEVICE_NAME[platform];
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** The label of the device-wide notifications switch in Settings › Notifications. */
export function notificationsDeviceLabel(platform: NotificationsSnapshot["platform"]): string {
  return `Notifications on ${DEVICE_NAME[platform]}`;
}

/** That label on every kind of device, each once: Settings' search finds the switch by each. */
export const NOTIFICATIONS_DEVICE_LABELS = [...new Set(Object.values(DEVICE_NAME))].map(
  (name) => `Notifications on ${name}`,
);

/** The announcement when the device-wide switch changes. */
export function notificationsDeviceAnnouncement(
  platform: NotificationsSnapshot["platform"],
  on: boolean,
): string {
  return on
    ? `Notifications on for ${DEVICE_NAME[platform]}`
    : `Notifications off on ${DEVICE_NAME[platform]}`;
}

/** Whether notifications are off on this device as a whole, for a while or until turned on. */
export const deviceNotifyOff = (snapshot: NotificationsSnapshot): boolean =>
  !snapshot.enabled || (snapshot.forAWhile?.device ?? null) !== null;

/** Until when a bot's are off for a while, or null. */
export const botOffUntil = (snapshot: NotificationsSnapshot, botId: string): number | null =>
  snapshot.forAWhile?.bots.find((each) => each.id === botId)?.until ?? null;

/** Whether a bot's own switch is off, for a while or until turned on. */
export const botNotifyOff = (snapshot: NotificationsSnapshot, botId: string): boolean =>
  snapshot.off.includes(botId) || botOffUntil(snapshot, botId) !== null;

/** Until when a task's own are off for a while, or null; the task by its `taskIdentity`. */
export const taskOffUntil = (snapshot: NotificationsSnapshot, task: string): number | null =>
  snapshot.forAWhile?.tasks.find((each) => taskIdentity(each) === task)?.until ?? null;

/** What a screen reader hears of one turned off for a while: `whose` is "for Otto" or "on this Mac". */
export const offUntilAnnouncement = (
  whose: string,
  until: number,
  clock: ClockStyle | undefined,
): string => `Notifications off ${whose} until ${endWords(until, new Date(), clock)}`;

/** "on this Mac", for the announcement above. */
export const onDevice = (platform: NotificationsSnapshot["platform"]): string =>
  `on ${DEVICE_NAME[platform]}`;

/** The grey line shown on quiet hours, bot switches and task choices while the device switch is off. */
export function notificationsOffLine(platform: NotificationsSnapshot["platform"]): string {
  return `Notifications are off on ${DEVICE_NAME[platform]}.`;
}

/** Whether the system's answer marks the switch: it has notifications off, failed or has none. */
export const systemWarns = (system: NotificationsSnapshot["system"]): boolean =>
  system === "off" || system === "failed" || system === "unsupported";

/** What the "i" beside a bot's Notifications switch says; beside quiet hours or the device switch, `kept` is theirs. */
export function notificationsNote(
  snapshot: Pick<NotificationsSnapshot, "system" | "platform"> & { enabled?: boolean },
  kept = "Kept on this device.",
) {
  if (snapshot.enabled === false) return kept;
  const warning = systemNotificationWarning(snapshot);
  return warning ? `${warning} ${kept}` : kept;
}

/**
 * What the system said of Clawtrate's notifications, in words, for Settings and a bot's row; null
 * while it shows them or hasn't said. On Linux there is no system page to open, so the words say
 * where to look.
 */
export function systemNotificationWarning({
  system,
  platform,
}: Pick<NotificationsSnapshot, "system" | "platform">): string | null {
  if (platform === "linux")
    switch (system) {
      case "off":
        return "Your system has notifications off for Clawtrate. Turn them on in Settings › Notifications.";
      case "failed":
        return "Your system couldn't show the last notification. If none show, check that a notification service is running.";
      // Only Linux says this: Electron can't load libnotify.
      case "unsupported":
        return "Your system can't show notifications from Clawtrate. Install libnotify to get them.";
      default:
        return null;
    }
  if (system === "failed") return "Windows couldn't show the last notification.";
  if (system !== "off") return null;
  const name = platform === "darwin" ? "macOS" : platform === "win32" ? "Windows" : "Your system";
  return `${name} has notifications off for Clawtrate.`;
}

/** The grey line under "Notifications on this Mac". */
export const DEVICE_NOTIFY_LINE = "Get an alert when a bot needs you or finishes.";

/** What the "i" beside "Notifications on this Mac" says. */
export const DEVICE_NOTIFY_NOTE =
  "Turns off system notifications here without changing your bots, tasks or quiet hours. Unread marks stay. Kept on this device.";

/** What the "i" beside quiet hours says. */
export const QUIET_HOURS_NOTE =
  "No notifications from the start to the end time, by this device's clock. When they end, you get one for what still waits for you and what your routines did. Kept on this device.";

/** What the "i" beside a task's own Notifications says. */
export const TASK_NOTIFY_NOTE = "For this task only. Quiet hours still apply. Kept on this device.";

/** A notification setting the host didn't keep. */
export const NOT_KEPT = "Couldn't keep this on this device.";

/** Show only the bot limit from a host error, which may also contain file or IPC details. */
export function botRefusal(failure: unknown, name?: string): string {
  const limit = "Too many bots have notifications off on this device.";
  const text = failure instanceof Error ? failure.message : String(failure);
  const full = text.endsWith(limit);
  if (name === undefined) return full ? limit : NOT_KEPT;
  return `Couldn't keep this for ${name}.${full ? ` ${limit}` : ""}`;
}

const notificationHome = ({ botHomeId, connection }: ClawtrateState) =>
  botHomeId ?? connection.gatewayId;

/** The same bot id can be listed on more than one computer. */
export const botNotificationKey = (state: ClawtrateState, botId: string): string =>
  JSON.stringify([notificationHome(state), botId]);

// Settings can open over a bot's own settings. A retry in either retires the other's earlier save.
const botSaveStarts = new WeakMap<DesktopNotifications, Set<(id: string) => void>>();

// A choice kept from the sidebar, which has no line for a refusal where the setting itself is shown.
const keptListeners = new WeakMap<DesktopNotifications, Set<(id: string) => void>>();

/** Tells each `listenChoiceKept` of `id`, a `botNotificationKey` or a `taskIdentity`. */
export function tellChoiceKept(host: DesktopNotifications, id: string): void {
  for (const listener of keptListeners.get(host) ?? []) listener(id);
}

/** Each choice the sidebar had kept, until the returned stop: an earlier refusal of it is over. */
export function listenChoiceKept(
  host: DesktopNotifications,
  listener: (id: string) => void,
): () => void {
  const listeners = keptListeners.get(host) ?? new Set<(id: string) => void>();
  keptListeners.set(host, listeners);
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The switch and "Off for a while" change the same setting. Only its latest save speaks. */
export function useBotNotificationSaves(
  host: DesktopNotifications | undefined,
  refused: (id: string) => void,
) {
  const bridge = useBridge();
  const pending = useRef(new Map<string, Promise<NotificationsSnapshot>>());
  const [errors, setErrors] = useState(new Map<string, string>());
  useLayoutEffect(() => {
    if (!host) return;
    const listeners = botSaveStarts.get(host) ?? new Set<(id: string) => void>();
    botSaveStarts.set(host, listeners);
    const requests = pending.current;
    const forget = (id: string) =>
      setErrors((was) => {
        if (!was.has(id)) return was;
        const next = new Map(was);
        next.delete(id);
        return next;
      });
    const clear = (id: string) => {
      requests.delete(id);
      forget(id);
    };
    listeners.add(clear);
    const stop = listenChoiceKept(host, forget);
    return () => {
      stop();
      listeners.delete(clear);
      requests.clear();
    };
  }, [host]);
  const save = async (id: string, request: Promise<NotificationsSnapshot>, name?: string) => {
    const from = bridge.getState();
    if (host) for (const clear of botSaveStarts.get(host) ?? []) clear(id);
    pending.current.set(id, request);
    try {
      const kept = await request;
      const here = bridge.getState();
      return pending.current.get(id) === request &&
        notificationHome(from) === notificationHome(here) &&
        from.connection.target === here.connection.target
        ? kept
        : null;
    } catch (failure) {
      if (pending.current.get(id) === request) {
        refused(id);
        setErrors((was) => new Map(was).set(id, botRefusal(failure, name)));
      }
      return null;
    } finally {
      if (pending.current.get(id) === request) pending.current.delete(id);
    }
  };
  return { errors, save };
}

/** A task's own setting refused at the bound. */
export const TASK_CHOICES_FULL = `Only ${MAX_TASK_NOTIFY_CHOICES} tasks can have their own notification setting on this device.`;

/** A time as a time field shows it: "08:00". */
export function clockText(time: ClockTime): string {
  return `${String(time.hour).padStart(2, "0")}:${String(time.minute).padStart(2, "0")}`;
}

/** A time field's value as a time, or null while it isn't a whole one. */
export function parseClockText(text: string): ClockTime | null {
  const match = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(text);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}

/**
 * Whether the host keeps a task's own setting for this gateway identity, task key or session id:
 * up to `max` printable characters, none a quote, a backslash or a space (its `parseNotifyId`).
 */
const keptId = (id: string, max: number) =>
  id.length <= max && /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(id);

/**
 * The task a choice of its own is made for: on the gateway connected now, by its identity, when
 * the row on screen was read on this connection and the host keeps a setting for its ids; null
 * otherwise (not offered).
 */
export function taskNotifyTarget(
  task: Pick<Task, "key" | "sessionId">,
  read: ReadStamp | null,
  connection: Pick<ConnectionState, "status" | "gatewayId" | "target" | "connectedAt">,
): NotifyTask | null {
  const gatewayId = liveRead(read, connection)?.gatewayId ?? null;
  return gatewayId === null ||
    !task.sessionId ||
    !keptId(gatewayId, MAX_NOTIFY_GATEWAY_ID_CHARS) ||
    !keptId(task.key, MAX_NOTIFY_TASK_ID_CHARS) ||
    !keptId(task.sessionId, MAX_NOTIFY_TASK_ID_CHARS)
    ? null
    : { gatewayId, taskKey: task.key, sessionId: task.sessionId };
}

/** The task's own setting as the host keeps it: On, Off, or its bot's own. */
export function taskNotifyChoice(
  snapshot: Pick<NotificationsSnapshot, "tasks">,
  task: NotifyTask,
): TaskNotify {
  const own = snapshot.tasks.find(
    (each) =>
      each.gatewayId === task.gatewayId &&
      each.taskKey === task.taskKey &&
      each.sessionId === task.sessionId,
  );
  return own === undefined ? "bot" : own.on ? "on" : "off";
}

/** What is chosen for a task: its own setting, or off for a while; `timed` by its time field. */
export type TaskChoice = TaskNotify | { offFor: OffFor; timed: boolean };

/** The end of the newest save of a task's own setting: kept, or refused with the words to say. */
export type TaskSaveEnd = {
  task: string;
  choice: TaskChoice;
  refused: string | null;
  /** What the host has then, once kept. */
  kept?: NotificationsSnapshot;
};

type TaskSaves = {
  /** The newest choice being kept for each task, by `taskIdentity`. */
  pending: Map<string, { choice: TaskChoice; n: number }>;
  /** Told when a save starts (null) and when a task's newest save ends. */
  listeners: Set<(end: TaskSaveEnd | null) => void>;
  count: number;
};

// The saves under way with each host: they outlive the Work pane's Details, which closing the
// pane unmounts.
const savesByHost = new WeakMap<DesktopNotifications, TaskSaves>();

function savesOf(host: DesktopNotifications): TaskSaves {
  let saves = savesByHost.get(host);
  if (!saves) {
    saves = { pending: new Map(), listeners: new Set(), count: 0 };
    savesByHost.set(host, saves);
  }
  return saves;
}

/** A task as its own setting is kept: the gateway's identity, the task's key and its session's id. */
export function taskIdentity(task: NotifyTask): string {
  return JSON.stringify([task.gatewayId, task.taskKey, task.sessionId]);
}

/** The newest choice being kept for `task`, or null while none is under way. */
export function pendingTaskChoice(host: DesktopNotifications, task: NotifyTask): TaskChoice | null {
  return savesOf(host).pending.get(taskIdentity(task))?.choice ?? null;
}

/**
 * What a refused save says: the bound's sentence when the host refused it for the bound (its
 * error carries that sentence, after Electron's own words), else that it couldn't be kept.
 */
export function taskRefusal(failure: unknown): string {
  const text = failure instanceof Error ? failure.message : String(failure);
  return text.includes(TASK_CHOICES_FULL) ? TASK_CHOICES_FULL : NOT_KEPT;
}

/**
 * Send `choice` for `task` to the host, which keeps saves in the order they come. Only the end of
 * a task's newest save is told; an earlier one's is not, whatever task is shown by then.
 */
export function saveTaskChoice(
  host: DesktopNotifications,
  task: NotifyTask,
  choice: TaskChoice,
): void {
  const saves = savesOf(host);
  const id = taskIdentity(task);
  const n = ++saves.count;
  saves.pending.set(id, { choice, n });
  const tell = (end: TaskSaveEnd | null) => {
    for (const listener of saves.listeners) listener(end);
  };
  const ended = (refused: string | null, kept?: NotificationsSnapshot) => {
    if (saves.pending.get(id)?.n !== n) return;
    saves.pending.delete(id);
    tell({ task: id, choice, refused, ...(kept && { kept }) });
  };
  tell(null);
  const saved =
    typeof choice === "string"
      ? host.setTask(task, choice)
      : host.setOffFor({ task }, choice.offFor);
  void saved.then(
    (kept) => ended(null, kept),
    (failure: unknown) => ended(taskRefusal(failure)),
  );
}

/** Each save started (null) and each task's newest save ended, until the returned stop. */
export function listenTaskSaves(
  host: DesktopNotifications,
  listener: (end: TaskSaveEnd | null) => void,
): () => void {
  const { listeners } = savesOf(host);
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The bot whose conversation is on screen, for the host's focus rule: none while Routines or a
 * failed conversation takes its place, while Settings, a file or a dialog covers it, or while the
 * one-pane layout shows the list.
 */
export function botOnScreen(view: {
  botId: string | null;
  conversationVisible: boolean;
  covered: boolean;
  listShown: boolean;
}): string | null {
  return view.conversationVisible && !view.covered && !view.listShown ? view.botId : null;
}

/**
 * What a chosen notification opens here: that very task, only while on the gateway it came from
 * and while its key is still that conversation's (the same session); otherwise nothing.
 */
export function noticeOpening(
  target: NoticeTarget,
  state: Pick<ClawtrateState, "connection" | "tasksByBot">,
): NoticeTarget | null {
  if (state.connection.gatewayId !== target.gatewayId) return null;
  const task = state.tasksByBot[target.botId]?.find((each) => each.key === target.taskKey);
  return task && task.sessionId === target.sessionId ? target : null;
}

/** The task whose waiting card a chosen notification brings into view, and on the engine that card's id. */
export type CardArrival = { taskKey: string; requestId?: string };

let cardArrival: CardArrival | null = null;

export function arriveAtCard(taskKey: string, requestId?: string): void {
  cardArrival = requestId === undefined ? { taskKey } : { taskKey, requestId };
}

/** What a chosen notification asked of `taskKey`'s waiting card: once, else null. */
export function takeCardArrival(taskKey: string): CardArrival | null {
  if (cardArrival?.taskKey !== taskKey) return null;
  const taken = cardArrival;
  cardArrival = null;
  return taken;
}
