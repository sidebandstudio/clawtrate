import {
  AttachmentStore,
  createStore,
  MAX_BOT_FILE_BYTES,
  utf8Strict,
  writeBotFile,
  gatewayStamp,
  initialState,
  type AppSummary,
  type Bot,
  type ClawtrateState,
  type ConnectionState,
  type Store,
  type Task,
} from "@clawtrate/core";
import {
  createElement,
  useContext,
  useEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { selectionAsync } from "expo-haptics";
import { AccessibilityInfo, ActionSheetIOS, Alert } from "react-native";
import { act, create, type ReactTestRenderer, type ReactTestInstance } from "react-test-renderer";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { DEVICE_SESSION_ENDED, type EngineSocket } from "@clawtrate/engine-client";
import { welcomed } from "../../../packages/engine-client/src/fold/connection.ts";
import { shownComputer } from "../../../packages/engine/src/computer-name.ts";
import { createAttached } from "../src/attached.ts";
import { attachedView } from "../src/presentation/attachments.ts";
import { createDrafts, draftKey } from "../src/drafts.ts";
import { engineCodes } from "../src/engine-join.ts";
import { memoryStorage } from "./fixtures/waits.ts";
import { DARK, LIGHT } from "../src/theme/tokens.ts";
import { App } from "../src/App.tsx";
import { SessionEnded } from "../src/screens/Connect.tsx";
import { shortcutId } from "../src/navigation.ts";
import {
  followShortcuts,
  receiveShortcut,
  shortcutChoices,
  type Shortcuts,
} from "../src/shortcuts.ts";
import { machineLabel, sharedMachineInside } from "../src/machine.ts";
import { lostMachine, RuntimeContext, type Runtime } from "../src/runtime.ts";
import { SwipeBack } from "../src/components/SwipeBack.tsx";
import { NavBar, useNavBar } from "../src/components/NavBar.tsx";
import {
  VerticalBar,
  VerticalBarHost,
  useVerticalBar,
  type BarProps,
} from "../src/components/VerticalBar.tsx";
import { ThreadLinksContext } from "../src/thread-links.ts";
import type { PickedFile } from "../src/host/pickers.ts";
import type { Tap } from "../src/host/push.ts";
import type { WindowShape } from "../src/presentation/panes.ts";
import type { Chat } from "../src/screens/Chat.tsx";
import type * as Connect from "../src/screens/Connect.tsx";
import type { Home } from "../src/screens/Home.tsx";
import type { BotProfile } from "../src/screens/BotProfile.tsx";
import type { BotTasks } from "../src/screens/BotTasks.tsx";
import type { Search } from "../src/screens/Search.tsx";
import type { NewTask } from "../src/screens/NewTask.tsx";
import type { Routines } from "../src/screens/Routines.tsx";
import type { Apps } from "../src/screens/Apps.tsx";
import type { AppPage } from "../src/screens/AppPage.tsx";
import type { ConversationList } from "../src/screens/ConversationList.tsx";
import { front } from "./navigation-native.ts";

const drafts = createDrafts(memoryStorage());
const botStatus = createStore<"ready" | "removed" | undefined>(undefined);
const work = {
  follow: vi.fn(),
  unfollow: vi.fn(),
  bot: () => botStatus.get() && { status: botStatus.get() },
  onShell: botStatus.subscribe,
};
const client = {
  store: createStore(initialState),
  get state() {
    return this.store.get();
  },
};

const native = vi.hoisted(() => ({
  fontScale: 1,
  base: null as Runtime | null,
  picker: vi.fn<(sheet: { options: string[] }, choose: (index: number) => void) => void>(),
  shape: null as WindowShape | null,
  scheme: "light" as "light" | "dark",
  read: vi.fn(),
  appChanged: null as ((status: string) => void) | null,
  keyboard: new Map<string, (event: object) => void>(),
  /** The runtime's cancel: true when the code page stays to say the code went. */
  cancelSetup: vi.fn(async (): Promise<boolean | void> => {}),
  send: vi.fn(async (_command: object): Promise<unknown> => undefined),
  /** The notification tap that launched the app, and the one listening for taps since. */
  launchTap: null as Tap | null,
  tapped: null as ((tap: Tap) => void) | null,
  /** The listener for files opened in Clawtrate, and every runtime's way to listen. */
  launchFile: null as PickedFile | null,
  openedFile: null as ((file: PickedFile) => void) | null,
  opened: (listener: (file: PickedFile) => void) => {
    native.openedFile = listener;
    if (native.launchFile) listener(native.launchFile);
    native.launchFile = null;
    return () => {
      native.openedFile = null;
    };
  },
  /** How many times a Duplicate sheet was mounted. */
  duplicateSheets: 0,
  modals: 0,
  peak: 0,
  holdDismiss: false,
  dismiss: null as (() => void) | null,
  blocked: false,
  resume: null as (() => void) | null,
  json: vi.fn(async () =>
    utf8Strict(
      writeBotFile({
        writtenBy: null,
        name: "Wren",
        label: null,
        picture: null,
        model: null,
        effort: null,
        job: null,
        instructions: {},
      }),
    )!,
  ),
}));

const pickers = {
  read: vi.fn(async () => ""),
  remove: vi.fn(),
};
const attached = createAttached(new AttachmentStore({ newId: () => "file" }), pickers);

vi.mock("@react-navigation/native", async () =>
  (await import("./navigation-native.ts")).navigationNative(),
);
vi.mock("@react-navigation/native-stack", async () =>
  (await import("./navigation-native.ts")).navigationNativeStack(),
);
vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  Pressable: "Pressable",
  Modal: ({
    visible,
    onDismiss,
    ...props
  }: {
    visible: boolean;
    onDismiss: () => void;
    children?: ReactNode;
  }) => {
    useEffect(() => {
      native.modals++;
      native.peak = Math.max(native.peak, native.modals);
    }, []);
    useEffect(() => {
      if (visible) return;
      const dismiss = () => {
        native.modals--;
        onDismiss();
      };
      if (native.holdDismiss) native.dismiss = dismiss;
      else dismiss();
    }, [visible, onDismiss]);
    return createElement("Modal", { ...props, visible });
  },
  ScrollView: "ScrollView",
  Image: "Image",
  useWindowDimensions: () => ({ width: 390, height: 600, fontScale: native.fontScale, scale: 3 }),
  StatusBar: "StatusBar",
  Keyboard: {
    dismiss: () => {},
    metrics: () => undefined,
    addListener: (name: string, listener: (event: object) => void) => {
      native.keyboard.set(name, listener);
      return { remove: () => native.keyboard.delete(name) };
    },
  },
  ActionSheetIOS: { showActionSheetWithOptions: native.picker, dismissActionSheet: vi.fn() },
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
  useColorScheme: () => native.scheme,
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => true,
    announceForAccessibility: () => {},
    announceForAccessibilityWithOptions: vi.fn(),
  },
  Alert: { alert: vi.fn(), prompt: vi.fn() },
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: "SafeAreaProvider",
  SafeAreaView: "SafeAreaView",
  SafeAreaListener: "SafeAreaListener",
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardProvider: "KeyboardProvider" }));
vi.mock("../src/reads-store.ts", () => ({ READS_STORE: {} }));
// The stand-in runtimes here hold no engine to ask about a device that waits (`join-wait.test.ts`).
vi.mock("../src/join-requests.ts", () => ({ askJoins: () => () => {} }));
vi.mock("../src/reads.ts", () => ({
  loadReads: () => ({}),
  readsOn: () => ({}),
  usePhoneReads: () => ({ seen: {}, onRead: native.read }),
}));
vi.mock("../src/runtime.ts", async () => ({
  RuntimeContext: (await import("react")).createContext(null),
  lostMachine: (await import("@clawtrate/core")).createStore(null),
  shownRuntime: (() => {
    const shown = { opened: native.opened };
    return { get: () => native.base ?? shown, subscribe: () => () => {} };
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
    return () => {
      const runtime = useContext(RuntimeContext);
      return runtime?.client
        ? runtime
        : {
            client,
            drafts,
            attached,
            ...(client.store.get().connection.engine && {
              engine: true,
              work,
              redactExcerpt: (s: string) => s,
              arrangements: { get: () => null },
            }),
            setupCodes,
            pickers,
            taps,
            send: native.send,
            redact: (s: string) => s,
          };
    };
  })(),
  useClawtrateState: () => (useContext(RuntimeContext)?.client ?? client).store.get(),
}));
vi.mock("../src/window-shape.tsx", () => ({
  WindowShapeProvider: ({ children }: { children: ReactNode }) =>
    createElement(
      VerticalBarHost.Provider,
      { value: { shape: native.shape, BarView: (props: BarProps) => createElement("Bar", props) } },
      children,
    ),
  useWindowShape: () => native.shape,
}));
vi.mock("../src/screens/Connect.tsx", async (load) => ({
  SessionEnded: (await load<typeof Connect>()).SessionEnded,
  Protocol: "Protocol",
  SetupCodeEntry: "SetupCodeEntry",
  Welcome: "Welcome",
}));
vi.mock("../src/host/index.ts", () => ({
  APP_VERSION: "0.1.0",
  SetupCodeScanner: "Scanner",
  openedJson: native.json,
  whenFileCanOpen: (open: () => void) => {
    if (native.blocked) native.resume = open;
    else open();
    return () => {
      native.resume = null;
    };
  },
}));
vi.mock("../src/components/KeyboardPadding.tsx", () => ({ KeyboardPadding: "KeyboardPadding" }));
vi.mock("../src/components/Creature.tsx", () => ({ Creature: "Creature" }));
vi.mock("../src/screens/Settings.tsx", () => ({ Settings: "Settings" }));
vi.mock("../src/screens/NewBot.tsx", () => ({ NewBotSheet: "NewBotSheet" }));
vi.mock("../src/components/BotCopy.tsx", async (load) => ({
  ...(await load<object>()),
  ImportSheet: "ImportSheet",
  DuplicateSheet: ({
    bot,
    onClose,
    onMaking,
  }: {
    bot: Bot;
    onClose: (copy: null) => void;
    onMaking: (making: boolean) => void;
  }) => {
    useEffect(() => {
      native.duplicateSheets++;
      native.modals++;
      native.peak = Math.max(native.peak, native.modals);
      return () => {
        native.modals--;
      };
    }, []);
    return createElement("DuplicateSheet", { bot, onClose, onMaking });
  },
}));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/ui.tsx", () => ({
  SHEET_TURNS: ["portrait", "landscape"],
  Button: "Button",
  EmptyPane: "EmptyPane",
  PageTitle: "PageTitle",
  Txt: "Txt",
}));
vi.mock("../src/components/icons.tsx", () => ({ ChevronIcon: "ChevronIcon" }));
vi.mock("../src/screens/Home.tsx", () => ({
  Home: ({
    state,
    otherMachines,
    work,
    firstBot,
    besideChat,
    selectedKey,
    onOpenBeside,
    onOpenBot,
    onDuplicate,
    onOpenChat,
    onNewBot,
    onSearch,
    onRoutines,
    apps,
    onNewTask,
    onProfile,
    onSettings,
    onSessionEnded,
  }: ComponentProps<typeof Home>) => {
    const rail = useVerticalBar();
    const navBar = useNavBar();
    return createElement(
      "Home",
      {
        rail,
        navBar,
        engineId: state.connection.gatewayId,
        onPress: () => onOpenBot("spruce"),
        onDuplicate: () => onDuplicate(bot),
        work,
        firstBot,
        besideChat,
        selectedKey,
        onOpenBeside,
        onOpenChat,
        onNewBot,
        onSearch,
        onRoutines,
        apps,
        onPin: () => apps?.onOpen("workouts"),
        onSettings,
        onSessionEnded,
        onNew: () => onNewTask("spruce"),
        onProfile: () => onProfile("spruce"),
      },
      otherMachines,
      rail && createElement(VerticalBar, { actions: [] }),
    );
  },
}));
vi.mock("../src/screens/BotTasks.tsx", () => ({
  BotTasks: ({
    onOpenTask,
    onOpenMain,
    onBack,
    backLabel,
    onRoutines,
    onProfile,
    openKey,
  }: ComponentProps<typeof BotTasks>) =>
    createElement("BotTasks", {
      onPress: () => onOpenTask(first.key),
      onOpenMain,
      openKey,
      onBack,
      backLabel,
      onRoutines,
      onProfile,
    }),
}));
vi.mock("../src/screens/BotProfile.tsx", () => ({
  BotProfile: ({
    state,
    onChat,
    onBack,
    onFiles,
    onRoutines,
    onUsage,
    tasks,
    onDelete,
  }: ComponentProps<typeof BotProfile>) => {
    // A document opened inside the profile, which takes the bar's Back while it is open.
    const [inner, setInner] = useState(false);
    return createElement(
      "BotProfile",
      {
        engineId: state.connection.gatewayId,
        onChat,
        onBack,
        onFiles,
        onRoutines,
        onUsage,
        onDelete,
        tasks,
        inner,
        onInner: () => setInner(true),
      },
      createElement(NavBar, {
        title: "Profile",
        inner: inner ? { back: "Profile", onBack: () => setInner(false) } : undefined,
      }),
    );
  },
  ProfileUsage: "ProfileUsage",
}));
vi.mock("../src/screens/TaskInfo.tsx", () => ({ TaskInfo: "TaskInfo" }));
vi.mock("../src/components/DeleteBotSheet.tsx", () => ({ DeleteBotSheet: "DeleteBotSheet" }));
vi.mock("../src/screens/Chat.tsx", () => ({
  Chat: ({
    autoFocus,
    edit,
    task,
    at,
    covered = false,
    backSwipe,
    onBack,
    backLabel,
    onOpenTask,
    onProfile,
    setupAsk,
    onTasks,
    onInfo,
    sidebar,
    onNewChat,
    onOwnMark,
    gone,
  }: ComponentProps<typeof Chat>) => {
    const rail = useVerticalBar();
    const [place] = useState(() => ({}));
    const links = useContext(ThreadLinksContext);
    const current = useContext(RuntimeContext)?.client ?? client;
    // A page inside the chat that swipes back on its own, as Task info does.
    const [inner, setInner] = useState(false);
    return createElement(
      "Chat",
      {
        autoFocus,
        edit,
        name: task.key,
        gone: gone?.how,
        engineId: current.store.get().connection.gatewayId,
        rail,
        task,
        at,
        setupAsk,
        place,
        covered,
        backLabel,
        onBack,
        onTasks,
        onProfile,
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
        onNewChat,
        onOwnMark,
        onInner: () => setInner(!inner),
        onPress: () => onOpenTask?.({ key: second.key, botId: second.botId, runId: null }),
        onOpenFirst: () => onOpenTask?.({ key: first.key, botId: first.botId, runId: "run-1" }),
      },
      createElement(NavBar, {
        title: task.isMain
          ? current.store.get().bots.find((each) => each.id === task.botId)!.name
          : task.title,
      }),
      backSwipe && createElement(SwipeBack, { ...backSwipe, onBack, children: null }),
      inner &&
        createElement(SwipeBack, { page: "inner", onBack: () => setInner(false), children: null }),
    );
  },
  NoChat: "NoChat",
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
vi.mock("../src/screens/NewTask.tsx", () => ({
  NewTask: ({
    bot,
    edit,
    starts,
    onBack,
    backLabel,
    onCreated,
    onSwitch,
  }: ComponentProps<typeof NewTask>) => {
    const links = useContext(ThreadLinksContext);
    return createElement(
      "NewTask",
      { botId: bot.id, edit, starts, onBack, backLabel, onCreated, onSwitch, links },
      useVerticalBar() && createElement(VerticalBar, { actions: [] }),
      createElement(NavBar, { title: "New task" }),
    );
  },
}));
vi.mock("../src/screens/Search.tsx", () => ({
  Search: ({ covered, others, onOpen, onCancel }: ComponentProps<typeof Search>) => {
    const [results] = useState(() => ({}));
    return createElement("Search", {
      results,
      covered,
      onBack: onCancel,
      onPress: () => onOpen({ kind: "task", key: first.key, botId: first.botId }),
      onBot: () => onOpen({ kind: "bot", botId: first.botId }),
      onAway: () =>
        onOpen({ kind: "away", machine: others![0]!, botId: first.botId, key: second.key }),
      onFile: () => onOpen({ kind: "file", botId: first.botId, path: "maps/plan.txt" }),
      onRoutine: () => onOpen({ kind: "routine", botId: first.botId, id: "tidy" }),
      onApp: () => onOpen({ kind: "app", id: workouts.id }),
      onMessage: () =>
        onOpen({
          kind: "message",
          key: first.key,
          botId: first.botId,
          messageId: "message-1",
          said: "Found",
          query: "garden",
        }),
    });
  },
}));
vi.mock("../src/screens/Apps.tsx", () => ({
  Apps: ({
    pane,
    openId,
    actions,
    onBack,
    onOpen,
    onNew,
    onDeleted,
  }: ComponentProps<typeof Apps>) =>
    createElement("Apps", {
      pane,
      openId,
      deleted: actions.deleted,
      onDeleted,
      onBack,
      onNew,
      onPress: () => onOpen("workouts"),
      onOther: () => onOpen("books"),
      onDelete: () => actions.remove(workouts),
    }),
}));
vi.mock("../src/screens/AppPage.tsx", async () => {
  const { VerticalBar } = await import("../src/components/VerticalBar.tsx");
  return {
    AppPage: ({
      app,
      pane,
      onBack,
      onEdit,
      onAccess,
      onHistory,
      barActions,
    }: ComponentProps<typeof AppPage>) => {
      // The page's own state, as its WebView holds what is half typed.
      const [page] = useState(() => ({}));
      return createElement(
        "AppPage",
        { id: app.id, page, pane, onBack, onPress: onEdit, onAccess, onHistory },
        barActions && createElement(VerticalBar, { actions: barActions }),
      );
    },
  };
});
vi.mock("../src/screens/AppHistory.tsx", () => ({ AppHistory: "AppHistory" }));
vi.mock("../src/screens/AppAccess.tsx", () => ({ AppAccess: "AppAccess" }));
vi.mock("../src/screens/Routines.tsx", async () => {
  const { VerticalBar } = await import("../src/components/VerticalBar.tsx");
  return {
    // A routine's page on the open Duo fills the vertical bar with the items it is given.
    Routines: ({
      id,
      bot,
      pane,
      onBack,
      onRoutine,
      onDeleted,
      onDeleteFailed,
      onTask,
      barActions,
    }: ComponentProps<typeof Routines>) =>
      createElement(
        "Routines",
        {
          id,
          bot,
          pane,
          onBack,
          onDeleted,
          onDeleteFailed,
          onPress: () => onRoutine("tidy"),
          onTask: () => onTask?.(first),
        },
        barActions && createElement(VerticalBar, { actions: barActions }),
      ),
  };
});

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
const workouts: AppSummary = {
  id: "workouts",
  botId: bot.id,
  name: "Workouts",
  icon: "dumbbell",
  tint: "green",
  saved: true,
  taskId: second.key,
  pinnedAt: 1,
  openedAt: null,
  version: 1,
  proposed: null,
  changed: 0,
  updatedAt: 1,
};
const books: AppSummary = { ...workouts, id: "books", name: "Books", taskId: null, pinnedAt: null };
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

/** A paired computer, Forge, numbered by when it was paired. */
const pair = (machines: Store<readonly Runtime[]>, generation: number, withApp = false) => {
  const gatewayId = `engine-${generation}`;
  const stamp = { gatewayId, target: 0, connectedAt: 1 };
  const state = {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...stamp,
      engine: true,
      status: "connected" as const,
      computer: "Forge",
      canOperate: true,
    },
    discovery: {
      ...initialState.discovery,
      status: "ready" as const,
      tasksRead: stamp,
      botsRead: stamp,
    },
    bots: [bot],
    tasksByBot: { [bot.id]: [first, second] },
  };
  return {
    machines,
    generation,
    client: { state, store: createStore(state) },
    engineSession: {
      engineId: gatewayId,
      host: `machine-${generation}.example`,
      computer: "Forge",
      named: true,
      withApp,
    },
    engine: true,
    drafts: createDrafts(memoryStorage()),
    pickers,
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), pickers),
    openApps: { waitingEntries: async () => 0 },
    work,
    send: native.send,
    redact: (s: string) => s,
    redactExcerpt: (s: string) => s,
    arrangements: { get: () => null },
    opened: native.opened,
    taps: {
      launched: () => null,
      listen: (listener: (tap: Tap) => void) => {
        native.tapped = listener;
        return () => {
          native.tapped = null;
        };
      },
    },
  } as unknown as Runtime & { client: { store: Store<ClawtrateState> } };
};

