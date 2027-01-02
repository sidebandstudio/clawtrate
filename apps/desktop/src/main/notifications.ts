// System notifications from the desktop host (docs/design/notifications.md). The events come from
// core (`createNotifier`); this keeps each bot's switch, quiet hours and the tasks' own settings in
// a small file of this device's, learns the system's answer from each notification it shows, and
// holds the one the person chose until the window takes it. The system's own notification is
// behind `SystemNotifier`, so a test uses a stand-in and never shows a real one.

import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Notification as ElectronNotification } from "electron";
import {
  createNotifier,
  inQuietHours,
  lastRunFailed,
  MAX_NOTICES_SHOWN,
  MAX_NOTIFICATION_FILE_BYTES,
  MAX_NOTIFICATION_READ_MS,
  MAX_NOTIFICATIONS_OFF,
  MAX_NOTIFY_BOT_ID_CHARS,
  MAX_NOTIFY_GATEWAY_ID_CHARS,
  MAX_NOTIFY_TASK_ID_CHARS,
  MAX_TASK_NOTIFY_CHOICES,
  NOTIFICATIONS_UNREAD,
  noticesBetween,
  noticeRead,
  noticeStillOpens,
  noticeRequestOpen,
  noticeTaskOver,
  notifyTaskListed,
  offUntil,
  QUIET_HOURS_DEFAULT,
  quietEnds,
  requestSettled,
  routinesEnded,
  rowsReadOn,
  stillOff,
  taskNotifies,
  waitingNotices,
  waitingWords,
  type ClockStyle,
  type ClockTime,
  type Notifier,
  type NoticeState,
  type NoticeTarget,
  type NotificationsSnapshot,
  type NotifyTask,
  type OffFor,
  type OffForAWhile,
  type OffWhat,
  type QuietHours,
  type QuietSpan,
  type ReadStamp,
  type SystemNotifications,
  type TaskNotice,
  type TaskNotifyChoice,
  type WaitingNotice,
} from "@clawtrate/core";

/**
 * One system notification: shown at once; the events say what became of it. Null when the
 * system shows nothing and will say nothing of it, so nothing is kept for it. `id` names it in
 * Notification Center, for the next launch to know it by.
 */
export type SystemNotifier = {
  show(
    text: { title: string; body: string; id?: string },
    events: { chosen(): void; shown(): void; failed(): void; closed(): void },
  ): { close(): void; tag?: string } | null;
  /** Whether this system can show notifications at all; absent, it can. */
  supported?(): boolean;
  /** Where the system can tell us without sending a notification. */
  setting?(): Promise<"on" | "off" | undefined>;
  /** On Windows, remove these toast tags from this app's Action Center history. */
  removeToasts?(tags: string[]): void;
  /** On macOS, this app's notifications still in Notification Center. */
  delivered?(): Promise<DeliveredNotification[]>;
  /** On macOS, takes those of these ids that are there out of Notification Center. */
  remove?(ids: string[]): void;
};

/** One of this app's notifications in Notification Center, whichever launch showed it. */
export type DeliveredNotification = {
  id: string;
  onChosen(listener: () => void): void;
  close(): void;
};

/** A notice, with the home it came from when the host follows several. */
type HomeNotice = TaskNotice & { homeId?: string };

/** Which request or unread reply a notification is about. */
type RequestOf = Pick<
  HomeNotice,
  "homeId" | "gatewayId" | "botId" | "taskKey" | "sessionId" | "requestId" | "unreadThrough"
>;

/** A request, with the card choosing its notification opens. */
type RequestNotice = RequestOf &
  Pick<HomeNotice, "card" | "endsWithRun"> & {
    event?: TaskNotice["event"];
    /** A routine result keeps the pairing of its summary even after the press. */
    resultPairing?: string | undefined;
  };

/** What was chosen: a row of the menu, a request from an earlier launch, or any other notification. */
type ChoiceOrigin = "menu" | "earlier" | "live";

/** Whether what the menu's row named still waits: the menu stays as it opened while the chat moves on. */
function menuStillOpens(target: NoticeTarget, state: NoticeState): boolean {
  if (!noticeStillOpens(target, state)) return false;
  // An earlier question can still be open during a routine's next run.
  if (noticeRequestOpen(target, state)) return true;
  // Older engines say only what kind of answer the task needs. And a task can wait on a request
  // its list of open ones leaves out: its row stays until the chat's next change.
  const task = state.tasksByBot[target.botId]?.find(
    (each) => each.key === target.taskKey && each.sessionId === target.sessionId,
  );
  return (
    task?.status === "waiting" &&
    (task.waitingFor ?? null) === target.card &&
    task.asking?.requestId === target.requestId
  );
}

const REQUEST_ID = "clawtrate-request:";
/** What the id of one about the app itself starts with in Notification Center (`showOwn`). */
const OWN_ID = "clawtrate-own:";

const partsOf = (notice: RequestOf) => [
  notice.homeId ?? "",
  notice.gatewayId,
  notice.botId,
  notice.taskKey,
  notice.sessionId,
  notice.requestId ?? String(notice.unreadThrough ?? "finished"),
];

/** What names `notice`'s request, here; none for a notice with no request. */
const requestIdOf = (notice: RequestOf): string | undefined =>
  notice.requestId === undefined ? undefined : REQUEST_ID + JSON.stringify(partsOf(notice));

/** Each delivery has a part of its own so a late close can't take a newer notification with it. */
const notificationIdOf = (notice: RequestNotice, own: string): string | undefined =>
  notice.requestId === undefined &&
  notice.unreadThrough === undefined &&
  notice.event !== "finished"
    ? undefined
    : REQUEST_ID + JSON.stringify([...partsOf(notice), notice.card ?? "reply", own]);

/** What a notification's id is made of, in the order `notificationIdOf` puts it. */
type IdParts = [
  homeId: string,
  gatewayId: string,
  botId: string,
  taskKey: string,
  sessionId: string,
  requestOrSequence: string,
  card: string,
  own: string,
];

function noticeIn(id: string): RequestNotice | null {
  if (!id.startsWith(REQUEST_ID)) return null;
  let parts: unknown;
  try {
    parts = JSON.parse(id.slice(REQUEST_ID.length));
  } catch {
    return null;
  }
  if (!Array.isArray(parts) || parts.length !== 8) return null;
  if (!parts.every((part) => typeof part === "string")) return null;
  const [homeId, gatewayId, botId, taskKey, sessionId, requestOrSequence, card] = parts as IdParts;
  const task = { homeId, gatewayId, botId, taskKey, sessionId };
  if (card === "reply" && requestOrSequence === "finished")
    return { ...task, event: "finished", card: null };
  if (card === "reply" && /^\d+$/.test(requestOrSequence))
    return { ...task, unreadThrough: Number(requestOrSequence), card: null };
  if (card !== "question" && card !== "approval") return null;
  return { ...task, requestId: requestOrSequence, card };
}

/**
 * A notification's one choice: `spent` once it was chosen, or the app took it away. A close the app
 * didn't ask for doesn't end it, since the system can say that before it says the click.
 */
type Choice = { spent: boolean };

/**
 * A notification kept for its choice; `up` once it may be closed to make room, `made` once the
 * system has said it made it.
 */
type Kept = {
  handle: ReturnType<SystemNotifier["show"]>;
  up: boolean;
  made: boolean;
  gone: boolean;
  /** Shared with the same notification as Notification Center gives it back (`keepDelivered`). */
  choice: Choice;
  /**
   * Closed the moment it is made: this notification alone, never another for the same request.
   * On macOS a close before the system has delivered a notification misses it, and on Windows a
   * close before the toast is made.
   */
  closing: boolean;
  /** Its id in Notification Center on macOS. */
  id: string | undefined;
  /** Shown by an earlier launch, and still in Notification Center when this one looked. */
  earlier: boolean;
  /** Left in Notification Center when the app quit. */
  left: boolean;
  notice: RequestNotice;
};

/** Shows nothing and says nothing of the system: every launch but a person's own packaged app. */
export const NO_SYSTEM_NOTIFICATIONS: SystemNotifier = { show: () => null };

/**
 * The system's notifications only for a person's own packaged app (`production`, as setup
 * resolves the launch); a development build and every automated run show none, so no test or
 * check ever puts one on a screen.
 */
export function systemNotifierFor(launch: string, system: () => SystemNotifier): SystemNotifier {
  return launch === "production" ? system() : NO_SYSTEM_NOTIFICATIONS;
}

/**
 * The picture each notification carries: on Linux the app's own icon, which the notification
 * service shows beside the words. None on macOS and Windows: they show the app's icon by
 * themselves, and would show one given here as a picture of the notification's own.
 */
export function notificationIcon(platform: string, resources: string): string | undefined {
  return platform === "linux" ? join(resources, "icon.png") : undefined;
}

/**
 * The system's notifications through Electron's. `asked` keeps that one with an id was shown:
 * looking in Notification Center makes macOS ask whether Clawtrate may notify, so a launch looks
 * only once an earlier one has shown such a notification, and the question comes when it always did.
 * `icon`, a picture's path, goes with each one (`notificationIcon`).
 */
export function electronNotifier(
  Notification: typeof ElectronNotification,
  asked: { added(): boolean; mark(): boolean },
  removeToasts?: SystemNotifier["removeToasts"],
  setting?: SystemNotifier["setting"],
  icon?: string,
): SystemNotifier {
  let marked = false;
  return {
    ...(removeToasts && { removeToasts }),
    ...(setting && { setting }),
    show(text, events) {
      // No notifications on this system: `show` would do nothing and say nothing.
      if (!Notification.isSupported()) return null;
      const shown = new Notification(icon === undefined ? text : { ...text, icon });
      shown.on("click", events.chosen);
      shown.on("show", events.shown);
      shown.on("failed", events.failed);
      shown.on("close", events.closed);
      shown.show();
      if (text.id !== undefined && !marked) marked = asked.mark();
      return { close: () => shown.close(), ...(removeToasts && { tag: shown.id }) };
    },
    // On Linux, false where libnotify can't be loaded.
    supported: () => Notification.isSupported(),
    async delivered() {
      if (!asked.added()) return [];
      return (await Notification.getHistory()).map((each) => ({
        id: each.id,
        onChosen: (listener) => void each.on("click", () => listener()),
        // Electron 45.7's `close` leaves one from its history in Notification Center.
        close: () => Notification.remove(each.id),
      }));
    },
    remove: (ids) => Notification.remove(ids),
  };
}

/** Where the switches are kept on this device: the file's text, or null when there is none. */
export type NotificationFile = {
  read(modified?: (time: number) => void): Promise<string | null>;
  write(text: string): Promise<void>;
};

/** A plausible bot id, as the bridge takes one: letters, digits, `_`, `.` and `-`. */
const BOT_ID = new RegExp(`^[\\w.-]{1,${MAX_NOTIFY_BOT_ID_CHARS}}$`);

/** An untrusted bot id: from the renderer or the file; null unless it is a plausible one. */
export function parseBotId(raw: unknown): string | null {
  return typeof raw === "string" && BOT_ID.test(raw) ? raw : null;
}

/**
 * An untrusted gateway identity, task key or session id, up to `max` characters: printable
 * characters only, none a quote, a backslash or a space, so nothing in it is escaped in the file.
 */
export function parseNotifyId(raw: unknown, max: number): string | null {
  return typeof raw === "string" &&
    raw.length >= 1 &&
    raw.length <= max &&
    /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(raw)
    ? raw
    : null;
}

/** An untrusted time of day: two whole numbers, an hour from 0 to 23 and a minute from 0 to 59. */
export function parseClockTime(raw: unknown): ClockTime | null {
  const { hour, minute } = (raw ?? {}) as { hour?: unknown; minute?: unknown };
  return Number.isInteger(hour) &&
    Number.isInteger(minute) &&
    (hour as number) >= 0 &&
    (hour as number) <= 23 &&
    (minute as number) >= 0 &&
    (minute as number) <= 59
    ? { hour: hour as number, minute: minute as number }
    : null;
}

/** Untrusted quiet hours, from the renderer: null unless every part of them is valid. */
export function parseQuietHours(raw: unknown): QuietHours | null {
  const { on, from, to } = (raw ?? {}) as { on?: unknown; from?: unknown; to?: unknown };
  const start = parseClockTime(from);
  const end = parseClockTime(to);
  return typeof on === "boolean" && start !== null && end !== null
    ? { on, from: start, to: end }
    : null;
}

