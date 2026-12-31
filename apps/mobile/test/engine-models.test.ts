// A task's model on the engine: each model by the name the bot's list gives it, never its id;
// the agent's default first, saying what it runs today; Effort only where the model reports one;
// the bot's own model by the bot's name.
import {
  createStore,
  initialState,
  type BotBinding,
  type BridgeCommand,
  type CatalogModel,
  type Bot,
  type ClawtrateState,
  type GatewayAccount,
  type Task,
  type TaskModelTarget,
  type WorkMachine,
} from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import { createElement, useSyncExternalStore } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import * as Haptics from "expo-haptics";
import { AccessibilityInfo } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import { BOT_MODEL_NOTE } from "../../../packages/ui/src/bots/words.ts";
import { engineProfile } from "../src/engine-profile.ts";
import { changesHere, modelChanges, taskModelSummary } from "../src/presentation/task-model.ts";
import { TaskInfo } from "../src/screens/TaskInfo.tsx";
import { BotModel, TaskModel } from "../src/screens/TaskModel.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";

const { useRuntime } = vi.hoisted(() => ({ useRuntime: vi.fn() }));
vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => true,
    announceForAccessibilityWithOptions: vi.fn(),
  },
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  Switch: "Switch",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1, scale: 3 }),
}));
vi.mock("../src/runtime.ts", () => ({ useRuntime }));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  SafeAreaListener: "SafeAreaListener",
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/host/index.ts", () => ({}));
const bot: Bot = {
  id: "ada",
  name: "Ada",
  avatarUrl: null,
  theme: null,
  emoji: null,
  model: null,
  isDefault: false,
};
const efforts = { levels: ["low", "medium", "high"], defaultLevel: "medium" };
/** The agent's models as the engine's client folds them. */
const MODELS: CatalogModel[] = [
  {
    provider: "codex",
    id: "default",
    name: "Codex picks",
    available: true,
    ...efforts,
    supportsFast: true,
    today: "Garden Large",
  },
  {
    provider: "codex",
    id: "garden-large",
    name: "Garden Large",
    available: true,
    ...efforts,
    supportsFast: true,
  },
  {
    provider: "codex",
    id: "garden-small",
    name: "Garden Small",
    available: true,
    levels: [],
    defaultLevel: null,
    supportsFast: false,
  },
];
const stamp = { gatewayId: "engine", target: 1 };
const read = { ...stamp, connectedAt: 12 };
const own: Task = {
  key: "task-1",
  botId: bot.id,
  sessionId: "task-1",
  title: "Water the beds",
  preview: null,
  updatedAt: 1,
  status: "idle",
  unread: false,
  inheritedModel: "codex/default",
  fast: { mode: false, from: "none" },
};
const small: Task = { ...own, modelOverride: "codex/garden-small" };

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
});

async function picker(
  task: Task,
  engine = true,
  models = MODELS,
  modelChoice?: BotBinding["modelChoice"],
  who = bot,
  subscription?: CatalogModel[],
) {
  const store = createStore<ClawtrateState>({
    ...initialState,
    connection: {
      ...initialState.connection,
      ...read,
      status: "connected" as const,
      canOperate: true,
      ...(engine && { engine: true as const }),
    },
    discovery: { ...initialState.discovery, botsRead: read, tasksRead: read },
    accounts: {
      ...initialState.accounts,
      models,
      ...(modelChoice && {
        bindings: [{ botId: bot.id, provider: "codex", modelChoice } as BotBinding],
      }),
      ...(subscription && {
        accounts: [{ id: "codex:work", provider: "codex", models: subscription } as GatewayAccount],
        bindings: [{ botId: who.id, provider: "codex", account: "codex:work" } as BotBinding],
      }),
    },
    bots: [who],
    tasksByBot: { [bot.id]: [task] },
  });
  const send = vi.fn(async (command: BridgeCommand): Promise<unknown> => {
    if (command.type === "listTaskFiles")
      return { key: task.key, files: [], omitted: 0, checkedAt: 5 };
    if (command.type === "listTaskModels")
      return { status: "ready", models: subscription ?? models };
    if (command.type === "setTaskModel")
      return { at: 5, patch: command.patch, previousEffort: null };
    throw new Error(`unexpected ${command.type}`);
  });
  const runtime = {
    client: { store, readProfileSettings: async () => ({ fast: false }) },
    send,
    redact: (text: string) => text,
  };
  useRuntime.mockReturnValue(runtime);
  function Screen() {
    const { connection } = useSyncExternalStore(store.subscribe, store.get);
    return createElement(TaskModel, {
      open: true,
      task,
      bot: who,
      opened: stamp,
      connection,
      waiting: false,
      onSaved: () => {},
    });
  }
  await act(async () => {
    view = create(
      createElement(ThemeContext.Provider, { value: themeFor("dark") }, createElement(Screen)),
    );
  });
  return { send, runtime };
}

