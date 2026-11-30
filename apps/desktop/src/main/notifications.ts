// System notifications from the desktop host (docs/design/notifications.md). The events come from
// core (`createNotifier`); this keeps each bot's switch, quiet hours and the tasks' own settings in
// a small file of this device's, sets the one timer that finds quiet hours' end, learns the
// system's answer from each notification it shows, and holds the one the person chose until the
// window takes it. The system's own notification is behind `SystemNotifier`, so a test uses a
// stand-in and never shows a real one.

import { constants } from "node:fs";
import { open, rename, rm, writeFile } from "node:fs/promises";
import {
  createNotifier,
  inQuietHours,
  listedChoices,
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
  quietHoursEnd,
  rowsReadOn,
  wholeListRead,
  type ClockTime,
  type NoticeState,
  type NoticeTarget,
  type NotificationsSnapshot,
  type NotifyTask,
  type QuietHours,
  type SystemNotifications,
  type TaskNotice,
  type TaskNotifyChoice,
} from "@clawtrate/core";

/** One system notification: shown at once; the events say what became of it. */
export type SystemNotifier = {
  show(
    text: { title: string; body: string },
    events: { chosen(): void; shown(): void; failed(): void; closed(): void },
  ): { close(): void };
};

/** Shows nothing and says nothing of the system: every launch but a person's own packaged app. */
export const NO_SYSTEM_NOTIFICATIONS: SystemNotifier = { show: () => ({ close: () => {} }) };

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

/** What the file keeps: the bots switched off, quiet hours and the tasks' own settings. */
export type NotificationSettings = {
  off: string[];
  quiet: QuietHours;
  tasks: TaskNotifyChoice[];
};

/**
 * The settings as the file has them, each field on its own: a field that is missing, unknown, of
 * the wrong kind or out of range is as its default (or left out, for a bot id or a task's
 * entry), never the whole file. A missing, damaged or too long file is the defaults: every bot
 * on, quiet hours off, no task's own setting. An older file with only `off` is that, and its bots.
 */