/** An untrusted task, from the renderer or the file: three bounded ids, or null. */
export function parseNotifyTask(raw: unknown): NotifyTask | null {
  const { gatewayId, taskKey, sessionId } = (raw ?? {}) as Record<string, unknown>;
  const gateway = parseNotifyId(gatewayId, MAX_NOTIFY_GATEWAY_ID_CHARS);
  const key = parseNotifyId(taskKey, MAX_NOTIFY_TASK_ID_CHARS);
  const session = parseNotifyId(sessionId, MAX_NOTIFY_TASK_ID_CHARS);
  return gateway === null || key === null || session === null
    ? null
    : { gatewayId: gateway, taskKey: key, sessionId: session };
}

const sameClock = (a: ClockTime, b: ClockTime) => a.hour === b.hour && a.minute === b.minute;
const sameQuiet = (a: QuietHours, b: QuietHours) =>
  a.on === b.on && sameClock(a.from, b.from) && sameClock(a.to, b.to);
const sameTask = (a: NotifyTask, b: NotifyTask) =>
  a.gatewayId === b.gatewayId && a.taskKey === b.taskKey && a.sessionId === b.sessionId;

/** Untrusted, from the renderer: an hour, tomorrow morning, a time of day or a moment; null for anything else. */
export function parseOffFor(raw: unknown): OffFor | null {
  if (raw === "hour" || raw === "morning") return raw;
  const until = parseEnd((raw as { until?: unknown } | null | undefined)?.until);
  return until === null ? parseClockTime(raw) : { until };
}

/** Untrusted, from the renderer: this device, a bot or a task; null for anything else. */
export function parseOffWhat(raw: unknown): OffWhat | null {
  if (raw === "device") return raw;
  const { botId, task: rawTask } = (raw ?? {}) as { botId?: unknown; task?: unknown };
  const id = parseBotId(botId);
  const task = parseNotifyTask(rawTask);
  return id !== null ? { botId: id } : task !== null ? { task } : null;
}

/** An untrusted end from the file: a moment in milliseconds, or null. */
const parseEnd = (raw: unknown): number | null =>
  Number.isSafeInteger(raw) && (raw as number) > 0 ? (raw as number) : null;

/**
 * What the file keeps: the device-wide switch, the bots switched off, quiet hours and the tasks' own
 * settings; and what is off for a while over them, its bots as in `off`, absent when nothing is.
 */
export type NotificationSettings = {
  enabled: boolean;
  off: string[];
  /** Original file time while another computer's switches still lack creation times. */
  offSavedAt?: number;
  quiet: QuietHours;
  tasks: TaskNotifyChoice[];
  forAWhile?: OffForAWhile;
  /** Since when this device is off for a while (`forAWhile.device`). */
  offFrom?: number;
  /** Until when what waited at the end of quiet hours has been said; kept only while they are on. */
  quietSaid?: number;
};

const NONE_FOR_A_WHILE: OffForAWhile = { device: null, bots: [], tasks: [] };

/** `settings` with `next` off for a while: without the field when that is nothing. */
const withForAWhile = (
  { forAWhile: _, ...settings }: NotificationSettings,
  next: OffForAWhile,
): NotificationSettings =>
  next.device === null && next.bots.length === 0 && next.tasks.length === 0
    ? settings
    : { ...settings, forAWhile: next };

/** What of `forAWhile` still stands at `now`. */
const standing = (forAWhile: OffForAWhile, now: number): OffForAWhile => ({
  device: forAWhile.device !== null && stillOff(forAWhile.device, now) ? forAWhile.device : null,
  bots: forAWhile.bots.filter(({ until }) => stillOff(until, now)),
  tasks: forAWhile.tasks.filter(({ until }) => stillOff(until, now)),
});
const countOf = ({ device, bots, tasks }: OffForAWhile) =>
  (device === null ? 0 : 1) + bots.length + tasks.length;

/**
 * A first start and an older file without the device switch both start on. A file we
 * can't read, or a damaged device switch, tells us nothing. Individual bot and task
 * choices are still read independently, so an unknown entry leaves the rest alone.
 */
export function readNotificationFile(text: string | null): NotificationSettings {
  const settings: NotificationSettings = {
    enabled: true,
    off: [],
    quiet: QUIET_HOURS_DEFAULT,
    tasks: [],
  };
  if (text === null) return settings;
  if (Buffer.byteLength(text) > MAX_NOTIFICATION_FILE_BYTES) throw new Error(NOTIFICATIONS_UNREAD);
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(NOTIFICATIONS_UNREAD);
  const {
    enabled,
    off,
    offCreatedAt,
    offSavedAt,
    quiet,
    quietSaid,
    tasks,
    until,
    offFrom,
    offFor,
  } = value as Record<string, unknown>;
  if (enabled !== undefined && typeof enabled !== "boolean") throw new Error(NOTIFICATIONS_UNREAD);
  const forAWhile: OffForAWhile = { device: parseEnd(until), bots: [], tasks: [] };
  const saved = parseEnd(offSavedAt);
  if (saved !== null) settings.offSavedAt = saved;
  const from = parseEnd(offFrom);
  if (forAWhile.device !== null && from !== null) settings.offFrom = from;
  if (typeof enabled === "boolean") settings.enabled = enabled;
  // Creation times run alongside off, then offFor. Count even a bad entry in its original
  // position so dropping it cannot transfer its time to another bot.
  const switches = Array.isArray(off) ? off : [];
  const pauses = Array.isArray(offFor) ? offFor : [];
  const times =
    Array.isArray(offCreatedAt) && offCreatedAt.length === switches.length + pauses.length
      ? offCreatedAt
      : [];
  for (const [index, raw] of switches.entries()) {
    const id = parseBotKey(raw, times[index]);
    if (id !== null && !settings.off.includes(id) && settings.off.length < MAX_NOTIFICATIONS_OFF)
      settings.off.push(id);
  }
  for (const [index, raw] of pauses.entries()) {
    const { bot, until } = (raw ?? {}) as Record<string, unknown>;
    const [id, end] = [parseBotKey(bot, times[switches.length + index]), parseEnd(until)];
    if (id === null || end === null || forAWhile.bots.some((each) => each.id === id)) continue;
    if (settings.off.length + forAWhile.bots.length < MAX_NOTIFICATIONS_OFF)
      forAWhile.bots.push({ id, until: end });
  }
  if (typeof quiet === "object" && quiet !== null) {
    const { on, from, to } = quiet as { on?: unknown; from?: unknown; to?: unknown };
    settings.quiet = {
      on: typeof on === "boolean" ? on : QUIET_HOURS_DEFAULT.on,
      from: parseClockTime(from) ?? QUIET_HOURS_DEFAULT.from,
      to: parseClockTime(to) ?? QUIET_HOURS_DEFAULT.to,
    };
    const said = parseEnd(quietSaid);
    if (settings.quiet.on && said !== null) settings.quietSaid = said;
  }
  if (Array.isArray(tasks))
    for (const raw of tasks) {
      const { gateway, key, session, on, until } = (raw ?? {}) as Record<string, unknown>;
      const task = parseNotifyTask({ gatewayId: gateway, taskKey: key, sessionId: session });
      const end = parseEnd(until);
      if (task === null || (typeof on !== "boolean" && end === null)) continue;
      const kept = [...settings.tasks, ...forAWhile.tasks];
      if (kept.some((each) => sameTask(each, task))) continue;
      if (tasksKept(settings.tasks, forAWhile.tasks) >= MAX_TASK_NOTIFY_CHOICES) continue;
      if (typeof on === "boolean") settings.tasks.push({ ...task, on });
      if (end !== null) forAWhile.tasks.push({ ...task, until: end });
    }
  return withForAWhile(settings, forAWhile);
}

/** Neither separator is allowed in a bot id. Older engines may have no creation time. */
const switchId = (id: string, bots: NoticeState["bots"]) => {
  const made = bots.find((bot) => bot.id === id)?.createdAt;
  return made === undefined ? id : `${id}@${made}`;
};
const withoutTime = (key: string) => key.split("@", 1)[0]!;

/** Only the host uses @time. Released apps reject a saved id with that suffix. */
const parseBotKey = (raw: unknown, made: unknown): string | null => {
  if (typeof raw !== "string" || !parseBotId(raw.replace(/^[a-f0-9]{32}:/, ""))) return null;
  return typeof made === "number" && Number.isSafeInteger(made) && made >= 0
    ? `${raw}@${made}`
    : raw;
};

/** How many tasks the file has an entry for: one with a setting and an end has one. */
const tasksKept = (tasks: readonly NotifyTask[], ended: readonly NotifyTask[]): number =>
  tasks.length + ended.filter((each) => !tasks.some((own) => sameTask(own, each))).length;

/** The bots switched off, as the file has them. None when the file is missing. */
export function readOff(text: string | null): string[] {
  return readNotificationFile(text).off;
}

/** The file's text for `settings`: switches, times and ids, nothing else. */
export function notificationFileText(settings: NotificationSettings): string {
  const { device, bots, tasks } = settings.forAWhile ?? NONE_FOR_A_WHILE;
  const named = ({ gatewayId, taskKey, sessionId }: NotifyTask) => ({
    gateway: gatewayId,
    key: taskKey,
    session: sessionId,
  });
  const times = [...settings.off, ...bots.map(({ id }) => id)].map((key) => {
    const made = key.split("@")[1];
    return made === undefined ? null : Number(made);
  });
  return JSON.stringify({
    enabled: settings.enabled,
    off: settings.off.map(withoutTime),
    ...(times.some((made) => made !== null) && { offCreatedAt: times }),
    offSavedAt: settings.offSavedAt,
    quiet: settings.quiet,
    ...(settings.quiet.on && settings.quietSaid !== undefined && { quietSaid: settings.quietSaid }),
    tasks: [
      ...settings.tasks.map((each) => {
        const until = tasks.find((other) => sameTask(other, each))?.until;
        return { ...named(each), on: each.on, ...(until !== undefined && { until }) };
      }),
      ...tasks
        .filter((each) => !settings.tasks.some((own) => sameTask(own, each)))
        .map((each) => ({ ...named(each), until: each.until })),
    ],
    ...(device !== null && { until: device }),
    ...(device !== null && settings.offFrom !== undefined && { offFrom: settings.offFrom }),
    ...(bots.length > 0 && {
      offFor: bots.map(({ id, until }) => ({ bot: withoutTime(id), until })),
    }),
  });
}

/** Refused at the bound: the earlier choices stay, and none is dropped to make room. */
export const TASK_CHOICES_FULL = `Only ${MAX_TASK_NOTIFY_CHOICES} tasks can have their own notification setting on this device.`;

const platformOf = (platform: string): NotificationsSnapshot["platform"] =>
  platform === "darwin" || platform === "win32" || platform === "linux" ? platform : "other";

/**
 * At most this many question and approval notifications are kept past the bound, on macOS, and at
 * most this many are held to be closed once made (`ending`).
 */
export const MAX_REQUESTS_KEPT = 64;

/**
 * How long the choice of a notification waits for its computer to answer, in milliseconds: one that
 * is reconnecting, or that hasn't answered this launch yet. Past it nothing opens, so the window
 * never moves long after the click.
 */
export const MAX_CHOICE_WAIT_MS = 15_000;

/** How often, and how far apart in milliseconds, a closed notification is looked for again. */
export const LATE_LOOKS = 4;
export const LATE_LOOK_MS = 1_000;

/** The longest between two looks at the clock while something is off for a while, in milliseconds. */
export const LOOK_AT_ENDS_MS = 60_000;

/**
 * How long after an end what waits is said, in milliseconds: ends that come together are said once,
 * and after a sleep each computer has a moment to say what was answered meanwhile. One that hasn't
 * answered by then is waited for until `SAY_WAITING_BY_MS`, and is left out after that.
 */
export const SAY_WAITING_MS = 15_000;
export const SAY_WAITING_BY_MS = 120_000;
/**
 * How long after a computer is back what was asked there meanwhile is said, in milliseconds: what
 * was answered on another device by then isn't.
 */
export const SAY_MISSED_MS = 10_000;

