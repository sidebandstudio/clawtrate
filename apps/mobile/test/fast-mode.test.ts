import {
  createStore,
  FAST_MODE_COST,
  NO_FAST_MODE,
  initialState,
  type Bot,
  type BridgeCommand,
  type FastMode,
  type Task,
} from "@clawtrate/core";
import { createElement, useState, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { task as listedTask } from "./fixtures/run-model.ts";
import { deferred } from "./fixtures/waits.ts";
import { ProfileFastMode } from "../src/components/ProfileFastMode.tsx";
import { modelChanges } from "../src/presentation/task-model.ts";
import { TaskModel } from "../src/screens/TaskModel.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";

const { announce, useRuntime } = vi.hoisted(() => ({ announce: vi.fn(), useRuntime: vi.fn() }));
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibilityWithOptions: announce },
  Pressable: "Pressable",
  Switch: "Switch",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1, scale: 3 }),
}));
vi.mock("../src/runtime.ts", () => ({ useRuntime }));
const bot: Bot = {
  id: "otto",
  name: "Otto",
  avatarUrl: null,
  theme: null,
  emoji: null,
  model: "scripted/dev-1",
  isDefault: false,
};
const target = { botId: bot.id, key: "agent:otto:fast-check", sessionId: "session" };
const stamp = { gatewayId: "gateway", target: 1 };
const shown = { ...stamp, connectedAt: 12 };
const task = listedTask({ ...target, inheritedModel: "scripted/dev-1" });
const off = { ...task, fast: { mode: false, from: "none" } } satisfies Task;
const model = {
  id: "dev-1",
  provider: "scripted",
  available: true,
  levels: [],
  defaultLevel: null,
};
let view: ReactTestRenderer | undefined;

afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  announce.mockClear();
});

function stateFor(row: Task, admin = true) {
  return createStore({
    ...initialState,
    connection: {
      ...initialState.connection,
      ...shown,
      status: "connected" as const,
      canOperate: true,
      canManage: admin,
    },
    discovery: { ...initialState.discovery, botsRead: shown, tasksRead: shown },
    bots: [bot],
    tasksByBot: { [bot.id]: [row] },
  });
}

async function render(element: ReactElement) {
  await act(async () => {
    view = create(createElement(ThemeContext.Provider, { value: themeFor("dark") }, element));
  });
}

const hosts = (id: string) =>
  view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const host = (id: string) => hosts(id)[0]!;
/** A system toggle's state: on, and held. */
const switched = (node: ReactTestInstance) => ({
  on: node.props.isOn,
  off: modifierOf(node.props, "disabled"),
});
const notRedacted = (text: string) => text;

async function taskView(row: Task, supportsFast = true, own: FastMode | null = null) {
  const store = stateFor(row);
  const send = vi.fn(async (_command: BridgeCommand): Promise<unknown> => ({
    status: "ready",
    models: [{ ...model, supportsFast }],
  }));
  const runtime = {
    client: { store, readProfileSettings: async () => ({ fast: own }) },
    send,
    redact: notRedacted,
  };
  useRuntime.mockReturnValue(runtime);
  function Screen() {
    const { tasksByBot, connection } = useSyncExternalStore(store.subscribe, store.get);
    return createElement(TaskModel, {
      open: true,
      task: tasksByBot[bot.id]![0]!,
      bot,
      opened: stamp,
      connection,
      waiting: false,
      onSaved: vi.fn(),
    });
  }
  await render(createElement(Screen));
  send.mockClear();
  const confirm = (on: boolean) => {
    store.update((state) => ({
      ...state,
      tasksByBot: { [bot.id]: [{ ...row, fast: { mode: on, from: "task", own: on } }] },
    }));
  };
  return { send, confirm, runtime };
}

