import { createStore, showWidget, type ClawtrateState } from "@clawtrate/core";
import { afterEach, expect, it, vi } from "vitest";
import { back, tappedRoute } from "../src/navigation.ts";
import { BUTTON_CONTROLS, SAMPLES, NOW } from "../../../packages/core/test/widget-samples.ts";
import { followWidgets, widgetTap, type Widgets } from "../src/widgets.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("#7457: widgets require both build flags", async () => {
  const plugin = "../config/with-widgets.mjs";
  const { default: withWidgets } = await import(plugin);
  const config = {
    name: "Clawtrate",
    slug: "clawtrate",
    ios: { bundleIdentifier: "dev.clawtrate.mobile" },
  };
  for (const [briefs, widgets] of [
    ["1", ""],
    ["", "1"],
    ["", ""],
  ]) {
    vi.stubEnv("EXPO_PUBLIC_CLAWTRATE_BRIEFS", briefs);
    vi.stubEnv("EXPO_PUBLIC_CLAWTRATE_WIDGETS", widgets);
    expect(withWidgets(config)).toBe(config);
  }
  vi.stubEnv("EXPO_PUBLIC_CLAWTRATE_BRIEFS", "1");
  vi.stubEnv("EXPO_PUBLIC_CLAWTRATE_WIDGETS", "1");
  expect(Object.keys(withWidgets(config).mods.ios).sort()).toEqual([
    "infoPlist",
    "podfile",
    "xcodeproj",
  ]);
});

it("#7457: a widget opens its own task through the notification route", () => {
  const link = "dev.clawtrate.mobile://task?engineId=one&botId=fern&taskId=";
  expect(widgetTap(link + "task%26one")).toEqual({
    engineId: "one",
    botId: "fern",
    taskId: "task&one",
  });
  expect(widgetTap(link + "%")).toBeNull();
  expect(widgetTap(link)).toBeNull();
  expect(widgetTap("file:///garden.json")).toBeNull();
});

it("#7457: a saved app opens over its chat, with no other parameters or draft", () => {
  const link = "dev.clawtrate.mobile://task?engineId=one&botId=fern&taskId=garden&appId=";
  for (const bad of ["", "a/b", "a%26b", "a#b", "a&say=x", "a&appId=b", "a".repeat(37)])
    expect(widgetTap(link + bad)).toBeNull();
  const tap = widgetTap(link + "water-1")!;
  expect(tap.appId).toBe("water-1");
  const { store } = setup();
  const before = store.get();
  const state = {
    ...before,
    connection: { ...before.connection, apps: true },
    apps: [{ id: "water-1", saved: true }],
  } as ClawtrateState;
  const chat = tappedRoute(tap, before);
  expect(chat).toMatchObject({ name: "task", key: "garden" });
  expect(tappedRoute(tap, { ...state, apps: [] })).toEqual(chat);
  expect(tappedRoute({ ...tap, say: "Log" }, state)).toEqual(chat);
  const route = tappedRoute(tap, state)!;
  expect(route).toMatchObject({ name: "apps", id: "water-1", gatewayId: "one" });
  expect(back(route)).toEqual(chat);
});

it("#7457: a widget button carries up to 200 characters of draft text in its task link", () => {
  const link = "dev.clawtrate.mobile://task?engineId=one&botId=fern&taskId=dinner&say=";
  const say = "Soup & salad + 50% #1";
  expect(widgetTap(link + encodeURIComponent(say))).toEqual({
    engineId: "one",
    botId: "fern",
    taskId: "dinner",
    say,
  });
  const limit = "𝄞".repeat(200);
  expect(widgetTap(link + encodeURIComponent(limit))?.say).toBe(limit);
  expect(widgetTap(link + encodeURIComponent(limit + "x"))).toBeNull();
  expect(widgetTap(link + "%")).toBeNull();
  expect(widgetTap(link + "one&say=two")).toBeNull();
});

it("#7457: a widget link with control characters or bidirectional overrides or isolates is refused", () => {
  const link = "dev.clawtrate.mobile://task?engineId=one&botId=fern&taskId=dinner&say=";
  for (const control of BUTTON_CONTROLS) {
    expect(widgetTap(link + encodeURIComponent("Swap" + control + "dinner"))).toBeNull();
  }
});

