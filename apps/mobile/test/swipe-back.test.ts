import { Animated } from "react-native";
import { createStore, gatewayStamp, initialState, type Bot, type Task } from "@clawtrate/core";
import { createElement, useContext, useState, type ComponentProps } from "react";
import { act, create, type ReactTestRenderer, type ReactTestInstance } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDrafts } from "../src/drafts.ts";
import { memoryStorage } from "./fixtures/waits.ts";
import { App } from "../src/App.tsx";
import { SwipeBack } from "../src/components/SwipeBack.tsx";
import { ThreadLinksContext } from "../src/thread-links.ts";
import type { Tap } from "../src/host/push.ts";
import type { WindowShape } from "../src/presentation/panes.ts";
import { backOffset, endsBack, isBackSwipe } from "../src/presentation/swipe.ts";
import type { Chat } from "../src/screens/Chat.tsx";
import type { Home } from "../src/screens/Home.tsx";
import type { BotProfile } from "../src/screens/BotProfile.tsx";
import type { BotTasks } from "../src/screens/BotTasks.tsx";
import type { ConversationList } from "../src/screens/ConversationList.tsx";
import type { Search } from "../src/screens/Search.tsx";
import type { NewTask } from "../src/screens/NewTask.tsx";
import type { Routines } from "../src/screens/Routines.tsx";
import { startSwipe, swipeHandlers } from "./swipe-back-native.ts";

const drafts = createDrafts(memoryStorage());
const work = { follow: vi.fn(), unfollow: vi.fn() };
const client = { store: createStore(initialState) };

const native = vi.hoisted(() => ({
  shape: null as WindowShape | null,
  reduce: true,
  read: vi.fn(),
  gateways: [] as { url: string }[],
  appChanged: null as ((status: string) => void) | null,
  cancelSetup: vi.fn(async () => {}),
  /** The notification tap that launched the app, and the one listening for taps since. */
  launchTap: null as Tap | null,
  tapped: null as ((tap: Tap) => void) | null,
}));

vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  StatusBar: "StatusBar",
  AppState: {
    currentState: "active",
    addEventListener: (_: string, callback: (status: string) => void) => {
      native.appChanged = callback;
      return {
        remove: () => {
          native.appChanged = null;
        },
      };
    },
  },
  useColorScheme: () => "light",
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => native.reduce,
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaProvider: "SafeAreaProvider" }));
vi.mock("../src/reads-store.ts", () => ({ READS_STORE: {} }));
vi.mock("../src/reads.ts", () => ({ usePhoneReads: () => ({ seen: {}, onRead: native.read }) }));
vi.mock("../src/runtime.ts", async () => ({
  RuntimeContext: (await import("react")).createContext(null),
  shownRuntime: (() => {
    const shown = {};
    return { get: () => shown, subscribe: () => () => {} };
  })(),
  useRuntime: (() => {
    const setupCodes = { cancel: native.cancelSetup };
    const taps = {
      launched: () => native.launchTap,
      listen: (listener: (tap: Tap) => void) => {
        native.tapped = listener;
        return () => {
          native.tapped = null;
        };
      },
    };
    return () => ({
      client,
      ...(client.store.get().connection.engine && {
        engine: true,
        drafts,
        work,
        redactExcerpt: (s: string) => s,
        arrangements: { get: () => null },
      }),
      setupCodes,
      taps,
      gateways: { store: { entries: () => native.gateways, subscribe: () => () => {} } },
    });
  })(),
  useClawtrateState: () => client.store.get(),
}));
vi.mock("../src/window-shape.tsx", () => ({
  WindowShapeProvider: "WindowShapeProvider",
  useWindowShape: () => native.shape,
}));
vi.mock("../src/screens/Connect.tsx", () => ({
  Address: "Address",
  Pairing: "Pairing",
  Protocol: "Protocol",
  Setup: "Setup",
  SetupCodeEntry: "SetupCodeEntry",
  Welcome: "Welcome",
}));
vi.mock("../src/screens/Settings.tsx", () => ({ Settings: "Settings" }));
vi.mock("../src/screens/NewBot.tsx", () => ({ NewBotSheet: "NewBotSheet" }));
vi.mock("../src/components/BotCopy.tsx", async (load) => ({
  ...(await load<object>()),
  ImportSheet: "ImportSheet",
}));
vi.mock("../src/screens/Gateways.tsx", () => ({
  GatewayFeedback: "GatewayFeedback",
  GatewaysPage: "GatewaysPage",
  useGatewayStatus: () => ({ loading: false, problem: null }),
}));
vi.mock("../src/components/ui.tsx", () => ({ Button: "Button" }));
vi.mock("../src/components/icons.tsx", () => ({ ChevronIcon: "ChevronIcon" }));
vi.mock("../src/screens/Home.tsx", () => ({
  Home: ({
    work,
    firstBot,
    besideChat,
    selectedKey,
    onOpenBeside,
    onOpenBot,
    onNewBot,
    onSearch,
    onNewTask,
    onProfile,
  }: ComponentProps<typeof Home>) =>
    createElement("Home", {
      onPress: () => onOpenBot("spruce"),
      work,
      firstBot,
      besideChat,
      selectedKey,
      onOpenBeside,
      onNewBot,
      onSearch,
      onNew: () => onNewTask("spruce"),
      onProfile: () => onProfile("spruce"),
    }),
}));
vi.mock("../src/screens/BotTasks.tsx", () => ({
  BotTasks: ({
    onOpenTask,
    onOpenMain,
    onBack,
    onRoutines,
    onProfile,
    openKey,
  }: ComponentProps<typeof BotTasks>) =>
    createElement("BotTasks", {
      onPress: () => onOpenTask(first.key),
      onOpenMain,
      onBack,
      onRoutines,
      onProfile,
      openKey,
    }),
}));
vi.mock("../src/screens/ConversationList.tsx", () => ({
  ConversationList: ({
    selectedKey,
    onOpen,
    onBack,
    onTaskGone,
  }: ComponentProps<typeof ConversationList>) =>
    createElement("ConversationList", {
      selectedKey,
      onBack,
      onTaskGone,
      onPress: () => onOpen({ key: first.key, botId: first.botId }),
      onOpenMain: () => onOpen({ key: mainKey, botId: first.botId }),
    }),
}));
vi.mock("../src/screens/BotProfile.tsx", () => ({
  BotProfile: ({
    left,
    visible,
    preview,
    onBack,
    onFiles,
    onRoutines,
    onUsage,
  }: ComponentProps<typeof BotProfile>) =>
    createElement(
      SwipeBack,
      { page: "profile", left, preview, onBack: visible ? onBack : undefined, children: null },
      createElement("BotProfile", { onBack, onFiles, onRoutines, onUsage }),
    ),
  ProfileUsage: "ProfileUsage",
}));
vi.mock("../src/screens/TaskInfo.tsx", () => ({ TaskInfo: "TaskInfo" }));
vi.mock("../src/screens/Chat.tsx", () => ({
  Chat: ({
    task,
    covered = false,
    onBack,
    backSwipe,
    onOpenTask,
    setupAsk,
    onTasks,
    onInfo,
    sidebar,
  }: ComponentProps<typeof Chat>) => {
    const [place] = useState(() => ({}));
    const links = useContext(ThreadLinksContext);
    return createElement(
      SwipeBack,
      { ...backSwipe!, onBack: covered ? undefined : onBack, children: null },
      createElement("Chat", {
        name: task.key,
        setupAsk,
        place,
        covered,
        onTasks,
        onInfo: () => onInfo?.(gatewayStamp(client.store.get().connection)),
        onFile: () =>
          onInfo?.(gatewayStamp(client.store.get().connection), {
            source: "attachment",
            name: "Notes.md",
            mimeType: "text/markdown",
            size: 2,
            artifactId: "notes",
            drawnOn: { ...gatewayStamp(client.store.get().connection), connectedAt: 1 },
          }),
        sidebarHidden: sidebar?.hidden,
        onToggleSidebar: sidebar?.toggle,
        onTaskLink: links?.open,
        onPress: () => onOpenTask?.({ key: second.key, botId: second.botId, runId: null }),
      }),
    );
  },
  NoChat: "NoChat",
}));
vi.mock("../src/screens/NewTask.tsx", () => ({
  NewTask: ({ onBack }: ComponentProps<typeof NewTask>) => createElement("NewTask", { onBack }),
}));
vi.mock("../src/screens/Search.tsx", () => ({
  Search: ({ covered, onOpen }: ComponentProps<typeof Search>) => {
    const [results] = useState(() => ({}));
    return createElement("Search", {
      results,
      covered,
      onPress: () => onOpen({ kind: "task", key: first.key, botId: first.botId }),
      onBot: () => onOpen({ kind: "bot", botId: first.botId }),
    });
  },
}));
vi.mock("../src/screens/Routines.tsx", () => ({
  Routines: ({
    id,
    covered,
    backSwipe,
    onBack,
    onRoutine,
    onTask,
  }: ComponentProps<typeof Routines>) =>
    createElement(
      SwipeBack,
      { ...backSwipe!, onBack: covered ? undefined : onBack, children: null },
      createElement("Routines", {
        id,
        onPress: () => onRoutine("tidy"),
        onTask: () => onTask(first),
      }),
    ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bot: Bot = {
  id: "spruce",
  name: "Spruce",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const first: Task = {
  key: "agent:spruce:first",
  botId: bot.id,
  sessionId: null,
  title: "First",
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: true,
};
const second = { ...first, key: "agent:spruce:second" };
const mainKey = "agent:spruce:main";
const trees: ReactTestRenderer[] = [];

function host(node: ReactTestInstance, type: string) {
  return node.findAll((each) => (each.type as unknown) === type);
}

async function draw(element: ReturnType<typeof createElement> = createElement(App, {})) {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(element);
  });
  trees.push(renderer);
  return renderer;
}

function shell(shape: WindowShape | null = null) {
  native.shape = shape;
  client.store.set({
    ...initialState,
    connection: { ...initialState.connection, status: "connected" },
    discovery: { ...initialState.discovery, status: "ready" },
    bots: [bot],
    tasksByBot: { [bot.id]: [first, second] },
  });
  return draw();
}

async function press(instance: ReactTestInstance, name = "onPress") {
  await act(async () => instance.props[name]());
}

async function goBack(front: ReactTestInstance, x = 8) {
  const swipe = await startSwipe(front, { x });
  expect(swipe.captured).toBe(true);
  await swipe.move(225, 300);
  await swipe.release(225);
}

afterEach(async () => {
  await act(async () => trees.splice(0).forEach((tree) => tree.unmount()));
  native.shape = null;
  client.store.set(initialState);
  native.reduce = true;
  native.gateways = [];
  native.cancelSetup.mockClear();
  native.launchTap = null;
});

async function engineHome() {
  client.store.set({
    ...initialState,
    connection: {
      ...initialState.connection,
      engine: true,
      status: "connected",
      gatewayId: "garden",
      canWrite: true,
    },
    discovery: { ...initialState.discovery, status: "ready" },
    bots: [bot],
    tasksByBot: { [bot.id]: [{ ...first, status: "waiting", waitingFor: "question" }, second] },
  });
  return draw();
}
const duo: WindowShape = {
  width: 800,
  height: 850,
  sizeClass: "regular",
  hasHinge: true,
  verticalBarEdge: "none",
  safeArea: { top: 0, bottom: 0, left: 0, right: 0 },
  regions: [],
};

it("F-005: unfolding keeps the first bot form in Home beside the empty chat", async () => {
  const stamp = { gatewayId: "garden", target: 1, connectedAt: 2 };
  client.store.set({
    ...initialState,
    connection: {
      ...initialState.connection,
      ...stamp,
      engine: true,
      status: "connected",
      canWrite: true,
      canAdmin: true,
    },
    discovery: { ...initialState.discovery, status: "ready", botsRead: stamp, tasksRead: stamp },
  });
  const renderer = await draw();
  const home = () => host(renderer.root, "Home")[0]!.props;
  await act(async () => home().firstBot.first.patch({ name: "Spruce" }));
  native.shape = duo;
  await act(async () => renderer.update(createElement(App, {})));
  expect(home().besideChat).toBe(true);
  expect(home().firstBot.first.name).toBe("Spruce");
  expect(host(renderer.root, "NoChat")).toHaveLength(1);
});

it("F-553: opening a task on the open Duo keeps Home beside the chat", async () => {
  native.shape = duo;
  const { root } = await engineHome();
  const home = () => host(root, "Home")[0]!.props.work;
  await act(async () => home().open(home().all.find((row: Task) => row.key === first.key)));
  expect(host(root, "Chat")[0]!.props.name).toBe(first.key);
  expect(host(root, "Home")).toHaveLength(1);
  expect(host(root, "ConversationList")).toHaveLength(0);
  expect(host(root, "Home")[0]!.props.selectedKey).toBe(first.key);
  await act(async () => home().open(home().recent[0]));
  expect(host(root, "Chat")[0]!.props.name).toBe(second.key);
  expect(host(root, "Home")[0]!.props.selectedKey).toBe(second.key);
});

it("F-553: selecting a result after unfolding Search opens it beside Home", async () => {
  const renderer = await engineHome();
  const { root } = renderer;
  await press(host(root, "Home")[0]!, "onSearch");
  native.shape = duo;
  await act(async () => renderer.update(createElement(App, {})));
  await press(host(root, "Search")[0]!);
  expect(host(root, "Home")[0]?.props.selectedKey).toBe(first.key);
  expect(host(root, "Chat")[0]?.props.name).toBe(first.key);
});

it("F-555: folding and rotating keep the chat and restore the left stack in order", async () => {
  native.shape = duo;
  const renderer = await engineHome();
  const { root } = renderer;
  const chat = () => host(root, "Chat")[0]!;
  const change = async (shape: WindowShape) => {
    native.shape = shape;
    await act(async () => renderer.update(createElement(App, {})));
  };
  await press(host(root, "Home")[0]!);
  await act(async () => host(root, "Home")[0]!.props.work.toggle());
  await press(host(root, "ConversationList")[0]!);
  expect(chat().props.name).toBe(first.key);
  const place = chat().props.place;
  await press(chat(), "onTasks");
  expect(host(root, "BotTasks")[0]!.props.openKey).toBe(first.key);
  await press(chat(), "onToggleSidebar");
  expect(chat().props.sidebarHidden).toBe(true);
  await press(chat(), "onInfo");
  expect(chat().props.sidebarHidden).toBe(false);
  const info = host(root, "TaskInfo")[0]!;
  expect(info.props.task.key).toBe(first.key);
  await press(chat(), "onFile");
  const file = host(root, "TaskInfo")[1]!;
  expect(file.props.attachment.name).toBe("Notes.md");
  const visible = () => {
    for (let node = file.parent; node; node = node.parent)
      if (node.props.accessibilityElementsHidden) return false;
    return true;
  };
  expect(visible()).toBe(true);
  await change({ ...duo, sizeClass: "compact", width: 466 });
  expect(visible()).toBe(false);
  expect(chat().props.sidebarHidden).toBeUndefined();
  expect(chat().props.place).toBe(place);
  await change({
    ...duo,
    width: 932,
    height: 678,
    regions: [{ kind: "division", x: 466, y: 0, width: 0, height: 678 }],
  });
  await change(duo);
  expect(visible()).toBe(true);
  await press(file, "onClose");
  await press(info, "onClose");
  await press(host(root, "BotTasks")[0]!, "onBack");
  expect(host(root, "BotTasks")).toHaveLength(0);
  expect(host(root, "ConversationList")[0]!.props.selectedKey).toBe(first.key);
  await goBack(swipeHandlers(root)[0]!);
  expect(host(root, "ConversationList")).toHaveLength(0);
  expect(chat().props.place).toBe(place);
  await change({ ...duo, sizeClass: "compact", width: 466 });
  await goBack(swipeHandlers(root)[0]!);
  expect(host(root, "Chat")).toHaveLength(0);
  await change(duo);
  expect(chat().props.name).toBe(first.key);
});

it("F-553: Open beside keeps the right task mounted while reading another", async () => {
  native.shape = duo;
  const { root } = await engineHome();
  const home = () => host(root, "Home")[0]!.props;
  await act(async () => home().work.open(home().work.recent[0]));
  const chat = host(root, "Chat")[0]!;
  await act(async () => home().onOpenBeside(first));
  expect(host(root, "Chat").map((node) => node.props.name)).toEqual([first.key, second.key]);
  await goBack(swipeHandlers(root)[0]!);
  expect(host(root, "Chat")[0]).toBe(chat);
});

it("F-696: archiving the open task from All tasks leaves the list beside the empty pane", async () => {
  native.shape = duo;
  const { root } = await engineHome();
  await act(async () => host(root, "Home")[0]!.props.work.toggle());
  const list = () => host(root, "ConversationList")[0]!;
  await press(list());
  expect(list().props.selectedKey).toBe(first.key);
  await act(async () => list().props.onTaskGone(first.key));
  expect(list().props.selectedKey).toBeNull();
  expect(host(root, "Chat")).toHaveLength(0);
  expect(host(root, "NoChat")).toHaveLength(1);
});

it("F-707: waiting work stays followed through opening a chat and Back, then releases on settlement", async () => {
  work.follow.mockClear();
  work.unfollow.mockClear();
  const renderer = await engineHome();
  const root = renderer.root;
  const home = host(root, "Home")[0]!.props.work;
  expect(work.follow).toHaveBeenCalledExactlyOnceWith(first.key);
  await act(async () => home.open(home.all.find((row: Task) => row.key === first.key)));
  expect(host(root, "Chat")[0]!.props.name).toBe(first.key);
  expect(work.unfollow).not.toHaveBeenCalled();
  await goBack(swipeHandlers(root)[0]!);
  expect(work.follow).toHaveBeenCalledTimes(1);
  expect(work.unfollow).not.toHaveBeenCalled();
  await act(async () => {
    client.store.update((state) => ({ ...state, tasksByBot: { [bot.id]: [first, second] } }));
    renderer.update(createElement(App, {}));
  });
  expect(work.unfollow).toHaveBeenCalledExactlyOnceWith(first.key);
});
it("F-708: typing a new task does not rebuild Home, and Back picks up its draft", async () => {
  const { root } = await engineHome();
  const key = "garden|new:spruce";
  await act(async () => host(root, "Home")[0]!.props.work.start(bot.id));
  expect(host(root, "NewTask")).toHaveLength(1);
  const listed = vi.spyOn(drafts, "list");
  await act(async () => drafts.set(key, "Water roses"));
  expect(listed).not.toHaveBeenCalled();
  listed.mockRestore();
  await goBack(swipeHandlers(root)[0]!);
  expect(host(root, "Home")[0]!.props.work.recent[0].draft).toBe("Water roses");
  await act(async () => drafts.set(key, ""));
  expect(host(root, "Home")[0]!.props.work.recent[0].draft).toBeUndefined();
});

it("F-627: the app retires a setup when the bot disappears and returns before React renders", async () => {
  const stamp = { target: 1, gatewayId: "gateway", connectedAt: 2 };
  const state = {
    ...initialState,
    connection: { ...initialState.connection, ...stamp, status: "connected" as const },
    discovery: { ...initialState.discovery, status: "ready" as const, botsRead: stamp },
    bots: [bot],
  };
  client.store.set(state);
  const { root, update } = await draw();
  await press(host(root, "Home")[0]!, "onNewBot");
  await act(async () =>
    host(root, "NewBotSheet")[0]!.props.onCreated(bot.id, {
      botId: bot.id,
      text: "Original job",
      state: "unasked",
      stamp,
    }),
  );
  expect(host(root, "Chat")[0]!.props.setupAsk?.state).toBe("unasked");
  await act(async () => {
    client.store.set({ ...state, bots: [] });
    client.store.set({ ...state, bots: [{ ...bot }] });
    update(createElement(App, {}));
  });
  expect(host(root, "Chat")[0]!.props.setupAsk).toBeNull();
});

describe("F-618: the left-edge back gesture", () => {
  it("recognizes a single rightward, sideways drag in the first 24 points only", () => {
    expect(isBackSwipe(24, 13, 0)).toBe(true);
    expect(isBackSwipe(25, 50, 0)).toBe(false);
    expect(isBackSwipe(-1, 50, 0)).toBe(false);
    expect(isBackSwipe(8, 12, 0)).toBe(false);
    expect(isBackSwipe(8, -70, 0)).toBe(false);
    expect(isBackSwipe(8, 50, -26)).toBe(false);
    expect(isBackSwipe(8, 50, 26)).toBe(false);
  });

  it("tracks and clamps the position, committing past half or on a rightward flick", () => {
    expect(backOffset(80, 390)).toBe(80);
    expect(backOffset(-5, 390)).toBe(0);
    expect(backOffset(420, 390)).toBe(390);
    expect(endsBack(195, 0, 390)).toBe(false);
    expect(endsBack(196, 0, 390)).toBe(true);
    expect(endsBack(50, 0.7, 390)).toBe(true);
    expect(endsBack(50, -0.7, 390)).toBe(false);
    expect(endsBack(2, 2, 390)).toBe(false);
  });

  it.each([false, true])(
    "tracks the finger with Reduce Motion %s, and calls Back once",
    async (reduce) => {
      native.reduce = reduce;
      const back = vi.fn();
      const spring = vi.spyOn(Animated, "spring");
      const timing = vi.spyOn(Animated, "timing");
      const tap = vi.fn();
      const tree = await draw(
        createElement(SwipeBack, {
          page: "front",
          onBack: back,
          preview: createElement("Previous"),
          children: createElement("Edge", { onPress: tap }),
        }),
      );
      const front = swipeHandlers(tree.root)[0]!;
      const edge = host(tree.root, "Edge")[0]!;
      expect((await startSwipe(front, { dx: 0 })).captured).toBe(false);
      await press(edge);
      expect(tap).toHaveBeenCalledOnce();
      expect((await startSwipe(front, { x: 26 })).captured).toBe(false);
      expect((await startSwipe(front, { touches: 2 })).captured).toBe(false);
      expect((await startSwipe(front, { dx: 4, dy: 22 })).captured).toBe(false);
      expect((await startSwipe(front, { dx: 45 })).captured).toBe(true);
      const previous = host(tree.root, "Previous")[0]!;
      expect(previous.parent!.props.accessibilityElementsHidden).toBe(true);
      expect(previous.parent!.props.pointerEvents).toBe("none");
      expect(previous.parent!.props.style.at(-1).transform === undefined).toBe(reduce);
      expect(front.props.style.transform[0].translateX.value).toBe(45);
      await act(async () => front.props.onPanResponderTerminate());
      expect(back).not.toHaveBeenCalled();
      expect(host(tree.root, "Previous")).toHaveLength(0);
      const short = await startSwipe(front, { dx: 25 });
      await short.release(25);
      expect(back).not.toHaveBeenCalled();
      expect(front.props.style.transform[0].translateX.value).toBe(0);
      await goBack(front);
      expect(back).toHaveBeenCalledOnce();
      await press(front, "onAccessibilityEscape");
      expect(back).toHaveBeenCalledTimes(2);
      expect(spring).toHaveBeenCalledTimes(reduce ? 0 : 2);
      expect(timing).toHaveBeenCalledTimes(reduce ? 0 : 1);
      spring.mockRestore();
      timing.mockRestore();
    },
  );

  it.each(["the transfer is rejected", "a second finger lands"])(
    "resets the drag when %s",
    async (interruption) => {
      const onBack = vi.fn();
      const onPreview = vi.fn();
      const { root } = await draw(
        createElement(SwipeBack, {
          page: "front",
          onBack,
          onPreview,
          preview: createElement("Previous"),
          children: createElement("Current"),
        }),
      );
      const front = swipeHandlers(root)[0]!;
      const swipe = await startSwipe(front, { dx: 45 });
      expect(swipe.captured).toBe(true);
      expect(front.props.style.transform[0].translateX.value).toBe(45);
      expect(host(root, "Previous")).toHaveLength(1);
      await act(async () => {
        if (interruption === "the transfer is rejected") front.props.onPanResponderReject?.();
        else front.props.onPanResponderStart?.({}, { numberActiveTouches: 2 });
      });
      expect(front.props.style.transform[0].translateX.value).toBe(0);
      expect(host(root, "Previous")).toHaveLength(0);
      expect(onPreview).toHaveBeenLastCalledWith(null);
      if (interruption === "a second finger lands") await swipe.release(250);
      expect(onBack).not.toHaveBeenCalled();
    },
  );

  it("goes from a task to its list, back to the same main chat, and then Home", async () => {
    const { root } = await shell();
    expect(swipeHandlers(root)).toHaveLength(0);
    await press(host(root, "Home")[0]!);
    const main = host(root, "Chat")[0]!;
    expect(main?.props.name).toBe(mainKey);
    const place = main.props.place;
    await press(main, "onTasks");
    expect(host(root, "Chat")[0]!.props.covered).toBe(true);
    await press(host(root, "BotTasks")[0]!);
    const swipe = await startSwipe(swipeHandlers(root)[0]!);
    expect(host(root, "BotTasks")).toHaveLength(1);
    await swipe.release(40);
    expect(host(root, "Chat").map((chat) => chat.props.name)).toEqual([mainKey, first.key]);
    expect(host(root, "BotTasks")).toHaveLength(0);
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "BotTasks")).toHaveLength(1);
    expect(host(root, "Chat")[0]!.props.covered).toBe(true);
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "Chat")[0]!.props.covered).toBe(false);
    expect(host(root, "Chat")[0]!.props.place).toBe(place);
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "Home")).toHaveLength(1);
    expect(swipeHandlers(root)).toHaveLength(0);
  });

  it("opens a bot result in its main chat and returns to the same Search", async () => {
    const { root } = await shell();
    await press(host(root, "Home")[0]!, "onSearch");
    const search = host(root, "Search")[0]!;
    const results = search.props.results;
    await press(search, "onBot");
    expect(host(root, "Chat")[0]?.props.name).toBe(mainKey);
    expect(host(root, "Search")[0]!.props.covered).toBe(true);
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "Search")[0]!.props.covered).toBe(false);
    expect(host(root, "Search")[0]!.props.results).toBe(results);
  });

  it("goes Back from a new task and has no gesture on the connection screens", async () => {
    client.store.set(initialState);
    const connect = await draw();
    expect(host(connect.root, "Welcome")).toHaveLength(1);
    expect(swipeHandlers(connect.root)).toHaveLength(0);
    const { root } = await shell();
    await press(host(root, "Home")[0]!, "onNew");
    expect(host(root, "NewTask")).toHaveLength(1);
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "BotTasks")).toHaveLength(1);
  });

  it("F-230 F-507: Back and the edge swipe return from Add gateway to Gateways", async () => {
    const { root } = await shell();
    await press(host(root, "Settings")[0]!, "onAddGateway");
    const add = () => host(root, "Welcome")[0]!;
    expect(add().props.onBack).toBeTypeOf("function");
    await act(async () => add().props.onCode("paste"));
    const code = host(root, "SetupCodeEntry")[0]!;
    expect(code.props.source).toBe("paste");
    await press(code, "onBack");
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "GatewaysPage")).toHaveLength(1);

    await press(host(root, "GatewaysPage")[0]!, "onAdd");
    await press(add(), "onConnect");
    const address = host(root, "Address")[0]!;
    expect(address.props.adding).toBe(true);
    await press(address, "onBack");
    expect(host(root, "GatewaysPage")).toHaveLength(1);

    await press(host(root, "GatewaysPage")[0]!, "onAdd");
    await press(add(), "onBack");
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "Home")).toHaveLength(1);
  });

  it("F-507: background cancels an active code attempt and returns to Welcome", async () => {
    client.store.set(initialState);
    const { root } = await draw();
    await act(async () => host(root, "Welcome")[0]!.props.onCode("paste"));
    await press(host(root, "SetupCodeEntry")[0]!, "onConnect");
    await act(async () => native.appChanged?.("inactive"));
    expect(native.cancelSetup).not.toHaveBeenCalled();
    await act(async () => native.appChanged?.("background"));
    expect(native.cancelSetup).toHaveBeenCalledOnce();
    expect(host(root, "Welcome")).toHaveLength(1);
  });

  it("F-507: the pairing edge swipe cancels the active code attempt", async () => {
    client.store.set(initialState);
    const renderer = await draw();
    const { root } = renderer;
    await act(async () => host(root, "Welcome")[0]!.props.onCode("paste"));
    await press(host(root, "SetupCodeEntry")[0]!, "onConnect");
    client.store.set({
      ...initialState,
      connection: { ...initialState.connection, target: 1, status: "connecting" },
    });
    await act(async () => renderer.update(createElement(App, {})));
    expect(host(root, "Setup")).toHaveLength(1);
    await goBack(swipeHandlers(root)[0]!);
    expect(native.cancelSetup).toHaveBeenCalledOnce();
    expect(host(root, "Setup")[0]!.props.onCodeBack).toBeUndefined();
  });

  it("F-507: the saved-pairing outcome goes to the gateway list", async () => {
    client.store.set(initialState);
    native.gateways = [{ url: "wss://gateway.example.test" }];
    const { root } = await draw();
    await act(async () => host(root, "Welcome")[0]!.props.onCode("paste"));
    const entry = host(root, "SetupCodeEntry")[0]!;
    await press(entry, "onConnect");
    await act(async () => entry.props.onFailure("pairing-appeared"));
    await press(host(root, "Setup")[0]!, "onSavedGateway");
    expect(host(root, "GatewaysPage")).toHaveLength(1);
  });

  it("F-230 F-507: Connect keeps its Gateways link alongside the setup choices", async () => {
    client.store.set({
      ...initialState,
      connection: { ...initialState.connection, status: "disconnected" },
    });
    native.gateways = [{ url: "wss://gateway.example.test" }];
    const { root } = await draw();
    const welcome = host(root, "Welcome")[0]!;
    expect(welcome.props.onCode).toBeTypeOf("function");
    const link = welcome.props.gatewayLink.props.children[1];
    expect(link.props.testID).toBe("connect-gateways");
    await act(async () => link.props.onPress({ nativeEvent: {} }));
    expect(host(root, "GatewaysPage")).toHaveLength(1);
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "Welcome")).toHaveLength(1);
  });

  it("reveals the same covered chat and Search results, then returns to Home", async () => {
    const { root } = await shell();
    await press(host(root, "Home")[0]!, "onSearch");
    const results = host(root, "Search")[0]!.props.results;
    await press(host(root, "Search")[0]!);
    const place = host(root, "Chat")[0]!.props.place;
    await press(host(root, "Chat")[0]!);
    const top = swipeHandlers(root)[0]!;
    const swipe = await startSwipe(top);
    const beneath = host(root, "Chat").find((node) => node.props.name === first.key)!;
    expect(beneath.props.covered).toBe(true);
    expect(beneath.props.place).toBe(place);
    let layer = beneath.parent;
    while (layer && !layer.props.accessibilityElementsHidden) layer = layer.parent;
    expect(layer?.props.style.at(-1).opacity).toBe(1);
    expect(layer?.props.pointerEvents).toBe("none");
    await swipe.release(250);
    expect(host(root, "Chat")[0]!.props.covered).toBe(false);
    expect(host(root, "Chat")[0]!.props.place).toBe(place);
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "Search")[0]!.props.covered).toBe(false);
    expect(host(root, "Search")[0]!.props.results).toBe(results);
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "Home")).toHaveLength(1);
  });

  it("returns from a routine's task to the kept routine, then to its list and tasks", async () => {
    const { root } = await shell();
    await press(host(root, "Home")[0]!);
    await press(host(root, "Chat")[0]!, "onTasks");
    await press(host(root, "BotTasks")[0]!, "onRoutines");
    await press(host(root, "Routines")[0]!);
    await press(host(root, "Routines")[0]!, "onTask");
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "Routines")[0]!.props.id).toBe("tidy");
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "Routines")[0]!.props.id).toBeNull();
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "BotTasks")).toHaveLength(1);
  });

  it("uses the Duo chat pane's edge and leaves the adjacent list alone", async () => {
    const { root } = await shell({
      width: 800,
      height: 850,
      sizeClass: "regular",
      hasHinge: true,
      verticalBarEdge: "none",
      safeArea: { top: 0, bottom: 0, left: 0, right: 0 },
      regions: [],
    });
    expect(swipeHandlers(root)).toHaveLength(0);
    await press(host(root, "Home")[0]!);
    expect(swipeHandlers(root)).toHaveLength(1);
    expect(host(root, "Chat")[0]!.props.name).toBe(mainKey);
    const list = () => host(root, "ConversationList")[0]!;
    const chat = () => host(root, "Chat")[0]!;
    expect(list().props.selectedKey).toBe(mainKey);
    const place = chat().props.place;
    await press(chat(), "onToggleSidebar");
    expect(chat().props.sidebarHidden).toBe(true);
    expect(chat().props.place).toBe(place);
    await press(chat(), "onToggleSidebar");
    expect(chat().props.sidebarHidden).toBe(false);
    await press(list());
    expect(list().props.selectedKey).toBe(first.key);
    await press(list(), "onOpenMain");
    expect(host(root, "Chat")[0]!.props.name).toBe(mainKey);
    await press(list());
    const [edge] = swipeHandlers(root);
    expect((await startSwipe(edge!, { x: 8 })).captured).toBe(false);
    await goBack(edge!, 328);
    expect(host(root, "BotTasks")).toHaveLength(1);
    expect(host(root, "NoChat")).toHaveLength(1);
    await goBack(swipeHandlers(root)[0]!);
    expect(host(root, "Chat")[0]!.props.name).toBe(mainKey);
    await goBack(swipeHandlers(root)[0]!, 328);
    expect(host(root, "Home")).toHaveLength(1);
  });
});