const byId = (id: string) =>
  view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const textOf = (node: ReactTestInstance): string =>
  node.children.map((each) => (typeof each === "string" ? each : textOf(each))).join("");
const words = () => textOf(view!.root);
const sections = () =>
  view!.root.findAllByType("Section" as never).map((each) => each.props.title as unknown);
const label = (node: ReactTestInstance) => modifierOf(node.props, "accessibilityLabel");
const checked = (node: ReactTestInstance) =>
  ((modifierOf(node.props, "accessibilityAddTraits") as string[] | undefined) ?? []).includes(
    "isSelected",
  );
const choices = () => byId("task-model-choice").map(label);
const choicesIn = (node: ReactTestInstance) =>
  node.findAll(
    (each) => typeof each.type === "string" && each.props.testID === "task-model-choice",
  );

it("#3775: lists the agent's models by name, Codex picks first with what it runs today, and How hard it thinks", async () => {
  await picker(own);
  expect(sections()).toContain("How hard it thinks");
  expect(choices()).toEqual(["Codex picks, Garden Large today", "Garden Large", "Garden Small"]);
  expect(words()).not.toContain("garden-");
  // The default row is checked, and no other row says "picks".
  expect(byId("task-model-choice").map(checked)).toEqual([true, false, false]);
  expect(words().match(/ picks/g)).toHaveLength(1);
  // Its efforts, and the button back to the bot's own by the bot's name.
  expect(byId("task-effort-choice").map((each) => textOf(each))).toEqual(["Low", "Medium", "High"]);
  expect(byId("task-model-inherit")[0]!.props.label).toBe("Use Ada's own");
});

it("saves a model alone, by its name, and the bot's own model as the bot's choice again", async () => {
  const first = await picker(own);
  await act(async () => byId("task-model-choice")[2]!.props.onPress({ nativeEvent: {} }));
  expect(first.send).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "setTaskModel", patch: { model: "codex/garden-small" } }),
  );
  expect(modelChanges(first.runtime).get().at(-1)?.text).toBe(
    "Model changed to Garden Small · from the next turn",
  );
  await act(async () => view?.unmount());
  const back = await picker(small);
  await act(async () => byId("task-model-choice")[0]!.props.onPress({ nativeEvent: {} }));
  expect(back.send).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "setTaskModel", patch: { model: null } }),
  );
  expect(modelChanges(back.runtime).get().at(-1)?.text).toBe(
    "Back to Ada's own model · from the next turn",
  );
});

it.each([
  { id: "garden-work", name: "Garden Work" },
  { id: "garden-small", name: "Garden Compact" },
])("#1383: the chat and Task info use the subscription's name for $id", async (model) => {
  const listed = [MODELS[0]!, { ...MODELS[2]!, ...model }];
  const { runtime } = await picker(own, true, MODELS, undefined, bot, listed);
  expect(choices()[1]).toBe(model.name);
  await act(async () => byId("task-model-choice")[1]!.props.onPress({ nativeEvent: {} }));
  const change = modelChanges(runtime).get().at(-1)!;
  expect(change.text).toBe(`Model changed to ${model.name} · from the next turn`);
  expect(change.patch.model).toBe(`codex/${model.id}`);
  const task = { ...own, modelOverride: change.patch.model! };
  expect(await taskInfoModel(runtime.client.store.get(), task)).toBe(`Model, ${model.name}`);
});