/** What came on again by the clock, and whose waiting is still to be said. */
type Owed = {
  /** The first of these ends: a request told of since then had its own notification. */
  since: number;
  all: boolean;
  /** When this whole device was quiet: what routines did meanwhile is to be said. */
  quiets: QuietSpan[];
  bots: string[];
  tasks: NotifyTask[];
  /** Said once every computer has answered, or by whichever has. */
  due: "not yet" | "all answered" | "any answered";
};

/** What waited on a computer as its tasks were last read, each request by its id here (`requestIdOf`). */
type WaitingRead = {
  at: ReadStamp;
  tasks: NoticeState["tasksByBot"];
  ids: Set<string>;
  /** Those of them that came while it couldn't be reached, not said yet. */
  missed: Set<string>;
};

/** A summary keeps the outstanding requests and unread results on their original pairings. */
type Several = {
  requests: RequestOf[];
  routines: RequestNotice[];
  alone: boolean;
  from: { notice: RequestOf; pairing: string | undefined }[];
  end: () => void;
};

export function startNotifications(options: {
  system: SystemNotifier;
  file: NotificationFile;
  platform: string;
  /** The app's window has the keyboard. */
  focused(): boolean;
  /** The engine's state as it is now. */
  current(): NoticeState & { botHomeId?: string; botHomes?: readonly { id: string }[] };
  homes?: {
    homeClients(): ReadonlyMap<string, { readonly state: NoticeState; handlingEvent(): boolean }>;
    useBotHome(id: string): boolean;
  };
  /**
   * The local engine, by its id. Without that id every approval's notification closes at Quit.
   */
  ownEngine?: string | null;
  /** The app joined an engine that keeps running after Quit. */
  joined?: boolean;
  /** The notification that opened the app, by its id: macOS took it out of Notification Center. */
  openedWith?: string | null;
  /** This device's clock, in milliseconds: quiet hours go by it, in its own time zone. */
  now(): number;
  /** How this device writes a time of day. */
  clock?(): ClockStyle;
  /** Whether a task's end is still being checked. */
  settling?(taskKey: string): boolean;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** The switches or the system's answer changed. */
  changed(snapshot: NotificationsSnapshot): void;
  /**
   * The person chose a notification: bring the window forward; it takes the target. `late`: what a
   * choice waited for has come. The window came with the click, so it only takes the target.
   */
  chosen(late: boolean): void;
  /** The person chose a notification whose computer is reconnecting: bring the window forward. */
  comeForward?(): void;
  /** That computer didn't answer in time: the window, if there is one, says so where it is. */
  unreached?(homeId: string): void;
  /** The app started with no window: what ended while it was closed is said then too. */
  startedAway?: boolean;
  /** The person chose the one for several things that wait: bring the window forward, with them. */
  showWaiting?(): void;
}) {
  let enabled = true;
  let off: string[] = [];
  let savedAt: number | undefined;
  let quiet: QuietHours = QUIET_HOURS_DEFAULT;
  // At most `MAX_TASK_NOTIFY_CHOICES`; a choice beyond it is refused.
  let tasks: TaskNotifyChoice[] = [];
  // What is off for a while, as kept: `offNow` has what of it still stands.
  let forAWhile = NONE_FOR_A_WHILE;
  // Since when this device is off for a while: from this launch on, where the file doesn't say.
  let offFrom = options.now();
  // Until when the ends of quiet hours are dealt with: at first, what this launch didn't see.
  let quietSaid = options.now();
  let lookAtEnds: unknown = null;
  let owed: Owed | null = null;
  let sayTimer: unknown = null;
  // Those for several things that are up. A later one takes the place of each whose requests it
  // covers; at most `MAX_NOTICES_SHOWN`, the oldest closed first.
  let several: Several[] = [];
  // When this launch told of each request, also once its notification is gone: the last
  // `MAX_REQUESTS_KEPT`.
  const toldAt = new Map<string, number>();
  let system: SystemNotifications = "unknown";
  let showing: string | null = null;
  let showingTask: string | null = null;
  let calling: string | null = null;
  let pending: {
    target: NoticeTarget;
    homeId: string | undefined;
    origin: ChoiceOrigin;
    pairing: string | undefined;
  } | null = null;
  let unread = true;
  let readySent = false;
  // The notifications shown and not yet chosen, closed or failed, the oldest first. Kept so each
  // stays alive for its choice. At most `MAX_NOTICES_SHOWN` count toward the bound, the oldest that
  // is up closed first. On macOS a question's or an approval's doesn't count toward it: each goes
  // once its request no longer waits, or once it is chosen, closed or failed, and past
  // `MAX_REQUESTS_KEPT` of them the oldest is closed (`keepRequests`).
  //
  // On Windows (Electron 45) the toast is made after `show` returns, and a close before then
  // misses it: it still comes up. So one is up only once `shown` says so, and while every one
  // kept waits to be made, a new notice waits in `waiting` instead. A banner that goes, timed
  // out or dismissed, leaves its toast in Action Center, so on Windows a closed one stays here
  // until it is chosen or closed in its turn, or its request no longer waits (`withdraw`).
  //
  // On Linux (Electron 45, libnotify) a notification is made, or has failed, before `show`
  // returns. A banner that goes leaves it in the notification service's list (GNOME) or history
  // (KDE) and says nothing to the app, so it stays here, and its close takes it out of there. A
  // close the service tells of (the person dismissed it, or KDE marked it expired) ends it:
  // Electron lets go of it then, and no close reaches it after that.
  const shown: Kept[] = [];
  // At most `MAX_NOTICES_SHOWN`, the oldest dropped first: a system that never answers holds
  // that many notices and that many handles, no more. On macOS only ones that count toward the
  // bound wait.
  const waiting: HomeNotice[] = [];
  /** What takes each notification about the app itself away (`showOwn`), while it is up. */
  const own = new Set<() => void>();
  let stopped = false;
  const platform = platformOf(options.platform);
  const windows = platform === "win32";
  const linux = platform === "linux";
  // One that failed on Windows or Linux says nothing of the system's switch for Clawtrate.
  const failureStatus = windows || linux ? "failed" : "off";
  const mac = platform === "darwin";
  // Without libnotify, Electron on Linux shows none and says nothing of any.
  if (linux && options.system.supported?.() === false) system = "unsupported";
  const botsOf = (homeId: string | undefined) =>
    homeId && options.homes
      ? (options.homes.homeClients().get(homeId)?.state.bots ?? [])
      : options.current().bots;
  // On the first list only, allow a day between the bot computer's clock and this file's.
  // Keep the original file time across unrelated writes while a computer is away.
  const tooNewForSwitch = (made: number) =>
    savedAt !== undefined && made > savedAt + 24 * 60 * 60_000;
  // A switch from before separate homes covered every home.
  const undated = (key: string) => !key.includes("@");
  const hasUndated = (ids: string[], pauses: OffForAWhile) =>
    ids.some(undated) || pauses.bots.some(({ id }) => undated(id));
  const bindSwitches = () => {
    if (!hasUndated(off, forAWhile)) return false;
    const homes = options.homes?.homeClients();
    let spare = MAX_NOTIFICATIONS_OFF - off.length - forAWhile.bots.length;
    let changed = false;
    const bind = (key: string): string[] => {
      if (!undated(key)) return [key];
      const colon = key.indexOf(":");
      const id = key.slice(colon + 1);
      const home = colon < 0 ? undefined : key.slice(0, colon);
      const targets = !home && homes ? [...homes.keys()] : [home];
      let matched = false;
      const keys = targets.flatMap((target) => {
        const made = botsOf(target).find((bot) => bot.id === id)?.createdAt;
        const slot = botKey(id, target);
        if (made === undefined) return [slot];
        matched = true;
        return tooNewForSwitch(made) ? [] : [slot + "@" + made];
      });
      if (!matched || keys.length > 1 + spare) return [key];
      spare += 1 - keys.length;
      changed = true;
      return keys;
    };
    const next = off.flatMap(bind);
    const bots = forAWhile.bots.flatMap(({ id, until }) =>
      bind(id).map((key) => ({ id: key, until })),
    );
    if (changed) {
      off = next;
      forAWhile = { ...forAWhile, bots };
    }
    return changed;
  };
  // The window and the notifier still take plain bot ids.
  const inHome = (key: string, homeId: string | undefined, bots: NoticeState["bots"]) => {
    const colon = key.indexOf(":");
    if (colon >= 0 && key.slice(0, colon) !== homeId) return [];
    const saved = key.slice(colon + 1);
    const id = withoutTime(saved);
    // At the file limit a shared switch may not fit once per home. Still honour its cutoff.
    if (id === saved) {
      const made = bots.find((bot) => bot.id === id)?.createdAt;
      return made !== undefined && tooNewForSwitch(made) ? [] : [id];
    }
    return switchId(id, bots) === saved ? [id] : [];
  };
  const offFor = (homeId: string | undefined) => {
    if (!off.length) return [];
    const bots = botsOf(homeId);
    return off.flatMap((id) => inHome(id, homeId, bots));
  };
  /** What is off for a while now, its bots those of the home `homeId`, by their ids there. */
  const offNow = (homeId: string | undefined): OffForAWhile => {
    const now = standing(forAWhile, options.now());
    if (!now.bots.length) return now;
    const listed = botsOf(homeId);
    const bots = now.bots.flatMap(({ id, until }) =>
      inHome(id, homeId, listed).map((bot) => ({ id: bot, until })),
    );
    return { ...now, bots };
  };
  /** The bots off in every home but `homeId`; one from an older switch names none, and is off in all. */
  const offElsewhere = (homeId: string | undefined) =>
    [
      ...off.map((key) => ({ key, until: null })),
      ...standing(forAWhile, options.now()).bots.map(({ id: key, until }) => ({ key, until })),
    ].flatMap(({ key, until }) => {
      const colon = key.indexOf(":");
      const home = colon < 0 ? null : key.slice(0, colon);
      if (home === (homeId ?? null)) return [];
      const ids = home === null ? [key] : inHome(key, home, botsOf(home));
      return ids.map((id) => ({ homeId: home, id, until }));
    });
  /** The bots and tasks with a setting of their own now, those of the home `homeId`. */
  const settingsNow = (homeId: string | undefined) => {
    const now = offNow(homeId);
    return {
      off: [...offFor(homeId), ...now.bots.map((bot) => bot.id)],
      // Off for a while goes before the task's own setting, which is what it is afterwards.
      tasks: [...now.tasks.map((task) => ({ ...task, on: false })), ...tasks],
    };
  };
  /** Off on this device as a whole, for a while or until it is turned on. */
  const deviceOff = () => !enabled || standing(forAWhile, options.now()).device !== null;
  /** Whether the bot and the task a notification is of have theirs on now. */
  const notifies = ({ homeId, gatewayId, botId, taskKey: key, sessionId }: RequestOf) =>
    taskNotifies(settingsNow(homeId), gatewayId, botId, { key, sessionId });
  const snapshot = (): NotificationsSnapshot => {
    const { botHomeId } = options.current();
    const now = offNow(botHomeId);
    const elsewhere = offElsewhere(botHomeId);
    return {
      enabled: !unread && enabled,
      ...(unread && { unread: true as const }),
      off: offFor(botHomeId),
      system,
      platform,
      quiet,
      tasks: [...tasks],
      ...(countOf(now) > 0 && { forAWhile: now }),
      ...(elsewhere.length > 0 && { elsewhere }),
      ...(options.clock && { clock: options.clock() }),
    };
  };
  let readingSetting = 0;
  const setSystem = (next: SystemNotifications) => {
    readingSetting++;
    if (system === next) return;
    system = next;
    options.changed(snapshot());
  };
  // A delivery, a newer failure or a newer look wins over a slow system answer.
  const checkSetting = () => {
    if (!options.system.setting || stopped) return;
    const mine = ++readingSetting;
    void options.system.setting().then(
      (answer) => {
        if (stopped || mine !== readingSetting || !answer) return;
        // An enabled switch doesn't explain away a delivery failure.
        if (answer === "on" && system === "failed") return;
        setSystem(answer);
      },
      () => {},
    );
  };
  const deliveryFailed = () => {
    setSystem(failureStatus);
    checkSetting();
  };
  const forget = (kept: Kept) => {
    const at = shown.indexOf(kept);
    if (at !== -1) shown.splice(at, 1);
  };
  // On macOS `shown` says the system took a notification, not that it delivered it, and a close in
  // between misses it: it still comes up. So one with an id is taken out again, by that id alone, at
  // each of the next `LATE_LOOKS` looks, one timer for all of them, and once more as the app's
  // process ends. No other notification has its id, one for the same request included.
  // Bound: the ids closed in the last `LATE_LOOKS` looks, each with the looks it has left.
  const late = new Map<string, number>();
  const removeLate = () => {
    if (late.size > 0) options.system.remove?.([...late.keys()]);
  };
  const lookAgain = () => {
    removeLate();
    for (const [id, left] of late) {
      if (left > 1) late.set(id, left - 1);
      else late.delete(id);
    }
    if (late.size > 0) options.setTimer(lookAgain, LATE_LOOK_MS);
  };
  const close = ({ handle, id }: Pick<Kept, "handle" | "id">) => {
    handle?.close();
    if (id === undefined) return;
    if (late.size === 0) options.setTimer(lookAgain, LATE_LOOK_MS);
    late.set(id, LATE_LOOKS);
  };
  // The notifications marked to close once made (`closing`), held until Electron ends each: made
  // and closed here, failed, or closed. Electron lets a notification go once nothing holds it and
  // stops hearing it, and one that comes up then is never closed: dropping one is never how it
  // ends. They stay through stop: a Windows toast outlives the app's process in Action Center. At
  // most `MAX_REQUESTS_KEPT`, the oldest let go first, so a system that never answers can't grow
  // it. On Windows a toast can still appear after its computer is removed.
  const ending = new Set<Kept>();
  // The choices of the last `MAX_REQUESTS_KEPT` notifications with an id, by that id, for the launch's
  // one look in Notification Center: one it gives back shares its choice with the one this launch
  // shows, so a click on either spends both. Each holds that choice itself from then on, so it stays
  // spent however many others come. One of this launch's (`launch`) no longer here opens nothing as
  // it is given back: only the one this launch shows still can.
  const launch = randomUUID();
  let idsMade = 0;
  const choices = new Map<string, Choice>();
  const keepChoice = (id: string, choice: Choice) => {
    choices.set(id, choice);
    if (choices.size > MAX_REQUESTS_KEPT) choices.delete(choices.keys().next().value!);
  };
  // On macOS, those the system closed whose request may still wait: the click can still come, and the
  // rows of an engine without `openRequests` tell that the request ended only until its task asks
  // again. So it is with one whose engine gave its request no id. Each leaves once chosen, once its
  // request is seen settled (`withdraw`), or once Notification Center gives it back. At most
  // `MAX_REQUESTS_KEPT`, the oldest spent first.
  const systemClosed = new Set<Kept>();
  const watchClosed = (kept: Kept) => {
    systemClosed.add(kept);
    if (systemClosed.size > MAX_REQUESTS_KEPT) endClosed(systemClosed.values().next().value!);
  };
  const endClosed = (kept: Kept) => {
    kept.choice.spent = true;
    systemClosed.delete(kept);
  };
  const endWhenMade = (kept: Kept) => {
    kept.closing = true;
    ending.add(kept);
    for (const oldest of ending) {
      if (ending.size <= MAX_REQUESTS_KEPT) break;
      ending.delete(oldest);
    }
  };
  // Whether a notice counts toward the bound: all but a question's or an approval's on macOS.
  const bounded = (notice: RequestOf) => !mac || requestIdOf(notice) === undefined;
  // A new one fits once one kept is up: that one is closed for it.
  const room = (notice: HomeNotice) => {
    if (!bounded(notice)) return true;
    const counted = shown.filter((each) => bounded(each.notice));
    return counted.length < MAX_NOTICES_SHOWN || counted.some((each) => each.up);
  };
  const trim = () => {
    for (;;) {
      const counted = shown.filter((each) => bounded(each.notice));
      if (counted.length <= MAX_NOTICES_SHOWN) break;
      const oldest = counted.find((each) => each.up);
      if (oldest === undefined) break;
      forget(oldest);
      oldest.choice.spent = true;
      if (oldest.id !== undefined && !oldest.made) endWhenMade(oldest);
      else close(oldest);
    }
    keepRequests();
  };
  // Those kept outside the bound are at most `MAX_REQUESTS_KEPT`, whatever keeps them from settling
  // here (a computer removed and then paired again, say): past it the oldest is closed, as main closes
  // one for room at its smaller bound. Every one shown and not closed counts, made or not. One not
  // made yet is marked to close the moment it is, since a close before delivery misses it, and no
  // longer counts: whatever order the system makes them in, no more than the limit stay up.
  const keepRequests = () => {
    const outside = shown.filter((each) => !bounded(each.notice));
    takeAway(outside.slice(0, Math.max(0, outside.length - MAX_REQUESTS_KEPT)));
  };
  /** Takes these away: one not made yet once it is, since a close before then misses it. */
  const takeAway = (some: Kept[]) => {
    for (const kept of some) {
      forget(kept);
      kept.choice.spent = true;
      if (kept.made) close(kept);
      else endWhenMade(kept);
    }
  };
  const next = () => {
    while (waiting.length > 0 && room(waiting[0]!)) {
      const notice = waiting.shift()!;
      // Its bot or its task turned off, or quiet hours begun, while it waited its turn.
      if (!silent() && notifies(notice)) show(notice);
    }
  };

  // The choice of a notification whose computer is reconnecting, or hasn't answered this launch yet:
  // the latest alone, opened once it can be, let go after `MAX_CHOICE_WAIT_MS`. `seen`: its computer
  // is one of the app's, which at launch may not be listed yet. Once the person `used` the window, or
  // while they are `away` in another app, it moves nobody. `rest`: fallbacks, preferred last.
  // `earlier`: a request from an earlier launch.
  type WaitingChoice = {
    notice: RequestNotice;
    rest: RequestNotice[];
    timer: unknown;
    seen: boolean;
    used: boolean;
    away: boolean;
    earlier: boolean;
  };
  let waitingChoice: WaitingChoice | null = null;
  const dropChoice = () => {
    if (waitingChoice) options.clearTimer(waitingChoice.timer);
    waitingChoice = null;
  };

  // A menu choice uses the same handoff even when the system shows no notifications.
  const choose = (
    target: NoticeTarget,
    homeId: string | undefined,
    origin: ChoiceOrigin,
    late = false,
  ) => {
    if (stopped) return;
    dropChoice();
    const opens = origin === "menu" ? menuStillOpens : noticeStillOpens;
    if (options.homes) {
      const homes = options.homes.homeClients();
      // A menu action has no home id. It still has to name the exact engine, task and session.
      const id = homeId ?? [...homes].find(([, client]) => opens(target, client.state))?.[0];
      const client = id && homes.get(id);
      if (!client || !opens(target, client.state) || !options.homes.useBotHome(id)) return;
      homeId = id;
    } else if (origin === "menu" && !opens(target, options.current())) return;
    pending = { target, homeId, origin, pairing: options.current().connection.pairingId };
    options.chosen(late);
  };

  const targetOf = (notice: RequestNotice): NoticeTarget => ({
    gatewayId: notice.gatewayId,
    botId: notice.botId,
    taskKey: notice.taskKey,
    sessionId: notice.sessionId,
    card: notice.card,
    ...(notice.requestId === undefined ? {} : { requestId: notice.requestId }),
  });
  const stateOf = (notice: RequestOf): NoticeState | undefined =>
    options.homes ? options.homes.homeClients().get(notice.homeId ?? "")?.state : options.current();
  const pairingOf = (notice: RequestOf) => stateOf(notice)?.connection.pairingId;
  /** Whether a request waits no more, or its computer is no longer one of the app's. */
  const settled = (each: RequestOf) => {
    const state = stateOf(each);
    if (!state) return !listed?.includes(each.homeId ?? "");
    return requestSettled(each, state) || (mac && noticeRead(each, state));
  };
  const samePairing = (notice: RequestNotice) =>
    !("resultPairing" in notice) || notice.resultPairing === pairingOf(notice);
  const canOpen = (notice: RequestNotice) => {
    const state = stateOf(notice);
    return state !== undefined && samePairing(notice) && noticeStillOpens(targetOf(notice), state);
  };
  // A request from an earlier launch opens its chat only once known to be open. The window
  // comes with the click alone: a later list can still confirm a waiting choice.
  const chooseOnceRead = (notice: RequestNotice, earlier: boolean, rest: RequestNotice[] = []) => {
    if (stopped) return;
    dropChoice();
    // The window that comes takes nothing chosen before this.
    pending = null;
    const state = stateOf(notice);
    if (state && noticeStillOpens(targetOf(notice), state)) {
      if (!earlier || noticeRequestOpen(notice, state))
        choose(targetOf(notice), notice.homeId, earlier ? "earlier" : "live");
      else options.comeForward?.();
      return;
    }
    const over = () => {
      const waited = waitingChoice;
      dropChoice();
      if (!waited) return;
      const next = waited.used || waited.away ? undefined : waited.rest.findLast(canOpen);
      if (next) choose(targetOf(next), next.homeId, "live", true);
      if (waited.seen && waited.notice.homeId) options.unreached?.(waited.notice.homeId);
    };
    const timer = options.setTimer(over, MAX_CHOICE_WAIT_MS);
    const seen = stateOf(notice) !== undefined;
    waitingChoice = { notice, rest, timer, seen, used: false, away: false, earlier };
    options.comeForward?.();
  };
  /** Whether `notice`'s computer is one of the app's that hasn't listed its tasks since it was lost. */
  const reconnects = (notice: RequestNotice) => {
    const state = options.homes && stateOf(notice);
    return state !== undefined && samePairing(notice) && rowsReadOn(state) === null;
  };
  /** Opens what `notice` is about, or waits a moment for its computer to be back. */
  const openNotice = (notice: RequestNotice) => {
    if (reconnects(notice)) return chooseOnceRead(notice, false);
    // Its chat is gone: nothing opens, also none chosen before it, and the window still comes.
    if (!stopped && !canOpen(notice)) {
      pending = null;
      options.comeForward?.();
    }
    choose(targetOf(notice), notice.homeId, "live");
  };
  /** The last of `results` whose chat isn't known to be gone, with those before it. */
  const leftOf = (results: RequestNotice[]) => {
    const at = results.findLastIndex((each) => canOpen(each) || reconnects(each));
    return at < 0 ? null : { notice: results[at]!, rest: results.slice(0, at) };
  };
  /** Opens what is left of `results`, the last first; with none, brings the window forward. */
  const openLeft = (results: RequestNotice[]) => {
    const left = leftOf(results);
    if (!left) return options.comeForward?.();
    // A result names no request: it opens by its chat alone.
    if (canOpen(left.notice)) return choose(targetOf(left.notice), left.notice.homeId, "live");
    chooseOnceRead(left.notice, false, left.rest);
  };
  /** What was waited for is gone: the next opens, or is waited for in what is left of the wait. */
  const openNext = ({ rest, used, away }: WaitingChoice) => {
    const left = used || away ? null : leftOf(rest);
    if (!left) return dropChoice();
    if (canOpen(left.notice))
      return choose(targetOf(left.notice), left.notice.homeId, "live", true);
    Object.assign(waitingChoice!, left);
  };
  /** What waits opens if it still asks, on the same engine; a computer removed ends the wait. */
  const openWaitingChoice = () => {
    if (!waitingChoice) return;
    const { notice, rest, seen, used, away, earlier } = waitingChoice;
    const state = stateOf(notice);
    if (!state) {
      if (seen) openNext(waitingChoice);
      return;
    }
    if (!samePairing(notice)) return openNext(waitingChoice);
    waitingChoice.seen = true;
    const { gatewayId } = state.connection;
    if (gatewayId !== null && gatewayId !== notice.gatewayId) return openNext(waitingChoice);
    if (rowsReadOn(state) === null) return;
    if (rest.length > 0 && !canOpen(notice)) return openNext(waitingChoice);
    dropChoice();
    if (used || away) return;
    if (earlier ? !noticeRequestOpen(notice, state) : requestSettled(notice, state)) return;
    choose(targetOf(notice), notice.homeId, earlier ? "earlier" : "live", true);
  };
  const done = (kept: Kept) => {
    kept.gone = true;
    forget(kept);
    ending.delete(kept);
    systemClosed.delete(kept);
  };
  const chosen = (kept: Kept) => {
    if (kept.choice.spent) return;
    done(kept);
    kept.choice.spent = true;
    if (kept.earlier) return chooseOnceRead(kept.notice, kept.notice.requestId !== undefined);
    // On macOS one the system closed is no longer here for `withdraw` when its request settles.
    const state = mac ? stateOf(kept.notice) : undefined;
    if (state && requestSettled(kept.notice, state)) return;
    openNotice(kept.notice);
  };

  const show = (notice: HomeNotice) => {
    if (stopped || unread || deviceOff()) return;
    // The chat may have been read during the wait to see whether the run failed.
    const state = stateOf(notice);
    if (!state || (mac && noticeRead(notice, state))) return;
    const request = requestIdOf(notice);
    if (request !== undefined) {
      toldAt.delete(request);
      toldAt.set(request, options.now());
      if (toldAt.size > MAX_REQUESTS_KEPT) toldAt.delete(toldAt.keys().next().value!);
    }
    if (!room(notice)) {
      waiting.push(notice);
      if (waiting.length > MAX_NOTICES_SHOWN) waiting.shift();
      return;
    }
    // One request, one notification: an earlier launch's gives way to this one.
    for (const each of shown.filter(
      (one) => request !== undefined && one.earlier && requestIdOf(one.notice) === request,
    )) {
      forget(each);
      each.choice.spent = true;
      each.handle!.close();
    }
    const id = mac ? notificationIdOf(notice, `${launch}:${(idsMade += 1)}`) : undefined;
    const choice: Choice = { spent: false };
    if (id !== undefined) keepChoice(id, choice);
    // The events can come before `show` returns.
    // A new notification starts with no close of its own, whatever was meant for an earlier one.
    const kept: Kept = {
      handle: null,
      up: !windows,
      made: false,
      gone: false,
      choice,
      closing: false,
      id,
      earlier: false,
      left: false,
      notice,
    };
    const handle = options.system.show(
      { title: notice.title, body: notice.body, ...(id === undefined ? {} : { id }) },
      {
        chosen: () => chosen(kept),
        shown: () => {
          kept.up = true;
          kept.made = true;
          // Made after the host stopped, or once this one was to close (its request no longer
          // waits, or it was past the limit): closed now that a close reaches it.
          if (kept.closing || (stopped && !kept.left)) {
            done(kept);
            close(kept);
          }
          if (stopped) return;
          setSystem("on");
          next();
        },
        failed: () => {
          done(kept);
          if (stopped) return;
          deliveryFailed();
          next();
        },
        closed: () => {
          if (windows) return;
          done(kept);
          if (mac && !kept.choice.spent && notice.card !== null) watchClosed(kept);
        },
      },
    );
    if (handle === null || kept.gone) return;
    kept.handle = handle;
    shown.push(kept);
    trim();
  };

  // The one computer question that can open by itself. It can also go away while we wait.
  let earlyOwn: (() => void) | null = null;
  /**
   * One about the app itself, no bot or task: under this device's own switch and quiet hours, and
   * only while no window has the keyboard. What it returns takes it away; null for none shown.
   */
  const showOwn = (body: string, chosen: () => void): (() => void) | null => {
    if (stopped || silent() || options.focused()) return null;
    if (unread) {
      let closeLater: (() => void) | null = null;
      const later = () => {
        closeLater = showOwn(body, chosen);
      };
      earlyOwn = later;
      return () => {
        if (earlyOwn === later) earlyOwn = null;
        closeLater?.();
      };
    }
    const id = mac ? `${OWN_ID}${randomUUID()}` : undefined;
    let handle: { close(): void } | null = null;
    let [made, over, gone, spent] = [false, false, false, false];
    const end = () => {
      over = true;
      own.delete(end);
      // One not made yet is closed once it is (`shown`): a close now would miss it.
      if (made && !gone) close({ handle, id });
    };
    const done = () => {
      gone = true;
      own.delete(end);
    };
    // The events can come before `show` returns.
    handle = options.system.show(
      { title: "Clawtrate", body, ...(id !== undefined && { id }) },
      {
        chosen: () => {
          done();
          if (over || spent || stopped) return;
          spent = true;
          chosen();
        },
        shown: () => {
          made = true;
          if (over) close({ handle, id });
          else setSystem("on");
        },
        failed: () => {
          done();
          if (!stopped) deliveryFailed();
        },
        // On Windows a banner that goes leaves its toast in Action Center.
        closed: () => {
          if (!windows) done();
        },
      },
    );
    if (handle === null || gone) return null;
    own.add(end);
    return end;
  };

  // On macOS, Windows and Linux a question's or an approval's notification goes once its request
  // no longer waits in the home it came from (`requestSettled`): answered here or on another
  // device, refused, withdrawn, or its task moved past it. Only that one, by its own handle; on
  // macOS one still waiting its turn is never shown, and on Windows it is still shown in its turn
  // (#3625). One not made yet is closed once it is (`shown`): a close before then misses it. On
  // Windows a toast whose banner went to Action Center is still kept, and Electron closes it with
  // `Remove`, out of Action Center, once it has heard the banner go; a close in the moment before
  // it hears is `Hide`, and the toast stays there. On Linux the close takes it out of the
  // notification service's list or history, unless the service has said it closed it. Elsewhere
  // nothing is closed on answer.
  const withdraw = (id: string, state: NoticeState) => {
    if (!mac && !windows && !linux) return;
    const settled = (notice: RequestOf) =>
      notice.homeId === id && (requestSettled(notice, state) || (mac && noticeRead(notice, state)));
    if (mac)
      for (let at = waiting.length - 1; at >= 0; at -= 1)
        if (settled(waiting[at]!)) waiting.splice(at, 1);
    takeAway(shown.filter((each) => settled(each.notice)));
    for (const kept of systemClosed) {
      const { notice } = kept;
      const unnamed = notice.requestId === undefined && notice.homeId === id;
      if (settled(notice) || (unnamed && noticeTaskOver(notice, state))) endClosed(kept);
    }
  };

  // After a forced quit a reply can still be there too. Wait for its computer's own task list.
  // A removal can finish before the launch's one history read. Keep it only until that read ends.
  let removedWhileReading = mac && options.system.delivered ? new Set<string>() : null;
  const keepDelivered = (delivered: DeliveredNotification[]) => {
    const removed = removedWhileReading;
    removedWhileReading = null;
    const earlier: Kept[] = [];
    for (const handle of delivered) {
      const notice = noticeIn(handle.id);
      if (notice === null) continue;
      // Shown by this launch while it looked: macOS may give its click to either.
      const own = shown.find((each) => each.id === handle.id);
      if (!own && removed?.has(notice.homeId ?? "")) {
        handle.close();
        continue;
      }
      if (stopped) continue;
      const kept: Kept = own ?? {
        handle,
        up: true,
        made: true,
        gone: false,
        choice: choices.get(handle.id) ?? {
          spent: handle.id === options.openedWith || handle.id.includes(launch),
        },
        closing: false,
        id: handle.id,
        earlier: true,
        left: false,
        notice,
      };
      handle.onChosen(() => chosen(kept));
      if (own !== undefined) continue;
      earlier.push(kept);
      // Followed as this one from here on.
      for (const each of systemClosed) if (each.choice === kept.choice) systemClosed.delete(each);
    }
    if (stopped) return;
    shown.unshift(...earlier);
    for (const [id, { state }] of notifiers) withdraw(id, state);
    trim();
  };

  // Whether a notification stays in Notification Center when the app quits, on macOS: one whose
  // request still waits then, on a computer this app knows, for the next launch to close or open.
  // Only a question that needs its running bot goes when the app stops that bot.
  const outlivesQuit = (notice: RequestNotice) =>
    mac &&
    requestIdOf(notice) !== undefined &&
    (!options.homes || options.homes.homeClients().has(notice.homeId ?? "")) &&
    (notice.card === "question"
      ? !notice.endsWithRun || options.joined === true || notice.gatewayId !== options.ownEngine
      : options.ownEngine != null && notice.gatewayId !== options.ownEngine);

  // Quiet hours are read from the clock at the moment a notification would be shown.
  const clockSaysQuiet = () => inQuietHours(quiet, new Date(options.now()));
  const notifiers = new Map<
    string,
    { notifier: Notifier; state: NoticeState; read: WaitingRead | undefined }
  >();
  /**
   * What waits on the computer `id` as `state` has it. Its tasks read on another connection than
   * before: what waits there now and didn't then was asked while it couldn't be reached, and no
   * event says so. A first read of a computer in this launch tells nothing of the kind.
   */
  const waitingRead = (
    last: WaitingRead | undefined,
    id: string,
    state: NoticeState,
  ): WaitingRead | undefined => {
    const at = state.discovery.tasksRead;
    if (at == null || rowsReadOn(state) === null) return last;
    const known = last?.at.gatewayId === at.gatewayId ? last : undefined;
    const again = known?.at.target !== at.target || known.at.connectedAt !== at.connectedAt;
    if (known && !again && known.tasks === state.tasksByBot) return known;
    const ids = new Set(
      (waitingNotices(state) ?? []).map(({ notice }) => requestIdOf({ ...notice, homeId: id })!),
    );
    const missed = new Set(
      [...ids].filter(
        (each) => known?.missed.has(each) || (known && again && !known.ids.has(each)),
      ),
    );
    if (known && again && missed.size > 0) oweMissed();
    return { at, tasks: state.tasksByBot, ids, missed };
  };
  // Keep notices, never a history of whole states. The ordinary notifier still sees
  // the new baseline, without arming one delayed completion per task before the read.
  type EarlyNotice = TaskNotice & { homeId: string; pairing: string | undefined };
  const early: EarlyNotice[] = [];
  const viewOf = (id: string) => {
    const current = !id || options.current().botHomeId === id;
    return {
      enabled: !deviceOff(),
      onScreenBot: current ? showing : null,
      onScreenTask: current ? showingTask : null,
      calling: current ? calling : null,
      focused: options.focused(),
      ...settingsNow(id),
      quiet: clockSaysQuiet(),
      now: options.now(),
      ...(options.clock && { clock: options.clock() }),
    };
  };
  const update = (id: string, state: NoticeState, live: boolean) => {
    const last = notifiers.get(id);
    if (last?.state === state) return;
    if (unread && live && last) {
      for (const notice of noticesBetween(last.state, state, viewOf(id))) {
        early.push({ ...notice, homeId: id, pairing: state.connection.pairingId });
        if (early.length > MAX_REQUESTS_KEPT) early.shift();
      }
    }
    const notifier =
      last?.notifier ??
      createNotifier({
        view: () => viewOf(id),
        settling: (key) => options.settling?.(key) ?? false,
        show: (notice) => show({ ...notice, homeId: id }),
        setTimer: options.setTimer,
        clearTimer: options.clearTimer,
      });
    notifiers.set(id, { notifier, state, read: waitingRead(last?.read, id, state) });
    notifier.update(state, live && !unread);
    withdraw(id, state);
  };

  // What waits is said once when something comes on again by the clock (#5081) or quiet hours end
  // (#95), and nothing silences this device any more: one notification, of what notifies by the
  // person's settings then and was silent before. Turned on by hand, nothing is said.
  const silent = () => deviceOff() || clockSaysQuiet();
  const owe = (ended: Omit<Owed, "due">) => {
    owed = {
      since: Math.min(ended.since, owed?.since ?? ended.since),
      all: ended.all || owed?.all === true,
      quiets: [...(owed?.quiets ?? []), ...ended.quiets],
      bots: [...new Set([...(owed?.bots ?? []), ...ended.bots])].slice(-MAX_NOTIFICATIONS_OFF),
      tasks: [
        ...(owed?.tasks ?? []).filter((each) => !ended.tasks.some((one) => sameTask(one, each))),
        ...ended.tasks,
      ].slice(-MAX_TASK_NOTIFY_CHOICES),
      due: "not yet",
    };
    sayIn(SAY_WAITING_MS, "all answered");
  };
  const sayIn = (ms: number, due: Owed["due"]) => {
    if (sayTimer !== null) options.clearTimer(sayTimer);
    sayTimer = options.setTimer(() => {
      sayTimer = null;
      if (owed === null) return;
      owed.due = due;
      sayWaiting();
      if (owed && owed.due === "all answered")
        sayIn(SAY_WAITING_BY_MS - SAY_WAITING_MS, "any answered");
    }, ms);
  };
  // What came while a computer couldn't be reached goes with what is owed already, at its moment.
  const oweMissed = () => {
    const alone = owed === null;
    owe({ since: options.now(), all: false, quiets: [], bots: [], tasks: [] });
    if (alone) sayIn(SAY_MISSED_MS, "any answered");
  };
  /** `of`: the computers it was said for; what was missed on any other is said once that is back. */
  const oweNothing = (of?: string[]) => {
    for (const [id, { read }] of notifiers) if (!of || of.includes(id)) read?.missed.clear();
    owed = null;
    if (sayTimer !== null) options.clearTimer(sayTimer);
    sayTimer = null;
  };
  /** What waits on each computer, by its home's id; null for one that hasn't answered. */
  const waitingNow = () => {
    const states: [string, NoticeState][] = options.homes
      ? [...options.homes.homeClients()].map(([id, client]) => [id, client.state])
      : [["", options.current()]];
    return states.map(([homeId, state]) => ({ homeId, state, things: waitingNotices(state) }));
  };
  const sayWaiting = () => {
    if (owed === null || owed.due === "not yet" || stopped || unread) return;
    if (silent()) {
      // The end of that has its own moment.
      owed.due = "not yet";
      return;
    }
    const homes = waitingNow();
    const answered = homes.flatMap(({ things, ...home }) => (things ? [{ ...home, things }] : []));
    // With none answered in time, the first that does says it.
    if (answered.length < (owed.due === "all answered" ? homes.length : 1)) return;
    const { since, all, quiets, bots, tasks: ended } = owed;
    const missed = new Set(
      answered.flatMap(({ homeId }) => [...(notifiers.get(homeId)?.read?.missed ?? [])]),
    );
    oweNothing(answered.map(({ homeId }) => homeId));
    // In front of the person, the window shows what waits.
    if (options.focused()) return;
    const silenced = (homeId: string, listed: NoticeState["bots"], { notice }: WaitingNotice) => {
      const { gatewayId, botId, taskKey, sessionId } = notice;
      const task = { gatewayId, taskKey, sessionId };
      if (!notifies({ ...notice, homeId })) return false;
      // It came after the end, and had its own.
      if ((toldAt.get(requestIdOf({ ...notice, homeId })!) ?? -Infinity) >= since) return false;
      return (
        all ||
        missed.has(requestIdOf({ ...notice, homeId })!) ||
        ended.some((each) => sameTask(each, task)) ||
        (bots.some((key) => inHome(key, homeId, listed).includes(botId)) &&
          !tasks.some((each) => sameTask(each, task)))
      );
    };
    const news = answered.flatMap(({ homeId, state, things }) => {
      const first = things.filter((thing) => silenced(homeId, state.bots, thing));
      return first.length === 0 ? [] : [{ homeId, things, first }];
    });
    // What routines did meanwhile goes into the same one, the latest last.
    const ran = answered
      .flatMap(({ homeId, state }) =>
        routinesEnded(state, quiets).map((end) => ({
          ...end,
          notice: { ...end.notice, homeId },
        })),
      )
      .filter(({ notice }) => notifies(notice))
      .sort((a, b) => a.at - b.at);
    const [only, ...more] = news.flatMap(({ homeId, first }) =>
      first.map(({ notice }) => ({ ...notice, homeId })),
    );
    // Open the latest failure first, then other failures, then the latest success.
    const failed = ran.filter(({ notice }) => notice.event === "failed");
    const routines = [...ran.filter(({ notice }) => notice.event !== "failed"), ...failed].map(
      ({ notice }) => notice,
    );
    if (only === undefined) {
      const newest = failed.at(-1) ?? ran.at(-1);
      if (newest === undefined) return;
      // A brief alone says so itself, by its name.
      if (ran.length === 1 && newest.brief && newest.notice.event === "finished")
        show(newest.notice);
      else showSeveral([], news.length, routines);
      return;
    }
    // Count requests on the computers that answered.
    const said =
      more.length === 0 && ran.length === 0
        ? [only]
        : news.flatMap(({ homeId, things }) => things.map(({ notice }) => ({ ...notice, homeId })));
    for (const { homeId } of news)
      notifiers.get(homeId)?.notifier.told(said.filter((each) => each.homeId === homeId));
    // An earlier one stays while something waits that this one doesn't cover.
    endSeveral((each) => said.some((one) => requestIdOf(one) === requestIdOf(each)));
    if (more.length === 0 && ran.length === 0) {
      takeAway(shown.filter((each) => requestIdOf(each.notice) === requestIdOf(only)));
      show(only);
      return;
    }
    showSeveral(said, news.length, routines);
  };
  const showSeveral = (requests: RequestOf[], computers: number, routines: HomeNotice[] = []) => {
    const failed = routines.filter((notice) => notice.event === "failed").length;
    const words = waitingWords(requests.length, computers, {
      failed,
      finished: routines.length - failed,
    });
    const one: Several = {
      requests,
      routines: routines.map((notice) => ({ ...notice, resultPairing: pairingOf(notice) })),
      alone: requests.length === 0,
      from: [...requests, ...routines].map((notice) => ({ notice, pairing: pairingOf(notice) })),
      end: () => {},
    };
    const end = showOwn(words, () => {
      several = several.filter((each) => each !== one);
      dropChoice();
      // The window that comes takes nothing chosen before this.
      pending = null;
      if (routines.length === 0 || !one.requests.every(settled)) return options.showWaiting?.();
      openLeft(one.routines);
    });
    if (end === null) return;
    several.push(Object.assign(one, { end }));
    if (several.length > MAX_NOTICES_SHOWN) several.shift()!.end();
  };
  const endSeveral = (covered?: (each: RequestOf) => boolean) => {
    several = several.filter((one) => {
      // An answer or a read already seen stays so through a disconnect or another reply.
      one.requests = one.requests.filter((each) => !settled(each));
      if (mac) one.routines = one.routines.filter((each) => !settled(each));
      const stays =
        !one.from.some(({ notice, pairing }) => stateOf(notice) && pairingOf(notice) !== pairing) &&
        ((one.routines.length > 0 && (mac || !covered || one.alone)) ||
          one.requests.some((each) => !covered?.(each)));
      if (!stays) one.end();
      return stays;
    });
  };
  // A client can go away during a failed removal. Only losing the computer from
  // the list as well ends its notifications. A first list proves no removal.
  let listed: readonly string[] | undefined;
  const forgetHome = (id: string) => {
    removedWhileReading?.add(id);
    for (let at = waiting.length - 1; at >= 0; at--)
      if (waiting[at]!.homeId === id) waiting.splice(at, 1);
    // What came before the switches were read goes too.
    for (let at = early.length - 1; at >= 0; at--)
      if (early[at]!.homeId === id) early.splice(at, 1);
    const leaving = shown.filter((each) => each.notice.homeId === id);
    takeAway(leaving);
    // Electron's close can miss a banner already in Action Center before the close event arrives.
    if (windows && options.system.removeToasts) {
      const tags = leaving.flatMap(({ handle }) => (handle?.tag ? [handle.tag] : []));
      if (tags.length) options.system.removeToasts(tags);
    }
    for (const kept of systemClosed) if (kept.notice.homeId === id) endClosed(kept);
    if (pending?.homeId === id) pending = null;
    if (waitingChoice?.notice.homeId === id) dropChoice();
    next();
  };
  let showingHome: string | undefined;
  const follow = (state: NoticeState, live: boolean) => {
    if (stopped) {
      // The app is quitting: one left for it still goes if its request stops waiting meanwhile.
      if (!options.homes) withdraw("", state);
      else for (const [id, client] of options.homes.homeClients()) withdraw(id, client.state);
      return;
    }
    const bound = bindSwitches();
    if (bound) keep();
    const { botHomeId: focused, bots } = options.current();
    // A replacement on a background computer changes its bell in the sidebar too.
    const homes = options.homes?.homeClients();
    const changed = (home: string | undefined, now: NoticeState["bots"]) => {
      const before = notifiers.get(home ?? "")?.state.bots;
      if (before === now) return false;
      const differs = (key: string) =>
        inHome(key, home, before ?? []).length !== inHome(key, home, now).length;
      return off.some(differs) || forAWhile.bots.some(({ id }) => differs(id));
    };
    if (
      bound ||
      focused !== showingHome ||
      changed(focused, bots) ||
      (homes && [...homes].some(([id, client]) => id !== focused && changed(id, client.state.bots)))
    ) {
      showingHome = focused;
      if (!unread) options.changed(snapshot());
    }
    if (!homes) {
      update("", state, live);
      openWaitingChoice();
      sayWaiting();
      endSeveral();
      return;
    }
    for (const [id, { notifier }] of notifiers) {
      if (homes.has(id)) continue;
      notifier.stop();
      notifiers.delete(id);
      if (!windows) for (const kept of ending) if (kept.notice.homeId === id) ending.delete(kept);
    }
    const current = options.current().botHomes?.map((home) => home.id) ?? [...homes.keys()];
    for (const id of listed ?? []) if (!homes.has(id) && !current.includes(id)) forgetHome(id);
    listed = current;
    for (const [id, client] of homes) update(id, client.state, client.handlingEvent());
    openWaitingChoice();
    sayWaiting();
    endSeveral();
  };

  // One notice at most. Check the switches, the exact session and what still
  // needs an answer again, as each can have changed while the file was unread.
  const sayAfterRead = () => {
    const computerAsk = earlyOwn;
    earlyOwn = null;
    const held = early.splice(0);
    if (silent()) return;
    const requests = new Map<string, EarlyNotice>();
    let latest: HomeNotice | undefined;
    for (const notice of held) {
      const id = notice.homeId;
      const here = notifiers.get(id);
      const state = options.homes ? stateOf(notice) : here?.state;
      if (!here || !state || state.connection.pairingId !== notice.pairing) continue;
      if (!noticeStillOpens(notice, state) || !notifies(notice)) continue;
      const view = viewOf(id);
      // As `noticesBetween`: another chat of the bot on screen still asks or fails, never finishes.
      if (
        view.focused &&
        view.onScreenBot === notice.botId &&
        (view.onScreenTask === notice.taskKey || notice.event === "finished")
      )
        continue;
      const task = state.tasksByBot[notice.botId]?.find((each) => each.key === notice.taskKey);
      if (!task) continue;
      if (notice.card !== null) {
        if (requestSettled(notice, state)) continue;
        if (
          notice.requestId === undefined &&
          (task.status !== "waiting" || task.waitingFor !== notice.card)
        )
          continue;
        here.notifier.told([notice]);
        requests.set(requestIdOf(notice) ?? JSON.stringify([id, notice.taskKey]), notice);
      } else {
        const run = task.status === "waiting" && !task.asking?.live ? task.lastRun : task;
        if (
          notice.event === "finished" &&
          (run?.status !== "done" ||
            view.calling === notice.taskKey ||
            options.settling?.(notice.taskKey))
        )
          continue;
        // The time limit's end is told as a failure too (`noticeEvent`).
        const outOfTime = task.status === "stopped" && task.endedAs === "time-limit";
        if (
          notice.event === "failed" &&
          !lastRunFailed(task) &&
          run?.status !== "failed" &&
          !outOfTime
        )
          continue;
        latest = notice;
      }
    }
    const asked = [...requests.values()];
    // A pause or quiet hours that ended while away already owe one summary
    // of these requests. Let it include what ran during quiet hours too.
    if (owed?.all && asked.some((notice) => notice.requestId !== undefined)) return;
    if (asked.length > 1) showSeveral(asked, new Set(asked.map((notice) => notice.homeId)).size);
    else if (asked[0]) show(asked[0]);
    else if (computerAsk) computerAsk();
    else if (latest) show(latest);
  };

  const takeSettings = (settings: NotificationSettings) => {
    enabled = settings.enabled;
    off = settings.off;
    tasks = settings.tasks;
    quiet = settings.quiet;
    forAWhile = settings.forAWhile ?? NONE_FOR_A_WHILE;
    if (settings.offFrom !== undefined) offFrom = settings.offFrom;
    if (settings.quietSaid !== undefined) quietSaid = settings.quietSaid;
    if (deviceOff()) waiting.splice(0);
    watchEnds();
  };

  // While anything is off for a while or quiet hours are on, the clock is looked at when the next end
  // is due, and at least every `LOOK_AT_ENDS_MS`: a timer stands still while the computer sleeps, and
  // a clock can be set. What is over is off no more from that moment on (`standing`); the look tells
  // the window, and takes it out of the file.
  const watchEnds = () => {
    if (lookAtEnds !== null) options.clearTimer(lookAtEnds);
    lookAtEnds = null;
    const now = options.now();
    const hours = quietEnds(quiet, new Date(now));
    const kept = countOf(forAWhile);
    if (stopped || (kept === 0 && hours === null)) return;
    const left = standing(forAWhile, now);
    const ends = [left.device ?? [], left.bots, left.tasks, hours?.next ?? []]
      .flat()
      .map((each) => (typeof each === "number" ? each : each.until));
    const next = countOf(left) < kept ? 0 : Math.min(...ends) - now;
    lookAtEnds = options.setTimer(look, Math.min(next, LOOK_AT_ENDS_MS));
  };
  /** Whether anything ended by the clock since the last look; what waits is then to be said, if `say`. */
  const takeEnds = (say: boolean): boolean => {
    const now = options.now();
    const left = standing(forAWhile, now);
    // A clock that has been set back since: nothing ended later than now.
    quietSaid = Math.min(quietSaid, now);
    const { began, last } = quietEnds(quiet, new Date(now)) ?? { began: 0, last: 0 };
    const quietOver = last > quietSaid;
    if (!quietOver && countOf(left) === countOf(forAWhile)) return false;
    const device = left.device === null ? forAWhile.device : null;
    const bots = forAWhile.bots.filter((each) => !left.bots.includes(each));
    const tasks = forAWhile.tasks.filter((each) => !left.tasks.includes(each));
    const ends = [
      quietOver ? last : [],
      device ?? [],
      [...bots, ...tasks].map((each) => each.until),
    ];
    const quiets = [
      // Turned on in the middle of them, from then.
      quietOver ? { from: Math.max(began, quietSaid), to: last } : [],
      device === null ? [] : { from: offFrom, to: device },
    ].flat();
    if (say)
      owe({
        since: Math.min(...ends.flat()),
        all: quietOver || device !== null,
        quiets,
        bots: bots.map(({ id }) => id),
        tasks,
      });
    forAWhile = left;
    if (quietOver) quietSaid = last;
    return true;
  };
  const look = () => {
    lookAtEnds = null;
    // In its turn: a change being written would put back what is over.
    switching = switching
      .then(() => {
        if (!stopped && takeEnds(true)) keepEnds();
      })
      // Whatever goes wrong here, the clock is looked at again and the next press is taken.
      .catch(() => {})
      .then(watchEnds);
  };
  // What is over is over also when the file can't be written: a next launch finds it over too.
  const keepEnds = () => {
    keep();
    options.changed(snapshot());
  };
  const keep = () => void change((now) => now).catch(() => {});
  /**
   * The settings of a file just read, and what ended while the app was closed: with a window the
   * person has what waits before them. Until when quiet hours are dealt with is kept from the
   * first start on, or a file from an app before that would never say so.
   */
  const takeFile = (settings: NotificationSettings) => {
    savedAt = hasUndated(settings.off, settings.forAWhile ?? NONE_FOR_A_WHILE)
      ? (settings.offSavedAt ?? savedAt)
      : undefined;
    takeSettings(settings);
    const bound = bindSwitches();
    const ended = takeEnds(options.startedAway === true);
    if (bound || ended || (quiet.on && settings.quietSaid === undefined)) keep();
  };

  // The window may open on time even if the file never answers. Only a successful
  // read, including a missing file on first launch, lets notifications through.
  let loadedNow: () => void = () => {};
  const ready = new Promise<void>((resolve) => (loadedNow = resolve));
  const signalReady = () => {
    if (readySent) return;
    readySent = true;
    options.clearTimer(deadline);
    loadedNow();
  };
  const deadline = options.setTimer(signalReady, MAX_NOTIFICATION_READ_MS);
  // All presses share one read. A late answer still counts, even after a press gave up.
  let reading: Promise<void> | null = null;
  let quietRead = 0;
  const readFile = () =>
    (reading ??= options.file
      .read((time) => {
        savedAt = time;
      })
      .then(readNotificationFile)
      .then(
        (settings) => {
          reading = null;
          if (!stopped) {
            const shown = quiet;
            unread = false;
            takeFile(settings);
            if (readySent && !sameQuiet(shown, quiet)) quietRead += 1;
            // A home first seen before the read still needs its first snapshot.
            if (readySent || showingHome !== undefined) options.changed(snapshot());
            sayAfterRead();
            sayWaiting();
          }
          signalReady();
        },
        () => {
          reading = null;
          signalReady();
        },
      ));
  const tryRead = async () => {
    let timer: unknown;
    const late = new Promise<void>(
      (past) => (timer = options.setTimer(past, MAX_NOTIFICATION_READ_MS)),
    );
    await Promise.race([readFile(), late]);
    options.clearTimer(timer);
  };
  void readFile();

  if (mac) {
    options.system.delivered?.().then(keepDelivered, () => {
      removedWhileReading = null;
    });
    const opened = options.openedWith ? noticeIn(options.openedWith) : null;
    if (opened) chooseOnceRead(opened, opened.requestId !== undefined);
  }

  // The change under way; the next one starts after it.
  let switching: Promise<unknown> = Promise.resolve();
  // Presses by count. Those up to `refused` came while a read ran past its limit: refused at once.
  let presses = 0;
  let refused = 0;
  /**
   * One change of the settings, each from the one before it: two quick presses keep both, and
   * their writes never share the file aside. Kept in the file first, then taken; a write that
   * fails changes nothing, and doesn't stop the next. `next` gives null for no change. While the
   * file is unread, a press waits up to `MAX_NOTIFICATION_READ_MS` for a read of it, and is
   * refused when that read fails or runs past it; past it, so are the presses waiting behind it.
   */
  const change = (
    next: (now: NotificationSettings) => NotificationSettings | null,
  ): Promise<NotificationsSnapshot> => {
    const press = (presses += 1);
    const done = switching.then(async () => {
      if (unread && press > refused) {
        await tryRead();
        if (unread && reading) refused = presses;
      }
      if (unread) throw new Error(NOTIFICATIONS_UNREAD);
      // What ended before the press is over first, or the press would take it out unsaid.
      if (takeEnds(true)) keepEnds();
      const now = { enabled, off, quiet, tasks, quietSaid, offFrom };
      const settings = next(withForAWhile(now, forAWhile));
      if (settings !== null) {
        if (
          savedAt !== undefined &&
          hasUndated(settings.off, settings.forAWhile ?? NONE_FOR_A_WHILE)
        )
          settings.offSavedAt = savedAt;
        await options.file.write(notificationFileText(settings));
        const before = silent();
        savedAt = settings.offSavedAt;
        takeSettings(settings);
        // A computer may have sent its first list during this write.
        if (bindSwitches()) keep();
        // Turned on by hand: the person is at it, and nothing is said of what waited.
        if (before && !silent()) oweNothing();
        options.changed(snapshot());
      }
      return snapshot();
    });
    switching = done.catch(() => {});
    return done;
  };

  /** The bots off once `id` is on or off in the home `homeId`; null when it is that already. */
  const offAfter = (off: string[], id: string, on: boolean, homeId: string | undefined) => {
    const key = botKey(id, homeId);
    if (!on && (off.includes(key) || off.includes(id))) return null;
    // A replacement uses the same slot in the bounded file.
    const slot = withoutTime(key);
    const next = off.filter((each) => withoutTime(each) !== slot && each !== id);
    if (on && next.length === off.length) return null;
    if (!on) next.push(key);
    else if (homeId && off.includes(id) && options.homes) {
      for (const other of options.homes.homeClients().keys())
        if (other !== homeId) next.push(`${other}:${id}`);
    }
    return next;
  };
  const botKey = (id: string, homeId: string | undefined) => (homeId ? `${homeId}:${id}` : id);

  /** `now` with one off until `until`, or no longer off for a while (null); its switches as they are. */
  const withEnd = (
    now: NotificationSettings,
    what: "device" | { key: string } | { task: NotifyTask },
    until: number | null,
  ): NotificationSettings => {
    // What is over by now goes with it.
    const kept = standing(now.forAWhile ?? NONE_FOR_A_WHILE, options.now());
    if (what === "device") {
      // Another end keeps the start.
      const from = kept.device === null ? { ...now, offFrom: options.now() } : now;
      return withForAWhile(from, { ...kept, device: until });
    }
    if ("key" in what) {
      const slot = withoutTime(what.key);
      const bots = kept.bots.filter(({ id }) => withoutTime(id) !== slot);
      if (until !== null) bots.push({ id: what.key, until });
      if (now.off.length + bots.length > MAX_NOTIFICATIONS_OFF)
        throw new Error("Too many bots have notifications off on this device.");
      return withForAWhile(now, { ...kept, bots });
    }
    const tasks = kept.tasks.filter((each) => !sameTask(each, what.task));
    if (until !== null) tasks.push({ ...what.task, until });
    if (tasksKept(now.tasks, tasks) > MAX_TASK_NOTIFY_CHOICES) throw new Error(TASK_CHOICES_FULL);
    return withForAWhile(now, { ...kept, tasks });
  };

  /**
   * `now` with `what` off until `until`: a bot of the home `homeId`, or a task `state` lists. A task's
   * own setting stays where it is on, or is as `on` says.
   */
  const paused = (
    now: NotificationSettings,
    what: OffWhat,
    until: number,
    { homeId, state, on }: { homeId: string | undefined; state: NoticeState; on?: boolean },
  ): NotificationSettings => {
    if (what === "device") return withEnd({ ...now, enabled: true }, what, until);
    if ("botId" in what) {
      const id = switchId(what.botId, state.bots);
      const off = offAfter(now.off, id, true, homeId) ?? now.off;
      return withEnd({ ...now, off }, { key: botKey(id, homeId) }, until);
    }
    const { task } = what;
    if (!notifyTaskListed(task, state))
      throw new Error("That task isn't listed on the gateway connected now.");
    const own = on ?? now.tasks.find((each) => sameTask(each, task))?.on === true;
    const others = now.tasks.filter((each) => !sameTask(each, task));
    const tasks = own ? [...others, { ...task, on: true }] : others;
    return withEnd({ ...now, tasks }, what, until);
  };

  /** A bot's switch in the home `homeId`; it ends a bot's off for a while too. */
  const switchBot = (botId: string, on: boolean, homeId: string | undefined) => {
    const id = switchId(botId, botsOf(homeId));
    const key = botKey(id, homeId);
    return change((now) => {
      const next = offAfter(now.off, id, on, homeId);
      const ends = now.forAWhile?.bots.some((each) => each.id === key) === true;
      if (next === null && !ends) return null;
      return withEnd({ ...now, off: next ?? now.off }, { key }, null);
    });
  };

  return {
    ready,
    /** The person chose the menu's row: it opens only what it named, while that still waits. */
    choose: (target: NoticeTarget) => choose(target, undefined, "menu"),
    /** The bots of the home `homeId` whose switch is off, whichever home the window shows. */
    offIn: (homeId: string): readonly { id: string; until: number | null }[] => [
      ...offFor(homeId).map((id) => ({ id, until: null })),
      ...offNow(homeId).bots,
    ],
    /** A bot's switch in any home the app is connected to, for a bot asked from here (#3873). */
    setBotIn: (homeId: string, botId: string, on: boolean) => switchBot(botId, on, homeId),
    /** One off until a moment, a bot or a task of any home (#5081); `on` is a task's own setting then. */
    setOffUntilIn: (
      { id, state }: { id: string; state: NoticeState },
      what: OffWhat,
      until: number,
      on?: boolean,
    ) =>
      change((now) =>
        paused(now, what, until, { homeId: id, state, ...(on !== undefined && { on }) }),
      ),
    /** Each new state of the engine; `live` when a gateway event made it (`createNotifier`). */
    update(state: NoticeState, live: boolean): void {
      follow(state, live);
    },
    /** A retry reads only. It never replaces an unreadable file with the defaults. */
    async get(retry = false): Promise<NotificationsSnapshot> {
      await ready;
      if (retry && unread && !stopped) await tryRead();
      return snapshot();
    },
    /** Notifications on this device as a whole: kept in the file first, leaving bots, tasks and quiet hours as they were. */
    async setEnabled(rawOn: unknown): Promise<NotificationsSnapshot> {
      if (typeof rawOn !== "boolean") throw new Error("invalid notification switch");
      return change((now) =>
        now.enabled === rawOn && (now.forAWhile?.device ?? null) === null
          ? null
          : withEnd({ ...now, enabled: rawOn }, "device", null),
      );
    },
    /** A bot's switch: kept in the file first, then taken; a write that fails changes nothing. */
    async setBot(rawId: unknown, rawOn: unknown, homeId?: unknown): Promise<NotificationsSnapshot> {
      const id = parseBotId(rawId);
      if (id === null || typeof rawOn !== "boolean" || homeId !== options.current().botHomeId)
        throw new Error("invalid notification switch");
      return switchBot(id, rawOn, options.current().botHomeId);
    },
    /** Quiet hours, from the window: taken only whole and valid (F-203). */
    async setQuiet(raw: unknown): Promise<NotificationsSnapshot> {
      const next = parseQuietHours(raw);
      if (next === null) throw new Error("invalid quiet hours");
      const seen = quietRead;
      return change((now) => {
        if (quietRead !== seen)
          throw new Error("Your saved quiet hours just loaded. Check them and try again.");
        return { ...now, quiet: next, quietSaid: options.now() };
      });
    },
    /**
     * A task's own setting (F-367): taken only for a task the engine lists now, read on the
     * connection open now of the gateway it names. At the bound a new one is refused, and no
     * earlier one is dropped. `state` is the home's it is in, the one the window shows otherwise.
     */
    async setTask(
      rawTask: unknown,
      rawChoice: unknown,
      state?: NoticeState,
    ): Promise<NotificationsSnapshot> {
      const task = parseNotifyTask(rawTask);
      if (task === null || (rawChoice !== "bot" && rawChoice !== "on" && rawChoice !== "off"))
        throw new Error("invalid task notification setting");
      return change((now) => {
        if (!notifyTaskListed(task, state ?? options.current()))
          throw new Error("That task isn't listed on the gateway connected now.");
        const others = now.tasks.filter((each) => !sameTask(each, task));
        const had = now.tasks.find((each) => sameTask(each, task));
        const ends = now.forAWhile?.tasks.some((each) => sameTask(each, task)) === true;
        const same = rawChoice === "bot" ? had === undefined : had?.on === (rawChoice === "on");
        if (same) return ends ? withEnd(now, { task }, null) : null;
        const next =
          rawChoice === "bot" ? others : [...others, { ...task, on: rawChoice === "on" }];
        return withEnd({ ...now, tasks: next }, { task }, null);
      });
    },
    /**
     * One off for a while (#5081), by this device's clock: over its switch, which says what it is
     * afterwards. One that was off is on then, and a task follows its bot. A bot is one of the home the
     * window shows, and a task one listed there, as for their switches.
     */
    async setOffFor(
      rawWhat: unknown,
      rawFor: unknown,
      homeId?: unknown,
    ): Promise<NotificationsSnapshot> {
      const what = parseOffWhat(rawWhat);
      const offFor = parseOffFor(rawFor);
      const state = options.current();
      const { botHomeId } = state;
      if (what === null || offFor === null) throw new Error("invalid end for notifications");
      if (what !== "device" && "botId" in what && homeId !== botHomeId)
        throw new Error("invalid notification switch");
      return change((now) => {
        const until = offUntil(offFor, new Date(options.now()), now.quiet);
        // A moment the window said that has passed by now, or that no choice makes.
        if (!stillOff(until, options.now())) throw new Error("That end has passed.");
        return paused(now, what, until, { homeId: botHomeId, state });
      });
    },
    /** The bot whose conversation is on screen, from the window; anything else is none. */
    showing(raw: unknown): void {
      const now = raw === null ? null : parseBotId(raw);
      // The person went to another bot: what they chose before no longer takes them away from it.
      if (now !== null && showing !== null && now !== showing && waitingChoice)
        waitingChoice.used = true;
      showing = now;
    },
    atChat(key: string): void {
      if (!mac) return;
      const state = options.current();
      takeAway(
        shown.filter(
          ({ notice }) =>
            notice.event === "finished" &&
            notice.unreadThrough === undefined &&
            notice.taskKey === key &&
            (!notice.homeId || notice.homeId === state.botHomeId) &&
            noticeStillOpens(notice, state),
        ),
      );
    },
    showOwn,
    /** The person did something in the window, or a link took them somewhere: a choice stays theirs. */
    used(): void {
      if (waitingChoice) waitingChoice.used = true;
    },
    /** Whether the window has the keyboard: they went to another app, or are back. */
    inFront(on: boolean): void {
      if (waitingChoice) waitingChoice.away = !on;
      if (on && system !== "on") checkSetting();
    },
    /** The task that conversation is, from the window; anything else is none. */
    showingTask(raw: unknown): void {
      showingTask = raw === null ? null : parseNotifyId(raw, MAX_NOTIFY_TASK_ID_CHARS);
    },
    /** The task the window has a call on, from the window; anything else is none. */
    calling(raw: unknown): void {
      calling = raw === null ? null : parseNotifyId(raw, MAX_NOTIFY_TASK_ID_CHARS);
    },
    /** The notification the person chose, once, while it still names that very task. */
    take(): NoticeTarget | null {
      if (!pending) return null;
      const { target, homeId, origin, pairing } = pending;
      pending = null;
      const state = options.current();
      if (homeId && state.botHomeId !== homeId) return null;
      if (state.connection.pairingId !== pairing) return null;
      if (origin === "menu") return menuStillOpens(target, state) ? target : null;
      if (
        origin === "earlier"
          ? !noticeRequestOpen(target, state)
          : mac && requestSettled(target, state)
      )
        return null;
      return noticeStillOpens(target, state) ? target : null;
    },
    /**
     * The app quits: on macOS a waiting request's notification is left (`outlivesQuit`), and every
     * other is closed. Gives the ids of those left now, since Electron takes them out as its
     * process ends unless they are kept (`loadNotices`); asked again, those still left.
     */
    stop(): string[] {
      const left = () => shown.flatMap((each) => (each.left && each.id ? [each.id] : []));
      if (stopped) {
        removeLate();
        return left();
      }
      stopped = true;
      if (lookAtEnds !== null) options.clearTimer(lookAtEnds);
      oweNothing();
      dropChoice();
      early.length = 0;
      earlyOwn = null;
      waiting.splice(0);
      for (const end of [...own]) end();
      for (const { notifier } of notifiers.values()) notifier.stop();
      notifiers.clear();
      // One not made yet is closed once it is (`shown`): a close now would miss it.
      for (const kept of shown.filter((each) => each.up)) {
        kept.left = outlivesQuit(kept.notice);
        if (kept.left) continue;
        forget(kept);
        close(kept);
      }
      return left();
    },
  };
}

