// The desktop host's notifications with a stand-in for the system's: no real notification is
// ever shown by a test.

import { lstat, mkdir, readFile, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import {
  MAX_NOTICES_SHOWN,
  MAX_NOTIFICATION_FILE_BYTES,
  MAX_NOTIFICATION_READ_MS,
  MAX_NOTIFICATIONS_OFF,
  MAX_NOTIFY_BOT_ID_CHARS,
  MAX_NOTIFY_GATEWAY_ID_CHARS,
  MAX_NOTIFY_TASK_ID_CHARS,
  MAX_REQUESTS_TOLD,
  MAX_TASK_NOTIFY_CHOICES,
  NOTICE_SETTLE_MS,
  QUIET_HOURS_DEFAULT,
  type NoticeState,
  type NotificationsSnapshot,
  type Task,
} from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { menuBarOf, menuBarTemplate } from "../src/main/menu-bar.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  electronNotifier,
  followEngine,
  LATE_LOOK_MS,
  LATE_LOOKS,
  LOOK_AT_ENDS_MS,
  MAX_CHOICE_WAIT_MS,
  MAX_REQUESTS_KEPT,
  NO_SYSTEM_NOTIFICATIONS,
  notificationFileAt,
  notificationsOfCopy,
  notificationFileText,
  notificationIcon,
  parseNotifyId,
  readNotificationFile,
  readOff,
  TASK_CHOICES_FULL,
  type DeliveredNotification,
  type NotificationSettings,
  serveNotifications,
  startNotifications,
  systemNotifierFor,
  type SystemNotifier,
} from "../src/main/notifications.ts";
import { openSystemNotifications } from "../src/main/open-system-notifications.ts";
import { localHomeOf } from "../../../packages/ui/src/local-home.ts";
import { pairingId } from "../src/host/saved-view.ts";
import { linuxNotificationService, notificationCenter } from "./notification-center.ts";

const GATEWAY = "c".repeat(64);

function task(key: string, init: Partial<Task> = {}): Task {
  return {
    key,
    botId: key.split(":")[1]!,
    sessionId: `s-${key}`,
    title: "Tidy the notes",
    preview: null,
    updatedAt: 1,
    status: "running",
    unread: false,
    ...init,
  };
}

function state(tasks: Task[], gatewayId = GATEWAY): NoticeState {
  const tasksByBot: Record<string, Task[]> = {};
  for (const each of tasks) (tasksByBot[each.botId] ??= []).push(each);
  return {
    connection: { status: "connected", gatewayId, target: 1, connectedAt: 1 },
    discovery: {
      tasksRead: { gatewayId, target: 1, connectedAt: 1 },
      botsRead: { gatewayId, target: 1, connectedAt: 1 },
    },
    bots: [
      { id: "marlow", name: "Marlow" },
      { id: "pip", name: "Pip" },
    ],
    tasksByBot,
    transcripts: {},
  } as unknown as NoticeState;
}

/** A state as a read of the task list leaves it, whole (not partial), by discovery's status. */
const reading = (tasks: Task[], status: "loading" | "ready") => {
  const base = state(tasks);
  return { ...base, discovery: { ...base.discovery, status, partial: false } } as NoticeState;
};

/** Marlow's task `a` on the gateway, as the page names it for its own setting. */
const TARGET_A = { gatewayId: GATEWAY, taskKey: "agent:marlow:a", sessionId: "s-agent:marlow:a" };

const asking = (key: string) => task(key, { status: "waiting", waitingFor: "approval" });

/** Waiting on the engine's question `requestId`, as the engine's task list carries it. */
const askingFor = (key: string, requestId: string) =>
  task(key, {
    status: "waiting",
    waitingFor: "question",
    asking: { requestId, kind: "question", prompt: "Which notes?", createdAt: 1 },
  });

/** Noon on this device's own clock, in its own time zone: no quiet hours are in force. */
const CLOCK = new Date(2026, 10, 30, 12, 0).getTime();
/** A time on this device's clock, on the 30th or a later day. */
const at = (hour: number, minute = 0, day = 30) => new Date(2026, 10, day, hour, minute).getTime();

type Timer = { run: () => void; ms: number; cleared: boolean };

/** The file's text for `off` and whatever else it keeps, as the host writes it. */
const fileOf = (off: string[], rest: Partial<NotificationSettings> = {}) =>
  notificationFileText({ enabled: true, off, quiet: QUIET_HOURS_DEFAULT, tasks: [], ...rest });

/** What the file keeps of the person's choices: all but until when quiet hours are dealt with. */
const choicesIn = (text: string | null) => {
  const { quietSaid: _, ...choices } = readNotificationFile(text);
  return choices;
};

type Shown = {
  text: { title: string; body: string };
  events: Parameters<SystemNotifier["show"]>[1];
  closed: boolean;
};

type Toast = {
  events: Parameters<SystemNotifier["show"]>[1];
  /** Asked for and not made yet, a banner on screen, in Action Center, or gone. */
  state: "coming" | "banner" | "center" | "gone";
  /** Electron has heard the banner go (its `is_dismissed`). */
  dismissed: boolean;
  /** The host closed it: Electron says nothing of it after that, and a second close does nothing. */
  closed: boolean;
};

/**
 * Windows toasts as Electron 45's source has them (`windows_toast_notification.cc`,
 * `electron_api_notification.cc`), not as Windows was seen to show them. `show` returns before the
 * toast exists; `make` brings each up in order, saying `shown`, and a close before then misses it:
 * it still comes up, unheard. A banner that goes, timed out or dismissed, goes to Action Center
 * (electron/electron#40197); Electron hears of it a moment later (`hear`) and says `closed`. A
 * close is `Remove` from Action Center once Electron has heard, `Hide` before, and `Hide` takes
 * only a banner on screen. `windowsToastCenter` in notification-center.ts models the same toasts
 * under Electron's `Notification`, with Electron's weak hold; a change to either belongs in both.
 */
function windowsToasts() {
  const toasts: Toast[] = [];
  const hear = (toast: Toast) => {
    if (toast.state !== "center" || toast.dismissed) return;
    toast.dismissed = true;
    if (!toast.closed) toast.events.closed();
  };
  /** Windows takes the banner to Action Center; Electron hasn't heard yet. */
  const away = (toast: Toast) => {
    if (toast.state === "banner") toast.state = "center";
  };
  const leave = (toast: Toast) => {
    away(toast);
    hear(toast);
  };
  return {
    toasts,
    system: {
      show(_text, events) {
        const toast: Toast = { events, state: "coming", dismissed: false, closed: false };
        toasts.push(toast);
        return {
          close() {
            if (toast.closed) return;
            toast.closed = true;
            if (toast.dismissed ? toast.state === "center" : toast.state === "banner")
              toast.state = "gone";
          },
        };
      },
    } satisfies SystemNotifier,
    /** Brings up `only`, or each toast asked for, those asked for meanwhile too. */
    make(only?: Toast) {
      const coming = () => (only ? [only] : toasts).find((each) => each.state === "coming");
      for (let toast = coming(); toast; toast = only ? undefined : coming()) {
        toast.state = "banner";
        if (!toast.closed) toast.events.shown();
      }
    },
    /** The system couldn't make it. */
    fail(toast: Toast) {
      if (toast.state !== "coming") return;
      toast.state = "gone";
      if (!toast.closed) toast.events.failed();
    },
    away,
    hear,
    timeOut: leave,
    dismiss: leave,
    click(toast: Toast) {
      if (toast.closed || (toast.state !== "banner" && toast.state !== "center")) return;
      toast.state = "gone";
      toast.events.chosen();
    },
    states: () => toasts.map((each) => each.state),
  };
}