it("#1383: Task info keeps the picker's name for a chat model the subscription no longer lists", async () => {
  const { runtime } = await picker(small, true, MODELS, undefined, bot, MODELS.slice(0, 2));
  expect(label(byId("task-model-current")[0]!)).toBe("Garden Small");
  expect(await taskInfoModel(runtime.client.store.get(), small)).toBe("Model, Garden Small");
});

it.each([
  {
    change: "a model",
    press: () => byId("task-model-choice")[2]!,
    error: new Error("The bot was changed on another device."),
    said: "Couldn't change the model: The bot was changed on another device.",
  },
  {
    change: "an effort",
    press: () => byId("task-effort-choice")[2]!,
    error: Object.assign(new Error("No answer."), { name: "OutcomeUnknownError" }),
    said: "Couldn't confirm the change to how hard it thinks",
  },
])(
  "#1383: $change change that didn't go through is said in the chat once its page is closed",
  async ({ press, error, said }) => {
    const { send, runtime } = await picker(own);
    const answer = Promise.withResolvers<unknown>();
    send.mockImplementationOnce(() => answer.promise);
    await act(async () => press().props.onPress({ nativeEvent: {} }));
    await act(async () => view!.unmount());
    expect(modelChanges(runtime).get()).toEqual([]);
    await act(async () => answer.reject(error));
    const kept = changesHere(modelChanges(runtime).get(), own as TaskModelTarget, stamp);
    expect(kept.map((change) => change.text)).toEqual([said]);
    expect(AccessibilityInfo.announceForAccessibilityWithOptions).not.toHaveBeenCalledWith(said, {
      queue: true,
    });
    // In the engine's time, just after the last it said of the task.
    expect(kept[0]!.at).toBe(own.updatedAt! + 1);
  },
);

it("#1383: a refused model change is said on its own page while that is open, and not in the chat too", async () => {
  const { send, runtime } = await picker(own);
  send.mockImplementationOnce(() => Promise.reject(new Error("Not this one.")));
  await act(async () => byId("task-model-choice")[2]!.props.onPress({ nativeEvent: {} }));
  expect(words()).toContain("Not this one.");
  expect(modelChanges(runtime).get()).toEqual([]);
});

/** The task's own Model page, on its row in the store, and its connection as it goes and comes back. */
async function modelPage(task: Task) {
  const { send, runtime } = await picker(task);
  const { store } = runtime.client;
  const Info = () => {
    const state = useSyncExternalStore(store.subscribe, store.get);
    return createElement(TaskInfo, {
      ...{ state, task: state.tasksByBot[bot.id]![0]!, bot, opened: stamp, transcript: undefined },
      ...{ onClose: () => {}, left: 0, onPreviewChat: undefined, model: "task" as const },
    });
  };
  const theme = { value: themeFor("dark") };
  await act(async () =>
    view!.update(createElement(ThemeContext.Provider, theme, createElement(Info))),
  );
  /** With `row`, what the list read then says of the task. */
  const now = (status: "connected" | "reconnecting", connectedAt: number, row?: Task) =>
    act(async () =>
      store.update((state) => ({
        ...state,
        connection: { ...state.connection, status, connectedAt },
        discovery: { ...state.discovery, tasksRead: { ...stamp, connectedAt } },
        ...(row && { tasksByBot: { [bot.id]: [row] } }),
      })),
    );
  const again = () => view!.root.findAll((node) => node.props.label === "Try again");
  return { send, now, again };
}

it.each(["before", "after"])(
  "#1383: the Model page says why a change didn't go through, its answer coming %s the connection goes, and offers it again once back",
  async (order) => {
    const { send, now, again } = await modelPage(own);
    const answer = Promise.withResolvers<unknown>();
    send.mockImplementationOnce(() => answer.promise);
    await act(async () => byId("task-model-choice")[2]!.props.onPress({ nativeEvent: {} }));
    const refuse = () => act(async () => answer.reject(new Error("Not this one.")));
    if (order === "before") await refuse();
    await now("reconnecting", 12);
    if (order === "after") await refuse();
    expect(byId("task-model-choice")).toEqual([]);
    expect(words()).toContain("Waiting for the chat to reconnect.");
    const said = "Couldn't change the model: Not this one.";
    expect(words()).toContain(said);
    expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenLastCalledWith(
      order === "after" ? said : "Not this one.",
      { queue: true },
    );
    await now("connected", 13);
    expect(words()).not.toContain("Waiting for the chat to reconnect.");
    expect(words()).toContain("Not this one.");
    await act(async () => again()[0]!.props.onPress({ nativeEvent: {} }));
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "setTaskModel", patch: { model: "codex/garden-small" } }),
    );
    expect(words()).not.toContain("Not this one.");
  },
);