export type DesktopNotifier = ReturnType<typeof startNotifications>;

/**
 * Follow the engine: its state as it is now first, taken in silently (a subscription doesn't
 * replay it), then each new state, live when a gateway event made it.
 */
export function followEngine<State extends NoticeState>(
  notifications: Pick<DesktopNotifier, "update">,
  engine: {
    readonly state: State;
    store: { subscribe(listener: (state: State) => void): () => void };
    handlingEvent(): boolean;
  },
): () => void {
  notifications.update(engine.state, false);
  return engine.store.subscribe((state) => notifications.update(state, engine.handlingEvent()));
}

/**
 * The channels the window uses. Each answers only the app's own page (`fromAppPage`):
 * anything else gets nothing and changes nothing.
 */
export function serveNotifications<Caller>(
  notifications: DesktopNotifier,
  fromAppPage: (caller: Caller) => boolean,
  ipc: {
    handle(channel: string, answer: (caller: Caller, ...args: unknown[]) => unknown): void;
    on(channel: string, listen: (caller: Caller, ...args: unknown[]) => void): void;
  },
  openSystem: () => Promise<boolean> = async () => false,
): void {
  ipc.handle("clawtrate:notifications:system", (caller) =>
    fromAppPage(caller) ? openSystem() : null,
  );
  ipc.handle("clawtrate:notifications:get", (caller, retry) =>
    fromAppPage(caller) ? notifications.get(retry === true) : null,
  );
  ipc.handle("clawtrate:notifications:enabled", (caller, on) =>
    fromAppPage(caller) ? notifications.setEnabled(on) : null,
  );
  ipc.handle("clawtrate:notifications:set", (caller, botId, on, homeId) =>
    fromAppPage(caller) ? notifications.setBot(botId, on, homeId) : null,
  );
  ipc.handle("clawtrate:notifications:quiet", (caller, quiet) =>
    fromAppPage(caller) ? notifications.setQuiet(quiet) : null,
  );
  ipc.handle("clawtrate:notifications:task", (caller, task, choice) =>
    fromAppPage(caller) ? notifications.setTask(task, choice) : null,
  );
  ipc.handle("clawtrate:notifications:off-for", (caller, what, offFor, homeId) =>
    fromAppPage(caller) ? notifications.setOffFor(what, offFor, homeId) : null,
  );
  ipc.on("clawtrate:notifications:showing", (caller, botId, taskKey) => {
    if (!fromAppPage(caller)) return;
    notifications.showing(botId);
    notifications.showingTask(taskKey);
  });
  ipc.on("clawtrate:notifications:calling", (caller, taskKey) => {
    if (fromAppPage(caller)) notifications.calling(taskKey);
  });
  ipc.handle("clawtrate:notifications:take", (caller) =>
    fromAppPage(caller) ? notifications.take() : null,
  );
}

