import { createStore, showWidget, type ClawtrateState } from "@clawtrate/core";
import { afterEach, expect, it, vi } from "vitest";
import { SAMPLES, NOW } from "../../../packages/core/test/widget-samples.ts";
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

function setup() {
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
    keep: vi.fn<Widgets["keep"]>().mockResolvedValue(undefined),
    working: vi.fn<Widgets["working"]>().mockResolvedValue(undefined),
    activity: vi.fn<Widgets["activity"]>().mockResolvedValue(undefined),
    activities: vi.fn<Widgets["activities"]>().mockReturnValue([]),
    forget: vi.fn(),
    reload: vi.fn(),
    addListener: vi.fn(),
  };
  const ended = vi.fn(() => false);
  followWidgets({ store }, phone, ended);
  const update = async (status: string, widgets: unknown[] = []) => {
    task.status = status;
    store.set({ ...store.get(), widgets } as ClawtrateState);
    await vi.advanceTimersByTimeAsync(300);
  };
  return { phone, update, ended };
}

it("#7457: keeps shown values alone, skips unchanged writes and leaves a forgotten engine alone", async () => {
  const { phone, update, ended } = setup();
  const { design, data } = SAMPLES.water!;
  const widget = {
    id: "water",
    botId: "fern",
    taskId: "garden",
    widget: showWidget(design, data, NOW),
  };
  await update("idle", [{ ...widget, design }]);
  expect(phone.keep).toHaveBeenCalledWith("one", JSON.stringify({ widgets: [widget] }));
  await update("idle", [widget]);
  expect(phone.reload).toHaveBeenCalledTimes(1);
  await update("idle");
  expect(phone.keep).toHaveBeenLastCalledWith("one", '{"widgets":[]}');
  ended.mockReturnValue(true);
  await update("running", [widget]);
  expect(phone.keep).toHaveBeenCalledTimes(2);
  expect(phone.activity).not.toHaveBeenCalled();
});

it("#108: a run keeps its start time in seconds as it needs you and ends", async () => {
  const { phone, update } = setup();
  await update("running");
  await update("waiting");
  await update("waiting");
  await update("done");
  expect(phone.activity.mock.calls).toEqual(
    ["working", "needsYou", "done"].map((state) => ["one", "fern", "garden", state, NOW / 1000]),
  );
  expect(JSON.parse(phone.working.mock.calls[1]![1]).items[0].state).toBe("needsYou");
  expect(JSON.parse(phone.working.mock.calls[2]![1]).items).toEqual([]);
});
