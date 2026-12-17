import { createStore, gatewayStamp, initialState, type Bot, type Task } from "@clawtrate/core";
import { createElement, useState, type ComponentProps } from "react";
import { act, create, type ReactTestRenderer, type ReactTestInstance } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineSocket } from "@clawtrate/engine-client";
import { createDrafts } from "../src/drafts.ts";
import { engineCodes } from "../src/engine-join.ts";
import { memoryStorage } from "./fixtures/waits.ts";
import { App } from "../src/App.tsx";
import { SwipeBack } from "../src/components/SwipeBack.tsx";
import type { Tap } from "../src/host/push.ts";
import type { Chat } from "../src/screens/Chat.tsx";
import type { Home } from "../src/screens/Home.tsx";
import type { BotProfile } from "../src/screens/BotProfile.tsx";
import type { BotTasks } from "../src/screens/BotTasks.tsx";
import type { Search } from "../src/screens/Search.tsx";
import type { NewTask } from "../src/screens/NewTask.tsx";
import type { Routines } from "../src/screens/Routines.tsx";
import { front } from "./navigation-native.ts";

const drafts = createDrafts(memoryStorage());
const work = { follow: vi.fn(), unfollow: vi.fn() };
const client = { store: createStore(initialState) };

const native = vi.hoisted(() => ({
  read: vi.fn(),
  appChanged: null as ((status: string) => void) | null,
  /** The runtime's cancel: true when the code page stays to say the code went. */
  cancelSetup: vi.fn(async (): Promise<boolean | void> => {}),
  /** The notification tap that launched the app, and the one listening for taps since. */
  launchTap: null as Tap | null,
  tapped: null as ((tap: Tap) => void) | null,
}));