it("#1383: while the chat waits to reconnect, everything the Model page says scrolls, why a change failed first", async () => {
  const { send, now } = await modelPage(own);
  send.mockImplementationOnce(() => Promise.reject(new Error("Not this one.")));
  await act(async () => byId("task-model-choice")[2]!.props.onPress({ nativeEvent: {} }));
  await now("reconnecting", 12);
  const page = byId("task-model-page")[0]!;
  const list = page.findByType("List" as never);
  const said = "Couldn't change the model: Not this one.";
  expect(textOf(list)).toBe(`${said}Waiting for the chat to reconnect.`);
  // Only its title stands above the list: what else did left the list no room at the largest text.
  expect(textOf(page)).toBe(`Model${textOf(list)}`);
});

it("#1383: a change still on its way when the connection is replaced holds none of the new one's choices", async () => {
  const { send, now } = await modelPage(own);
  send.mockImplementationOnce(() => new Promise(() => {}));
  await act(async () => byId("task-model-choice")[2]!.props.onPress({ nativeEvent: {} }));
  const held = () => byId("task-model-choice").map((row) => modifierOf(row.props, "disabled"));
  expect(held()).toEqual([true, true, true]);
  await now("connected", 13);
  expect(held()).toEqual([false, false, false]);
});

const press = (id: string, at: number) => byId(id)[at]!.props.onPress({ nativeEvent: {} });
it.each<[string, () => void, Partial<Task>, boolean]>([
  ["model", () => press("task-model-choice", 2), { modelOverride: "codex/garden-small" }, true],
  ["effort", () => press("task-effort-choice", 2), { effort: "high" }, true],
  [
    "fast mode",
    () => byId("task-fast-mode")[0]!.props.onIsOnChange(true),
    { fast: { mode: true, from: "task", own: true } },
    false,
  ],
])(
  "#1383: a change of the %s whose answer was lost has no reason on its page once the row shows it, and keeps it while the row doesn't",
  async (_, change, made, offered) => {
    const reason = "The engine didn't confirm it.";
    for (const taken of [true, false]) {
      const { send, now, again } = await modelPage(own);
      const answer = Promise.withResolvers<unknown>();
      send.mockImplementationOnce(() => answer.promise);
      await act(async () => change());
      await now("reconnecting", 12);
      const lost = Object.assign(new Error(reason), { name: "OutcomeUnknownError" });
      await act(async () => answer.reject(lost));
      expect(words()).toContain("Couldn't confirm the change to ");
      await now("connected", 13, taken ? { ...own, ...made } : own);
      expect(words().includes(reason)).toBe(!taken);
      expect(again().length > 0).toBe(!taken && offered);
      // Gone for good: another device's change since brings no reason back.
      if (taken) await now("connected", 13, own);
      expect(words().includes(reason)).toBe(!taken);
      await act(async () => view!.unmount());
    }
  },
);

it("#1383: a bot's Model page lists the models of the computer the bot works on", async () => {
  const there = [{ ...MODELS[2]!, id: "garden-shed", name: "Garden Shed" }];
  await botPage({}, true, MODELS, { ...bot, worksOn: "studio" }, [
    { id: "studio", models: there } as WorkMachine,
  ]);
  expect(choices()).toEqual(["Garden Shed"]);
});

async function taskInfoModel(state: ClawtrateState, task: Task) {
  await act(async () => {
    view!.update(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(TaskInfo, {
          state,
          task,
          bot,
          opened: stamp,
          transcript: undefined,
          onClose: () => {},
          left: 0,
          onPreviewChat: undefined,
        }),
      ),
    );
  });
  return byId("task-model-row")[0]!.props.accessibilityLabel;
}