it("F-045: sends each task choice once, shows it while saving, and speaks and records the read", async () => {
  const { confirm, send, runtime } = await taskView(off);
  const toggle = () => host("task-fast-mode");
  expect(toggle().props.isOn).toBe(false);
  // The cost is said under every fast switch, the task's too.
  expect(host("task-fast-mode-line").children).toEqual([FAST_MODE_COST]);

  for (const on of [true, false]) {
    const answer = deferred();
    const patch = { fastMode: on };
    send.mockReturnValueOnce(answer.promise);
    const press = toggle().props.onIsOnChange;
    await act(async () => {
      press(on);
      press(!on);
    });
    expect(switched(toggle())).toEqual({ on, off: true });
    expect(send).toHaveBeenLastCalledWith({
      type: "setTaskModel",
      task: target,
      stamp,
      patch,
      connectedAt: shown.connectedAt,
    });
    await act(async () => answer.resolve({ at: 24, previousEffort: null, patch }));
    expect(switched(toggle()).off).toBe(true);
    await act(async () => confirm(on));
    expect(switched(toggle())).toEqual({ on, off: false });
    expect(host("task-fast-mode-line").children).toEqual([`Set for this task. ${FAST_MODE_COST}`]);
    const words = on ? "Fast mode on" : "Fast mode off";
    expect(announce).toHaveBeenLastCalledWith(`${words} for this task`, { queue: true });
    expect(modelChanges(runtime).get().at(-1)?.text).toBe(`${words} · from the next turn`);
  }
  expect(send).toHaveBeenCalledTimes(2);
});

