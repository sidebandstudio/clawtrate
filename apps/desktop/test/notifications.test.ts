// The desktop host's notifications with a stand-in for the system's: no real notification is
// ever shown by a test.

import { lstat, mkdir, readFile, readlink, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  MAX_NOTICES_SHOWN,
  MAX_NOTIFICATION_FILE_BYTES,
  MAX_NOTIFICATION_READ_MS,
  MAX_NOTIFICATIONS_OFF,
  MAX_NOTIFY_BOT_ID_CHARS,
  MAX_NOTIFY_GATEWAY_ID_CHARS,
  MAX_NOTIFY_TASK_ID_CHARS,
  MAX_TASK_NOTIFY_CHOICES,
  QUIET_HOURS_DEFAULT,
  MAX_LISTED_TASKS,
  type NoticeState,
  type NotificationsSnapshot,
  type Task,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  followEngine,
  NO_SYSTEM_NOTIFICATIONS,
  notificationFileAt,
  notificationFileText,
  parseNotifyId,
  readNotificationFile,
  readOff,
  TASK_CHOICES_FULL,
  type NotificationSettings,
  serveNotifications,
  startNotifications,
  systemNotifierFor,
  type SystemNotifier,
} from "../src/main/notifications.ts";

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

/**
 * A state as a read of the task list leaves it: discovery's status, whether the read was partial,
 * and the list's filters (by default none: the gateway's whole set).
 */
const reading = (
  tasks: Task[],
  status: "loading" | "ready" | "error",
  partial = false,
  shown: { showChannelChats?: boolean; showOtherToolSessions?: boolean } = {},
) => {
  const base = state(tasks);
  return {
    ...base,
    showChannelChats: true,
    showOtherToolSessions: true,
    ...shown,
    discovery: { ...base.discovery, status, partial },
  } as NoticeState;
};

/** Marlow's task `a` on the gateway, as the page names it for its own setting. */
const TARGET_A = { gatewayId: GATEWAY, taskKey: "agent:marlow:a", sessionId: "s-agent:marlow:a" };

const asking = (key: string) => task(key, { status: "waiting", waitingFor: "approval" });

/** Noon on this device's own clock, in its own time zone: no quiet hours are in force. */
const CLOCK = new Date(2026, 10, 30, 12, 0).getTime();
/** A time on this device's clock, on the 30th or a later day. */
const at = (hour: number, minute = 0, day = 30) => new Date(2026, 10, day, hour, minute).getTime();

type Timer = { run: () => void; ms: number; cleared: boolean };

/** The file's text for `off` and whatever else it keeps, as the host writes it. */
const fileOf = (off: string[], rest: Partial<NotificationSettings> = {}) =>
  notificationFileText({ off, quiet: QUIET_HOURS_DEFAULT, tasks: [], ...rest });

type Shown = {
  text: { title: string; body: string };
  events: Parameters<SystemNotifier["show"]>[1];
  closed: boolean;
};

