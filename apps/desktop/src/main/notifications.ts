// System notifications from the desktop host (docs/design/notifications.md). The events come from
// core (`createNotifier`); this keeps each bot's switch in a small file of this device's, learns
// the system's answer from each notification it shows, and holds the one the person chose until
// the window takes it. The system's own notification is behind `SystemNotifier`, so a test uses a
// stand-in and never shows a real one.

import {
  createNotifier,
  MAX_NOTICES_SHOWN,
  MAX_NOTIFICATIONS_OFF,
  MAX_NOTIFY_BOT_ID_CHARS,
  type NoticeState,
  type NoticeTarget,
  type NotificationsSnapshot,
  type SystemNotifications,
  type TaskNotice,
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

/** The file holds at most `MAX_NOTIFICATIONS_OFF` ids of at most `MAX_NOTIFY_BOT_ID_CHARS`. */
export const MAX_NOTIFICATION_FILE_CHARS =
  MAX_NOTIFICATIONS_OFF * (MAX_NOTIFY_BOT_ID_CHARS + 3) + 16;

/** An untrusted bot id: from the renderer or the file. */
export function parseBotId(raw: unknown): string | null {
  return typeof raw === "string" && raw.length > 0 && raw.length <= MAX_NOTIFY_BOT_ID_CHARS
    ? raw
    : null;
}

/** The bots switched off, as the file has them: none when it is missing, damaged or too long. */
export function readOff(text: string | null): string[] {
  if (text === null || text.length > MAX_NOTIFICATION_FILE_CHARS) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  const list = (value as { off?: unknown } | null)?.off;
  if (!Array.isArray(list)) return [];
  const off: string[] = [];
  for (const raw of list) {
    const id = parseBotId(raw);
    if (id !== null && !off.includes(id) && off.length < MAX_NOTIFICATIONS_OFF) off.push(id);
  }
  return off;
}

const platformOf = (platform: string): NotificationsSnapshot["platform"] =>
  platform === "darwin" || platform === "win32" ? platform : "other";

export function startNotifications(options: {
  system: SystemNotifier;
  file: NotificationFile;
  platform: string;
  /** The app's window has the keyboard. */
  focused(): boolean;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** The switches or the system's answer changed. */
  changed(snapshot: NotificationsSnapshot): void;
  /** The person chose a notification: bring the window forward; it takes the target. */
  chosen(): void;
}) {
  let off: string[] = [];
  let system: SystemNotifications = "unknown";
  let showing: string | null = null;
  let pending: NoticeTarget | null = null;
  let loaded = false;
  /** The switch change under way; the next one starts after it. */
  let switching: Promise<unknown> = Promise.resolve();
  // The notifications shown and not yet chosen, closed or failed: at most `MAX_NOTICES_SHOWN`,
  // the oldest closed first. Kept so each stays alive for its choice.
  const shown: { close(): void }[] = [];
  const platform = platformOf(options.platform);
  const snapshot = (): NotificationsSnapshot => ({ off: [...off], system, platform });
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

  const notifier = createNotifier({
    view: () => ({ onScreenBot: showing, focused: options.focused(), off }),
    show,
    setTimer: options.setTimer,
    clearTimer: options.clearTimer,
  });

  // Nothing is compared until the switches are read: a bot switched off stays off from the start.
  const ready = options.file
    .read()
    .then(
      (text) => {
        off = readOff(text);
      },
      () => {},
    )
    .then(() => {
      loaded = true;
    });

  return {
    ready,
    /** Each new state of the engine. */
    update(state: NoticeState): void {
      if (loaded) notifier.update(state);
    },
    get: snapshot,
    /** A bot's switch: kept in the file first, then taken; a write that fails changes nothing. */
    async setBot(rawId: unknown, rawOn: unknown): Promise<NotificationsSnapshot> {
      const id = parseBotId(rawId);
      if (id === null || typeof rawOn !== "boolean") throw new Error("invalid notification switch");
      // One change at a time, each from the one before it: two quick presses keep both, and
      // their writes never share the file aside. A failed one doesn't stop the next.
      const change = switching.then(async () => {
        const next = rawOn
          ? off.filter((each) => each !== id)
          : off.includes(id)
            ? off
            : [...off, id];
        if (next.length > MAX_NOTIFICATIONS_OFF)
          throw new Error("Too many bots have notifications off on this device.");
        if (next !== off) {
          await options.file.write(JSON.stringify({ off: next }));
          off = next;
          options.changed(snapshot());
        }
        return snapshot();
      });
      switching = change.catch(() => {});
      return change;
    },
    /** The bot whose conversation is on screen, from the window; anything else is none. */
    showing(raw: unknown): void {
      showing = raw === null ? null : parseBotId(raw);
    },
    /** The notification the person chose, once. */
    take(): NoticeTarget | null {
      const target = pending;
      pending = null;
      return target;
    },
    stop(): void {
      notifier.stop();
      for (const handle of shown.splice(0)) handle.close();
    },
  };
}

export type DesktopNotifier = ReturnType<typeof startNotifications>;

/** The switches' file in the app's settings folder: read whole when it is small enough. */
export function notificationFileAt(
  path: string,
  fs: {
    size(path: string): Promise<number>;
    read(path: string): Promise<string>;
    write(path: string, text: string): Promise<void>;
    rename(from: string, to: string): Promise<void>;
  },
): NotificationFile {
  return {
    async read() {
      let size: number;
      try {
        size = await fs.size(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      // UTF-8 takes at most three bytes for a character the file may hold.
      return size > 3 * MAX_NOTIFICATION_FILE_CHARS ? null : fs.read(path);
    },
    // Written aside, then moved over the file: a write cut short never leaves half a file.
    async write(text) {
      await fs.write(`${path}.partial`, text);
      await fs.rename(`${path}.partial`, path);
    },
  };
}