it("shows no Effort and no fast switch for a model that reports neither", async () => {
  await picker(small);
  expect(byId("task-model-choice").map(checked)).toEqual([false, false, true]);
  expect(byId("task-effort-choice")).toHaveLength(0);
  expect(words()).not.toContain("How hard it thinks");
  expect(sections()).not.toContain("How hard it thinks");
  expect(byId("task-fast-mode")).toHaveLength(0);
});

it("keeps a gateway's words: its ids, its provider and Not offered", async () => {
  await picker(small, false);
  expect(choices()).toEqual(["default", "garden-large", "garden-small"]);
  expect(sections()).toEqual(["Codex", "How hard it thinks", undefined]);
  expect(words()).toContain("Not offered");
});

it("names the Model row's model on the engine, with the task's own effort", () => {
  expect(taskModelSummary(own, "Ada", undefined, MODELS)).toBe("Codex picks");
  expect(taskModelSummary({ ...small, effort: "medium" }, "Ada", undefined, MODELS)).toBe(
    "Garden Small · Medium",
  );
  // On a gateway the bot's own takes the bot's name.
  expect(taskModelSummary({}, "Ada")).toBe("Ada's own");
});

it("#3451: a task's models and efforts are rows of the system's grouped list, the checkmark on the one set; a choice sends its patch and a save holds every row", async () => {
  const off = { ...MODELS[2]!, id: "garden-tiny", name: "Garden Tiny", available: false };
  const { send } = await picker({ ...own, effort: "low" }, true, [...MODELS, off]);
  const list = view!.root.findByType("List" as never);
  expect(modifierOf(list.props, "listStyle")).toBe("insetGrouped");
  expect(modifierOf(list.props, "tint")).toBe(themeFor("dark").c.accent);
  expect(modifierOf(list.props, "background")).toBe(themeFor("dark").c.bg);
  expect(choices()).toEqual([
    "Codex picks, Garden Large today",
    "Garden Large",
    "Garden Small",
    "Garden Tiny, Not available",
  ]);
  const marks = (id: string) =>
    byId(id).map((row) => row.findAllByType("Image" as never).map((each) => each.props.systemName));
  expect(marks("task-model-choice")).toEqual([["checkmark"], [], [], []]);
  expect(sections()).toEqual([undefined, "How hard it thinks", undefined, undefined]);
  expect(byId("task-effort-choice").map(label)).toEqual(["Low", "Medium", "High"]);
  expect(byId("task-effort-choice").map(checked)).toEqual([true, false, false]);
  expect(marks("task-effort-choice")).toEqual([["checkmark"], [], []]);
  const held = (node: ReactTestInstance) => modifierOf(node.props, "disabled");
  expect(byId("task-model-choice").map(held)).toEqual([false, false, false, true]);
  expect(held(byId("task-model-inherit")[0]!)).toBe(false);

  // A choice gives the system's selection tap and sends its level; until it is answered every
  // row is held.
  const answer = Promise.withResolvers<unknown>();
  send.mockImplementationOnce(() => answer.promise);
  const taps = vi.mocked(Haptics.selectionAsync).mock.calls.length;
  await act(async () => byId("task-effort-choice")[2]!.props.onPress({ nativeEvent: {} }));
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "setTaskModel", patch: { thinkingLevel: "high" } }),
  );
  expect(vi.mocked(Haptics.selectionAsync).mock.calls.length).toBe(taps + 1);
  expect(textOf(byId("task-model-saving")[0]!)).toBe("Saving…");
  expect([...byId("task-model-choice"), ...byId("task-effort-choice")].map(held)).toEqual(
    Array(7).fill(true),
  );
  expect(held(byId("task-model-inherit")[0]!)).toBe(true);
  await act(async () =>
    answer.resolve({ at: 5, patch: { thinkingLevel: "high" }, previousEffort: "low" }),
  );
});

it("#3451: the bot's own model and effort leave Use Ada's own held", async () => {
  await picker(own);
  expect(modifierOf(byId("task-model-inherit")[0]!.props, "disabled")).toBe(true);
});