vi.mock("@react-navigation/native", async () =>
  (await import("./navigation-native.ts")).navigationNative(),
);
vi.mock("@react-navigation/native-stack", async () =>
  (await import("./navigation-native.ts")).navigationNativeStack(),
);
vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  StatusBar: "StatusBar",
  Keyboard: { dismiss: () => {} },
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
    isReduceMotionEnabled: async () => true,
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaProvider: "SafeAreaProvider" }));
vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: "GestureHandlerRootView",
}));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardProvider: "KeyboardProvider" }));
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
    });
  })(),
  useClawtrateState: () => client.store.get(),
}));
vi.mock("../src/window-shape.tsx", () => ({
  WindowShapeProvider: "WindowShapeProvider",
  useWindowShape: () => null,
}));
vi.mock("../src/screens/Connect.tsx", () => ({
  Protocol: "Protocol",
  SetupCodeEntry: "SetupCodeEntry",
  Welcome: "Welcome",
}));
vi.mock("../src/screens/Settings.tsx", () => ({ Settings: "Settings" }));
vi.mock("../src/screens/NewBot.tsx", () => ({ NewBotSheet: "NewBotSheet" }));
vi.mock("../src/components/BotCopy.tsx", async (load) => ({
  ...(await load<object>()),
  ImportSheet: "ImportSheet",
}));
vi.mock("../src/components/ui.tsx", () => ({ Button: "Button" }));
vi.mock("../src/components/icons.tsx", () => ({ ChevronIcon: "ChevronIcon" }));
vi.mock("../src/screens/Home.tsx", () => ({
  Home: ({
    work,
    firstBot,
    onOpenBot,
    onOpenChat,
    onNewBot,
    onSearch,
    onNewTask,
    onProfile,
    onSettings,
  }: ComponentProps<typeof Home>) =>
    createElement("Home", {
      onPress: () => onOpenBot("spruce"),
      work,
      firstBot,
      onOpenChat,
      onNewBot,
      onSearch,
      onSettings,
      onNew: () => onNewTask("spruce"),
      onProfile: () => onProfile("spruce"),
    }),
}));
vi.mock("../src/screens/BotTasks.tsx", () => ({
  BotTasks: ({ onOpenTask, onBack, backLabel, onRoutines, onProfile }: ComponentProps<typeof BotTasks>) =>
    createElement("BotTasks", {
      onPress: () => onOpenTask(first.key),
      onBack,
      backLabel,
      onRoutines,
      onProfile,
    }),
}));
vi.mock("../src/screens/BotProfile.tsx", () => ({
  BotProfile: ({ onBack, onFiles, onRoutines, onUsage, onDelete }: ComponentProps<typeof BotProfile>) =>
    createElement("BotProfile", { onBack, onFiles, onRoutines, onUsage, onDelete }),
  ProfileUsage: "ProfileUsage",
}));
vi.mock("../src/screens/TaskInfo.tsx", () => ({ TaskInfo: "TaskInfo" }));
vi.mock("../src/components/DeleteBotSheet.tsx", () => ({ DeleteBotSheet: "DeleteBotSheet" }));
vi.mock("../src/screens/Chat.tsx", () => ({
  Chat: ({ task, covered = false, onBack, backLabel, onOpenTask, setupAsk, onTasks }: ComponentProps<typeof Chat>) => {
    const [place] = useState(() => ({}));
    // A page inside the chat that swipes back on its own, as Task info does.
    const [inner, setInner] = useState(false);
    return createElement(
      "Chat",
      {
        name: task.key,
        setupAsk,
        place,
        covered,
        backLabel,
        onBack,
        onTasks,
        onInner: () => setInner(!inner),
        onPress: () => onOpenTask?.({ key: second.key, botId: second.botId, runId: null }),
        onOpenFirst: () => onOpenTask?.({ key: first.key, botId: first.botId, runId: "run-1" }),
      },
      inner &&
        createElement(SwipeBack, { page: "inner", onBack: () => setInner(false), children: null }),
    );
  },
}));
vi.mock("../src/screens/NewTask.tsx", () => ({
  NewTask: ({ onBack, onCreated }: ComponentProps<typeof NewTask>) =>
    createElement("NewTask", { onBack, onCreated }),
}));
vi.mock("../src/screens/Search.tsx", () => ({
  Search: ({ covered, onOpen, onCancel }: ComponentProps<typeof Search>) => {
    const [results] = useState(() => ({}));
    return createElement("Search", {
      results,
      covered,
      onBack: onCancel,
      onPress: () => onOpen({ kind: "task", key: first.key, botId: first.botId }),
      onBot: () => onOpen({ kind: "bot", botId: first.botId }),
    });
  },
}));
vi.mock("../src/screens/Routines.tsx", () => ({
  Routines: ({ id, onBack, onRoutine, onTask }: ComponentProps<typeof Routines>) =>
    createElement("Routines", {
      id,
      onBack,
      onPress: () => onRoutine("tidy"),
      onTask: () => onTask(first),
    }),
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

/** The one `type` on the screen in front. */
function shown(root: ReactTestInstance, type: string) {
  const found = host(front(root), type);
  if (found.length !== 1) throw new Error(`${found.length} ${type} in front`);
  return found[0]!;
}

async function draw() {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(createElement(App, {}));
  });
  trees.push(renderer);
  return renderer;
}

function shell() {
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

/** The system's Back on the screen in front: its own Back. */
async function back(root: ReactTestInstance) {
  const [own] = front(root).findAll((node) => typeof node.props.onBack === "function");
  await press(own!, "onBack");
}

afterEach(async () => {
  await act(async () => trees.splice(0).forEach((tree) => tree.unmount()));
  client.store.set(initialState);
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

describe("#3272: screens on the system's stack", () => {
  it("goes from a main chat to its tasks and a task, then Back the same way, each screen kept", async () => {
    const { root } = await shell();
    await press(shown(root, "Home"));
    const main = shown(root, "Chat");
    expect(main.props.name).toBe(mainKey);
    expect(main.props.backLabel).toBe("Back to tasks");
    const place = main.props.place;
    await press(main, "onTasks");
    expect(host(root, "Chat")[0]!.props.covered).toBe(true);
    expect(shown(root, "BotTasks").props.backLabel).toBe("Back to Spruce");
    await press(shown(root, "BotTasks"));
    expect(shown(root, "Chat").props.name).toBe(first.key);
    await back(root);
    expect(shown(root, "BotTasks")).toBeDefined();
    await back(root);
    expect(shown(root, "Chat").props.covered).toBe(false);
    expect(shown(root, "Chat").props.place).toBe(place);
    await back(root);
    expect(shown(root, "Home")).toBeDefined();
    expect(host(root, "Chat")).toHaveLength(0);
  });

  it("opens a bot result in its main chat and returns to the same Search", async () => {
    const { root } = await shell();
    await press(shown(root, "Home"), "onSearch");
    const results = shown(root, "Search").props.results;
    await press(shown(root, "Search"), "onBot");
    expect(shown(root, "Chat").props.name).toBe(mainKey);
    expect(shown(root, "Chat").props.backLabel).toBe("Back to search");
    expect(host(root, "Search")[0]!.props.covered).toBe(true);
    await back(root);
    expect(shown(root, "Search").props.covered).toBe(false);
    expect(shown(root, "Search").props.results).toBe(results);
    await back(root);
    expect(shown(root, "Home")).toBeDefined();
  });

  it("opens a Messaged card's task over its chat, and the chat beneath is Back, not another screen", async () => {
    const { root } = await shell();
    await press(shown(root, "Home"), "onSearch");
    await press(shown(root, "Search"));
    const place = shown(root, "Chat").props.place;
    await press(shown(root, "Chat"));
    expect(shown(root, "Chat").props.name).toBe(second.key);
    const beneath = host(root, "Chat").find((node) => node.props.name === first.key)!;
    expect(beneath.props.covered).toBe(true);
    await press(shown(root, "Chat"), "onOpenFirst");
    expect(shown(root, "Chat").props.name).toBe(first.key);
    expect(shown(root, "Chat").props.place).toBe(place);
    expect(host(root, "Chat")).toHaveLength(1);
    await back(root);
    expect(shown(root, "Search")).toBeDefined();
  });

  it("returns from a routine's task to the routine, then to its list and tasks", async () => {
    const { root } = await shell();
    await press(shown(root, "Home"));
    await press(shown(root, "Chat"), "onTasks");
    await press(shown(root, "BotTasks"), "onRoutines");
    await press(shown(root, "Routines"));
    await press(shown(root, "Routines"), "onTask");
    expect(shown(root, "Chat").props.name).toBe(first.key);
    await back(root);
    expect(shown(root, "Routines").props.id).toBe("tidy");
    await back(root);
    expect(shown(root, "Routines").props.id).toBeNull();
    await back(root);
    expect(shown(root, "BotTasks")).toBeDefined();
  });

  it("goes Back from a new task to Home, and its created task stays on that screen", async () => {
    const { root } = await shell();
    await press(shown(root, "Home"), "onNew");
    await press(shown(root, "NewTask"), "onBack");
    expect(shown(root, "Home")).toBeDefined();
    await press(shown(root, "Home"), "onNew");
    await act(async () => shown(root, "NewTask").props.onCreated(second.key));
    expect(shown(root, "Chat").props.name).toBe(second.key);
  });

  it("drops a chat whose task the engine no longer lists, wherever it is on the stack", async () => {
    const renderer = await shell();
    const { root } = renderer;
    await press(shown(root, "Home"), "onSearch");
    await press(shown(root, "Search"));
    await press(shown(root, "Chat"));
    expect(shown(root, "Chat").props.name).toBe(second.key);
    await act(async () => {
      client.store.set({ ...client.store.get(), tasksByBot: { [bot.id]: [second] } });
      renderer.update(createElement(App, {}));
    });
    expect(host(root, "Chat").map((chat) => chat.props.name)).toEqual([second.key]);
    await back(root);
    expect(shown(root, "Search")).toBeDefined();
  });

  it("holds the system's Back swipe off while a page inside the screen swipes back on its own", async () => {
    const { root } = await shell();
    await press(shown(root, "Home"));
    const options = () => front(root).props.options;
    expect(options().gestureEnabled).not.toBe(false);
    await press(shown(root, "Chat"), "onInner");
    expect(options().gestureEnabled).toBe(false);
    await press(shown(root, "Chat"), "onInner");
    expect(options().gestureEnabled).toBe(true);
  });

  it("opens Settings, New bot and Import as sheets on the stack", async () => {
    const { root } = await engineHome();
    await press(shown(root, "Home"), "onSettings");
    expect(front(root).props).toMatchObject({ name: "settings", options: { presentation: "formSheet" } });
    await act(async () => shown(root, "Settings").props.onClose());
    await press(shown(root, "Home"), "onNewBot");
    expect(front(root).props).toMatchObject({
      name: "newBot",
      options: { presentation: "fullScreenModal" },
    });
    await press(shown(root, "NewBotSheet"), "onImport");
    expect(front(root).props).toMatchObject({ name: "import", options: { presentation: "formSheet" } });
    await act(async () => shown(root, "ImportSheet").props.onClose(null));
    expect(shown(root, "Home")).toBeDefined();
  });
});

it("F-707: waiting work stays followed through opening a chat and Back, then releases on settlement", async () => {
  work.follow.mockClear();
  work.unfollow.mockClear();
  const renderer = await engineHome();
  const root = renderer.root;
  const home = shown(root, "Home").props.work;
  expect(work.follow).toHaveBeenCalledExactlyOnceWith(first.key);
  await act(async () => home.open(home.all.find((row: Task) => row.key === first.key)));
  expect(shown(root, "Chat").props.name).toBe(first.key);
  expect(work.unfollow).not.toHaveBeenCalled();
  await back(root);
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
  await act(async () => shown(root, "Home").props.work.start(bot.id));
  expect(shown(root, "NewTask")).toBeDefined();
  const listed = vi.spyOn(drafts, "list");
  await act(async () => drafts.set(key, "Water roses"));
  expect(listed).not.toHaveBeenCalled();
  listed.mockRestore();
  await back(root);
  expect(shown(root, "Home").props.work.recent[0].draft).toBe("Water roses");
  await act(async () => drafts.set(key, ""));
  expect(shown(root, "Home").props.work.recent[0].draft).toBeUndefined();
});

it("F-793: a chat opened under its bot on Home goes Back to Home, not to the bot's page", async () => {
  const { root } = await engineHome();
  await act(async () => shown(root, "Home").props.onOpenChat({ botId: bot.id, key: second.key }));
  expect(shown(root, "Chat").props.name).toBe(second.key);
  expect(shown(root, "Chat").props.backLabel).toBe("Back to Home");
  await back(root);
  expect(host(root, "BotTasks")).toHaveLength(0);
  expect(host(root, "Chat")).toHaveLength(0);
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
  await press(shown(root, "Home"), "onNewBot");
  await act(async () =>
    shown(root, "NewBotSheet").props.onCreated(bot.id, {
      botId: bot.id,
      text: "Original job",
      state: "unasked",
      stamp,
    }),
  );
  expect(shown(root, "Chat").props.setupAsk?.state).toBe("unasked");
  await act(async () => {
    client.store.set({ ...state, bots: [] });
    client.store.set({ ...state, bots: [{ ...bot }] });
    update(createElement(App, {}));
  });
  expect(shown(root, "Chat").props.setupAsk).toBeNull();
});

it("F-242: a profile goes Back to the screen it opened from", async () => {
  const { root } = await shell();
  await press(shown(root, "Home"), "onProfile");
  expect(shown(root, "BotProfile")).toBeDefined();
  await back(root);
  expect(shown(root, "Home")).toBeDefined();
  await press(shown(root, "Home"));
  await press(shown(root, "Chat"), "onTasks");
  await press(shown(root, "BotTasks"), "onProfile");
  expect(shown(root, "BotProfile")).toBeDefined();
  await back(root);
  expect(shown(root, "BotTasks")).toBeDefined();
});

it("F-050: Delete bot…'s sheet outlives the profile when the engine drops the bot, until it is closed", async () => {
  const renderer = await engineHome();
  const { root } = renderer;
  await press(shown(root, "Home"), "onProfile");
  await act(async () => shown(root, "BotProfile").props.onDelete("Spruce"));
  expect(front(root).props.options).toMatchObject({ presentation: "formSheet" });
  expect(shown(root, "DeleteBotSheet").props).toMatchObject({ bot, name: "Spruce" });
  // `bot.remove` answered and the engine lists the bot no more; the folder's purge is still out.
  client.store.set({ ...client.store.get(), bots: [] });
  await act(async () => renderer.update(createElement(App, {})));
  expect(host(root, "BotProfile")).toHaveLength(0);
  expect(shown(root, "DeleteBotSheet").props).toMatchObject({ bot, name: "Spruce" });
  await act(async () => shown(root, "DeleteBotSheet").props.onClose());
  expect(host(root, "DeleteBotSheet")).toHaveLength(0);
  expect(shown(root, "Home")).toBeDefined();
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
    await back(root);
    expect(shown(root, "BotTasks")).toBeDefined();
  });

  it("while the app runs opens its task's chat afresh, so it comes to its card even when open", async () => {
    const { root } = await shell();
    await onEngine();
    await act(async () => native.tapped!(tap));
    const { name, place } = shown(root, "Chat").props;
    expect(name).toBe(first.key);
    await act(async () => native.tapped!(tap));
    expect(shown(root, "Chat").props.name).toBe(first.key);
    expect(shown(root, "Chat").props.place).not.toBe(place);
  });

  it("closes New bot without losing its draft", async () => {
    const { root } = await shell();
    await onEngine();
    const newBot = () => press(shown(root, "Home"), "onNewBot");
    await newBot();
    await act(async () => shown(root, "NewBotSheet").props.draftState.patch({ name: "Ada" }));
    await act(async () => native.tapped!(tap));
    expect(host(root, "NewBotSheet")).toHaveLength(0);
    expect(shown(root, "Chat").props.name).toBe(first.key);
    await act(async () => native.tapped!({ ...tap, taskId: "gone" }));
    await newBot();
    expect(shown(root, "NewBotSheet").props.draftState.draft.name).toBe("Ada");
  });

  it("closes Import a bot and opens its task", async () => {
    const { root } = await engineHome();
    await onEngine();
    await press(shown(root, "Home"), "onNewBot");
    await press(shown(root, "NewBotSheet"), "onImport");
    expect(shown(root, "ImportSheet")).toBeDefined();
    await act(async () => native.tapped!(tap));
    expect(host(root, "ImportSheet")).toHaveLength(0);
    expect(shown(root, "Chat").props.name).toBe(first.key);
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
      expect(shown(root, "Home")).toBeDefined();
    }
  });
});

it("F-507: background cancels an active code attempt and returns to Welcome", async () => {
  client.store.set(initialState);
  const { root } = await draw();
  await act(async () => host(root, "Welcome")[0]!.props.onCode("paste"));
  expect(host(root, "SetupCodeEntry")).toHaveLength(1);
  await act(async () => native.appChanged?.("inactive"));
  expect(native.cancelSetup).not.toHaveBeenCalled();
  await act(async () => native.appChanged?.("background"));
  expect(native.cancelSetup).toHaveBeenCalledOnce();
  expect(host(root, "Welcome")).toHaveLength(1);
});

it("F-507: background cuts an active join short after its hello, once, and the code page stays to say the code went", async () => {
  // A join under way, as the code page starts it: its socket opens, takes the hello and never
  // answers. The runtime's cancel is the real one of these codes.
  const code = "ABCDEFGHIJKLMNOPQRST";
  const link = `clawtrate://pair?host=127.0.0.1:47123&code=${code}`;
  let hellos = 0;
  const socket: EngineSocket = {
    readyState: 0,
    send: () => void hellos++,
    close: () => {},
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  const codes = engineCodes({
    open: () => {
      // It opens once the client has taken it.
      void Promise.resolve().then(() => {
        (socket as { readyState: number }).readyState = 1;
        socket.onopen?.({} as never);
      });
      return socket;
    },
    deviceModel: () => "iPhone18,3",
    loopback: true,
    joined: async () => {},
    learn: () => {},
  });
  native.cancelSetup.mockImplementation(() => codes.cancel());
  try {
    client.store.set(initialState);
    const { root } = await draw();
    await act(async () => host(root, "Welcome")[0]!.props.onCode("paste"));
    const found = codes.inspect(link);
    if (!("review" in found)) throw new Error(`not a review: ${found.problem}`);
    const joining = found.review.redeem();
    for (let wait = 0; hellos === 0 && wait < 50; wait++)
      await new Promise<void>((resolve) => setTimeout(() => resolve(), 10));
    expect(hellos).toBe(1);

    await act(async () => native.appChanged?.("inactive"));
    expect(native.cancelSetup).not.toHaveBeenCalled();
    await act(async () => native.appChanged?.("background"));
    expect(native.cancelSetup).toHaveBeenCalledOnce();
    // The cancel says the page stays, and the join ends as dropped after its hello.
    await expect(native.cancelSetup.mock.results[0]!.value).resolves.toBe(true);
    await expect(joining).resolves.toBe("join-dropped");
    expect(host(root, "SetupCodeEntry")).toHaveLength(1);
    expect(host(root, "Welcome")).toHaveLength(0);
    expect(hellos).toBe(1);
    // Nothing of the code or its link is on the page.
    const page = root
      .findAll(() => true)
      .flatMap((node) => [
        ...Object.values(node.props).filter((value) => typeof value === "string"),
        ...node.children.filter((child) => typeof child === "string"),
      ])
      .join("\n");
    expect(page.includes(code)).toBe(false);
    expect(page.includes("clawtrate://")).toBe(false);
  } finally {
    native.cancelSetup.mockImplementation(async () => {});
  }
});

it("keeps the gateway stamp helper in use", () => {
  expect(gatewayStamp(initialState.connection)).toBeDefined();
});
