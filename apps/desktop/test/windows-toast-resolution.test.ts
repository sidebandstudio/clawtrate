// On Windows a question's or an approval's toast goes once its request no longer waits (#3924),
// through Electron's `Notification` over a stand-in for Windows toasts: no real toast is shown. The
// stand-in follows Electron 45.7's source; it is no proof of what Windows shows.

import type { NoticeState, Task } from "@clawtrate/core";
import { expect, it } from "vitest";
import { electronNotifier, startNotifications } from "../src/main/notifications.ts";
import { collectGarbage, windowsToastCenter } from "./notification-center.ts";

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

function state(tasks: Task[]): NoticeState {
  const tasksByBot: Record<string, Task[]> = {};
  for (const each of tasks) (tasksByBot[each.botId] ??= []).push(each);
  const read = { gatewayId: GATEWAY, target: 1, connectedAt: 1 };
  return {
    connection: { status: "connected", ...read },
    discovery: { tasksRead: read, botsRead: read },
    bots: [
      { id: "marlow", name: "Marlow" },
      { id: "pip", name: "Pip" },
    ],
    tasksByBot,
    transcripts: {},
  } as unknown as NoticeState;
}

/** Waiting on request `requestId`, of `kind`, with the engine's list of the task's open requests. */
const askingFor = (key: string, requestId: string, kind: "question" | "approval" = "question") =>
  task(key, {
    status: "waiting",
    waitingFor: kind,
    asking: { requestId, kind, prompt: "Which notes?", createdAt: 1 },
    openRequests: [requestId],
  });
/** An approval from an engine that names no request: nothing can tell when it is answered. */
const askingUnnamed = (key: string) => task(key, { status: "waiting", waitingFor: "approval" });
const ended = (key: string) => task(key, { status: "idle" });
const failed = (key: string) => task(key, { status: "failed" });

/** The desktop host's notifications on Windows, through Electron's over the toast stand-in. */
async function windowsHost(homes?: Parameters<typeof startNotifications>[0]["homes"]) {
  const windows = windowsToastCenter();
  const notifications = startNotifications({
    system: electronNotifier(
      windows.Notification,
      {
        added: () => false,
        mark: () => {
          throw new Error("Nothing on Windows marks a notification with an id");
        },
      },
      windows.removeToasts,
    ),
    file: { read: async () => null, write: async () => {} },
    platform: "win32",
    ...(homes && { homes }),
    focused: () => false,
    current: () => now,
    now: () => new Date(2026, 11, 23, 12, 0).getTime(),
    setTimer: () => ({}),
    clearTimer: () => {},
    changed: () => {},
    chosen: () => {},
  });
  let now = state([]);
  const update = (next: NoticeState, live = true) => {
    now = next;
    notifications.update(next, live);
  };
  await notifications.ready;
  return { windows, notifications, update };
}

it("#3924: on Windows a question answered on another device takes its banner away; other toasts stay", async () => {
  const { windows, update } = await windowsHost();
  const keys = ["agent:marlow:a", "agent:marlow:b", "agent:pip:c", "agent:pip:d"];
  update(state(keys.map((key) => task(key))), false);
  update(
    state([
      askingFor(keys[0]!, "r1"),
      askingFor(keys[1]!, "r2", "approval"),
      askingUnnamed(keys[2]!),
      failed(keys[3]!),
    ]),
  );
  windows.make();
  expect(windows.states()).toEqual(["banner", "banner", "banner", "banner"]);

  // Answered elsewhere: its run goes on, and its banner goes. The approval still waiting, the one
  // no request names and the failure stay.
  update(
    state([
      task(keys[0]!, { openRequests: [] }),
      askingFor(keys[1]!, "r2", "approval"),
      askingUnnamed(keys[2]!),
      failed(keys[3]!),
    ]),
  );
  expect(windows.states()).toEqual(["gone", "banner", "banner", "banner"]);

  // Then the approval's task ends: its banner goes too.
  update(state([ended(keys[0]!), ended(keys[1]!), askingUnnamed(keys[2]!), failed(keys[3]!)]));
  expect(windows.states()).toEqual(["gone", "gone", "banner", "banner"]);
});

it("#3924: on Windows a toast whose banner timed out or was dismissed is removed from Action Center once its request no longer waits", async () => {
  const cases: [string, (key: string) => Task][] = [
    ["answered", (key) => ended(key)],
    ["withdrawn", (key) => task(key, { openRequests: [] })],
    ["superseded", (key) => askingFor(key, "r2")],
  ];
  for (const [why, after] of cases)
    for (const goes of ["timeOut", "dismiss"] as const) {
      const { windows, update } = await windowsHost();
      const key = "agent:marlow:a";
      const other = "agent:pip:b";
      update(state([task(key), task(other)]), false);
      update(state([askingFor(key, "r1"), askingFor(other, "q1")]));
      windows.make();
      windows[goes](windows.toasts[0]!);
      windows.timeOut(windows.toasts[1]!);
      expect(windows.states(), `${why}, ${goes}`).toEqual(["center", "center"]);

      update(state([after(key), askingFor(other, "q1")]));
      windows.make();
      // Out of Action Center; the other task's question stays there, and a request that took this
      // one's place has a toast of its own, which stays.
      expect(windows.states(), `${why}, ${goes}`).toEqual(
        why === "superseded" ? ["gone", "center", "banner"] : ["gone", "center"],
      );
    }
});