it("#5230: a bot's model that doesn't count is not chosen in a chat's menu, unless the chat has one of its own, and choosing it again saves it", async () => {
  const old: Task = { ...own, inheritedModel: "codex/garden-large" };
  const { send } = await picker(old, true, MODELS, "needed");
  expect(choices()).toEqual(["Garden Large", "Garden Small"]);
  expect(byId("task-model-choice").map(checked)).toEqual([false, false]);
  expect(byId("task-model-current")).toHaveLength(0);
  await act(async () => byId("task-model-choice")[0]!.props.onPress({ nativeEvent: {} }));
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "setTaskModel", patch: { model: "codex/garden-large" } }),
  );
  await act(async () => view?.unmount());
  await picker({ ...old, modelOverride: "codex/garden-small" }, true, MODELS, "needed");
  expect(byId("task-model-choice").map(checked)).toEqual([false, true]);
});

it("#5230: what the agent picks itself is no choice where the bot's model has to be chosen, and stays where the agent picks one", async () => {
  const large: Task = { ...own, inheritedModel: "codex/garden-large" };
  await picker(large, true, MODELS, "made");
  expect(choices()).toEqual(["Garden Large", "Garden Small"]);
  expect(byId("task-model-choice").map(checked)).toEqual([true, false]);
  await act(async () => view?.unmount());
  await picker(large);
  expect(choices()).toEqual(["Codex picks, Garden Large today", "Garden Large", "Garden Small"]);
  expect(byId("task-model-choice").map(checked)).toEqual([false, true, false]);
});

it("#5230: Use Ada's own is gone while the bot needs a model chosen, but for an effort of the chat's own alone, and stays otherwise", async () => {
  const shown = async (task: Task, choice?: "made" | "needed") => {
    await picker(task, true, MODELS, choice);
    const found = byId("task-model-inherit").length === 1;
    await act(async () => view?.unmount());
    return found;
  };
  expect(await shown(small, "needed")).toBe(false);
  expect(await shown(own, "needed")).toBe(false);
  expect(await shown({ ...own, effort: "low" }, "needed")).toBe(true);
  expect(await shown(small, "made")).toBe(true);
  expect(await shown(small)).toBe(true);
});

/** A bot's own Model page, on Garden Large with `binding`; `manage` false: who may not change bots. */
async function botPage(
  binding: Partial<BotBinding>,
  manage = true,
  models = MODELS,
  who = bot,
  workMachines?: WorkMachine[],
) {
  const store = createStore({
    ...initialState,
    connection: {
      ...initialState.connection,
      ...read,
      status: "connected" as const,
      canManage: manage,
      engine: true as const,
    },
    discovery: { ...initialState.discovery, botsRead: read },
    accounts: {
      ...initialState.accounts,
      models,
      bindings: [
        {
          botId: bot.id,
          provider: "codex",
          model: "garden-large",
          account: "codex:default",
          effort: null,
          ...binding,
        } as BotBinding,
      ],
    },
    bots: [bot],
    ...(workMachines && { workMachines }),
  });
  const send = vi.fn(async (_command: BridgeCommand) => {});
  const onSaved = vi.fn();
  useRuntime.mockReturnValue({ client: { store }, send, redact: (text: string) => text });
  function Screen() {
    const state = useSyncExternalStore(store.subscribe, store.get);
    return createElement(BotModel, { bot: who, state, shown: manage ? read : null, onSaved });
  }
  await act(async () => {
    view = create(
      createElement(ThemeContext.Provider, { value: themeFor("dark") }, createElement(Screen)),
    );
  });
  const choose = (name: string) =>
    act(async () =>
      byId("task-model-choice")
        .find((row) => label(row) === name)!
        .props.onPress({ nativeEvent: {} }),
    );
  return { send, onSaved, choose };
}

