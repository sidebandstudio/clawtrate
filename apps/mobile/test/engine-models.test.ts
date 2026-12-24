// A task's model on the engine: each model by the name its agent's list gives it, never its id;
// the agent's default first, saying what it runs today; Effort only where the model reports one;
// the bot's own model by the bot's name.
import {
  createStore,
  initialState,
  type BotBinding,
  type BridgeCommand,
  type CatalogModel,
  type Bot,
  type Task,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import * as Haptics from "expo-haptics";
import { afterEach, expect, it, vi } from "vitest";
import { modelChanges, taskModelSummary } from "../src/presentation/task-model.ts";
import { TaskModel } from "../src/screens/TaskModel.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";

const { useRuntime } = vi.hoisted(() => ({ useRuntime: vi.fn() }));
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibilityWithOptions: vi.fn() },
  Pressable: "Pressable",
  Switch: "Switch",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1, scale: 3 }),
}));
vi.mock("../src/runtime.ts", () => ({ useRuntime }));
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
) {
  const store = createStore({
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
    },
    bots: [bot],
    tasksByBot: { [bot.id]: [task] },
  });
  const send = vi.fn(async (command: BridgeCommand): Promise<unknown> => {
    if (command.type === "listTaskModels") return { status: "ready", models };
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
      task,
      bot,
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