it("#3924: on Windows a request that stops waiting before its toast is made is closed once the toast is shown, never before, and its close takes no newer toast", async () => {
  const { windows, update } = await windowsHost();
  const key = "agent:marlow:a";
  update(state([task(key)]), false);
  update(state([askingFor(key, "r1")]));
  // Another request takes its place before Windows made the first toast: Electron would `Hide`
  // nothing now, so nothing is closed yet.
  update(state([askingFor(key, "r2")]));
  const [first, second] = windows.toasts;
  expect(windows.states()).toEqual(["coming", "coming"]);
  expect(first!.heard?.deref()).toBeDefined();

  // Made in turn: the first goes the moment it is shown; the second, made after, stays.
  windows.make(first);
  expect(windows.states()).toEqual(["gone", "coming"]);
  windows.make(second);
  expect(windows.states()).toEqual(["gone", "banner"]);

  // Another task's, answered while it is still coming, that Windows then fails to make: nothing
  // is left of it, and the second, still waiting, stays.
  const other = "agent:pip:b";
  update(state([askingFor(key, "r2"), task(other)]), false);
  update(state([askingFor(key, "r2"), askingFor(other, "r3", "approval")]));
  update(state([askingFor(key, "r2"), ended(other)]));
  expect(windows.states()).toEqual(["gone", "banner", "coming"]);
  windows.fail(windows.toasts[2]!);
  expect(windows.states()).toEqual(["gone", "banner", "gone"]);
});

it("#7278: removing one computer as its banner reaches Action Center removes its tag alone", async () => {
  const key = "agent:marlow:a";
  const left = { state: state([task(key)]), handlingEvent: () => true };
  const right = { ...left };
  const clients = new Map([
    ["left", left],
    ["right", right],
  ]);
  const { windows, update } = await windowsHost({
    homeClients: () => clients,
    useBotHome: () => false,
  });
  update(left.state, false);
  left.state = right.state = state([askingFor(key, "same")]);
  update(left.state);
  windows.make();
  windows.away(windows.toasts[0]!);
  windows.away(windows.toasts[1]!);
  clients.delete("left");
  update(right.state);
  windows.hear(windows.toasts[0]!);
  expect(windows.states()).toEqual(["gone", "center"]);
});

it("#3924: removing a computer after answering a question still closes its late Windows toast", async () => {
  const key = "agent:marlow:a";
  const removed = { state: state([task(key)]), handlingEvent: () => true };
  const kept = { state: state([task(key)]), handlingEvent: () => true };
  const clients = new Map([
    ["removed", removed],
    ["kept", kept],
  ]);
  const { windows, notifications, update } = await windowsHost({
    homeClients: () => clients,
    useBotHome: () => false,
  });
  update(kept.state, false);
  removed.state = state([askingFor(key, "q1")]);
  kept.state = state([askingFor(key, "q1")]);
  update(kept.state);
  removed.state = state([ended(key)]);
  update(kept.state);
  clients.delete("removed");
  update(kept.state);
  expect(windows.states()).toEqual(["coming", "coming"]);

  // Electron only holds weak references. Both toasts still need their own show listener.
  await collectGarbage();
  const heard = windows.toasts.map((toast) => toast.heard?.deref() !== undefined);
  windows.make();
  const shown = windows.states();
  for (const toast of windows.toasts) windows.timeOut(toast);
  const inCenter = windows.states();
  notifications.stop();
  expect({ heard, shown, inCenter, afterQuit: windows.states() }).toEqual({
    heard: [true, true],
    shown: ["gone", "banner"],
    inCenter: ["gone", "center"],
    afterQuit: ["gone", "gone"],
  });
});

it("#3924: on Windows the limit: a toast closed as its banner goes to Action Center, before Electron hears, stays there", async () => {
  // Electron 45 removes a toast from Action Center only once it has heard the banner go; a close
  // before then is `Hide`, which no longer reaches it there, and Electron offers Windows apps no
  // other way to remove it.
  const { windows, update } = await windowsHost();
  const key = "agent:marlow:a";
  update(state([task(key)]), false);
  update(state([askingFor(key, "r1")]));
  windows.make();
  windows.away(windows.toasts[0]!);
  update(state([ended(key)]));
  windows.hear(windows.toasts[0]!);
  expect(windows.toasts[0]).toMatchObject({ state: "center", heard: null });
});

it("#3924: on Windows a request that stops waiting before its toast is made, as the app quits, is still closed once the toast is shown", async () => {
  // Electron holds a toast's JS notification only weakly, and the toast outlives the app's process
  // in Action Center. If the app let go of it before Windows made the toast, the toast would come
  // up unheard and stay there.
  for (const quitFirst of [false, true]) {
    const { windows, notifications, update } = await windowsHost();
    const key = "agent:marlow:a";
    update(state([task(key)]), false);
    update(state([askingFor(key, "r1")]));
    if (quitFirst) notifications.stop();
    update(state([ended(key)]));
    if (!quitFirst) notifications.stop();
    await collectGarbage();
    windows.make();
    expect(windows.states(), quitFirst ? "quit, then answered" : "answered, then quit").toEqual([
      "gone",
    ]);
  }
});