it("#5230: a bot's Model page ticks no model while the bot's doesn't count where it runs, offers no \"… picks\" where one has to be chosen, and choosing it again saves it", async () => {
  const needed = await botPage({ modelChoice: "needed" });
  expect(choices()).toEqual(["Garden Large", "Garden Small"]);
  expect(byId("task-model-choice").map(checked)).toEqual([false, false]);
  expect(byId("task-model-current")).toHaveLength(0);
  await needed.choose("Garden Large");
  expect(needed.send).toHaveBeenCalledWith(
    expect.objectContaining({ type: "setBotModel", model: "garden-large" }),
  );
  await act(async () => view?.unmount());
  const made = await botPage({ modelChoice: "made" });
  expect(byId("task-model-choice").map(checked)).toEqual([true, false]);
  // The one ticked is the bot's already: nothing to send.
  await made.choose("Garden Large");
  expect(made.send).not.toHaveBeenCalled();
  expect(made.onSaved).toHaveBeenCalledOnce();
  await act(async () => view?.unmount());
  await botPage({});
  expect(choices()).toEqual(["Codex picks, Garden Large today", "Garden Large", "Garden Small"]);
  expect(byId("task-model-choice").map(checked)).toEqual([false, true, false]);
});

it("#5230: a model chosen on a bot's Model page is sent as the Mac's menu sends it, with the bot's effort where the model offers it, else the model's own", async () => {
  const { send, onSaved, choose } = await botPage({ model: "garden-small", effort: "high" });
  await choose("Garden Large");
  expect(send).toHaveBeenLastCalledWith({
    type: "setBotModel",
    botId: bot.id,
    model: "garden-large",
    effort: "high",
    shownEffort: "high",
    stamp,
  });
  expect(onSaved).toHaveBeenCalledOnce();
  await act(async () => view?.unmount());
  const other = await botPage({ effort: "max" });
  await other.choose("Codex picks, Garden Large today");
  expect(other.send).toHaveBeenLastCalledWith(
    expect.objectContaining({ model: "default", effort: "medium", shownEffort: "max" }),
  );
  await other.choose("Garden Small");
  expect(other.send).toHaveBeenLastCalledWith(
    expect.objectContaining({ model: "garden-small", effort: null }),
  );
});

it("#5230: a bot's Model page holds every model for someone who may not change bots", async () => {
  const { send, choose } = await botPage({}, false);
  expect(byId("task-model-choice").map((row) => modifierOf(row.props, "disabled"))).toEqual([
    true,
    true,
    true,
  ]);
  await choose("Garden Small");
  expect(send).not.toHaveBeenCalled();
});

it("#5230: under a bot's models, one grey note says which chats run on its model; a chat's Model page has none", async () => {
  await botPage({});
  const [note, ...more] = byId("model-choices-note");
  expect(more).toHaveLength(0);
  expect(textOf(note!)).toBe("For new chats, and for chats without a model of their own.");
  expect(textOf(note!)).toBe(BOT_MODEL_NOTE);
  expect(modifierOf(note!.findByType("Text" as never).props, "foregroundStyle")).toBe(
    themeFor("dark").c["text-muted"],
  );
  // The footer of the models' section: under them, not one of them.
  const sections = view!.root
    .findAllByType("Section" as never)
    .filter((each) => each.findAll((inner) => inner === note).length > 0);
  expect(sections).toHaveLength(1);
  expect(choicesIn(sections[0]!)).toHaveLength(3);
  await act(async () => view?.unmount());
  await picker(own);
  expect(byId("model-choices-note")).toHaveLength(0);
  expect(words()).not.toContain(BOT_MODEL_NOTE);
});

it("#1649: every group of rows on a chat's and a bot's Model page sits on the app's card colour, as the profile's", async () => {
  const card = themeFor("dark").c["bg-bubble"];
  const cards = () =>
    view!.root
      .findAllByType("Section" as never)
      .map((each) => modifierOf(each.props, "listRowBackground"));
  // The models, How hard it thinks, the fast switch and Use Ada's own.
  await picker({ ...own, effort: "low" });
  expect(cards()).toEqual(Array(4).fill(card));
  await act(async () => view?.unmount());
  await botPage({});
  expect(cards()).toEqual([card]);
});

/** The agent's models where its default runs a free model today, and one more of them is listed. */
const NOTED: CatalogModel[] = [
  { ...MODELS[0]!, note: "Free. The model's maker may use your chats." },
  MODELS[1]!,
  MODELS[2]!,
  {
    ...MODELS[2]!,
    id: "big-pickle",
    name: "Big Pickle",
    note: "Free. Its maker may use your chats.",
  },
];
/** Each model row's lines: its name, then the grey one under it, if any. */
const rowLines = () =>
  byId("task-model-choice").map((row) =>
    row.findAllByType("Text" as never).map((each) => textOf(each)),
  );