function setup(notifications = () => true) {
  vi.useFakeTimers();
  const task = { botId: "fern", key: "garden", updatedAt: NOW, status: "running" };
  const store = createStore({
    connection: { gatewayId: "one", connectedAt: 1, status: "connected" },
    discovery: { tasksRead: { gatewayId: "one", connectedAt: 1 } },
    bots: [{ id: "fern", name: "Fern" }],
    tasksByBot: { fern: [task] },
    transcripts: {},
  } as unknown as ClawtrateState);
  const phone = {
    publish: vi.fn<Widgets["publish"]>().mockResolvedValue(undefined),
    activity: vi.fn<Widgets["activity"]>().mockResolvedValue(true),
    activities: vi.fn<Widgets["activities"]>().mockReturnValue([]),
    faces: vi.fn(),
    showWords: vi.fn(),
    widgetToken: vi.fn(),
    widgetPush: vi.fn(),
    storedEngines: () => [],
    forget: vi.fn(),
    reload: vi.fn(),
    addListener: vi.fn(),
  };
  const ended = vi.fn(() => false);
  const shellSequence = vi.fn(() => 42);
  followWidgets(
    {
      store,
      get shellSequence() {
        return shellSequence();
      },
      widgetVersion: () => ({ startedAt: 2000, revision: 10 }),
    },
    phone,
    ended,
    notifications,
  );
  const update = async (status: string, widgets: unknown[] = []) => {
    task.status = status;
    store.set({ ...store.get(), widgets } as ClawtrateState);
    await vi.advanceTimersByTimeAsync(300);
  };
  return { phone, update, ended, store, task, shellSequence };
}

it("#7457: keeps shown values alone, skips unchanged writes and leaves a forgotten engine alone", async () => {
  const { phone, update, ended } = setup();
  const { design, data } = SAMPLES.water!;
  const widget = {
    id: "water",
    botId: "fern",
    taskId: "garden",
    appId: "water-1",
    widget: showWidget(design, data, NOW),
  };
  await update("idle", [{ ...widget, design }]);
  expect(phone.publish).toHaveBeenCalledWith(
    "one",
    expect.any(String),
    JSON.stringify({ widgets: [widget] }),
  );
  await update("idle", [widget]);
  expect(phone.reload).toHaveBeenCalledTimes(1);
  await update("idle");
  expect(phone.publish).toHaveBeenLastCalledWith("one", expect.any(String), '{"widgets":[]}');
  ended.mockReturnValue(true);
  await update("running", [widget]);
  expect(phone.publish).toHaveBeenCalledTimes(2);
  expect(phone.activity).not.toHaveBeenCalled();
});

it("#108: a run keeps its start time in seconds as it needs you and ends", async () => {
  const { phone, update } = setup();
  await update("running");
  await update("waiting");
  await update("waiting");
  await update("done");
  expect(phone.activity.mock.calls).toEqual(
    ["working", "needsYou", "done"].map((state) => [
      "one",
      "fern",
      "garden",
      "",
      state,
      NOW / 1000,
      state === "working",
    ]),
  );
  expect(JSON.parse(phone.publish.mock.calls[1]![1]).items[0].state).toBe("needsYou");
  expect(JSON.parse(phone.publish.mock.calls[2]![1]).items).toEqual([]);
});

it("#7457: stores only the six poses of each creature, and drops its face for a photo or a removed bot", async () => {
  const { phone, store, update } = setup();
  await update("running");
  await update("waiting");
  expect(phone.faces).toHaveBeenCalledTimes(1);
  const [, ids, entries] = phone.faces.mock.calls[0]!;
  expect(ids).toEqual(["fern"]);
  const { scenes } = JSON.parse(entries.fern);
  expect(Object.keys(scenes).sort()).toEqual([
    "done",
    "failed",
    "idle",
    "needsYou",
    "stopped",
    "working",
  ]);
  expect(Object.keys(scenes.working).sort()).toEqual(["fit", "muted", "root", "shift"]);
  expect(scenes.stopped).toEqual(scenes.idle);
  const bot = store.get().bots[0]!;
  store.set({ ...store.get(), bots: [{ ...bot, avatarUrl: "https://example.invalid/photo.jpg" }] });
  await update("waiting");
  expect(phone.faces).toHaveBeenLastCalledWith("one", [], {});
  store.set({ ...store.get(), bots: [bot] });
  await update("done");
  store.set({ ...store.get(), bots: [] });
  await update("done");
  expect(phone.faces).toHaveBeenCalledTimes(4);
  expect(phone.faces).toHaveBeenLastCalledWith("one", [], {});
});

it("#108: a second turn in the same task gets its own Live Activity", async () => {
  const { phone, update, task } = setup();
  Object.assign(task, { running: { turnId: "first", startedAt: NOW }, title: "Garden" });
  await update("running");
  Object.assign(task, { running: { turnId: "second", startedAt: NOW + 3000 } });
  await update("running");
  expect(phone.activity.mock.calls).toEqual([
    ["one", "fern", "garden", "first", "working", NOW / 1000, true],
    ["one", "fern", "garden", "first", "replaced", NOW / 1000, false],
    ["one", "fern", "garden", "second", "working", NOW / 1000 + 3, true],
  ]);
  expect(JSON.parse(phone.publish.mock.calls[0]![1]).tasks).toEqual({ garden: "Garden" });
});

it("#9462: a run that finished isn't called stopped while the next message waits for its own run", async () => {
  const { phone, update, task } = setup();
  Object.assign(task, { running: { turnId: "first", startedAt: NOW } });
  await update("running");
  Object.assign(task, { running: undefined });
  await update("queued");
  Object.assign(task, { running: { turnId: "second", startedAt: NOW + 3000 } });
  await update("running");
  expect(phone.activity.mock.calls.map((call) => [call[3], call[4]])).toEqual([
    ["first", "working"],
    ["first", "replaced"],
    ["second", "working"],
  ]);
});