it("F-671: a task link selects the same conversation as its row on the open Duo", async () => {
  const { root } = await shell({
    width: 800,
    height: 850,
    sizeClass: "regular",
    hasHinge: true,
    verticalBarEdge: "none",
    safeArea: { top: 0, bottom: 0, left: 0, right: 0 },
    regions: [],
  });
  const gatewayId = "a".repeat(64);
  await act(async () => {
    const state = client.store.get();
    const connection = { ...state.connection, gatewayId };
    client.store.set({
      ...state,
      connection,
      discovery: {
        ...state.discovery,
        tasksRead: { ...gatewayStamp(connection), connectedAt: connection.connectedAt },
      },
    });
  });
  const chat = () => host(root, "Chat")[0]!;
  const list = () => host(root, "ConversationList")[0]!;
  await press(host(root, "Home")[0]!);
  await press(list());
  expect(list().props.selectedKey).toBe(first.key);
  await press(list(), "onOpenMain");
  await act(async () => chat().props.onTaskLink({ gateway: gatewayId, key: first.key }));
  expect(list().props.selectedKey).toBe(first.key);
  expect(chat().props.name).toBe(first.key);
});

it("F-242: profile swipe returns to the header or the held bot's Home row", async () => {
  const renderer = await shell();
  const home = () => host(renderer.root, "Home")[0]!;
  const list = () => host(renderer.root, "BotTasks")[0]!;
  await press(home(), "onProfile");
  expect(host(renderer.root, "BotProfile")).toHaveLength(1);
  await goBack(swipeHandlers(renderer.root)[0]!);
  expect(host(renderer.root, "Home")).toHaveLength(1);
  await press(home());
  await press(host(renderer.root, "Chat")[0]!, "onTasks");
  await press(list(), "onProfile");
  expect(host(renderer.root, "BotProfile")).toHaveLength(1);
  await goBack(swipeHandlers(renderer.root)[0]!);
  expect(host(renderer.root, "BotTasks")).toHaveLength(1);
});