it("#5406: a model with a note shows it under its name, in grey, in a chat's Model list and a bot's", async () => {
  const shown = [
    ["Codex picks", "Garden Large today · Free. The model's maker may use your chats."],
    ["Garden Large"],
    ["Garden Small"],
    ["Big Pickle", "Free. Its maker may use your chats."],
  ];
  await picker(own, true, NOTED);
  expect(rowLines()).toEqual(shown);
  const line = byId("task-model-choice")[3]!.findAllByType("Text" as never)[1]!;
  expect(modifierOf(line.props, "foregroundStyle")).toBe(themeFor("dark").c["text-muted"]);
  await act(async () => view?.unmount());
  await botPage({}, true, NOTED);
  expect(rowLines()).toEqual(shown);
});

it("#5406: a model without a note has no line under its name beside one that has", async () => {
  await picker(small, true, NOTED);
  expect(rowLines().map((lines) => lines.length)).toEqual([2, 1, 1, 2]);
  await act(async () => view?.unmount());
  await botPage({ modelChoice: "made" }, true, NOTED);
  expect(rowLines()).toEqual([
    ["Garden Large"],
    ["Garden Small"],
    ["Big Pickle", "Free. Its maker may use your chats."],
  ]);
});

it("#5406: VoiceOver reads a model's note after its name, in a chat's Model list and a bot's", async () => {
  const spoken = [
    "Codex picks, Garden Large today · Free. The model's maker may use your chats.",
    "Garden Large",
    "Garden Small",
    "Big Pickle, Free. Its maker may use your chats.",
  ];
  await picker(own, true, NOTED);
  expect(choices()).toEqual(spoken);
  await act(async () => view?.unmount());
  await botPage({}, true, NOTED);
  expect(choices()).toEqual(spoken);
});

it("#5922: a bot's profile reads its effort and its model's efforts from the subscription it runs on, not its agent's list", async () => {
  // The subscription's own list has Garden Large with one effort and no fast mode.
  const listed = { ...MODELS[1]!, levels: ["high"], defaultLevel: "high", supportsFast: false };
  const engine = {
    state: {
      ...initialState,
      connection: { ...initialState.connection, ...read, status: "connected", engine: true },
      bots: [bot],
      accounts: {
        ...initialState.accounts,
        models: MODELS,
        accounts: [{ id: "codex:work", provider: "codex", models: [listed] } as GatewayAccount],
        bindings: [{ botId: bot.id, provider: "codex", account: "codex:work" } as BotBinding],
      },
    },
    bot: () => ({ id: bot.id, agent: "codex", model: "garden-large", effort: null, fast: false }),
  } as unknown as EngineClient;
  const reads = engineProfile(engine);
  expect((await reads.readProfileSettings(bot.id, stamp)).effort.text).toBe("high");
  expect(
    await reads.readProfileModel(bot.id, stamp, {
      provider: "codex",
      model: "garden-large",
      account: null,
    }),
  ).toMatchObject({ levels: ["high"], supportsFast: false });
});

it("#5922: for a bot with Google access, a model it can't use with it is held in its Model list and a chat's, saying why", async () => {
  const why = "Only bots on some models can use your Google account.";
  const google = { ...bot, google: { choice: why } };
  const held = { ...MODELS[2]!, noGoogle: true as const };
  const models = [MODELS[0]!, MODELS[1]!, held];
  const off = (node: ReactTestInstance) => modifierOf(node.props, "disabled");
  const shown = ["Codex picks, Garden Large today", "Garden Large", `Garden Small, ${why}`];
  await botPage({}, true, models, google);
  expect(choices()).toEqual(shown);
  expect(byId("task-model-choice").map(off)).toEqual([false, false, true]);
  await act(async () => view?.unmount());
  await picker(own, true, models, undefined, google);
  expect(choices()).toEqual(shown);
  expect(byId("task-model-choice").map(off)).toEqual([false, false, true]);
});