it("#1383: fast mode the engine took is said as on, though the chat's row never shows it", async () => {
  const { send, runtime } = await taskView(off);
  const { store } = runtime.client;
  await act(async () =>
    store.update((state) => ({ ...state, connection: { ...state.connection, engine: true } })),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  const patch = { fastMode: true };
  send.mockResolvedValueOnce({ at: 24, previousEffort: null, patch });
  await act(async () => host("task-fast-mode").props.onIsOnChange(true));
  await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
  expect(modelChanges(runtime).get().at(-1)?.text).toBe("Fast mode on · from the next turn");
  expect(host("task-fast-mode-line").children).toEqual([FAST_MODE_COST]);
});

it.each([
  [task, true],
  [off, false],
])(
  "F-045: hides the task switch without a reported setting or on an unsupported model",
  async (row, support) => {
    await taskView(row, support);
    expect(hosts("task-fast-mode")).toHaveLength(0);
  },
);

it("F-045: shows the source read from the gateway and restores the value after a refusal", async () => {
  const { send, runtime } = await taskView(
    { ...task, fast: { mode: "auto", from: "defaults" } },
    true,
    "auto",
  );
  expect(host("task-fast-mode-line").children).toEqual([
    `Auto · from Otto's settings. ${FAST_MODE_COST}`,
  ]);
  send.mockRejectedValueOnce(new Error("The gateway refused the change."));
  await act(async () => host("task-fast-mode").props.onIsOnChange(false));
  expect(switched(host("task-fast-mode"))).toEqual({ on: true, off: false });
  expect(host("task-fast-mode-line").children).toEqual([
    "Couldn't change fast mode: The gateway refused the change.",
  ]);
  expect(modelChanges(runtime).get()).toHaveLength(0);
  expect(send).toHaveBeenCalledTimes(1);
});

async function botView(admin: boolean, supportsFast = true, onModel?: () => void) {
  const store = stateFor(off, admin);
  const send = vi.fn<(_command: BridgeCommand) => Promise<void>>();
  const readProfileSettings = vi.fn();
  useRuntime.mockReturnValue({
    client: { store, readProfileSettings },
    send,
    redactExcerpt: notRedacted,
  });
  // The profile keeps a refusal, as `BotProfile` does.
  function Profile() {
    const [refused, setRefused] = useState(false);
    return createElement(ProfileFastMode, {
      botId: bot.id,
      modelName: "Garden Large",
      shown: admin ? shown : null,
      model: { supportsFast },
      setting: { fast: null, gatewayFast: true },
      refused,
      onRefused: () => setRefused(true),
      onModel,
    });
  }
  await render(createElement(Profile));
  return { send, readProfileSettings };
}

it("F-043: the bot shows its setting below admin and writes nothing", async () => {
  const { send } = await botView(false);
  const toggle = host("bot-fast-mode");
  expect(switched(toggle)).toEqual({ on: true, off: true });
  expect(modifierOf(toggle.props, "accessibilityLabel")).toBe("Fast mode");
  expect(modifierOf(host("bot-fast-mode-line").props, "accessibilityLabel")).toBe(
    `On by the gateway's default. ${FAST_MODE_COST}`,
  );
  await act(async () => toggle.props.onIsOnChange(false));
  expect(send).not.toHaveBeenCalled();
});

it("F-043: an unsupported bot model has no switch", async () => {
  await botView(true, false);
  expect(hosts("bot-fast-mode")).toHaveLength(0);
});

it("F-043: the bot writes exactly what was pressed and shows the confirmed config", async () => {
  const { send, readProfileSettings } = await botView(true);
  const toggle = () => host("bot-fast-mode");
  for (const on of [false, true]) {
    const answer = deferred<void>();
    send.mockReturnValueOnce(answer.promise);
    readProfileSettings.mockResolvedValueOnce({ fast: on, gatewayFast: true });
    const press = toggle().props.onIsOnChange;
    await act(async () => {
      press(on);
      press(!on);
    });
    expect(switched(toggle())).toEqual({ on, off: true });
    expect(send).toHaveBeenLastCalledWith({ type: "setBotFastMode", botId: bot.id, on, stamp });
    await act(async () => answer.resolve());
    expect(switched(toggle())).toEqual({ on, off: false });
    expect(modifierOf(host("bot-fast-mode-line").props, "accessibilityLabel")).toBe(FAST_MODE_COST);
  }
  expect(send).toHaveBeenCalledTimes(2);
});

it("F-043: a refusal restores the gateway value and gives the reason", async () => {
  const { send } = await botView(true);
  send.mockRejectedValueOnce(new Error("The bot changed. Open it again."));
  await act(async () => host("bot-fast-mode").props.onIsOnChange(false));
  expect(announce).toHaveBeenCalledWith(
    "Couldn't change fast mode: The bot changed. Open it again.",
    { queue: true },
  );
  expect(switched(host("bot-fast-mode"))).toEqual({ on: true, off: false });
  expect(modifierOf(host("bot-fast-mode-line").props, "accessibilityLabel")).toBe(
    "Couldn't change fast mode: The bot changed. Open it again.",
  );
});

it("#2264: a press that raced a change to a model with no fast mode says so in the switch's place, and where a model is chosen", async () => {
  const { send } = await botView(true);
  send.mockRejectedValueOnce(new Error(NO_FAST_MODE));
  await act(async () => host("bot-fast-mode").props.onIsOnChange(true));
  expect(hosts("bot-fast-mode")).toHaveLength(0);
  expect(modifierOf(host("bot-fast-mode-refused").props, "accessibilityLabel")).toBe(
    "Garden Large: no fast mode. In Clawtrate on your computer, choose a model that offers fast mode.",
  );
});

it("#8489: with a model menu on the phone, the refusal leads there", async () => {
  const onModel = vi.fn();
  const { send } = await botView(true, true, onModel);
  send.mockRejectedValueOnce(new Error(NO_FAST_MODE));
  await act(async () => host("bot-fast-mode").props.onIsOnChange(true));
  expect(modifierOf(host("bot-fast-mode-refused").props, "accessibilityLabel")).toBe(
    "Garden Large: no fast mode. To use fast mode, choose a model that offers it.",
  );
  await act(async () => host("bot-fast-mode-model").props.onPress({ nativeEvent: {} }));
  expect(onModel).toHaveBeenCalledOnce();
});
