// System notifications from the desktop host (docs/design/notifications.md). The events come from
// core (`createNotifier`); this keeps each bot's switch, quiet hours and the tasks' own settings in
// a small file of this device's, learns the system's answer from each notification it shows, and
// holds the one the person chose until the window takes it. The system's own notification is
// behind `SystemNotifier`, so a test uses a stand-in and never shows a real one.

import { constants } from "node:fs";
import { lstat, open, rename, rm, writeFile } from "node:fs/promises";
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
  QUIET_HOURS_DEFAULT,
  taskNotifies,
  type ClockTime,
  type NoticeState,
  type NoticeTarget,
  type NotificationsSnapshot,
  type NotifyTask,
  type QuietHours,
  type ReadStamp,
  type SystemNotifications,
  type TaskNotice,
  type TaskNotifyChoice,
} from "@clawtrate/core";

/**
 * One system notification: shown at once; the events say what became of it. Null when the
 * system shows nothing and will say nothing of it, so nothing is kept for it.
 */
export type SystemNotifier = {
  show(
    text: { title: string; body: string },
    events: { chosen(): void; shown(): void; failed(): void; closed(): void },
  ): { close(): void } | null;
};

/** A notification kept for its choice; `up` once the system has made it. */
type Kept = { handle: { close(): void } | null; up: boolean; gone: boolean };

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

const sameTask = (a: NotifyTask, b: NotifyTask) =>
  a.gatewayId === b.gatewayId && a.taskKey === b.taskKey && a.sessionId === b.sessionId;

/** What the file keeps: the device-wide switch, the bots switched off, quiet hours and the tasks' own settings. */
export type NotificationSettings = {
  enabled: boolean;
  off: string[];
  quiet: QuietHours;
  tasks: TaskNotifyChoice[];
};

/**
 * The settings as the file has them, each field on its own: a field that is missing, unknown, of
 * the wrong kind or out of range is as its default (or left out, for a bot id or a task's
 * entry), never the whole file. A missing, damaged or too long file is the defaults: notifications
 * on, every bot on, quiet hours off, no task's own setting. An older file without `enabled` reads
 * as on.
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
  const { enabled, off, quiet, tasks } = (value ?? {}) as {
    enabled?: unknown;
    off?: unknown;
    quiet?: unknown;
    tasks?: unknown;
  };
  if (typeof enabled === "boolean") settings.enabled = enabled;
  if (Array.isArray(off))
    for (const raw of off) {
      const id = parseBotId(raw);
      if (id !== null && !settings.off.includes(id) && settings.off.length < MAX_NOTIFICATIONS_OFF)
        settings.off.push(id);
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
      const { gateway, key, session, on } = (raw ?? {}) as Record<string, unknown>;
      const task = parseNotifyTask({ gatewayId: gateway, taskKey: key, sessionId: session });
      if (task === null || typeof on !== "boolean") continue;
      if (settings.tasks.some((each) => sameTask(each, task))) continue;
      if (settings.tasks.length < MAX_TASK_NOTIFY_CHOICES) settings.tasks.push({ ...task, on });
    }
  return settings;
}

/** The bots switched off, as the file has them: none when it is missing, damaged or too long. */
export function readOff(text: string | null): string[] {
  return readNotificationFile(text).off;
}

/** The file's text for `settings`: switches, times and ids, nothing else. */
export function notificationFileText(settings: NotificationSettings): string {
  return JSON.stringify({
    enabled: settings.enabled,
    off: settings.off,
    quiet: settings.quiet,
    tasks: settings.tasks.map((each) => ({
      gateway: each.gatewayId,
      key: each.taskKey,
      session: each.sessionId,
      on: each.on,
    })),
  });
}

/** Refused at the bound: the earlier choices stay, and none is dropped to make room. */
export const TASK_CHOICES_FULL = `Only ${MAX_TASK_NOTIFY_CHOICES} tasks can have their own notification setting on this device.`;

const platformOf = (platform: string): NotificationsSnapshot["platform"] =>
  platform === "darwin" || platform === "win32" ? platform : "other";