async function host(
  options: {
    file?: string | null;
    /** In place of `file`: each read of it. */
    read?: ReturnType<typeof notificationFileAt>["read"];
    /** The first read doesn't end in time. */
    late?: boolean;
    write?: (text: string) => Promise<void>;
    focused?: boolean;
    answer?: "shown" | "failed" | null;
    /** This device's clock at start, in milliseconds; `clock.at` moves it. */
    at?: number;
    platform?: string;
    /** In place of the stand-in that `shown` lists. */
    system?: SystemNotifier;
    homes?: Parameters<typeof startNotifications>[0]["homes"];
    ownEngine?: string;
    joined?: boolean;
    openedWith?: string;
    initial?: NoticeState;
  } = {},
) {
  const clock = { at: options.at ?? CLOCK };
  const timers: Timer[] = [];
  const shown: Shown[] = [];
  const changes: NotificationsSnapshot[] = [];
  const written: string[] = [];
  let chosen = 0;
  let forward = 0;
  const unreached: string[] = [];
  // The engine's state as it is now: the last one the host was given.
  let now = options.initial ?? state([]);
  const notifications = startNotifications({
    system: options.system ?? {
      show(text, events) {
        const entry: Shown = { text, events, closed: false };
        shown.push(entry);
        if (options.answer === "shown") events.shown();
        if (options.answer === "failed") events.failed();
        return { close: () => (entry.closed = true) };
      },
    },
    file: {
      read: options.read ?? (async () => options.file ?? null),
      write:
        options.write ??
        (async (text) => {
          written.push(text);
        }),
    },
    platform: options.platform ?? "darwin",
    focused: () => options.focused ?? false,
    current: () => now,
    ...(options.homes && { homes: options.homes }),
    ...(options.ownEngine && { ownEngine: options.ownEngine }),
    ...(options.joined && { joined: true }),
    ...(options.openedWith && { openedWith: options.openedWith }),
    now: () => clock.at,
    setTimer: (run, ms) => {
      const timer = { run, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => ((timer as Timer).cleared = true),
    changed: (snapshot) => changes.push(snapshot),
    chosen(late) {
      chosen += 1;
      if (!late) forward += 1;
    },
    comeForward: () => (forward += 1),
    unreached: (homeId) => unreached.push(homeId),
  });
  const update = notifications.update;
  notifications.update = (next, live) => {
    now = next;
    update(next, live);
  };
  if (options.late) timers.find((each) => each.ms === MAX_NOTIFICATION_READ_MS)!.run();
  await notifications.ready;
  return {
    notifications,
    shown,
    changes,
    written,
    chosen: () => chosen,
    /** How often a choice brought the window forward, at once or to wait for its computer. */
    forward: () => forward,
    /** The computers the window was told a choice waited for in vain. */
    unreached,
    engineNow: (next: NoticeState & { botHomeId?: string }) => (now = next),
    clock,
    /** Every timer set, cleared or not. */
    timers,
    /** The timers set and not cleared: while quiet hours are on, one looks at the clock. */
    armed: () => timers.filter((each) => !each.cleared),
  };
}

it("#3721: a background approval opens only its own home even when the same bot and task are on screen", async () => {
  const key = "agent:marlow:a";
  const here = { ...state([task(key)]), botHomeId: "here" };
  const there = { ...state([task(key)], "other"), botHomeId: "there" };
  const clients = new Map([
    ["here", { state: here, handlingEvent: () => true }],
    ["there", { state: there, handlingEvent: () => true }],
  ]);
  const focused: string[] = [];
  const app = await host({
    focused: true,
    homes: {
      homeClients: () => clients,
      useBotHome(id) {
        focused.push(id);
        app.engineNow(clients.get(id)!.state);
        return true;
      },
    },
  });
  app.notifications.showing("marlow");
  app.notifications.update(here, false);
  // It asks three times: each notification is chosen once.
  for (const each of [asking(key), task(key), asking(key), task(key), asking(key)]) {
    clients.get("there")!.state = { ...state([each], "other"), botHomeId: "there" };
    app.notifications.update(here, false);
  }
  expect(app.shown).toHaveLength(3);
  app.shown[0]!.events.chosen();
  expect(focused).toEqual(["there"]);
  expect(app.notifications.take()).toMatchObject({ taskKey: key, gatewayId: "other" });
  app.shown[1]!.events.chosen();
  app.engineNow({ ...there, botHomeId: "replaced" });
  expect(app.notifications.take()).toBeNull();
  clients.delete("there");
  app.notifications.update(here, false);
  app.shown[2]!.events.chosen();
  expect(focused).toEqual(["there", "there"]);
  expect(app.notifications.take()).toBeNull();
});

describe("#7366: a notification chosen while its computer reconnects", () => {
  const A = "agent:marlow:a";
  const away = (of: NoticeState) =>
    ({ ...of, connection: { ...of.connection, status: "reconnecting" } }) as NoticeState;
  /** Marlow's chat asked or failed on a computer that then went away, and its notification is up. */
  const pressed = async (event: "question" | "failed", platform = "darwin") => {
    const asks = event === "question" ? askingFor(A, "q1") : task(A, { status: "failed" });
    const clients = new Map([
      ["here", { state: state([task("agent:pip:b")]), handlingEvent: () => true }],
      ["there", { state: state([task(A)], "other"), handlingEvent: () => true }],
    ]);
    const app = await host({
      platform,
      homes: {
        homeClients: () => clients,
        useBotHome(id) {
          app.engineNow({ ...clients.get(id)!.state, botHomeId: id });
          return true;
        },
      },
    });
    const here = { ...clients.get("here")!.state, botHomeId: "here" };
    const there = (next: NoticeState) => {
      clients.get("there")!.state = next;
      app.notifications.update(here, false);
    };
    there(state([task(A)], "other"));
    const waits = state([asks], "other");
    there(waits);
    const [banner] = app.shown;
    banner!.events.shown();
    there(away(waits));
    banner!.events.chosen();
    return { app, banner: banner!, waits, there };
  };

  it.each([
    ["question", "darwin"],
    ["failed", "darwin"],
    ["question", "win32"],
    ["failed", "win32"],
  ] as const)(
    "#7366: brings the window at once and opens its chat once the computer is back, once, without taking the person from another app (%s, %s)",
    async (event, platform) => {
      const { app, banner, waits, there } = await pressed(event, platform);
      expect(app.forward()).toBe(1);
      expect(app.notifications.take()).toBeNull();
      there(waits);
      expect(app.notifications.take()).toMatchObject({ taskKey: A, gatewayId: "other" });
      // The window came when it was pressed, and isn't brought again.
      expect(app.forward()).toBe(1);
      const before = app.chosen();
      there(away(waits));
      there(waits);
      banner.events.chosen();
      expect([app.chosen(), app.notifications.take()]).toEqual([before, null]);
    },
  );

  it.each(["the computer isn't back in time", "the person went to another bot"])(
    "#7366: opens nothing later when %s",
    async (why) => {
      const { app, waits, there } = await pressed("question");
      app.notifications.showing("pip");
      if (why === "the person went to another bot") app.notifications.showing("otto");
      else
        app
          .armed()
          .find(({ ms }) => ms === MAX_CHOICE_WAIT_MS)!
          .run();
      there(waits);
      expect(app.notifications.take()).toBeNull();
      expect(app.forward()).toBe(1);
    },
  );

  it("#7366: one whose chat is gone brings the window alone, which opens nothing pressed before it", async () => {
    const B = "agent:marlow:b";
    const clients = new Map([
      ["there", { state: state([task(A), task(B)], "other"), handlingEvent: () => true }],
    ]);
    const app = await host({
      homes: {
        homeClients: () => clients,
        useBotHome(id) {
          app.engineNow({ ...clients.get(id)!.state, botHomeId: id });
          return true;
        },
      },
    });
    const there = (next: NoticeState) => {
      clients.get("there")!.state = next;
      const current = { ...next, botHomeId: "there" };
      app.notifications.update(current, false);
    };
    there(state([task(A), task(B)], "other"));
    there(state([task(A, { status: "failed" }), task(B, { status: "failed" })], "other"));
    expect(app.shown).toHaveLength(2);
    for (const { events } of app.shown) events.shown();
    app.shown[0]!.events.chosen();
    expect(app.forward()).toBe(1);
    // The window is still opening when the second is pressed, and its chat was deleted.
    there(state([task(A, { status: "failed" })], "other"));
    app.shown[1]!.events.chosen();
    expect(app.forward()).toBe(2);
    expect(app.notifications.take()).toBeNull();
  });
});

describe("a notification clicked while its computer reconnects", () => {
  const key = "agent:marlow:a";
  const here = { ...state([task("agent:pip:here")]), botHomeId: "here" };
  const there = (...tasks: Task[]) => ({ ...state(tasks, "other"), botHomeId: "there" });
  /** The other computer's connection dropped: its rows are kept, and not read on one open now. */
  const dropped = (gatewayId: string | null = "other") => {
    const last = there(askingFor(key, "q1"));
    return {
      ...last,
      connection: { ...last.connection, status: "reconnecting", gatewayId },
    } as ReturnType<typeof there>;
  };

  /** The app with a question of the other computer's up, and that computer gone. */
  async function lost(card: "question" | "failed" = "question") {
    const clients = new Map([
      ["here", { state: here, handlingEvent: () => true }],
      ["there", { state: there(task(key, { status: "running" })), handlingEvent: () => true }],
    ]);
    const moved: string[] = [];
    const app = await host({
      platform: "darwin",
      homes: {
        homeClients: () => clients,
        useBotHome(id) {
          moved.push(id);
          app.engineNow(clients.get(id)!.state);
          return true;
        },
      },
    });
    const now = (state: ReturnType<typeof there> | null) => {
      if (state) clients.set("there", { state, handlingEvent: () => true });
      else clients.delete("there");
      app.notifications.update(here, true);
    };
    app.notifications.update(here, false);
    now(there(card === "question" ? askingFor(key, "q1") : task(key, { status: "failed" })));
    expect(app.shown).toHaveLength(1);
    now(dropped());
    const click = () => app.shown[0]!.events.chosen();
    const wait = () => app.armed().find((each) => each.ms === MAX_CHOICE_WAIT_MS);
    return { ...app, clients, moved, now, click, wait };
  }

  it("#7103: the window comes forward at once, and the question opens when its computer is back in time", async () => {
    const app = await lost();
    app.click();
    expect(app.forward()).toBe(1);
    expect(app.moved).toEqual([]);
    expect(app.chosen()).toBe(0);
    expect(app.wait()).toBeDefined();
    // Connected again, its tasks aren't read yet.
    const back = there(askingFor(key, "q1"));
    app.now({ ...back, discovery: { ...back.discovery, tasksRead: null } });
    expect(app.chosen()).toBe(0);
    app.now(back);
    expect(app.moved).toEqual(["there"]);
    expect(app.chosen()).toBe(1);
    expect(app.notifications.take()).toMatchObject({
      gatewayId: "other",
      taskKey: key,
      requestId: "q1",
    });
    expect(app.wait()).toBeUndefined();
    expect(app.unreached).toEqual([]);
  });

  it("#7103: a notification that asks nothing waits for its computer too", async () => {
    const app = await lost("failed");
    app.click();
    expect(app.forward()).toBe(1);
    app.now(there(task(key, { status: "failed" })));
    expect(app.moved).toEqual(["there"]);
    expect(app.notifications.take()).toMatchObject({ taskKey: key });
  });

  it("#7103: when its computer stays away, the window is told once, and nothing opens later", async () => {
    const app = await lost();
    app.click();
    app.wait()!.run();
    expect(app.unreached).toEqual(["there"]);
    // The window came forward for the click alone, never again for this.
    expect(app.forward()).toBe(1);
    app.now(there(askingFor(key, "q1")));
    expect(app.moved).toEqual([]);
    expect(app.chosen()).toBe(0);
  });

  it("#7103: a question answered meanwhile, or whose task began again, opens nothing", async () => {
    for (const after of [
      task(key, { status: "idle" }),
      { ...askingFor(key, "q1"), sessionId: "another" },
      askingFor(key, "q2"),
    ]) {
      const app = await lost();
      app.click();
      app.now(there({ ...after, ...(after.asking && { openRequests: [after.asking.requestId] }) }));
      expect(app.moved).toEqual([]);
      expect(app.chosen()).toBe(0);
      expect(app.wait()).toBeUndefined();
      expect(app.unreached).toEqual([]);
    }
  });

  it("#7103: a computer removed, or with another engine by then, ends the wait", async () => {
    for (const gone of [null, dropped("changed")]) {
      const app = await lost();
      app.click();
      app.now(gone);
      expect(app.wait()).toBeUndefined();
      app.now(there(askingFor(key, "q1")));
      expect(app.moved).toEqual([]);
      expect(app.chosen()).toBe(0);
      expect(app.unreached).toEqual([]);
    }
  });

  it("#7103: a newer choice ends the wait", async () => {
    const app = await lost();
    app.click();
    app.clients.set("here", {
      state: { ...state([asking("agent:pip:here")]), botHomeId: "here" },
      handlingEvent: () => true,
    });
    app.notifications.choose({
      gatewayId: GATEWAY,
      botId: "pip",
      taskKey: "agent:pip:here",
      sessionId: "s-agent:pip:here",
      card: "approval",
    });
    expect(app.moved).toEqual(["here"]);
    expect(app.wait()).toBeUndefined();
    app.now(there(askingFor(key, "q1")));
    expect(app.moved).toEqual(["here"]);
    expect(app.chosen()).toBe(1);
  });

  it("#7103: nothing opens once the person used the window or went to another app, and they still hear that it is offline", async () => {
    for (const does of ["uses", "leaves", "leaves and is back"] as const) {
      const app = await lost();
      // In another app when they clicked: that isn't leaving this one.
      app.notifications.inFront(false);
      app.click();
      app.notifications.inFront(true);
      if (does === "uses") app.notifications.used();
      else app.notifications.inFront(false);
      if (does === "leaves and is back") app.notifications.inFront(true);
      const opens = does === "leaves and is back";
      app.now(there(askingFor(key, "q1")));
      expect(app.moved).toEqual(opens ? ["there"] : []);
      expect(app.chosen()).toBe(opens ? 1 : 0);
      expect(app.wait()).toBeUndefined();

      const away = await lost();
      away.click();
      away.notifications.used();
      away.wait()!.run();
      expect(away.unreached).toEqual(["there"]);
    }
  });
});

it("#7391: a return to the older app reads both bot switches and pauses under their original ids", () => {
  const home = "a".repeat(32) + ":";
  const away = "b".repeat(32) + ":";
  const until = CLOCK + 60 * 60 * 1000;
  const file = fileOf([home + "marlow@10", away + "pip"], {
    offSavedAt: CLOCK,
    forAWhile: {
      device: null,
      tasks: [],
      bots: [
        { id: home + "pip@20", until },
        { id: away + "marlow", until },
      ],
    },
  });
  // Only these fields reach a bot in the released reader. An @ in either id loses that choice.
  const { off, offFor } = JSON.parse(file);
  expect(off).toEqual([home + "marlow", away + "pip"]);
  expect(offFor).toEqual([
    { bot: home + "pip", until },
    { bot: away + "marlow", until },
  ]);
  expect(readNotificationFile(file)).toMatchObject({
    off: [home + "marlow@10", away + "pip"],
    offSavedAt: CLOCK,
    forAWhile: {
      bots: [
        { id: home + "pip@20", until },
        { id: away + "marlow", until },
      ],
    },
  });
  // A write by the old app leaves the original choices for adoption on the next list.
  const rewritten = readNotificationFile(JSON.stringify({ off, offFor }));
  expect(rewritten.off).toEqual(off);
  expect(rewritten.forAWhile?.bots).toEqual([
    { id: home + "pip", until },
    { id: away + "marlow", until },
  ]);
});

it("#7391: a new bot starts with notifications on even if its old id was muted", async () => {
  const key = "agent:marlow:a";
  const home = "a".repeat(32);
  const listed = (createdAt: number, chat = task(key)) => {
    const read = state([chat]);
    return { ...read, botHomeId: home, bots: read.bots.map((bot) => ({ ...bot, createdAt })) };
  };
  const client = { state: listed(10), handlingEvent: () => true };
  const homes = { homeClients: () => new Map([[home, client]]), useBotHome: () => true };
  const app = await host({ homes });
  app.notifications.update(client.state, false);
  await app.notifications.setBot("marlow", false, home);
  await app.notifications.setOffFor({ botId: "pip" }, "hour", home);

  const file = app.written.at(-1)!;
  const again = await host({ homes, file });
  again.notifications.update(client.state, false);
  expect(again.notifications.offIn(home)).toEqual([
    { id: "marlow", until: null },
    { id: "pip", until: CLOCK + 60 * 60 * 1000 },
  ]);

  // The engine can replace both bots between reads, without ever showing an empty list.
  client.state = listed(20);
  again.notifications.update(client.state, false);
  expect(again.changes.at(-1)?.off).toEqual([]);
  expect(again.changes.at(-1)?.forAWhile).toBeUndefined();
  expect(again.notifications.offIn(home)).toEqual([]);
  client.state = listed(20, asking(key));
  again.notifications.update(client.state, true);
  expect(again.shown).toHaveLength(1);

  const reopened = await host({ homes, file });
  reopened.notifications.update(client.state, false);
  expect((await reopened.notifications.get()).off).toEqual([]);
  expect(await reopened.notifications.setBotIn(home, "marlow", false)).toMatchObject({
    off: ["marlow"],
  });
  expect(readOff(reopened.written.at(-1)!)).toHaveLength(1);
  expect((await reopened.notifications.setBot("marlow", true, home)).off).toEqual([]);
});

it("#7234: the sidebar keeps the other computer's quiet bells only for the same bots", async () => {
  const home = "a".repeat(32);
  const other = "b".repeat(32);
  const listed = (botHomeId: string, createdAt: number) => {
    const read = state([]);
    return { ...read, botHomeId, bots: read.bots.map((bot) => ({ ...bot, createdAt })) };
  };
  const here = { state: listed(home, 1), handlingEvent: () => false };
  const there = { state: listed(other, 2), handlingEvent: () => false };
  const clients = new Map([
    [home, here],
    [other, there],
  ]);
  const homes = { homeClients: () => clients, useBotHome: () => true };
  const app = await host({ homes });
  app.notifications.update(there.state, false);
  await app.notifications.setBot("marlow", false, other);
  await app.notifications.setOffFor({ botId: "pip" }, "hour", other);
  app.notifications.update(here.state, false);
  const quiet = [
    { homeId: other, id: "marlow", until: null },
    { homeId: other, id: "pip", until: CLOCK + 60 * 60 * 1000 },
  ];
  expect(app.changes.at(-1)).toMatchObject({ off: [], elsewhere: quiet });
  const again = await host({ homes, file: app.written.at(-1)! });
  again.notifications.update(here.state, false);
  expect(again.changes.at(-1)?.elsewhere).toEqual(quiet);
  there.state = listed(other, 3);
  again.notifications.update(here.state, false);
  expect(again.changes.at(-1)?.elsewhere).toBeUndefined();
});

it("#7391: an older mute and pause survive a bot computer five minutes ahead", async () => {
  const home = "a".repeat(32);
  const createdAt = CLOCK + 5 * 60_000;
  const until = CLOCK + 60 * 60_000;
  const read = state([]);
  const listed = {
    ...read,
    botHomeId: home,
    bots: read.bots.map((bot) => ({ ...bot, createdAt })),
  };
  const client = { state: listed, handlingEvent: () => false };
  const homes = { homeClients: () => new Map([[home, client]]), useBotHome: () => true };
  const app = await host({
    homes,
    read: async (modified) => {
      modified?.(CLOCK);
      return fileOf([home + ":marlow"], {
        forAWhile: { device: null, tasks: [], bots: [{ id: home + ":pip", until }] },
      });
    },
  });
  app.notifications.update(listed, false);
  await app.notifications.setEnabled(false);
  const again = await host({ homes, file: app.written.at(-1)! });
  again.notifications.update(listed, false);
  expect(again.notifications.offIn(home)).toEqual([
    { id: "marlow", until: null },
    { id: "pip", until },
  ]);
});

it("#7391: the one-day allowance for older mutes and pauses stays fixed while a computer is away", async () => {
  const path = join(tempDir("clawtrate-notify-"), "notifications.json");
  const home = "a".repeat(32);
  const other = "b".repeat(32);
  const until = CLOCK + 60 * 60 * 1000;
  const file = notificationFileAt(path);
  await file.write(
    fileOf([home + ":marlow", other + ":marlow"], {
      forAWhile: {
        device: null,
        tasks: [],
        bots: [
          { id: home + ":pip", until },
          { id: other + ":pip", until },
        ],
      },
    }),
  );
  const saved = Math.floor((await lstat(path)).mtimeMs);
  const listed = (id: string, createdAt: number) => {
    const read = state([]);
    return { ...read, botHomeId: id, bots: read.bots.map((bot) => ({ ...bot, createdAt })) };
  };
  const cutoff = saved + 24 * 60 * 60_000;
  const here = { state: listed(home, cutoff), handlingEvent: () => false };
  const clients = new Map([[home, here]]);
  const homes = { homeClients: () => clients, useBotHome: () => true };
  const app = await host({ homes, read: file.read });
  app.notifications.update(here.state, false);
  expect(app.notifications.offIn(home)).toEqual([
    { id: "marlow", until: null },
    { id: "pip", until },
  ]);
  // A write for one computer must not move the cutoff for a computer still away.
  await app.notifications.setEnabled(false);
  const kept = app.written.at(-1)!;
  expect(readOff(kept)).toContain(home + ":marlow@" + cutoff);
  expect(readNotificationFile(kept).forAWhile?.bots).toContainEqual({
    id: home + ":pip@" + cutoff,
    until,
  });

  const there = { state: listed(other, cutoff + 1), handlingEvent: () => false };
  clients.set(other, there);
  const again = await host({
    homes,
    read: async (modified) => {
      modified?.(saved + 1000);
      return kept;
    },
  });
  again.notifications.update(here.state, false);
  expect(again.notifications.offIn(home)).toEqual(app.notifications.offIn(home));
  expect(again.notifications.offIn(other)).toEqual([]);
  here.state = listed(home, cutoff + 1);
  again.notifications.update(here.state, false);
  expect(again.notifications.offIn(home)).toEqual([]);
});

it("#7391: a switch from before separate homes follows the bot on each computer", async () => {
  const homes = ["a".repeat(32), "b".repeat(32)];
  const clients = new Map(
    homes.map((id, index) => {
      const read = state([]);
      return [
        id,
        {
          state: {
            ...read,
            botHomeId: id,
            bots: read.bots.map((bot) => ({ ...bot, createdAt: 10 + index })),
          },
          handlingEvent: () => false,
        },
      ] as const;
    }),
  );
  const app = await host({
    homes: { homeClients: () => clients, useBotHome: () => true },
    file: fileOf(["marlow"]),
  });
  app.notifications.update(clients.get(homes[0]!)!.state, false);
  await app.notifications.setEnabled(true);
  expect(readOff(app.written.at(-1)!)).toEqual([homes[0] + ":marlow@10", homes[1] + ":marlow@11"]);
});

it("#3721: a bot's notification switch follows its home across a restart with matching bot IDs", async () => {
  const key = "agent:marlow:a";
  const a = "a".repeat(32);
  const b = "b".repeat(32);
  const here = { ...state([task(key)]), botHomeId: a };
  const there = { ...state([task(key)], "other"), botHomeId: b };
  const clients = new Map([
    [a, { state: here, handlingEvent: () => true }],
    [b, { state: there, handlingEvent: () => true }],
  ]);
  const homes = { homeClients: () => clients, useBotHome: () => false };
  const app = await host({ homes });
  app.notifications.update(here, false);
  expect((await app.notifications.setBot("marlow", false, a)).off).toEqual(["marlow"]);
  const again = await host({ homes, file: app.written[0]! });
  again.notifications.update(there, false);
  expect((await again.notifications.get()).off).toEqual([]);
  await expect(again.notifications.setBot("marlow", false, a)).rejects.toThrow();
  for (const [id, client] of clients)
    client.state = { ...state([asking(key)], id === a ? GATEWAY : "other"), botHomeId: id };
  again.notifications.update(there, false);
  expect(again.shown).toHaveLength(1);
  again.notifications.update(here, false);
  expect(again.changes.at(-1)?.off).toEqual(["marlow"]);

  const older = await host({ homes, file: JSON.stringify({ off: ["marlow"] }) });
  older.notifications.update(here, false);
  expect((await older.notifications.setBot("marlow", true, a)).off).toEqual([]);
  older.notifications.update(there, false);
  expect((await older.notifications.get()).off).toEqual(["marlow"]);
});

/** A task with nothing open on the record: it neither waits, runs nor is queued. */
const ended = (key: string) => task(key, { status: "idle" });

it("#3783: a question still open while its task runs, is queued or waits on another request keeps its notification, closed once nothing is open", async () => {
  const app = await host({ answer: "shown" });
  const a = "agent:marlow:a";
  app.notifications.update(state([task(a)]), false);
  app.notifications.update(state([askingFor(a, "q1")]), true);
  const q1 = () => app.shown[0]!;
  expect(app.shown).toHaveLength(1);
  // A later message runs, then another waits its turn, with q1 still open on the record.
  for (const status of ["running", "queued"] as const) {
    app.notifications.update(state([task(a, { status })]), true);
    expect(q1().closed).toBe(false);
  }
  // That run asks for approval a2: the task waits on a2, and q1 is still open.
  app.notifications.update(
    state([
      task(a, {
        status: "waiting",
        waitingFor: "approval",
        asking: { requestId: "a2", kind: "approval", prompt: "Run it?", createdAt: 2 },
      }),
    ]),
    true,
  );
  expect(q1().closed).toBe(false);
  // The run ends and the task waits on q1 again: neither is closed, for either may be open.
  app.notifications.update(state([askingFor(a, "q1")]), true);
  expect(app.shown.map((each) => each.closed)).not.toContain(true);
  // Answered, and nothing open on the task: now every one of its notifications closes.
  app.notifications.update(state([ended(a)]), true);
  expect(app.shown.map((each) => each.closed)).not.toContain(false);
});

it("#3783: a request's notification goes once its task moves past it, only that one, and the same request asked again makes none", async () => {
  const app = await host({ answer: "shown" });
  const a = "agent:marlow:a";
  const b = "agent:pip:b";
  app.notifications.update(state([task(a), task(b)]), false);
  app.notifications.update(state([askingFor(a, "r1"), askingFor(b, "r2")]), true);
  const banners = () => app.shown.map((each) => [each.text.title, each.closed]);
  expect(banners()).toEqual([
    ["Marlow", false],
    ["Pip", false],
  ]);

  // Answered elsewhere and its run over: nothing open on Marlow's task, and its notification is
  // closed; Pip's stays.
  app.notifications.update(state([ended(a), askingFor(b, "r2")]), true);
  expect(banners()).toEqual([
    ["Marlow", true],
    ["Pip", false],
  ]);

  // The same request again after a move away and back: no second notification.
  app.notifications.update(state([askingFor(a, "r1"), askingFor(b, "r2")]), true);
  expect(app.shown).toHaveLength(2);
  // A read that isn't of the connection open now says nothing of what was answered.
  const disconnected = state([task(a), task(b)]);
  app.notifications.update(
    { ...disconnected, connection: { ...disconnected.connection, status: "disconnected" } },
    false,
  );
  expect(banners()).toEqual([
    ["Marlow", true],
    ["Pip", false],
  ]);

  // Connected again, the task waits on that request once more; its next request is news of its
  // own, and a catch-up that settles Pip's closes Pip's.
  app.notifications.update(state([askingFor(a, "r1"), askingFor(b, "r2")]), false);
  app.notifications.update(state([askingFor(a, "r3"), askingFor(b, "r2")]), true);
  app.notifications.update(state([askingFor(a, "r3"), ended(b)]), false);
  expect(banners()).toEqual([
    ["Marlow", true],
    ["Pip", true],
    ["Marlow", false],
  ]);

  // Chosen in the moment before its request is answered elsewhere: the system has taken it, so
  // nothing is closed, and the window opens its task, which has moved on. Nothing is answered.
  app.shown[2]!.events.chosen();
  app.notifications.update(state([task(a), task(b)]), true);
  expect(app.shown[2]!.closed).toBe(false);
  expect(app.notifications.take()).toEqual({
    gatewayId: GATEWAY,
    botId: "marlow",
    taskKey: a,
    sessionId: `s-${a}`,
    card: "question",
    requestId: "r3",
  });
  expect(app.shown).toHaveLength(3);
});

it("#3875 review: on macOS a kept notification, and a task's next one after its own was withdrawn, each hand over their own request", async () => {
  const app = await host({ platform: "darwin", answer: "shown" });
  const key = "agent:marlow:a";
  app.notifications.update(state([task(key)]), false);
  // Kept: chosen while its request waits, it hands over that request.
  app.notifications.update(state([askingFor(key, "q1")]), true);
  app.shown[0]!.events.chosen();
  expect(app.notifications.take()).toMatchObject({ taskKey: key, requestId: "q1" });
  // Another request's: withdrawn once nothing can still be open on its task.
  app.notifications.update(state([ended(key)]), true);
  app.notifications.update(state([askingFor(key, "q2")]), true);
  expect(app.shown).toHaveLength(2);
  app.notifications.update(state([ended(key)]), true);
  expect(app.shown[1]!.closed).toBe(true);
  // The same request settled never shows again; the task's next request is a notification of
  // its own, and chosen, it hands over that request, not the one withdrawn.
  app.notifications.update(state([askingFor(key, "q2")]), true);
  expect(app.shown).toHaveLength(2);
  app.notifications.update(state([ended(key)]), true);
  app.notifications.update(state([askingFor(key, "q3")]), true);
  expect(app.shown).toHaveLength(3);
  app.shown[2]!.events.chosen();
  expect(app.notifications.take()).toMatchObject({ taskKey: key, requestId: "q3" });
});

it("#3875 on systems other than macOS, Windows and Linux an answered request's notification is left as main leaves it", async () => {
  // Windows closes them too (#3924, windows-toast-resolution.test.ts), and so does Linux (#6985).
  const keys = ["agent:marlow:t0"];
  const closed: boolean[] = [];
  const other = await host({
    platform: "freebsd",
    system: {
      show(_text, events) {
        const at = closed.push(false) - 1;
        events.shown();
        return { close: () => (closed[at] = true) };
      },
    },
  });
  other.notifications.update(state([task(keys[0]!)]), false);
  other.notifications.update(state([askingFor(keys[0]!, "r0")]), true);
  other.notifications.update(state([ended(keys[0]!)]), true);
  expect(closed).toEqual([false]);
});

/** Nothing on Linux marks a notification with an id: only macOS looks in Notification Center. */
const NO_MARK = {
  added: () => false,
  mark: (): boolean => {
    throw new Error("Nothing on Linux marks a notification with an id");
  },
};

/** The desktop host's notifications on Linux, through Electron's, over a notification service. */
async function onLinux(service = linuxNotificationService()) {
  const icon = notificationIcon("linux", join("/app", "resources"));
  const app = await host({
    platform: "linux",
    system: electronNotifier(service.Notification, NO_MARK, undefined, undefined, icon),
  });
  return { ...app, service, icon };
}

/** Waiting on `requestId`, as an engine that lists the task's open requests says it. */
const waitsOn = (key: string, requestId: string, kind: "question" | "approval" = "question") =>
  task(key, {
    status: "waiting",
    waitingFor: kind,
    asking: { requestId, kind, prompt: "Which notes?", createdAt: 1 },
    openRequests: [requestId],
  });

describe("notifications on Linux", () => {
  const [a, b, c, d] = ["agent:marlow:a", "agent:marlow:b", "agent:pip:c", "agent:pip:d"];
  const methods = (service: ReturnType<typeof linuxNotificationService>) =>
    service.calls.map((each) => each.method);

  it("#6985: an answered question's or approval's notification is taken out of the notification list, its banner gone or not; others stay", async () => {
    const { notifications, service } = await onLinux();
    const failed = task(d, { status: "failed" });
    notifications.update(state([task(a), task(b), task(c), task(d)]), false);
    notifications.update(
      state([waitsOn(a, "q1"), waitsOn(b, "r2", "approval"), waitsOn(c, "q3"), failed]),
      true,
    );
    expect(service.notifications.map((each) => each.body)).toEqual([
      "Tidy the notes\nHas a question for you.",
      "Tidy the notes\nNeeds your approval.",
      "Tidy the notes\nHas a question for you.",
      "Tidy the notes\nCouldn't finish.",
    ]);
    // The banners of the first question and of the failure go into the list, and the app hears
    // nothing of it.
    service.away(service.notifications[0]!);
    service.away(service.notifications[3]!);
    expect(service.states()).toEqual(["list", "banner", "banner", "list"]);

    // Answered on another device: its run goes on, and its notification leaves the list.
    notifications.update(
      state([
        task(a, { openRequests: [] }),
        waitsOn(b, "r2", "approval"),
        waitsOn(c, "q3"),
        failed,
      ]),
      true,
    );
    expect(service.states()).toEqual(["gone", "banner", "banner", "list"]);
    // The approval's task ends with its banner still up: it goes too. The question still
    // waiting and the failure stay.
    notifications.update(state([ended(a), ended(b), waitsOn(c, "q3"), failed]), true);
    expect(service.states()).toEqual(["gone", "gone", "banner", "list"]);
    expect(methods(service)).toEqual([
      "Notify",
      "Notify",
      "Notify",
      "Notify",
      "CloseNotification",
      "CloseNotification",
    ]);
  });

  it("#6985: one chosen from the list brings the window to its task once, and nothing closes it again", async () => {
    const { notifications, service, chosen } = await onLinux();
    notifications.update(state([task(a)]), false);
    notifications.update(state([waitsOn(a, "q1")]), true);
    service.away(service.notifications[0]!);
    service.click(service.notifications[0]!);
    expect(chosen()).toBe(1);
    expect(notifications.take()).toMatchObject({ taskKey: a, card: "question", requestId: "q1" });
    // Answered from there: Electron let go of it with the click, and the service is asked nothing.
    notifications.update(state([ended(a)]), true);
    expect(methods(service)).toEqual(["Notify"]);
  });

  it("#6985: the limit: one the service closed itself is let go, as Electron lets go of it, and KDE keeps an expired one in its history", async () => {
    // Electron 45.7 destroys its libnotify notification once the service says it closed it
    // (`LibnotifyNotification::OnNotificationClosed`), so no `CloseNotification` names it after
    // that. KDE says so of one it marks expired, minutes after it came, and keeps it in its
    // history; GNOME says it only of one the person dismissed.
    const { notifications, service } = await onLinux();
    notifications.update(state([task(a), task(c)]), false);
    notifications.update(state([waitsOn(a, "q1"), waitsOn(c, "q3")]), true);
    service.away(service.notifications[0]!);
    service.expire(service.notifications[0]!);
    service.dismiss(service.notifications[1]!);
    notifications.update(state([ended(a), ended(c)]), true);
    expect(service.states()).toEqual(["expired", "gone"]);
    expect(methods(service)).toEqual(["Notify", "Notify"]);
  });

  it("#6985: a quit takes the app's notifications still in the list out of it", async () => {
    const { notifications, service } = await onLinux();
    notifications.update(state([task(a), task(d)]), false);
    notifications.update(state([waitsOn(a, "q1"), task(d, { status: "failed" })]), true);
    service.away(service.notifications[1]!);
    notifications.stop();
    expect(service.states()).toEqual(["gone", "gone"]);
  });

  it("#6985: one no notification service took says that the last one couldn't be shown, never that notifications are off, until one is shown", async () => {
    const { notifications, service, changes, written } = await onLinux();
    const before = await notifications.get();
    service.stop();
    notifications.update(state([task(a)]), false);
    notifications.update(state([waitsOn(a, "q1")]), true);
    expect(service.notifications).toEqual([]);
    expect(await notifications.get()).toEqual({ ...before, system: "failed" });
    service.start();
    notifications.showOwn("Ready", () => {});
    expect(await notifications.get()).toEqual({ ...before, system: "on" });
    expect(changes.map((each) => each.system)).toEqual(["failed", "on"]);
    expect(written).toEqual([]);
  });

  it("#6985: without libnotify the app says from the start that this system can't show notifications; macOS and Windows say nothing of it", async () => {
    const { notifications, service } = await onLinux(
      linuxNotificationService({ libnotify: false }),
    );
    expect((await notifications.get()).system).toBe("unsupported");
    notifications.update(state([task(a)]), false);
    notifications.update(state([waitsOn(a, "q1")]), true);
    expect(service.calls).toEqual([]);
    expect((await notifications.get()).system).toBe("unsupported");
    for (const platform of ["darwin", "win32"]) {
      const { Notification } = linuxNotificationService({ libnotify: false });
      const elsewhere = await host({ platform, system: electronNotifier(Notification, NO_MARK) });
      expect((await elsewhere.notifications.get()).system, platform).toBe("unknown");
    }
  });

  it("#6985: each notification carries the app's icon and names the app's desktop entry; this computer is a Linux one", async () => {
    const { notifications, service, icon } = await onLinux();
    expect(icon).toBe(join("/app", "resources", "icon.png"));
    notifications.update(state([task(a)]), false);
    notifications.update(state([waitsOn(a, "q1")]), true);
    expect(service.notifications.map((each) => each.icon)).toEqual([icon]);
    expect((await notifications.get()).platform).toBe("linux");
    // Electron names the app's desktop entry to the service with each one, by `desktopName`, so the
    // service can tell they are Clawtrate's.
    const app = JSON.parse(await readFile(join(import.meta.dirname, "../package.json"), "utf8"));
    expect(app.desktopName).toBe("clawtrate.desktop");
    // macOS and Windows show the app's own icon and take none from here; any other system is
    // named as one.
    for (const platform of ["darwin", "win32"])
      expect(notificationIcon(platform, join("/app", "resources")), platform).toBeUndefined();
    const other = await host({ platform: "freebsd" });
    expect((await other.notifications.get()).platform).toBe("other");
  });
});

it("#3783: on macOS a request answered before its notification is delivered is closed once it is, by a single close", async () => {
  const key = "agent:marlow:a";
  let delivered = false;
  let closes = 0;
  // Electron 45 lets go of its delegate on close, and macOS removes only a delivered notification.
  let heard = true;
  let deliver: () => void = () => {
    throw new Error("No notification was asked for");
  };
  const system: SystemNotifier = {
    show(_text, events) {
      deliver = () => {
        delivered = true;
        if (heard) events.shown();
      };
      return {
        close() {
          closes += 1;
          delivered = false;
          heard = false;
          events.closed();
        },
      };
    },
  };
  const app = await host({ system, platform: "darwin" });
  app.notifications.update(state([task(key)]), false);
  app.notifications.update(state([askingFor(key, "q1")]), true);
  app.notifications.update(state([ended(key)]), true);
  expect(delivered).toBe(false);
  deliver();
  expect({ delivered, closes }).toEqual({ delivered: false, closes: 1 });
});

it("F-737: choosing the menu bar line brings up the waiting task with system notifications off", async () => {
  const app = await host({ system: NO_SYSTEM_NOTIFICATIONS });
  const waiting = state([asking("agent:pip:a")]);
  app.engineNow(waiting);
  const bar = menuBarOf("darwin", waiting)!;
  const menu = menuBarTemplate(bar, { open() {}, quit() {}, choose: app.notifications.choose });
  menu[0]!.click!();
  expect(app.chosen()).toBe(1);
  expect(app.notifications.take()).toEqual({
    gatewayId: GATEWAY,
    taskKey: "agent:pip:a",
    botId: "pip",
    sessionId: "s-agent:pip:a",
    card: "approval",
  });
  expect(app.notifications.take()).toBeNull();
});

describe("a menu bar row kept open while the task changes", () => {
  const key = "agent:marlow:a";
  const clickFor = (row: Task, choose: ReturnType<typeof startNotifications>["choose"]) =>
    menuBarTemplate(menuBarOf("darwin", state([row]))!, { open() {}, quit() {}, choose })[0]!
      .click!;

  it("#7232: an answered or replaced question leaves the window on its computer", async () => {
    const original = askingFor(key, "q1");
    const there = (row: Task) => ({ ...state([row]), botHomeId: "there" });
    const client = { state: there(original), handlingEvent: () => true };
    const useBotHome = vi.fn(() => true);
    const app = await host({
      homes: { homeClients: () => new Map([["there", client]]), useBotHome },
    });
    app.engineNow({ ...state([original], "other"), botHomeId: "here" });
    const click = clickFor(original, app.notifications.choose);
    for (const row of [task(key), askingFor(key, "q2")]) {
      client.state = there(row);
      click();
      expect(useBotHome).not.toHaveBeenCalled();
      expect(app.chosen()).toBe(0);
      expect(app.notifications.take()).toBeNull();
    }
    client.state = there(original);
    click();
    expect(useBotHome).toHaveBeenCalledExactlyOnceWith("there");
    app.engineNow(client.state);
    expect(app.notifications.take()).toMatchObject({ taskKey: key, requestId: "q1" });
  });

  it("#7232: the menu opens a routine's unanswered question while its next run works in the same chat", async () => {
    const app = await host();
    const routine = { id: "daily", name: "Read notes", at: 1 };
    const original = { ...askingFor(key, "q1"), routine };
    app.engineNow(state([original]));
    const click = clickFor(original, app.notifications.choose);
    const next = (status: "queued" | "running", openRequests: string[]) =>
      state([task(key, { routine: { ...routine, at: 2 }, status, openRequests })]);

    app.engineNow(next("queued", ["q1"]));
    click();
    expect(app.chosen()).toBe(1);
    app.engineNow(next("running", ["q1"]));
    expect(app.notifications.take()).toMatchObject({
      taskKey: key,
      card: "question",
      requestId: "q1",
    });

    click();
    expect(app.chosen()).toBe(2);
    app.engineNow(next("running", []));
    expect(app.notifications.take()).toBeNull();
    click();
    expect(app.chosen()).toBe(2);
  });

  it("#7232: a question still open behind another one opens its own card", async () => {
    const app = await host();
    const click = clickFor(askingFor(key, "q1"), app.notifications.choose);
    const other = askingFor(key, "q2");
    app.engineNow(state([{ ...other, openRequests: ["q2", "q1"] }]));
    click();
    expect(app.notifications.take()).toMatchObject({ taskKey: key, requestId: "q1" });
    app.engineNow(state([{ ...other, openRequests: ["q2"] }]));
    click();
    expect(app.chosen()).toBe(1);
    expect(app.notifications.take()).toBeNull();
  });

  it("#7232: a question answered while the window opens no longer takes the chat", async () => {
    const app = await host();
    const original = askingFor(key, "q1");
    app.engineNow(state([original]));
    clickFor(original, app.notifications.choose)();
    expect(app.chosen()).toBe(1);
    app.engineNow(state([askingFor(key, "q2")]));
    expect(app.notifications.take()).toBeNull();
  });

  it("#7232: on an older engine the same chat must still need the same kind of answer", async () => {
    const app = await host();
    const older = clickFor(asking(key), app.notifications.choose);
    app.engineNow(state([task(key)]));
    older();
    app.engineNow(state([task(key, { status: "waiting", waitingFor: "question" })]));
    older();
    expect(app.chosen()).toBe(0);
    app.engineNow(state([asking(key)]));
    older();
    expect(app.notifications.take()).toMatchObject({ taskKey: key, card: "approval" });
  });

  it("#7232: a question the bot still waits on opens when the engine's list of open ones leaves it out", async () => {
    const app = await host();
    const row = { ...askingFor(key, "q1"), openRequests: [] };
    app.engineNow(state([row]));
    clickFor(row, app.notifications.choose)();
    expect(app.chosen()).toBe(1);
    expect(app.notifications.take()).toMatchObject({ taskKey: key, requestId: "q1" });
  });

  it("#7232: only the reply to Slack that waited when the menu opened can take the chat", async () => {
    const app = await host();
    const reply = (seq: number) =>
      task(key, {
        status: "done",
        serviceWaits: [{ seq, stands: "post", service: "slack", place: null, at: 1 }],
      });
    const click = clickFor(reply(7), app.notifications.choose);
    app.engineNow(state([reply(8)]));
    click();
    expect(app.chosen()).toBe(0);
    app.engineNow(state([reply(7)]));
    click();
    expect(app.notifications.take()).toMatchObject({ card: "approval", requestId: "service-7" });
  });
});

describe("the desktop host's notifications", () => {
  it("F-204 shows the event through the system, under the bot's name", async () => {
    const { notifications, shown } = await host();
    notifications.update(state([task("agent:marlow:a")]), true);
    notifications.update(state([asking("agent:marlow:a")]), true);
    expect(shown.map((each) => each.text)).toEqual([
      { title: "Marlow", body: "Tidy the notes\nNeeds your approval." },
    ]);
  });

  it("#7372 F-204: the window's focus and the chat it shows silence that chat alone", async () => {
    const { notifications, shown } = await host({ focused: true });
    const [A, B, C] = ["agent:marlow:a", "agent:marlow:b", "agent:pip:c"] as const;
    const titled = (each: Task) => ({ ...each, title: each.key });
    notifications.showing("marlow");
    notifications.showingTask(A);
    notifications.update(state([A, B, C].map((key) => titled(task(key)))), true);
    notifications.update(state([A, B, C].map((key) => titled(asking(key)))), true);
    expect(shown.map((each) => each.text.body.split("\n")[0])).toEqual([B, C]);
    // The person goes to that one.
    notifications.showingTask(B);
    notifications.update(state([A, B, C].map((key) => titled(task(key)))), true);
    notifications.update(state([A, B, C].map((key) => titled(asking(key)))), true);
    expect(shown.slice(2).map((each) => each.text.body.split("\n")[0])).toEqual([A, C]);
  });

  it("F-204 the window saying no bot is on screen lets that bot notify again", async () => {
    const { notifications, shown } = await host({ focused: true });
    notifications.showing("marlow");
    notifications.showing(null);
    notifications.update(state([task("agent:marlow:a")]), true);
    notifications.update(state([asking("agent:marlow:a")]), true);
    expect(shown).toHaveLength(1);
  });

  it("#3535: call replies stay quiet until hang-up while approvals still notify", async () => {
    for (const focused of [true, false]) {
      const { notifications, shown, armed } = await host({ focused });
      const key = "agent:marlow:a";
      const finish = () => {
        notifications.update(state([task(key, { status: "running" })]), true);
        notifications.update(state([task(key, { status: "done" })]), true);
        for (const timer of armed()) timer.run();
      };
      notifications.calling(key);
      finish();
      expect(shown).toHaveLength(0);
      notifications.update(state([asking(key)]), true);
      expect(shown).toHaveLength(1);
      notifications.calling(null);
      finish();
      expect(shown).toHaveLength(2);
    }
  });

  it("F-202 a bot switched off stays off from the start", async () => {
    let answer: (text: string) => void = () => {};
    const shown: string[] = [];
    const notifications = startNotifications({
      system: {
        show: (text) => (shown.push(text.title), { close: () => {} }),
      },
      file: {
        read: () => new Promise<string>((done) => (answer = done)),
        write: async () => {},
      },
      platform: "win32",
      focused: () => false,
      current: () => state([]),
      now: () => CLOCK,
      setTimer: () => null,
      clearTimer: () => {},
      changed: () => {},
      chosen: () => {},
    });
    notifications.update(state([task("agent:marlow:a")]), true);
    notifications.update(state([asking("agent:marlow:a")]), true);
    answer(JSON.stringify({ off: ["marlow"] }));
    await notifications.ready;
    notifications.update(state([task("agent:marlow:b")]), true);
    notifications.update(state([asking("agent:marlow:b")]), true);
    expect(shown).toEqual([]);
    expect(await notifications.get()).toEqual({
      enabled: true,
      off: ["marlow"],
      system: "unknown",
      platform: "win32",
      quiet: QUIET_HOURS_DEFAULT,
      tasks: [],
    });
  });

  it("F-202 a switch turned off is kept in the file first, then silences that bot", async () => {
    const { notifications, shown, written, changes } = await host();
    const after = await notifications.setBot("pip", false);
    expect(written).toEqual([fileOf(["pip"])]);
    expect(after.off).toEqual(["pip"]);
    expect(changes.at(-1)?.off).toEqual(["pip"]);
    notifications.update(state([task("agent:marlow:a"), task("agent:pip:b")]), true);
    notifications.update(state([asking("agent:marlow:a"), asking("agent:pip:b")]), true);
    expect(shown.map((each) => each.text.title)).toEqual(["Marlow"]);
    expect((await notifications.setBot("pip", true)).off).toEqual([]);
    expect(written.at(-1)).toBe(fileOf([]));
  });

  it("F-202 two quick presses keep both switches, each written after the one before", async () => {
    const writes: string[] = [];
    let finish: () => void = () => {};
    const run = await host({
      write: (text) => {
        writes.push(text);
        // The first write waits; the second press comes meanwhile.
        return writes.length === 1
          ? new Promise<void>((done) => (finish = done))
          : Promise.resolve();
      },
    });
    const first = run.notifications.setBot("marlow", false);
    const second = run.notifications.setBot("pip", false);
    await Promise.resolve();
    expect(writes).toEqual([fileOf(["marlow"])]);
    finish();
    await first;
    expect((await second).off).toEqual(["marlow", "pip"]);
    expect(writes.at(-1)).toBe(fileOf(["marlow", "pip"]));
  });

  it("F-202 a switch the file couldn't keep changes nothing, and the next press still works", async () => {
    let fail = true;
    const run = await host({
      write: () => (fail ? Promise.reject(new Error("disk full")) : Promise.resolve()),
    });
    await expect(run.notifications.setBot("pip", false)).rejects.toThrow("disk full");
    fail = false;
    expect((await run.notifications.setBot("marlow", false)).off).toEqual(["marlow"]);
  });

  it("F-202 a switch the file couldn't keep changes nothing", async () => {
    const { notifications, changes } = await host({
      write: () => Promise.reject(new Error("disk full")),
    });
    await expect(notifications.setBot("pip", false)).rejects.toThrow("disk full");
    expect((await notifications.get()).off).toEqual([]);
    expect(changes).toEqual([]);
  });

  it("F-202 the switches are read back from this device at start, before anything is compared", async () => {
    const { notifications, shown } = await host({ file: JSON.stringify({ off: ["marlow"] }) });
    expect((await notifications.get()).off).toEqual(["marlow"]);
    notifications.update(state([task("agent:marlow:a")]), true);
    notifications.update(state([asking("agent:marlow:a")]), true);
    expect(shown).toEqual([]);
  });

  it("F-202 a damaged or oversized file is unreadable, and invalid bot ids are left out", async () => {
    expect(() => readOff("{not json")).toThrow();
    expect(readOff(JSON.stringify({ off: "pip" }))).toEqual([]);
    expect(
      readOff(JSON.stringify({ off: ["pip", "pip", 7, "", "x".repeat(300), "a/b", "é"] })),
    ).toEqual(["pip"]);
    const many = Array.from({ length: MAX_NOTIFICATIONS_OFF + 5 }, (_, at) => `bot-${at}`);
    expect(readOff(JSON.stringify({ off: many }))).toHaveLength(MAX_NOTIFICATIONS_OFF);
    expect(() => readOff(`{"off":["pip"]}${" ".repeat(MAX_NOTIFICATION_FILE_BYTES)}`)).toThrow();
    const { notifications } = await host();
    await expect(notifications.setBot("", false)).rejects.toThrow();
    await expect(notifications.setBot("pip", "no")).rejects.toThrow();
  });

  it("F-204 the system's answer is unknown until a notification is shown, then on", async () => {
    const { notifications, changes } = await host({ answer: "shown" });
    expect((await notifications.get()).system).toBe("unknown");
    notifications.update(state([task("agent:marlow:a")]), true);
    notifications.update(state([asking("agent:marlow:a")]), true);
    expect(await notifications.get()).toEqual({
      enabled: true,
      off: [],
      system: "on",
      platform: "darwin",
      quiet: QUIET_HOURS_DEFAULT,
      tasks: [],
    });
    expect(changes.map((each) => each.system)).toEqual(["on"]);
  });

  it("F-204 a system that has notifications off is said once, and each event still tries it", async () => {
    const run = await host({ answer: "failed" });
    run.notifications.update(state([task("agent:marlow:a"), task("agent:pip:b")]), true);
    run.notifications.update(state([asking("agent:marlow:a"), task("agent:pip:b")]), true);
    run.notifications.update(state([asking("agent:marlow:a"), asking("agent:pip:b")]), true);
    expect((await run.notifications.get()).system).toBe("off");
    expect(run.changes.map((each) => each.system)).toEqual(["off"]);
    // Nothing nags, and turning them on in the system works from the next event.
    expect(run.shown).toHaveLength(2);
    run.shown[1]!.events.shown();
    expect((await run.notifications.get()).system).toBe("on");
  });

  it("#8540: Windows confirms a disabled switch and checks it again on return without a test toast", async () => {
    const setting = vi.fn(async (): Promise<"on" | "off"> => "off");
    const show = vi.fn(() => null);
    const { notifications, written } = await host({ platform: "win32", system: { show, setting } });
    notifications.inFront(true);
    expect((await notifications.get()).system).toBe("off");
    notifications.inFront(false);
    setting.mockRejectedValueOnce(new Error("Unavailable"));
    notifications.inFront(true);
    expect((await notifications.get()).system).toBe("off");
    setting.mockResolvedValueOnce("on");
    notifications.inFront(true);
    expect((await notifications.get()).system).toBe("on");
    expect(show).not.toHaveBeenCalled();
    expect(written).toEqual([]);
  });

  it("#5949: a failed Windows notification leaves choices alone and the next success clears the failure", async () => {
    const { notifications, shown, written } = await host({
      platform: "win32",
      file: JSON.stringify({ off: ["pip"] }),
    });
    const before = await notifications.get();
    notifications.update(state([task("agent:marlow:a")]), true);
    notifications.update(state([asking("agent:marlow:a")]), true);
    shown[0]!.events.failed();
    expect(await notifications.get()).toEqual({ ...before, system: "failed" });

    notifications.showOwn("Ready", () => {});
    shown[1]!.events.shown();
    expect(await notifications.get()).toEqual({ ...before, system: "on" });
    notifications.showOwn("Again", () => {});
    shown[2]!.events.failed();
    expect(await notifications.get()).toEqual({ ...before, system: "failed" });
    expect(written).toEqual([]);
  });

  it("F-207 choosing a notification brings the window, which takes its task once", async () => {
    const run = await host();
    expect(run.notifications.take()).toBeNull();
    run.notifications.update(state([task("agent:marlow:a")]), true);
    run.notifications.update(state([asking("agent:marlow:a")]), true);
    run.shown[0]!.events.chosen();
    expect(run.chosen()).toBe(1);
    expect(run.notifications.take()).toEqual({
      gatewayId: GATEWAY,
      botId: "marlow",
      taskKey: "agent:marlow:a",
      sessionId: "s-agent:marlow:a",
      card: "approval",
    });
    expect(run.notifications.take()).toBeNull();
  });

  it("F-207 of two requests waiting in one task, each notification hands over its own", async () => {
    const run = await host();
    const waitsOn = (requestId: string) =>
      task("agent:marlow:a", {
        status: "waiting",
        waitingFor: "approval",
        asking: { requestId, kind: "approval", prompt: "Delete the logs?", createdAt: 1 },
      });
    run.notifications.update(state([task("agent:marlow:a")]), true);
    run.notifications.update(state([waitsOn("turn-1:call-1")]), true);
    run.notifications.update(state([waitsOn("turn-2:call-1")]), true);
    expect(run.shown).toHaveLength(2);
    run.shown[1]!.events.chosen();
    expect(run.notifications.take()).toMatchObject({
      card: "approval",
      requestId: "turn-2:call-1",
    });
    run.shown[0]!.events.chosen();
    expect(run.notifications.take()).toMatchObject({
      card: "approval",
      requestId: "turn-1:call-1",
    });
  });

  it("F-204 keeps at most MAX_NOTICES_SHOWN for their choice, closing the oldest", async () => {
    const run = await host();
    const keys = Array.from({ length: MAX_NOTICES_SHOWN + 2 }, (_, at) => `agent:marlow:${at}`);
    run.notifications.update(state(keys.map((key) => task(key))), true);
    run.notifications.update(state(keys.map((key) => asking(key))), true);
    expect(run.shown.filter((each) => each.closed)).toHaveLength(2);
    expect(run.shown[0]!.closed && run.shown[1]!.closed).toBe(true);
    run.notifications.stop();
    expect(run.shown.every((each) => each.closed)).toBe(true);
  });

  it("F-204 on Windows a banner that times out stays in Action Center, among the MAX_NOTICES_SHOWN kept", async () => {
    const windows = windowsToasts();
    const run = await host({ platform: "win32", system: windows.system });
    const keys = Array.from({ length: MAX_NOTICES_SHOWN + 2 }, (_, at) => `agent:marlow:${at}`);
    run.notifications.update(state(keys.map((key) => task(key))), true);
    // One at a time: each comes up, and its banner times out into Action Center.
    for (let at = 0; at < keys.length; at += 1) {
      run.notifications.update(
        state(keys.map((key, each) => (each <= at ? asking(key) : task(key)))),
        true,
      );
      windows.make();
      windows.timeOut(windows.toasts[at]!);
    }
    expect(windows.states()).toEqual(["gone", "gone", ...Array(MAX_NOTICES_SHOWN).fill("center")]);
    // One in Action Center still opens its task.
    windows.click(windows.toasts[5]!);
    expect(run.chosen()).toBe(1);
    expect(run.notifications.take()).toMatchObject({ taskKey: "agent:marlow:5" });
    // Quitting closes every one kept for its choice, those in Action Center too.
    run.notifications.stop();
    expect(windows.states().filter((each) => each !== "gone")).toEqual([]);
  });

  it("F-204 on Windows, of MAX_NOTICES_SHOWN + 1 at once, the oldest is closed once its toast is made, and never stays", async () => {
    const windows = windowsToasts();
    const run = await host({ platform: "win32", system: windows.system });
    const keys = Array.from({ length: MAX_NOTICES_SHOWN + 1 }, (_, at) => `agent:marlow:${at}`);
    run.notifications.update(state(keys.map((key) => task(key))), true);
    run.notifications.update(state(keys.map((key) => asking(key))), true);
    // The last waits: every one kept waits for its toast, and none can be closed for it yet.
    expect(windows.states()).toEqual(Array(MAX_NOTICES_SHOWN).fill("coming"));
    windows.make();
    expect(windows.states()).toEqual(["gone", ...Array(MAX_NOTICES_SHOWN).fill("banner")]);
    // The newest are each still there for their choice.
    windows.click(windows.toasts[MAX_NOTICES_SHOWN]!);
    expect(run.notifications.take()).toMatchObject({
      taskKey: `agent:marlow:${MAX_NOTICES_SHOWN}`,
    });
  });

  it("F-204 on Windows one chosen or failed is let go at once; one dismissed stays in Action Center, and is closed in its turn", async () => {
    const windows = windowsToasts();
    const run = await host({ platform: "win32", system: windows.system });
    const keys = Array.from({ length: MAX_NOTICES_SHOWN + 3 }, (_, at) => `agent:marlow:${at}`);
    const first = keys.slice(0, 3);
    run.notifications.update(state(keys.map((key) => task(key))), true);
    run.notifications.update(
      state(keys.map((key) => (first.includes(key) ? asking(key) : task(key)))),
      true,
    );
    windows.fail(windows.toasts[2]!);
    windows.make();
    windows.click(windows.toasts[0]!);
    expect(run.notifications.take()).toMatchObject({ taskKey: "agent:marlow:0" });
    windows.dismiss(windows.toasts[1]!);
    expect(windows.toasts[1]!.state).toBe("center");
    // MAX_NOTICES_SHOWN more: the dismissed one makes room, out of Action Center.
    run.notifications.update(state(keys.map((key) => asking(key))), true);
    windows.make();
    expect(windows.states()).toEqual([
      "gone",
      "gone",
      "gone",
      ...Array(MAX_NOTICES_SHOWN).fill("banner"),
    ]);
    expect(windows.toasts.filter((each) => each.closed)).toEqual([windows.toasts[1]]);
    expect(run.chosen()).toBe(1);
  });

  it("F-204 on Windows the limit: one closed as its banner goes to Action Center, before Electron hears, is hidden, not removed", async () => {
    // Electron 45 removes a toast from Action Center only once it has heard the banner go; a
    // close before then is `Hide`, which no longer reaches it there. The host can't tell the two
    // apart, and Electron gives Windows apps no other way to remove one.
    for (const heardFirst of [true, false]) {
      const windows = windowsToasts();
      const run = await host({ platform: "win32", system: windows.system });
      const keys = Array.from({ length: MAX_NOTICES_SHOWN + 1 }, (_, at) => `agent:marlow:${at}`);
      run.notifications.update(state(keys.map((key) => task(key))), true);
      run.notifications.update(
        state(keys.map((key, at) => (at < MAX_NOTICES_SHOWN ? asking(key) : task(key)))),
        true,
      );
      windows.make();
      windows.away(windows.toasts[0]!);
      if (heardFirst) windows.hear(windows.toasts[0]!);
      run.notifications.update(state(keys.map((key) => asking(key))), true);
      windows.hear(windows.toasts[0]!);
      windows.make();
      expect(windows.toasts[0]!.closed).toBe(true);
      expect(windows.states()).toEqual([
        heardFirst ? "gone" : "center",
        ...Array(MAX_NOTICES_SHOWN).fill("banner"),
      ]);
    }
  });

  it("F-204 on Windows a system that doesn't answer holds MAX_NOTICES_SHOWN toasts at most; the newest notices wait", async () => {
    const windows = windowsToasts();
    const run = await host({ platform: "win32", system: windows.system });
    const keys = Array.from({ length: 3 * MAX_NOTICES_SHOWN }, (_, at) => `agent:marlow:${at}`);
    run.notifications.update(state(keys.map((key) => task(key))), true);
    run.notifications.update(state(keys.map((key) => asking(key))), true);
    expect(windows.toasts).toHaveLength(MAX_NOTICES_SHOWN);
    // When it answers, the newest that waited come up, and every one closed for them goes.
    windows.make();
    expect(windows.states()).toEqual([
      ...Array(MAX_NOTICES_SHOWN).fill("gone"),
      ...Array(MAX_NOTICES_SHOWN).fill("banner"),
    ]);
    windows.click(windows.toasts.at(-1)!);
    expect(run.notifications.take()).toMatchObject({ taskKey: keys.at(-1) });
    windows.click(windows.toasts[MAX_NOTICES_SHOWN]!);
    expect(run.notifications.take()).toMatchObject({ taskKey: keys[2 * MAX_NOTICES_SHOWN] });
  });

  it("#5081: on Windows one that waits its turn isn't shown once its bot or its task is off, for a while or until it is turned on", async () => {
    const own = { gatewayId: GATEWAY, taskKey: "agent:pip:a", sessionId: "s-agent:pip:a" };
    type Host = Awaited<ReturnType<typeof host>>["notifications"];
    const presses: [turnOff: (host: Host) => Promise<unknown>, came: string[]][] = [
      [async () => {}, ["Pip", "Pip"]],
      [(host) => host.setBot("pip", false), []],
      [(host) => host.setOffFor({ botId: "pip" }, "hour"), []],
      [(host) => host.setTask(own, "off"), ["Pip"]],
      [(host) => host.setOffFor({ task: own }, "hour"), ["Pip"]],
    ];
    for (const [turnOff, came] of presses) {
      const windows = windowsToasts();
      const titles: string[] = [];
      const system: SystemNotifier = {
        show(text, events) {
          titles.push(text.title);
          return windows.system.show(text, events);
        },
      };
      const run = await host({ platform: "win32", system });
      const keys = Array.from({ length: MAX_NOTICES_SHOWN }, (_, at) => `agent:marlow:${at}`);
      keys.push("agent:pip:a", "agent:pip:b");
      run.notifications.update(state(keys.map((key) => task(key))), true);
      run.notifications.update(state(keys.map((key) => asking(key))), true);
      expect(titles).toHaveLength(MAX_NOTICES_SHOWN);
      await turnOff(run.notifications);
      windows.make();
      expect(titles.slice(MAX_NOTICES_SHOWN)).toEqual(came);
    }
  });

  it("F-204 a system that shows nothing keeps nothing: every notice is still handed to it, none waits", async () => {
    let asked = 0;
    const run = await host({
      platform: "win32",
      system: { show: (text, events) => (asked++, NO_SYSTEM_NOTIFICATIONS.show(text, events)) },
    });
    const keys = Array.from({ length: 3 * MAX_NOTICES_SHOWN }, (_, at) => `agent:marlow:${at}`);
    run.notifications.update(state(keys.map((key) => task(key))), true);
    run.notifications.update(state(keys.map((key) => asking(key))), true);
    expect(asked).toBe(3 * MAX_NOTICES_SHOWN);
  });

  it("F-204 on Windows a quit before a toast is made closes it once it is; one that fails then changes nothing", async () => {
    const windows = windowsToasts();
    const run = await host({ platform: "win32", system: windows.system });
    const keys = ["agent:marlow:0", "agent:marlow:1", "agent:marlow:2"];
    run.notifications.update(state(keys.map((key) => task(key))), true);
    run.notifications.update(state(keys.map((key) => asking(key))), true);
    windows.make(windows.toasts[0]!);
    const changes = run.changes.length;
    run.notifications.stop();
    expect(windows.states()).toEqual(["gone", "coming", "coming"]);
    // Not closed yet: a close now would miss them.
    expect(windows.toasts.map((each) => each.closed)).toEqual([true, false, false]);
    windows.fail(windows.toasts[2]!);
    windows.make(windows.toasts[1]!);
    expect(windows.states()).toEqual(["gone", "gone", "gone"]);
    expect(run.changes).toHaveLength(changes);
    expect(run.chosen()).toBe(0);
  });

  it("F-204 after a quit nothing more is shown, and a late choice is not taken", async () => {
    const run = await host();
    run.notifications.update(state([task("agent:marlow:a"), task("agent:pip:b")]), true);
    run.notifications.update(state([asking("agent:marlow:a"), task("agent:pip:b")]), true);
    run.notifications.stop();
    run.notifications.update(state([asking("agent:marlow:a"), task("agent:pip:b")]), true);
    run.notifications.update(state([asking("agent:marlow:a"), asking("agent:pip:b")]), true);
    expect(run.shown).toHaveLength(1);
    run.shown[0]!.events.chosen();
    expect(run.chosen()).toBe(0);
    expect(run.notifications.take()).toBeNull();
  });

  it("F-204 on macOS a closed notification is let go, and none waits for the system to say it is up", async () => {
    const run = await host();
    const keys = Array.from({ length: MAX_NOTICES_SHOWN + 1 }, (_, at) => `agent:marlow:${at}`);
    run.notifications.update(state(keys.map((key) => task(key))), true);
    run.notifications.update(
      state(keys.map((key, at) => (at < MAX_NOTICES_SHOWN ? asking(key) : task(key)))),
      true,
    );
    run.shown[0]!.events.closed();
    run.notifications.update(state(keys.map((key) => asking(key))), true);
    expect(run.shown.filter((each) => each.closed)).toEqual([]);
    // Past the bound the oldest is closed at once, though the system never said it was shown.
    const more = [...keys, "agent:marlow:x"];
    run.notifications.update(
      state(more.map((key, at) => (at < keys.length ? asking(key) : task(key)))),
      true,
    );
    run.notifications.update(state(more.map((key) => asking(key))), true);
    expect(run.shown.filter((each) => each.closed)).toEqual([run.shown[1]]);
  });

  it("F-204 only a person's own packaged app reaches the system; a development build or a test never does", () => {
    const real: SystemNotifier = { show: () => ({ close: () => {} }) };
    expect(systemNotifierFor("production", () => real)).toBe(real);
    for (const launch of ["sandbox", "refused", "windows"])
      expect(
        systemNotifierFor(launch, () => {
          throw new Error("the system was reached");
        }),
      ).toBe(NO_SYSTEM_NOTIFICATIONS);
  });

  it("F-202 the file is read only when small enough, and written aside before it replaces", async () => {
    const dir = tempDir("clawtrate-notify-");
    const path = join(dir, "notifications.json");
    const file = notificationFileAt(path);
    expect(await file.read()).toBeNull();
    await file.write('{"off":["pip"]}');
    expect(await file.read()).toBe('{"off":["pip"]}');
    await expect(lstat(`${path}.partial`)).rejects.toThrow();
    await writeFile(path, " ".repeat(MAX_NOTIFICATION_FILE_BYTES + 1));
    await expect(file.read()).rejects.toThrow();
  });

  it("F-202 the file is written nowhere but its own place: a link at the staging place isn't followed", async () => {
    const dir = tempDir("clawtrate-notify-");
    const path = join(dir, "notifications.json");
    const elsewhere = join(dir, "elsewhere.txt");
    await writeFile(elsewhere, "kept");
    await symlink(elsewhere, `${path}.partial`);
    await notificationFileAt(path).write('{"off":["pip"]}');
    expect(await readFile(elsewhere, "utf8")).toBe("kept");
    expect(await readFile(path, "utf8")).toBe('{"off":["pip"]}');
    expect((await lstat(path)).isSymbolicLink()).toBe(false);
    // Made new each time: a link put there before the next write isn't followed either.
    await symlink(elsewhere, `${path}.partial`);
    expect(await readlink(`${path}.partial`)).toBe(elsewhere);
    await notificationFileAt(path).write('{"off":[]}');
    expect(await readFile(elsewhere, "utf8")).toBe("kept");
  });

  it("F-202 the file is never written larger than it may be read, counted after encoding", async () => {
    const dir = tempDir("clawtrate-notify-");
    const path = join(dir, "notifications.json");
    const file = notificationFileAt(path);
    // Each "é" is two bytes: within the bound in characters, past it in bytes.
    const text = "é".repeat(MAX_NOTIFICATION_FILE_BYTES / 2 + 1);
    expect(text.length).toBeLessThan(MAX_NOTIFICATION_FILE_BYTES);
    await expect(file.write(text)).rejects.toThrow(
      "Too many notification settings are kept on this device.",
    );
    expect(await file.read()).toBeNull();
    // An id that isn't a plausible bot id is never written.
    const writes: string[] = [];
    const run = await host({ write: async (written) => void writes.push(written) });
    for (const id of ["a/b", "x y", "é", '"', "x".repeat(129)])
      await expect(run.notifications.setBot(id, false)).rejects.toThrow();
    expect(writes).toEqual([]);
    // The most the switches can hold fits the bound.
    const most = JSON.stringify({
      off: Array.from({ length: MAX_NOTIFICATIONS_OFF }, (_, at) =>
        `${at}`.padStart(MAX_NOTIFY_BOT_ID_CHARS, "x"),
      ),
    });
    expect(Buffer.byteLength(most)).toBeLessThanOrEqual(MAX_NOTIFICATION_FILE_BYTES);
  });

  it("F-202 a read or a press before the saved file is read waits for it, and keeps what it holds", async () => {
    let answer: (text: string) => void = () => {};
    const writes: string[] = [];
    const notifications = startNotifications({
      system: NO_SYSTEM_NOTIFICATIONS,
      file: {
        read: () => new Promise<string>((done) => (answer = done)),
        write: async (text) => void writes.push(text),
      },
      platform: "darwin",
      focused: () => false,
      current: () => state([]),
      now: () => CLOCK,
      setTimer: () => null,
      clearTimer: () => {},
      changed: () => {},
      chosen: () => {},
    });
    const read = notifications.get();
    const pressed = notifications.setBot("pip", false);
    await Promise.resolve();
    expect(writes).toEqual([]);
    answer(JSON.stringify({ off: ["marlow"] }));
    expect((await read).off).toEqual(["marlow"]);
    expect((await pressed).off).toEqual(["marlow", "pip"]);
    expect(writes).toEqual([fileOf(["marlow", "pip"])]);
  });

  it("#8502: Turn on opens only the system notification controls and reports a failed launch", async () => {
    const open = vi.fn(async (_url: string) => {});
    expect(await openSystemNotifications("darwin", open)).toBe(true);
    expect(await openSystemNotifications("win32", open)).toBe(true);
    expect(await openSystemNotifications("linux", open)).toBe(false);
    expect(open.mock.calls).toEqual([
      [
        "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=dev.clawtrate.desktop",
      ],
      ["ms-settings:notifications"],
    ]);
    open.mockRejectedValueOnce(new Error("Unavailable"));
    expect(await openSystemNotifications("win32", open)).toBe(false);
  });

  it("F-202 F-203 F-367 F-788 each of the channels answers only the app's own page; anything else gets nothing", async () => {
    const run = await host({ focused: true });
    const handlers = new Map<string, (caller: string, ...args: unknown[]) => unknown>();
    const open = vi.fn(async () => true);
    serveNotifications(
      run.notifications,
      (caller: string) => caller === "app",
      {
        handle: (channel, answer) => void handlers.set(channel, answer),
        on: (channel, listen) => void handlers.set(channel, listen),
      },
      open,
    );
    const call = (channel: string, caller: string, ...args: unknown[]) =>
      handlers.get(`clawtrate:notifications:${channel}`)!(caller, ...args);
    expect([...handlers.keys()].sort()).toEqual([
      "clawtrate:notifications:calling",
      "clawtrate:notifications:enabled",
      "clawtrate:notifications:get",
      "clawtrate:notifications:off-for",
      "clawtrate:notifications:quiet",
      "clawtrate:notifications:set",
      "clawtrate:notifications:showing",
      "clawtrate:notifications:system",
      "clawtrate:notifications:take",
      "clawtrate:notifications:task",
    ]);
    // Another page: nothing read, nothing switched, nothing silenced, nothing taken.
    expect(call("system", "other")).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(await call("system", "app", "ignored")).toBe(true);
    expect(open.mock.calls).toEqual([[]]);
    expect(call("get", "other")).toBeNull();
    expect(call("enabled", "other", false)).toBeNull();
    expect(call("set", "other", "pip", false)).toBeNull();
    expect(call("quiet", "other", { ...QUIET_HOURS_DEFAULT, on: true })).toBeNull();
    expect(call("task", "other", TARGET_A, "off")).toBeNull();
    expect(call("off-for", "other", "device", "hour")).toBeNull();
    call("showing", "other", "marlow", "agent:marlow:a");
    run.notifications.update(state([task("agent:marlow:a")]), true);
    run.notifications.update(state([asking("agent:marlow:a")]), true);
    expect(run.written).toEqual([]);
    expect(run.shown).toHaveLength(1);
    run.shown[0]!.events.chosen();
    expect(call("take", "other")).toBeNull();
    // The app's own page.
    expect(((await call("get", "app")) as NotificationsSnapshot).off).toEqual([]);
    expect(((await call("enabled", "app", false)) as NotificationsSnapshot).enabled).toBe(false);
    expect(((await call("enabled", "app", true)) as NotificationsSnapshot).enabled).toBe(true);
    expect(((await call("set", "app", "pip", false)) as NotificationsSnapshot).off).toEqual([
      "pip",
    ]);
    expect(call("take", "app")).toMatchObject({ taskKey: "agent:marlow:a" });
    expect(
      ((await call("quiet", "app", { ...QUIET_HOURS_DEFAULT, on: true })) as NotificationsSnapshot)
        .quiet.on,
    ).toBe(true);
    expect(((await call("task", "app", TARGET_A, "off")) as NotificationsSnapshot).tasks).toEqual([
      { ...TARGET_A, on: false },
    ]);
    call("showing", "app", "marlow", "agent:marlow:b");
    run.notifications.update(state([task("agent:marlow:b")]), true);
    run.notifications.update(state([asking("agent:marlow:b")]), true);
    expect(run.shown).toHaveLength(1);
  });

  it("F-207 a chosen notification is handed over only while it still names that very task", async () => {
    for (const now of [
      // The key holds another conversation now.
      state([{ ...asking("agent:marlow:a"), sessionId: "s-new" }]),
      // Gone from the list, or another gateway at the same address.
      state([]),
      state([asking("agent:marlow:a")], "d".repeat(64)),
    ]) {
      const run = await host();
      run.notifications.update(state([task("agent:marlow:a")]), true);
      run.notifications.update(state([asking("agent:marlow:a")]), true);
      run.shown[0]!.events.chosen();
      run.engineNow(now);
      expect(run.notifications.take()).toBeNull();
      // Taken once all the same: nothing is handed over later.
      run.engineNow(state([asking("agent:marlow:a")]));
      expect(run.notifications.take()).toBeNull();
    }
  });

  it("F-202 the saved switches are read only from an ordinary file: a link or a folder is unreadable", async () => {
    const dir = tempDir("clawtrate-notify-");
    const path = join(dir, "notifications.json");
    const elsewhere = join(dir, "elsewhere.json");
    await writeFile(elsewhere, '{"off":["pip"]}');
    await symlink(elsewhere, path);
    await expect(notificationFileAt(path).read()).rejects.toThrow();
    const folder = join(dir, "folder.json");
    await mkdir(folder);
    await expect(notificationFileAt(folder).read()).rejects.toThrow();
    await writeFile(join(dir, "plain.json"), '{"off":["pip"]}');
    expect(await notificationFileAt(join(dir, "plain.json")).read()).toBe('{"off":["pip"]}');
  });

  it("F-202 past MAX_NOTIFICATION_READ_MS reads still answer and notifications stay silent", async () => {
    const timers: { run: () => void; ms: number; cleared: boolean }[] = [];
    const shown: string[] = [];
    const writes: string[] = [];
    let now = state([]);
    const notifications = startNotifications({
      system: { show: (text) => (shown.push(text.title), { close: () => {} }) },
      // A read that never ends.
      file: {
        read: () => new Promise<string>(() => {}),
        write: async (text) => void writes.push(text),
      },
      platform: "darwin",
      focused: () => false,
      current: () => now,
      now: () => CLOCK,
      setTimer: (run, ms) => {
        const timer = { run, ms, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimer: (timer) => ((timer as (typeof timers)[number]).cleared = true),
      changed: () => {},
      chosen: () => {},
    });
    const read = notifications.get();
    let pressed = false;
    void notifications.setBot("pip", false).then(() => (pressed = true));
    expect(timers.map((each) => each.ms)).toEqual([MAX_NOTIFICATION_READ_MS]);
    timers[0]!.run();
    expect(await read).toMatchObject({ enabled: false, unread: true });
    expect(await notifications.get()).toMatchObject({ enabled: false, unread: true });
    // A press waits for the read itself: it never writes over switches it hasn't read.
    await Promise.resolve();
    expect(pressed).toBe(false);
    expect(writes).toEqual([]);
    now = state([task("agent:marlow:a")]);
    notifications.update(now, true);
    now = state([asking("agent:marlow:a")]);
    notifications.update(now, true);
    expect(shown).toEqual([]);
  });

  it("#7235: a late read checks the device, quiet hours, bot and chat before showing anything", async () => {
    const night = { ...QUIET_HOURS_DEFAULT, on: true };
    for (const file of [
      fileOf([], { enabled: false }),
      fileOf([], { quiet: night, quietSaid: at(23) }),
      fileOf(["marlow"]),
      fileOf([], { tasks: [{ ...TARGET_A, on: false }] }),
      null,
    ]) {
      const read = Promise.withResolvers<string | null>();
      const run = await host({ read: () => read.promise, late: true, at: at(23) });
      run.notifications.update(state([task(TARGET_A.taskKey)]), false);
      run.notifications.update(state([askingFor(TARGET_A.taskKey, "q")]), true);
      expect(run.shown).toEqual([]);
      read.resolve(file);
      await new Promise((resolve) => setImmediate(resolve));
      expect(await run.notifications.get()).not.toHaveProperty("unread");
      expect(run.shown.map((each) => each.text.title)).toEqual(file === null ? ["Marlow"] : []);
      expect(run.written).toEqual([]);
    }
  });

  it("#7235: a failed read waits for Try again, then sends one notice for what still waits", async () => {
    let fails = true;
    const run = await host({
      read: async () => {
        if (fails) throw new Error("EBUSY");
        return fileOf(["pip"]);
      },
    });
    const keys = ["agent:marlow:a", "agent:marlow:b", "agent:marlow:c", "agent:pip:d"];
    run.notifications.update(state(keys.map((key) => task(key))), false);
    const asks = keys.map((key) => askingFor(key, key));
    run.notifications.update(state(asks), true);
    run.notifications.update(state([task(keys[0]!, { status: "done" }), ...asks.slice(1)]), false);
    expect(await run.notifications.get(true)).toMatchObject({ enabled: false, unread: true });
    expect(run.shown).toEqual([]);
    fails = false;
    expect(await run.notifications.get(true)).toMatchObject({ enabled: true, off: ["pip"] });
    expect(run.shown.map((each) => each.text.body)).toEqual(["2 things need you."]);
    await run.notifications.get(true);
    expect(run.shown).toHaveLength(1);
    expect(run.written).toEqual([]);
  });

  it("#7235: several finishes and a failure make only the latest notice, then live events resume", async () => {
    const read = Promise.withResolvers<string | null>();
    const run = await host({ read: () => read.promise, late: true });
    const [a, b, c] = ["agent:marlow:a", "agent:marlow:b", "agent:pip:c"] as const;
    run.notifications.update(state([task(a), task(b), task(c)]), false);
    const done = [task(a, { status: "done" }), task(b, { status: "done" })];
    run.notifications.update(state([...done, task(c)]), true);
    run.notifications.update(state([...done, task(c, { status: "failed" })]), true);
    expect(run.shown).toEqual([]);
    read.resolve(null);
    await new Promise((resolve) => setImmediate(resolve));
    expect(run.shown.map((each) => each.text.title)).toEqual(["Pip"]);
    expect(run.armed()).toEqual([]);
    run.notifications.update(state([task(a)]), true);
    run.notifications.update(state([asking(a)]), true);
    expect(run.shown.map((each) => each.text.title)).toEqual(["Pip", "Marlow"]);
  });

  it("#7235: a chat replaced during the read never shows the old chat's name", async () => {
    const read = Promise.withResolvers<string | null>();
    const run = await host({ read: () => read.promise, late: true });
    const key = TARGET_A.taskKey;
    run.notifications.update(state([task(key)]), false);
    run.notifications.update(state([askingFor(key, "q")]), true);
    run.notifications.update(state([{ ...askingFor(key, "q"), sessionId: "new" }]), false);
    read.resolve(null);
    await new Promise((resolve) => setImmediate(resolve));
    expect(run.shown).toEqual([]);
  });

  it("#7235: a run the time limit stopped before the switches were read is still told of", async () => {
    const read = Promise.withResolvers<string | null>();
    const run = await host({ read: () => read.promise, late: true });
    const key = TARGET_A.taskKey;
    run.notifications.update(state([task(key, { status: "running" })]), false);
    run.notifications.update(
      state([task(key, { status: "stopped", endedAs: "time-limit" })]),
      true,
    );
    read.resolve(null);
    await new Promise((resolve) => setImmediate(resolve));
    expect(run.shown.map((each) => each.text.body.split("\n").at(-1))).toEqual([
      "Stopped at the time limit.",
    ]);
    // So it is while an earlier run's question keeps the chat waiting.
    const later = Promise.withResolvers<string | null>();
    const asked = await host({ read: () => later.promise, late: true });
    const asking = { requestId: "q1", kind: "question", prompt: "Which?", createdAt: 1 } as const;
    const waits = { status: "waiting", waitingFor: "question", asking } as const;
    const lastRun = { id: "r2", status: "failed" } as const;
    asked.notifications.update(state([task(key, waits)]), false);
    asked.notifications.update(
      state([task(key, { ...waits, lastRun, endedAs: "time-limit" })]),
      true,
    );
    later.resolve(null);
    await new Promise((resolve) => setImmediate(resolve));
    expect(asked.shown.map((each) => each.text.body.split("\n").at(-1))).toEqual([
      "Stopped at the time limit.",
    ]);
  });

  it("#7372: what is held until the switches are read goes by the chat on screen then, not by its bot", async () => {
    const [A, B] = ["agent:marlow:a", "agent:marlow:b"] as const;
    for (const [now, said] of [
      [askingFor(B, "q"), 1],
      [task(B, { status: "failed" }), 1],
      [task(B, { status: "done" }), 0],
      [askingFor(A, "q"), 0],
    ] as const) {
      const read = Promise.withResolvers<string | null>();
      const run = await host({ read: () => read.promise, late: true, focused: true });
      run.notifications.showing("pip");
      run.notifications.update(state([task(A), task(B)]), false);
      run.notifications.update(
        state([now.key === A ? now : task(A), now.key === B ? now : task(B)]),
        true,
      );
      run.notifications.showing("marlow");
      run.notifications.showingTask(A);
      read.resolve(null);
      await new Promise((resolve) => setImmediate(resolve));
      expect(run.shown).toHaveLength(said);
    }
  });

  it("#7235: damaged settings never enable notices or let a press replace the file", async () => {
    for (const file of [
      "{",
      "null",
      "[]",
      '{"enabled":"no"}',
      " ".repeat(MAX_NOTIFICATION_FILE_BYTES + 1),
    ]) {
      const run = await host({ file });
      expect(await run.notifications.get()).toMatchObject({ unread: true, enabled: false });
      run.notifications.update(state([task(TARGET_A.taskKey)]), false);
      run.notifications.update(state([asking(TARGET_A.taskKey)]), true);
      await expect(run.notifications.setEnabled(true)).rejects.toThrow();
      expect(run.written).toEqual([]);
      expect(run.shown).toEqual([]);
    }
  });

  it("#7235: a computer request waits for the switches and can be withdrawn before the read ends", async () => {
    for (const outcome of ["on", "off", "withdraw", "quit"] as const) {
      const read = Promise.withResolvers<string | null>();
      const run = await host({ read: () => read.promise, late: true });
      const end = run.notifications.showOwn("A computer asks.", () => {});
      expect(run.shown).toEqual([]);
      if (outcome === "withdraw") end?.();
      if (outcome === "quit") run.notifications.stop();
      read.resolve(fileOf([], { enabled: outcome !== "off" }));
      await new Promise((resolve) => setImmediate(resolve));
      expect(run.shown).toHaveLength(outcome === "on" ? 1 : 0);
    }
  });

  it("F-204 an event while the switches load notifies once after they are read", async () => {
    let answer: (text: string) => void = () => {};
    const shown: string[] = [];
    const notifications = startNotifications({
      system: { show: (text) => (shown.push(text.body), { close: () => {} }) },
      file: { read: () => new Promise<string>((done) => (answer = done)), write: async () => {} },
      platform: "darwin",
      focused: () => false,
      current: () => state([]),
      now: () => CLOCK,
      setTimer: () => null,
      clearTimer: () => {},
      changed: () => {},
      chosen: () => {},
    });
    notifications.update(state([task("agent:marlow:a"), task("agent:pip:b")]), true);
    notifications.update(state([task("agent:marlow:a"), asking("agent:pip:b")]), true);
    answer("{}");
    await notifications.ready;
    expect(shown).toEqual(["Tidy the notes\nNeeds your approval."]);
    // The first state after it is judged against the one that came meanwhile: Pip's approval
    // was already there, Marlow's is new.
    notifications.update(state([asking("agent:marlow:a"), asking("agent:pip:b")]), true);
    expect(shown).toEqual(Array(2).fill("Tidy the notes\nNeeds your approval."));
  });

  it("F-202 a press after the deadline waits for the late read, up to its own limit, and never replaces switches it hasn't read", async () => {
    for (const ending of ["read", "failed", "never"] as const) {
      const timers: (() => void)[] = [];
      const writes: string[] = [];
      let end: (text: string) => void = () => {};
      let fail: (error: Error) => void = () => {};
      const notifications = startNotifications({
        system: NO_SYSTEM_NOTIFICATIONS,
        // A read that ends only after the deadline.
        file: {
          read: () =>
            new Promise<string>((done, refuse) => {
              end = done;
              fail = refuse;
            }),
          write: async (text) => void writes.push(text),
        },
        platform: "darwin",
        focused: () => false,
        current: () => state([]),
        now: () => CLOCK,
        setTimer: (run) => timers.push(run),
        clearTimer: () => {},
        changed: () => {},
        chosen: () => {},
      });
      timers[0]!();
      expect((await notifications.get()).off).toEqual([]);
      const pressed = notifications.setBot("pip", false);
      if (ending === "read") {
        end(JSON.stringify({ off: ["marlow"] }));
        // The bot the file kept switched off stays off after another bot's press.
        expect((await pressed).off).toEqual(["marlow", "pip"]);
        expect(writes).toEqual([fileOf(["marlow", "pip"])]);
      } else {
        if (ending === "failed") fail(new Error("unreadable"));
        else {
          await vi.waitFor(() => expect(timers).toHaveLength(2));
          timers[1]!();
        }
        await expect(pressed).rejects.toThrow(
          "The notification settings saved on this device couldn't be read.",
        );
        expect(writes).toEqual([]);
        expect((await notifications.get()).off).toEqual([]);
      }
    }
  });

  it("F-204 the engine's state as it is when the host starts following it is the baseline: the first change after it notifies", async () => {
    const run = await host();
    const listeners: ((state: NoticeState) => void)[] = [];
    let live = false;
    const engine = {
      state: state([task("agent:marlow:a")]),
      store: {
        subscribe(listener: (state: NoticeState) => void) {
          listeners.push(listener);
          return () => {};
        },
      },
      handlingEvent: () => live,
    };
    followEngine(run.notifications, engine);
    // A subscription doesn't replay: the first state it brings is already the change.
    live = true;
    listeners[0]!(state([asking("agent:marlow:a")]));
    expect(run.shown.map((each) => each.text.body)).toEqual([
      "Tidy the notes\nNeeds your approval.",
    ]);
  });
});

describe("#1414: the saved notification choices after a read of them failed", () => {
  const UNREAD = "The notification settings saved on this device couldn't be read.";
  const NIGHT = { on: true, from: { hour: 21, minute: 30 }, to: { hour: 7, minute: 0 } };
  const EVENING = { ...NIGHT, from: { hour: 19, minute: 0 } };
  /** What the file holds: every choice other than its default. */
  const SAVED: NotificationSettings = {
    enabled: false,
    off: ["marlow"],
    quiet: NIGHT,
    tasks: [{ ...TARGET_A, on: false }],
  };
  /** Such a file once this app has kept it: with until when quiet hours are dealt with. */
  const kept = (saved: NotificationSettings) =>
    notificationFileText({ ...saved, quietSaid: CLOCK });
  type Host = Awaited<ReturnType<typeof host>>["notifications"];

  /**
   * A host on a stand-in for the file whose first `failures` reads fail, the one at launch among
   * them. `log` has each read and write as it starts and ends, so an overlap shows.
   */
  async function afterFailedRead(saved: string | null, failures = 1) {
    const log: string[] = [];
    const disk = { text: saved, failures, failWrites: false };
    const step = async (name: string, end: () => string | null) => {
      log.push(`${name} starts`);
      await new Promise((done) => setImmediate(done));
      log.push(`${name} ends`);
      return end();
    };
    const run = await host({
      read: () =>
        step("read", () => {
          if (disk.failures === 0) return disk.text;
          disk.failures -= 1;
          throw new Error("EBUSY");
        }),
      write: async (text) => {
        await step("write", () => {
          if (disk.failWrites) throw new Error("disk full");
          return (disk.text = text);
        });
      },
    });
    run.engineNow(state([task(TARGET_A.taskKey)]));
    expect(log.splice(0)).toEqual(["read starts", "read ends"]);
    return { ...run, log, disk };
  }
  const READ = ["read starts", "read ends"];
  const WRITE = ["write starts", "write ends"];

  /**
   * Each press, the change it makes, and what the file holds for it. Quiet hours are sent whole,
   * so a read that changes them refuses the press (below): here the file holds those shown.
   */
  const presses: [
    string,
    (host: Host) => Promise<unknown>,
    Partial<NotificationSettings>,
    NotificationSettings,
  ][] = [
    ["notifications as a whole", (host) => host.setEnabled(true), { enabled: true }, SAVED],
    ["one bot", (host) => host.setBot("pip", false), { off: ["marlow", "pip"] }, SAVED],
    [
      "one task",
      (host) => host.setTask(TARGET_A, "on"),
      { tasks: [{ ...TARGET_A, on: true }] },
      SAVED,
    ],
    [
      "quiet hours",
      (host) => host.setQuiet(EVENING),
      { quiet: EVENING },
      { ...SAVED, quiet: QUIET_HOURS_DEFAULT },
    ],
  ];
  it.each(presses)(
    "#1414: the next press on %s reads the file again and is kept with the saved choices",
    async (_name, press, change, saved) => {
      const run = await afterFailedRead(kept(saved));
      const expected = { ...saved, ...change };
      expect(await press(run.notifications)).toMatchObject(expected);
      expect(await run.notifications.get()).toMatchObject(expected);
      expect(run.changes.at(-1)).toMatchObject(expected);
      expect(choicesIn(run.disk.text)).toEqual(expected);
      expect(run.log).toEqual([...READ, ...WRITE]);
      // Read once: the press after it goes by what is known.
      await run.notifications.setBot("robin", false);
      expect(run.log).toEqual([...READ, ...WRITE, ...WRITE]);
    },
  );

  it.each(presses)(
    "#1414: a press on %s is refused while the file still can't be read, writes nothing, and a later one tries again",
    async (_name, press, change, saved) => {
      const text = kept(saved);
      const run = await afterFailedRead(text, 3);
      for (let refused = 0; refused < 2; refused += 1) {
        await expect(press(run.notifications)).rejects.toThrow(UNREAD);
        expect(run.log.splice(0)).toEqual(READ);
        expect(run.disk.text).toBe(text);
        expect(run.changes).toEqual([]);
      }
      expect(await press(run.notifications)).toMatchObject({ ...saved, ...change });
      expect(choicesIn(run.disk.text)).toEqual({ ...saved, ...change });
      expect(run.log).toEqual([...READ, ...WRITE]);
    },
  );

  it("#1414: two quick presses keep both changes in order, with one read and no overlap", async () => {
    const run = await afterFailedRead(fileOf(["marlow"]));
    const first = run.notifications.setBot("pip", false);
    const second = run.notifications.setBot("robin", false);
    expect((await first).off).toEqual(["marlow", "pip"]);
    expect((await second).off).toEqual(["marlow", "pip", "robin"]);
    expect(run.disk.text).toBe(fileOf(["marlow", "pip", "robin"]));
    expect(run.log).toEqual([...READ, ...WRITE, ...WRITE]);
  });

  it("#1414: of two quick presses, the second reads again when the first one's read fails too", async () => {
    const run = await afterFailedRead(fileOf(["marlow"]), 2);
    const first = run.notifications.setBot("pip", false);
    const second = run.notifications.setBot("robin", false);
    await expect(first).rejects.toThrow(UNREAD);
    expect((await second).off).toEqual(["marlow", "robin"]);
    expect(run.disk.text).toBe(fileOf(["marlow", "robin"]));
    expect(run.log).toEqual([...READ, ...READ, ...WRITE]);
  });

  const alreadySo: [string, (host: Host) => Promise<unknown>][] = [
    ["notifications as a whole", (host) => host.setEnabled(false)],
    ["one bot", (host) => host.setBot("marlow", false)],
    ["one task", (host) => host.setTask(TARGET_A, "off")],
  ];
  it.each(alreadySo)(
    "#1414: a press on %s that changes nothing still shows the choices just read",
    async (_name, press) => {
      const run = await afterFailedRead(kept(SAVED));
      expect(await press(run.notifications)).toMatchObject(SAVED);
      expect(run.changes).toHaveLength(1);
      expect(run.changes[0]).toMatchObject(SAVED);
      expect(run.log).toEqual(READ);
    },
  );

  it("#1414: a bot the new read finds switched off stays quiet and the other notifies once", async () => {
    const { notifications, shown } = await afterFailedRead(fileOf(["marlow"]));
    const both = (a: string, b: string) =>
      notifications.update(state([asking(`agent:marlow:${a}`), asking(`agent:pip:${b}`)]), true);
    notifications.update(state([task("agent:marlow:a"), task("agent:pip:a")]), true);
    both("a", "a");
    const titles = () => shown.map((each) => each.text.title);
    expect(titles()).toEqual([]);
    await notifications.setBot("robin", false);
    both("a", "a");
    expect(titles()).toEqual(["Pip"]);
    notifications.update(state([task("agent:marlow:b"), task("agent:pip:b")]), true);
    both("b", "b");
    expect(titles()).toEqual(["Pip", "Pip"]);
  });

  it("#1414: a file that turns out to be missing is the defaults, and the press is kept on them", async () => {
    const run = await afterFailedRead(null);
    expect((await run.notifications.setBot("pip", false)).off).toEqual(["pip"]);
    expect(run.disk.text).toBe(fileOf(["pip"]));
  });

  it("#1414: a write that fails after the new read keeps the choices read, without the press", async () => {
    const run = await afterFailedRead(fileOf(["marlow"]));
    run.disk.failWrites = true;
    await expect(run.notifications.setBot("pip", false)).rejects.toThrow("disk full");
    expect((await run.notifications.get()).off).toEqual(["marlow"]);
    expect(run.changes.map((each) => each.off)).toEqual([["marlow"]]);
    expect(run.disk.text).toBe(fileOf(["marlow"]));
    run.disk.failWrites = false;
    expect((await run.notifications.setBot("robin", false)).off).toEqual(["marlow", "robin"]);
    expect(run.log).toEqual([...READ, ...WRITE, ...WRITE]);
  });

  it("#1414: a first read that fails after the deadline refuses the press that waited for it, and the next press reads again", async () => {
    let fail: (error: Error) => void = () => {};
    let reads = 0;
    const { notifications, written } = await host({
      read: () => {
        reads += 1;
        return reads === 1
          ? new Promise((_done, refuse) => (fail = refuse))
          : Promise.resolve(fileOf(["marlow"]));
      },
      late: true,
    });
    const waited = notifications.setBot("pip", false);
    fail(new Error("EBUSY"));
    await expect(waited).rejects.toThrow(UNREAD);
    expect([reads, written]).toEqual([1, []]);
    expect((await notifications.setBot("robin", false)).off).toEqual(["marlow", "robin"]);
    expect([reads, written]).toEqual([2, [fileOf(["marlow", "robin"])]]);
  });

  it("#1414: a quit doesn't wait for the new read", async () => {
    let reads = 0;
    const run = await host({
      platform: "win32",
      answer: "shown",
      read: () => {
        reads += 1;
        return reads === 1 ? Promise.reject(new Error("EBUSY")) : new Promise(() => {});
      },
    });
    run.notifications.update(state([task("agent:marlow:a")]), true);
    run.notifications.update(state([asking("agent:marlow:a")]), true);
    void run.notifications.setBot("pip", false);
    await expect.poll(() => reads).toBe(2);
    expect(run.notifications.stop()).toEqual([]);
    expect(run.shown).toEqual([]);
  });

  /** What the page sends for a press on the quiet hours switch: the value it shows, turned over. */
  const turned = async (host: Host) => {
    const shown = (await host.get()).quiet;
    return { ...shown, on: !shown.on };
  };
  const NIGHT_OFF = { ...NIGHT, on: false };
  const JUST_READ = "Your saved quiet hours just loaded. Check them and try again.";

  it("#1414: quiet hours turned on after a failed read keep the saved times: the press is refused, and the next one is kept on them", async () => {
    const saved = notificationFileText({ ...SAVED, quiet: NIGHT_OFF });
    const run = await afterFailedRead(saved);
    // The page shows the defaults, so it sends them, turned on.
    const sent = await turned(run.notifications);
    expect(sent).toEqual({ ...QUIET_HOURS_DEFAULT, on: true });
    await expect(run.notifications.setQuiet(sent)).rejects.toThrow(JUST_READ);
    expect(run.disk.text).toBe(saved);
    expect((await run.notifications.get()).quiet).toEqual(NIGHT_OFF);
    expect(run.changes.at(-1)?.quiet).toEqual(NIGHT_OFF);
    expect(run.log).toEqual(READ);
    // Pressed again, from the times now shown.
    expect((await run.notifications.setQuiet(await turned(run.notifications))).quiet).toEqual(
      NIGHT,
    );
    expect(choicesIn(run.disk.text)).toEqual({ ...SAVED, quiet: NIGHT });
    expect(run.log).toEqual([...READ, ...WRITE]);
  });

  it("#1414: quiet hours turned on while a slow first read was past its limit keep the saved times", async () => {
    let end: (text: string) => void = () => {};
    const saved = fileOf([], { quiet: NIGHT_OFF });
    const run = await host({ read: () => new Promise((done) => (end = done)), late: true });
    const sent = await turned(run.notifications);
    expect(sent).toEqual({ ...QUIET_HOURS_DEFAULT, on: true });
    const pressed = run.notifications.setQuiet(sent);
    end(saved);
    await expect(pressed).rejects.toThrow(JUST_READ);
    expect(run.written).toEqual([]);
    expect((await run.notifications.get()).quiet).toEqual(NIGHT_OFF);
    expect(run.changes.at(-1)?.quiet).toEqual(NIGHT_OFF);
    expect((await run.notifications.setQuiet(await turned(run.notifications))).quiet).toEqual(
      NIGHT,
    );
    expect(run.written).toEqual([fileOf([], { quiet: NIGHT, quietSaid: CLOCK })]);
  });

  it("#1414: two quick presses on the quiet hours switch, on then off, both count", async () => {
    const run = await host({ file: fileOf([], { quiet: NIGHT_OFF }) });
    const shown = (await run.notifications.get()).quiet;
    const on = run.notifications.setQuiet({ ...shown, on: true });
    const off = run.notifications.setQuiet({ ...shown, on: false });
    expect((await on).quiet).toEqual(NIGHT);
    expect((await off).quiet).toEqual(NIGHT_OFF);
    expect(run.written).toEqual([
      fileOf([], { quiet: NIGHT, quietSaid: CLOCK }),
      fileOf([], { quiet: NIGHT_OFF }),
    ]);
  });

  it("#1414: two quick quiet hours presses after a failed read both count when the read finds the times shown", async () => {
    const run = await afterFailedRead(fileOf(["marlow"]));
    const shown = (await run.notifications.get()).quiet;
    const on = run.notifications.setQuiet({ ...shown, on: true });
    const off = run.notifications.setQuiet({ ...shown, on: false });
    expect((await on).quiet).toEqual({ ...QUIET_HOURS_DEFAULT, on: true });
    expect((await off).quiet).toEqual(QUIET_HOURS_DEFAULT);
    expect(run.log).toEqual([...READ, ...WRITE, ...WRITE]);
  });

  it("#1414: a quiet hours press made after the saved times loaded is kept, though an earlier one was refused", async () => {
    const run = await afterFailedRead(fileOf([], { quiet: NIGHT_OFF }));
    const stale = run.notifications.setQuiet(await turned(run.notifications));
    await expect(stale).rejects.toThrow(JUST_READ);
    // A bot press in between reads nothing more and leaves the times alone.
    expect((await run.notifications.setBot("pip", false)).quiet).toEqual(NIGHT_OFF);
    expect((await run.notifications.setQuiet(await turned(run.notifications))).quiet).toEqual(
      NIGHT,
    );
    expect(run.log).toEqual([...READ, ...WRITE, ...WRITE]);
  });

  /**
   * A host whose launch read fails and whose reads after it are each held until the test ends
   * them, with the timers it sets.
   */
  async function heldReads() {
    const reads: { end: (text: string | null) => void; fail: (error: Error) => void }[] = [];
    const run = await host({
      read: () =>
        reads.push({ end: () => {}, fail: () => {} }) === 1
          ? Promise.reject(new Error("EBUSY"))
          : new Promise((done, refuse) =>
              Object.assign(reads.at(-1)!, { end: done, fail: refuse }),
            ),
    });
    const limits = () =>
      run.timers.filter((each) => each.ms === MAX_NOTIFICATION_READ_MS && !each.cleared);
    // A press's read is started after the presses before it are through.
    const settle = () => new Promise((done) => setImmediate(done));
    return { ...run, reads, limits, settle };
  }

  it("#1414: a new read that doesn't end within MAX_NOTIFICATION_READ_MS refuses its press and those waiting behind it", async () => {
    const run = await heldReads();
    const first = run.notifications.setBot("pip", false);
    const second = run.notifications.setEnabled(false);
    const third = run.notifications.setQuiet({ ...QUIET_HOURS_DEFAULT, on: true });
    await run.settle();
    expect(run.reads).toHaveLength(2);
    expect(run.limits()).toHaveLength(1);
    run.limits()[0]!.run();
    await expect(first).rejects.toThrow(UNREAD);
    await expect(second).rejects.toThrow(UNREAD);
    await expect(third).rejects.toThrow(UNREAD);
    // Refused together: no other read and no other limit.
    expect(run.reads).toHaveLength(2);
    expect(run.limits()).toEqual([]);
    expect(run.written).toEqual([]);
    expect(run.changes).toEqual([]);
  });

  it("#1414: after a read past its limit the next press tries again on the same read, without starting another", async () => {
    const run = await heldReads();
    const first = run.notifications.setBot("pip", false);
    await run.settle();
    run.limits()[0]!.run();
    await expect(first).rejects.toThrow(UNREAD);
    const next = run.notifications.setBot("robin", false);
    await run.settle();
    expect(run.reads).toHaveLength(2);
    expect(run.limits()).toHaveLength(1);
    run.reads[1]!.end(fileOf(["marlow"]));
    expect((await next).off).toEqual(["marlow", "robin"]);
    expect(run.written).toEqual([fileOf(["marlow", "robin"])]);
    expect(run.limits()).toEqual([]);
  });

  it("#1414: a read that ends after its limit, with no press waiting, shows the saved choices then", async () => {
    const run = await heldReads();
    const first = run.notifications.setBot("pip", false);
    await run.settle();
    run.limits()[0]!.run();
    await expect(first).rejects.toThrow(UNREAD);
    run.reads[1]!.end(fileOf(["marlow"]));
    await run.settle();
    expect(run.changes.map((each) => each.off)).toEqual([["marlow"]]);
    expect((await run.notifications.setBot("robin", false)).off).toEqual(["marlow", "robin"]);
    expect(run.reads).toHaveLength(2);
    expect(run.written).toEqual([fileOf(["marlow", "robin"])]);
  });

  it("#1414: a read that ends after its limit doesn't undo a choice made after it", async () => {
    const run = await heldReads();
    const first = run.notifications.setBot("pip", false);
    await run.settle();
    run.limits()[0]!.run();
    await expect(first).rejects.toThrow(UNREAD);
    const next = run.notifications.setBot("robin", false);
    await run.settle();
    run.reads.at(-1)!.end(fileOf(["marlow"]));
    expect((await next).off).toEqual(["marlow", "robin"]);
    expect((await run.notifications.setBot("marlow", true)).off).toEqual(["robin"]);
    // The read past its limit, if it is another, ends only now, with what the file held then.
    run.reads[1]!.end(fileOf([]));
    await run.settle();
    expect((await run.notifications.get()).off).toEqual(["robin"]);
    expect(run.changes.at(-1)?.off).toEqual(["robin"]);
    expect(run.written).toEqual([fileOf(["marlow", "robin"]), fileOf(["robin"])]);
  });

  it("#1414: a read past its limit that then fails lets the next press read again", async () => {
    const run = await heldReads();
    const first = run.notifications.setBot("pip", false);
    await run.settle();
    run.limits()[0]!.run();
    await expect(first).rejects.toThrow(UNREAD);
    run.reads[1]!.fail(new Error("EBUSY"));
    await run.settle();
    const next = run.notifications.setBot("robin", false);
    await run.settle();
    expect(run.reads).toHaveLength(3);
    run.reads[2]!.end(fileOf(["marlow"]));
    expect((await next).off).toEqual(["marlow", "robin"]);
  });

  it("#1414: a press after a first read that never ends is refused at its limit, not held", async () => {
    let reads = 0;
    const run = await host({
      read: () => ((reads += 1), new Promise<string>(() => {})),
      late: true,
    });
    const pressed = run.notifications.setBot("pip", false);
    await new Promise((done) => setImmediate(done));
    const limits = run.armed().filter((each) => each.ms === MAX_NOTIFICATION_READ_MS);
    expect(limits).toHaveLength(1);
    limits[0]!.run();
    await expect(pressed).rejects.toThrow(UNREAD);
    expect([reads, run.written]).toEqual([1, []]);
  });

  it("#1414: the real file, unreadable at launch and back by the next press, keeps its choices and the press", async () => {
    const dir = tempDir("clawtrate-notify-");
    const folder = join(dir, "settings");
    const aside = join(dir, "aside");
    const path = join(folder, "notifications.json");
    await mkdir(folder);
    await writeFile(path, notificationFileText(SAVED));
    // A plain file where the folder was: opening the path fails (ENOTDIR), whoever runs the test.
    await rename(folder, aside);
    await writeFile(folder, "");
    const file = notificationFileAt(path);
    await expect(file.read()).rejects.toThrow("ENOTDIR");
    const { notifications } = await host({ read: file.read, write: file.write });
    await expect(notifications.setBot("pip", false)).rejects.toThrow(UNREAD);
    await rm(folder);
    await rename(aside, folder);
    expect(await readFile(path, "utf8")).toBe(notificationFileText(SAVED));
    const expected = { ...SAVED, off: ["marlow", "pip"] };
    expect(await notifications.setBot("pip", false)).toMatchObject(expected);
    expect(choicesIn(await readFile(path, "utf8"))).toEqual({
      ...expected,
      offSavedAt: expect.any(Number),
    });
  });
});

describe("quiet hours on the desktop host (docs/design/notifications.md, section 7)", () => {
  const NIGHT = { on: true, from: { hour: 22, minute: 0 }, to: { hour: 8, minute: 0 } };
  const night = fileOf([], { quiet: NIGHT });
  /** The one timer quiet hours have: the look at the clock (`what-waited.test.ts`). */
  const look = [expect.objectContaining({ ms: LOOK_AT_ENDS_MS })];
  // Marlow's `a` asks while Pip's `b` runs; then `b` is answered (running again), and `c` ends.
  const tasks = () => [task("agent:marlow:a"), task("agent:pip:b"), task("agent:pip:c")];
  const asked = () => [
    asking("agent:marlow:a"),
    task("agent:pip:b", { status: "waiting", waitingFor: "question" }),
    task("agent:pip:c"),
  ];
  const answered = () => [
    asking("agent:marlow:a"),
    task("agent:pip:b"),
    task("agent:pip:c", { status: "done" }),
  ];

  it("F-203 off by default: nothing is held back at night, and no timer is set", async () => {
    const run = await host({ at: at(23) });
    expect((await run.notifications.get()).quiet).toEqual(QUIET_HOURS_DEFAULT);
    expect(run.armed()).toEqual([]);
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    expect(run.shown).toHaveLength(2);
  });

  it("F-203 turned on, they are kept in the file first, then taken, with the times as chosen", async () => {
    const run = await host();
    const after = await run.notifications.setQuiet(NIGHT);
    expect(run.written).toEqual([fileOf([], { quiet: NIGHT, quietSaid: CLOCK })]);
    expect(after.quiet).toEqual(NIGHT);
    expect(run.changes.at(-1)?.quiet).toEqual(NIGHT);
    // Nothing but switches, times and ids.
    expect(JSON.parse(run.written[0]!)).toEqual({
      enabled: true,
      off: [],
      quiet: NIGHT,
      quietSaid: CLOCK,
      tasks: [],
    });
  });

  it("F-203 only whole, valid times are taken from the window: two whole numbers in range", async () => {
    const run = await host();
    for (const bad of [
      null,
      "22:00",
      { ...NIGHT, on: "yes" },
      { ...NIGHT, from: { hour: 24, minute: 0 } },
      { ...NIGHT, from: { hour: -1, minute: 0 } },
      { ...NIGHT, to: { hour: 8, minute: 60 } },
      { ...NIGHT, to: { hour: 8.5, minute: 0 } },
      { ...NIGHT, to: { hour: "8", minute: 0 } },
      { ...NIGHT, to: undefined },
    ])
      await expect(run.notifications.setQuiet(bad)).rejects.toThrow("invalid quiet hours");
    expect(run.written).toEqual([]);
  });

  it("F-368 while they are in force no notification is shown, across midnight; from their end's minute, as ever", async () => {
    const run = await host({ file: night, at: at(21, 59) });
    run.notifications.update(state(tasks()), true);
    run.clock.at = at(22);
    run.notifications.update(state(asked()), true);
    run.clock.at = at(0, 30, 31);
    run.notifications.update(state(answered()), true);
    run.clock.at = at(7, 59, 31);
    run.notifications.update(state(tasks()), true);
    expect(run.shown).toEqual([]);
    run.clock.at = at(8, 0, 31);
    run.notifications.update(state(asked()), true);
    expect(run.shown.map((each) => each.text.title).sort()).toEqual(["Marlow", "Pip"]);
  });

  it("F-368 a state that moves nothing says nothing after their end, and a task that asked during them notifies at its next move", async () => {
    const run = await host({ file: night, at: at(23) });
    expect(run.armed()).toEqual(look);
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    run.engineNow(state(asked()));
    expect(run.armed()).toEqual(look);
    // Past their end, still waiting: a state that doesn't move it says nothing.
    run.clock.at = at(8, 0, 31);
    run.notifications.update(state(asked()), true);
    expect(run.shown).toEqual([]);
    expect(run.armed()).toEqual(look);
    // Answered, then asking again: that notifies as ever.
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    expect(run.shown).toHaveLength(2);
  });

  it("F-368 they begin at the start's exact minute, with no timer for it", async () => {
    const run = await host({ file: night, at: at(21, 59) });
    run.notifications.update(state(tasks()), true);
    run.clock.at = at(22);
    run.notifications.update(state(asked()), true);
    expect(run.shown).toEqual([]);
    expect(run.armed()).toEqual(look);
  });

  it("F-368 a clock set forward or back: in force or not is what the clock says at that moment", async () => {
    const run = await host({ file: night, at: at(9) });
    run.notifications.update(state(tasks()), true);
    run.clock.at = at(23);
    run.notifications.update(state(asked()), true);
    expect(run.shown).toEqual([]);
    run.clock.at = at(12);
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    expect(run.shown).toHaveLength(2);
    run.clock.at = at(6);
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    expect(run.shown).toHaveLength(2);
    expect(run.armed()).toEqual(look);
  });

  it("F-368 the app started inside them shows nothing until their end", async () => {
    const run = await host({ file: night, at: at(2) });
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    expect(run.shown).toEqual([]);
    run.clock.at = at(8);
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    expect(run.shown).toHaveLength(2);
  });

  it("F-368 changed while in force: an end moved later holds them; turned off, nothing is said then and the next move notifies", async () => {
    const run = await host({ file: night, at: at(7) });
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    run.engineNow(state(asked()));
    await run.notifications.setQuiet({ ...NIGHT, to: { hour: 9, minute: 30 } });
    run.clock.at = at(8, 30);
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    expect(run.shown).toEqual([]);
    await run.notifications.setQuiet({ ...NIGHT, on: false });
    expect(run.shown).toEqual([]);
    expect(run.armed()).toEqual([]);
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    expect(run.shown).toHaveLength(2);
  });

  it("F-203 a start equal to the end is none: everything notifies, at that minute too", async () => {
    const run = await host({
      file: fileOf([], { quiet: { ...NIGHT, to: { hour: 22, minute: 0 } } }),
      at: at(22),
    });
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    expect(run.shown).toHaveLength(2);
  });

  it("F-368 after their end every rule still holds: the bot's switch", async () => {
    const run = await host({ file: fileOf(["pip"], { quiet: NIGHT }), at: at(23) });
    run.notifications.update(state(tasks()), true);
    run.clock.at = at(8, 0, 31);
    run.notifications.update(state(asked()), true);
    expect(run.shown.map((each) => each.text.title)).toEqual(["Marlow"]);
  });

  it("F-203 F-788 an older file with only the bots' switches is enabled, quiet hours off and no task's own setting", () => {
    expect(readNotificationFile(JSON.stringify({ off: ["pip"] }))).toEqual({
      enabled: true,
      off: ["pip"],
      quiet: QUIET_HOURS_DEFAULT,
      tasks: [],
    });
  });

  it("F-203 F-367 F-788 bot, task and quiet hours entries are read independently", () => {
    const good = { gateway: GATEWAY, key: "agent:marlow:a", session: "s-1", on: false };
    expect(
      readNotificationFile(
        JSON.stringify({
          off: ["pip", 7],
          colour: "blue",
          quiet: { on: true, from: { hour: 25, minute: 0 }, to: { hour: 7, minute: 30 }, extra: 1 },
          tasks: [
            good,
            { ...good, on: "no" },
            { ...good, key: "a b" },
            { ...good, gateway: "x".repeat(MAX_NOTIFY_GATEWAY_ID_CHARS + 1) },
            { ...good, session: "y".repeat(MAX_NOTIFY_TASK_ID_CHARS + 1) },
            good,
            "agent:marlow:b",
          ],
        }),
      ),
    ).toEqual({
      enabled: true,
      off: ["pip"],
      quiet: { on: true, from: { hour: 22, minute: 0 }, to: { hour: 7, minute: 30 } },
      tasks: [{ gatewayId: GATEWAY, taskKey: "agent:marlow:a", sessionId: "s-1", on: false }],
    });
    expect(readNotificationFile(JSON.stringify({ off: ["pip"], quiet: "on", tasks: {} }))).toEqual({
      enabled: true,
      off: ["pip"],
      quiet: QUIET_HOURS_DEFAULT,
      tasks: [],
    });
    expect(
      readNotificationFile(JSON.stringify({ quiet: { on: 1, from: { hour: 6, minute: 15 } } }))
        .quiet,
    ).toEqual({ on: false, from: { hour: 6, minute: 15 }, to: { hour: 8, minute: 0 } });
    const many = Array.from({ length: MAX_TASK_NOTIFY_CHOICES + 3 }, (_, n) => ({
      ...good,
      key: `agent:marlow:${n}`,
    }));
    expect(readNotificationFile(JSON.stringify({ tasks: many })).tasks).toHaveLength(
      MAX_TASK_NOTIFY_CHOICES,
    );
  });

  it("F-202 a bot's switch keeps quiet hours and the tasks' own settings in the file", async () => {
    const own = [{ ...TARGET_A, on: true }];
    const run = await host({ file: fileOf([], { quiet: NIGHT, quietSaid: CLOCK, tasks: own }) });
    await run.notifications.setBot("pip", false);
    expect(run.written).toEqual([fileOf(["pip"], { quiet: NIGHT, quietSaid: CLOCK, tasks: own })]);
  });

  it("F-203 F-367 F-788 the most the file can hold, at every bound at once, fits MAX_NOTIFICATION_FILE_BYTES", () => {
    const longest = (n: number, size: number) => `${n}`.padStart(size, "~");
    const most = notificationFileText({
      enabled: false,
      off: Array.from(
        { length: MAX_NOTIFICATIONS_OFF },
        (_, n) => "a".repeat(32) + ":" + String(n).padStart(MAX_NOTIFY_BOT_ID_CHARS, "a"),
      ),
      quiet: { on: false, from: { hour: 23, minute: 59 }, to: { hour: 23, minute: 59 } },
      tasks: Array.from({ length: MAX_TASK_NOTIFY_CHOICES }, (_, n) => ({
        gatewayId: longest(n, MAX_NOTIFY_GATEWAY_ID_CHARS),
        taskKey: longest(n, MAX_NOTIFY_TASK_ID_CHARS),
        sessionId: longest(n, MAX_NOTIFY_TASK_ID_CHARS),
        on: false,
      })),
    });
    expect(Buffer.byteLength(most)).toBeLessThanOrEqual(MAX_NOTIFICATION_FILE_BYTES);
    expect(readNotificationFile(most)).toMatchObject({ enabled: false });
    expect(readNotificationFile(most).off).toHaveLength(MAX_NOTIFICATIONS_OFF);
    expect(readNotificationFile(most).tasks).toHaveLength(MAX_TASK_NOTIFY_CHOICES);
  });
});

describe("a task's own setting on the desktop host (docs/design/notifications.md, section 8)", () => {
  const listed = () => state([task("agent:marlow:a"), task("agent:pip:b")]);

  async function listedHost(options: Parameters<typeof host>[0] = {}) {
    const run = await host(options);
    run.notifications.update(listed(), true);
    return run;
  }

  it("F-367 On notifies for a bot switched off, Off silences a bot switched on: kept in the file first", async () => {
    const run = await listedHost({ file: fileOf(["marlow"]) });
    const after = await run.notifications.setTask(TARGET_A, "on");
    expect(after.tasks).toEqual([{ ...TARGET_A, on: true }]);
    expect(run.written).toEqual([fileOf(["marlow"], { tasks: [{ ...TARGET_A, on: true }] })]);
    await run.notifications.setTask(
      { gatewayId: GATEWAY, taskKey: "agent:pip:b", sessionId: "s-agent:pip:b" },
      "off",
    );
    run.notifications.update(state([asking("agent:marlow:a"), asking("agent:pip:b")]), true);
    expect(run.shown.map((each) => each.text.title)).toEqual(["Marlow"]);
    // The bot's own again: the entry goes, and the bot's switch holds.
    expect((await run.notifications.setTask(TARGET_A, "bot")).tasks).toEqual([
      { gatewayId: GATEWAY, taskKey: "agent:pip:b", sessionId: "s-agent:pip:b", on: false },
    ]);
  });

  it("F-367 a choice is taken only for a task listed now, read on this connection of the gateway it names", async () => {
    const run = await listedHost();
    for (const target of [
      { ...TARGET_A, gatewayId: "d".repeat(64) },
      { ...TARGET_A, sessionId: "s-other" },
      { ...TARGET_A, taskKey: "agent:marlow:gone" },
    ])
      await expect(run.notifications.setTask(target, "off")).rejects.toThrow(
        "That task isn't listed on the gateway connected now.",
      );
    // The gateway's identity not known: nothing is taken.
    run.notifications.update(state([task("agent:marlow:a")], null as unknown as string), false);
    await expect(run.notifications.setTask(TARGET_A, "off")).rejects.toThrow();
    expect(run.written).toEqual([]);
  });

  it("F-367 what the window sends is checked: one of three words, three bounded ids", async () => {
    const run = await listedHost();
    for (const [target, choice] of [
      [TARGET_A, "inherit"],
      [TARGET_A, true],
      [{ ...TARGET_A, taskKey: "a b" }, "off"],
      [{ ...TARGET_A, sessionId: 'a"b' }, "off"],
      [{ ...TARGET_A, gatewayId: "x".repeat(MAX_NOTIFY_GATEWAY_ID_CHARS + 1) }, "off"],
      [{ ...TARGET_A, taskKey: "é" }, "off"],
      [null, "off"],
    ] as const)
      await expect(run.notifications.setTask(target, choice)).rejects.toThrow(
        "invalid task notification setting",
      );
    expect(run.written).toEqual([]);
    expect(parseNotifyId("agent:marlow:a", 64)).toBe("agent:marlow:a");
    expect(parseNotifyId("", 64)).toBeNull();
    expect(parseNotifyId("a\\b", 64)).toBeNull();
  });

  it("F-367 at the bound a new choice is refused, and no earlier choice is dropped", async () => {
    const full = Array.from({ length: MAX_TASK_NOTIFY_CHOICES }, (_, n) => ({
      gatewayId: GATEWAY,
      taskKey: `agent:marlow:${n}`,
      sessionId: `s-${n}`,
      on: false,
    }));
    const run = await listedHost({ file: fileOf([], { tasks: full }) });
    await expect(run.notifications.setTask(TARGET_A, "on")).rejects.toThrow(TASK_CHOICES_FULL);
    expect(TASK_CHOICES_FULL).toBe(
      "Only 64 tasks can have their own notification setting on this device.",
    );
    expect((await run.notifications.get()).tasks).toEqual(full);
    expect(run.written).toEqual([]);
  });

  it("F-367 a save that fails changes nothing", async () => {
    const run = await listedHost({ write: () => Promise.reject(new Error("disk full")) });
    await expect(run.notifications.setTask(TARGET_A, "off")).rejects.toThrow("disk full");
    expect((await run.notifications.get()).tasks).toEqual([]);
    expect(run.changes).toEqual([]);
  });

  it("F-367 a setting stays until the person changes it back: a whole list read without its task keeps it", async () => {
    const elsewhere = { ...TARGET_A, gatewayId: "d".repeat(64), on: true };
    const gone = { ...TARGET_A, taskKey: "agent:marlow:gone", sessionId: "s-gone", on: true };
    const kept = { ...TARGET_A, on: false };
    const run = await host({ file: fileOf([], { tasks: [kept, gone, elsewhere] }) });
    run.notifications.update(reading([task("agent:marlow:a")], "loading"), false);
    run.notifications.update(reading([task("agent:marlow:a")], "ready"), false);
    expect((await run.notifications.get()).tasks).toEqual([kept, gone, elsewhere]);
    expect(run.written).toEqual([]);
    expect((await run.notifications.setBot("pip", false)).tasks).toEqual([kept, gone, elsewhere]);
  });
});

describe("notifications on this Mac (F-788)", () => {
  const NIGHT = { on: true, from: { hour: 22, minute: 0 }, to: { hour: 8, minute: 0 } };
  const OWN = [{ ...TARGET_A, on: true }];

  it("F-788 on by default; off silences every event, bot and task, even tasks set to On", async () => {
    const run = await host({ file: fileOf(["marlow"], { tasks: OWN }) });
    expect((await run.notifications.get()).enabled).toBe(true);
    const off = await run.notifications.setEnabled(false);
    expect(off.enabled).toBe(false);
    expect(run.written).toEqual([fileOf(["marlow"], { enabled: false, tasks: OWN })]);
    expect(run.changes.at(-1)?.enabled).toBe(false);
    // Every event kind across bots and tasks (including Marlow's task explicitly set to On).
    run.notifications.update(
      state([
        task("agent:marlow:a"),
        task("agent:marlow:c"),
        task("agent:pip:b"),
        task("agent:pip:d"),
      ]),
      true,
    );
    run.notifications.update(
      state([
        task("agent:marlow:a", { status: "done" }),
        task("agent:marlow:c", { status: "waiting", waitingFor: "question" }),
        asking("agent:pip:b"),
        task("agent:pip:d", { status: "failed" }),
      ]),
      true,
    );
    for (const timer of run.armed()) timer.run();
    expect(run.shown).toEqual([]);
  });

  it("F-788 turning off keeps bots, tasks and quiet hours; turning back on restores them without replaying", async () => {
    const run = await host({ file: fileOf(["pip"], { quiet: NIGHT, tasks: OWN }), at: at(12) });
    await run.notifications.setEnabled(false);
    expect(await run.notifications.get()).toMatchObject({
      enabled: false,
      off: ["pip"],
      quiet: NIGHT,
      tasks: OWN,
    });
    // Activity while off stays silent.
    run.notifications.update(state([task("agent:marlow:a"), task("agent:pip:b")]), true);
    run.notifications.update(state([asking("agent:marlow:a"), asking("agent:pip:b")]), true);
    expect(run.shown).toEqual([]);
    // Turned back on: settings intact, nothing replayed, next move follows them.
    const on = await run.notifications.setEnabled(true);
    expect(on).toMatchObject({
      enabled: true,
      off: ["pip"],
      quiet: NIGHT,
      tasks: OWN,
    });
    expect(run.shown).toEqual([]);
    run.notifications.update(state([task("agent:marlow:a"), task("agent:pip:b")]), true);
    run.notifications.update(state([asking("agent:marlow:a"), asking("agent:pip:b")]), true);
    expect(run.shown.map((each) => each.text.title)).toEqual(["Marlow"]);
  });

  it("F-788 turning off while a Finished. waits suppresses it, and rejects non-boolean values", async () => {
    const run = await host();
    run.notifications.update(state([task("agent:marlow:a")]), true);
    run.notifications.update(state([task("agent:marlow:a", { status: "done" })]), true);
    await run.notifications.setEnabled(false);
    for (const timer of run.armed()) timer.run();
    expect(run.shown).toEqual([]);
    for (const bad of [null, "false", 0, undefined, {}])
      await expect(run.notifications.setEnabled(bad)).rejects.toThrow(
        "invalid notification switch",
      );
    // Repeated same value does not rewrite the file.
    const writes = run.written.length;
    expect((await run.notifications.setEnabled(false)).enabled).toBe(false);
    expect(run.written).toHaveLength(writes);
  });

  it("F-788 a failed write leaves enabled unchanged and fires no change event", async () => {
    const run = await host({ write: () => Promise.reject(new Error("disk full")) });
    await expect(run.notifications.setEnabled(false)).rejects.toThrow("disk full");
    expect((await run.notifications.get()).enabled).toBe(true);
    expect(run.changes).toEqual([]);
  });
});

it("#3875 review probe: a settled Mac notification awaiting delivery survives capacity pressure", async () => {
  const keys = Array.from({ length: MAX_NOTICES_SHOWN + 1 }, (_, i) => `agent:marlow:${i}`);
  const deliveries: { deliver(): void; visible: boolean; closeCount: number }[] = [];
  const system: SystemNotifier = {
    show(_text, events) {
      let heard = true;
      const entry = {
        visible: false,
        closeCount: 0,
        deliver() {
          entry.visible = true;
          if (heard) events.shown();
        },
      };
      deliveries.push(entry);
      return {
        close() {
          entry.closeCount += 1;
          entry.visible = false;
          heard = false;
        },
      };
    },
  };
  const app = await host({ system, platform: "darwin" });
  const first = keys[0]!;
  const rest = keys.slice(1);
  app.notifications.update(state(keys.map((key) => task(key))), false);
  app.notifications.update(
    state([askingFor(first, "first"), ...rest.map((key) => task(key))]),
    true,
  );
  expect(deliveries).toHaveLength(1);
  app.notifications.update(state([ended(first), ...rest.map((key) => task(key))]), true);
  expect(deliveries[0]!.closeCount).toBe(0);
  app.notifications.update(state([ended(first), ...rest.map((key) => askingFor(key, key))]), true);
  deliveries[0]!.deliver();
  expect(deliveries[0]!.closeCount).toBe(1);
  expect(deliveries[0]!.visible).toBe(false);
});

it("#3875 on macOS ordinary notifications keep the bound however many come and are cleared", async () => {
  // Each failed run's notification is cleared in Notification Center, which says nothing of it.
  const delivered = new Set<number>();
  let calls = 0;
  let closes = 0;
  const system: SystemNotifier = {
    show(_text, events) {
      const id = ++calls;
      delivered.add(id);
      events.shown();
      return {
        close: () => {
          closes += 1;
          delivered.delete(id);
        },
      };
    },
  };
  const app = await host({ system, platform: "darwin" });
  const key = "agent:marlow:a";
  for (let i = 0; i < 64; i++) {
    app.notifications.update(state([task(key)]), i > 0);
    app.notifications.update(state([task(key, { status: "failed" })]), true);
    delivered.clear();
  }
  expect(calls).toBe(64);
  // The oldest goes for each one past the bound, so only the bound's worth is kept.
  expect(closes).toBe(64 - MAX_NOTICES_SHOWN);
  app.notifications.stop();
  expect(closes).toBe(64);
});

it("#3875 on macOS a question's notification outlasts any number of ordinary ones, and goes once answered", async () => {
  const shown: { title: string; closes: number }[] = [];
  const system: SystemNotifier = {
    show(text, events) {
      const entry = { title: text.title, closes: 0 };
      shown.push(entry);
      events.shown();
      return { close: () => (entry.closes += 1) };
    },
  };
  const app = await host({ system, platform: "darwin" });
  const question = "agent:pip:q";
  const key = "agent:marlow:a";
  app.notifications.update(state([task(question), task(key)]), false);
  app.notifications.update(state([askingFor(question, "which"), task(key)]), true);
  expect(shown).toHaveLength(1);
  expect(shown[0]!.closes).toBe(0);
  const runs = 3 * MAX_NOTICES_SHOWN;
  for (let i = 0; i < runs; i++) {
    app.notifications.update(state([askingFor(question, "which"), task(key)]), true);
    app.notifications.update(
      state([askingFor(question, "which"), task(key, { status: "failed" })]),
      true,
    );
  }
  expect(shown).toHaveLength(1 + runs);
  expect(shown[0]!.closes).toBe(0);
  // The question takes no place in the bound: the ordinary ones still keep it, as on main.
  expect(shown.slice(1).filter((each) => each.closes > 0)).toHaveLength(runs - MAX_NOTICES_SHOWN);
  // Answered, it goes, closed once.
  app.notifications.update(state([ended(question), task(key, { status: "failed" })]), true);
  expect(shown[0]!.closes).toBe(1);
});

it("#3875 review: on macOS past MAX_REQUESTS_KEPT waiting questions the oldest is closed, once each", async () => {
  const shown: { closes: number }[] = [];
  const system: SystemNotifier = {
    show(_text, events) {
      const entry = { closes: 0 };
      shown.push(entry);
      events.shown();
      return { close: () => (entry.closes += 1) };
    },
  };
  const app = await host({ system, platform: "darwin" });
  const keys = Array.from({ length: 100 }, (_, at) => `agent:marlow:q${at}`);
  app.notifications.update(state(keys.map((key) => task(key))), false);
  // 100 questions, each waiting: exactly 64 stay open, and the oldest 36 are closed once each.
  for (const at of keys.keys()) {
    const asked = keys.slice(0, at + 1).map((each) => askingFor(each, each));
    app.notifications.update(
      state([...asked, ...keys.slice(at + 1).map((each) => task(each))]),
      true,
    );
  }
  expect(shown).toHaveLength(100);
  expect(shown.map((each) => each.closes)).toEqual([...Array(36).fill(1), ...Array(64).fill(0)]);
  // One still open closes once answered; the rest stay.
  app.notifications.update(
    state(keys.map((key, at) => (at === 99 ? ended(key) : askingFor(key, key)))),
    true,
  );
  expect(shown.map((each) => each.closes)).toEqual([...Array(36).fill(1), ...Array(63).fill(0), 1]);
  // Closed once each, whatever comes after: a quit leaves the 63 still waiting (#3938).
  app.notifications.stop();
  expect(shown.map((each) => each.closes)).toEqual([...Array(36).fill(1), ...Array(63).fill(0), 1]);
});

it.each([true, false])(
  "#3875 review: of 100 Mac requests only the latest 64 are kept, the oldest closed once each, delivered at once: %s",
  async (immediate) => {
    const entries: { closes: number; deliver(): void }[] = [];
    const system: SystemNotifier = {
      show(_text, events) {
        const entry = { closes: 0, deliver: events.shown };
        entries.push(entry);
        if (immediate) entry.deliver();
        return { close: () => (entry.closes += 1) };
      },
    };
    const app = await host({ system, platform: "darwin" });
    const keys = Array.from({ length: 100 }, (_, i) => `agent:marlow:${i}`);
    app.notifications.update(state(keys.map((key) => task(key))), false);
    for (const [i, key] of keys.entries()) {
      const earlier = keys
        .slice(0, i)
        .map((each) => (immediate ? askingFor(each, each) : ended(each)));
      const later = keys.slice(i + 1).map((each) => task(each));
      app.notifications.update(state([...earlier, askingFor(key, key), ...later]), true);
      if (!immediate) app.notifications.update(state([...earlier, ended(key), ...later]), true);
    }
    // Delivered at once, the oldest 36 are closed as the limit passes; settled before delivery,
    // nothing is closed until it is delivered.
    expect(entries.map((entry) => entry.closes)).toEqual(
      immediate ? [...Array(36).fill(1), ...Array(64).fill(0)] : Array(100).fill(0),
    );
    if (immediate) app.notifications.update(state(keys.map(ended)), true);
    else for (const entry of entries) entry.deliver();
    expect(entries.map((entry) => entry.closes)).toEqual(Array(100).fill(1));
  },
);

it.each(["old first", "fresh first"])(
  "#3875 review: on macOS a close meant for a notice not yet made is that notice's alone, and no more than the limit stay up: %s",
  async (order) => {
    // Each notice the system makes, closes or the person dismisses; some held back from delivery.
    type Entry = { closes: number; dismissed: boolean; made: boolean; deliver(): void };
    const entries: (Entry & { events: Parameters<SystemNotifier["show"]>[1] })[] = [];
    let hold = false;
    const system: SystemNotifier = {
      show(_text, events) {
        const entry = {
          closes: 0,
          dismissed: false,
          made: false,
          events,
          deliver() {
            entry.made = true;
            events.shown();
          },
        };
        entries.push(entry);
        if (!hold) entry.deliver();
        return { close: () => (entry.closes += 1) };
      },
    };
    const up = () =>
      entries.filter((each) => each.made && each.closes === 0 && !each.dismissed).length;
    let most = 0;
    const step = () => (most = Math.max(most, up()));
    const app = await host({ system, platform: "darwin" });
    const keys = Array.from({ length: 66 }, (_, at) => `agent:marlow:q${at}`);
    const asking = (count: number, first: Task = askingFor(keys[0]!, "q0")) => [
      first,
      ...keys.slice(1, count).map((key, at) => askingFor(key, `q${at + 1}`)),
      ...keys.slice(count).map((key) => task(key)),
    ];
    app.notifications.update(state(keys.map((key) => task(key))), false);
    // The first question's notice is slow to be made.
    hold = true;
    app.notifications.update(state(asking(1)), true);
    hold = false;
    const old = entries[0]!;
    // 64 more questions: the first is past the limit, to close once it is made.
    for (let count = 2; count <= 65; count++) {
      app.notifications.update(state(asking(count)), true);
      step();
    }
    expect(entries).toHaveLength(65);
    // The person dismisses one, which frees a place.
    entries[1]!.dismissed = true;
    entries[1]!.events.closed();
    step();
    // The first task runs a follow-up and is stopped: the engine goes back to the same open
    // question, and a fresh notice is shown for it, slow to be made too.
    app.notifications.update(state(asking(65, task(keys[0]!, { status: "running" }))), true);
    hold = true;
    app.notifications.update(state(asking(65)), true);
    hold = false;
    expect(entries).toHaveLength(66);
    const fresh = entries[65]!;
    const another = () => {
      // Another question takes the free place.
      app.notifications.update(state(asking(66)), true);
      step();
    };
    if (order === "old first") {
      old.deliver();
      step();
      fresh.deliver();
      step();
      another();
    } else {
      fresh.deliver();
      step();
      another();
      old.deliver();
      step();
    }
    // The old notice closes once, as it is made; the fresh one stays for the question still waiting.
    expect(old.closes).toBe(1);
    expect(fresh.closes).toBe(0);
    expect(most).toBeLessThanOrEqual(MAX_REQUESTS_KEPT);
    expect(up()).toBeLessThanOrEqual(MAX_REQUESTS_KEPT);
  },
);

describe("#3875 review: on macOS a notification marked to close is held until Electron ends it", () => {
  // As Electron 45 does: the system holds a notification only weakly, so once nothing in the app
  // holds it, it is collected and its events are no longer heard. One that comes up then stays.
  // A real collection runs between the mark and the system making it.
  v8.setFlagsFromString("--expose-gc");
  const collect = vm.runInNewContext("gc") as () => void;
  const settle = async () => {
    // A weak reference made in this job keeps its object until the job ends.
    await new Promise((done) => setTimeout(done, 0));
    collect();
  };
  class StandIn {
    readonly events: Parameters<SystemNotifier["show"]>[1];
    readonly native: { closed: boolean };
    constructor(events: Parameters<SystemNotifier["show"]>[1], native: { closed: boolean }) {
      this.events = events;
      this.native = native;
    }
    close() {
      this.native.closed = true;
    }
  }
  /** The system: each notification it was asked for, made later, and what is up. */
  const weakSystem = () => {
    const made: { held: WeakRef<StandIn>; native: { closed: boolean; up: boolean } }[] = [];
    let hold = false;
    const system: SystemNotifier = {
      show(_text, events) {
        const native = { closed: false, up: false };
        const handle = new StandIn(events, native);
        made.push({ held: new WeakRef(handle), native });
        if (!hold) {
          native.up = true;
          events.shown();
        }
        return handle;
      },
    };
    const deliver = (at: number) => {
      const entry = made[at]!;
      entry.native.up = true;
      // Heard only if the app still holds it.
      entry.held.deref()?.events.shown();
    };
    const up = () => made.filter(({ native }) => native.up && !native.closed).length;
    const alive = () => made.filter(({ held }) => held.deref() !== undefined).length;
    return {
      system,
      made,
      deliver,
      up,
      alive,
      hold: (value: boolean) => (hold = value),
    };
  };

  it("past the limit: the oldest, not made yet, is still held when made, and closes; 64 stay up", async () => {
    const run = weakSystem();
    const app = await host({ system: run.system, platform: "darwin" });
    const keys = Array.from({ length: 65 }, (_, at) => `agent:marlow:q${at}`);
    const asking = (count: number) => [
      ...keys.slice(0, count).map((key, at) => askingFor(key, `q${at}`)),
      ...keys.slice(count).map((key) => task(key)),
    ];
    app.notifications.update(state(keys.map((key) => task(key))), false);
    run.hold(true);
    app.notifications.update(state(asking(1)), true);
    run.hold(false);
    for (let count = 2; count <= 65; count++) app.notifications.update(state(asking(count)), true);
    await settle();
    // Not ended yet, so still held.
    expect(run.made[0]!.held.deref()).toBeDefined();
    run.deliver(0);
    expect(run.made[0]!.native.closed).toBe(true);
    expect(run.up()).toBe(MAX_REQUESTS_KEPT);
  });

  it("answered before it is made: still held when made, and closes; none stay up", async () => {
    const run = weakSystem();
    const app = await host({ system: run.system, platform: "darwin" });
    const key = "agent:marlow:only";
    app.notifications.update(state([task(key)]), false);
    run.hold(true);
    app.notifications.update(state([askingFor(key, "only")]), true);
    app.notifications.update(state([ended(key)]), true);
    await settle();
    expect(run.made[0]!.held.deref()).toBeDefined();
    run.deliver(0);
    expect(run.made[0]!.native.closed).toBe(true);
    expect(run.up()).toBe(0);
  });

  it("held for no more than the limit: of 100 answered before they are made, the oldest 36 are let go", async () => {
    const run = weakSystem();
    const app = await host({ system: run.system, platform: "darwin" });
    const keys = Array.from({ length: 100 }, (_, at) => `agent:marlow:q${at}`);
    app.notifications.update(state(keys.map((key) => task(key))), false);
    run.hold(true);
    for (const [at, key] of keys.entries()) {
      const before = keys.slice(0, at).map((each) => ended(each));
      const after = keys.slice(at + 1).map((each) => task(each));
      app.notifications.update(state([...before, askingFor(key, `q${at}`), ...after]), true);
      app.notifications.update(state([...before, ended(key), ...after]), true);
    }
    await settle();
    expect(run.made).toHaveLength(100);
    expect(run.alive()).toBe(MAX_REQUESTS_KEPT);
    expect(run.made.slice(100 - MAX_REQUESTS_KEPT).every(({ held }) => held.deref())).toBe(true);
  });
});

describe("notifications across launches on macOS", () => {
  const A = "agent:marlow:a";
  const B = "agent:pip:b";
  const QUESTION = "Tidy the notes\nHas a question for you.";
  const APPROVAL = "Tidy the notes\nNeeds your approval.";
  const FAILED = "Tidy the notes\nCouldn't finish.";
  /** Waiting on the engine's approval `requestId`. */
  const approvalFor = (key: string, requestId: string) =>
    task(key, {
      status: "waiting",
      waitingFor: "approval",
      asking: { requestId, kind: "approval", prompt: "Run it?", createdAt: 1 },
    });
  type Center = ReturnType<typeof notificationCenter>;
  /** The app on `center`, as each launch of it runs, once it has looked there. */
  const launch = async (center: Center, options: Parameters<typeof host>[0] = {}) => {
    const app = await host({
      platform: "darwin",
      system: electronNotifier(center.launch(), center.asked),
      ...options,
    });
    await new Promise((resolve) => setImmediate(resolve));
    return app;
  };
  /** Marlow's task asks `q1`. */
  const ask = (app: Awaited<ReturnType<typeof host>>) => {
    app.notifications.update(state([task(A)]), false);
    app.notifications.update(state([askingFor(A, "q1")]), true);
  };
  /** A state of a computer that hasn't answered this launch. */
  const unread = () => {
    const base = state([]);
    return { ...base, connection: { ...base.connection, status: "connecting" } } as NoticeState;
  };

  const finished = task(A, { status: "done", unread: true, readThrough: 10 });
  const read = { ...finished, unread: false };
  const finish = (app: Awaited<ReturnType<typeof host>>, reply = finished) => {
    app.notifications.update(state([task(A)]), false);
    app.notifications.update(state([reply]), true);
    app
      .armed()
      .findLast((timer) => timer.ms === NOTICE_SETTLE_MS)!
      .run();
  };

  it("#8399: returning to the exact chat clears only the finish that left nothing unread", async () => {
    const center = notificationCenter();
    const app = await launch(center);
    finish(app, read);
    finish(app, { ...finished, readThrough: 20 });
    const ids = center.ids();
    expect(ids).toHaveLength(2);
    const next = await launch(center);
    next.notifications.update(unread(), false);
    next.notifications.atChat(A);
    next.notifications.update(state([{ ...finished, readThrough: 20 }]), false);
    next.notifications.atChat("agent:marlow:other");
    expect(center.ids()).toEqual(ids);
    next.notifications.atChat(A);
    expect(center.ids()).toEqual([ids[1]]);
  });

  it("#8399: a live event or refreshed list clears only the finished reply the read reached", async () => {
    for (const live of [true, false]) {
      const center = notificationCenter();
      const app = await launch(center);
      finish(app);
      expect(center.bodies()).toEqual(["Tidy the notes\nFinished."]);
      app.notifications.update(state([read]), live);
      expect(center.bodies()).toEqual([]);
      finish(app, { ...finished, readThrough: 20 });
      app.notifications.update(state([read]), live);
      app
        .armed()
        .find((timer) => timer.ms === LATE_LOOK_MS)!
        .run();
      expect(center.bodies()).toEqual(["Tidy the notes\nFinished."]);
      app.notifications.update(state([{ ...read, readThrough: 21 }]), live);
      expect(center.bodies()).toEqual([]);
    }
  });

  it("#8399: after a forced quit only a fresh read of the same chat on its own computer clears Finished", async () => {
    const center = notificationCenter();
    finish(await launch(center));
    const app = await launch(center);
    const old = state([read]);
    app.notifications.update(unread(), false);
    app.notifications.update({ ...old, connection: { ...old.connection, connectedAt: 2 } }, false);
    app.notifications.update(state([read], "other"), false);
    app.notifications.update(state([{ ...read, sessionId: "replacement" }]), false);
    app.notifications.update(state([finished]), false);
    expect(center.ids()).toHaveLength(1);
    app.notifications.update(state([read]), false);
    expect(center.ids()).toEqual([]);
  });

  it("#8399: a read while Finished waits for a possible failure leaves nothing to show", async () => {
    const app = await host();
    app.notifications.update(state([task(A)]), false);
    app.notifications.update(state([finished]), true);
    app.notifications.update(state([read]), false);
    for (const timer of app.armed()) timer.run();
    expect(app.shown).toEqual([]);
  });

  it("#8399: a read before macOS delivers Finished clears it even after macOS accepted it", async () => {
    const center = notificationCenter();
    const app = await launch(center);
    center.hold();
    finish(app);
    center.take();
    app.notifications.update(state([read]), false);
    center.deliver();
    for (const timer of app.armed().filter((each) => each.ms === LATE_LOOK_MS)) timer.run();
    expect(center.ids()).toEqual([]);
  });

  it("#8399: an unread finish displaced by the limit cannot return with a late delivery", async () => {
    const center = notificationCenter();
    const app = await launch(center);
    const tasks = Array.from({ length: MAX_NOTICES_SHOWN + 1 }, (_, i) =>
      task(`agent:marlow:${i}`),
    );
    const replies = tasks.map((row) => ({ ...row, status: "done" as const, unread: true }));
    center.hold();
    app.notifications.update(state(tasks), false);
    app.notifications.update(state(replies), true);
    for (const timer of app.armed()) if (timer.ms === NOTICE_SETTLE_MS) timer.run();
    center.take();
    app.notifications.update(state(replies.map((row) => ({ ...row, unread: false }))), false);
    center.deliver();
    expect(center.ids()).toHaveLength(tasks.length);
    for (const timer of app.armed()) if (timer.ms === LATE_LOOK_MS) timer.run();
    expect(center.ids()).toEqual([]);
  });

  it("#8399: reading clears a failure only when it had something unread", async () => {
    const app = await host({ answer: "shown" });
    const failed = task(A, { status: "failed", unread: true });
    const other = task(B, { status: "failed" });
    app.notifications.update(state([task(A), task(B)]), false);
    app.notifications.update(state([failed, other]), true);
    expect(app.shown.map((one) => one.closed)).toEqual([false, false]);
    app.notifications.update(state([{ ...failed, unread: false }, other]), false);
    expect(app.shown.map((one) => one.closed)).toEqual([true, false]);
  });

  it("#7244: Quit removes only the question that needed the stopped bot, in either order in one chat", async () => {
    for (const first of ["hidden", "ordinary"]) {
      const center = notificationCenter();
      const app = await launch(center, { ownEngine: GATEWAY });
      const askOne = (id: string) => {
        const row = askingFor(A, id);
        app.notifications.update(
          state([
            {
              ...row,
              liveHiddenQuestion: true,
              asking: {
                ...row.asking!,
                live: true,
                ...(id === "hidden" && { endsWithRun: true as const }),
              },
            },
          ]),
          true,
        );
      };
      app.notifications.update(state([task(A)]), false);
      askOne(first);
      askOne(first === "hidden" ? "ordinary" : "hidden");
      expect(center.ids()).toHaveLength(2);
      const ordinary = center.ids()[first === "ordinary" ? 0 : 1];
      expect(app.notifications.stop()).toEqual([ordinary]);
      center.end(app.notifications.stop());
      expect(center.ids()).toEqual([ordinary]);
    }
  });

  it("#7244: a question needing its bot stays when the engine keeps running after Quit", async () => {
    for (const options of [{ ownEngine: GATEWAY, joined: true }, { ownEngine: "another" }, {}]) {
      const center = notificationCenter();
      const app = await launch(center, options);
      const row = askingFor(A, "q");
      app.notifications.update(state([task(A)]), false);
      app.notifications.update(
        state([{ ...row, asking: { ...row.asking!, endsWithRun: true } }]),
        true,
      );
      center.end(app.notifications.stop());
      expect(center.bodies()).toEqual([QUESTION]);
    }
  });

  it("#3938: a quit leaves a waiting question's notification; an approval's on the engine that stops with the app, and every other, closes", async () => {
    const center = notificationCenter();
    const app = await launch(center, { ownEngine: GATEWAY });
    const c = "agent:pip:c";
    app.notifications.update(state([task(A), task(B), task(c)]), false);
    app.notifications.update(
      state([askingFor(A, "q1"), approvalFor(B, "a1"), task(c, { status: "failed" })]),
      true,
    );
    expect(center.bodies()).toEqual([QUESTION, APPROVAL, FAILED]);
    const [question] = center.ids();
    expect(app.notifications.stop()).toEqual([question]);
    expect(center.bodies()).toEqual([QUESTION]);
    // The quit's own end asks once more: the same one is held while Electron takes the rest out.
    center.end(app.notifications.stop());
    expect(center.bodies()).toEqual([QUESTION]);
  });

  it("#3938: where nothing can hold it, a waiting question's notification goes as the app's process ends", async () => {
    const center = notificationCenter();
    const app = await launch(center);
    ask(app);
    app.notifications.stop();
    center.end();
    expect(center.bodies()).toEqual([]);
  });

  it("#3938: a question answered, or whose task is removed, while the app is quitting isn't held, and its notification goes", async () => {
    for (const after of [[ended(A)], []]) {
      const center = notificationCenter();
      const app = await launch(center);
      ask(app);
      expect(app.notifications.stop()).toHaveLength(1);
      app.notifications.update(state(after), true);
      expect(app.notifications.stop()).toEqual([]);
      expect(center.bodies()).toEqual([]);
    }
  });

  it("#3938: held at a quit and answered before the next start, a question's notification goes at that start", async () => {
    const center = notificationCenter();
    const app = await launch(center);
    ask(app);
    center.end(app.notifications.stop());
    expect(center.bodies()).toEqual([QUESTION]);
    const next = await launch(center);
    next.notifications.update(state([ended(A)]), false);
    expect(center.bodies()).toEqual([]);
  });

  it("#3938: held at a quit and its task removed before the next start, a question's notification goes at that start", async () => {
    const center = notificationCenter();
    const app = await launch(center);
    ask(app);
    center.end(app.notifications.stop());
    expect(center.bodies()).toEqual([QUESTION]);
    const next = await launch(center);
    next.notifications.update(state([]), false);
    expect(center.bodies()).toEqual([]);
  });

  it("#3938: a quit leaves an approval's notification when its engine goes on without the app", async () => {
    const center = notificationCenter();
    const app = await launch(center, { ownEngine: "another engine" });
    app.notifications.update(state([task(A), task(B)]), false);
    app.notifications.update(state([askingFor(A, "q1"), approvalFor(B, "a1")]), true);
    center.end(app.notifications.stop());
    expect(center.bodies()).toEqual([QUESTION, APPROVAL]);
  });

  it("#7278: a Mac history read that ends after removing a computer clears only its earlier notification", async () => {
    const center = notificationCenter();
    const clients = new Map(
      ["here", "there"].map((id) => [
        id,
        { state: { ...state([task(A)]), botHomeId: id }, handlingEvent: () => true },
      ]),
    );
    const homes = { homeClients: () => clients, useBotHome: () => true };
    const first = await launch(center, { homes });
    const here = clients.get("here")!;
    first.notifications.update(here.state, false);
    for (const [id, client] of clients)
      client.state = { ...state([askingFor(A, "same")]), botHomeId: id };
    first.notifications.update(here.state, true);
    center.end(first.notifications.stop());
    const [kept] = center.ids();
    expect(center.ids()).toHaveLength(2);

    const system = electronNotifier(center.launch(), center.asked);
    const history = await system.delivered!();
    let deliver!: () => void;
    const next = await host({
      homes,
      system: {
        ...system,
        delivered: () =>
          new Promise((resolve) => {
            deliver = () => resolve(history);
          }),
      },
    });
    next.notifications.update(here.state, false);
    clients.delete("there");
    next.notifications.update(here.state, false);
    expect(center.ids()).toHaveLength(2);
    deliver();
    await new Promise((resolve) => setImmediate(resolve));
    expect(center.ids()).toEqual([kept]);
  });

  it.each(["darwin", "win32"])(
    "#7278: only a confirmed removal closes the computer's notices, including one still being delivered (%s)",
    async (platform) => {
      const clients = new Map(
        ["here", "there"].map((id) => [
          id,
          { state: { ...state([task(A), task(B)]), botHomeId: id }, handlingEvent: () => true },
        ]),
      );
      const app = await host({
        platform,
        homes: { homeClients: () => clients, useBotHome: () => true },
      });
      const list = (ids: string[]) => {
        const current = { ...clients.get("here")!.state, botHomes: ids.map((id) => ({ id })) };
        app.notifications.update(current, false);
      };
      list(["here", "there"]);
      clients.get("here")!.state = { ...state([askingFor(A, "a")]), botHomeId: "here" };
      clients.get("there")!.state = {
        ...state([askingFor(A, "a"), askingFor(B, "b")]),
        botHomeId: "there",
      };
      list(["here", "there"]);
      const [here, there, arriving] = app.shown;
      here!.events.shown();
      there!.events.shown();
      // A client can disappear before the saved computer is actually removed.
      clients.delete("there");
      list(["here", "there"]);
      expect(app.shown.map((one) => one.closed)).toEqual([false, false, false]);
      list(["here"]);
      expect(app.shown.map((one) => one.closed)).toEqual([false, true, false]);
      arriving!.events.shown();
      expect(app.shown.map((one) => one.closed)).toEqual([false, true, true]);
      there!.events.chosen();
      expect(app.chosen()).toBe(0);
    },
  );

  it("#7278 #7235: what a computer asked before the switches were read is never told of once it is removed", async () => {
    const read = Promise.withResolvers<string | null>();
    const row = (task: Task, botHomeId: string) => ({ ...state([task]), botHomeId });
    const clients = new Map(
      ["here", "there"].map((id) => [
        id,
        { state: row(task(A), id), handlingEvent: (): boolean => true },
      ]),
    );
    const homes = { homeClients: () => clients, useBotHome: () => true };
    const app = await host({ homes, read: () => read.promise, late: true });
    const now = () => app.notifications.update(clients.get("here")!.state, false);
    now();
    clients.get("there")!.state = row(askingFor(A, "a"), "there");
    now();
    clients.delete("there");
    now();
    // Added again before the read ends: its question is the first this app sees there.
    clients.set("there", { state: row(askingFor(A, "a"), "there"), handlingEvent: () => false });
    now();
    read.resolve(null);
    await new Promise((resolve) => setImmediate(resolve));
    expect(app.shown).toEqual([]);
  });

  it("#3938: a quit closes the notification of a computer the app has forgotten, and leaves one it can't reach now", async () => {
    const center = notificationCenter();
    const clients = new Map(
      ["kept", "forgotten"].map((id) => [
        id,
        { state: { ...state([task(A)]), botHomeId: id }, handlingEvent: () => true },
      ]),
    );
    const app = await launch(center, {
      homes: { homeClients: () => clients, useBotHome: () => true },
    });
    const now = () => app.notifications.update(clients.get("kept")!.state, true);
    now();
    for (const [id, client] of clients)
      client.state = { ...state([askingFor(A, id)]), botHomeId: id };
    now();
    expect(center.ids()).toHaveLength(2);
    const [kept] = center.ids();
    clients.get("kept")!.state = { ...unread(), botHomeId: "kept" } as never;
    clients.delete("forgotten");
    now();
    expect(center.ids()).toEqual([kept]);
    center.end(app.notifications.stop());
    expect(center.ids()).toEqual([kept]);
  });

  it("#3938: a question's notification macOS delivers as the app quits stays; any other closes once it is", async () => {
    const center = notificationCenter();
    const app = await launch(center, { ownEngine: GATEWAY });
    app.notifications.update(state([task(A), task(B)]), false);
    center.hold();
    app.notifications.update(state([askingFor(A, "q1"), approvalFor(B, "a1")]), true);
    app.notifications.stop();
    center.deliver();
    expect(center.bodies()).toEqual([QUESTION]);
  });

  it("#3937: one left by a force quit closes once its request is answered, however late the engine's state comes", async () => {
    const center = notificationCenter();
    // No stop: the app was forced to quit.
    ask(await launch(center));
    const app = await launch(center);
    app.notifications.update(unread(), false);
    expect(center.bodies()).toEqual([QUESTION]);
    // The computer answers at last, and its task has moved on.
    app.notifications.update(state([ended(A)]), false);
    expect(center.bodies()).toEqual([]);
    expect(center.looks()).toBe(1);
  });

  it("#3937: one whose state is there before Notification Center answers closes too", async () => {
    const center = notificationCenter();
    ask(await launch(center));
    const app = await host({
      platform: "darwin",
      system: electronNotifier(center.launch(), center.asked),
    });
    app.notifications.update(state([ended(A)]), false);
    await new Promise((resolve) => setImmediate(resolve));
    expect(center.bodies()).toEqual([]);
  });

  it("#3937 #3938: kept at a quit, a question's notification stays while it waits, over another launch too, and goes once answered", async () => {
    const center = notificationCenter();
    const first = await launch(center, { ownEngine: GATEWAY });
    ask(first);
    center.end(first.notifications.stop());
    for (let i = 0; i < 2; i++) {
      const app = await launch(center, { ownEngine: GATEWAY });
      app.notifications.update(unread(), false);
      app.notifications.update(state([askingFor(A, "q1")]), false);
      center.end(app.notifications.stop());
      expect(center.bodies()).toEqual([QUESTION]);
    }
    const last = await launch(center, { ownEngine: GATEWAY });
    last.notifications.update(state([askingFor(A, "q1")]), false);
    expect(center.bodies()).toEqual([QUESTION]);
    last.notifications.update(state([ended(A)]), true);
    expect(center.bodies()).toEqual([]);
  });

  it("#3937: as many as were kept all close, and a notification that names no request is left alone", async () => {
    const center = notificationCenter();
    const keys = Array.from({ length: MAX_REQUESTS_KEPT }, (_, at) => `agent:marlow:q${at}`);
    const first = await launch(center);
    first.notifications.update(state(keys.map((key) => task(key))), false);
    first.notifications.update(state(keys.map((key) => askingFor(key, key))), true);
    expect(center.ids()).toHaveLength(MAX_REQUESTS_KEPT);
    const others = ["0b9e", "clawtrate-request:", "clawtrate-request:[1]", "clawtrate-request:{}"];
    for (const id of others) center.put(id, "Finished.");
    const app = await launch(center);
    app.notifications.update(state(keys.map((key) => ended(key))), false);
    expect(center.ids()).toEqual(others);
    app.notifications.stop();
    expect(center.ids()).toEqual(others);
  });

  it("#3937: another engine's state, or one not read on this connection, closes nothing", async () => {
    const center = notificationCenter();
    ask(await launch(center));
    const app = await launch(center);
    app.notifications.update(state([ended(A)], "another engine"), false);
    const old = state([ended(A)]);
    app.notifications.update(
      { ...old, connection: { ...old.connection, connectedAt: 2 } } as NoticeState,
      false,
    );
    expect(center.bodies()).toEqual([QUESTION]);
  });

  it("#3937: the same question asked again after a relaunch has one notification, the new one", async () => {
    const center = notificationCenter();
    ask(await launch(center));
    const [before] = center.ids();
    const app = await launch(center);
    app.notifications.update(state([askingFor(A, "q1")]), false);
    app.notifications.update(state([task(A)]), true);
    app.notifications.update(state([askingFor(A, "q1")]), true);
    expect(center.bodies()).toEqual([QUESTION]);
    expect(center.ids()).not.toEqual([before]);
  });

  it("#3938: clicked after a relaunch, one opens its request: at once, or when its computer has answered", async () => {
    const target = { ...TARGET_A, botId: "marlow", card: "question", requestId: "q1" };
    for (const late of [false, true]) {
      const center = notificationCenter();
      const first = await launch(center);
      ask(first);
      first.notifications.stop();
      const app = await launch(center);
      app.notifications.update(late ? unread() : state([askingFor(A, "q1")]), false);
      center.click(QUESTION);
      expect(app.chosen()).toBe(late ? 0 : 1);
      if (late) app.notifications.update(state([askingFor(A, "q1")]), false);
      expect(app.chosen()).toBe(1);
      expect(app.notifications.take()).toEqual(target);
      // Once: nothing waits to open it again.
      app.notifications.update(state([task(A)]), true);
      expect(app.chosen()).toBe(1);
      expect(app.armed()).toEqual([]);
    }
  });

  it.each([true, false])(
    "#7279: launching from an answered question leaves the chat alone even if another waits (already read: %s)",
    async (read) => {
      const center = notificationCenter();
      const first = await launch(center);
      ask(first);
      center.end(first.notifications.stop());
      const openedWith = center.click(QUESTION);
      const answered = state([{ ...askingFor(A, "q2"), openRequests: ["q2"] }]);
      const app = await launch(center, { openedWith, initial: read ? answered : unread() });
      expect(app.chosen()).toBe(0);
      app.notifications.update(answered, false);
      expect(app.chosen()).toBe(0);
      expect(app.notifications.take()).toBeNull();
    },
  );

  it.each(["working", "asking again"])(
    "#7279: an older engine that no longer names the question brings the window forward without changing computers (%s)",
    async (when) => {
      const center = notificationCenter();
      const there = { state: state([task(A)]), handlingEvent: () => false };
      const clients = new Map([["there", there]]);
      const switches: string[] = [];
      const homes = {
        homeClients: () => clients,
        useBotHome: (id: string) => {
          switches.push(id);
          return true;
        },
      };
      const first = await launch(center, { homes });
      first.notifications.update(there.state, false);
      there.handlingEvent = () => true;
      there.state = state([askingFor(A, "q1")]);
      first.notifications.update(there.state, true);
      center.end(first.notifications.stop());
      there.handlingEvent = () => false;
      there.state = state([when === "working" ? task(A) : askingFor(A, "q2")]);
      const app = await launch(center, { homes });
      app.notifications.update(there.state, false);
      center.click(QUESTION);
      expect(switches).toEqual([]);
      expect(app.forward()).toBe(1);
      expect(app.chosen()).toBe(0);
      expect(app.notifications.take()).toBeNull();
    },
  );

  it("#7279: the original question must still be named when the window takes an old alert", async () => {
    const center = notificationCenter();
    const first = await launch(center);
    ask(first);
    center.end(first.notifications.stop());
    const app = await launch(center, { openedWith: center.click(QUESTION), initial: unread() });
    app.notifications.update(state([askingFor(A, "q1")]), false);
    expect(app.chosen()).toBe(1);
    app.notifications.update(state([askingFor(A, "q2")]), false);
    expect(app.notifications.take()).toBeNull();
  });

  it("#7279: an answer after launch but before the window takes the notification cancels the opening", async () => {
    const center = notificationCenter();
    const first = await launch(center);
    ask(first);
    center.end(first.notifications.stop());
    const app = await launch(center, {
      openedWith: center.click(QUESTION),
      initial: unread(),
    });
    app.notifications.update(state([askingFor(A, "q1")]), false);
    expect(app.chosen()).toBe(1);
    app.notifications.update(state([ended(A)]), false);
    expect(app.notifications.take()).toBeNull();
  });

  it("#3938: the notification the app was opened with opens its request", async () => {
    const center = notificationCenter();
    const first = await launch(center);
    ask(first);
    first.notifications.stop();
    // The click starts the app: macOS has taken the notification, and no launch hears it.
    const openedWith = center.click(QUESTION);
    const app = await launch(center, { openedWith });
    app.notifications.update(unread(), false);
    expect(app.chosen()).toBe(0);
    app.notifications.update(state([askingFor(A, "q1")]), false);
    expect(app.chosen()).toBe(1);
    expect(app.notifications.take()).toMatchObject({ taskKey: A, requestId: "q1" });
    // Any other notification that opened it opens nothing.
    const other = await launch(center, { openedWith: "0b9e" });
    other.notifications.update(state([askingFor(A, "q1")]), false);
    expect(other.chosen()).toBe(0);
  });

  it("#3938: a click whose computer doesn't answer within MAX_CHOICE_WAIT_MS opens nothing later, nor after another choice or a quit", async () => {
    for (const end of ["time", "another choice", "a quit"] as const) {
      const center = notificationCenter();
      ask(await launch(center));
      const app = await launch(center);
      app.notifications.update(unread(), false);
      center.click(QUESTION);
      const [timer] = app.armed();
      expect(timer!.ms).toBe(MAX_CHOICE_WAIT_MS);
      if (end === "time") timer!.run();
      else if (end === "a quit") app.notifications.stop();
      else app.notifications.choose({ ...TARGET_A, botId: "marlow", card: null });
      const before = app.chosen();
      app.notifications.update(state([askingFor(A, "q1")]), false);
      expect(app.chosen()).toBe(before);
    }
  });

  it("#3937: the app looks in Notification Center only once it has shown a question's or an approval's, since looking asks for permission", async () => {
    const center = notificationCenter();
    const first = await launch(center);
    first.notifications.update(state([task(B)]), false);
    first.notifications.update(state([task(B, { status: "failed" })]), true);
    expect(center.bodies()).toEqual([FAILED]);
    await launch(center);
    expect(center.looks()).toBe(0);
    ask(await launch(center));
    expect(center.looks()).toBe(0);
    await launch(center);
    expect(center.looks()).toBe(1);
  });

  /** Runs the timers `app` sets, `most` at most: how many ran, each `LATE_LOOK_MS` after. */
  const runLooks = (app: Awaited<ReturnType<typeof host>>, most = 2 * LATE_LOOKS) => {
    let ran = 0;
    for (; ran < Math.min(most, app.armed().length); ran++) {
      expect(app.armed()[ran]!.ms).toBe(LATE_LOOK_MS);
      app.armed()[ran]!.run();
    }
    return ran;
  };

  it("#3954: a question's notification macOS delivers after it was closed is taken out at the next look", async () => {
    const cases = [true, false].flatMap((taken) => [0, LATE_LOOKS - 1].map((n) => ({ taken, n })));
    for (const { taken, n: before } of cases) {
      const center = notificationCenter();
      const app = await launch(center);
      center.hold();
      ask(app);
      if (taken) center.take();
      // Nothing was closed: nothing is looked for.
      expect(app.armed()).toEqual([]);
      app.notifications.update(state([ended(A)]), true);
      // Answered before the system took it, it is closed as the system does.
      center.take();
      expect(runLooks(app, before)).toBe(before);
      center.deliver();
      expect(center.bodies()).toEqual([QUESTION]);
      app.armed()[before]!.run();
      expect(center.bodies()).toEqual([]);
    }
  });

  it("#3954: one macOS never delivers is looked for LATE_LOOKS times, and then no more", async () => {
    const center = notificationCenter();
    const app = await launch(center);
    center.hold();
    ask(app);
    center.take();
    app.notifications.update(state([ended(A)]), true);
    expect(runLooks(app)).toBe(LATE_LOOKS);
    expect(center.removals()).toBe(LATE_LOOKS);
    // One closed later is looked for as long.
    app.notifications.update(state([task(B)]), false);
    app.notifications.update(state([askingFor(B, "q2")]), true);
    center.take();
    app.notifications.update(state([ended(B)]), true);
    expect(app.armed()).toHaveLength(LATE_LOOKS + 1);
  });

  it("#3954: many closed together have one look between them, and one shown again for the same request stays", async () => {
    const center = notificationCenter();
    const app = await launch(center);
    center.hold();
    ask(app);
    center.take();
    app.notifications.update(state([ended(A)]), true);
    // As many other requests as the app remembers telling of, so the first is told of again.
    const keys = Array.from({ length: MAX_REQUESTS_TOLD }, (_, at) => `agent:pip:q${at}`);
    app.notifications.update(state([ended(A), ...keys.map((key) => task(key))]), true);
    app.notifications.update(state([ended(A), ...keys.map((key) => askingFor(key, key))]), true);
    center.take();
    app.notifications.update(state([task(A), ...keys.map((key) => ended(key))]), true);
    app.notifications.update(state([askingFor(A, "q1"), ...keys.map((key) => ended(key))]), true);
    center.take();
    center.deliver();
    expect(center.ids()).toHaveLength(keys.length + 2);
    const again = center.ids().at(-1);
    expect(app.armed()).toHaveLength(1);
    runLooks(app);
    expect(center.ids()).toEqual([again]);
    expect(center.bodies()).toEqual([QUESTION]);
  });

  it("#3954: one delivered late while the app quits is taken out before its process ends, and a waiting question's stays", async () => {
    for (const timed of [true, false]) {
      const center = notificationCenter();
      const app = await launch(center);
      center.hold();
      app.notifications.update(state([task(A), task(B)]), false);
      app.notifications.update(state([askingFor(A, "q1"), askingFor(B, "q2")]), true);
      center.take();
      app.notifications.update(state([ended(A), askingFor(B, "q2")]), true);
      const left = app.notifications.stop();
      expect(left).toHaveLength(1);
      center.deliver();
      expect(center.ids()).toHaveLength(2);
      // The quit is slow enough for a look, or ends before one.
      if (timed) app.armed()[0]!.run();
      else center.end(app.notifications.stop());
      expect(center.ids()).toEqual(left);
    }
  });

  it("#3938 on Windows and other systems a quit closes every notification, none has an id, and no launch looks for earlier ones", async () => {
    for (const platform of ["win32", "linux"]) {
      const center = notificationCenter();
      center.asked.mark();
      const app = await launch(center, { platform, ownEngine: "another engine" });
      ask(app);
      expect(center.ids().every((id) => id.startsWith("made-"))).toBe(true);
      expect(center.bodies()).toEqual([QUESTION]);
      expect(app.notifications.stop()).toEqual([]);
      expect(center.bodies()).toEqual([]);
      expect(center.looks()).toBe(0);
      // Nor is one looked for once closed (#3954).
      expect(app.armed()).toEqual([]);
    }
  });
});

it("#3873: one about the app itself follows this device's switch and quiet hours, and comes only with no window in use", async () => {
  const chosen = vi.fn();
  const app = await host();
  const end = app.notifications.showOwn("A bot on mini-2 wants to change your computers.", chosen);
  const [one] = app.shown;
  expect(one!.text).toMatchObject({
    ...{ title: "Clawtrate", body: "A bot on mini-2 wants to change your computers." },
  });
  // Taken away before the system made it, it is closed once it is.
  end!();
  expect(one!.closed).toBe(false);
  one!.events.shown();
  expect(one!.closed).toBe(true);
  one!.events.chosen();
  expect(chosen).not.toHaveBeenCalled();
  app.notifications.showOwn("Again", chosen);
  app.shown[1]!.events.shown();
  app.shown[1]!.events.chosen();
  expect(chosen).toHaveBeenCalledTimes(1);

  const quiet = JSON.stringify({
    quiet: { on: true, from: { hour: 22, minute: 0 }, to: { hour: 7, minute: 0 } },
  });
  const midnight = new Date(2026, 6, 1, 23, 30).getTime();
  for (const options of [
    { focused: true },
    { file: JSON.stringify({ enabled: false }) },
    { file: quiet, at: midnight },
  ]) {
    const silent = await host(options);
    expect(silent.notifications.showOwn("Nothing", chosen)).toBeNull();
    expect(silent.shown).toEqual([]);
  }
  const left = await host({ answer: "shown" });
  left.notifications.showOwn("Left", chosen);
  left.notifications.stop();
  expect(left.shown[0]!.closed).toBe(true);
});

describe("#6466: a notification has one choice", () => {
  const A = "agent:marlow:a";
  const B = "agent:pip:b";
  type Events = Parameters<SystemNotifier["show"]>[1];
  /**
   * A system that says only what a test has it say, in any order, a click after a close included:
   * nothing shows that macOS or Windows does.
   */
  const anyOrder = () => {
    const shown: { id: string | undefined; events: Events; closes: number }[] = [];
    let answer: (delivered: DeliveredNotification[]) => void = () => {};
    return {
      shown,
      system: {
        show(text, events) {
          const entry = { id: text.id, events, closes: 0 };
          shown.push(entry);
          return {
            close() {
              entry.closes += 1;
              events.closed();
            },
          };
        },
        delivered: () => new Promise((resolve) => (answer = resolve)),
        remove: () => {},
      } satisfies SystemNotifier,
      /** Notification Center answers the launch's look with these; gives each one's click. */
      async found(ids: string[]) {
        const clicks: (() => void)[] = [];
        answer(ids.map((id) => ({ id, onChosen: (hear) => void clicks.push(hear), close() {} })));
        await new Promise((resolve) => setImmediate(resolve));
        return clicks;
      },
    };
  };
  const opened = (requestId?: string, key = A) =>
    expect.objectContaining({ taskKey: key, ...(requestId !== undefined && { requestId }) });

  it.each(["darwin", "win32"])(
    "#6466: a second click on one already chosen opens nothing, and the task's next question opens on its first (%s)",
    async (platform) => {
      const { shown, system } = anyOrder();
      const app = await host({ platform, system });
      app.notifications.update(state([task(A), task(B)]), false);
      app.notifications.update(state([askingFor(A, "q1"), task(B, { status: "failed" })]), true);
      for (const each of shown) each.events.shown();
      const [question, failure] = shown;
      question!.events.chosen();
      expect(app.notifications.take()).toEqual(opened("q1"));
      failure!.events.chosen();
      expect(app.notifications.take()).toEqual(opened(undefined, B));
      // Again while the question waits, once it is answered, and with the next one asked.
      const again = () => {
        for (const each of [question, failure]) each!.events.chosen();
        expect([app.chosen(), app.notifications.take()]).toEqual([2, null]);
      };
      again();
      app.notifications.update(state([ended(A), task(B)]), true);
      again();
      app.notifications.update(state([askingFor(A, "q2"), task(B)]), true);
      again();
      expect(shown).toHaveLength(3);
      shown[2]!.events.shown();
      shown[2]!.events.chosen();
      expect([app.chosen(), app.notifications.take()]).toEqual([3, opened("q2")]);
    },
  );

  it.each([
    ["darwin", "after"],
    ["darwin", "before"],
    ["win32", "after"],
    ["win32", "before"],
  ])(
    "#6466: a late click on one withdrawn opens nothing, and it still closes once (%s, withdrawn %s it is made)",
    async (platform, when) => {
      const { shown, system } = anyOrder();
      const app = await host({ platform, system });
      app.notifications.update(state([task(A)]), false);
      app.notifications.update(state([askingFor(A, "q1")]), true);
      const [first] = shown;
      if (when === "after") first!.events.shown();
      app.notifications.update(state([ended(A)]), true);
      first!.events.chosen();
      if (when === "before") {
        expect(first!.closes).toBe(0);
        first!.events.shown();
        first!.events.chosen();
      }
      expect(first!.closes).toBe(1);
      expect([app.chosen(), app.notifications.take()]).toEqual([0, null]);
      // The next question of the same task is one of its own.
      app.notifications.update(state([askingFor(A, "q2")]), true);
      first!.events.chosen();
      expect(app.chosen()).toBe(0);
      shown[1]!.events.shown();
      shown[1]!.events.chosen();
      expect([app.chosen(), app.notifications.take()]).toEqual([1, opened("q2")]);
    },
  );

  it.each(["darwin", "win32"])(
    "#6466: a click that comes after the system's own close opens its task, once (%s)",
    async (platform) => {
      const { shown, system } = anyOrder();
      const app = await host({ platform, system });
      app.notifications.update(state([task(A), task(B)]), false);
      app.notifications.update(state([askingFor(A, "q1"), task(B, { status: "failed" })]), true);
      for (const [at, { events }] of shown.entries()) {
        events.shown();
        events.closed();
        events.chosen();
        expect(app.notifications.take()).toEqual(at === 0 ? opened("q1") : opened(undefined, B));
        events.closed();
        events.chosen();
        expect([app.chosen(), app.notifications.take()]).toEqual([at + 1, null]);
      }
    },
  );

  it.each(["darwin", "win32"])(
    "#6466: a click after the system's own close opens nothing once its question was answered (%s)",
    async (platform) => {
      const { shown, system } = anyOrder();
      const app = await host({ platform, system });
      app.notifications.update(state([task(A)]), false);
      app.notifications.update(state([askingFor(A, "q1")]), true);
      shown[0]!.events.shown();
      shown[0]!.events.closed();
      app.notifications.update(state([ended(A)]), true);
      shown[0]!.events.chosen();
      expect([app.chosen(), app.notifications.take()]).toEqual([0, null]);
    },
  );

  it("#6466: one closed to make room opens nothing, and those kept still open", async () => {
    const { shown, system } = anyOrder();
    const app = await host({ system });
    const keys = Array.from({ length: MAX_NOTICES_SHOWN + 1 }, (_, i) => `agent:marlow:${i}`);
    app.notifications.update(state(keys.map((key) => task(key))), false);
    app.notifications.update(state(keys.map((key) => task(key, { status: "failed" }))), true);
    expect(shown.map((each) => each.closes)).toEqual([1, ...Array(MAX_NOTICES_SHOWN).fill(0)]);
    shown[0]!.events.chosen();
    expect(app.chosen()).toBe(0);
    shown[1]!.events.chosen();
    expect(app.notifications.take()).toEqual(opened(undefined, keys[1]));
  });

  it.each(["still up", "chosen", "closed by the system", "withdrawn"])(
    "#6466: one heard from both as shown and from Notification Center opens at most once (%s as it is found)",
    async (when) => {
      const { shown, system, found } = anyOrder();
      const app = await host({ system });
      app.notifications.update(state([task(A)]), false);
      app.notifications.update(state([askingFor(A, "q1")]), true);
      const [{ id, events }] = shown as [(typeof shown)[number]];
      events.shown();
      if (when === "chosen") events.chosen();
      if (when === "closed by the system") events.closed();
      if (when === "withdrawn") app.notifications.update(state([ended(A)]), true);
      const [click] = await found([id!]);
      click!();
      events.chosen();
      click!();
      expect(app.chosen()).toBe(when === "withdrawn" ? 0 : 1);
    },
  );

  it("#6466: one an earlier launch left opens on its first click alone, and not once a new one took its place", async () => {
    const earlier = async () => {
      const last = anyOrder();
      const app = await host({ system: last.system });
      app.notifications.update(state([task(A)]), false);
      app.notifications.update(state([askingFor(A, "q1")]), true);
      last.shown[0]!.events.shown();
      expect(app.notifications.stop()).toEqual([last.shown[0]!.id]);
      return last.shown[0]!.id!;
    };
    const id = await earlier();
    const next = anyOrder();
    const app = await host({ system: next.system });
    app.notifications.update(state([askingFor(A, "q1")]), false);
    const [click] = await next.found([id]);
    click!();
    expect(app.notifications.take()).toEqual(opened("q1"));
    click!();
    expect([app.chosen(), app.notifications.take()]).toEqual([1, null]);

    // Asked again, the question has a new notification, and the old one is over.
    const other = anyOrder();
    const again = await host({ system: other.system });
    again.notifications.update(state([askingFor(A, "q1")]), false);
    const [old] = await other.found([id]);
    again.notifications.update(state([task(A)]), true);
    again.notifications.update(state([askingFor(A, "q1")]), true);
    old!();
    expect(again.chosen()).toBe(0);
    other.shown[0]!.events.shown();
    other.shown[0]!.events.chosen();
    expect([again.chosen(), again.notifications.take()]).toEqual([1, opened("q1")]);

    // It opened the app, and its click is heard again from Notification Center.
    const third = anyOrder();
    const started = await host({ system: third.system, openedWith: id });
    started.notifications.update(state([askingFor(A, "q1")]), false);
    expect([started.chosen(), started.notifications.take()]).toEqual([1, opened("q1")]);
    const [twice] = await third.found([id]);
    twice!();
    expect([started.chosen(), started.notifications.take()]).toEqual([1, null]);
  });

  /** Each of these tasks asks, and its notification is withdrawn as it is answered; A still waits. */
  const withdrawOthers = (
    app: Awaited<ReturnType<typeof host>>,
    shown: ReturnType<typeof anyOrder>["shown"],
    count: number,
  ) => {
    const waits = [askingFor(A, "q1"), task(B)];
    for (let at = 0; at < count; at += 1) {
      const key = `agent:pip:other-${at}`;
      app.notifications.update(state([...waits, task(key)]), true);
      app.notifications.update(state([...waits, askingFor(key, `other-${at}`)]), true);
      shown.at(-1)!.events.shown();
      app.notifications.update(state([...waits, ended(key)]), true);
    }
  };

  it.each(
    [62, 63, MAX_REQUESTS_KEPT, 2 * MAX_REQUESTS_KEPT].flatMap((count) =>
      ["as shown", "from Notification Center"].map((first) => [count, first] as const),
    ),
  )(
    "#6597: after %i other notifications were withdrawn, the second click on one the system closed and gave back leaves the chat on screen (first clicked %s)",
    async (count, first) => {
      const { shown, system, found } = anyOrder();
      const app = await host({ system });
      app.notifications.update(state([task(A), task(B)]), false);
      app.notifications.update(state([askingFor(A, "q1"), task(B)]), true);
      const { id, events } = shown[0]!;
      events.shown();
      events.closed();
      const [restored] = await found([id!]);
      const clicks = [events.chosen, restored!];
      if (first === "from Notification Center") clicks.reverse();
      clicks[0]!();
      expect([app.chosen(), app.notifications.take()]).toEqual([1, opened("q1")]);
      // The person goes to B and writes there.
      app.notifications.showing("pip");
      withdrawOthers(app, shown, count);
      expect(shown.slice(1).map((each) => each.closes)).toEqual(Array(count).fill(1));
      for (const click of [...clicks].reverse()) click();
      expect([app.chosen(), app.notifications.take()]).toEqual([1, null]);
    },
  );

  it.each(["withdrawn", "closed by the system"])(
    "#6597: one clicked before many others were %s opens nothing as Notification Center gives it back after them",
    async (how) => {
      const { shown, system, found } = anyOrder();
      const app = await host({ system });
      const keys = Array.from({ length: 2 * MAX_REQUESTS_KEPT }, (_, at) => `agent:pip:${at}`);
      const others = (each: (key: string) => Task) =>
        state([askingFor(A, "q1"), ...keys.map((key) => each(key))]);
      app.notifications.update(state([task(A), ...keys.map((key) => task(key))]), false);
      app.notifications.update(others(task), true);
      const { id, events } = shown[0]!;
      events.shown();
      events.closed();
      events.chosen();
      expect([app.chosen(), app.notifications.take()]).toEqual([1, opened("q1")]);
      app.notifications.update(
        others((key) => askingFor(key, key)),
        true,
      );
      for (const each of shown.slice(1)) {
        each.events.shown();
        if (how === "closed by the system") each.events.closed();
      }
      if (how === "withdrawn") app.notifications.update(others(ended), true);
      const [restored] = await found([id!]);
      restored!();
      expect([app.chosen(), app.notifications.take()]).toEqual([1, null]);
    },
  );

  it.each(["as shown", "from Notification Center"])(
    "#6597: the first click on one the system closed and gave back still opens its question after many others were withdrawn (%s)",
    async (first) => {
      const { shown, system, found } = anyOrder();
      const app = await host({ system });
      app.notifications.update(state([task(A), task(B)]), false);
      app.notifications.update(state([askingFor(A, "q1"), task(B)]), true);
      const { id, events } = shown[0]!;
      events.shown();
      events.closed();
      const [restored] = await found([id!]);
      withdrawOthers(app, shown, 2 * MAX_REQUESTS_KEPT);
      (first === "as shown" ? events.chosen : restored!)();
      expect([app.chosen(), app.notifications.take()]).toEqual([1, opened("q1")]);
    },
  );

  // An engine before `openRequests` doesn't say which requests are open, as `askingFor` doesn't.
  const settledAs: [string, Task[]][] = [
    ["its chat ended", [ended(A)]],
    ["its run failed", [task(A, { status: "failed" })]],
    ["its chat was gone", []],
  ];
  it.each(
    ["darwin", "win32"].flatMap((platform) =>
      settledAs.map(([how, tasks]) => [platform, how, tasks] as const),
    ),
  )(
    "#6596: a click on a question's notification the system closed opens nothing once the question ended, also while the chat asks another (%s, %s)",
    async (platform, _how, settled) => {
      const { shown, system } = anyOrder();
      const app = await host({ platform, system });
      app.notifications.update(state([task(A), task(B)]), false);
      app.notifications.update(state([askingFor(A, "q1"), task(B)]), true);
      const [old] = shown;
      old!.events.shown();
      old!.events.closed();
      app.notifications.update(state([...settled, task(B)]), true);
      app.notifications.update(state([task(A), task(B)]), true);
      app.notifications.update(state([askingFor(A, "q2"), task(B)]), true);
      app.notifications.showing("pip");
      const next = shown.at(-1)!;
      expect(next).not.toBe(old);
      next.events.shown();
      old!.events.chosen();
      expect([app.chosen(), app.notifications.take()]).toEqual([0, null]);
      next.events.chosen();
      expect([app.chosen(), app.notifications.take()]).toEqual([1, opened("q2")]);
      for (const { events } of [old!, next]) events.chosen();
      expect([app.chosen(), app.notifications.take()]).toEqual([1, null]);
    },
  );

  // An engine before `asking` doesn't name its requests at all.
  const unnamed = task(A, { status: "waiting", waitingFor: "question" });

  it.each(settledAs)(
    "#6596: with an engine that gives a question no id, a click on its notification the system closed opens nothing once it ended, and the next question's opens once (%s)",
    async (_how, settled) => {
      const { shown, system } = anyOrder();
      const app = await host({ system });
      app.notifications.update(state([task(A), task(B)]), false);
      app.notifications.update(state([unnamed, task(B)]), true);
      const [old] = shown;
      old!.events.shown();
      old!.events.closed();
      app.notifications.update(state([...settled, task(B)]), true);
      app.notifications.update(state([task(A), task(B)]), true);
      app.notifications.update(state([unnamed, task(B)]), true);
      // The person writes in B.
      app.notifications.showing("pip");
      const next = shown.at(-1)!;
      expect(next).not.toBe(old);
      next.events.shown();
      old!.events.chosen();
      expect([app.chosen(), app.notifications.take()]).toEqual([0, null]);
      next.events.chosen();
      expect([app.chosen(), app.notifications.take()]).toEqual([1, opened()]);
      for (const { events } of [old!, next]) events.chosen();
      expect([app.chosen(), app.notifications.take()]).toEqual([1, null]);
    },
  );

  it("#6596: a question without an id still opens on its first click after the system closed it, while its chat works on or its engine isn't read", async () => {
    const { shown, system } = anyOrder();
    const app = await host({ system });
    app.notifications.update(state([task(A)]), false);
    app.notifications.update(state([unnamed]), true);
    shown[0]!.events.shown();
    shown[0]!.events.closed();
    app.notifications.update(state([task(A)]), true);
    app.notifications.update(state([ended(A)], "another engine"), true);
    app.notifications.update(state([unnamed]), true);
    shown[0]!.events.chosen();
    expect([app.chosen(), app.notifications.take()]).toEqual([1, opened()]);
  });

  it.each(["before", "after"])(
    "#6596: one the system closed and gave back %s its question ended opens nothing from either",
    async (when) => {
      const { shown, system, found } = anyOrder();
      const app = await host({ system });
      app.notifications.update(state([task(A)]), false);
      app.notifications.update(state([askingFor(A, "q1")]), true);
      const { id, events } = shown[0]!;
      events.shown();
      events.closed();
      const early = when === "before" ? await found([id!]) : [];
      app.notifications.update(state([ended(A)]), true);
      app.notifications.update(state([askingFor(A, "q2")]), true);
      const late = when === "after" ? await found([id!]) : [];
      for (const click of [events.chosen, ...early, ...late]) click();
      expect([app.chosen(), app.notifications.take()]).toEqual([0, null]);
    },
  );

  it("#6596: with more closed by the system than are followed, only the oldest opens nothing", async () => {
    const { shown, system, found } = anyOrder();
    const app = await host({ system });
    const keys = Array.from({ length: MAX_REQUESTS_KEPT + 1 }, (_, at) => `agent:pip:q${at}`);
    const idle = keys.map((key) => task(key));
    app.notifications.update(state([task(A), ...idle]), false);
    app.notifications.update(state([askingFor(A, "q1"), ...idle]), true);
    shown[0]!.events.shown();
    shown[0]!.events.closed();
    // Notification Center gives A's back, so the others don't count it out.
    const [restored] = await found([shown[0]!.id!]);
    for (const [at] of keys.entries()) {
      const asked = keys.map((key, i) => (i <= at ? askingFor(key, key) : task(key)));
      app.notifications.update(state([askingFor(A, "q1"), ...asked]), true);
      shown.at(-1)!.events.shown();
      shown.at(-1)!.events.closed();
    }
    shown[1]!.events.chosen();
    expect([app.chosen(), app.notifications.take()]).toEqual([0, null]);
    shown[2]!.events.chosen();
    expect(app.notifications.take()).toEqual(opened(keys[1], keys[1]));
    restored!();
    expect([app.chosen(), app.notifications.take()]).toEqual([2, opened("q1")]);
  });

  it("#6596: one the system closed still opens its question on the first click while the chat works on", async () => {
    const { shown, system } = anyOrder();
    const app = await host({ system });
    app.notifications.update(state([task(A)]), false);
    app.notifications.update(state([askingFor(A, "q1")]), true);
    shown[0]!.events.shown();
    shown[0]!.events.closed();
    app.notifications.update(state([task(A)]), true);
    app.notifications.update(state([askingFor(A, "q1")]), true);
    shown[0]!.events.chosen();
    expect([app.chosen(), app.notifications.take()]).toEqual([1, opened("q1")]);
  });

  it("#6466: one about the app itself is chosen once, also after the system's own close", async () => {
    const chosen = vi.fn();
    const { shown, system } = anyOrder();
    const app = await host({ system });
    app.notifications.showOwn("Two things wait", chosen);
    const [{ events }] = shown as [(typeof shown)[number]];
    events.shown();
    events.closed();
    events.chosen();
    events.chosen();
    expect(chosen).toHaveBeenCalledTimes(1);
  });
});

it("#7319: after a move to another Mac a bot and a chat that were off stay off, and the first Mac's own are never taken for them", async () => {
  const home = (engine: string) => pairingId({ kind: "local", device: engine });
  // The page finds what it kept for this computer's bots by the same id.
  expect(localHomeOf("first")).toBe(home("first"));
  const settings = (engine: string) =>
    JSON.stringify({
      off: [`${home(engine)}:wren`],
      tasks: [{ gateway: engine, key: "t1", session: "s1", on: false }],
    });
  let text: string | null = settings("first-engine");
  let isOnce = false;
  const once = { added: () => isOnce, mark: () => (isOnce = true) };
  const ids = [
    ["first-engine", "copied-engine"],
    [home("first-engine"), home("copied-engine")],
  ] as const;
  const file = notificationsOfCopy(
    { read: async () => text, write: async (next) => void (text = next) },
    once,
    ids,
  );
  expect(await file.read()).toBe(settings("copied-engine"));
  expect(text).toBe(settings("copied-engine"));
  text = settings("first-engine");
  expect(await file.read()).toBe(settings("first-engine"));
  // Not written, as on a full disk: they count for this start all the same, and are moved again.
  isOnce = false;
  const full = notificationsOfCopy(
    { read: async () => text, write: () => Promise.reject(new Error("ENOSPC")) },
    once,
    ids,
  );
  expect([await full.read(), isOnce]).toEqual([settings("copied-engine"), false]);
});

it("#7319 #7391: after a move to another Mac a new bot isn't silenced by an old switch for one of its name", async () => {
  const [first, home] = ["a".repeat(32), "b".repeat(32)];
  const day = 24 * 60 * 60_000;
  let text = fileOf([first + ":marlow", first + ":pip"]);
  let savedAt = CLOCK;
  let isOnce = false;
  const file = notificationsOfCopy(
    {
      read: async (modified) => {
        modified?.(savedAt);
        return text;
      },
      write: async (next) => {
        text = next;
        savedAt = CLOCK + 10 * day;
      },
    },
    { added: () => isOnce, mark: () => (isOnce = true) },
    [[first, home]],
  );
  const read = state([]);
  // Marlow was deleted after the switches were saved, and made again before the move.
  const made: Record<string, number> = { marlow: CLOCK + 2 * day, pip: CLOCK - day };
  const listed = {
    ...read,
    botHomeId: home,
    bots: read.bots.map((bot) => ({ ...bot, createdAt: made[bot.id]! })),
  };
  const client = { state: listed, handlingEvent: () => false };
  const homes = { homeClients: () => new Map([[home, client]]), useBotHome: () => true };
  // The second start reads what the move wrote, as when the first ended before the bots came.
  for (const start of ["first", "second"]) {
    const app = await host({ homes, read: file.read });
    app.notifications.update(listed, false);
    expect(app.notifications.offIn(home), start).toEqual([{ id: "pip", until: null }]);
  }
});
