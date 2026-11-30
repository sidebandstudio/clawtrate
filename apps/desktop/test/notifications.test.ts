// The desktop host's notifications with a stand-in for the system's: no real notification is
// ever shown by a test.

import {
  MAX_NOTICES_SHOWN,
  MAX_NOTIFICATIONS_OFF,
  type NoticeState,
  type NotificationsSnapshot,
  type Task,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  NO_SYSTEM_NOTIFICATIONS,
  notificationFileAt,
  readOff,
  startNotifications,
  systemNotifierFor,
  type SystemNotifier,
} from "../src/main/notifications.ts";

const GATEWAY = "c".repeat(64);

function task(key: string, init: Partial<Task> = {}): Task {
  return {
    key,
    botId: key.split(":")[1]!,
    sessionId: null,
    title: "Tidy the notes",
    preview: null,
    updatedAt: 1,
    status: "running",
    unread: false,
    ...init,
  };
}

function state(tasks: Task[]): NoticeState {
  const tasksByBot: Record<string, Task[]> = {};
  for (const each of tasks) (tasksByBot[each.botId] ??= []).push(each);
  return {
    connection: { status: "connected", gatewayId: GATEWAY },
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
    setTimer: () => null,
    clearTimer: () => {},
    changed: (snapshot) => changes.push(snapshot),
    chosen: () => (chosen += 1),
  });
  await notifications.ready;
  return { notifications, shown, changes, written, chosen: () => chosen };
}

