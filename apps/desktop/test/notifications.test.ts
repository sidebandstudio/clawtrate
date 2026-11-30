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
  readOff,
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

const asking = (key: string) => task(key, { status: "waiting", waitingFor: "approval" });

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
  } = {},
) {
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
    setTimer: () => null,
    clearTimer: () => {},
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
    });
  });

  it("F-202 a switch turned off is kept in the file first, then silences that bot", async () => {
    const { notifications, shown, written, changes } = await host();
    const after = await notifications.setBot("pip", false);
    expect(written).toEqual([JSON.stringify({ off: ["pip"] })]);
    expect(after.off).toEqual(["pip"]);
    expect(changes.at(-1)?.off).toEqual(["pip"]);
    notifications.update(state([task("agent:marlow:a"), task("agent:pip:b")]), true);
    notifications.update(state([asking("agent:marlow:a"), asking("agent:pip:b")]), true);
    expect(shown.map((each) => each.text.title)).toEqual(["Marlow"]);
    expect((await notifications.setBot("pip", true)).off).toEqual([]);
    expect(written.at(-1)).toBe(JSON.stringify({ off: [] }));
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
    expect(writes).toEqual([JSON.stringify({ off: ["marlow"] })]);
    finish();
    await first;
    expect((await second).off).toEqual(["marlow", "pip"]);
    expect(writes.at(-1)).toBe(JSON.stringify({ off: ["marlow", "pip"] }));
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
    expect(readOff(`{"off":["pip"]}${" ".repeat(20_000)}`)).toEqual([]);
    const { notifications } = await host();
    await expect(notifications.setBot("", false)).rejects.toThrow();
    await expect(notifications.setBot("pip", "no")).rejects.toThrow();
  });

  it("F-204 the system's answer is unknown until a notification is shown, then on", async () => {
    const { notifications, changes } = await host({ answer: "shown" });
    expect((await notifications.get()).system).toBe("unknown");
    notifications.update(state([task("agent:marlow:a")]), true);
    notifications.update(state([asking("agent:marlow:a")]), true);
    expect(await notifications.get()).toEqual({ off: [], system: "on", platform: "darwin" });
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
    expect(writes).toEqual([JSON.stringify({ off: ["marlow", "pip"] })]);
  });

  it("F-202 each of the four channels answers only the app's own page; anything else gets nothing", async () => {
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
      "clawtrate:notifications:set",
      "clawtrate:notifications:showing",
      "clawtrate:notifications:take",
    ]);
    // Another page: nothing read, nothing switched, nothing silenced, nothing taken.
    expect(call("get", "other")).toBeNull();
    expect(call("set", "other", "pip", false)).toBeNull();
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
        expect(writes).toEqual([JSON.stringify({ off: ["marlow", "pip"] })]);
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