async function host(
  options: {
    file?: string | null;
    write?: (text: string) => Promise<void>;
    focused?: boolean;
    answer?: "shown" | "failed" | null;
    /** This device's clock at start, in milliseconds; `clock.at` moves it. */
    at?: number;
  } = {},
) {
  const clock = { at: options.at ?? CLOCK };
  const timers: Timer[] = [];
  const shown: Shown[] = [];
  const changes: NotificationsSnapshot[] = [];
  const written: string[] = [];
  let chosen = 0;
  // The engine's state as it is now: the last one the host was given.
  let now = state([]);
  const notifications = startNotifications({
    system: {
      show(text, events) {
        const entry: Shown = { text, events, closed: false };
        shown.push(entry);
        if (options.answer === "shown") events.shown();
        if (options.answer === "failed") events.failed();
        return { close: () => (entry.closed = true) };
      },
    },
    file: {
      read: async () => options.file ?? null,
      write:
        options.write ??
        (async (text) => {
          written.push(text);
        }),
    },
    platform: "darwin",
    focused: () => options.focused ?? false,
    current: () => now,
    now: () => clock.at,
    setTimer: (run, ms) => {
      const timer = { run, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => ((timer as Timer).cleared = true),
    changed: (snapshot) => changes.push(snapshot),
    chosen: () => (chosen += 1),
  });
  const update = notifications.update;
  notifications.update = (next, live) => {
    now = next;
    update(next, live);
  };
  await notifications.ready;
  return {
    notifications,
    shown,
    changes,
    written,
    chosen: () => chosen,
    engineNow: (next: NoticeState) => (now = next),
    clock,
    /** The timers set and not cleared: quiet hours' end is the one there can be. */
    armed: () => timers.filter((each) => !each.cleared),
    /** Quiet hours' end goes off now, the clock at `at`. */
    fire(at: number) {
      clock.at = at;
      const [timer, ...rest] = timers.filter((each) => !each.cleared);
      expect(rest).toEqual([]);
      timer!.cleared = true;
      timer!.run();
    },
  };
}

describe("the desktop host's notifications", () => {
  it("F-204 shows the event through the system, under the bot's name", async () => {
    const { notifications, shown } = await host();
    notifications.update(state([task("agent:marlow:a")]), true);
    notifications.update(state([asking("agent:marlow:a")]), true);
    expect(shown.map((each) => each.text)).toEqual([
      { title: "Marlow", body: "Tidy the notes\nNeeds your approval." },
    ]);
  });

  it("F-204 the window's focus and the bot it shows silence that bot alone", async () => {
    const { notifications, shown } = await host({ focused: true });
    notifications.showing("marlow");
    notifications.update(state([task("agent:marlow:a"), task("agent:pip:b")]), true);
    notifications.update(state([asking("agent:marlow:a"), asking("agent:pip:b")]), true);
    expect(shown.map((each) => each.text.title)).toEqual(["Pip"]);
  });

  it("F-204 the window saying no bot is on screen lets that bot notify again", async () => {
    const { notifications, shown } = await host({ focused: true });
    notifications.showing("marlow");
    notifications.showing(null);
    notifications.update(state([task("agent:marlow:a")]), true);
    notifications.update(state([asking("agent:marlow:a")]), true);
    expect(shown).toHaveLength(1);
  });

  it("F-202 nothing is compared until the switches are read: a bot switched off stays off from the start", async () => {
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

  it("F-202 a damaged or oversized file switches nothing off, and refuses what isn't a bot id", async () => {
    expect(readOff("{not json")).toEqual([]);
    expect(readOff(JSON.stringify({ off: "pip" }))).toEqual([]);
    expect(
      readOff(JSON.stringify({ off: ["pip", "pip", 7, "", "x".repeat(300), "a/b", "é"] })),
    ).toEqual(["pip"]);
    const many = Array.from({ length: MAX_NOTIFICATIONS_OFF + 5 }, (_, at) => `bot-${at}`);
    expect(readOff(JSON.stringify({ off: many }))).toHaveLength(MAX_NOTIFICATIONS_OFF);
    expect(readOff(`{"off":["pip"]}${" ".repeat(MAX_NOTIFICATION_FILE_BYTES)}`)).toEqual([]);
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
    expect(await file.read()).toBeNull();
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
      "Too many bots have notifications off on this device.",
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

  it("F-202 F-203 F-367 each of the six channels answers only the app's own page; anything else gets nothing", async () => {
    const run = await host({ focused: true });
    const handlers = new Map<string, (caller: string, ...args: unknown[]) => unknown>();
    serveNotifications(run.notifications, (caller: string) => caller === "app", {
      handle: (channel, answer) => void handlers.set(channel, answer),
      on: (channel, listen) => void handlers.set(channel, listen),
    });
    const call = (channel: string, caller: string, ...args: unknown[]) =>
      handlers.get(`clawtrate:notifications:${channel}`)!(caller, ...args);
    expect([...handlers.keys()].sort()).toEqual([
      "clawtrate:notifications:get",
      "clawtrate:notifications:quiet",
      "clawtrate:notifications:set",
      "clawtrate:notifications:showing",
      "clawtrate:notifications:take",
      "clawtrate:notifications:task",
    ]);
    // Another page: nothing read, nothing switched, nothing silenced, nothing taken.
    expect(call("get", "other")).toBeNull();
    expect(call("set", "other", "pip", false)).toBeNull();
    expect(call("quiet", "other", { ...QUIET_HOURS_DEFAULT, on: true })).toBeNull();
    expect(call("task", "other", TARGET_A, "off")).toBeNull();
    call("showing", "other", "marlow");
    run.notifications.update(state([task("agent:marlow:a")]), true);
    run.notifications.update(state([asking("agent:marlow:a")]), true);
    expect(run.written).toEqual([]);
    expect(run.shown).toHaveLength(1);
    run.shown[0]!.events.chosen();
    expect(call("take", "other")).toBeNull();
    // The app's own page.
    expect(((await call("get", "app")) as NotificationsSnapshot).off).toEqual([]);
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
    call("showing", "app", "marlow");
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

  it("F-202 the saved switches are read only from an ordinary file: a link or a folder is as none", async () => {
    const dir = tempDir("clawtrate-notify-");
    const path = join(dir, "notifications.json");
    const elsewhere = join(dir, "elsewhere.json");
    await writeFile(elsewhere, '{"off":["pip"]}');
    await symlink(elsewhere, path);
    expect(await notificationFileAt(path).read()).toBeNull();
    const folder = join(dir, "folder.json");
    await mkdir(folder);
    expect(await notificationFileAt(folder).read()).toBeNull();
    await writeFile(join(dir, "plain.json"), '{"off":["pip"]}');
    expect(await notificationFileAt(join(dir, "plain.json")).read()).toBe('{"off":["pip"]}');
  });

  it("F-202 a read of the switches that doesn't end within MAX_NOTIFICATION_READ_MS leaves every bot on, and reads of them still answer", async () => {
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
    expect((await read).off).toEqual([]);
    expect((await notifications.get()).off).toEqual([]);
    // A press waits for the read itself: it never writes over switches it hasn't read.
    await Promise.resolve();
    expect(pressed).toBe(false);
    expect(writes).toEqual([]);
    now = state([task("agent:marlow:a")]);
    notifications.update(now, true);
    now = state([asking("agent:marlow:a")]);
    notifications.update(now, true);
    expect(shown).toEqual(["Marlow"]);
  });

  it("F-204 a state that comes while the switches load is the one the first after them is compared with", async () => {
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
    // Nothing from before the load notifies.
    expect(shown).toEqual([]);
    // The first state after it is judged against the one that came meanwhile: Pip's approval
    // was already there, Marlow's is new.
    notifications.update(state([asking("agent:marlow:a"), asking("agent:pip:b")]), true);
    expect(shown).toEqual(["Tidy the notes\nNeeds your approval."]);
  });

  it("F-202 a press after the deadline waits for the read, however late, and never replaces switches it hasn't read", async () => {
    for (const ending of ["read", "failed"] as const) {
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
        fail(new Error("unreadable"));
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

describe("quiet hours on the desktop host (docs/design/notifications.md, section 7)", () => {
  const NIGHT = { on: true, from: { hour: 22, minute: 0 }, to: { hour: 8, minute: 0 } };
  const night = fileOf([], { quiet: NIGHT });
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
    expect(run.written).toEqual([night]);
    expect(after.quiet).toEqual(NIGHT);
    expect(run.changes.at(-1)?.quiet).toEqual(NIGHT);
    // Nothing but switches, times and ids.
    expect(JSON.parse(run.written[0]!)).toEqual({ off: [], quiet: NIGHT, tasks: [] });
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

  it("F-368 while they are in force no notification is shown, across midnight; after their end, as ever", async () => {
    const run = await host({ file: night, at: at(21, 59) });
    run.notifications.update(state(tasks()), true);
    run.clock.at = at(22);
    run.notifications.update(state(asked()), true);
    run.clock.at = at(0, 30, 31);
    run.notifications.update(state(answered()), true);
    run.clock.at = at(7, 59, 31);
    run.notifications.update(state(tasks()), true);
    expect(run.shown).toEqual([]);
  });

  it("F-368 at their exact end, what still waits is said and nothing else: an answered task and a run that ended say nothing", async () => {
    const run = await host({ file: night, at: at(23) });
    // The one timer, for the end's minute by the wall clock.
    expect(run.armed().map((each) => each.ms)).toEqual([at(8, 0, 31) - at(23)]);
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    run.notifications.update(state(answered()), true);
    run.engineNow(state(answered()));
    run.fire(at(8, 0, 31));
    expect(run.shown.map((each) => each.text)).toEqual([
      { title: "Marlow", body: "Tidy the notes\nNeeds your approval." },
    ]);
    // Set again for the next night's end.
    expect(run.armed().map((each) => each.ms)).toEqual([at(8, 0, 32) - at(8, 0, 31)]);
  });

  it("F-368 their end found by an event: the clock moved past it, and the event itself isn't said twice", async () => {
    const run = await host({ file: night, at: at(7, 59, 31) });
    run.notifications.update(state(tasks()), true);
    run.clock.at = at(8, 0, 31);
    run.notifications.update(state(asked()), true);
    expect(run.shown.map((each) => each.text.title).sort()).toEqual(["Marlow", "Pip"]);
    // The timer is set again for the next end: going off then says nothing twice.
    expect(run.armed().map((each) => each.ms)).toEqual([at(8, 0, 32) - at(8, 0, 31)]);
  });

  it("F-368 a clock set back: the timer goes off with the clock still in them, says nothing, and is set again", async () => {
    const run = await host({ file: night, at: at(23) });
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    run.engineNow(state(asked()));
    run.fire(at(6, 0, 31));
    expect(run.shown).toEqual([]);
    expect(run.armed().map((each) => each.ms)).toEqual([at(8, 0, 31) - at(6, 0, 31)]);
    run.fire(at(8, 0, 31));
    expect(run.shown).toHaveLength(2);
  });

  it("F-368 the device waking after their end says what still waits; waking during them says nothing", async () => {
    const run = await host({ file: night, at: at(23) });
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    run.engineNow(state(asked()));
    run.clock.at = at(3, 0, 31);
    run.notifications.wake();
    expect(run.shown).toEqual([]);
    expect(run.armed()).toHaveLength(1);
    run.clock.at = at(9, 0, 31);
    run.notifications.wake();
    expect(run.shown).toHaveLength(2);
    expect(run.armed()).toHaveLength(1);
  });

  it("F-368 changed while in force: turned off, they end then; an end moved later keeps them, with the timer set again", async () => {
    const run = await host({ file: night, at: at(23) });
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    run.engineNow(state(asked()));
    await run.notifications.setQuiet({ ...NIGHT, to: { hour: 9, minute: 30 } });
    expect(run.shown).toEqual([]);
    expect(run.armed().map((each) => each.ms)).toEqual([at(9, 30, 31) - at(23)]);
    await run.notifications.setQuiet({ ...NIGHT, on: false });
    expect(run.shown).toHaveLength(2);
    expect(run.armed()).toEqual([]);
  });

  it("F-368 changed while in force to a start equal to the end: none, and they end then", async () => {
    const run = await host({ file: night, at: at(1) });
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    run.engineNow(state(asked()));
    await run.notifications.setQuiet({ ...NIGHT, to: { hour: 22, minute: 0 } });
    expect(run.shown).toHaveLength(2);
    expect(run.armed()).toEqual([]);
  });

  it("F-368 their end is found though no state came since their start, and a change made then ends them too", async () => {
    for (const ending of ["timer", "change"] as const) {
      const run = await host({ file: night, at: at(21) });
      run.notifications.update(state(tasks()), true);
      // Asked before they began, and still waiting; nothing comes all night.
      run.notifications.update(state(asked()), true);
      expect(run.shown).toHaveLength(2);
      if (ending === "timer") run.fire(at(8, 0, 31));
      else {
        run.clock.at = at(2);
        await run.notifications.setQuiet({ ...NIGHT, on: false });
      }
      expect(run.shown).toHaveLength(4);
    }
  });

  it("F-368 they begin at the start's exact minute, with no timer of their own", async () => {
    const run = await host({ file: night, at: at(21, 59) });
    run.notifications.update(state(tasks()), true);
    run.clock.at = at(22);
    run.notifications.update(state(asked()), true);
    expect(run.shown).toEqual([]);
    expect(run.armed()).toHaveLength(1);
  });

  it("F-368 after their end every rule still holds: the bot's switch, the focus rule", async () => {
    const run = await host({ file: fileOf(["pip"], { quiet: NIGHT }), at: at(23), focused: true });
    run.notifications.showing("marlow");
    run.notifications.update(state(tasks()), true);
    run.notifications.update(state(asked()), true);
    run.engineNow(state(asked()));
    run.fire(at(8, 0, 31));
    expect(run.shown).toEqual([]);
  });

  it("F-203 an older file with only the bots' switches is quiet hours off and no task's own setting", () => {
    expect(readNotificationFile(JSON.stringify({ off: ["pip"] }))).toEqual({
      off: ["pip"],
      quiet: QUIET_HOURS_DEFAULT,
      tasks: [],
    });
  });

  it("F-203 F-367 the file is read field by field: what is unknown, of the wrong kind or out of range is as its default, never the whole file", () => {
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
      off: ["pip"],
      quiet: { on: true, from: { hour: 22, minute: 0 }, to: { hour: 7, minute: 30 } },
      tasks: [{ gatewayId: GATEWAY, taskKey: "agent:marlow:a", sessionId: "s-1", on: false }],
    });
    expect(readNotificationFile(JSON.stringify({ off: ["pip"], quiet: "on", tasks: {} }))).toEqual({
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
    const run = await host({ file: fileOf([], { quiet: NIGHT, tasks: own }) });
    await run.notifications.setBot("pip", false);
    expect(run.written).toEqual([fileOf(["pip"], { quiet: NIGHT, tasks: own })]);
  });

  it("F-203 F-367 the most the file can hold, at every bound at once, fits MAX_NOTIFICATION_FILE_BYTES", () => {
    const longest = (n: number, size: number) => `${n}`.padStart(size, "~");
    const most = notificationFileText({
      off: Array.from({ length: MAX_NOTIFICATIONS_OFF }, (_, n) =>
        longest(n, MAX_NOTIFY_BOT_ID_CHARS),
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

  it("F-367 a whole task list read on the gateway drops the choices of tasks it no longer lists, and keeps another gateway's", async () => {
    const elsewhere = { ...TARGET_A, gatewayId: "d".repeat(64), on: true };
    const gone = { ...TARGET_A, taskKey: "agent:marlow:gone", sessionId: "s-gone", on: true };
    const kept = { ...TARGET_A, on: false };
    const run = await host({ file: fileOf([], { tasks: [kept, gone, elsewhere] }) });
    run.notifications.update(reading([task("agent:marlow:a")], "loading"), false);
    run.notifications.update(reading([task("agent:marlow:a")], "ready"), false);
    await run.notifications.get();
    await Promise.resolve();
    expect((await run.notifications.setBot("pip", false)).tasks).toEqual([kept, elsewhere]);
    expect(run.written[0]).toBe(fileOf([], { tasks: [kept, elsewhere] }));
  });

  it("F-367 never on a partial or failed read", async () => {
    const gone = { ...TARGET_A, taskKey: "agent:marlow:gone", sessionId: "s-gone", on: true };
    const run = await host({ file: fileOf([], { tasks: [gone] }) });
    run.notifications.update(reading([task("agent:marlow:a")], "loading"), false);
    run.notifications.update(reading([task("agent:marlow:a")], "ready", true), false);
    run.notifications.update(reading([task("agent:marlow:a")], "loading"), false);
    run.notifications.update(reading([task("agent:marlow:a")], "error"), false);
    expect((await run.notifications.setBot("pip", false)).tasks).toEqual([gone]);
    expect(run.written).toEqual([fileOf(["pip"], { tasks: [gone] })]);
  });
});

describe("a task's own setting is dropped only on proof the gateway no longer has the task", () => {
  const gone = { ...TARGET_A, taskKey: "agent:marlow:gone", sessionId: "s-gone", on: true };

  it("F-367 a task hidden by either filter keeps its setting across a whole read", async () => {
    for (const shown of [{ showChannelChats: false }, { showOtherToolSessions: false }]) {
      const run = await host({ file: fileOf([], { tasks: [gone] }) });
      run.notifications.update(reading([task("agent:marlow:a")], "loading", false, shown), false);
      run.notifications.update(reading([task("agent:marlow:a")], "ready", false, shown), false);
      expect((await run.notifications.setBot("pip", false)).tasks).toEqual([gone]);
      expect(run.written).toEqual([fileOf(["pip"], { tasks: [gone] })]);
    }
  });

  it("F-367 a task past the list's cap keeps its setting across a whole read", async () => {
    const full = Array.from({ length: MAX_LISTED_TASKS }, (_, n) => task(`agent:marlow:${n}`));
    const run = await host({ file: fileOf([], { tasks: [gone] }) });
    run.notifications.update(reading(full, "loading"), false);
    run.notifications.update(reading(full, "ready"), false);
    expect((await run.notifications.setBot("pip", false)).tasks).toEqual([gone]);
  });

  it("F-367 a task the gateway no longer lists loses it", async () => {
    const run = await host({ file: fileOf([], { tasks: [gone] }) });
    run.notifications.update(reading([task("agent:marlow:a")], "loading"), false);
    run.notifications.update(reading([task("agent:marlow:a")], "ready"), false);
    expect((await run.notifications.setBot("pip", false)).tasks).toEqual([]);
  });

  it("F-367 a choice just saved is never dropped by a list read from before its task was made", async () => {
    const made = {
      gatewayId: GATEWAY,
      taskKey: "agent:marlow:new",
      sessionId: "s-agent:marlow:new",
    };
    const run = await host();
    // The read begins; the task is made meanwhile, by an event, and its choice is saved.
    run.notifications.update(reading([task("agent:marlow:a")], "loading"), false);
    run.notifications.update(
      reading([task("agent:marlow:a"), task("agent:marlow:new")], "loading"),
      true,
    );
    await run.notifications.setTask(made, "off");
    // The list read from before the task was made ends without it.
    run.notifications.update(reading([task("agent:marlow:a")], "ready"), false);
    expect((await run.notifications.setBot("pip", false)).tasks).toEqual([{ ...made, on: false }]);
    // A later whole read that still doesn't list it is proof: it goes then.
    run.notifications.update(reading([task("agent:marlow:a")], "loading"), false);
    run.notifications.update(reading([task("agent:marlow:a")], "ready"), false);
    expect((await run.notifications.setBot("pip", true)).tasks).toEqual([]);
  });
});

describe("an end of quiet hours is handled once, whatever the device did meanwhile", () => {
  const NIGHT = { on: true, from: { hour: 22, minute: 0 }, to: { hour: 8, minute: 0 } };
  const night = fileOf([], { quiet: NIGHT });
  const waiting = () => state([asking("agent:marlow:a"), task("agent:pip:b")]);

  /** A host whose engine shows Marlow's `a` waiting, from `at`, with no state since. */
  async function asleep(at: number) {
    const run = await host({ file: night, at });
    run.engineNow(waiting());
    return run;
  }

  it("F-368 asleep from before the start until after the end, with no state between: said once on waking", async () => {
    const run = await asleep(at(21));
    run.clock.at = at(9, 0, 31);
    run.notifications.wake();
    expect(run.shown.map((each) => each.text.title)).toEqual(["Marlow"]);
    // The timer, late by its own count, says nothing again; nor does the next state.
    run.fire(at(9, 5, 31));
    run.notifications.update(waiting(), false);
    expect(run.shown).toHaveLength(1);
  });

  it("F-368 asleep from inside the hours until after the end: said once on waking", async () => {
    const run = await asleep(at(23));
    run.clock.at = at(9, 0, 31);
    run.notifications.wake();
    run.notifications.wake();
    expect(run.shown).toHaveLength(1);
  });

  it("F-368 awake through the end: said once, by the timer, and not again by a wake or a state", async () => {
    const run = await asleep(at(21));
    run.fire(at(8, 0, 31));
    run.clock.at = at(8, 30, 31);
    run.notifications.wake();
    run.notifications.update(waiting(), true);
    expect(run.shown).toHaveLength(1);
  });

  it("F-368 a wake before the end says nothing, and the end is still said when it comes", async () => {
    const run = await asleep(at(21));
    run.clock.at = at(3, 0, 31);
    run.notifications.wake();
    expect(run.shown).toEqual([]);
    run.fire(at(8, 0, 31));
    expect(run.shown).toHaveLength(1);
  });

  it("F-368 a bot's switch saved after the end passed, before it was handled, doesn't lose it", async () => {
    const run = await asleep(at(21));
    run.clock.at = at(9, 0, 31);
    await run.notifications.setBot("pip", false);
    expect(run.shown.map((each) => each.text.title)).toEqual(["Marlow"]);
    run.notifications.wake();
    expect(run.shown).toHaveLength(1);
  });

  it("F-368 woken with the engine not connected: said at the first whole list read after it, once", async () => {
    const run = await asleep(at(21));
    const away = { ...waiting(), connection: { ...waiting().connection, status: "disconnected" } };
    run.engineNow(away as NoticeState);
    run.clock.at = at(9, 0, 31);
    run.notifications.wake();
    expect(run.shown).toEqual([]);
    run.notifications.update(away as NoticeState, false);
    const back = [asking("agent:marlow:a"), task("agent:pip:b")];
    run.notifications.update(reading(back, "loading"), false);
    expect(run.shown).toEqual([]);
    run.notifications.update(reading(back, "ready"), false);
    expect(run.shown.map((each) => each.text.title)).toEqual(["Marlow"]);
    run.notifications.update(reading(back, "loading"), false);
    run.notifications.update(reading(back, "ready"), false);
    expect(run.shown).toHaveLength(1);
  });
});