/** Give the engine a few seconds to come back before the click would interrupt other work. */
const CLICK_WAIT_MS = 5_000;

type WindowsAlert = { event: TaskNotice["event"]; owner: boolean };
type Choice = {
  target: NoticeTarget;
  alert: WindowsAlert | null;
  at: number;
  wait?: { timer: unknown; read: ReadStamp; target: number };
  wake?: () => void;
};

function taskForAlert(state: NoticeState, target: NoticeTarget, event: TaskNotice["event"]) {
  const row = state.tasksByBot[target.botId]?.find((each) => each.key === target.taskKey);
  if (!row || row.botId !== target.botId || row.sessionId !== target.sessionId) return null;
  const matches =
    event === "finished"
      ? row.status === "done"
      : event === "failed"
        ? row.status === "failed"
        : row.status === "waiting" && row.waitingFor === event;
  return matches ? row : null;
}

type QueuedNotice = {
  notice: TaskNotice;
  runStartedAt: number | undefined;
  waitingSince: number | undefined;
};

/** An unsent notice belongs to one run and, for a question or approval, one request. */
function stillApplies({ notice, runStartedAt, waitingSince }: QueuedNotice, state: NoticeState) {
  const row = taskForAlert(state, notice, notice.event);
  return (
    row !== null &&
    row.runStartedAt === runStartedAt &&
    (notice.card === null || row.waitingSince === waitingSince)
  );
}

/** Only a Windows toast from a known engine can wait for the first list after a drop. */
function opening(choice: Choice, state: NoticeState, now: number): "open" | "wait" | "drop" {
  const { target, alert, wait } = choice;
  const live = noticeStillOpens(target, state);
  if (!alert) return live ? "open" : "drop";
  const { connection, discovery } = state;
  if (
    !connection.engine ||
    !connection.gatewayId ||
    connection.gatewayId !== target.gatewayId ||
    connection.scopes.includes("owner") !== alert.owner
  )
    return "drop";
  // A click which needs no wait opens the same conversation even if its card has moved on.
  if (!wait && live) return "open";

  const read = discovery.tasksRead;
  if (
    now < choice.at ||
    now - choice.at >= CLICK_WAIT_MS ||
    connection.error ||
    connection.saved ||
    connection.wait?.gaveUp ||
    connection.wait?.stopped ||
    !read ||
    read.connectedAt === null ||
    read.gatewayId !== target.gatewayId ||
    discovery.status === "error"
  )
    return "drop";

  if (!taskForAlert(state, target, alert.event)) return "drop";

  // Only the desktop host dialing its own bundled engine again may advance the target.
  const previous = wait?.read ?? read;
  const reattaching =
    alert.owner &&
    connection.bundledEngine &&
    connection.target === previous.target + 1 &&
    (!wait || connection.status === "connecting");
  if (connection.target !== (wait?.target ?? read.target) && !reattaching) return "drop";

  // The first new list decides. Don't wait for a second list to undo a mismatch.
  if (read.target !== previous.target || read.connectedAt !== previous.connectedAt)
    return live ? "open" : "drop";
  return connection.status === "connecting" ||
    connection.status === "reconnecting" ||
    connection.status === "connected"
    ? "wait"
    : "drop";
}