export function readNotificationFile(text: string | null): NotificationSettings {
  const settings: NotificationSettings = { off: [], quiet: QUIET_HOURS_DEFAULT, tasks: [] };
  if (text === null || text.length > MAX_NOTIFICATION_FILE_BYTES) return settings;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return settings;
  }
  const { off, quiet, tasks } = (value ?? {}) as {
    off?: unknown;
    quiet?: unknown;
    tasks?: unknown;
  };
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
  let off: string[] = [];
  let quiet: QuietHours = QUIET_HOURS_DEFAULT;
  // At most `MAX_TASK_NOTIFY_CHOICES`; a choice beyond it is refused.
  let tasks: TaskNotifyChoice[] = [];
  let system: SystemNotifications = "unknown";
  let showing: string | null = null;
  let pending: NoticeTarget | null = null;
  let loaded = false;
  // The notifications shown and not yet chosen, closed or failed: at most `MAX_NOTICES_SHOWN`,
  // the oldest closed first. Kept so each stays alive for its choice.
  const shown: { close(): void }[] = [];
  const platform = platformOf(options.platform);
  const snapshot = (): NotificationsSnapshot => ({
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
  const forget = (handle: { close(): void }) => {
    const at = shown.indexOf(handle);
    if (at !== -1) shown.splice(at, 1);
  };

  const show = (notice: TaskNotice) => {
    const target: NoticeTarget = {
      gatewayId: notice.gatewayId,
      botId: notice.botId,
      taskKey: notice.taskKey,
      sessionId: notice.sessionId,
      card: notice.card,
    };
    // The events can come before `show` returns.
    const box: { handle: { close(): void } | null; gone: boolean } = { handle: null, gone: false };
    const done = () => {
      box.gone = true;
      if (box.handle) forget(box.handle);
    };
    const handle = options.system.show(
      { title: notice.title, body: notice.body },
      {
        chosen: () => {
          done();
          pending = target;
          options.chosen();
        },
        shown: () => setSystem("on"),
        failed: () => {
          done();
          setSystem("off");
        },
        closed: done,
      },
    );
    if (box.gone) return;
    box.handle = handle;
    shown.push(handle);
    while (shown.length > MAX_NOTICES_SHOWN) shown.shift()!.close();
  };

  // The end of quiet hours waited for, by the wall clock, in milliseconds: handled once when the
  // clock is found past it, whether or not the hours were ever seen in force. Null when there are
  // none (off, or a start equal to the end).
  let pendingEnd: number | null = null;
  const clockSaysQuiet = () => inQuietHours(quiet, new Date(options.now()));
  // An end found passed and not handled yet holds everything back, so a state that comes with it
  // isn't said twice: by its own event and again by the end.
  const endPassed = () => pendingEnd !== null && options.now() >= pendingEnd;
  const notifier = createNotifier({
    view: () => ({
      onScreenBot: showing,
      focused: options.focused(),
      off,
      tasks,
      quiet: clockSaysQuiet() || endPassed(),
    }),
    settling: (key) => options.settling?.(key) ?? false,
    show,
    setTimer: options.setTimer,
    clearTimer: options.clearTimer,
  });

  // Quiet hours' end: one timer, always for the end waited for, set again when it goes off, when
  // the setting changes, when the device wakes and when an end is handled. Never polled.
  let endTimer: unknown = null;
  // An end handled while the engine wasn't connected (the app had only just woken): said at the
  // first whole task list read on the connection that follows.
  let owed = false;
  const setNext = () => {
    if (endTimer !== null) options.clearTimer(endTimer);
    endTimer = null;
    const now = options.now();
    pendingEnd = quietHoursEnd(quiet, new Date(now));
    if (pendingEnd === null) return;
    endTimer = options.setTimer(() => {
      endTimer = null;
      lookAtClock();
    }, pendingEnd - now);
  };
  // What still waits, said once for an end: now, from the engine's state, or once connected.
  const sayWaiting = () => {
    const state = options.current();
    owed = rowsReadOn(state) === null;
    if (!owed) notifier.waiting(state);
  };
  /**
   * The end waited for set again, after `apply` changes the settings. Every setting of it comes
   * through here, so an end already passed is never lost: it is handled first, once, and so are
   * quiet hours in force before `apply` and not after it.
   */
  const arm = (apply: () => void = () => {}) => {
    const wasQuiet = clockSaysQuiet();
    const due = endPassed();
    apply();
    setNext();
    if (due || (wasQuiet && !clockSaysQuiet())) sayWaiting();
  };
  /**
   * The clock looked at (the timer, a wake, a state of the engine): an end it is past is handled
   * once. With the clock set back, the end waited for is the next from now, and a timer that went
   * off early is set again.
   */
  const lookAtClock = () => {
    if (
      endPassed() ||
      endTimer === null ||
      quietHoursEnd(quiet, new Date(options.now())) !== pendingEnd
    )
      arm();
  };
  const takeSettings = (settings: NotificationSettings) =>
    arm(() => {
      off = settings.off;
      tasks = settings.tasks;
      quiet = settings.quiet;
    });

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
      const settings = next({ off, quiet, tasks });
      if (settings !== null) {
        await options.file.write(notificationFileText(settings));
        // An end passed under the setting before is handled first. Quiet hours in force under it,
        // and not under the new one, end now.
        arm(() => {
          off = settings.off;
          tasks = settings.tasks;
          quiet = settings.quiet;
        });
        options.changed(snapshot());
      }
      return snapshot();
    });
    switching = done.catch(() => {});
    return done;
  };

  // The state before, for a whole task list just read (`wholeListRead`).
  let last: NoticeState | null = null;
  // The engine's states in order, and the one the task list being read began at: a list read
  // drops no choice saved after it began (`savedAt`, by that order, never the clock).
  let states = 0;
  let readSince = 0;
  const savedAt = new WeakMap<TaskNotifyChoice, number>();

  return {
    ready,
    /** Each new state of the engine; `live` when a gateway event made it (`createNotifier`). */
    update(state: NoticeState, live: boolean): void {
      const before = last;
      last = state;
      states += 1;
      // A read of the list begins as discovery leaves ready (or with the first state).
      if (
        state.discovery.status !== "ready" &&
        (before === null || before.discovery.status === "ready")
      )
        readSince = states;
      if (!loaded) {
        early = state;
        return;
      }
      notifier.update(state, live);
      // The clock moved past their end since it was last looked at: what still waits is said.
      lookAtClock();
      const whole = wholeListRead(before, state);
      // An end handled while not connected is said at the first whole list read after it.
      if (owed && whole !== null) {
        owed = false;
        notifier.waiting(state);
      }
      // A whole list read on a gateway drops that gateway's tasks' own settings for tasks it no
      // longer lists; never after a partial or failed read, and never one saved after the read
      // began.
      if (whole === null) return;
      const since = readSince;
      const keeps = (now: TaskNotifyChoice[]) => {
        const listed = listedChoices(now, state, whole);
        return now.filter((each) => listed.includes(each) || (savedAt.get(each) ?? -1) >= since);
      };
      if (keeps(tasks).length !== tasks.length)
        void change((now) => {
          const kept = keeps(now.tasks);
          return kept.length === now.tasks.length ? null : { ...now, tasks: kept };
        }).catch(() => {});
    },
    /** The switches and the system's answer, once the saved switches are read. */
    async get(): Promise<NotificationsSnapshot> {
      await ready;
      return snapshot();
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
        const choice = { ...task, on };
        savedAt.set(choice, states);
        return { ...now, tasks: [...others, choice] };
      });
    },
    /** The device woke: quiet hours' end is looked for again by the clock now. */
    wake(): void {
      if (loaded) lookAtClock();
    },
    /** The bot whose conversation is on screen, from the window; anything else is none. */
    showing(raw: unknown): void {
      showing = raw === null ? null : parseBotId(raw);
    },
    /** The notification the person chose, once, while it still names that very task. */
    take(): NoticeTarget | null {
      const target = pending;
      pending = null;
      return target && noticeStillOpens(target, options.current()) ? target : null;
    },
    stop(): void {
      early = null;
      if (endTimer !== null) options.clearTimer(endTimer);
      endTimer = null;
      notifier.stop();
      for (const handle of shown.splice(0)) handle.close();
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
 * The six channels the window uses. Each answers only the app's own page (`fromAppPage`):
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
        throw new Error("Too many bots have notifications off on this device.");
      await rm(staged, { force: true });
      await writeFile(staged, bytes, { flag: "wx", mode: 0o600 });
      await rename(staged, path);
    },
  };
}