async function draw() {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(createElement(App, {}));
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

/** The system's Back on the screen in front: its own Back. */
async function back(root: ReactTestInstance) {
  const [own] = front(root).findAll((node) => typeof node.props.onBack === "function");
  await press(own!, "onBack");
}

afterEach(async () => {
  await act(async () => trees.splice(0).forEach((tree) => tree.unmount()));
  native.shape = null;
  native.base = null;
  native.picker.mockClear();
  native.scheme = "light";
  client.store.set(initialState);
  botStatus.set(undefined);
  native.cancelSetup.mockClear();
  native.send.mockClear();
  native.launchTap = null;
  native.holdDismiss = native.blocked = false;
  native.duplicateSheets = 0;
  native.modals = native.peak = 0;
  native.dismiss = native.resume = null;
  native.json.mockClear();
  pickers.remove.mockClear();
});

/** Home on an engine; with `apps`, on one that keeps them. */
async function engineHome(apps?: AppSummary[]) {
  client.store.set({
    ...initialState,
    connection: {
      ...initialState.connection,
      engine: true,
      status: "connected",
      gatewayId: "garden",
      canOperate: true,
      ...(apps && { apps: true, canManage: true }),
    },
    discovery: { ...initialState.discovery, status: "ready" },
    bots: [bot],
    tasksByBot: { [bot.id]: [{ ...first, status: "waiting", waitingFor: "question" }, second] },
    ...(apps && { apps }),
  });
  return draw();
}

describe("#3272: screens on the system's stack", () => {
  it("goes from a main chat to its tasks and a task, then Back the same way, each screen kept", async () => {
    const { root } = await shell();
    await press(shown(root, "Home"));
    const main = shown(root, "Chat");
    expect(main.props.name).toBe(mainKey);
    expect(main.props.backLabel).toBe("Back to bots");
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

  it.each([false, true])(
    "#8228: Back from a bot file or routine returns to the same Search (open Duo: %s)",
    async (split) => {
      if (split) native.shape = openDuo;
      const { root } = await engineHome();
      await press(host(root, "Home")[0]!, "onSearch");
      const search = () => host(root, "Search")[0]!;
      const results = search().props.results;
      await press(search(), "onFile");
      const file = shown(root, "TaskInfo");
      expect(file.props).toMatchObject({ bot: { id: first.botId }, searchFile: "maps/plan.txt" });
      await press(file, "onClose");
      expect(search().props.results).toBe(results);
      await press(search(), "onRoutine");
      expect(shown(root, "Routines").props).toMatchObject({ id: "tidy", bot: null });
      await back(root);
      expect(search().props.results).toBe(results);
      expect(search().props.covered).toBe(false);
    },
  );

  it("#8228: on the open Duo, a routine picked beside an open file takes its place", async () => {
    native.shape = openDuo;
    const { root } = await engineHome();
    await press(host(root, "Home")[0]!, "onSearch");
    const search = () => host(root, "Search")[0]!;
    await press(search(), "onFile");
    await press(search(), "onRoutine");
    expect(shown(root, "Routines").props).toMatchObject({ id: "tidy" });
    expect(host(root, "TaskInfo")).toHaveLength(0);
    await press(search(), "onFile");
    expect(host(root, "Routines")).toHaveLength(0);
    await press(shown(root, "TaskInfo"), "onClose");
    expect(host(root, "TaskInfo")).toHaveLength(0);
  });

  it("opens a bot result in its main chat and returns to the same Search", async () => {
    const { root } = await shell();
    await press(shown(root, "Home"), "onSearch");
    const results = shown(root, "Search").props.results;
    await press(shown(root, "Search"), "onBot");
    expect(shown(root, "Chat").props.name).toBe(mainKey);
    expect(shown(root, "Chat").props.backLabel).toBe("Back to Search");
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
    expect(shown(root, "BotTasks")).toBeDefined();
    await back(root);
    expect(shown(root, "Chat").props.name).toBe(mainKey);
    await back(root);
    await press(shown(root, "Home"), "onNew");
    await act(async () => shown(root, "NewTask").props.onCreated(second.key));
    expect(shown(root, "Chat").props.name).toBe(second.key);
  });

  it("ignores a creation that ends after the new task switched bots, even back again", async () => {
    const { root } = await shell();
    client.store.set({
      ...client.store.get(),
      bots: [bot, { ...bot, id: "fir", name: "Fir" }],
      tasksByBot: { ...client.store.get().tasksByBot, fir: [] },
    });
    await press(shown(root, "Home"), "onNew");
    // The send holds the handler from the screen it started on.
    const ended = shown(root, "NewTask").props.onCreated;
    await act(async () => shown(root, "NewTask").props.onSwitch("fir"));
    await act(async () => ended(second.key));
    expect(shown(root, "NewTask").props.botId).toBe("fir");
    await act(async () => shown(root, "NewTask").props.onSwitch(bot.id));
    await act(async () => ended(second.key));
    expect(shown(root, "NewTask").props.botId).toBe(bot.id);
    expect(host(root, "Chat").map((chat) => chat.props.name)).toEqual([mainKey]);
  });

  it("goes Back to a just-created chat from a Messaged task's link to it, kept where it was", async () => {
    const { root } = await shell();
    await press(shown(root, "Home"), "onNew");
    await act(async () => shown(root, "NewTask").props.onCreated(first.key));
    const place = shown(root, "Chat").props.place;
    await press(shown(root, "Chat"));
    expect(shown(root, "Chat").props.name).toBe(second.key);
    await press(shown(root, "Chat"), "onOpenFirst");
    expect(shown(root, "Chat").props.name).toBe(first.key);
    expect(shown(root, "Chat").props.place).toBe(place);
    expect(host(root, "Chat").map((chat) => chat.props.name)).toEqual([mainKey, first.key]);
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
    expect(front(root).props).toMatchObject({
      name: "settings",
      options: { presentation: "formSheet" },
    });
    await act(async () => shown(root, "Settings").props.onClose());
    await press(shown(root, "Home"), "onNewBot");
    expect(front(root).props).toMatchObject({
      name: "newBot",
      options: { presentation: "fullScreenModal" },
    });
    await press(shown(root, "NewBotSheet"), "onImport");
    expect(front(root).props).toMatchObject({
      name: "import",
      options: { presentation: "formSheet" },
    });
    await act(async () => shown(root, "ImportSheet").props.onClose(null));
    expect(shown(root, "Home")).toBeDefined();
  });
});

it("#6036: a file opened in Clawtrate waits for an engine and its connection, then opens Import with the file", async () => {
  const file = {
    uri: "file:///app/Documents/Inbox/wren.clawtrate-bot.json",
    name: "wren.clawtrate-bot.json",
    mimeType: "application/json",
    bytes: 120,
  };
  const renderer = await shell();
  const { root } = renderer;
  await act(async () => native.openedFile!(file));
  expect(host(root, "ImportSheet")).toHaveLength(0);
  // Back from the app the file came from, the engine's connection opens again first.
  const connection = (status: "connecting" | "connected") => {
    const now = client.store.get();
    client.store.set({
      ...now,
      connection: { ...now.connection, engine: true, canOperate: true, status },
    });
    // This mock's state is read as the app draws: drawn again, as the store's change would.
    return act(async () => renderer.update(createElement(App, {})));
  };
  await connection("connecting");
  expect(host(root, "ImportSheet")).toHaveLength(0);
  await connection("connected");
  expect(front(root).props).toMatchObject({
    name: "import",
    options: { presentation: "formSheet" },
  });
  expect(shown(root, "ImportSheet").props.opened).toEqual(file);
  await act(async () => shown(root, "ImportSheet").props.onClose(null));
  expect(shown(root, "Home")).toBeDefined();
});

it("#6036: a file opened before any computer is paired is kept, and Import opens with it once the first one connects", async () => {
  const file = {
    uri: "file:///app/tmp/dev.clawtrate.mobile-Inbox/wren.clawtrate-bot.json",
    name: "wren.clawtrate-bot.json",
    mimeType: "application/json",
    bytes: 120,
  };
  const renderer = await draw();
  const { root } = renderer;
  expect(host(root, "Welcome")).toHaveLength(1);
  await act(async () => native.openedFile!(file));
  expect(host(root, "Welcome")).toHaveLength(1);
  const machines = createStore<readonly Runtime[]>([]);
  native.base = pair(machines, 1);
  machines.set([native.base]);
  await act(async () => renderer.update(createElement(App, {})));
  expect(front(root).props).toMatchObject({ name: "import" });
  const sheet = shown(root, "ImportSheet").props;
  expect(sheet.opened).toEqual(file);
  expect(sheet.state.connection.gatewayId).toBe("engine-1");
});

it("#6036: with several computers paired, a file opened in Clawtrate asks which computer first, then opens Import there", async () => {
  const file = {
    uri: "file:///app/tmp/dev.clawtrate.mobile-Inbox/wren.clawtrate-bot.json",
    name: "wren.clawtrate-bot.json",
    mimeType: "application/json",
    bytes: 120,
  };
  const machines = createStore<readonly Runtime[]>([]);
  const one = pair(machines, 1);
  native.base = one;
  machines.set([one, pair(machines, 2)]);
  const { root } = await draw();
  await act(async () => native.openedFile!(file));
  expect(host(root, "ImportSheet")).toHaveLength(0);
  const [sheet, choose] = native.picker.mock.calls[0]!;
  expect(sheet).toMatchObject({
    title: "Where should the new bot live?",
    options: ["Forge 1", "Forge 2", "Cancel"],
  });
  await act(async () => choose(1));
  expect(front(root).props).toMatchObject({ name: "import" });
  const props = shown(root, "ImportSheet").props;
  expect(props.opened).toEqual(file);
  expect(props.state.connection.gatewayId).toBe("engine-2");
});

it("#8911 #8921: a chat found on another computer opens there, and Back leads to that computer's Home", async () => {
  const machines = createStore<readonly Runtime[]>([]);
  const one = pair(machines, 1);
  native.base = one;
  machines.set([one, pair(machines, 2)]);
  const { root } = await draw();
  await press(host(root, "Home")[0]!, "onSearch");
  await press(shown(root, "Search"), "onAway");
  expect(shown(root, "Chat").props).toMatchObject({ engineId: "engine-2", name: second.key });
  await press(shown(root, "Chat"), "onBack");
  expect(host(front(root), "Home")[0]!.props.engineId).toBe("engine-2");
});

describe("Files opened from another app", () => {
  const file = (name: string, mimeType = "application/pdf", bytes = 120) => ({
    uri: `file:///app/Documents/Inbox/${name}`,
    name,
    mimeType,
    bytes,
  });
  const pdf = file("garden.pdf");
  const picture = file("sky.jpg", "image/jpeg");
  const rows = (root: ReactTestInstance) => root.findAllByProps({ testID: "file-bot" });
  const tap = (row: ReactTestInstance) => act(async () => row.props.onPress({ nativeEvent: {} }));
  const openFile = (given: PickedFile) => act(async () => native.openedFile!(given));
  function paired() {
    const machines = createStore<readonly Runtime[]>([]);
    const one = pair(machines, 1);
    native.base = one;
    machines.set([one]);
    return { machines, one };
  }

  it("#8325: a delivery stored on another computer is settled before any bot can be chosen", async () => {
    const { one, machines } = paired();
    const two = pair(machines, 2);
    const key = draftKey(two.client.state.connection, mainKey);
    const read = Promise.withResolvers<string>();
    two.drafts = createDrafts({ ...memoryStorage(), get: () => read.promise });
    machines.set([one, two]);
    const { root } = await draw();
    await openFile({ ...pdf, opened: "opened-first" });
    await openFile({ ...picture, opened: "opened-next" });
    expect(rows(root)).toHaveLength(0);
    await act(async () =>
      read.resolve(
        JSON.stringify({
          drafts: {},
          held: [],
          returned: [],
          files: { [key]: [["opened-first", pdf.name, pdf.mimeType, pdf.bytes, Date.now()]] },
        }),
      ),
    );
    expect(pickers.remove).toHaveBeenCalledExactlyOnceWith(pdf.uri);
    expect(root.findByProps({ children: picture.name })).toBeDefined();
    await tap(rows(root)[0]!);
    expect(one.attached.get(draftKey(one.client.state.connection, mainKey))).toMatchObject([
      picture,
    ]);
    expect(two.drafts.files()?.get(key)).toMatchObject([{ copy: "opened-first" }]);
  });

  it("#8325: drafts that can't be read hold an opened file back for three seconds only", async () => {
    const { one, machines } = paired();
    const two = pair(machines, 2);
    two.drafts = createDrafts({ ...memoryStorage(), get: () => new Promise(() => {}) });
    machines.set([one, two]);
    const { root } = await draw();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    await openFile({ ...pdf, opened: "opened-first" });
    expect(rows(root)).toHaveLength(0);
    await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)));
    expect(rows(root).length).toBeGreaterThan(0);
  });

  it("#8325: forgetting the last computer clears waiting files before another pairing", async () => {
    const { machines } = paired();
    const renderer = await draw();
    await openFile(pdf);
    await openFile(picture);
    await act(async () => {
      machines.set([]);
      native.base = null;
      renderer.update(createElement(App, {}));
    });
    expect(rows(renderer.root)).toHaveLength(0);
    paired();
    await act(async () => renderer.update(createElement(App, {})));
    expect(rows(renderer.root)).toHaveLength(0);
  });

  it("#8187: shared bots still open Import, including a renamed JSON, while ordinary JSON goes into chat", async () => {
    const { one } = paired();
    const { root } = await draw();
    for (const botFile of [file("wren.clawtratebot"), file("copy.json", "application/json")]) {
      await openFile(botFile);
      expect(shown(root, "ImportSheet").props.opened).toEqual(botFile);
      await act(async () => shown(root, "ImportSheet").props.onClose(null));
    }
    const json = file("notes.clawtrate-bot.json", "application/json");
    native.json.mockResolvedValueOnce("{}");
    await openFile(json);
    expect(host(root, "ImportSheet")).toHaveLength(0);
    expect(rows(root)).toHaveLength(1);
    await tap(rows(root)[0]!);
    expect(one.attached.get(draftKey(one.client.state.connection, mainKey))).toMatchObject([json]);
    expect(pickers.remove).not.toHaveBeenCalled();
  });

  it("#8187: Import handles bot JSON from a newer version or over its size limit, while large ordinary JSON stays attachable", async () => {
    paired();
    const { root } = await draw();
    const large = MAX_BOT_FILE_BYTES + 1;
    native.json.mockResolvedValueOnce('{"formatVersion":999,"format":"clawtrate.bot"}');
    for (const copy of [file("future.json"), file("large.json", "application/json", large)]) {
      await openFile(copy);
      expect(shown(root, "ImportSheet").props.opened).toEqual(copy);
      await act(async () => shown(root, "ImportSheet").props.onClose(null));
    }
    native.json.mockResolvedValueOnce('{"bot":{"format":"clawtrate.bot"}}');
    await openFile(file("notes.json", "application/json", large));
    expect(rows(root)).toHaveLength(1);
  });

  function waitingForImport(withApp = false) {
    const { one, machines } = paired();
    const two = pair(machines, 2, withApp);
    const online = two.client.store.get();
    one.client.store.update((state) => ({ ...state, cantMakeBots: true }));
    two.client.store.set({
      ...online,
      connection: { ...online.connection, status: "disconnected" },
    });
    machines.set([one, two]);
    return () => {
      two.client.store.set(online);
      machines.set([one, two]);
    };
  }

  it("#8187: cancelling a long wait for an offline computer discards the bot and offers the next file", async () => {
    waitingForImport();
    const { root } = await draw();
    vi.useFakeTimers();
    try {
      const copy = file("wren.clawtratebot");
      await openFile(copy);
      await openFile(pdf);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2999);
      });
      expect(native.picker).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(native.picker.mock.calls[0]?.[0]).toMatchObject({
        title: "Waiting for Forge 2…",
        options: ["Cancel"],
        cancelButtonIndex: 0,
      });
      await act(async () => native.picker.mock.calls[0]![1](0));
      expect(pickers.remove).toHaveBeenCalledExactlyOnceWith(copy.uri);
      expect(root.findByProps({ children: pdf.name })).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("#4280: an opened file says which of a Mac's two engines it waits for", async () => {
    waitingForImport(true);
    await draw();
    vi.useFakeTimers();
    try {
      await openFile(file("wren.clawtratebot"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      const [sheet, choose] = native.picker.mock.calls[0]!;
      expect(sheet).toMatchObject({ title: "Waiting for Forge (while Clawtrate is open)…" });
      await act(async () => choose(0));
    } finally {
      vi.useRealTimers();
    }
  });

  it("#4280: an opened file says which of a Mac's two engines has no bot to message", async () => {
    const { one, machines } = paired();
    const two = pair(machines, 2, true);
    two.client.store.update((state) => ({ ...state, bots: [] }));
    machines.set([one, two]);
    const { root } = await draw();
    await openFile(pdf);
    const lines = root
      .findAll((node) => Array.isArray(node.props.children))
      .map((node) => node.props.children.join(""));
    expect(lines).toContain("No bots you can message on Forge (while Clawtrate is open).");
  });

  it("#8187: reconnecting dismisses the wait and resumes the import without a late Cancel losing the file", async () => {
    const connect = waitingForImport();
    const { root } = await draw();
    vi.useFakeTimers();
    try {
      const copy = file("wren.clawtratebot");
      await openFile(copy);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(native.picker).toHaveBeenCalledTimes(1);
      vi.mocked(ActionSheetIOS.dismissActionSheet).mockClear();
      await act(async () => connect());
      expect(ActionSheetIOS.dismissActionSheet).toHaveBeenCalledOnce();
      expect(native.picker.mock.calls[1]?.[0].options).toEqual(["Forge 2", "Cancel"]);
      await act(async () => native.picker.mock.calls[0]![1](0));
      expect(pickers.remove).not.toHaveBeenCalled();
      await act(async () => native.picker.mock.calls[1]![1](0));
      expect(shown(root, "ImportSheet").props.opened).toBe(copy);
    } finally {
      vi.useRealTimers();
    }
  });

  it("#8187: when the last computer connects and none allows adding bots, explain once and offer the next file", async () => {
    const { one, machines } = paired();
    const two = pair(machines, 2);
    const online = { ...two.client.store.get(), cantMakeBots: true as const };
    one.client.store.update((state) => ({ ...state, cantMakeBots: true }));
    two.client.store.set({ ...online, connection: { ...online.connection, status: "connecting" } });
    machines.set([one, two]);
    const { root } = await draw();
    vi.mocked(Alert.alert).mockClear();
    const copy = file("wren.clawtratebot");
    await openFile(copy);
    await openFile(pdf);
    expect(pickers.remove).not.toHaveBeenCalled();
    expect(Alert.alert).not.toHaveBeenCalled();
    await act(async () => {
      two.client.store.set(online);
      machines.set([one, two]);
    });
    expect(Alert.alert).toHaveBeenCalledExactlyOnceWith(
      "You can't add bots on any connected computer.",
    );
    expect(pickers.remove).toHaveBeenCalledExactlyOnceWith(copy.uri);
    expect(root.findByProps({ children: pdf.name })).toBeDefined();
  });

  it("#8187: an open Duplicate stays up, then the file waits for the native presenter to be free", async () => {
    paired();
    const { root } = await draw();
    await press(shown(root, "Home"), "onDuplicate");
    await openFile(pdf);
    expect(rows(root)).toHaveLength(0);
    expect(native.modals).toBe(1);
    native.blocked = true;
    await act(async () => host(root, "DuplicateSheet")[0]!.props.onClose(null));
    expect(rows(root)).toHaveLength(0);
    native.blocked = false;
    await act(async () => native.resume!());
    expect(rows(root)).toHaveLength(1);
    expect(native.peak).toBe(1);
  });

  it("#8187: a file waits behind Settings on the stack", async () => {
    paired();
    const { root } = await draw();
    await press(shown(root, "Home"), "onSettings");
    await openFile(pdf);
    expect(rows(root)).toHaveLength(0);
    await act(async () => shown(root, "Settings").props.onClose());
    expect(rows(root)).toHaveLength(1);
  });

  it("#8187: a pending file leaves an existing computer question and its answer alone", async () => {
    const { one, machines } = paired();
    machines.set([one, pair(machines, 2)]);
    const { root } = await draw();
    await press(host(root, "Home")[0]!, "onNewBot");
    const [, choose] = native.picker.mock.calls[0]!;
    native.blocked = true;
    await openFile(pdf);
    await act(async () => machines.set([one]));
    await act(async () => choose(0));
    expect(shown(root, "NewBotSheet")).toBeDefined();
    expect(rows(root)).toHaveLength(0);
  });

  it("#8187: the next file waits for the native sheet to finish dismissing", async () => {
    paired();
    const { root } = await draw();
    native.holdDismiss = true;
    await openFile(pdf);
    await openFile(picture);
    await tap(root.findByProps({ testID: "file-cancel" }));
    expect(root.findAllByProps({ children: picture.name })).toHaveLength(0);
    await act(async () => native.dismiss!());
    expect(root.findByProps({ children: picture.name })).toBeDefined();
    expect(native.peak).toBe(1);
  });

  it("#8187: a second bot waits until Import on the other computer closes before asking where to put it", async () => {
    const { one, machines } = paired();
    machines.set([one, pair(machines, 2)]);
    const { root } = await draw();
    const first = file("wren.clawtratebot");
    const next = file("robin.clawtratebot");
    await openFile(first);
    await openFile(next);
    await act(async () => native.picker.mock.calls[0]![1](1));
    expect(shown(root, "ImportSheet").props.opened).toEqual(first);
    expect(native.picker).toHaveBeenCalledTimes(1);
    await act(async () => shown(root, "ImportSheet").props.onClose(null));
    expect(native.picker).toHaveBeenCalledTimes(2);
    await act(async () => native.picker.mock.calls[1]![1](0));
    expect(shown(root, "ImportSheet").props.opened).toEqual(next);
  });

  it("#8187: refreshing the same computers leaves the original import choice live", async () => {
    const { one, machines } = paired();
    const two = pair(machines, 2);
    machines.set([one, two]);
    const { root } = await draw();
    await openFile(file("wren.clawtratebot"));
    const [, choose] = native.picker.mock.calls[0]!;
    await act(async () => machines.set([one, two]));
    expect(native.picker).toHaveBeenCalledTimes(1);
    await act(async () => choose(1));
    expect(shown(root, "ImportSheet").props.state.connection.gatewayId).toBe("engine-2");
  });

  it("#8187: cancelling the computer choice for a bot file deletes its copy and offers the next file", async () => {
    const { one, machines } = paired();
    machines.set([one, pair(machines, 2)]);
    const { root } = await draw();
    const botFile = file("wren.clawtratebot");
    await openFile(botFile);
    await openFile(pdf);
    expect(rows(root)).toHaveLength(0);
    const [sheet, choose] = native.picker.mock.calls[0]!;
    await act(async () => choose(sheet.options.indexOf("Cancel")));
    expect(pickers.remove).toHaveBeenCalledExactlyOnceWith(botFile.uri);
    expect(rows(root)).toHaveLength(2);
    expect(root.findByProps({ children: pdf.name })).toBeDefined();
  });

  it("#8187: a launch before pairing waits for the first computer, its bots and its actual main chat key", async () => {
    native.launchFile = pdf;
    const renderer = await draw();
    const { root } = renderer;
    expect(host(root, "Welcome")).toHaveLength(1);
    const { one } = paired();
    const { store } = one.client;
    const online = store.get();
    store.set({ ...online, bots: [], discovery: { ...online.discovery, botsRead: null } });
    await act(async () => renderer.update(createElement(App, {})));
    expect(rows(root)).toHaveLength(0);
    await act(async () =>
      store.set({ ...online, discovery: { ...online.discovery, tasksRead: null } }),
    );
    expect(rows(root)).toHaveLength(0);
    await act(async () =>
      store.set({ ...online, tasksByBot: { [bot.id]: [{ ...second, isMain: true }] } }),
    );
    await tap(rows(root)[0]!);
    expect(shown(root, "Chat").props.name).toBe(second.key);
    expect(one.attached.get(draftKey(online.connection, second.key))).toMatchObject([pdf]);
    expect(one.attached.get(draftKey(online.connection, mainKey))).toEqual([]);
  });

  it("#8187: same-named bots on two computers open the chosen main chat and keep its unsent words and files", async () => {
    const { one, machines } = paired();
    const two = pair(machines, 2);
    machines.set([one, two]);
    const key = draftKey(two.client.state.connection, mainKey);
    await two.drafts.ready;
    two.drafts.set(key, "Look here");
    two.attached.add(key, [pdf]);
    native.shape = duo;
    native.scheme = "dark";
    const { root } = await draw();
    await openFile(picture);
    expect(rows(root).map((row) => row.props.accessibilityLabel)).toEqual([
      "Open chat with Spruce · Forge 1",
      "Open chat with Spruce · Forge 2",
    ]);
    await tap(rows(root)[1]!);
    expect(shown(root, "Chat").props).toMatchObject({ engineId: "engine-2", name: mainKey });
    expect(host(root, "Home")[0]!.props).toMatchObject({
      engineId: "engine-2",
      besideChat: true,
      selectedKey: mainKey,
    });
    expect(two.drafts.get(key)).toBe("Look here");
    expect(two.attached.get(key)).toMatchObject([pdf, picture]);
    expect(one.attached.get(draftKey(one.client.state.connection, mainKey))).toEqual([]);
    expect(native.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "sendMessage" }));
  });

  it("#8187: both scene callbacks can deliver the same copy without asking twice or losing another file", async () => {
    paired();
    native.launchFile = picture;
    const { root } = await draw();
    await openFile({ ...picture });
    await openFile(pdf);
    await tap(root.findByProps({ testID: "file-cancel" }));
    expect(root.findByProps({ children: pdf.name })).toBeDefined();
    await tap(root.findByProps({ testID: "file-cancel" }));
    expect(rows(root)).toHaveLength(0);
    await openFile(picture);
    expect(rows(root)).toHaveLength(1);
  });

  it("#8187: opening a chat leaves the keyboard down while the next file waits for a bot", async () => {
    paired();
    const { root } = await draw();
    await openFile(pdf);
    await openFile(picture);
    await tap(rows(root)[0]!);
    expect(root.findByProps({ children: picture.name })).toBeDefined();
    expect(shown(root, "Chat").props.autoFocus).toBe(false);
    await tap(rows(root)[0]!);
    expect(shown(root, "Chat").props.autoFocus).toBe(true);
  });

  it("#8187: file choices show a picture and name with the computer on a separate line only for multiple computers", async () => {
    const { machines, one } = paired();
    const { root } = await draw();
    await openFile(pdf);
    const first = rows(root)[0]!;
    expect(host(first, "Avatar")[0]?.props.bot).toBe(one.client.store.get().bots[0]);
    expect(host(first, "Txt").map((text) => text.props.children)).toEqual(["Spruce"]);
    expect(first.props.accessibilityLabel).toBe("Open chat with Spruce");
    await act(async () => machines.set([one, pair(machines, 2)]));
    expect(rows(root).map((row) => host(row, "Txt").map((text) => text.props.children))).toEqual([
      ["Spruce", "Forge 1"],
      ["Spruce", "Forge 2"],
    ]);
  });

  it("#8187: a second file waits its turn and cancelling removes only the first copy", async () => {
    const { one } = paired();
    const { root } = await draw();
    await openFile(pdf);
    await openFile(picture);
    expect(root.findByProps({ children: pdf.name })).toBeDefined();
    await tap(root.findByProps({ testID: "file-cancel" }));
    expect(pickers.remove).toHaveBeenCalledExactlyOnceWith(pdf.uri);
    expect(root.findByProps({ children: picture.name })).toBeDefined();
    await tap(rows(root)[0]!);
    expect(one.attached.get(draftKey(one.client.state.connection, mainKey))).toMatchObject([
      picture,
    ]);
    expect(rows(root)).toHaveLength(0);
  });

  it("#8187: the sheet follows another computer as it reconnects and a stale press after Forget cannot choose its replacement", async () => {
    const { machines, one } = paired();
    const two = pair(machines, 2);
    const { store } = two.client;
    const online = store.get();
    store.set({ ...online, connection: { ...online.connection, status: "disconnected" } });
    machines.set([one, two]);
    const { root } = await draw();
    await openFile(pdf);
    expect(rows(root)).toHaveLength(1);
    await act(async () => store.set(online));
    const old = rows(root)[1]!.props.onPress;
    const replacement = pair(machines, 2);
    await act(async () => {
      two.attached.forget();
      machines.set([one, replacement]);
      old({ nativeEvent: {} });
    });
    const key = draftKey(online.connection, mainKey);
    expect(two.attached.get(key)).toEqual([]);
    expect(replacement.attached.get(key)).toEqual([]);
    await tap(rows(root)[1]!);
    expect(replacement.attached.get(key)).toMatchObject([pdf]);
  });

  it("#8187: read-only computers, restricted bots and unwritable main chats cannot be chosen, even on a late press", async () => {
    const { one } = paired();
    const { root } = await draw();
    await openFile(pdf);
    const { store } = one.client;
    const online = store.get();
    const old = rows(root)[0]!.props.onPress;
    for (const change of [
      { connection: { ...online.connection, canOperate: false } },
      { connection: { ...online.connection, onlyReads: true } },
      { bots: [{ ...bot, cantChat: true }] },
      { tasksByBot: { [bot.id]: [{ ...first, isMain: true, cantWrite: true }] } },
    ] satisfies Partial<ClawtrateState>[]) {
      await act(async () => {
        store.set({ ...online, ...change });
        old({ nativeEvent: {} });
      });
      expect(rows(root)).toHaveLength(0);
      expect(host(root, "Chat")).toHaveLength(0);
    }
    await act(async () => host(root, "Modal")[0]!.props.onRequestClose());
    expect(pickers.remove).toHaveBeenCalledExactlyOnceWith(pdf.uri);
  });

  it("#8187: an oversized picture gets the composer's refusal and a full draft refuses the next file in the same words as +", async () => {
    const { one } = paired();
    const { store } = one.client;
    const limits = { files: 2, imageBytes: 1024, fileBytes: 4096, payloadBytes: 8192 };
    store.update((state) => ({
      ...state,
      connection: { ...state.connection, sendLimits: limits },
    }));
    const { root } = await draw();
    const large = { ...picture, bytes: 2048 };
    await openFile(large);
    await tap(rows(root)[0]!);
    const key = draftKey(store.get().connection, mainKey);
    const view = attachedView(
      one.attached.get(key),
      { taskKey: mainKey, text: "", steer: false },
      limits,
    );
    expect(view.rows[0]).toMatchObject({
      picture: true,
      refused: true,
      line: "2 KB. Images can be up to 1 KB.",
    });
    expect(view.sendReason).toBe("Remove the files that are too large to send.");
    const notes = file("notes.txt", "text/plain");
    one.attached.add(key, [notes]);
    await openFile(pdf);
    native.holdDismiss = true;
    vi.mocked(Alert.alert).mockClear();
    await tap(rows(root)[0]!);
    expect(Alert.alert).not.toHaveBeenCalled();
    await act(async () => native.dismiss!());
    expect(native.modals).toBe(0);
    expect(one.attached.get(key)).toMatchObject([large, notes]);
    expect(pickers.remove).toHaveBeenCalledExactlyOnceWith(pdf.uri);
    expect(Alert.alert).toHaveBeenCalledWith(
      "1 file wasn't added. A message can carry up to 2 files.",
    );
  });
});

