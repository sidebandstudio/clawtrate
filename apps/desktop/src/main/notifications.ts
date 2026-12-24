// System notifications from the desktop host (docs/design/notifications.md). The events come from
// core (`createNotifier`); this keeps each bot's switch, quiet hours and the tasks' own settings in
// a small file of this device's, learns the system's answer from each notification it shows, and
// holds the one the person chose until the window takes it. The system's own notification is
// behind `SystemNotifier`, so a test uses a stand-in and never shows a real one.

import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, rm, writeFile } from "node:fs/promises";
import type { Notification as ElectronNotification } from "electron";
import {
  createNotifier,
  inQuietHours,
  MAX_NOTICES_SHOWN,
  MAX_NOTIFICATION_FILE_BYTES,
  MAX_NOTIFICATION_READ_MS,
  MAX_NOTIFICATIONS_OFF,
  MAX_NOTIFY_BOT_ID_CHARS,
  MAX_NOTIFY_GATEWAY_ID_CHARS,
  MAX_NOTIFY_TASK_ID_CHARS,
  MAX_TASK_NOTIFY_CHOICES,
  noticeStillOpens,
  notifyTaskListed,
  offUntil,
  QUIET_HOURS_DEFAULT,
  requestSettled,
  stillOff,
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
  type SystemNotifications,
  type TaskNotice,
  type TaskNotifyChoice,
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
  ): { close(): void } | null;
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

/** What names the request a question's or an approval's notification is about. */
type RequestOf = Pick<
  HomeNotice,
  "homeId" | "gatewayId" | "botId" | "taskKey" | "sessionId" | "requestId"
>;

/** A request, with the card choosing its notification opens. */
type RequestNotice = RequestOf & Pick<HomeNotice, "card">;

const REQUEST_ID = "clawtrate-request:";
/** What the id of one about the app itself starts with in Notification Center (`showOwn`). */
const OWN_ID = "clawtrate-own:";

const partsOf = (notice: RequestOf) => [
  notice.homeId ?? "",
  notice.gatewayId,
  notice.botId,
  notice.taskKey,
  notice.sessionId,
  notice.requestId,
];

/** What names `notice`'s request, here; none for a notice with no request. */
const requestIdOf = (notice: RequestOf): string | undefined =>
  notice.requestId === undefined ? undefined : REQUEST_ID + JSON.stringify(partsOf(notice));

/**
 * The id a question's or an approval's notification has in Notification Center: its request, by ids
 * alone, and a part of its own, so closing one never takes another for the same request.
 */
const notificationIdOf = (notice: RequestNotice): string | undefined =>
  notice.requestId === undefined
    ? undefined
    : REQUEST_ID + JSON.stringify([...partsOf(notice), notice.card, randomUUID()]);

/** What a notification's id is made of, in the order `notificationIdOf` puts it. */
type IdParts = [
  homeId: string,
  gatewayId: string,
  botId: string,
  taskKey: string,
  sessionId: string,
  requestId: string,
  card: string,
  own: string,
];

/** The request a notification's id names (`notificationIdOf`); null for any other notification. */
function requestIn(id: string): RequestNotice | null {
  if (!id.startsWith(REQUEST_ID)) return null;
  let parts: unknown;
  try {
    parts = JSON.parse(id.slice(REQUEST_ID.length));
  } catch {
    return null;
  }
  if (!Array.isArray(parts) || parts.length !== 8) return null;
  if (!parts.every((part) => typeof part === "string")) return null;
  const [homeId, gatewayId, botId, taskKey, sessionId, requestId, card] = parts as IdParts;
  if (card !== "question" && card !== "approval") return null;
  return { homeId, gatewayId, botId, taskKey, sessionId, requestId, card };
}

/**
 * A notification kept for its choice; `up` once it may be closed to make room, `made` once the
 * system has said it made it.
 */