export function startNotifications(options: {
  system: SystemNotifier;
  file: NotificationFile;
  platform: string;
  /** The app's window has the keyboard. */
  focused(): boolean;
  /** The engine's state as it is now. */
  current(): NoticeState;
  /** This device's clock, in milliseconds: quiet hours go by it, in its own time zone. */
  now(): number;
  /** Whether a task's end is still being checked (`ClawtrateClient.outcomePending`). */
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
  let system: SystemNotifications = "unknown";
  let showing: string | null = null;
  let calling: string | null = null;
  let pending: Choice | null = null;
  let loaded = false;
  // The notifications shown and not yet chosen, closed or failed, the oldest first: at most
  // `MAX_NOTICES_SHOWN`, the oldest that is up closed first. Kept so each stays alive for its
  // choice.
  //
  // On Windows (Electron 45) the toast is made after `show` returns, and a close before then
  // misses it: it still comes up. So one is up only once `shown` says so, and while every one
  // kept waits to be made, a new notice waits in `waiting` instead. A banner that goes, timed
  // out or dismissed, leaves its toast in Action Center, so on Windows a closed one stays here
  // until it is chosen or closed in its turn.
  const shown: Kept[] = [];
  // At most `MAX_NOTICES_SHOWN`, the oldest dropped first: a system that never answers holds
  // that many notices and that many handles, no more.
  const waiting: QueuedNotice[] = [];
  let stopped = false;
  const platform = platformOf(options.platform);
  const windows = platform === "win32";
  const snapshot = (): NotificationsSnapshot => ({
    enabled,
    off: [...off],
    system,
    platform,
    quiet,
    tasks: [...tasks],
  });
  const setSystem = (next: SystemNotifications) => {
    if (system === next) return;
    system = next;
    options.changed(snapshot());
  };
  const forget = (kept: Kept) => {
    const at = shown.indexOf(kept);
    if (at !== -1) shown.splice(at, 1);
  };
  // A new one fits once one kept is up: that one is closed for it.
  const room = () => shown.length < MAX_NOTICES_SHOWN || shown.some((each) => each.up);
  const trim = () => {
    while (shown.length > MAX_NOTICES_SHOWN) {
      const at = shown.findIndex((each) => each.up);
      if (at === -1) return;
      shown.splice(at, 1)[0]!.handle!.close();
    }
  };
  // Only Windows queues notices. By the time a slot opens the person may have switched
  // machines, muted the task or brought it on screen. A skipped notice leaves the slot free.
  const next = () => {
    while (waiting.length > 0 && room()) {
      const queued = waiting.shift()!;
      const { notice } = queued;
      const state = options.current();
      const { gatewayId, botId, taskKey, sessionId, event } = notice;
      if (
        clockSaysQuiet() ||
        (showing === botId && options.focused()) ||
        (event === "finished" && calling === taskKey) ||
        !taskNotifies({ off, tasks }, gatewayId, botId, { key: taskKey, sessionId }) ||
        !noticeStillOpens(notice, state) ||
        !stillApplies(queued, state)
      )
        continue;
      show(notice);
    }
  };

  // One click and at most one outstanding IPC reply. A second click or a quit ends the first.
  const clearChoice = () => {
    const choice = pending;
    pending = null;
    if (choice?.wait) options.clearTimer(choice.wait.timer);
    choice?.wake?.();
  };

  // The window asks once, as soon as it comes forward. Wake that request from the states
  // we already follow, without bringing the window forward again.
  const checkChoice = (state: NoticeState) => {
    const choice = pending;
    if (!choice) return;
    const now = options.now();
    const result = opening(choice, state, now);
    if (result === "drop") return clearChoice();
    if (result === "open") {
      choice.wake?.();
      return choice.target;
    }
    if (choice.wait) choice.wait.target = state.connection.target;
    else {
      const timer = options.setTimer(
        () => {
          if (pending === choice) clearChoice();
        },
        CLICK_WAIT_MS - (now - choice.at),
      );
      choice.wait = { timer, read: state.discovery.tasksRead!, target: state.connection.target };
    }
  };

  // A menu choice uses the same handoff even when the system shows no notifications.
  const choose = (target: NoticeTarget, alert: WindowsAlert | null = null) => {
    if (stopped) return;
    clearChoice();
    pending = { target, alert, at: options.now() };
    if (alert) checkChoice(options.current());
    options.chosen();
  };

  const show = (notice: TaskNotice) => {
    if (stopped || !enabled) return;
    if (!room()) {
      const row = taskForAlert(options.current(), notice, notice.event);
      if (!row) return;
      waiting.push({ notice, runStartedAt: row.runStartedAt, waitingSince: row.waitingSince });
      if (waiting.length > MAX_NOTICES_SHOWN) waiting.shift();
      return;
    }
    const target: NoticeTarget = {
      gatewayId: notice.gatewayId,
      botId: notice.botId,
      taskKey: notice.taskKey,
      sessionId: notice.sessionId,
      card: notice.card,
    };
    const connection = windows ? options.current().connection : null;
    const alert = connection?.engine
      ? { event: notice.event, owner: connection.scopes.includes("owner") }
      : null;
    // The events can come before `show` returns.
    const kept: Kept = { handle: null, up: !windows, gone: false };
    const done = () => {
      kept.gone = true;
      forget(kept);
    };
    const handle = options.system.show(
      { title: notice.title, body: notice.body },
      {
        chosen: () => {
          if (windows && kept.gone) return;
          done();
          choose(target, alert);
        },
        shown: () => {
          kept.up = true;
          // Made after the host stopped: closed now that a close reaches it.
          if (stopped) {
            done();
            kept.handle?.close();
            return;
          }
          setSystem("on");
          next();
        },
        failed: () => {
          done();
          if (stopped) return;
          setSystem("off");
          next();
        },
        closed: () => {
          if (!windows) done();
        },
      },
    );
    if (handle === null || kept.gone) return;
    kept.handle = handle;
    shown.push(kept);
    trim();
  };

  // Quiet hours are read from the clock at the moment a notification would be shown.
  const clockSaysQuiet = () => inQuietHours(quiet, new Date(options.now()));
  const notifier = createNotifier({
    view: () => ({
      enabled,
      onScreenBot: showing,
      calling,
      focused: options.focused(),
      off,
      tasks,
      quiet: clockSaysQuiet(),
    }),
    settling: (key) => options.settling?.(key) ?? false,
    show,
    setTimer: options.setTimer,
    clearTimer: options.clearTimer,
  });

  const takeSettings = (settings: NotificationSettings) => {
    enabled = settings.enabled;
    if (!enabled) waiting.splice(0);
    off = settings.off;
    tasks = settings.tasks;
    quiet = settings.quiet;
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
    if (early) notifier.update(early, false);
    early = null;
    loadedNow();
  };
  const deadline = options.setTimer(() => load(null), MAX_NOTIFICATION_READ_MS);
  // The read's end, however late: the switches it found are taken then. A switch change waits for
  // it, so a press never writes over saved choices it hasn't read; after a failed read it is refused.
  let unread = false;
  const read = options.file.read().then(
    (text) => {
      if (!loaded) {
        load(text);
        return;
      }
      takeSettings(readNotificationFile(text));
      options.changed(snapshot());
    },
    () => {
      unread = true;
      load(null);
    },
  );

  // The change under way; the next one starts after it. The first waits for the read.
  let switching: Promise<unknown> = read;
  /**
   * One change of the settings, each from the one before it: two quick presses keep both, and
   * their writes never share the file aside. Kept in the file first, then taken; a write that
   * fails changes nothing, and doesn't stop the next. `next` gives null for no change.
   */
  const change = (
    next: (now: NotificationSettings) => NotificationSettings | null,
  ): Promise<NotificationsSnapshot> => {
    const done = switching.then(async () => {
      if (unread)
        throw new Error("The notification settings saved on this device couldn't be read.");
      const settings = next({ enabled, off, quiet, tasks });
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

  return {
    ready,
    choose,
    /** Each new state of the engine; `live` when a gateway event made it (`createNotifier`). */
    update(state: NoticeState, live: boolean): void {
      if (pending?.alert) checkChoice(state);
      // Without timestamps, a task can leave and return to the same status before a slot opens.
      for (let i = waiting.length - 1; i >= 0; i--) {
        if (!stillApplies(waiting[i]!, state)) waiting.splice(i, 1);
      }
      if (loaded) notifier.update(state, live);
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
      return change((now) => (now.enabled === rawOn ? null : { ...now, enabled: rawOn }));
    },
    /** A bot's switch: kept in the file first, then taken; a write that fails changes nothing. */
    async setBot(rawId: unknown, rawOn: unknown): Promise<NotificationsSnapshot> {
      const id = parseBotId(rawId);
      if (id === null || typeof rawOn !== "boolean") throw new Error("invalid notification switch");
      return change((now) => {
        const next = rawOn
          ? now.off.filter((each) => each !== id)
          : now.off.includes(id)
            ? now.off
            : [...now.off, id];
        if (next.length > MAX_NOTIFICATIONS_OFF)
          throw new Error("Too many bots have notifications off on this device.");
        return next.length === now.off.length ? null : { ...now, off: next };
      });
    },
    /** Quiet hours, from the window: taken only whole and valid (F-203). */
    async setQuiet(raw: unknown): Promise<NotificationsSnapshot> {
      const next = parseQuietHours(raw);
      if (next === null) throw new Error("invalid quiet hours");
      return change((now) => ({ ...now, quiet: next }));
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
        if (rawChoice === "bot") return had === undefined ? null : { ...now, tasks: others };
        const on = rawChoice === "on";
        if (had?.on === on) return null;
        if (had === undefined && others.length >= MAX_TASK_NOTIFY_CHOICES)
          throw new Error(TASK_CHOICES_FULL);
        return { ...now, tasks: [...others, { ...task, on }] };
      });
    },
    /** The bot whose conversation is on screen, from the window; anything else is none. */
    showing(raw: unknown): void {
      showing = raw === null ? null : parseBotId(raw);
    },
    /** The task the window has a call on, from the window; anything else is none. */
    calling(raw: unknown): void {
      calling = raw === null ? null : parseNotifyId(raw, MAX_NOTIFY_TASK_ID_CHARS);
    },
    /** The notification the person chose, once, while it still names that very task. */
    take() {
      const choice = pending;
      if (!choice || choice.wake) return null;
      const ready = checkChoice(options.current());
      if (ready) {
        clearChoice();
        return ready;
      }
      if (!pending) return null;
      return new Promise<void>((resolve) => {
        choice.wake = resolve;
      }).then(() => {
        // Another click, a switch or a task change can arrive before the reply goes back.
        if (pending !== choice) return null;
        clearChoice();
        return opening(choice, options.current(), options.now()) === "open" ? choice.target : null;
      });
    },
    stop(): void {
      stopped = true;
      clearChoice();
      early = null;
      waiting.splice(0);
      notifier.stop();
      // One not made yet is closed once it is (`shown`): a close now would miss it.
      for (const kept of shown.filter((each) => each.up)) {
        forget(kept);
        kept.handle!.close();
      }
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
 * The seven channels the window uses. Each answers only the app's own page (`fromAppPage`):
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
  ipc.handle("clawtrate:notifications:set", (caller, botId, on) =>
    fromAppPage(caller) ? notifications.setBot(botId, on) : null,
  );
  ipc.handle("clawtrate:notifications:quiet", (caller, quiet) =>
    fromAppPage(caller) ? notifications.setQuiet(quiet) : null,
  );
  ipc.handle("clawtrate:notifications:task", (caller, task, choice) =>
    fromAppPage(caller) ? notifications.setTask(task, choice) : null,
  );
  ipc.on("clawtrate:notifications:showing", (caller, botId) => {
    if (fromAppPage(caller)) notifications.showing(botId);
  });
  ipc.on("clawtrate:notifications:calling", (caller, taskKey) => {
    if (fromAppPage(caller)) notifications.calling(taskKey);
  });
  ipc.handle("clawtrate:notifications:take", (caller) => {
    if (!fromAppPage(caller)) return null;
    const taken = notifications.take();
    return taken instanceof Promise
      ? taken.then((target) => (fromAppPage(caller) ? target : null))
      : taken;
  });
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
      let entry;
      try {
        // Windows lacks O_NOFOLLOW. Reject links before opening and check that the handle
        // still names the same regular file before reading any settings from it.
        if (process.platform === "win32") {
          entry = await lstat(path, { bigint: true });
          if (!entry.isFile()) return null;
        }
        file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ELOOP") return null;
        throw error;
      }
      try {
        const info = await file.stat({ bigint: true });
        if (entry && (entry.dev !== info.dev || entry.ino !== info.ino)) return null;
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
        throw new Error("Too many bots have notifications off on this device.");
      await rm(staged, { force: true });
      await writeFile(staged, bytes, { flag: "wx", mode: 0o600 });
      await rename(staged, path);
    },
  };
}