describe("the desktop host's notifications", () => {
  it("F-204 shows the event through the system, under the bot's name", async () => {
    const { notifications, shown } = await host();
    notifications.update(state([task("agent:marlow:a")]));
    notifications.update(state([asking("agent:marlow:a")]));
    expect(shown.map((each) => each.text)).toEqual([
      { title: "Marlow", body: "Tidy the notes\nNeeds your approval." },
    ]);
  });

  it("F-204 the window's focus and the bot it shows silence that bot alone", async () => {
    const { notifications, shown } = await host({ focused: true });
    notifications.showing("marlow");
    notifications.update(state([task("agent:marlow:a"), task("agent:pip:b")]));
    notifications.update(state([asking("agent:marlow:a"), asking("agent:pip:b")]));
    expect(shown.map((each) => each.text.title)).toEqual(["Pip"]);
  });

  it("F-204 the window saying no bot is on screen lets that bot notify again", async () => {
    const { notifications, shown } = await host({ focused: true });
    notifications.showing("marlow");
    notifications.showing(null);
    notifications.update(state([task("agent:marlow:a")]));
    notifications.update(state([asking("agent:marlow:a")]));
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
      setTimer: () => null,
      clearTimer: () => {},
      changed: () => {},
      chosen: () => {},
    });
    notifications.update(state([task("agent:marlow:a")]));
    notifications.update(state([asking("agent:marlow:a")]));
    answer(JSON.stringify({ off: ["marlow"] }));
    await notifications.ready;
    notifications.update(state([task("agent:marlow:b")]));
    notifications.update(state([asking("agent:marlow:b")]));
    expect(shown).toEqual([]);
    expect(notifications.get()).toEqual({ off: ["marlow"], system: "unknown", platform: "win32" });
  });

  it("F-202 a switch turned off is kept in the file first, then silences that bot", async () => {
    const { notifications, shown, written, changes } = await host();
    const after = await notifications.setBot("pip", false);
    expect(written).toEqual([JSON.stringify({ off: ["pip"] })]);
    expect(after.off).toEqual(["pip"]);
    expect(changes.at(-1)?.off).toEqual(["pip"]);
    notifications.update(state([task("agent:marlow:a"), task("agent:pip:b")]));
    notifications.update(state([asking("agent:marlow:a"), asking("agent:pip:b")]));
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
    expect(notifications.get().off).toEqual([]);
    expect(changes).toEqual([]);
  });

  it("F-202 the switches are read back from this device at start, before anything is compared", async () => {
    const { notifications, shown } = await host({ file: JSON.stringify({ off: ["marlow"] }) });
    expect(notifications.get().off).toEqual(["marlow"]);
    notifications.update(state([task("agent:marlow:a")]));
    notifications.update(state([asking("agent:marlow:a")]));
    expect(shown).toEqual([]);
  });

  it("F-202 a damaged or oversized file switches nothing off, and refuses what isn't a bot id", async () => {
    expect(readOff("{not json")).toEqual([]);
    expect(readOff(JSON.stringify({ off: "pip" }))).toEqual([]);
    expect(readOff(JSON.stringify({ off: ["pip", "pip", 7, "", "x".repeat(300)] }))).toEqual([
      "pip",
    ]);
    const many = Array.from({ length: MAX_NOTIFICATIONS_OFF + 5 }, (_, at) => `bot-${at}`);
    expect(readOff(JSON.stringify({ off: many }))).toHaveLength(MAX_NOTIFICATIONS_OFF);
    expect(readOff(`{"off":["pip"]}${" ".repeat(20_000)}`)).toEqual([]);
    const { notifications } = await host();
    await expect(notifications.setBot("", false)).rejects.toThrow();
    await expect(notifications.setBot("pip", "no")).rejects.toThrow();
  });

  it("F-204 the system's answer is unknown until a notification is shown, then on", async () => {
    const { notifications, changes } = await host({ answer: "shown" });
    expect(notifications.get().system).toBe("unknown");
    notifications.update(state([task("agent:marlow:a")]));
    notifications.update(state([asking("agent:marlow:a")]));
    expect(notifications.get()).toEqual({ off: [], system: "on", platform: "darwin" });
    expect(changes.map((each) => each.system)).toEqual(["on"]);
  });

  it("F-204 a system that has notifications off is said once, and each event still tries it", async () => {
    const run = await host({ answer: "failed" });
    run.notifications.update(state([task("agent:marlow:a"), task("agent:pip:b")]));
    run.notifications.update(state([asking("agent:marlow:a"), task("agent:pip:b")]));
    run.notifications.update(state([asking("agent:marlow:a"), asking("agent:pip:b")]));
    expect(run.notifications.get().system).toBe("off");
    expect(run.changes.map((each) => each.system)).toEqual(["off"]);
    // Nothing nags, and turning them on in the system works from the next event.
    expect(run.shown).toHaveLength(2);
    run.shown[1]!.events.shown();
    expect(run.notifications.get().system).toBe("on");
  });

  it("F-207 choosing a notification brings the window, which takes its task once", async () => {
    const run = await host();
    expect(run.notifications.take()).toBeNull();
    run.notifications.update(state([task("agent:marlow:a")]));
    run.notifications.update(state([asking("agent:marlow:a")]));
    run.shown[0]!.events.chosen();
    expect(run.chosen()).toBe(1);
    expect(run.notifications.take()).toEqual({
      gatewayId: GATEWAY,
      botId: "marlow",
      taskKey: "agent:marlow:a",
      card: "approval",
    });
    expect(run.notifications.take()).toBeNull();
  });

  it("F-204 keeps at most MAX_NOTICES_SHOWN for their choice, closing the oldest", async () => {
    const run = await host();
    const keys = Array.from({ length: MAX_NOTICES_SHOWN + 2 }, (_, at) => `agent:marlow:${at}`);
    run.notifications.update(state(keys.map((key) => task(key))));
    run.notifications.update(state(keys.map((key) => asking(key))));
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
    const calls: string[] = [];
    const file = notificationFileAt("/settings/notifications.json", {
      size: async () => 10,
      read: async (path) => (calls.push(`read ${path}`), '{"off":[]}'),
      write: async (path) => void calls.push(`write ${path}`),
      rename: async (from, to) => void calls.push(`rename ${from} ${to}`),
    });
    expect(await file.read()).toBe('{"off":[]}');
    await file.write("{}");
    expect(calls).toEqual([
      "read /settings/notifications.json",
      "write /settings/notifications.json.partial",
      "rename /settings/notifications.json.partial /settings/notifications.json",
    ]);
    const missing = notificationFileAt("/x", {
      size: () => Promise.reject(Object.assign(new Error("gone"), { code: "ENOENT" })),
      read: () => Promise.reject(new Error("never")),
      write: async () => {},
      rename: async () => {},
    });
    expect(await missing.read()).toBeNull();
    const huge = notificationFileAt("/x", {
      size: async () => 10_000_000,
      read: () => Promise.reject(new Error("never")),
      write: async () => {},
      rename: async () => {},
    });
    expect(await huge.read()).toBeNull();
  });
});