it("#7457: the phone dates a changed board without redating it on unrelated events", async () => {
  const { phone, update } = setup();
  vi.setSystemTime(NOW);
  await update("running");
  await update("running");
  expect(phone.publish).toHaveBeenCalledTimes(1);
  expect(JSON.parse(phone.publish.mock.calls[0]![1]).asOf).toBe(NOW + 250);
  await update("waiting");
  expect(JSON.parse(phone.publish.mock.calls[1]![1]).asOf).toBe(NOW + 850);
});

it("#108: a run ending during a slow widget write stays ended", async () => {
  const { phone, update } = setup();
  const first = Promise.withResolvers<void>();
  phone.publish.mockReturnValueOnce(first.promise);
  await update("running");
  await update("done");
  expect(phone.publish).toHaveBeenCalledTimes(1);
  first.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(phone.activity.mock.calls.map((call) => call[4])).toEqual(["working", "done"]);
  expect(JSON.parse(phone.publish.mock.calls[1]![1]).items).toEqual([]);
});

it("#108: a refused Live Activity waits until the next write to try again", async () => {
  const { phone, update } = setup();
  phone.activity.mockRejectedValueOnce(new Error("No free slot"));
  await update("running");
  await vi.advanceTimersByTimeAsync(1000);
  expect(phone.activity).toHaveBeenCalledTimes(1);
  await update("running");
  await update("running");
  expect(phone.activity).toHaveBeenCalledTimes(2);
  expect(phone.publish).toHaveBeenCalledTimes(1);
});

it("#7457: a new connection restores the snapshot once, even if they match the last local write", async () => {
  const { phone, update, store, shellSequence } = setup();
  await update("running");
  shellSequence.mockReturnValue(57);
  await update("running");
  expect(phone.publish).toHaveBeenCalledTimes(1);
  expect(JSON.parse(phone.publish.mock.calls[0]![1]).sequence).toBe(42);
  store.get().connection.connectedAt = 2;
  store.get().discovery.tasksRead!.connectedAt = 2;
  await update("running");
  await update("running");
  expect(phone.publish).toHaveBeenCalledTimes(2);
  expect(JSON.parse(phone.publish.mock.calls[1]![1]).sequence).toBe(57);
});

it("#8321: a new connection ends an activity a push started meanwhile, and starts none the person dismissed", async () => {
  const { phone, update, store } = setup();
  await update("running");
  const again = async (connectedAt: number, status: string) => {
    store.get().connection.connectedAt = connectedAt;
    store.get().discovery.tasksRead!.connectedAt = connectedAt;
    phone.activity.mockClear();
    await update(status);
    return phone.activity.mock.calls.map((call) => call.slice(2, 5));
  };
  expect(await again(2, "running")).toEqual([]);
  expect(await again(3, "done")).toEqual([["garden", "", "done"]]);
  const pushed = { botId: "fern", taskId: "garden", turnId: "pushed", since: 1 };
  phone.activities.mockReturnValue([{ ...pushed, state: "needsYou" }]);
  expect(await again(4, "done")).toEqual([["garden", "pushed", "done"]]);
});

it("#8321: an activity the person dismissed stays away when its run changes, and the next run gets one", async () => {
  const { phone, update, task } = setup();
  Object.assign(task, { running: { turnId: "first", startedAt: NOW } });
  await update("running");
  phone.activity.mockClear();
  phone.activity.mockResolvedValue(false);
  await update("waiting");
  await update("running");
  Object.assign(task, { running: { turnId: "second", startedAt: NOW } });
  await update("running");
  expect(
    phone.activity.mock.calls.map(([, , , turn, state, , start]) => [turn, state, start]),
  ).toEqual([
    ["first", "needsYou", false],
    ["first", "working", false],
    ["first", "replaced", false],
    ["second", "working", true],
  ]);
});

it("#108: switching notifications off lets a Live Activity finish but starts no more", async () => {
  let on = true;
  const { phone, update } = setup(() => on);
  await update("running");
  on = false;
  await update("done");
  await update("running");
  expect(phone.activity.mock.calls.map((call) => call[4])).toEqual(["working", "done"]);
  expect(JSON.parse(phone.publish.mock.calls.at(-1)![1]).items).toHaveLength(1);
});

it("#108: a dismissed activity cannot restart on a request when notifications are off", async () => {
  let on = true;
  const { phone, update } = setup(() => on);
  await update("running");
  on = false;
  await update("waiting");
  expect(phone.activity.mock.calls.map((call) => call[6])).toEqual([true, false]);
});

it("#7457: the foreground publishes one whole snapshot with the engine's version", async () => {
  const { phone, update } = setup();
  await update("running");
  expect(JSON.parse(phone.publish.mock.calls[0]![1])).toMatchObject({
    startedAt: 2000,
    revision: 10,
    sequence: 42,
  });
  expect(JSON.parse(phone.publish.mock.calls[0]![2])).toEqual({ widgets: [] });
});
