// System notifications from the desktop host (docs/design/notifications.md). The events come from
// core (`createNotifier`); this keeps each bot's switch in a small file of this device's, learns
// the system's answer from each notification it shows, and holds the one the person chose until
// the window takes it. The system's own notification is behind `SystemNotifier`, so a test uses a
// stand-in and never shows a real one.

import { constants } from "node:fs";
import { open, rename, rm, writeFile } from "node:fs/promises";
import {
  createNotifier,
  MAX_NOTICES_SHOWN,
  MAX_NOTIFICATION_FILE_BYTES,
  MAX_NOTIFICATION_READ_MS,
  MAX_NOTIFICATIONS_OFF,
  MAX_NOTIFY_BOT_ID_CHARS,
  noticeStillOpens,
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

/** A plausible bot id, as the bridge takes one: letters, digits, `_`, `.` and `-`. */
const BOT_ID = new RegExp(`^[\\w.-]{1,${MAX_NOTIFY_BOT_ID_CHARS}}$`);

/** An untrusted bot id: from the renderer or the file; null unless it is a plausible one. */
export function parseBotId(raw: unknown): string | null {
  return typeof raw === "string" && BOT_ID.test(raw) ? raw : null;
}

/** The bots switched off, as the file has them: none when it is missing, damaged or too long. */
export function readOff(text: string | null): string[] {
  if (text === null || text.length > MAX_NOTIFICATION_FILE_BYTES) return [];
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
  /** The engine's state as it is now. */
  current(): NoticeState;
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
  let system: SystemNotifications = "unknown";
  let showing: string | null = null;
  let pending: NoticeTarget | null = null;
  let loaded = false;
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

  const notifier = createNotifier({
    view: () => ({ onScreenBot: showing, focused: options.focused(), off }),
    settling: (key) => options.settling?.(key) ?? false,
    show,
    setTimer: options.setTimer,
    clearTimer: options.clearTimer,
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
    off = readOff(text);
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
      off = readOff(text);
      options.changed(snapshot());
    },
    () => {
      unread = true;
      load(null);
    },
  );

  // The switch change under way; the next one starts after it. The first waits for the read.
  let switching: Promise<unknown> = read;

  return {
    ready,
    /** Each new state of the engine; `live` when a gateway event made it (`createNotifier`). */
    update(state: NoticeState, live: boolean): void {
      if (loaded) notifier.update(state, live);
      else early = state;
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
      // One change at a time, each from the one before it: two quick presses keep both, and
      // their writes never share the file aside. A failed one doesn't stop the next.
      const change = switching.then(async () => {
        if (unread)
          throw new Error("The notification settings saved on this device couldn't be read.");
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
    /** The notification the person chose, once, while it still names that very task. */
    take(): NoticeTarget | null {
      const target = pending;
      pending = null;
      return target && noticeStillOpens(target, options.current()) ? target : null;
    },
    stop(): void {
      early = null;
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
 * The four channels the window uses. Each answers only the app's own page (`fromAppPage`):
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