it("F-707: waiting work stays followed through opening a chat and Back, then releases on settlement", async () => {
  work.follow.mockClear();
  work.unfollow.mockClear();
  const renderer = await engineHome();
  const root = renderer.root;
  const home = shown(root, "Home").props.work;
  expect(work.follow).toHaveBeenCalledExactlyOnceWith(first.key, true);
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
  expect(work.unfollow).toHaveBeenCalledExactlyOnceWith(first.key, true);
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
  expect(shown(root, "Home").props.work.all[0].draft).toBe("Water roses");
  await act(async () => drafts.set(key, ""));
  expect(shown(root, "Home").props.work.all[0].draft).toBeUndefined();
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

it("#8198: the source chat opens over Memory on its computer at the saving message and Back returns there", async () => {
  const { root } = await shell();
  await press(shown(root, "Home"), "onProfile");
  await press(shown(root, "BotProfile"), "onInner");
  const profile = shown(root, "BotProfile").props;
  const at = {
    key: first.key,
    botId: first.botId,
    messageId: "seeds",
    said: "Showing where Spruce saved this.",
  };
  await act(async () => profile.onChat(at));
  expect(shown(root, "Chat").props).toMatchObject({
    name: first.key,
    engineId: profile.engineId,
    at: { messageId: at.messageId, said: at.said },
  });
  await back(root);
  expect(shown(root, "BotProfile").props.inner).toBe(true);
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

describe("#3475: Home's top is the system's navigation bar", () => {
  it("on iPhone, on Home and on All tasks, whose system Back goes to Home", async () => {
    const { root } = await engineHome();
    expect(front(root).props.options).toMatchObject({ title: "Home", headerShown: true });
    expect(shown(root, "Home").props.navBar).toBe(true);
    await act(async () => shown(root, "Home").props.work.toggle());
    expect(front(root).props.name).toBe("all");
    expect(front(root).props.options).toMatchObject({ title: "All tasks", headerShown: true });
    expect(shown(root, "Home").props).toMatchObject({ navBar: true, work: { allTasks: true } });
    await act(async () => front(root).props.onDismissed());
    expect(front(root).props.name).toBe("home");
    expect(shown(root, "Home").props.work.allTasks).toBe(false);
  });

  it("hidden on the folded Duo while Settings covers Home, so the vertical bar holds Settings' own", async () => {
    native.shape = { ...duo, sizeClass: "compact", width: 466 };
    const { root } = await engineHome();
    const home = () =>
      root.find((node) => (node.type as unknown) === "StackScreen" && node.props.name === "home")
        .props.options;
    expect(home().headerShown).toBe(true);
    await press(shown(root, "Home"), "onSettings");
    expect(home().headerShown).toBe(false);
    await press(host(root, "Settings")[0]!, "onClose");
    expect(home().headerShown).toBe(true);
  });

  it("#5813: hidden over a chat when the Duo folds with Settings open beside it, so the vertical bar holds Settings' own, not the chat's Back and More", async () => {
    native.shape = duo;
    const renderer = await engineHome();
    const { root } = renderer;
    await press(host(root, "Home")[0]!);
    await press(host(root, "Home")[0]!, "onSettings");
    native.shape = { ...duo, sizeClass: "compact", width: 466 };
    await act(async () => renderer.update(createElement(App, {})));
    expect(front(root).props.name).toBe("task");
    expect(front(root).props.options.headerShown).toBe(false);
    await press(host(root, "Settings")[0]!, "onClose");
    expect(front(root).props.options.headerShown).toBe(true);
  });

  it("not on the open Duo, where Home sits beside the chat", async () => {
    native.shape = duo;
    const { root } = await engineHome();
    expect(host(root, "Home").map((home) => home.props.navBar)).toEqual([false]);
    expect(
      root.findAll(
        (node) =>
          (node.type as unknown) === "StackScreen" &&
          ["home", "all"].includes(node.props.name) &&
          node.props.options.headerShown !== false,
      ),
    ).toEqual([]);
  });
});

describe("#3418: pushed pages show the system's navigation bar", () => {
  it("on iPhone, over a chat, a bot's tasks, profile and routines, with the chat and Home beneath titled for Back", async () => {
    const { root } = await shell();
    await press(shown(root, "Home"));
    // #3490: the chat's Back is the system's, titled with Home beneath it.
    expect(front(root).props.options).toMatchObject({
      headerShown: true,
      title: "Spruce",
      headerBackTitle: "",
    });
    await press(shown(root, "Chat"), "onTasks");
    expect(front(root).props.options.headerShown).toBe(true);
    await press(shown(root, "BotTasks"), "onProfile");
    expect(front(root).props.options.headerShown).toBe(true);
    await press(shown(root, "BotProfile"), "onRoutines");
    expect(front(root).props.options.headerShown).toBe(true);
    const screens = root.findAll(
      (node) => (node.type as unknown) === "StackScreen" && node.props.navigator === undefined,
    );
    expect(screens.map((each) => [each.props.name, each.props.options.title])).toEqual([
      ["home", "Home"],
      ["task", "Spruce"],
      ["bot", undefined],
      ["profile", "Profile"],
      ["routines", undefined],
    ]);
  });

  it("not on the open Duo, where a profile and routines keep their place beside the list", async () => {
    const { root } = await shell(duo);
    await press(host(root, "Home")[0]!, "onProfile");
    expect(front(root).props.name).toBe("profile");
    expect(front(root).props.options.headerShown).toBe(false);
    await press(shown(root, "BotProfile"), "onRoutines");
    expect(front(root).props.options.headerShown).toBe(false);
  });

  it("#3490: over a new task and the chat that takes its place, titled with the task for the page above", async () => {
    const { root } = await shell();
    await press(shown(root, "Home"), "onNew");
    expect(front(root).props.options).toMatchObject({ headerShown: true, title: "New task" });
    await act(async () => shown(root, "NewTask").props.onCreated(second.key));
    expect(shown(root, "Chat").props.name).toBe(second.key);
    expect(front(root).props.options).toMatchObject({ headerShown: true, title: "First" });
  });

  it("#3490: not over a chat on the open Duo, where it keeps its own header beside the list", async () => {
    const { root } = await shell(duo);
    await press(host(root, "Home")[0]!);
    expect(front(root).props.name).toBe("task");
    expect(front(root).props.options.headerShown).toBe(false);
    expect(front(root).props.options.headerBackTitle).toBeUndefined();
  });

  it("#3418: not over a new task on the open Duo, where it keeps its place beside the list", async () => {
    const { root } = await shell(duo);
    await press(host(root, "Home")[0]!, "onNew");
    expect(front(root).props.name).toBe("new");
    expect(front(root).props.options.headerShown).toBe(false);
  });

  it("whose Back closes a page open inside the screen first, then goes Back", async () => {
    const { root } = await shell();
    await press(shown(root, "Home"), "onProfile");
    await press(shown(root, "BotProfile"), "onInner");
    expect(front(root).props.options.headerBackTitle).toBe("Profile");
    await act(async () => front(root).props.onDismissed());
    expect(shown(root, "BotProfile").props.inner).toBe(false);
    expect(front(root).props.options.headerBackTitle).toBe("");
    await act(async () => front(root).props.onDismissed());
    expect(shown(root, "Home")).toBeDefined();
  });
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

describe("Undo after deleting a routine", () => {
  async function deleted() {
    const renderer = await engineHome();
    const { root } = renderer;
    const stamp = gatewayStamp(client.state.connection);
    const update = async (state: ClawtrateState) => {
      client.store.set(state);
      await act(async () => renderer.update(createElement(App, {})));
    };
    await press(shown(root, "Home"), "onRoutines");
    const remove = (change: string) =>
      act(async () =>
        shown(root, "Routines").props.onDeleted({
          stamp,
          id: "tidy",
          change,
          name: "Tidy",
          bot: bot.name,
          until: Date.now() + 3_600_000,
        }),
      );
    await remove("first");
    const undo = () => host(root, "Button").find((each) => each.props.label === "Undo");
    const words = () =>
      host(root, "Txt").find((each) => each.props.testID === "task-notice-text")?.props.children;
    expect(words()).toBe("Deleted “Tidy” for Spruce");
    return { root, stamp, undo, words, update, remove };
  }

  it("#8240: two Undo presses send only this delete once with the current list, and a late answer leaves the chat open", async () => {
    const { root, stamp, undo, words, update } = await deleted();
    await back(root);
    await update({ ...client.state, routines: { ...client.state.routines, listedOn: 12 } });
    const answer = Promise.withResolvers<unknown>();
    native.send.mockReturnValueOnce(answer.promise);
    const button = undo()!;
    expect(button.props.spoken).toContain("“Tidy” for Spruce");
    await act(async () => {
      button.props.onPress({ nativeEvent: {} });
      button.props.onPress({ nativeEvent: {} });
    });
    expect(native.send.mock.calls).toEqual([
      [
        {
          type: "restoreRoutine",
          id: "tidy",
          ifChange: "first",
          listedOn: 12,
          stamp,
        },
      ],
    ]);
    await act(async () => shown(root, "Home").props.onOpenChat(second));
    await act(async () => answer.resolve({ status: "restored" }));
    expect(shown(root, "Chat").props.name).toBe(second.key);
    expect(words()).toBe("Put back “Tidy” for Spruce");
    expect(undo()).toBeUndefined();
  });

  it.each([
    [
      { status: "unknown", error: "No reply." },
      "Undo for “Tidy” for Spruce not confirmed. No reply.",
    ],
    [{ status: "gone" }, "Couldn't put back “Tidy” for Spruce: it's gone for good."],
    [{ status: "conflict" }, "Couldn't put back “Tidy” for Spruce: it changed meanwhile."],
    [{ status: "refused", error: "Full." }, "Couldn't put back “Tidy” for Spruce: Full."],
    [{ status: "unsupported" }, "This engine can't bring back “Tidy” for Spruce."],
    [
      { status: "not-sent", reason: "admin" },
      "Couldn't put back “Tidy” for Spruce: nothing was sent.",
    ],
  ] as const)("#8240: Undo ends after %j and says why", async (result, line) => {
    const { undo, words } = await deleted();
    native.send.mockResolvedValueOnce(result);
    await press(undo()!);
    expect(words()).toBe(line);
    expect(undo()).toBeUndefined();
  });

  it("#8240: only an unsent Undo can be tried again, never on another computer", async () => {
    const { undo, words, update } = await deleted();
    native.send.mockResolvedValueOnce({ status: "not-sent", reason: "offline" });
    await press(undo()!);
    expect(words()).toContain("nothing was sent");
    const retry = undo()!.props.onPress;
    await update({
      ...client.state,
      connection: { ...client.state.connection, gatewayId: "other" },
    });
    await act(async () => retry({ nativeEvent: {} }));
    expect(native.send).toHaveBeenCalledTimes(1);
    expect(words()).toBeUndefined();
  });

  it("#8240: a different target sends nothing, and Dismiss clears the line", async () => {
    const { root, undo, words, update, stamp } = await deleted();
    await update({
      ...client.state,
      connection: { ...client.state.connection, target: stamp.target + 1 },
    });
    await press(undo()!);
    expect(native.send).not.toHaveBeenCalled();
    expect(words()).toContain("the connection changed");
    expect(undo()).toBeUndefined();
    await press(host(root, "Button").find((each) => each.props.label === "Dismiss")!);
    expect(words()).toBeUndefined();
  });

  it("#8240: the keyboard hides Undo and a covered result waits to speak once", async () => {
    const { root, undo, words } = await deleted();
    await act(async () =>
      native.keyboard.get("keyboardWillShow")!({ endCoordinates: { height: 300 } }),
    );
    expect(words()).toBeUndefined();
    await act(async () => native.keyboard.get("keyboardWillHide")!({}));
    await back(root);
    const answer = Promise.withResolvers<unknown>();
    native.send.mockReturnValueOnce(answer.promise);
    await press(undo()!);
    await press(shown(root, "Home"), "onSettings");
    const say = vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
    say.mockClear();
    await act(async () => answer.resolve({ status: "restored" }));
    expect(words()).toBeUndefined();
    expect(say).not.toHaveBeenCalled();
    await press(shown(root, "Settings"), "onClose");
    expect(say).toHaveBeenCalledExactlyOnceWith("Put back “Tidy” for Spruce", { queue: true });
  });

  it("#8240: a delete failure after Back speaks once without Undo and leaves the previous Undo intact", async () => {
    const { root, stamp, undo, words } = await deleted();
    const failed = shown(root, "Routines").props.onDeleteFailed;
    await back(root);
    const say = vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
    say.mockClear();
    await act(async () => failed(stamp, "Other", "Couldn't delete it. Full."));
    expect(words()).toBe("“Other”: Couldn't delete it. Full.");
    expect(say).toHaveBeenCalledExactlyOnceWith(words(), { queue: true });
    expect(undo()).toBeUndefined();
    await press(host(root, "Button").find((each) => each.props.label === "Dismiss")!);
    expect(words()).toBe("Deleted “Tidy” for Spruce");
    expect(undo()).toBeDefined();
  });

  it("#8240: a late refusal takes the line until dismissed and the newer Undo still works", async () => {
    const { root, remove, undo, words } = await deleted();
    const answer = Promise.withResolvers<unknown>();
    native.send.mockReturnValueOnce(answer.promise);
    await press(undo()!);
    await remove("second");
    const say = vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
    say.mockClear();
    await act(async () => answer.resolve({ status: "refused", error: "Full." }));
    expect(words()).toBe("Couldn't put back “Tidy” for Spruce: Full.");
    expect(say).toHaveBeenCalledExactlyOnceWith(words(), { queue: true });
    expect(undo()).toBeUndefined();
    await press(host(root, "Button").find((each) => each.props.label === "Dismiss")!);
    expect(words()).toBe("Deleted “Tidy” for Spruce");
    native.send.mockResolvedValueOnce({ status: "restored" });
    await press(undo()!);
    expect(native.send).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "restoreRoutine", ifChange: "second" }),
    );
  });

  it("#8240: pressing Undo after a forward clock change clears the expired line", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { undo, words } = await deleted();
      vi.setSystemTime(Date.now() + 3_600_001);
      await press(undo()!);
      expect(words()).toBeUndefined();
      expect(native.send).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("#8240: a later delete replaces a pending Undo and its hour includes time under the keyboard", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { remove, undo, words } = await deleted();
      const answer = Promise.withResolvers<unknown>();
      native.send.mockReturnValueOnce(answer.promise);
      await press(undo()!);
      await remove("second");
      await act(async () => answer.resolve({ status: "restored" }));
      await act(async () => {
        vi.advanceTimersByTime(3_599_999);
      });
      expect(words()).toBe("Deleted “Tidy” for Spruce");
      const late = undo()!.props.onPress;
      await act(async () =>
        native.keyboard.get("keyboardWillShow")!({ endCoordinates: { height: 300 } }),
      );
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      await act(async () => native.keyboard.get("keyboardWillHide")?.({}));
      expect(words()).toBeUndefined();
      await act(async () => late({ nativeEvent: {} }));
      expect(native.send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Undo after deleting a bot", () => {
  async function deleted(chat = false) {
    botStatus.set("removed");
    const renderer = await engineHome();
    const { root } = renderer;
    const before = client.state;
    const stamp = gatewayStamp(before.connection);
    if (chat) await act(async () => shown(root, "Home").props.onOpenChat(second));
    await press(shown(root, chat ? "Chat" : "Home"), "onProfile");
    await act(async () => shown(root, "BotProfile").props.onDelete("Spruce"));
    const update = async (state: ClawtrateState) => {
      client.store.set(state);
      await act(async () => renderer.update(createElement(App, {})));
    };
    await update({ ...before, bots: [], tasksByBot: {} });
    const undo = () => host(root, "Button").find((each) => each.props.label === "Undo");
    const words = () =>
      host(root, "Txt").find((each) => each.props.testID === "task-notice-text")?.props.children;
    expect(undo()).toBeUndefined();
    await act(async () => shown(root, "DeleteBotSheet").props.onStack.deleted(stamp));
    expect(front(root).props.name).toBe("home");
    expect(words()).toBe("Spruce was deleted");
    expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledWith(
      "Spruce was deleted",
      { queue: true },
    );
    return { root, before, stamp, update, undo, words };
  }

  it("#8240: an unconfirmed bot restore waits under Settings and leaves a newer routine Undo intact", async () => {
    const { root, stamp, undo, words } = await deleted();
    const answer = Promise.withResolvers<unknown>();
    native.send.mockReturnValueOnce(answer.promise);
    await press(undo()!);
    await press(shown(root, "Home"), "onRoutines");
    await act(async () =>
      shown(root, "Routines").props.onDeleted({
        stamp,
        id: "tidy",
        change: "next",
        name: "Tidy",
        bot: bot.name,
        until: Date.now() + 3_600_000,
      }),
    );
    await back(root);
    await press(shown(root, "Home"), "onSettings");
    await act(async () => answer.resolve({ kind: "refused", message: "No answer.", again: true }));
    expect(words()).toBeUndefined();
    await press(shown(root, "Settings"), "onClose");
    expect(words()).toContain("No answer.");
    await press(host(root, "Button").find((each) => each.props.label === "Dismiss")!);
    expect(words()).toBe("Deleted “Tidy” for Spruce");
    expect(undo()).toBeDefined();
  });

  it("#8229: two Undo presses restore once, reopen the same chat and announce the newly scheduled routine", async () => {
    const { root, before, stamp, undo, words, update } = await deleted(true);
    const answer = Promise.withResolvers<unknown>();
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(8, 15, 0, 0);
    const routine = { name: "Report", nextRunAt: tomorrow.getTime(), schedule: { kind: "at" } };
    native.send
      .mockReturnValueOnce(answer.promise)
      .mockResolvedValueOnce({ routines: { on: [routine], paused: 0 } });
    const button = undo()!;
    expect(button.props.spoken).toContain("Spruce");
    await act(async () => {
      button.props.onPress({ nativeEvent: {} });
      button.props.onPress({ nativeEvent: {} });
    });
    expect(native.send.mock.calls).toEqual([[{ type: "restoreBot", botId: bot.id, stamp }]]);
    await update(before);
    await act(async () => {
      botStatus.set("ready");
      answer.resolve({ kind: "restored" });
    });
    expect(shown(root, "Chat").props.name).toBe(second.key);
    expect(native.send.mock.calls.at(-1)).toEqual([{ type: "readBotDelete", botId: bot.id }]);
    expect(words()).toBe("Spruce is back. Its next routine is Report, due tomorrow at 8:15 AM.");
    expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenLastCalledWith(
      words(),
      { queue: true },
    );
    expect(undo()).toBeUndefined();
  });

  it("#8229: the line makes room for the keyboard, and Undo is still there after it", async () => {
    const { undo, words } = await deleted();
    await act(async () =>
      native.keyboard.get("keyboardWillShow")!({ endCoordinates: { height: 300 } }),
    );
    expect(words()).toBeUndefined();
    await act(async () => native.keyboard.get("keyboardWillHide")!({}));
    expect(words()).toBe("Spruce was deleted");
    expect(undo()).toBeDefined();
  });

  it("#8229: at the largest text sizes the words take the notice's whole width", async () => {
    native.fontScale = 3.1;
    try {
      const { root } = await deleted();
      const scroll = host(root, "ScrollView").find(
        (each) => each.props.testID === "task-notice-words",
      )!;
      expect(scroll.props.style).toMatchObject({ width: "100%", flexShrink: 0 });
    } finally {
      native.fontScale = 1;
    }
  });

  it("#8229: long words scroll within a third of the screen, and the buttons stay out of them", async () => {
    const { root } = await deleted();
    const scroll = host(root, "ScrollView").find(
      (each) => each.props.testID === "task-notice-words",
    )!;
    expect(scroll.props.style).toMatchObject({ maxHeight: 200 });
    expect(scroll.findAll((node) => node.props.testID === "task-notice-text")).not.toHaveLength(0);
    expect(scroll.findAll((node) => node.props.testID === "task-notice-restore")).toHaveLength(0);
  });

  it("#8229: deleting the same bot while its return is still shown offers Undo again", async () => {
    const { root, before, stamp, undo, words, update } = await deleted();
    await update(before);
    await act(async () => botStatus.set("ready"));
    expect(words()).toBe("Spruce is back");
    await press(shown(root, "Home"), "onProfile");
    await act(async () => shown(root, "BotProfile").props.onDelete("Spruce"));
    await act(async () => botStatus.set("removed"));
    await update({ ...before, bots: [], tasksByBot: {} });
    await act(async () => shown(root, "DeleteBotSheet").props.onStack.deleted(stamp));
    expect(words()).toBe("Spruce was deleted");
    expect(undo()).toBeDefined();
  });

  it.each(["chat", "settings"])(
    "#8229: a slow Undo leaves the person in the %s they opened while waiting",
    async (where) => {
      const { root, before, undo, words, update } = await deleted(true);
      const answer = Promise.withResolvers<unknown>();
      native.send.mockReturnValueOnce(answer.promise);
      await press(undo()!);
      await update(before);
      await act(async () => botStatus.set("ready"));
      const home = shown(root, "Home");
      if (where === "chat") await act(async () => home.props.onOpenChat(first));
      else await press(home, "onSettings");
      await act(async () => answer.resolve({ kind: "restored" }));
      if (where === "chat") expect(shown(root, "Chat").props.name).toBe(first.key);
      else await press(shown(root, "Settings"), "onClose");
      expect(words()).toBe("Spruce is back");
    },
  );

  it("#8229: a result waits for the foreground and counts only visible time without repeating VoiceOver", async () => {
    const { root, words } = await deleted();
    const say = vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
    say.mockClear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const pass = (ms: number) =>
      act(async () => {
        vi.advanceTimersByTime(ms);
      });
    try {
      await act(async () => native.appChanged!("background"));
      await act(async () => botStatus.set("ready"));
      expect(say).not.toHaveBeenCalled();
      await pass(9000);
      await act(async () => native.appChanged!("active"));
      expect(words()).toBe("Spruce is back");
      expect(say).toHaveBeenCalledExactlyOnceWith("Spruce is back", { queue: true });
      await pass(3000);
      await press(shown(root, "Home"), "onSettings");
      await pass(9000);
      await press(shown(root, "Settings"), "onClose");
      expect(say).toHaveBeenCalledTimes(1);
      await pass(4999);
      expect(words()).toBe("Spruce is back");
      await pass(1);
      expect(words()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("#8229: a lost answer offers Undo again on the same computer, a final refusal ends it", async () => {
    const { undo, words, update, stamp } = await deleted();
    native.send.mockResolvedValueOnce({
      kind: "refused",
      message: "The connection dropped before the answer came.",
      again: true,
    });
    await press(undo()!);
    expect(words()).toBe(
      "Couldn't bring Spruce back. The connection dropped before the answer came.",
    );
    await update({
      ...client.state,
      connection: { ...client.state.connection, target: stamp.target + 1 },
    });
    native.send.mockResolvedValueOnce({
      kind: "refused",
      message: "Its folder is gone.",
      again: false,
    });
    await press(undo()!);
    expect(native.send.mock.calls.at(-1)).toEqual([{ type: "restoreBot", botId: bot.id, stamp }]);
    expect(words()).toBe("Couldn't bring Spruce back. Its folder is gone.");
    expect(undo()).toBeUndefined();
  });

  it.each(["ready", undefined] as const)(
    "#8229: a bot restored or purged elsewhere loses Undo on the next engine list (%s)",
    async (status) => {
      const { undo, words } = await deleted();
      expect(undo()).toBeDefined();
      await act(async () => botStatus.set(status));
      expect(undo()).toBeUndefined();
      expect(words()).toBe(
        status ? "Spruce is back" : "Couldn't bring Spruce back. Its folder is gone.",
      );
      expect(native.send).not.toHaveBeenCalled();
    },
  );

  it("#8229: switching computers drops the delete notice", async () => {
    const { undo, words, update } = await deleted();
    await update({
      ...client.state,
      connection: { ...client.state.connection, gatewayId: "other" },
    });
    expect(undo()).toBeUndefined();
    expect(words()).toBeUndefined();
  });
});

describe("#8154: iPhone shortcuts", () => {
  const request = { engineId: "engine-2", botId: shortcutId(bot) };
  const key = `engine-2|${mainKey}`;
  function paired(withApp = false) {
    const machines = createStore<readonly Runtime[]>([]);
    const one = pair(machines, 1);
    const two = pair(machines, 2, withApp);
    machines.set([one, two]);
    native.base = one;
    let listener: () => void;
    const take = vi.fn<Shortcuts["take"]>();
    const shortcuts: Shortcuts = {
      read: () => "[]",
      write: vi.fn(),
      take,
      addListener: (_, next) => {
        listener = next;
        return { remove: vi.fn() };
      },
    };
    one.shortcuts = two.shortcuts = shortcuts;
    return {
      one,
      two,
      shortcuts,
      run: (text?: string) =>
        act(async () => {
          take.mockResolvedValueOnce([{ ...request, ...(text !== undefined && { text }) }]);
          listener();
        }),
    };
  }

  it("#8154: Write appends on the right machine without sending, Open leaves the box alone", async () => {
    const { one, two, run } = paired();
    two.drafts.set(key, "First line");
    const { root } = await draw();
    await run("Second line");
    expect(shown(root, "Chat").props).toMatchObject({
      engineId: "engine-2",
      name: mainKey,
      autoFocus: true,
    });
    expect(two.drafts.get(key)).toBe("First line\nSecond line");
    expect(one.drafts.get(`engine-1|${mainKey}`)).toBe("");
    await run();
    expect(shown(root, "Chat").props.autoFocus).toBe(false);
    await run("");
    expect(shown(root, "Chat").props.autoFocus).toBe(true);
    expect(two.drafts.get(key)).toBe("First line\nSecond line");
    expect(
      native.send.mock.calls.some(
        ([command]) => "type" in command && command.type === "sendMessage",
      ),
    ).toBe(false);
  });

  it("#8154: shortcut words stay with the draft while the box holds a private answer", async () => {
    const { two } = paired();
    await two.drafts.ready;
    two.drafts.set(key, "Answer", undefined, undefined, {
      answer: "question",
      secret: true,
      aside: "Earlier",
    });
    await receiveShortcut(two, { ...request, text: "Later" });
    expect(two.drafts.get(key)).toBe("Answer");
    expect(two.drafts.secret(key)).toBe(true);
    expect(two.drafts.aside(key)).toBe("Earlier\nLater");
  });

  it("#8154: the picker keeps only names and ids, refreshes names and drops forgotten machines and deleted bots", () => {
    const { one, two } = paired();
    const saved = shortcutChoices([one, two], []);
    expect(saved).toEqual([
      { ...request, engineId: "engine-1", name: "Spruce", computer: "Forge 1" },
      { ...request, name: "Spruce", computer: "Forge 2" },
    ]);
    two.client.store.set({
      ...two.client.state,
      bots: [{ ...bot, name: "Fern", theme: "private" }],
    });
    expect(shortcutChoices([two], saved)).toEqual([{ ...request, name: "Fern" }]);
    two.client.store.set({ ...two.client.state, bots: [] });
    expect(shortcutChoices([two], saved)).toEqual([]);
    expect(shortcutChoices([], saved)).toEqual([]);
  });

  it("#8154: a replacement bot with the same id never gets the draft", async () => {
    const { two, run } = paired();
    two.client.store.set({ ...two.client.state, bots: [{ ...bot, botSequence: 42 }] });
    const { root } = await draw();
    await run("Private note");
    expect(Alert.alert).toHaveBeenCalledWith(
      "This bot is no longer available.",
      expect.any(String),
    );
    expect(host(root, "Chat")).toHaveLength(0);
    expect(two.drafts.get(key)).toBe("");
  });

  it("#8154: an offline shortcut survives a relaunch and joins the listed main draft once", async () => {
    const { two, shortcuts } = paired();
    const storage = memoryStorage();
    const online = two.client.state;
    const main = { ...first, isMain: true };
    const field = `engine-2|${main.key}`;
    const saved = shortcutChoices([two], []);
    two.client.store.set(initialState);
    expect(shortcutChoices([two], saved)).toEqual(saved);
    two.drafts = createDrafts(storage);
    await two.drafts.ready;
    two.drafts.set(field, "Earlier");
    await receiveShortcut(two, { ...request, text: "Later" });
    await two.drafts.saveBeforePairing();
    two.drafts = createDrafts(storage);
    const stop = followShortcuts(shortcuts, [two]);
    two.client.store.set({ ...online, tasksByBot: { [bot.id]: [main] } });
    await two.drafts.ready;
    expect(two.drafts.get(field)).toBe("Earlier\nLater");
    expect(two.drafts.get(key)).toBe("");
    stop();
  });

  it("#8154: words for a bot deleted while its computer was away go once the engine lists its bots", async () => {
    const { two, shortcuts } = paired();
    const online = two.client.state;
    await two.drafts.ready;
    two.client.store.set(initialState);
    await receiveShortcut(two, { ...request, text: "Private note" });
    const waits = () => [...two.drafts.list("engine-2").values()].map(({ text }) => text);
    const stop = followShortcuts(shortcuts, [two]);
    two.client.store.set({
      ...online,
      bots: [],
      tasksByBot: {},
      discovery: { ...online.discovery, botsRead: null },
    });
    expect(waits()).toEqual(["Private note"]);
    two.client.store.set({ ...online, bots: [], tasksByBot: {} });
    expect(waits()).toEqual([]);
    stop();
  });

  it("#4280: Shortcuts lists a bot of each of a Mac's two engines apart, and says which can't be reached", async () => {
    const { one, two, run } = paired(true);
    expect(shortcutChoices([one, two], [])).toMatchObject([
      { engineId: "engine-1", computer: "Forge" },
      { engineId: "engine-2", computer: "Forge, while Clawtrate is open" },
    ]);
    const { connection } = two.client.store.get();
    const away = {
      ...connection,
      status: "error" as const,
      error: { code: "UNREACHABLE", message: "", hint: null },
    };
    two.client.store.update((state) => ({ ...state, connection: away }));
    const renderer = await draw();
    vi.mocked(Alert.alert).mockClear();
    await run();
    // It is tried again first (#8923), and that fails too.
    const error = { ...away.error };
    two.client.store.update((state) => ({ ...state, connection: { ...away, error } }));
    await act(async () => renderer.update(createElement(App, {})));
    expect(Alert.alert).toHaveBeenCalledExactlyOnceWith(
      "Can’t reach Forge (while Clawtrate is open).",
      "The chat will open when it reconnects.",
    );
  });

  it("#8154: one shortcut that fails leaves the next one its turn", async () => {
    const { one, two, shortcuts, run } = paired();
    const { root } = await draw();
    vi.spyOn(one.drafts, "reload").mockRejectedValueOnce(new Error("locked"));
    vi.mocked(shortcuts.take).mockResolvedValueOnce([
      { ...request, engineId: "engine-1", text: "First" },
      { ...request, text: "Second" },
    ]);
    await run();
    expect(Alert.alert).toHaveBeenCalledWith("Couldn’t open this shortcut. Try again.");
    expect(two.drafts.get(key)).toBe("Second");
    expect(shown(root, "Chat").props.engineId).toBe("engine-2");
  });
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

  it("#4571 #4509: names from the engine count even when they match the first part of the address", () => {
    const machines = createStore<readonly Runtime[]>([]);
    const paired = (name: string, host: string) => {
      const connection = welcomed(
        initialState.connection,
        {
          t: "welcome",
          protocol: 1,
          engineId: name,
          startId: "s",
          version: "0.0.0",
          scopes: ["read", "operate", "manage"],
          ...(name && { computer: { host: name, os: "macOS 26.1", arch: "arm64" } }),
        },
        1,
        null,
        shownComputer,
      );
      return {
        machines,
        client: { state: { ...initialState, connection } },
        engineSession: { host, computer: connection.computer, named: !!name },
        redact: (text: string) => text,
      } as unknown as Runtime;
    };
    machines.set([
      paired("studio", "studio.example.ts.net"),
      paired("mini.local", "mini.example.ts.net"),
      paired("", "unnamed.example.ts.net"),
    ]);
    expect(machines.get().map(machineLabel)).toEqual(["studio", "mini", "Machine"]);
  });

  it("#9400: puts Duplicate away so its chat shows, but not while the copy is being made", async () => {
    const machines = createStore<readonly Runtime[]>([]);
    native.base = pair(machines, 1);
    const { root } = await draw();
    await press(shown(root, "Home"), "onDuplicate");
    const sheet = () => host(root, "DuplicateSheet");
    await act(async () => sheet()[0]!.props.onMaking(true));
    await act(async () => native.tapped!(tap));
    expect(sheet()).toHaveLength(1);
    await act(async () => sheet()[0]!.props.onMaking(false));
    await act(async () => native.tapped!({ ...tap, taskId: second.key }));
    expect(sheet()).toHaveLength(0);
    expect(shown(root, "Chat").props.name).toBe(second.key);
  });

  function endedAndOther(withApp = false) {
    const machines = createStore<readonly Runtime[]>([]);
    const ended = pair(machines, 1, withApp);
    const store = createStore<ClawtrateState>({
      ...ended.client.state,
      connection: {
        ...ended.client.state.connection,
        status: "error",
        error: { code: DEVICE_SESSION_ENDED, message: "", hint: null },
      },
    });
    const forget = vi.fn(async () => {
      throw new Error("The Keychain refused the delete.");
    });
    Object.assign(ended.client, { store, state: store.get() });
    Object.assign(ended.engineSession!, { forget });
    const other = pair(machines, 2);
    machines.set([ended, other]);
    return { machines, ended, other, forget };
  }

  it("#8528: a computer that leaves the iPhone's list because its session ended says so, once", async () => {
    const { machines, ended, other } = endedAndOther();
    native.base = other;
    await draw();
    vi.mocked(Alert.alert).mockClear();
    await act(async () => {
      machines.set([other]);
      lostMachine.set(ended);
    });
    expect(Alert.alert).toHaveBeenCalledExactlyOnceWith(
      "This iPhone is no longer connected to Forge.",
      "It was removed there, or went unused for 30 days. To use it again, scan a new setup code.",
      undefined,
      { userInterfaceStyle: "light" },
    );
    expect(lostMachine.get()).toBeNull();
  });

  it("#4280: a session that ended on one of a Mac's two engines says which, in the list and gone from it", async () => {
    const { machines, ended, other } = endedAndOther(true);
    const where = "Forge (while Clawtrate is open)";
    native.base = ended;
    const { root } = await draw();
    expect(root.findByType(SessionEnded).props.computer).toBe(where);
    vi.mocked(Alert.alert).mockClear();
    await act(async () => {
      machines.set([other]);
      lostMachine.set(ended);
    });
    // The other engine's, beside this one: the computer's name alone.
    await act(async () => {
      machines.set([ended]);
      lostMachine.set(other);
    });
    // Beside another that says the same, this one isn't told apart by it.
    await act(async () => {
      machines.set([pair(machines, 3, true)]);
      lostMachine.set(ended);
    });
    expect(vi.mocked(Alert.alert).mock.calls.map(([title]) => title)).toEqual(
      [where, "Forge", "Forge"].map((name) => `This iPhone is no longer connected to ${name}.`),
    );
  });

  it("#6613: Home opens the ended computer's setup and forget choices", async () => {
    const { ended, other } = endedAndOther();
    native.base = other;
    const { root } = await draw();
    const homes = host(root, "Home");
    expect(homes[0]!.props.onSessionEnded).toBeUndefined();
    expect(homes[1]!.props.engineId).toBe(ended.engineSession!.engineId);
    await press(homes[1]!, "onSessionEnded");
    const choices = host(root, "Button").map((button) => button.props.testID);
    expect(choices).toContain("engine-ended-scan");
    expect(choices).toContain("forget-computer");
  });

  it("#2074: the active computer's session ended and its deletion and Forget both fail: the other saved one still opens from that screen", async () => {
    const { machines, ended, other, forget } = endedAndOther();
    native.base = ended;
    const { root } = await draw();
    const button = (testID: string) =>
      root.find((node) => (node.type as unknown) === "Button" && node.props.testID === testID);
    native.picker.mockImplementationOnce((_, choose) => choose(0));
    await press(button("forget-computer"));
    expect(forget).toHaveBeenCalledOnce();
    expect(root.findAll((node) => node.props.testID === "forget-error")).not.toEqual([]);
    expect(host(root, "Home")).toEqual([]);

    expect(button("use-another-machine").props.label).toBe("Use another computer");
    await press(button("use-another-machine"));
    // On the other's Home, with the ended one still listed, to be forgotten later.
    expect(host(root, "Home").map((home) => home.props.engineId)).toEqual(["engine-2", "engine-1"]);
    expect(machines.get()).toEqual([ended, other]);
  });

  it("#3721: Home, Settings and taps distinguish identical bot and task IDs on same-named machines", async () => {
    const machines = createStore<readonly Runtime[]>([]);
    const one = pair(machines, 1),
      two = pair(machines, 2);
    native.base = one;
    machines.set([one, two]);
    const renderer = await draw();
    const { root } = renderer;
    const homes = host(root, "Home");
    expect(homes.map((home) => home.props.engineId)).toEqual(["engine-1", "engine-2"]);
    expect(machines.get().map(machineLabel)).toEqual(["Forge 1", "Forge 2"]);
    await press(homes[1]!);
    expect(shown(root, "Chat").props.engineId).toBe("engine-2");
    await back(root);
    await press(host(root, "Home")[0]!, "onSettings");
    const settings = shown(root, "Settings");
    await act(async () => {
      settings.props.onClose();
      settings.props.onOpen(one, {
        name: "profile",
        page: "overview",
        botId: bot.id,
        fromHome: true,
        ...gatewayStamp(one.client.state.connection),
      });
    });
    expect(shown(root, "BotProfile").props.engineId).toBe("engine-1");
    await back(root);
    await press(host(root, "Home")[1]!);
    expect(shown(root, "Chat").props.engineId).toBe("engine-2");
    for (const shape of [
      duo,
      { ...duo, width: 950, height: 720 },
      { ...duo, width: 390, height: 720, sizeClass: "compact" as const },
    ]) {
      native.shape = shape;
      await act(async () => renderer.update(createElement(App, {})));
      expect(shown(root, "Chat").props.engineId).toBe("engine-2");
    }
    await act(async () => native.tapped!(tap));
    expect(shown(root, "Chat").props).toMatchObject({ name: first.key, engineId: "engine-1" });
    await act(async () => native.tapped!({ ...tap, engineId: "engine-2" }));
    expect(shown(root, "Chat").props).toMatchObject({ name: first.key, engineId: "engine-2" });
    expect(machines.get().map(machineLabel)).toEqual(["Forge 1", "Forge 2"]);
    await act(async () => native.tapped!({ ...tap, engineId: "gone" }));
    expect(host(root, "Chat")).toHaveLength(0);
    await press(host(root, "Home")[0]!, "onNewBot");
    const [sheet, choose] = native.picker.mock.calls[0]!;
    expect(sheet.options).toEqual(["Forge 1", "Forge 2", "Cancel"]);
    await act(async () => choose(0));
    expect(shown(root, "NewBotSheet").props.state.connection.gatewayId).toBe("engine-1");
  });

  /** Two computers, the second not connected yet, and a notification of its task. */
  async function waitingTap(at: Partial<ConnectionState>, launched = false) {
    const machines = createStore<readonly Runtime[]>([]);
    const one = pair(machines, 1),
      two = pair(machines, 2);
    native.base = one;
    machines.set([one, two]);
    const online = two.client.store.get();
    const connection = { ...online.connection, ...at };
    two.client.store.set({ ...online, connection });
    const notice = { ...tap, engineId: "engine-2" };
    if (launched) one.taps!.launched = () => notice;
    vi.mocked(Alert.alert).mockClear();
    const renderer = await draw();
    const redraw = () => act(async () => renderer.update(createElement(App, {})));
    return {
      root: renderer.root,
      redraw,
      tapped: () => act(async () => native.tapped!(notice)),
      // This mock's state is read as the app draws: drawn again, as the store's change would.
      become: async (next: Partial<ConnectionState>, over: Partial<ClawtrateState> = {}) => {
        const now = two.client.store.get();
        two.client.store.set({ ...now, ...over, connection: { ...now.connection, ...next } });
        await redraw();
      },
    };
  }
  const failed = (retryAt: number) => ({ status: "reconnecting" as const, retryAt });
  const connected = { status: "connected" as const, retryAt: null };
  const connecting = { status: "connecting" as const, retryAt: null };

  it("#8923: for a computer that can't be reached says so, then opens its chat once it is back", async () => {
    const { root, tapped, become } = await waitingTap(failed(1));
    await tapped();
    // Its last try may be from before the tap, so it is tried again first.
    expect(native.send).toHaveBeenCalledWith({ type: "retry" });
    expect(Alert.alert).not.toHaveBeenCalled();
    await become(connecting);
    expect(Alert.alert).not.toHaveBeenCalled();
    await become(failed(2));
    await become(failed(3));
    expect(Alert.alert).toHaveBeenCalledExactlyOnceWith(
      "Can’t reach Forge 2.",
      "The chat will open when it reconnects.",
    );
    expect(host(root, "Chat")).toHaveLength(0);
    await become(connected);
    expect(shown(root, "Chat").props).toMatchObject({ name: first.key, engineId: "engine-2" });
    expect(Alert.alert).toHaveBeenCalledOnce();
  });

  it("#8923: tapped as the app comes back opens its chat without a word, unless the try then fails", async () => {
    for (const fails of [false, true]) {
      const { root, tapped, become } = await waitingTap({ status: "disconnected", retryAt: null });
      await tapped();
      await become(connecting);
      expect(Alert.alert).not.toHaveBeenCalled();
      if (fails) await become(failed(1));
      await become(connected);
      expect(shown(root, "Chat").props).toMatchObject({ name: first.key, engineId: "engine-2" });
      expect(Alert.alert).toHaveBeenCalledTimes(fails ? 1 : 0);
    }
  });

  it("#8923: for a computer that refused the last try asks for another, and says so only if that fails", async () => {
    const refusal = (code: string) => ({
      status: "error" as const,
      error: { code, message: "Refused.", hint: null },
    });
    const { root, tapped, become } = await waitingTap(refusal("WRONG_ENGINE"));
    await tapped();
    expect(native.send).toHaveBeenCalledExactlyOnceWith({ type: "retry" });
    expect(Alert.alert).not.toHaveBeenCalled();
    await become({ ...connecting, error: null });
    expect(Alert.alert).not.toHaveBeenCalled();
    await become(refusal("WRONG_ENGINE"));
    expect(Alert.alert).toHaveBeenCalledOnce();
    await become({ ...connected, error: null });
    expect(shown(root, "Chat").props).toMatchObject({ name: first.key, engineId: "engine-2" });

    // An ended session is never dialled again, so nothing is asked or promised.
    native.send.mockClear();
    const ended = await waitingTap(refusal(DEVICE_SESSION_ENDED));
    await ended.tapped();
    expect(native.send).not.toHaveBeenCalled();
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it("#8923: a connection that only dropped is no failed try", async () => {
    const { tapped, become } = await waitingTap(connected);
    await become({}, { discovery: { ...initialState.discovery, status: "loading" } });
    await tapped();
    await become(failed(1));
    expect(Alert.alert).not.toHaveBeenCalled();
    await become(failed(2));
    expect(Alert.alert).toHaveBeenCalledOnce();
  });

  it("#8923: that launched the app over a slow connection opens its chat without a word", async () => {
    const { root, become } = await waitingTap(connecting, true);
    const { discovery } = initialState;
    await become({}, { discovery });
    await become(connected, { discovery: { ...discovery, status: "loading" } });
    expect(host(root, "Chat")).toHaveLength(0);
    const read = { gatewayId: "engine-2", target: 0, connectedAt: 1 };
    await become({}, { discovery: { ...discovery, status: "ready", tasksRead: read } });
    expect(shown(root, "Chat").props).toMatchObject({ name: first.key, engineId: "engine-2" });
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it("#8923: that waits for its computer leaves a person who opened another chat there", async () => {
    const { root, tapped, become } = await waitingTap(failed(1));
    await tapped();
    await press(host(front(root), "Home")[0]!);
    expect(shown(root, "Chat").props).toMatchObject({ name: mainKey, engineId: "engine-2" });
    await become(connected);
    expect(shown(root, "Chat").props.name).toBe(mainKey);
  });

  it.each([true, false])(
    "#8923: for a computer the phone has forgotten leaves a person who opened another chat (all known: %s)",
    async (known) => {
      const { root, redraw, become } = await waitingTap(connected);
      await press(host(front(root), "Home")[1]!);
      await back(root);
      const old = pair(createStore<readonly Runtime[]>([]), 3);
      if (!known) {
        Object.assign(old.engineSession!, { engineId: undefined });
        Object.assign(old.client.state.connection, { gatewayId: null });
        (native.base!.machines as Store<readonly Runtime[]>).update((all) => [...all, old]);
      }
      await become(failed(1));
      await act(async () => native.tapped!({ ...tap, engineId: "engine-9" }));
      await press(host(front(root), "Home")[0]!);
      await become(connected);
      Object.assign(old.engineSession!, { engineId: "engine-3" });
      await redraw();
      expect(shown(root, "Chat").props).toMatchObject({ name: mainKey, engineId: "engine-2" });
    },
  );

  it.each([null, duo])(
    "#8923: that launched the app before its computer is known opens its chat (%o)",
    async (shape) => {
      native.shape = shape;
      const machines = createStore<readonly Runtime[]>([]);
      const one = pair(machines, 1);
      Object.assign(one.engineSession!, { engineId: undefined });
      native.base = one;
      machines.set([one]);
      const online = one.client.store.get();
      const connection = { ...online.connection, ...connecting, gatewayId: null };
      Object.assign(one.client, { state: { ...online, connection } });
      one.client.store.set({ ...online, connection });
      one.taps!.launched = () => ({ ...tap, engineId: "engine-1" });
      const renderer = await draw();
      Object.assign(one.client, { state: online });
      one.client.store.set(online);
      await act(async () => renderer.update(createElement(App, {})));
      expect(shown(renderer.root, "Chat").props.name).toBe(first.key);
    },
  );

  it("#8923: that waits still opens after the app itself folds, unfolds or puts a chat's key right", async () => {
    const { root, redraw, tapped, become } = await waitingTap(connected);
    await press(host(front(root), "Home")[1]!);
    expect(shown(root, "Chat").props).toMatchObject({ name: mainKey, engineId: "engine-2" });
    await become(failed(1));
    await tapped();
    const main = { ...second, isMain: true };
    await become({}, { tasksByBot: { [bot.id]: [first, main] } });
    expect(shown(root, "Chat").props.name).toBe(main.key);
    for (const shape of [duo, null, duo]) {
      native.shape = shape;
      await redraw();
    }
    await become(connected);
    expect(shown(root, "Chat").props.name).toBe(first.key);
  });

  it.each(["onSearch", "onAll", "onSettings"])(
    "#8923: that waits leaves a person who went on beside the chat on the open Duo (%s)",
    async (opens) => {
      native.shape = duo;
      const { root, tapped, become } = await waitingTap(failed(1));
      await tapped();
      const [home] = host(root, "Home");
      if (opens === "onAll") await act(async () => home!.props.work.toggle());
      else await press(home!, opens);
      await become(connected);
      expect(host(root, "Chat")).toHaveLength(0);
    },
  );

  it("#4280: a Mac's two engines are told apart by which runs only while Clawtrate is open, in lists, beside a bot and in a sentence", async () => {
    const machines = createStore<readonly Runtime[]>([]);
    const named = (...withApp: boolean[]) => {
      machines.set(withApp.map((own, at) => pair(machines, at + 1, own)));
      return machines.get().map((each) => [machineLabel(each), sharedMachineInside(each)]);
    };
    const open = "Forge, while Clawtrate is open";
    const own = [open, "Forge (while Clawtrate is open)"];
    const both = [["Forge", "Forge"], own];
    expect(named(false, true)).toEqual(both);
    expect(named(true, false)).toEqual(both.toReversed());
    // Two that say the same, or nothing as an older engine does, are numbered as before.
    const numbered = ["Forge 1", "Forge 2"].map((name) => [name, name]);
    expect(named(true, true)).toEqual(numbered);
    expect(named(false, false)).toEqual(numbered);
    expect(named(false, true, false)).toEqual([numbered[0], own, numbered[1]]);
    // Alone, it is the computer's one engine for this phone.
    expect(named(true)).toEqual([["Forge", undefined]]);

    named(false, true);
    native.base = machines.get()[0]!;
    const { root } = await draw();
    await press(host(root, "Home")[0]!, "onNewBot");
    expect(native.picker.mock.lastCall![0].options).toEqual(["Forge", open, "Cancel"]);

    // A notification goes by its engine, whatever the two are called.
    for (const engineId of ["engine-2", "engine-1"]) {
      await act(async () => native.tapped!({ ...tap, engineId }));
      expect(shown(root, "Chat").props.engineId).toBe(engineId);
    }
  });

  it("#7457: a widget button fills an empty draft and adds each new line once without sending", async () => {
    const machines = createStore<readonly Runtime[]>([]);
    const phone = pair(machines, 1);
    machines.set([phone]);
    native.base = phone;
    const { root } = await draw();
    const { key } = phone.drafts.place(phone.client.state.connection, first.key);
    const button = (say: string) => act(async () => native.tapped!({ ...tap, say }));
    await button("Swap dinner");
    expect(shown(root, "Chat").props.name).toBe(first.key);
    expect(phone.drafts.get(key)).toBe("Swap dinner");
    await button("Show the recipe");
    await button("Swap dinner");
    expect(phone.drafts.get(key)).toBe("Swap dinner\nShow the recipe");
    expect(native.send).not.toHaveBeenCalled();
  });

  it("#7457: a widget button at launch waits for the task list and the saved draft", async () => {
    const machines = createStore<readonly Runtime[]>([]);
    const phone = pair(machines, 1);
    machines.set([phone]);
    native.base = phone;
    const read = Promise.withResolvers<string>();
    phone.drafts = createDrafts({ ...memoryStorage(), get: () => read.promise });
    const { drafts, client } = phone;
    const listed = client.store.get();
    const { key } = drafts.place(listed.connection, first.key);
    phone.taps!.launched = () => ({ ...tap, say: "Swap dinner" });
    const store = createStore<ClawtrateState>({
      ...listed,
      discovery: initialState.discovery,
      tasksByBot: {},
    });
    Object.assign(client, { store });
    const renderer = await draw();
    expect(host(renderer.root, "Chat")).toHaveLength(0);
    await act(async () => {
      store.set(listed);
      renderer.update(createElement(App, {}));
    });
    expect(shown(renderer.root, "Chat").props.name).toBe(first.key);
    expect(drafts.get(key)).toBe("");
    await act(async () => {
      read.resolve(JSON.stringify({ drafts: { [key]: "Use the beans" } }));
      await drafts.ready;
    });
    expect(drafts.get(key)).toBe("Use the beans\nSwap dinner");
    expect(native.send).not.toHaveBeenCalled();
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
    expect(shown(root, "Chat").props.name).toBe(first.key);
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

  it("takes Settings away without putting an update's end away; swiping Settings down does", async () => {
    const { root } = await engineHome();
    await onEngine();
    client.store.set({
      ...client.store.get(),
      engineUpdate: { phase: "rolled-back", version: "1.0.0" },
    });
    await press(shown(root, "Home"), "onSettings");
    await act(async () => native.tapped!(tap));
    expect(shown(root, "Chat").props.name).toBe(first.key);
    expect(native.send).not.toHaveBeenCalled();
    await back(root);
    await back(root);
    await back(root);
    await press(shown(root, "Home"), "onSettings");
    await press(front(root), "onDismissed");
    expect(shown(root, "Home")).toBeDefined();
    expect(native.send.mock.calls).toEqual([[{ type: "dismissEngineUpdate" }]]);
  });

  it("waits behind Delete Bot, which stays to say how the delete went, then opens its task", async () => {
    const renderer = await engineHome();
    const { root } = renderer;
    await onEngine();
    await act(async () => renderer.update(createElement(App, {})));
    await press(shown(root, "Home"), "onProfile");
    await act(async () => shown(root, "BotProfile").props.onDelete("Spruce"));
    const sheet = shown(root, "DeleteBotSheet");
    await act(async () => native.tapped!(tap));
    expect(shown(root, "DeleteBotSheet")).toBe(sheet);
    await act(async () => sheet.props.onClose());
    expect(shown(root, "Chat").props.name).toBe(first.key);
  });

  it("#8387: New bot on the stack reopens the paired computer's draft in a fresh runtime", async () => {
    const storage = memoryStorage();
    const launch = async () => {
      const machines = createStore<readonly Runtime[]>([]);
      const phone = pair(machines, 1);
      phone.drafts = createDrafts(storage);
      native.base = phone;
      machines.set([phone]);
      const tree = await draw();
      await press(shown(tree.root, "Home"), "onNewBot");
      return { tree, sheet: shown(tree.root, "NewBotSheet").props.draftState };
    };
    const { tree, sheet } = await launch();
    await act(async () => sheet.patch({ name: "Ada" }));
    await act(async () => tree.unmount());
    expect((await launch()).sheet.draft.name).toBe("Ada");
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
      expect(shown(root, "Chat").props.name).toBe(first.key);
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

const duo: WindowShape = {
  width: 800,
  height: 850,
  sizeClass: "regular",
  hasHinge: true,
  verticalBarEdge: "none",
  safeArea: { top: 0, bottom: 0, left: 0, right: 0 },
  regions: [],
};

/** A left-pane page swiped back, as the native stack hands it on. */
async function goBack(root: ReactTestInstance) {
  await act(async () => front(root, "left").props.onDismissed());
}

it("F-005: unfolding keeps the first bot form in Home beside the empty chat", async () => {
  const stamp = { gatewayId: "garden", target: 1, connectedAt: 2 };
  client.store.set({
    ...initialState,
    connection: {
      ...initialState.connection,
      ...stamp,
      engine: true,
      status: "connected",
      canOperate: true,
      canManage: true,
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
  await act(async () => home().open(home().all.find((row: Task) => row.key === second.key)));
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
  await goBack(root);
  expect(host(root, "ConversationList")).toHaveLength(0);
  expect(chat().props.place).toBe(place);
  await change({ ...duo, sizeClass: "compact", width: 466 });
  await back(root);
  expect(host(root, "Chat")).toHaveLength(0);
  await change(duo);
  expect(chat().props.name).toBe(first.key);
});

it("F-553: Open beside keeps the right task mounted while reading another", async () => {
  native.shape = duo;
  const { root } = await engineHome();
  const home = () => host(root, "Home")[0]!.props;
  await act(async () =>
    home().work.open(home().work.all.find((row: Task) => row.key === second.key)),
  );
  const chat = host(root, "Chat")[0]!;
  await act(async () => home().onOpenBeside(first));
  expect(host(root, "Chat").map((node) => node.props.name)).toEqual([first.key, second.key]);
  await goBack(root);
  expect(host(root, "Chat")).toEqual([chat]);
});

it("#3617: on the Duo, a chat opened beside has New chat and Mark as yours, which opens Settings at this device's row", async () => {
  native.shape = duo;
  const { root } = await engineHome();
  const home = () => host(root, "Home")[0]!.props;
  await act(async () =>
    home().work.open(home().work.all.find((row: Task) => row.key === second.key)),
  );
  await act(async () => home().onOpenBeside(first));
  const beside = () => host(root, "Chat").find((node) => node.props.name === first.key)!;
  expect(host(root, "Settings")).toHaveLength(0);
  await press(beside(), "onOwnMark");
  expect(host(root, "Settings")[0]!.props).toMatchObject({
    visible: true,
    atOwnMark: true,
    fullScreen: true,
  });
  await press(host(root, "Settings")[0]!, "onClose");
  expect(host(root, "Settings")).toHaveLength(0);
  await press(beside(), "onNewChat");
  expect(host(root, "NewTask")).toHaveLength(1);
});

describe("a chat that another device settled or deleted (#8479)", () => {
  const WORDS = "A long message about the garden plan";
  const key = "0b9c7a52-7f43-4a53-9f0e-3c8f7f2a11d4";
  const long = { ...first, key };
  const place = draftKey({ gatewayId: "garden", target: 0 }, key);

  /** Home with the chat listed, words typed in it, and an engine that has it `settled` or not at all. */
  async function typed(settled: boolean) {
    native.send.mockImplementation(async (command) => {
      const asked = command as { type: string; keys: string[] };
      if (asked.type === "listArchived")
        return { tasks: settled ? [{ key, archivedAt: 1 }] : [], more: false };
      if (asked.type === "missingTasks") return settled ? [] : asked.keys;
      return undefined;
    });
    onTestFinished(() => {
      native.send.mockReset();
      drafts.set(place, "");
    });
    drafts.set(place, WORDS);
    const renderer = await engineHome();
    const { root } = renderer;
    const list = (tasks: Task[], bots = [bot]) =>
      act(async () => {
        const { connection, discovery, ...state } = client.store.get();
        client.store.set({
          ...{ ...state, connection, bots },
          discovery: { ...discovery, tasksRead: { ...connection } as never },
          tasksByBot: Object.fromEntries(bots.map(({ id }) => [id, tasks])),
        });
        renderer.update(createElement(App, {}));
      });
    await list([long, second]);
    return {
      root,
      list,
      open: () =>
        act(async () =>
          host(root, "Home")[0]!.props.onOpenChat({ key, botId: bot.id, runId: null }),
        ),
      chats: () => host(root, "Chat").map(({ props }) => [props.name, props.gone]),
      texts: () => host(root, "Txt").map(({ props }) => props.children),
      button: (id: string) => host(root, "Button").find(({ props }) => props.testID === id),
    };
  }

  it("#8479: stays under the profile over it, and is that chat again once it is listed", async () => {
    const { root, list, open, chats } = await typed(true);
    await open();
    await press(shown(root, "Chat"), "onProfile");
    await list([second]);
    expect(host(front(root), "BotProfile")).toHaveLength(1);
    expect(chats()).toEqual([[key, "settled"]]);
    await back(root);
    expect(shown(root, "Chat").props.name).toBe(key);
    await list([long, second]);
    expect(chats()).toEqual([[key, undefined]]);
    // Emptied, it closes as ever.
    await act(async () => drafts.set(place, ""));
    await list([second]);
    expect(chats()).toEqual([]);
  });

  it("#8479: leaves the profile of a bot deleted elsewhere for the chat, which says so", async () => {
    const { root, list, open, texts } = await typed(false);
    await open();
    await press(shown(root, "Chat"), "onProfile");
    await list([], []);
    expect(host(root, "BotProfile")).toHaveLength(0);
    expect(host(root, "Chat")).toHaveLength(0);
    expect(texts()).toContain("Spruce isn’t on this computer any more, nor is this chat.");
    expect(texts()).toContain(WORDS);
  });

  it("#8479: stays in the open Duo's side pane, beside the chat on the right", async () => {
    native.shape = duo;
    const { root, list, chats } = await typed(true);
    const home = () => host(root, "Home")[0]!.props;
    await act(async () =>
      home().work.open(home().work.all.find((row: Task) => row.key === second.key)),
    );
    await act(async () => home().onOpenBeside(long));
    await list([second]);
    expect(chats()).toEqual([
      [key, "settled"],
      [second.key, undefined],
    ]);
  });

  it("#8479: Home says where the words of a deleted chat are, and Show opens them to discard", async () => {
    const { root, list, texts, button } = await typed(false);
    await list([second]);
    const line = "You have an unsent message in a deleted chat.";
    expect(texts()).toContain(line);
    expect(button("task-notice-restore")!.props.label).toBe("Show");
    await press(button("task-notice-restore")!);
    expect(texts()).not.toContain(line);
    expect(texts()).toContain("This chat was deleted.");
    expect(texts()).toContain(WORDS);
    await press(button("unsent-discard")!);
    expect(drafts.get(place)).toBe("");
    expect(shown(root, "Home")).toBeDefined();
  });

  it("#8479: on the open Duo the words of a deleted chat open beside Home, with Back in the bar", async () => {
    native.shape = { ...duo, verticalBarEdge: "right", nativeBar: true };
    const { root, list, texts, button } = await typed(false);
    await list([second]);
    await press(button("task-notice-restore")!);
    expect(host(root, "Home")).toHaveLength(1);
    expect(texts()).toContain(WORDS);
    const items = host(root, "Bar").flatMap(({ props }) => props.items as { id: string }[]);
    expect(items.map(({ id }) => id)).toContain("back");
    // Undo on the Mac: the words are in the chat again.
    await list([long, second]);
    expect(texts()).not.toContain(WORDS);
    expect(drafts.get(place)).toBe(WORDS);
  });

  it("#8479: Home says nothing of the words of a settled chat", async () => {
    const { list, texts } = await typed(true);
    await list([second]);
    expect(native.send).toHaveBeenCalledWith(expect.objectContaining({ keys: [key] }));
    expect(texts()).not.toContain("You have an unsent message in a deleted chat.");
  });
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

it("F-671: a task link selects the same conversation as its row on the open Duo", async () => {
  const { root } = await shell(duo);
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
  const chat = () => shown(root, "Chat");
  const list = () => host(root, "ConversationList")[0]!;
  await press(host(root, "Home")[0]!);
  await press(list());
  expect(list().props.selectedKey).toBe(first.key);
  await press(list(), "onOpenMain");
  await act(async () => chat().props.onTaskLink({ gateway: gatewayId, key: first.key }));
  expect(list().props.selectedKey).toBe(first.key);
  expect(chat().props.name).toBe(first.key);
});

it("uses the Duo chat pane's Back and leaves the adjacent list alone", async () => {
  const { root } = await shell(duo);
  await press(host(root, "Home")[0]!);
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
  await back(root);
  expect(host(root, "BotTasks")).toHaveLength(1);
  expect(front(root).findAll((node) => (node.type as unknown) === "NoChat")).toHaveLength(1);
  await press(host(root, "BotTasks")[0]!, "onBack");
  expect(shown(root, "Chat").props.name).toBe(mainKey);
  await back(root);
  expect(host(root, "Home")).toHaveLength(1);
});

it("F-671: a task link reads the folded posture without an engine update", async () => {
  native.shape = duo;
  const renderer = await engineHome();
  const { root } = renderer;
  const gatewayId = "a".repeat(64);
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
  await act(async () => renderer.update(createElement(App, {})));
  const home = host(root, "Home")[0]!.props.work;
  await act(async () => home.open(home.all.find((row: Task) => row.key === first.key)));
  native.shape = { ...duo, sizeClass: "compact", width: 466 };
  await act(async () => renderer.update(createElement(App, {})));
  await act(async () =>
    shown(root, "Chat").props.onTaskLink({ gateway: gatewayId, key: second.key }),
  );
  expect(shown(root, "Chat").props.name).toBe(second.key);
  await back(root);
  expect(shown(root, "BotTasks")).toBeDefined();
  await back(root);
  expect(shown(root, "Chat").props.name).toBe(mainKey);
  await back(root);
  expect(shown(root, "Home")).toBeDefined();
});

it("F-207: a ready cold-start notification opens over tasks and the main conversation", async () => {
  native.launchTap = { engineId: "garden", botId: bot.id, taskId: first.key };
  const now = initialState;
  client.store.set({
    ...now,
    connection: { ...now.connection, status: "connected", gatewayId: "garden", connectedAt: 1 },
    discovery: {
      ...now.discovery,
      status: "ready",
      tasksRead: { gatewayId: "garden", target: 0, connectedAt: 1 },
    },
    bots: [bot],
    tasksByBot: { [bot.id]: [first] },
  });
  const { root } = await draw();
  expect(shown(root, "Chat").props.name).toBe(first.key);
  await back(root);
  expect(shown(root, "BotTasks")).toBeDefined();
  await back(root);
  expect(shown(root, "Chat").props.name).toBe(mainKey);
  await back(root);
  expect(shown(root, "Home")).toBeDefined();
});

it("F-006: a created task settles to its listed session without replacing its screen", async () => {
  const renderer = await engineHome();
  const { root } = renderer;
  const state = client.store.get();
  client.store.set({
    ...state,
    discovery: {
      ...state.discovery,
      tasksRead: { ...gatewayStamp(state.connection), connectedAt: state.connection.connectedAt },
    },
  });
  await act(async () => renderer.update(createElement(App, {})));
  await act(async () => shown(root, "Home").props.work.start(bot.id));
  expect(shown(root, "NewTask").props.links.tasks.map((task: Task) => task.key)).toContain(
    first.key,
  );
  await act(async () => shown(root, "NewTask").props.onCreated("created"));
  const place = shown(root, "Chat").props.place;
  const listed: Task = {
    ...first,
    key: "created",
    sessionId: "real-session",
    title: "Listed task",
    status: "running",
  };
  client.store.set({ ...client.store.get(), tasksByBot: { [bot.id]: [first, listed] } });
  await act(async () => renderer.update(createElement(App, {})));
  expect(shown(root, "Chat").props.task).toEqual(listed);
  expect(shown(root, "Chat").props.place).toBe(place);
  client.store.set({ ...client.store.get(), tasksByBot: { [bot.id]: [first] } });
  await act(async () => renderer.update(createElement(App, {})));
  expect(host(root, "Chat")).toHaveLength(0);
});

it("F-553: unfolded message search keeps its anchor and Search state across folding", async () => {
  const renderer = await engineHome();
  const { root } = renderer;
  await press(shown(root, "Home"), "onSearch");
  const results = host(root, "Search")[0]!.props.results;
  native.shape = duo;
  await act(async () => renderer.update(createElement(App, {})));
  expect(host(root, "Search")[0]!.props.results).toBe(results);
  await press(host(root, "Search")[0]!, "onMessage");
  expect(host(root, "Chat").at(-1)!.props.at).toMatchObject({
    messageId: "message-1",
    query: "garden",
  });
});

it("F-555: All tasks remains under its chat after unfolding and folding", async () => {
  const renderer = await engineHome();
  const { root } = renderer;
  await act(async () => shown(root, "Home").props.work.toggle());
  const all = shown(root, "Home").props.work;
  await act(async () => all.open(all.all.find((row: Task) => row.key === first.key)));
  native.shape = duo;
  await act(async () => renderer.update(createElement(App, {})));
  native.shape = { ...duo, sizeClass: "compact", width: 466 };
  await act(async () => renderer.update(createElement(App, {})));
  await back(root);
  expect(shown(root, "Home").props.work.allTasks).toBe(true);
});

it("F-553: the in-pane bot list keeps its main row beside profiles and routines", async () => {
  native.shape = duo;
  const { root } = await engineHome();
  await press(host(root, "Home")[0]!);
  await press(host(root, "Chat").at(-1)!, "onTasks");
  const list = host(root, "BotTasks")[0]!;
  expect(list.props.onOpenMain).toBeTypeOf("function");
  await press(list, "onProfile");
  const visible = (node: ReactTestInstance) => {
    for (let parent = node.parent; parent; parent = parent.parent)
      if (parent.props.accessibilityElementsHidden) return false;
    return true;
  };
  expect(host(root, "Home").some(visible) || host(root, "BotTasks").some(visible)).toBe(true);
  await act(async () => shown(root, "BotProfile").props.tasks.onAll());
  expect(host(root, "BotTasks").some(visible)).toBe(true);
  await press(host(root, "BotTasks")[0]!, "onRoutines");
  expect(host(root, "Home").some(visible) || host(root, "BotTasks").some(visible)).toBe(true);
});

it("F-667: Search beside an open Duo chat keeps that chat in place", async () => {
  native.shape = duo;
  const { root } = await engineHome();
  await press(host(root, "Home")[0]!);
  const chat = shown(root, "Chat").props.place;
  await press(host(root, "Home")[0]!, "onSearch");
  expect(host(root, "Search")).toHaveLength(1);
  expect(shown(root, "Chat").props.place).toBe(chat);
  await press(host(root, "Search")[0]!, "onBack");
  expect(host(root, "Search")).toHaveLength(0);
  expect(shown(root, "Chat").props.place).toBe(chat);
});

it("F-667: a pending task list shows the bot's tasks until the task arrives", async () => {
  const renderer = await shell();
  const { root } = renderer;
  await press(shown(root, "Home"));
  await press(shown(root, "Chat"), "onTasks");
  await press(shown(root, "BotTasks"));
  const screen = front(root);
  client.store.set({ ...client.store.get(), tasksByBot: {} });
  await act(async () => renderer.update(createElement(App, {})));
  expect(shown(root, "BotTasks")).toBeDefined();
  client.store.set({ ...client.store.get(), tasksByBot: { [bot.id]: [first, second] } });
  await act(async () => renderer.update(createElement(App, {})));
  expect(shown(root, "Chat").props.name).toBe(first.key);
  expect(front(root)).toBe(screen);
});

it("#3272: unfolding the bot task list restores its main conversation beside it", async () => {
  const renderer = await engineHome();
  const { root } = renderer;
  await press(shown(root, "Home"));
  await press(shown(root, "Chat"), "onTasks");
  native.shape = duo;
  await act(async () => renderer.update(createElement(App, {})));
  expect(shown(root, "Chat").props.name).toBe(mainKey);
});

it("#3272: unfolding All tasks restores the last chat beside it", async () => {
  const renderer = await engineHome();
  const { root } = renderer;
  const work = shown(root, "Home").props.work;
  await act(async () => work.open(work.all.find((row: Task) => row.key === first.key)));
  await back(root);
  await act(async () => shown(root, "Home").props.work.toggle());
  native.shape = duo;
  await act(async () => renderer.update(createElement(App, {})));
  expect(shown(root, "Chat").props.name).toBe(first.key);
});

it("#3272: chained Messaged links keep the same Back destinations as main", async () => {
  const { root } = await engineHome();
  await press(shown(root, "Home"));
  await press(shown(root, "Chat"), "onOpenFirst");
  await press(shown(root, "Chat"));
  await back(root);
  expect(shown(root, "Chat").props.name).toBe(first.key);
  await back(root);
  expect(shown(root, "BotTasks")).toBeDefined();
});

it("#3272: Duo Settings dismisses without moving the open chat", async () => {
  native.shape = { ...duo, nativeBar: true, verticalBarEdge: "right" };
  const { root } = await engineHome();
  await press(host(root, "Home")[0]!);
  const screen = front(root);
  const place = shown(root, "Chat").props.place;
  await press(host(root, "Home")[0]!, "onSettings");
  const settings = host(root, "Settings")[0]!;
  expect(settings.props).toMatchObject({ visible: true, fullScreen: true });
  expect(settings.props.onStack).toBeUndefined();
  expect(shown(root, "Chat").props.rail).toBe(false);
  await press(settings, "onClose");
  expect(host(root, "Settings")[0]!.props.visible).toBe(false);
  expect(front(root)).toBe(screen);
  expect(shown(root, "Chat").props.place).toBe(place);
  expect(shown(root, "Chat").props.rail).toBe(true);
});

it("#3272: open Duo Home controls move from the rail to the top beside a chat", async () => {
  native.shape = { ...duo, nativeBar: true, verticalBarEdge: "right" };
  const { root } = await engineHome();
  expect(host(root, "Home")[0]!.props.rail).toBe(true);
  expect(host(root, "NoChat")).toHaveLength(1);
  await press(host(root, "Home")[0]!);
  expect(host(root, "Home")[0]!.props.rail).toBe(false);
  expect(shown(root, "Chat").props.rail).toBe(true);
  expect(shown(root, "Chat").props.onToggleSidebar).toBeTypeOf("function");
  await back(root);
  expect(host(root, "Home")[0]!.props.rail).toBe(true);
  expect(host(root, "NoChat")).toHaveLength(1);
});

it("#3321: unfolding and folding back keeps the bot's task list", async () => {
  const renderer = await engineHome();
  const { root } = renderer;
  await press(shown(root, "Home"));
  await press(shown(root, "Chat"), "onTasks");
  native.shape = duo;
  await act(async () => renderer.update(createElement(App, {})));
  native.shape = { ...duo, sizeClass: "compact", width: 466 };
  await act(async () => renderer.update(createElement(App, {})));
  expect(shown(root, "BotTasks")).toBeDefined();
  await back(root);
  expect(shown(root, "Chat").props.name).toBe(mainKey);
  await back(root);
  expect(shown(root, "Home")).toBeDefined();
});

it("#3321: unfolding and folding back keeps the Duplicate sheet open", async () => {
  const renderer = await engineHome();
  const { root } = renderer;
  await press(shown(root, "Home"), "onDuplicate");
  native.shape = duo;
  await act(async () => renderer.update(createElement(App, {})));
  native.shape = { ...duo, sizeClass: "compact", width: 466 };
  await act(async () => renderer.update(createElement(App, {})));
  expect(host(root, "DuplicateSheet")[0]!.props.bot).toBe(bot);
  expect(native.duplicateSheets).toBe(1);
});

it("#3369: Home opens All bots on the phone and Back returns through the list", async () => {
  const { root } = await engineHome();
  await press(shown(root, "Home"), "onRoutines");
  expect(shown(root, "Routines").props).toMatchObject({ bot: null, id: null });
  await press(shown(root, "Routines"));
  expect(shown(root, "Routines").props.id).toBe("tidy");
  await back(root);
  expect(shown(root, "Routines").props.id).toBeNull();
  await back(root);
  expect(shown(root, "Home")).toBeDefined();
});

it("#3395: the open Duo's sections are tabs in the app's accent, one chosen", async () => {
  native.shape = { ...duo, nativeBar: true, verticalBarEdge: "right" };
  const renderer = await engineHome();
  const bar = () => host(renderer.root, "Bar")[0]!.props as BarProps;
  const tabs = () =>
    bar()
      .items.filter((item) => item.group === "bottom")
      .map(({ id, symbol, selected }) => ({ id, symbol, selected }));
  expect(tabs()).toEqual([
    { id: "section-bots", symbol: "person.2", selected: true },
    { id: "section-routines", symbol: "clock", selected: false },
  ]);
  expect(bar().tint).toBe(LIGHT.accent);
  native.scheme = "dark";
  await act(async () => renderer.update(createElement(App, {})));
  expect(bar().tint).toBe(DARK.accent);
  await act(async () => bar().onItemPress({ nativeEvent: { id: "section-routines" } }));
  expect(tabs().map((tab) => tab.selected)).toEqual([false, true]);
});

it("#3369: the Duo keeps the chosen section and routine across a fold", async () => {
  const open = { ...duo, nativeBar: true, verticalBarEdge: "right" } as const;
  native.shape = open;
  const renderer = await engineHome();
  const { root } = renderer;
  const bar = () => host(root, "Bar")[0]!.props as BarProps;
  const select = (id: string) => act(async () => bar().onItemPress({ nativeEvent: { id } }));
  const selected = () => bar().items.find((item) => item.selected)?.title;
  expect(host(root, "Home")[0]!.props.onRoutines).toBeUndefined();
  expect(selected()).toBe("Bots");
  vi.mocked(selectionAsync).mockClear();
  await select("section-routines");
  await select("section-routines");
  expect(selectionAsync).toHaveBeenCalledTimes(1);
  expect(selected()).toBe("Routines");
  const list = () => host(front(root, "left"), "Routines")[0]!;
  expect(list().props).toMatchObject({ pane: "list", bot: null });
  await press(list());
  expect(shown(root, "Routines").props).toMatchObject({ pane: "detail", id: "tidy" });
  native.shape = { ...open, sizeClass: "compact", width: 466 };
  await act(async () => renderer.update(createElement(App, {})));
  expect(shown(root, "Routines").props.id).toBe("tidy");
  expect(host(root, "Bar").flatMap((node) => node.props.items)).toEqual([]);
  native.shape = open;
  await act(async () => renderer.update(createElement(App, {})));
  expect(selected()).toBe("Routines");
  expect(shown(root, "Routines").props.id).toBe("tidy");
  await select("section-bots");
  expect(selected()).toBe("Bots");
  expect(host(root, "Home")).toHaveLength(1);
});

it("#3396: on the open Duo a routine's page holds the vertical bar, with the list toggle and sections", async () => {
  native.shape = { ...duo, nativeBar: true, verticalBarEdge: "right" };
  const { root } = await engineHome();
  const ids = () =>
    host(root, "Bar").map((bar) => (bar.props as BarProps).items.map((item) => item.id));
  const select = (id: string) =>
    act(async () => (host(root, "Bar")[0]!.props as BarProps).onItemPress({ nativeEvent: { id } }));
  await select("section-routines");
  expect(ids()).toEqual([["section-bots", "section-routines"]]);
  await press(host(root, "Routines")[0]!);
  expect(shown(root, "Routines").props).toMatchObject({ pane: "detail", id: "tidy" });
  // One bar, filled by the routine's page.
  expect(ids()).toEqual([["conversation-list-toggle", "section-bots", "section-routines"]]);
});

const openDuo = { ...duo, nativeBar: true, verticalBarEdge: "right" } as const;
const foldedDuo = { ...openDuo, sizeClass: "compact", width: 466 } as const;
const bar = (root: ReactTestInstance) =>
  host(root, "Bar").flatMap((each) => (each.props as BarProps).items);
const pressBar = (root: ReactTestInstance, id: string) =>
  act(async () => (host(root, "Bar")[0]!.props as BarProps).onItemPress({ nativeEvent: { id } }));

it.each([false, true])(
  "#7785: Home, Search and Recently deleted work with no bots (open Duo: %s)",
  async (duo) => {
    if (duo) native.shape = openDuo;
    const renderer = await engineHome([{ ...workouts, botId: "", taskId: null }]);
    const { root } = renderer;
    const state = client.store.get();
    const stamp = { gatewayId: "garden", target: 1, connectedAt: 2 };
    client.store.set({
      ...state,
      bots: [],
      tasksByBot: {},
      connection: { ...state.connection, ...stamp },
      discovery: { ...state.discovery, botsRead: stamp, tasksRead: stamp },
    });
    await act(async () => renderer.update(createElement(App, {})));
    const home = () => host(root, "Home")[0]!;
    expect(home().props.firstBot.first).toBeNull();
    expect(home().props.onNewBot).toBeDefined();
    await press(home(), "onSearch");
    await press(host(root, "Search")[0]!, "onApp");
    expect(shown(root, "AppPage").props.id).toBe("workouts");
    if (duo) await pressBar(root, "section-bots");
    else {
      await back(root);
      await back(root);
    }
    client.store.set({ ...client.store.get(), apps: [], removedAppsWithoutBot: true });
    await act(async () => renderer.update(createElement(App, {})));
    expect(home().props.firstBot.first).toBeNull();
    if (duo) await pressBar(root, "section-apps");
    else await act(async () => home().props.apps.onAll());
    await press(host(root, "Apps")[0]!, "onDeleted");
    expect(shown(root, "AppHistory").props.page).toBe("Recently deleted");
  },
);

it("#6634: Home opens the apps and an app, and each Back returns the way it came", async () => {
  const { root } = await engineHome([workouts, books]);
  const home = shown(root, "Home").props.apps;
  await act(async () => home.onAll());
  await press(shown(root, "Apps"), "onOther");
  expect(shown(root, "AppPage").props.id).toBe("books");
  await back(root);
  expect(shown(root, "Apps")).toBeDefined();
  await back(root);
  // A pinned app is one tap from Home, and Back from it is Home.
  await press(shown(root, "Home"), "onPin");
  expect(shown(root, "AppPage").props.id).toBe("workouts");
  await back(root);
  await press(shown(root, "Home"), "onRoutines");
  expect(shown(root, "Routines").props).toMatchObject({ bot: null, id: null });
});

it("#6634: an engine that keeps no apps shows no way to them", async () => {
  native.shape = openDuo;
  const { root } = await engineHome();
  expect(host(root, "Home")[0]!.props.apps).toBeUndefined();
  expect(bar(root).map((item) => item.id)).toEqual(["section-bots", "section-routines"]);
});

it("#6634: Edit tags the original chat or a new task with the app", async () => {
  const { root } = await engineHome([workouts, books]);
  await press(shown(root, "Home"), "onPin");
  const { page } = shown(root, "AppPage").props;
  await press(shown(root, "AppPage"));
  expect(shown(root, "Chat").props).toMatchObject({ name: second.key, edit: { id: "workouts" } });
  await back(root);
  expect(shown(root, "AppPage").props.page).toBe(page);
  await back(root);
  await act(async () => shown(root, "Home").props.apps.onOpen("books"));
  await press(shown(root, "AppPage"));
  expect(shown(root, "NewTask").props).toMatchObject({
    botId: "spruce",
    edit: { id: "books" },
    starts: undefined,
  });
});

it("#7033: a device that only reads can browse Apps but cannot start one", async () => {
  const renderer = await engineHome([]);
  const state = client.store.get();
  client.store.set({
    ...state,
    connection: { ...state.connection, onlyReads: true, canManage: false },
  });
  await act(async () => renderer.update(createElement(App, {})));
  await act(async () => shown(renderer.root, "Home").props.apps.onAll());
  expect(shown(renderer.root, "Apps").props.onNew).toBeUndefined();
});

it("#6634: New app asks a bot in a new task", async () => {
  const { root } = await engineHome([]);
  await act(async () => shown(root, "Home").props.apps.onAll());
  await press(shown(root, "Apps"), "onNew");
  expect(shown(root, "NewTask").props).toMatchObject({
    botId: "spruce",
    starts: "Make me an app: ",
  });
});

it("#6634: the open Duo has Apps beside Bots, its list on the left and the app on the right", async () => {
  native.shape = openDuo;
  const { root } = await engineHome([workouts, books]);
  expect(bar(root).filter((item) => item.group === "bottom")).toMatchObject([
    { id: "section-bots", title: "Bots", selected: true },
    { id: "section-apps", title: "Apps", selected: false },
  ]);
  await pressBar(root, "section-apps");
  const list = () => host(front(root, "left"), "Apps")[0]!;
  expect(list().props).toMatchObject({ pane: "list", openId: null });
  expect(host(front(root), "EmptyPane")[0]!.props.body).toBe("Pick an app");
  await press(list());
  expect(shown(root, "AppPage").props).toMatchObject({ id: "workouts", pane: "detail" });
  // The list is beside it: no Back of its own.
  expect(shown(root, "AppPage").props.onBack).toBeUndefined();
  expect(list().props.openId).toBe("workouts");
  expect(bar(root).map((item) => item.id)).toEqual([
    "conversation-list-toggle",
    "section-bots",
    "section-apps",
  ]);
  await press(list(), "onOther");
  expect(host(root, "AppPage").map((each) => each.props.id)).toEqual(["books"]);
  await pressBar(root, "section-bots");
  expect(bar(root).find((item) => item.selected)?.id).toBe("section-bots");
  expect(host(root, "AppPage")).toHaveLength(0);
});

it("#6634: New app stays beside Apps across a fold and Back from its chat restores the open app", async () => {
  native.shape = openDuo;
  const renderer = await engineHome([workouts]);
  const { root } = renderer;
  const list = () => host(front(root, "left"), "Apps")[0]!;
  await pressBar(root, "section-apps");
  await press(list());
  const { page } = shown(root, "AppPage").props;
  await press(list(), "onNew");
  const request = shown(root, "NewTask");
  expect(
    bar(root)
      .filter((item) => item.selected)
      .map((item) => item.id),
  ).toEqual(["section-apps"]);
  await press(list(), "onNew");
  expect(shown(root, "NewTask")).toBe(request);
  for (const shape of [foldedDuo, openDuo]) {
    native.shape = shape;
    await act(async () => renderer.update(createElement(App, {})));
    expect(shown(root, "NewTask")).toBe(request);
  }
  expect(list()).toBeDefined();
  await act(async () => request.props.onCreated(second.key));
  expect(shown(root, "Chat").props).toMatchObject({
    name: second.key,
    backLabel: "Back to Apps",
    onToggleSidebar: undefined,
  });
  expect(list()).toBeDefined();
  await back(root);
  expect(shown(root, "AppPage").props.page).toBe(page);
});

it("#6634: Back from New app on the Duo restores the empty Apps pane", async () => {
  native.shape = openDuo;
  const { root } = await engineHome([workouts]);
  await pressBar(root, "section-apps");
  await press(host(front(root, "left"), "Apps")[0]!, "onNew");
  await back(root);
  expect(host(front(root, "left"), "Apps")).toHaveLength(1);
  expect(shown(root, "EmptyPane").props.body).toBe("Pick an app");
});

it.each(["workouts", "books"])(
  "#6634: editing %s stays beside Apps even after removing the tag",
  async (id) => {
    native.shape = openDuo;
    const { root } = await engineHome([workouts, books]);
    await pressBar(root, "section-apps");
    await press(host(front(root, "left"), "Apps")[0]!, id === "books" ? "onOther" : "onPress");
    const page = shown(root, "AppPage");
    await press(page);
    const edit = shown(root, id === "books" ? "NewTask" : "Chat");
    expect(edit.props.edit.id).toBe(id);
    await act(async () => edit.props.edit.remove());
    expect(host(front(root, "left"), "Apps")).toHaveLength(1);
    expect(edit.props.backLabel).toBe("Back to Apps");
    if (id === "books") await press(host(front(root, "left"), "Apps")[0]!, "onOther");
    else await back(root);
    expect(shown(root, "AppPage")).toBe(page);
  },
);

it("#6634: with apps, the open Duo's Routines is on Home, and Bots leads back from it", async () => {
  native.shape = openDuo;
  const { root } = await engineHome([workouts]);
  await press(host(root, "Home")[0]!, "onRoutines");
  const list = () => host(front(root, "left"), "Routines")[0]!;
  expect(list().props).toMatchObject({ pane: "list", bot: null });
  expect(bar(root).find((item) => item.selected)?.id).toBe("section-bots");
  await press(list());
  expect(shown(root, "Routines").props).toMatchObject({ pane: "detail", id: "tidy" });
  await pressBar(root, "section-bots");
  expect(host(front(root, "left"), "Home")).toHaveLength(1);
  await press(host(root, "Home")[0]!, "onRoutines");
  await press(list(), "onBack");
  expect(host(front(root, "left"), "Home")).toHaveLength(1);
});

it("#6634: folding and unfolding keeps the same page of the open app, opened either way up", async () => {
  native.shape = openDuo;
  const renderer = await engineHome([workouts]);
  const { root } = renderer;
  const to = async (shape: WindowShape) => {
    native.shape = shape;
    await act(async () => renderer.update(createElement(App, {})));
  };
  await pressBar(root, "section-apps");
  await press(host(front(root, "left"), "Apps")[0]!);
  const { page } = shown(root, "AppPage").props;
  await to(foldedDuo);
  expect(shown(root, "AppPage").props).toMatchObject({ id: "workouts", page });
  await to(duo);
  expect(host(front(root, "left"), "Apps")[0]!.props.openId).toBe("workouts");
  expect(shown(root, "AppPage").props).toMatchObject({ page, pane: "detail" });
  await to({ ...openDuo, verticalBarEdge: "left" });
  expect(shown(root, "AppPage").props.page).toBe(page);
  await to(foldedDuo);
  await back(root);
  await back(root);
  await press(shown(root, "Home"), "onPin");
  const pinned = shown(root, "AppPage").props.page;
  await to(openDuo);
  expect(shown(root, "AppPage").props).toMatchObject({ page: pinned, pane: "detail" });
  expect(host(front(root, "left"), "Apps")[0]!.props.openId).toBe("workouts");
});

it("#7033: history opens over the right app and leaves with it, Recently deleted stays on the empty list", async () => {
  const renderer = await engineHome([workouts]);
  const { root } = renderer;
  await act(async () => shown(root, "Home").props.apps.onAll());
  await press(shown(root, "Apps"));
  await act(async () => shown(root, "AppPage").props.onHistory("What changed", false));
  expect(shown(root, "AppHistory").props).toMatchObject({
    page: "What changed",
    appId: workouts.id,
  });
  client.store.set({ ...client.store.get(), apps: [] });
  await act(async () => renderer.update(createElement(App, {})));
  expect(host(root, "AppHistory")).toHaveLength(0);
  await press(shown(root, "Apps"), "onDeleted");
  expect(shown(root, "AppHistory").props).toMatchObject({ page: "Recently deleted", appId: null });
});

it("#6634: an app removed elsewhere leaves the screen, and its list stays", async () => {
  const renderer = await engineHome([workouts, books]);
  const { root } = renderer;
  await act(async () => shown(root, "Home").props.apps.onAll());
  await press(shown(root, "Apps"));
  await press(shown(root, "AppPage"), "onAccess");
  expect(shown(root, "AppAccess").props.app).toBe(workouts);
  client.store.set({ ...client.store.get(), apps: [books] });
  await act(async () => renderer.update(createElement(App, {})));
  expect(host(root, "AppAccess")).toHaveLength(0);
  expect(shown(root, "Apps")).toBeDefined();
});

it("#6634: Delete says what goes and for how long, then the list offers Undo", async () => {
  const { root } = await engineHome([workouts]);
  native.send.mockResolvedValueOnce({ recordCount: 42 } as never);
  await act(async () => shown(root, "Home").props.apps.onAll());
  await press(shown(root, "Apps"), "onDelete");
  const [title, body, buttons] = vi.mocked(Alert.alert).mock.lastCall!;
  expect(title).toBe("Delete Workouts?");
  expect(body).toBe("It and its 42 entries are kept for 30 days, then go for good.");
  expect(native.send).toHaveBeenCalledTimes(1);
  await act(async () => buttons!.find((each) => each.text === "Delete")!.onPress!());
  expect(native.send).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "removeApp", appId: "workouts" }),
  );
  expect(shown(root, "Apps").props.deleted).toBe(workouts);
  await back(root);
  await act(async () => shown(root, "Home").props.apps.onAll());
  expect(shown(root, "Apps").props.deleted).toBeNull();
});