describe("F-207: a tapped notification", () => {
  const engineId = "engine-1";
  const tap: Tap = { engineId, botId: bot.id, taskId: first.key };
  /** The engine said welcome and listed its tasks. */
  const onEngine = () =>
    act(async () => {
      const now = client.store.get();
      client.store.set({
        ...now,
        connection: { ...now.connection, status: "connected", gatewayId: engineId, connectedAt: 1 },
        discovery: {
          ...now.discovery,
          tasksRead: { gatewayId: engineId, target: 0, connectedAt: 1 },
        },
      });
    });

  it("that launched the app opens its task once the engine's welcome and list are in", async () => {
    native.launchTap = tap;
    client.store.set({ ...initialState, bots: [bot], tasksByBot: { [bot.id]: [first, second] } });
    const renderer = await draw();
    const { root } = renderer;
    expect(host(root, "Chat")).toHaveLength(0);
    await onEngine();
    // This mock's state is read as the app draws: drawn again, as the store's change would.
    await act(async () => renderer.update(createElement(App, {})));
    expect(host(root, "Chat").map((chat) => chat.props.name)).toEqual([first.key]);
  });

  it("while the app runs opens its task's chat afresh, so it comes to its card even when open", async () => {
    const { root } = await shell();
    await onEngine();
    await act(async () => native.tapped!(tap));
    const { name, place } = host(root, "Chat")[0]!.props;
    expect(name).toBe(first.key);
    await act(async () => native.tapped!(tap));
    expect(host(root, "Chat")[0]!.props.name).toBe(first.key);
    expect(host(root, "Chat")[0]!.props.place).not.toBe(place);
  });

  it("closes New bot without losing its draft", async () => {
    const { root } = await shell();
    await onEngine();
    const newBot = () => press(host(root, "Home")[0]!, "onNewBot");
    await newBot();
    await act(async () => host(root, "NewBotSheet")[0]!.props.draftState.patch({ name: "Ada" }));
    await act(async () => native.tapped!(tap));
    expect(host(root, "NewBotSheet")).toHaveLength(0);
    expect(host(root, "Chat")[0]!.props.name).toBe(first.key);
    await act(async () => native.tapped!({ ...tap, taskId: "gone" }));
    await newBot();
    expect(host(root, "NewBotSheet")[0]!.props.draftState.draft.name).toBe("Ada");
  });

  it("closes Import a bot and opens its task", async () => {
    const { root } = await engineHome();
    await onEngine();
    await press(host(root, "Home")[0]!, "onNewBot");
    await press(host(root, "NewBotSheet")[0]!, "onImport");
    expect(host(root, "ImportSheet")).toHaveLength(1);
    await act(async () => native.tapped!(tap));
    expect(host(root, "ImportSheet")).toHaveLength(0);
    expect(host(root, "Chat")[0]!.props.name).toBe(first.key);
  });

  it("from another engine, or for a task that's gone, opens Home", async () => {
    const { root } = await shell();
    await onEngine();
    for (const other of [
      { ...tap, engineId: "engine-2" },
      { ...tap, taskId: "gone" },
    ]) {
      await act(async () => native.tapped!(tap));
      expect(host(root, "Chat")).toHaveLength(1);
      await act(async () => native.tapped!(other));
      expect(host(root, "Chat")).toHaveLength(0);
      expect(host(root, "Home")).toHaveLength(1);
    }
  });
});