/**
 * The switches' file in the app's settings folder: read whole only when it is an ordinary file
 * small enough, and never written larger than it may be read, nor anywhere but its own place.
 */
export function notificationFileAt(path: string): NotificationFile {
  const staged = `${path}.partial`;
  return {
    // Only a missing file means first start. Never follow a link or wait on a pipe.
    async read(modified) {
      let file;
      try {
        file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return null;
        throw error;
      }
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > MAX_NOTIFICATION_FILE_BYTES)
          throw new Error(NOTIFICATIONS_UNREAD);
        modified?.(Math.floor(info.mtimeMs));
        return await file.readFile("utf8");
      } finally {
        await file.close();
      }
    },
    // Written aside, then moved over the file: a write cut short never leaves half a file. The
    // staged file is made new each time: whatever is at its place, a link included, is removed
    // without being followed, and the new one is made only if nothing is there.
    async write(text) {
      const bytes = Buffer.from(text, "utf8");
      if (bytes.length > MAX_NOTIFICATION_FILE_BYTES)
        throw new Error("Too many notification settings are kept on this device.");
      await rm(staged, { force: true });
      await writeFile(staged, bytes, { flag: "wx", mode: 0o600 });
      await rename(staged, path);
    },
  };
}

/**
 * The file of an app that was copied to another Mac with its engine (#7319). What it has of this
 * computer's bots and chats is by the ids of the first Mac's engine: each of `ids` is taken for its
 * new one, `once`, as that Mac can be another computer in the list from then on.
 */
export function notificationsOfCopy(
  file: NotificationFile,
  once: { added(): boolean; mark(): boolean },
  ids: readonly (readonly [from: string, to: string])[],
): NotificationFile {
  return {
    write: (text) => file.write(text),
    async read(modified) {
      let savedAt: number | undefined;
      const text = await file.read((time) => {
        savedAt = time;
        modified?.(time);
      });
      if (text === null || once.added()) return text;
      const moved = ids.reduce((so, [from, to]) => so.replaceAll(from, to), text);
      // This write gives the file a new time: the one it had is kept in it, for a bot's switch
      // that has no time of its own yet.
      const kept =
        savedAt === undefined
          ? moved
          : notificationFileText({ offSavedAt: savedAt, ...readNotificationFile(moved) });
      try {
        if (moved !== text) await file.write(kept);
        once.mark();
      } catch {
        // Not written: they count for this start, and the next one moves them again.
      }
      return moved;
    },
  };
}