type Kept = {
  handle: { close(): void } | null;
  up: boolean;
  made: boolean;
  gone: boolean;
  /**
   * Closed the moment it is made: this notification alone, never another for the same request.
   * On macOS a close before the system has delivered a notification misses it, and on Windows a
   * close before the toast is made.
   */
  closing: boolean;
  /** Its id in Notification Center, for a question's or an approval's on macOS. */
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
 * The system's notifications through Electron's. `asked` keeps that one with an id was shown:
 * looking in Notification Center makes macOS ask whether Clawtrate may notify, so a launch looks
 * only once an earlier one has shown such a notification, and the question comes when it always did.
 */
export function electronNotifier(
  Notification: typeof ElectronNotification,
  asked: { added(): boolean; mark(): boolean },
): SystemNotifier {
  let marked = false;
  return {
    show(text, events) {
      // No notifications on this system: `show` would do nothing and say nothing.
      if (!Notification.isSupported()) return null;
      const shown = new Notification(text);
      shown.on("click", events.chosen);
      shown.on("show", events.shown);
      shown.on("failed", events.failed);
      shown.on("close", events.closed);
      shown.show();
      if (text.id !== undefined && !marked) marked = asked.mark();
      return { close: () => shown.close() };
    },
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
  read(): Promise<string | null>;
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

/** Untrusted, from the renderer: an hour, tomorrow morning or a time of day; null for anything else. */
export function parseOffFor(raw: unknown): OffFor | null {
  return raw === "hour" || raw === "morning" ? raw : parseClockTime(raw);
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
  quiet: QuietHours;
  tasks: TaskNotifyChoice[];
  forAWhile?: OffForAWhile;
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
 * The settings as the file has them, each field on its own: a field that is missing, unknown, of
 * the wrong kind or out of range is as its default (or left out, for a bot id or a task's
 * entry), never the whole file. A missing, damaged or too long file is the defaults: notifications
 * on, every bot on, quiet hours off, no task's own setting. An older file without `enabled` reads
 * as on. What is off for a while has fields an app from before it leaves out, so there it is on.
 */
export function readNotificationFile(text: string | null): NotificationSettings {
  const settings: NotificationSettings = {
    enabled: true,
    off: [],
    quiet: QUIET_HOURS_DEFAULT,
    tasks: [],
  };
  if (text === null || text.length > MAX_NOTIFICATION_FILE_BYTES) return settings;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return settings;
  }
  const { enabled, off, quiet, tasks, until, offFor } = (value ?? {}) as Record<string, unknown>;
  const forAWhile: OffForAWhile = { device: parseEnd(until), bots: [], tasks: [] };
  if (typeof enabled === "boolean") settings.enabled = enabled;
  if (Array.isArray(off))
    for (const raw of off) {
      const id = parseBotKey(raw);
      if (id !== null && !settings.off.includes(id) && settings.off.length < MAX_NOTIFICATIONS_OFF)
        settings.off.push(id);
    }
  if (Array.isArray(offFor))
    for (const raw of offFor) {
      const { bot, until } = (raw ?? {}) as Record<string, unknown>;
      const [id, end] = [parseBotKey(bot), parseEnd(until)];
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

/** A bot as the file names it: its id, after its home's id and a colon where it is one home's. */
const parseBotKey = (raw: unknown): string | null =>
  typeof raw === "string" && /^[a-f0-9]{32}:/.test(raw) && parseBotId(raw.slice(33))
    ? raw
    : parseBotId(raw);

/** How many tasks the file has an entry for: one with a setting and an end has one. */
const tasksKept = (tasks: readonly NotifyTask[], ended: readonly NotifyTask[]): number =>
  tasks.length + ended.filter((each) => !tasks.some((own) => sameTask(own, each))).length;

/** The bots switched off, as the file has them: none when it is missing, damaged or too long. */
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
  return JSON.stringify({
    enabled: settings.enabled,
    off: settings.off,
    quiet: settings.quiet,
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
    ...(bots.length > 0 && { offFor: bots.map(({ id, until }) => ({ bot: id, until })) }),
  });
}

/** Refused at the bound: the earlier choices stay, and none is dropped to make room. */
export const TASK_CHOICES_FULL = `Only ${MAX_TASK_NOTIFY_CHOICES} tasks can have their own notification setting on this device.`;

const platformOf = (platform: string): NotificationsSnapshot["platform"] =>
  platform === "darwin" || platform === "win32" ? platform : "other";

/**
 * At most this many question and approval notifications are kept past the bound, on macOS, and at
 * most this many are held to be closed once made (`ending`).
 */
export const MAX_REQUESTS_KEPT = 64;

/**
 * How long the choice of an earlier launch's notification waits for its computer to answer this
 * one, in milliseconds; past it nothing opens, so the window never moves long after the click.
 */
export const MAX_CHOICE_WAIT_MS = 15_000;

/** How often, and how far apart in milliseconds, a closed notification is looked for again. */
export const LATE_LOOKS = 4;
export const LATE_LOOK_MS = 1_000;

/** The longest between two looks at the clock while something is off for a while, in milliseconds. */
export const LOOK_AT_ENDS_MS = 60_000;

export function startNotifications(options: {
  system: SystemNotifier;
  file: NotificationFile;
  platform: string;
  /** The app's window has the keyboard. */
  focused(): boolean;
  /** The engine's state as it is now. */
  current(): NoticeState & { botHomeId?: string };
  homes?: {
    homeClients(): ReadonlyMap<string, { readonly state: NoticeState; handlingEvent(): boolean }>;
    useBotHome(id: string): boolean;
  };
  /**
   * The engine that stops when the app quits, by its id: an approval there closes with it. Absent,
   * every approval's notification closes at a quit.
   */
  ownEngine?: string | null;
  /** The notification that opened the app, by its id: macOS took it out of Notification Center. */
  openedWith?: string | null;
  /** This device's clock, in milliseconds: quiet hours go by it, in its own time zone. */
  now(): number;
  /** Whether a task's end is still being checked. */
  settling?(taskKey: string): boolean;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** The switches or the system's answer changed. */
  changed(snapshot: NotificationsSnapshot): void;
  /** The person chose a notification: bring the window forward; it takes the target. */
  chosen(): void;
}) {
  let enabled = true;
  let off: string[] = [];
  let quiet: QuietHours = QUIET_HOURS_DEFAULT;
  // At most `MAX_TASK_NOTIFY_CHOICES`; a choice beyond it is refused.
  let tasks: TaskNotifyChoice[] = [];
  // What is off for a while, as kept: `offNow` has what of it still stands.
  let forAWhile = NONE_FOR_A_WHILE;
  let lookAtEnds: unknown = null;
  let system: SystemNotifications = "unknown";
  let showing: string | null = null;
  let calling: string | null = null;
  let pending: { target: NoticeTarget; homeId: string | undefined } | null = null;
  let loaded = false;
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
  const mac = platform === "darwin";
  // Older switches apply to every home until the person changes one.
  const inHome = (key: string, homeId: string | undefined): string[] => {
    const colon = key.indexOf(":");
    if (colon < 0) return [key];
    return key.slice(0, colon) === homeId ? [key.slice(colon + 1)] : [];
  };
  const offFor = (homeId: string | undefined) => off.flatMap((id) => inHome(id, homeId));
  /** What is off for a while now, its bots those of the home `homeId`, by their ids there. */
  const offNow = (homeId: string | undefined): OffForAWhile => {
    const now = standing(forAWhile, options.now());
    const bots = now.bots.flatMap(({ id, until }) =>
      inHome(id, homeId).map((bot) => ({ id: bot, until })),
    );
    return { ...now, bots };
  };
  /** Off on this device as a whole, for a while or until it is turned on. */
  const deviceOff = () => !enabled || standing(forAWhile, options.now()).device !== null;
  const snapshot = (): NotificationsSnapshot => {
    const { botHomeId } = options.current();
    const now = offNow(botHomeId);
    return {
      enabled,
      off: offFor(botHomeId),
      system,
      platform,
      quiet,
      tasks: [...tasks],
      ...(countOf(now) > 0 && { forAWhile: now }),
    };
  };
  const setSystem = (next: SystemNotifications) => {
    if (system === next) return;
    system = next;
    options.changed(snapshot());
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
  // it; a home's go with that home.
  const ending = new Set<Kept>();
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
      oldest.handle!.close();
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
    for (const kept of outside.slice(0, Math.max(0, outside.length - MAX_REQUESTS_KEPT))) {
      forget(kept);
      if (kept.made) close(kept);
      else endWhenMade(kept);
    }
  };
  const next = () => {
    while (waiting.length > 0 && room(waiting[0]!)) show(waiting.shift()!);
  };

  // The choice of an earlier launch's notification, made before its computer answered this launch:
  // the latest alone, opened once it can be, let go after `MAX_CHOICE_WAIT_MS`.
  let waitingChoice: { notice: RequestNotice; timer: unknown } | null = null;
  const dropChoice = () => {
    if (waitingChoice) options.clearTimer(waitingChoice.timer);
    waitingChoice = null;
  };

  // A menu choice uses the same handoff even when the system shows no notifications.
  const choose = (target: NoticeTarget, homeId?: string) => {
    if (stopped) return;
    dropChoice();
    if (options.homes) {
      const homes = options.homes.homeClients();
      // A menu action has no home id. It still has to name the exact engine, task and session.
      const id =
        homeId ?? [...homes].find(([, client]) => noticeStillOpens(target, client.state))?.[0];
      const client = id && homes.get(id);
      if (!client || !noticeStillOpens(target, client.state) || !options.homes.useBotHome(id))
        return;
      homeId = id;
    }
    pending = { target, homeId };
    options.chosen();
  };

  const targetOf = (notice: RequestNotice): NoticeTarget => ({
    gatewayId: notice.gatewayId,
    botId: notice.botId,
    taskKey: notice.taskKey,
    sessionId: notice.sessionId,
    card: notice.card,
    ...(notice.requestId === undefined ? {} : { requestId: notice.requestId }),
  });
  const canOpen = (notice: RequestNotice) => {
    const state = options.homes
      ? options.homes.homeClients().get(notice.homeId ?? "")?.state
      : options.current();
    return state !== undefined && noticeStillOpens(targetOf(notice), state);
  };
  const chooseOnceRead = (notice: RequestNotice) => {
    if (stopped) return;
    if (canOpen(notice)) return choose(targetOf(notice), notice.homeId);
    dropChoice();
    waitingChoice = { notice, timer: options.setTimer(dropChoice, MAX_CHOICE_WAIT_MS) };
  };
  const openWaitingChoice = () => {
    if (waitingChoice && canOpen(waitingChoice.notice)) chooseOnceRead(waitingChoice.notice);
  };
  const done = (kept: Kept) => {
    kept.gone = true;
    forget(kept);
    ending.delete(kept);
  };
  const chosen = (kept: Kept) => {
    done(kept);
    if (kept.earlier) chooseOnceRead(kept.notice);
    else choose(targetOf(kept.notice), kept.notice.homeId);
  };

  const show = (notice: HomeNotice) => {
    if (stopped || deviceOff()) return;
    if (notice.homeId && !options.homes?.homeClients().has(notice.homeId)) return;
    if (!room(notice)) {
      waiting.push(notice);
      if (waiting.length > MAX_NOTICES_SHOWN) waiting.shift();
      return;
    }
    // One request, one notification: an earlier launch's gives way to this one.
    const request = requestIdOf(notice);
    for (const each of shown.filter((one) => one.earlier && requestIdOf(one.notice) === request)) {
      forget(each);
      each.handle!.close();
    }
    const id = mac ? notificationIdOf(notice) : undefined;
    // The events can come before `show` returns.
    // A new notification starts with no close of its own, whatever was meant for an earlier one.
    const kept: Kept = {
      handle: null,
      up: !windows,
      made: false,
      gone: false,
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
          setSystem("off");
          next();
        },
        closed: () => {
          if (!windows) done(kept);
        },
      },
    );
    if (handle === null || kept.gone) return;
    kept.handle = handle;
    shown.push(kept);
    trim();
  };

  // On macOS and Windows a question's or an approval's notification goes once its request no
  // longer waits in the home it came from (`requestSettled`): answered here or on another device,
  // refused, withdrawn, or its task moved past it. Only that one, by its own handle; on macOS one
  // still waiting its turn is never shown, and on Windows it is still shown in its turn (#3625).
  // One not made yet is closed once it is (`shown`): a close before then misses it. On Windows a
  // toast whose banner went to Action Center is still kept, and Electron closes it with `Remove`,
  // out of Action Center, once it has heard the banner go; a close in the moment before it hears
  // is `Hide`, and the toast stays there. Elsewhere nothing is closed on answer.
  const withdraw = (id: string, state: NoticeState) => {
    if (!mac && !windows) return;
    const settled = (notice: RequestOf) => notice.homeId === id && requestSettled(notice, state);
    if (mac)
      for (let at = waiting.length - 1; at >= 0; at -= 1)
        if (settled(waiting[at]!)) waiting.splice(at, 1);
    for (const kept of shown.filter((each) => settled(each.notice))) {
      forget(kept);
      if (kept.made) close(kept);
      else endWhenMade(kept);
    }
  };

  // What is still in Notification Center from an earlier launch, on macOS: a question's or an
  // approval's is kept as one this launch shows, so it goes once its request no longer waits,
  // however late its computer's tasks are read. Any other notification is left as it is.
  const keepDelivered = (delivered: DeliveredNotification[]) => {
    if (stopped) return;
    const earlier: Kept[] = [];
    for (const handle of delivered) {
      const notice = requestIn(handle.id);
      if (notice === null) continue;
      // Shown by this launch while it looked: macOS may give its click to either.
      const own = shown.find((each) => each.id === handle.id);
      const kept: Kept = own ?? {
        handle,
        up: true,
        made: true,
        gone: false,
        closing: false,
        id: handle.id,
        earlier: true,
        left: false,
        notice,
      };
      handle.onChosen(() => chosen(kept));
      if (own === undefined) earlier.push(kept);
    }
    shown.unshift(...earlier);
    for (const [id, { state }] of notifiers) withdraw(id, state);
    keepRequests();
  };

  // Whether a notification stays in Notification Center when the app quits, on macOS: one whose
  // request still waits then, on a computer this app knows, for the next launch to close or open. A
  // question outlives a restart of its engine; an approval doesn't, so one on the engine that stops
  // with the app goes.
  const outlivesQuit = (notice: RequestNotice) =>
    mac &&
    requestIdOf(notice) !== undefined &&
    (!options.homes || options.homes.homeClients().has(notice.homeId ?? "")) &&
    (notice.card === "question" ||
      (options.ownEngine != null && notice.gatewayId !== options.ownEngine));

  // Quiet hours are read from the clock at the moment a notification would be shown.
  const clockSaysQuiet = () => inQuietHours(quiet, new Date(options.now()));
  const notifiers = new Map<string, { notifier: Notifier; state: NoticeState }>();
  const update = (id: string, state: NoticeState, live: boolean) => {
    const last = notifiers.get(id);
    if (last?.state === state) return;
    const notifier =
      last?.notifier ??
      createNotifier({
        view: () => {
          const current = !id || options.current().botHomeId === id;
          const now = offNow(id);
          return {
            enabled: !deviceOff(),
            onScreenBot: current ? showing : null,
            calling: current ? calling : null,
            focused: options.focused(),
            off: [...offFor(id), ...now.bots.map((bot) => bot.id)],
            // Off for a while goes before the task's own setting, which is what it is afterwards.
            tasks: [...now.tasks.map((task) => ({ ...task, on: false })), ...tasks],
            quiet: clockSaysQuiet(),
          };
        },
        settling: (key) => options.settling?.(key) ?? false,
        show: (notice) => show({ ...notice, homeId: id }),
        setTimer: options.setTimer,
        clearTimer: options.clearTimer,
      });
    notifiers.set(id, { notifier, state });
    notifier.update(state, live);
    withdraw(id, state);
  };
  let showingHome: string | undefined;
  const follow = (state: NoticeState, live: boolean) => {
    if (stopped) {
      // The app is quitting: one left for it still goes if its request stops waiting meanwhile.
      if (!options.homes) withdraw("", state);
      else for (const [id, client] of options.homes.homeClients()) withdraw(id, client.state);
      return;
    }
    if (!options.homes) {
      update("", state, live);
      openWaitingChoice();
      return;
    }
    const focused = options.current().botHomeId;
    if (focused !== showingHome) {
      showingHome = focused;
      options.changed(snapshot());
    }
    const homes = options.homes.homeClients();
    for (const [id, { notifier }] of notifiers) {
      if (homes.has(id)) continue;
      notifier.stop();
      notifiers.delete(id);
      for (const kept of ending) if (kept.notice.homeId === id) ending.delete(kept);
    }
    for (const [id, client] of homes) update(id, client.state, client.handlingEvent());
    openWaitingChoice();
  };

  const takeSettings = (settings: NotificationSettings) => {
    enabled = settings.enabled;
    off = settings.off;
    tasks = settings.tasks;
    quiet = settings.quiet;
    forAWhile = settings.forAWhile ?? NONE_FOR_A_WHILE;
    if (deviceOff()) waiting.splice(0);
    watchEnds();
  };

  // While anything is off for a while, the clock is looked at when the next end is due, and at least
  // every `LOOK_AT_ENDS_MS`: a timer stands still while the computer sleeps, and a clock can be set.
  // What is over is off no more from that moment on (`standing`); the look tells the window, and
  // takes it out of the file.
  const watchEnds = () => {
    if (lookAtEnds !== null) options.clearTimer(lookAtEnds);
    lookAtEnds = null;
    const kept = countOf(forAWhile);
    if (stopped || kept === 0) return;
    const now = options.now();
    const left = standing(forAWhile, now);
    const ends = [left.device ?? [], left.bots, left.tasks]
      .flat()
      .map((each) => (typeof each === "number" ? each : each.until));
    const next = countOf(left) < kept ? 0 : Math.min(...ends) - now;
    lookAtEnds = options.setTimer(look, Math.min(next, LOOK_AT_ENDS_MS));
  };
  const look = () => {
    lookAtEnds = null;
    if (stopped) return;
    if (countOf(standing(forAWhile, options.now())) === countOf(forAWhile)) return watchEnds();
    change((now) => {
      const kept = now.forAWhile ?? NONE_FOR_A_WHILE;
      return withForAWhile(now, standing(kept, options.now()));
    }).catch(() => {
      // Its file wasn't written: what is over is over all the same, here and at the next launch.
      if (stopped) return;
      forAWhile = standing(forAWhile, options.now());
      options.changed(snapshot());
      watchEnds();
    });
  };

  // Nothing is compared until the switches are read: a bot switched off stays off from the start.
  // A state that comes meanwhile is the one the first after it is compared with, silently. A
  // read that fails, or doesn't end within `MAX_NOTIFICATION_READ_MS`, leaves every bot on.
  let early: NoticeState | null = null;
  let loadedNow: () => void = () => {};
  const ready = new Promise<void>((resolve) => (loadedNow = resolve));
  const load = (text: string | null) => {
    if (loaded) return;
    loaded = true;
    options.clearTimer(deadline);
    takeSettings(readNotificationFile(text));
    if (early) follow(early, false);
    early = null;
    loadedNow();
  };
  const deadline = options.setTimer(() => load(null), MAX_NOTIFICATION_READ_MS);
  // The file is unread until a read of it succeeds: while the launch read is under way, after
  // it fails, and after one past its limit. A read that ends, however late, while it is unread
  // is taken then and shown. Only one read is under way at a time: a press after a failed read
  // starts the next (`change`), and one past its limit is waited on again, not read anew.
  let unread = true;
  let reading: Promise<void> | null = null;
  // The reads that changed quiet hours after the window could show the defaults. The window sends
  // quiet hours whole, so a press made before such a read would put back the times it showed.
  let quietRead = 0;
  const readFile = () =>
    (reading ??= options.file.read().then(
      (text) => {
        reading = null;
        unread = false;
        if (!loaded) {
          load(text);
          return;
        }
        const shown = quiet;
        takeSettings(readNotificationFile(text));
        if (!sameQuiet(shown, quiet)) quietRead += 1;
        options.changed(snapshot());
      },
      () => {
        reading = null;
        load(null);
      },
    ));
  void readFile();

  if (mac) {
    options.system.delivered?.().then(keepDelivered, () => {});
    const opened = options.openedWith ? requestIn(options.openedWith) : null;
    if (opened) chooseOnceRead(opened);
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
        let timer: unknown;
        const late = new Promise<void>(
          (past) => (timer = options.setTimer(past, MAX_NOTIFICATION_READ_MS)),
        );
        await Promise.race([readFile(), late]);
        options.clearTimer(timer);
        if (unread && reading) refused = presses;
      }
      if (unread)
        throw new Error("The notification settings saved on this device couldn't be read.");
      const settings = next(withForAWhile({ enabled, off, quiet, tasks }, forAWhile));
      if (settings !== null) {
        await options.file.write(notificationFileText(settings));
        takeSettings(settings);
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
    const muted = off.includes(key) || off.includes(id);
    if (muted === !on) return null;
    const next = off.filter((each) => each !== key && each !== id);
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
    if (what === "device") return withForAWhile(now, { ...kept, device: until });
    if ("key" in what) {
      const bots = kept.bots.filter(({ id }) => id !== what.key);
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

  return {
    ready,
    choose,
    /** Each new state of the engine; `live` when a gateway event made it (`createNotifier`). */
    update(state: NoticeState, live: boolean): void {
      if (loaded) follow(state, live);
      else early = state;
    },
    /** The switches and the system's answer, once the saved switches are read. */
    async get(): Promise<NotificationsSnapshot> {
      await ready;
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
      const { botHomeId } = options.current();
      const key = botKey(id, botHomeId);
      return change((now) => {
        const next = offAfter(now.off, id, rawOn, botHomeId);
        const ends = now.forAWhile?.bots.some((each) => each.id === key) === true;
        if (next === null && !ends) return null;
        return withEnd({ ...now, off: next ?? now.off }, { key }, null);
      });
    },
    /** Quiet hours, from the window: taken only whole and valid (F-203). */
    async setQuiet(raw: unknown): Promise<NotificationsSnapshot> {
      const next = parseQuietHours(raw);
      if (next === null) throw new Error("invalid quiet hours");
      const seen = quietRead;
      return change((now) => {
        if (quietRead !== seen)
          throw new Error("Your saved quiet hours just loaded. Check them and try again.");
        return { ...now, quiet: next };
      });
    },
    /**
     * A task's own setting (F-367): taken only for a task the engine lists now, read on the
     * connection open now of the gateway it names. At the bound a new one is refused, and no
     * earlier one is dropped.
     */
    async setTask(rawTask: unknown, rawChoice: unknown): Promise<NotificationsSnapshot> {
      const task = parseNotifyTask(rawTask);
      if (task === null || (rawChoice !== "bot" && rawChoice !== "on" && rawChoice !== "off"))
        throw new Error("invalid task notification setting");
      return change((now) => {
        if (!notifyTaskListed(task, options.current()))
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
      const { botHomeId } = options.current();
      if (what === null || offFor === null) throw new Error("invalid end for notifications");
      if (what !== "device" && "botId" in what && homeId !== botHomeId)
        throw new Error("invalid notification switch");
      return change((now) => {
        const until = offUntil(offFor, new Date(options.now()), now.quiet);
        if (what === "device") return withEnd({ ...now, enabled: true }, what, until);
        if ("botId" in what) {
          const off = offAfter(now.off, what.botId, true, botHomeId) ?? now.off;
          return withEnd({ ...now, off }, { key: botKey(what.botId, botHomeId) }, until);
        }
        if (!notifyTaskListed(what.task, options.current()))
          throw new Error("That task isn't listed on the gateway connected now.");
        const tasks = now.tasks.filter((each) => each.on || !sameTask(each, what.task));
        return withEnd({ ...now, tasks }, what, until);
      });
    },
    /** The bot whose conversation is on screen, from the window; anything else is none. */
    showing(raw: unknown): void {
      showing = raw === null ? null : parseBotId(raw);
    },
    /**
     * One about the app itself, no bot or task: under this device's own switch and quiet hours, and
     * only while no window has the keyboard. What it returns takes it away; null for none shown.
     */
    showOwn(body: string, chosen: () => void): (() => void) | null {
      if (stopped || !loaded || deviceOff() || options.focused() || clockSaysQuiet()) return null;
      const id = mac ? `${OWN_ID}${randomUUID()}` : undefined;
      let handle: { close(): void } | null = null;
      let [made, over, gone] = [false, false, false];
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
            if (!over && !stopped) chosen();
          },
          shown: () => {
            made = true;
            if (over) close({ handle, id });
            else setSystem("on");
          },
          failed: () => {
            done();
            if (!stopped) setSystem("off");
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
    },
    /** The task the window has a call on, from the window; anything else is none. */
    calling(raw: unknown): void {
      calling = raw === null ? null : parseNotifyId(raw, MAX_NOTIFY_TASK_ID_CHARS);
    },
    /** The notification the person chose, once, while it still names that very task. */
    take(): NoticeTarget | null {
      if (!pending) return null;
      const { target, homeId } = pending;
      pending = null;
      const state = options.current();
      if (homeId && state.botHomeId !== homeId) return null;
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
      dropChoice();
      early = null;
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
 * The eight channels the window uses. Each answers only the app's own page (`fromAppPage`):
 * anything else gets nothing and changes nothing.
 */
export function serveNotifications<Caller>(
  notifications: DesktopNotifier,
  fromAppPage: (caller: Caller) => boolean,
  ipc: {
    handle(channel: string, answer: (caller: Caller, ...args: unknown[]) => unknown): void;
    on(channel: string, listen: (caller: Caller, ...args: unknown[]) => void): void;
  },
): void {
  ipc.handle("clawtrate:notifications:get", (caller) =>
    fromAppPage(caller) ? notifications.get() : null,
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
  ipc.on("clawtrate:notifications:showing", (caller, botId) => {
    if (fromAppPage(caller)) notifications.showing(botId);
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
    // Opened without following a link and without waiting on a pipe; anything but an ordinary
    // file is as no file.
    async read() {
      let file;
      try {
        file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ELOOP") return null;
        throw error;
      }
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > MAX_NOTIFICATION_FILE_BYTES) return null;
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
