// A bot's task list beside a task's chat on iPhone Duo unfolded (#53, #54, #57), rendered: the
// real list with its task actions and the real chat, with a bot's message and a question card,
// drawn from core's state (fixtures/plain-state.ts), the phone's commands answered as core
// answers them. A confirmed delete closes the chat, puts its
// message sheet away and takes the question's answer so far; one that isn't confirmed keeps them.
// The two panes share the system's one sheet (`system-sheet.ts`): a newer sheet takes the older's
// place, and putting one away never closes the other's.

import { swipeRow } from "./row-gestures.ts";
import {
  AttachmentStore,
  ENGINE_UNCONFIRMED,
  gatewayStamp,
  threadLinkMarkdown,
  type BridgeCommand,
  type ConnectionState,
  type QuestionCard,
  type TaskContext,
  type TranscriptItem,
} from "@clawtrate/core";
import {
  createElement,
  Fragment,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactElement,
} from "react";
import {
  act,
  type ReactTestInstance,
  type ReactTestRenderer,
  type ReactTestRendererJSON,
} from "react-test-renderer";
import { mount, stubAnimationFrames } from "./fixtures/render.ts";
import { heldMenu, type HeldMenuShown } from "./fixtures/held-menu.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { connected, plainBot, plainClient } from "./fixtures/plain-state.ts";
import { run, said, task, transcript } from "./fixtures/run-model.ts";
import { deferred, memoryStorage, until } from "./fixtures/waits.ts";
import { mapHistory } from "../../../packages/core/src/mapping.ts";
import { askUserQuestionId } from "../../../packages/core/src/action-feed.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import * as priority from "../src/components/PriorityRow.tsx";
import { Name, Txt } from "../src/components/ui.tsx";
import { createDrafts, draftKey } from "../src/drafts.ts";
import type { Picked, Pickers } from "../src/host/pickers.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { createQuestionDrafts, questionKey } from "../src/question-drafts.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { BotTasks } from "../src/screens/BotTasks.tsx";
import { Chat, NoChat } from "../src/screens/Chat.tsx";
import { TaskInfo } from "../src/screens/TaskInfo.tsx";
import { ThreadLinksContext } from "../src/thread-links.ts";
import { homeThreadList, openHomeThread } from "../src/lists.ts";
import { loadReads, readsOn, readTask } from "../src/reads.ts";
import { isUnread } from "../../../packages/ui/src/unread.ts";
import { dismissSheet, showSheet } from "../src/system-sheet.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

type Sheet = {
  options: { title?: string; options: string[]; cancelButtonIndex?: number };
  choose: (index: number) => void;
};
type Asked = { title: string; buttons: Array<{ text: string; onPress?: () => void }> };
const native = vi.hoisted(() => ({
  sheets: [] as Sheet[],
  alerts: [] as Asked[],
  /** Times a sheet was put away. */
  dismissed: 0,
  keyboard: 0,
  appState: "active",
  fontScale: 1,
  copied: [] as string[],
  announced: [] as string[],
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    FlatList: (await import("./flat-list-native.ts")).FlatList,
    Pressable: "Pressable",
    Modal: "Modal",
    PanResponder: { create: (panHandlers: object) => ({ panHandlers }) },
    StyleSheet: { absoluteFill: { position: "absolute", top: 0, left: 0, bottom: 0, right: 0 } },
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    Keyboard: {
      dismiss: () => {},
      addListener: () => ({ remove: () => {} }),
      metrics: () => (native.keyboard ? { height: native.keyboard } : undefined),
    },
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => ({ width: 720, height: 844, fontScale: native.fontScale, scale: 3 }),
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => void (native.dismissed += 1),
    },
    Alert: {
      alert: (title: string, _message: string, buttons: Asked["buttons"]) =>
        native.alerts.push({ title, buttons }),
    },
    AppState: {
      get currentState() {
        return native.appState;
      },
      addEventListener: () => ({ remove: () => {} }),
    },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
      sendAccessibilityEvent: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (text: string) => {
    native.copied.push(text);
    return true;
  },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  SafeAreaView: "SafeAreaView",
}));
vi.mock("@legendapp/list/keyboard", async () =>
  (await import("./legend-list-native.ts")).legendListKeyboard(),
);
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

const KEY = "agent:otto:disk-space";
const SECRET = "device-token-7f3a9c2e";
const BACKUPS = "agent:otto:backups";
const HIDDEN = "agent:main:routing";
const LINK_GATEWAY = "a".repeat(64);
const RUN = "run-q";
const ASKED = askUserQuestionId(RUN, "call_ask");
const BOT_TEXT = "Saturday looks dry.";
/** The bot's words, said outside any run. */
const botSaid = (id: string, text: string) =>
  said("assistant", id, [{ kind: "text", text, messageId: id.split(":")[0]! }], {
    messageId: id.split(":")[0]!,
    runless: true,
  });
const HISTORY = [
  said("user", "u1:0", "Plan Saturday", { messageId: "u1" }),
  botSaid("b1:1", BOT_TEXT),
];
/** The page before `HISTORY`. */
const EARLIER = [
  said("user", "u0:0", "Pack the tent", { messageId: "u0", timestamp: 1 }),
  botSaid("b0:1", "Tent packed."),
];
/** The question the run asks, as core keeps it. */
const QUESTION: QuestionCard = {
  id: ASKED,
  runId: RUN,
  status: "pending",
  questions: [
    {
      id: "route",
      header: "Route",
      question: "Which route should I plan for Saturday?",
      options: [
        { index: 0, label: "Lake loop", description: null, value: null },
        { index: 1, label: "Ridge trail", description: null, value: null },
      ],
      optionsOmitted: 0,
      multiSelect: false,
      allowsOther: true,
    },
  ],
  createdAt: 1,
  expiresAt: 9_000_000_000_000,
  answers: null,
  submitting: false,
  error: null,
  raw: null,
  ordinary: true,
  sent: null,
  settledBy: [],
} as unknown as QuestionCard;

beforeEach(() => {
  native.sheets = [];
  native.alerts = [];
  native.dismissed = 0;
  native.copied = [];
  native.announced = [];
  native.appState = "active";
  native.fontScale = 1;
  stubAnimationFrames();
});

/**
 * Otto's two tasks, the first with its history, and with `question` a question its run asks; the
 * phone's commands answered here as core answers them: Delete archives the task, which leaves its
 * list, then deletes it, each step once the test lets it go or refuses it; Archive takes the task
 * from its list; the page before the history comes once `earlier` settles.
 */
async function phone(
  options: {
    question?: boolean;
    empty?: boolean;
    opened?: Promise<void>;
    undoSetting?: () => Promise<void>;
    readDelete?: () => { seen: number } | Promise<{ seen: number }>;
    /** Lets the archive that Delete makes first go, or refuses it. */
    archived?: () => Promise<void>;
    deleted?: () => Promise<void>;
    links?: { sent: string; reply: string };
    /** The task has a page before its latest, given once this settles. */
    earlier?: Promise<void>;
    /** The chat hears that the page came once this settles, after the page shows. */
    answered?: Promise<void>;
  } = {},
) {
  const deleted = options.deleted ?? (async () => {});
  const archived = options.archived ?? (async () => {});
  const stamp = { gatewayId: options.links ? LINK_GATEWAY : "gateway-a", target: 1 };
  const read = { ...stamp, connectedAt: 1 };
  const base = connected();
  const items = options.links
    ? [
        said("user", "u1:0", options.links.sent, { messageId: "u1" }),
        botSaid("b1:1", options.links.reply),
      ]
    : options.empty
      ? []
      : HISTORY;
  const client = plainClient({
    ...base,
    connection: { ...base.connection, ...stamp },
    discovery: { ...base.discovery, status: "ready", tasksRead: read, botsRead: read },
    bots: [plainBot("main", "Juniper", { isDefault: true }), plainBot("otto", "Otto")],
    tasksByBot: {
      otto: [
        task({
          key: KEY,
          botId: "otto",
          sessionId: "s-disk",
          title: "Saturday",
          updatedAt: 20,
          ...(options.question
            ? { status: "waiting", waitingFor: "question", waitingSince: 1 }
            : {}),
        }),
        task({ key: BACKUPS, botId: "otto", sessionId: "s-b", title: "Backups", updatedAt: 10 }),
      ],
      ...(options.links && {
        main: [
          task({
            key: HIDDEN,
            botId: "main",
            sessionId: "s-hidden",
            title: "Routing",
            updatedAt: 5,
          }),
        ],
      }),
    },
    transcripts: {
      [KEY]: transcript(KEY, items, {
        hasMore: options.earlier !== undefined,
        ...(options.question && {
          runs: [run(RUN, { state: "waiting" })],
          live: { runId: RUN, text: "" },
          questions: [QUESTION],
        }),
      }),
    },
  });
  /** Every command the screens sent, in order. */
  const sent: BridgeCommand[] = [];
  /** The task leaves its bot's list. */
  const leave = (key: string) =>
    client.store.update((now) => ({
      ...now,
      tasksByBot: {
        ...now.tasksByBot,
        otto: now.tasksByBot.otto!.filter((each) => each.key !== key),
      },
    }));
  const send = async (command: BridgeCommand): Promise<unknown> => {
    sent.push(command);
    switch (command.type) {
      case "openSession":
        return options.opened;
      case "undoSetting":
        return options.undoSetting?.();
      case "readTaskDelete":
        return options.readDelete?.();
      case "deleteTask":
        await archived();
        leave(command.key);
        await deleted();
        return {};
      case "archiveTask":
        leave(command.key);
        return { stoppedRun: null };
      case "loadEarlier":
        await options.earlier;
        client.transcript(KEY, (now) => ({
          ...now,
          items: client.state.connection.engine
            ? [...EARLIER, ...now.items]
            : [...EARLIER, ...now.items].map((item, i) => ({
                ...item,
                id: `${item.messageId}:${i}`,
              })),
          hasMore: false,
        }));
        await options.answered;
        return {};
      default:
        return undefined;
    }
  };
  return {
    client: Object.assign(client, { send }),
    /** The commands of `type` sent, in order. */
    sent: (type: BridgeCommand["type"]) => sent.filter((each) => each.type === type),
  };
}
type PhoneClient = Awaited<ReturnType<typeof phone>>["client"];

const scroll = {
  scrollTo: vi.fn(),
  scrollToEnd: vi.fn(),
  scrollToKey: vi.fn(),
  setVisibleContentAnchorOffset: vi.fn<(change: (offset: number) => number) => void>(),
  measureInWindow: (done: (x: number, y: number, w: number, h: number) => void) =>
    done(0, 0, 390, 700),
};
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView"
    ? scroll
    : element.type === "TextInput"
      ? { focus: vi.fn() }
      : (element.props as { testID?: string }).testID === "question-own-row"
        ? scroll
        : null;

type Drawn = {
  renderer: ReactTestRenderer;
  onRead: () => void;
  runtime: Runtime;
  picks: { next: Picked; wait: Promise<void> | null; opened: number; removed: string[] };
  /** The chat beside the list goes, as Back would take it. */
  closeChat: () => Promise<void>;
};

/** The list and, beside it, the open task's chat, which goes when the list says its task went. */
async function draw(
  client: PhoneClient,
  setupAsk: ComponentProps<typeof Chat>["setupAsk"] = null,
  places?: ComponentProps<typeof Chat>["places"],
  ownMark?: Runtime["ownMark"],
): Promise<Drawn> {
  const onRead = vi.fn();
  const store = new AttachmentStore({ newId: () => "file" });
  // The system's pickers: each gives what the test sets, once `wait` lets it, and each copy the
  // app deletes is noted.
  const picks = {
    next: { status: "cancelled" } as Picked,
    wait: null as Promise<void> | null,
    opened: 0,
    removed: [] as string[],
  };
  const pick = async (): Promise<Picked> => {
    picks.opened += 1;
    const next = picks.next;
    if (picks.wait) await picks.wait;
    return next;
  };
  const pickers = {
    files: pick,
    photos: pick,
    camera: pick,
    read: async () => "",
    remove: (uri: string) => void picks.removed.push(uri),
    sweep: () => {},
  } as unknown as Pickers;
  const runtime = {
    ownMark,
    client,
    send: client.send,
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    questions: createQuestionDrafts(client.store),
    pickers,
    attached: createAttached(store, pickers),
  } as unknown as Runtime;
  let close: () => void = () => {};
  function Live() {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    const [openKey, setOpenKey] = useState<string | null>(KEY);
    const selectTask = (_: string, key: string) => setOpenKey(key);
    close = () => setOpenKey(null);
    const bot = state.bots.find((each) => each.id === "otto")!;
    const task = state.tasksByBot.otto?.find((each) => each.key === openKey);
    return createElement(
      Fragment,
      null,
      createElement(BotTasks, {
        state,
        bot,
        seen: {},
        now: Date.now(),
        openKey,
        onBack: () => {},
        onProfile: () => {},
        onOpenTask: (key) => selectTask(bot.id, key),
        onTaskGone: (key: string) => setOpenKey((now) => (now === key ? null : now)),
      }),
      task &&
        createElement(
          ThreadLinksContext.Provider,
          {
            value: {
              ...homeThreadList(state, null),
              open: (link) => openHomeThread(client.store.get(), null, link, selectTask),
            },
          },
          createElement(Chat, {
            setupAsk,
            onOwnMark: ownMark && (() => {}),
            places,
            resume: !!places,
            key: task.key,
            state,
            bot,
            task,
            now: 0,
            onBack: () => {},
            onRead,
          }),
        ),
    );
  }
  const renderer = await mount(
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(ThemeContext.Provider, { value: themeFor("light") }, createElement(Live)),
    ),
    { createNodeMock },
  );
  return { renderer, runtime, picks, onRead, closeChat: () => act(async () => close()) };
}

const all = (drawn: Drawn, id: string) =>
  drawn.renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);

it("#9081: the open iPhone chat follows the last app closing and reopening", async () => {
  const { client } = await phone();
  const connection = { ...client.state.connection, onlyReads: true, computer: "Studio" } as const;
  client.store.update((state) => ({ ...state, connection }));
  const call = vi.fn(async () => ({ mine: false, app: true }));
  const drawn = await draw(client, null, undefined, {
    store: client.store,
    call,
    onMarkEnded: () => () => {},
    onDeviceMarked: () => () => {},
  });
  const buttons = () => all(drawn, "others-chat-mark");
  expect(buttons()).toHaveLength(1);
  await act(async () =>
    client.store.update((state) => ({
      ...state,
      connection: { ...connection, noDeviceMark: true },
    })),
  );
  expect(buttons()).toHaveLength(0);
  expect(one(drawn, "others-chat-words").props.accessibilityLabel).toContain(
    "No device can be marked as yours on Studio yet.",
  );
  await act(async () => client.store.update((state) => ({ ...state, connection })));
  expect(call).toHaveBeenCalledTimes(2);
  expect(buttons()).toHaveLength(1);
});

it("#8289: a list of 500 tasks draws a window and no rows again when another bot changes", async () => {
  const { client } = await phone();
  const tasks = Array.from({ length: 500 }, (_, i) =>
    task({ botId: "otto", key: `errand-${i}`, title: `Errand ${i}` }),
  );
  client.store.update((state) => ({
    ...state,
    tasksByBot: { otto: tasks, main: [task({ botId: "main", key: HIDDEN })] },
  }));
  const titles = vi.spyOn(priority, "TaskTitleRow");
  try {
    const drawn = await draw(client);
    expect(one(drawn, "bot-tasks-otto").props.data).toHaveLength(500);
    expect(titles).toHaveBeenCalledTimes(12);
    await swipeRow(drawn.renderer, "task-errand-0", 120);
    titles.mockClear();
    await act(async () => client.task("main", HIDDEN, (row) => ({ ...row, title: "Changed" })));
    expect(titles).not.toHaveBeenCalled();
    expect(all(drawn, "swipe-settle-errand-0")).toHaveLength(1);
    await act(async () => client.task("otto", "errand-1", (row) => ({ ...row, title: "Changed" })));
    expect(titles).toHaveBeenCalledTimes(1);
    expect(one(drawn, "task-errand-1").props.accessibilityLabel).toBe("Changed");
  } finally {
    titles.mockRestore();
  }
});

it("#6366: even with current history the chat waits for its open to succeed before reading", async () => {
  const opened = deferred<void>();
  const { client, sent } = await phone({ opened: opened.promise });
  client.transcript(KEY, (now) => ({ ...now, loadedAt: 1 }));
  await draw(client);
  expect(sent("markTask")).toEqual([]);
  await act(async () => opened.resolve());
  expect(sent("markTask")).toEqual([{ type: "markTask", key: KEY, unread: false, opened: true }]);
});

it.each(["active", "inactive"])(
  "#6366: a read-only phone waits for both the foreground and current history (%s)",
  async (appState) => {
    native.appState = appState;
    const { client, sent } = await phone();
    client.store.update((now) => ({
      ...now,
      connection: { ...now.connection, canOperate: false, onlyReads: true },
    }));
    client.transcript(KEY, (now) => ({ ...now, loadedAt: 1, behind: true }));
    const { onRead } = await draw(client);
    expect(onRead).not.toHaveBeenCalled();
    await act(async () => client.transcript(KEY, ({ behind: _, ...now }) => now));
    if (appState === "inactive") {
      expect(onRead).not.toHaveBeenCalled();
      native.appState = "active";
      await act(async () => client.transcript(KEY, (now) => ({ ...now, loadedAt: 2 })));
    }
    expect(onRead).toHaveBeenCalledTimes(1);
    expect(sent("markTask")).toEqual([]);
  },
);

it("#6366: a local read of a repeated mark survives restarting the phone", () => {
  const marked = task({
    key: KEY,
    botId: "otto",
    sessionId: "s-disk",
    title: "Saturday",
    updatedAt: 100,
    unread: true,
    unreadMarker: 101,
  });
  const previous = { home: { usedAt: 10, seen: { [BACKUPS]: 10 } } };
  const saved = JSON.stringify(readTask(previous, "home", marked, 101));
  const seen = readsOn(loadReads({ get: () => saved, set: vi.fn() }), "home");
  expect(seen[BACKUPS]).toBe(10);
  expect(isUnread(marked, seen)).toBe(false);
  expect(isUnread({ ...marked, unreadMarker: null, updatedAt: 101 }, seen)).toBe(true);
});

it("#6366: opening cached history while reconnecting leaves the latest reply unread", async () => {
  const { client, sent } = await phone();
  client.store.update((now) => ({
    ...now,
    connection: {
      ...now.connection,
      engine: true,
      status: "reconnecting",
      canOperate: false,
      onlyReads: true,
      connectedAt: null,
    },
  }));
  client.task("otto", KEY, (now) => ({ ...now, unread: true, updatedAt: 20 }));
  client.transcript(KEY, (now) => ({ ...now, loadedAt: 10 }));
  const { onRead } = await draw(client);
  expect(onRead).not.toHaveBeenCalled();
  await act(async () =>
    client.store.update((now) => ({
      ...now,
      connection: { ...now.connection, status: "connected", connectedAt: 30 },
    })),
  );
  expect(onRead).not.toHaveBeenCalled();
  await act(async () => client.transcript(KEY, (now) => ({ ...now, loadedAt: 31 })));
  expect(onRead).toHaveBeenCalledTimes(1);
  expect(sent("markTask")).toEqual([]);
});

it("#6366: a read-only phone keeps a newer manual mark when history arrives", async () => {
  const { client, sent } = await phone();
  client.store.update((now) => ({
    ...now,
    connection: { ...now.connection, canOperate: false, onlyReads: true },
  }));
  client.task("otto", KEY, (now) => ({ ...now, unread: true, unreadMarker: 10 }));
  client.transcript(KEY, (now) => ({ ...now, loadedAt: 1, behind: true }));
  const { onRead } = await draw(client);
  await act(async () => client.task("otto", KEY, (now) => ({ ...now, unreadMarker: 20 })));
  await act(async () => client.transcript(KEY, ({ behind: _, ...now }) => now));
  expect(onRead).not.toHaveBeenCalled();
  expect(sent("markTask")).toEqual([]);
});

it.each([false, true])(
  "#6366: a ready chat waits for its follow after reconnect (marked again: %s)",
  async (again) => {
    const { client, sent } = await phone();
    client.store.update((now) => ({ ...now, connection: { ...now.connection, engine: true } }));
    client.task("otto", KEY, (now) => ({ ...now, unread: true, unreadMarker: 10 }));
    client.transcript(KEY, (now) => ({ ...now, loadedAt: 1, behind: true }));
    const drawn = await draw(client);
    expect(all(drawn, "transcript")).toHaveLength(1);
    expect(sent("markTask")).toEqual([]);
    if (again)
      await act(async () => client.task("otto", KEY, (now) => ({ ...now, unreadMarker: 20 })));
    await act(async () => client.transcript(KEY, ({ behind: _, ...now }) => now));
    expect(sent("markTask")).toEqual(
      again ? [] : [{ type: "markTask", key: KEY, unread: false, opened: true, unreadMarker: 10 }],
    );
  },
);

it("F-553: names and centers the empty chat pane in both appearances", async () => {
  for (const scheme of ["dark", "light"] as const) {
    const renderer = await mount(
      createElement(ThemeContext.Provider, { value: themeFor(scheme) }, createElement(NoChat)),
    );
    const pane = renderer.root.find(
      (node) => String(node.type) === "View" && node.props.testID === "no-chat",
    );
    expect(pane.props.style).toMatchObject({ alignItems: "center", justifyContent: "center" });
    expect(
      pane.findAll((node) => String(node.type) === "Text").map((line) => line.children),
    ).toEqual([["Pick a task or start one"]]);
  }
});

it("F-667: a task row gives its timestamp room and truncates the title at the end", async () => {
  const renderer = await mount(
    createElement(priority.TaskTitleRow, {
      name: createElement(Txt, { testID: "name" }, "A long task title"),
      time: createElement(Txt, { testID: "time" }, "2:13 PM"),
      gap: 8,
    }),
  );
  const text = (id: string) =>
    renderer.root.find((node) => String(node.type) === "Text" && node.props.testID === id);
  expect(text("name").props).toMatchObject({ numberOfLines: 1, ellipsizeMode: "tail" });
  expect(text("time").props.style.flat(Infinity)).toContainEqual({ flexShrink: 0 });
  expect(text("time").children).toEqual(["2:13 PM"]);
});

it("#5635: at the largest text size a task row keeps its whole title and puts the time under it", async () => {
  native.fontScale = 3.1;
  const renderer = await mount(
    createElement(priority.TaskTitleRow, {
      name: createElement(Name, { testID: "name", children: "Old check 5" }),
      time: createElement(Txt, { testID: "time" }, "8:57 AM"),
      gap: 8,
    }),
  );
  const row = renderer.toJSON() as ReactTestRendererJSON;
  // One column, the title's lines and then the time: nothing beside the title.
  expect(row.children).toHaveLength(1);
  const [column] = row.children as ReactTestRendererJSON[];
  const [title, time] = column!.children as ReactTestRendererJSON[];
  // Wrapped word by word, as a name is when no line count cuts it.
  expect(title).toMatchObject({ type: "View", props: { testID: "name" } });
  expect(time).toMatchObject({ type: "Text", props: { testID: "time" }, children: ["8:57 AM"] });
});

const one = (drawn: Drawn, id: string) => {
  const found = all(drawn, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
const settle = (check: () => boolean) => act(() => until(check));

describe("a setting the bot changed", () => {
  type Change = NonNullable<TranscriptItem["settingChange"]>;
  const change = { changeId: "c1", setting: "uses-mac", undone: false, replaced: false };
  const words = "Otto may use Studio without asking.";
  const more = "Open Clawtrate on Studio to finish.";
  const undo = "setting-change-undo";
  const setting = (
    over: Partial<Change> = {},
    text = `Otto may use this Mac without asking.\n${more}`,
  ) => said("system", "setting", text, { settingChange: { ...change, ...over } });

  async function chat() {
    const answer = deferred<void>();
    const { client, sent } = await phone({ undoSetting: () => answer.promise });
    const connect = (fields: Partial<ConnectionState>) =>
      client.store.update((now) => ({ ...now, connection: { ...now.connection, ...fields } }));
    connect({ engine: true, canManage: true, computer: "Studio" });
    const show = (...items: TranscriptItem[]) =>
      client.transcript(KEY, (now) => ({ ...now, items: [HISTORY[0]!, ...items, HISTORY[1]!] }));
    show(setting(), said("system", "old", "An older line."));
    const drawn = await draw(client);
    return {
      drawn,
      connect,
      sent,
      answer,
      update: (...items: TranscriptItem[]) => act(async () => show(...items)),
      press: () => one(drawn, undo).props.onPress({ nativeEvent: {} }),
      line: () => one(drawn, "bot-line-words").props.children,
    };
  }

  it("#8251: Undo names the setting and leaves both lines in place at large text, with older events plain", async () => {
    native.fontScale = 3;
    const { drawn, line, press, sent, answer, update } = await chat();
    const { data, keyExtractor } = one(drawn, "transcript").props;
    expect(data.map(keyExtractor)).toEqual([
      "user:u1:0",
      "event:setting",
      "event:old",
      "bot:b1:1:t0",
    ]);
    expect(one(drawn, "event-line").props.children).toBe("An older line.");
    expect(line()).toBe(`${words}\n${more}`);
    expect(one(drawn, "bot-line-words").props.numberOfLines).toBeUndefined();
    expect(one(drawn, undo).props.accessibilityLabel).toBe(`Undo: ${words}`);
    await act(async () => {
      press();
      press();
    });
    expect(sent("undoSetting")).toEqual([
      { type: "undoSetting", changeId: "c1", stamp: { gatewayId: "gateway-a", target: 1 } },
    ]);
    expect(all(drawn, undo)).toHaveLength(0);
    expect(line()).toBe(`${words}\n${more}`);
    await update(setting({ undone: true }, "Otto asks again."));
    await act(async () => answer.resolve());
    expect(line()).toBe("Otto asks again.");
    // #8954: VoiceOver hears it once the line says so.
    expect(native.announced.filter((said) => said === "Undone")).toHaveLength(1);
    expect(all(drawn, undo)).toHaveLength(0);
  });

  it("#8954: VoiceOver hears Undone only once the line itself says so, not as the command ends", async () => {
    const { press, answer, update } = await chat();
    await act(async () => press());
    await act(async () => answer.resolve());
    expect(native.announced).not.toContain("Undone");
    await update(setting({ undone: true }, "Otto asks again."));
    expect(native.announced.filter((said) => said === "Undone")).toHaveLength(1);
  });

  it("#8251: the connection may undo a shared setting, but only the device's person may undo its own", async () => {
    const { drawn, connect, update } = await chat();
    expect(all(drawn, undo)).toHaveLength(1);
    await update(setting({ yours: false }));
    expect(all(drawn, undo)).toHaveLength(0);
    await act(async () => connect({ canManage: false }));
    await update(setting());
    expect(all(drawn, undo)).toHaveLength(0);
    await act(async () => connect({ ownersAlone: true, canManage: true }));
    expect(all(drawn, undo)).toHaveLength(0);
    await act(async () => connect({ canManage: false }));
    await update(setting({ yours: true }));
    expect(all(drawn, undo)).toHaveLength(1);
    await act(async () => connect({ status: "reconnecting" }));
    expect(all(drawn, undo)).toHaveLength(0);
  });

  it("#8251: a stale press cannot undo on a different computer even before the chat redraws", async () => {
    const { drawn, connect, sent } = await chat();
    const button = one(drawn, undo);
    await act(async () => {
      connect({ gatewayId: "another", target: 2 });
      button.props.onPress({ nativeEvent: {} });
    });
    expect(sent("undoSetting")).toEqual([]);
    expect(all(drawn, undo)).toHaveLength(0);
  });

  it("#8251: a team manager can undo the bot's own skill removal but no other shared setting", async () => {
    const { drawn, connect, update, press, sent } = await chat();
    await act(async () => connect({ ownersAlone: true }));
    expect(all(drawn, undo)).toHaveLength(0);
    await update(setting({ setting: "own-skill" }, "Otto removed its skill Tide."));
    await act(async () => press());
    expect(sent("undoSetting")).toHaveLength(1);
    await act(async () => connect({ canManage: false }));
    await update(setting({ setting: "own-skill", changeId: "c2" }, "Otto removed its skill Wind."));
    expect(all(drawn, undo)).toHaveLength(0);
  });

  it("#8251: an unanswered Undo stays unconfirmed and can be tried again after reconnecting", async () => {
    const { drawn, connect, press, answer, line, sent } = await chat();
    await act(async () => press());
    await act(async () => connect({ status: "reconnecting" }));
    await act(async () =>
      answer.reject(Object.assign(new Error("No answer."), { name: "OutcomeUnknownError" })),
    );
    expect(all(drawn, undo)).toHaveLength(0);
    await act(async () => connect({ status: "connected" }));
    expect(line()).toBe(`${words}\n${more} ${ENGINE_UNCONFIRMED}`);
    await act(async () => press());
    expect(sent("undoSetting")).toHaveLength(2);
  });

  it("#8251: reopening the chat takes over a pending Undo and redacts its refusal", async () => {
    const { drawn, press, answer, line } = await chat();
    await act(async () => press());
    await drawn.closeChat();
    await act(async () => one(drawn, `task-${KEY}`).props.onPress({ nativeEvent: {} }));
    expect(all(drawn, undo)).toHaveLength(0);
    await act(async () => answer.reject(new Error(SECRET)));
    expect(line()).toBe(`${words}\n${more} Undo didn't go through: ${REDACTED}`);
  });

  it.each([
    ["undo-unfinished", "Undo didn't go through: Open Studio.", 1],
    ["undo-unknown", "Open Studio.", 1],
    ["refused", "Undo didn't go through: Open Studio.", 0],
  ])(
    "#8251: a remounted setting line shows the answer and offers another press only when useful (%s)",
    async (kind, reason, buttons) => {
      const { drawn, press, answer, line, update, sent } = await chat();
      await act(async () => press());
      await update();
      await update(setting());
      expect(all(drawn, undo)).toHaveLength(0);
      await act(async () => answer.reject(Object.assign(new Error("Open Studio."), { kind })));
      expect(line()).toBe(`${words}\n${more} ${reason}`);
      expect(all(drawn, undo)).toHaveLength(buttons);
      if (buttons) {
        await act(async () => press());
        expect(sent("undoSetting")).toHaveLength(2);
      }
    },
  );

  it("#8251: a late refusal stays off a replaced change and another change in its place", async () => {
    const { drawn, press, answer, update, line } = await chat();
    await act(async () => press());
    await update(setting({ replaced: true }));
    await act(async () => answer.reject(new Error("No longer current.")));
    expect(line()).toBe(`${words}\n${more}`);
    expect(all(drawn, undo)).toHaveLength(0);
    await update(setting());
    expect(all(drawn, undo)).toHaveLength(1);
    await update(setting({ changeId: "c2" }, "Otto may use this Mac."));
    expect(line()).toBe("Otto may use Studio.");
    expect(all(drawn, undo)).toHaveLength(1);
  });

  it.each([false, true])(
    "#8251: undoing a newer change restores Undo despite a late refusal (chat closed: %s)",
    async (closed) => {
      const { drawn, press, answer, update, line } = await chat();
      await act(async () => press());
      if (closed) await drawn.closeChat();
      await update(setting({ replaced: true }));
      await update(setting());
      if (closed)
        await act(async () => one(drawn, `task-${KEY}`).props.onPress({ nativeEvent: {} }));
      await act(async () => answer.reject(new Error("No longer current.")));
      expect(line()).toBe(`${words}\n${more}`);
      expect(all(drawn, undo)).toHaveLength(1);
    },
  );
});

/** Touch and hold: the system's context menu it opens. */
const hold = async (node: ReactTestInstance) => {
  const menu = heldMenu(node);
  expect(menu).toBeDefined();
  return menu!;
};
const choose = (menu: HeldMenuShown, words: string) => menu.choose(words);
const answer = (words: string) =>
  act(async () => native.alerts.at(-1)!.buttons.find((each) => each.text === words)!.onPress!());
/** The question card's answer so far, where the chat's draft is kept. */
const entryOf = (drawn: Drawn, client: PhoneClient) =>
  drawn.runtime.questions.get(
    questionKey(draftKey(gatewayStamp(client.state.connection), KEY), ASKED),
  );

it("F-671: chips in both messages open through task selection and unavailable threads stay put", async () => {
  const written = threadLinkMarkdown({ gateway: LINK_GATEWAY, key: BACKUPS }, "Old name")!;
  const gone = threadLinkMarkdown({ gateway: LINK_GATEWAY, key: "agent:otto:old" }, "Old plans")!;
  const hidden = threadLinkMarkdown({ gateway: LINK_GATEWAY, key: HIDDEN }, "Routing")!;
  const elsewhere = threadLinkMarkdown({ gateway: "b".repeat(64), key: KEY }, "Travel")!;
  const { client } = await phone({
    links: {
      sent: `Read ${written} first.`,
      reply: `${written}\n\n${gone}\n\n${hidden}\n\n${elsewhere}\n\n[Web](https://example.com)\n\n${BACKUPS}`,
    },
  });
  try {
    const drawn = await draw(client);
    expect(client.state.tasksByBot.main?.some((task) => task.key === HIDDEN)).toBe(true);
    const open = all(drawn, "thread-link-open");
    expect(open.map((chip) => chip.props.accessibilityLabel)).toEqual(["Backups", "Backups"]);
    for (const chip of open)
      expect(chip.props).toMatchObject({ accessible: true, accessibilityRole: "link" });
    const unavailable = [...all(drawn, "thread-link-gone"), one(drawn, "thread-link-elsewhere")];
    expect(unavailable.map((chip) => chip.props.accessibilityLabel)).toEqual([
      "Old plans, No longer available",
      "Routing, No longer available",
      "Travel, On another computer",
    ]);
    for (const chip of unavailable) expect(chip.props.onPress).toBeUndefined();
    const selected = (key: string) => one(drawn, `task-${key}`).props.accessibilityState.selected;
    expect(selected(KEY)).toBe(true);
    await act(async () => open[0]!.props.onPress({ nativeEvent: {} }));
    expect(selected(BACKUPS)).toBe(true);
    await act(async () => one(drawn, `task-${KEY}`).props.onPress({ nativeEvent: {} }));
    expect(selected(KEY)).toBe(true);
  } finally {
    client.stop();
  }
});

it("#1849: a task link inside a sent code block stays text, even on a line that starts with >", async () => {
  const written = threadLinkMarkdown({ gateway: LINK_GATEWAY, key: BACKUPS }, "Old name")!;
  const sent = `\`\`\`\n> ${written}\n\`\`\`\n> \`${written}\``;
  const { client } = await phone({ links: { sent, reply: "Noted." } });
  try {
    const drawn = await draw(client);
    expect(all(drawn, "thread-link-open")).toHaveLength(0);
    expect(all(drawn, "sent-quote")).toHaveLength(1);
    const words = drawn.renderer.root
      .findAll((node) => String(node.type) === "Text")
      .map((node) => node.children.join(""));
    expect(words).toContain(`\`\`\`\n> ${written}\n\`\`\``);
    expect(words).toContain(`\`${written}\``);
  } finally {
    client.stop();
  }
});

it("#1849: a task link's chip says nothing of where its task is until the engine and its list are known", async () => {
  const written = threadLinkMarkdown({ gateway: LINK_GATEWAY, key: BACKUPS }, "Old name")!;
  const gone = threadLinkMarkdown({ gateway: LINK_GATEWAY, key: "agent:otto:old" }, "Old plans")!;
  const elsewhere = threadLinkMarkdown({ gateway: "b".repeat(64), key: KEY }, "Travel")!;
  const { client } = await phone({
    links: { sent: `Read ${written} first.`, reply: `${gone}\n\n${elsewhere}` },
  });
  const known = client.state;
  const chips = () =>
    all(drawn, "thread-link-open")
      .concat(all(drawn, "thread-link-gone"), all(drawn, "thread-link-elsewhere"))
      .concat(all(drawn, "thread-link-loading"))
      .map((chip) => `${chip.props.testID}: ${chip.props.accessibilityLabel}`);
  const loading = [
    "thread-link-loading: Old name",
    "thread-link-loading: Old plans",
    "thread-link-loading: Travel",
  ];
  client.store.update((now) => ({ ...now, discovery: { ...now.discovery, tasksRead: null } }));
  const drawn = await draw(client);
  try {
    expect(chips()).toEqual(loading);
    for (const chip of all(drawn, "thread-link-loading"))
      expect(chip.props.onPress).toBeUndefined();
    await act(async () =>
      client.store.update(() => ({
        ...known,
        connection: { ...known.connection, gatewayId: null },
      })),
    );
    expect(chips()).toEqual(loading);
    await act(async () => client.store.update(() => known));
    expect(chips()).toEqual([
      "thread-link-open: Backups",
      "thread-link-gone: Old plans, No longer available",
      "thread-link-elsewhere: Travel, On another computer",
    ]);
  } finally {
    client.stop();
  }
});

it.each([true, false])(
  "F-071: Jump to latest appears only with messages (empty=%s)",
  async (empty) => {
    const { client } = await phone({ empty });
    try {
      const drawn = await draw(client);
      const transcript = () => one(drawn, "transcript");
      await act(async () => {
        transcript().props.onLayout({ nativeEvent: { layout: { width: 390, height: 280 } } });
        transcript().props.onContentSizeChange(390, 540);
        transcript().props.onScroll({
          nativeEvent: {
            contentOffset: { y: 0 },
            contentSize: { height: 540 },
            layoutMeasurement: { height: 280 },
          },
        });
      });
      expect(all(drawn, "jump-to-latest")).toHaveLength(empty ? 0 : 1);
    } finally {
      client.stop();
    }
  },
);

it("Recent waits for its saved row to arrive before asking the list to reach it", async () => {
  const { client } = await phone({ empty: true });
  try {
    const saved = { key: "user:u1", into: 12, height: 48 };
    const drawn = await draw(client, null, new Map([[KEY, saved]]));
    const transcript = () => one(drawn, "transcript");
    scroll.scrollToKey.mockClear();
    await act(async () => {
      transcript().props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
      transcript().props.onContentSizeChange(390, 700);
    });
    expect(scroll.scrollToKey).not.toHaveBeenCalled();
    await act(async () => client.transcript(KEY, (now) => ({ ...now, items: HISTORY })));
    await act(async () => transcript().props.onContentSizeChange(390, 1500));
    expect(scroll.scrollToKey).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ key: saved.key }),
    );
  } finally {
    client.stop();
  }
});

/** The list's keys, in order, and each row's cell in the test's list, laid out at `y` with `height`. */
function layRows(drawn: Drawn, boxes: Record<string, [y: number, height: number]>) {
  const view = one(drawn, "transcript");
  const keys = (view.props.data as unknown[]).map(
    view.props.keyExtractor as (row: unknown) => string,
  );
  // The list's header, then a cell for each row.
  const cells = view.children.slice(1) as ReactTestInstance[];
  for (const [key, [y, height]] of Object.entries(boxes))
    cells[keys.indexOf(key)]!.props.onLayout({
      nativeEvent: { layout: { x: 0, y, width: 358, height } },
    });
}
/** The list's header, around the loading view or above the conversation. */
const layHeader = (drawn: Drawn, height: number) =>
  (one(drawn, "transcript").children[0] as ReactTestInstance).props.onLayout({
    nativeEvent: { layout: { x: 0, y: 0, width: 358, height } },
  });
const reportScroll = (drawn: Drawn, y: number, content: number, view = 700) =>
  one(drawn, "transcript").props.onScroll({
    nativeEvent: {
      contentOffset: { y },
      contentSize: { height: content },
      layoutMeasurement: { height: view },
    },
  });

describe("#3400: Recent opens a long task where the reader left it", () => {
  const BOT = "bot:b1:t0";
  it.each([
    { name: "the start", saved: { key: "transcript-start", into: 0, height: 0 }, row: 48, to: 0 },
    { name: "a middle message", saved: { key: BOT, into: 12, height: 48 }, row: 48, to: 912 },
    {
      name: "part of a long paragraph",
      saved: { key: BOT, into: 120, height: 400 },
      row: 800,
      to: 1140,
    },
  ])(
    "#3400: keeps $name once the conversation replaces the loading view",
    async ({ saved, row, to }) => {
      const { client } = await phone({ empty: true });
      try {
        const drawn = await draw(client, null, new Map([[KEY, saved]]));
        const view = () => one(drawn, "transcript");
        scroll.scrollTo.mockClear();
        scroll.scrollToEnd.mockClear();
        await act(async () => {
          view().props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
          one(drawn, "transcript-start").props.onLayout({
            nativeEvent: { layout: { x: 0, y: 0, width: 358, height: 8 } },
          });
          layHeader(drawn, 224);
          view().props.onContentSizeChange(390, 256);
          reportScroll(drawn, 0, 256);
        });
        // The loading view isn't the conversation: the list doesn't follow its end meanwhile.
        expect(view().props.maintainScrollAtEnd).toBe(false);
        await act(async () => client.transcript(KEY, (now) => ({ ...now, items: HISTORY })));
        expect(view().props.data.map(view().props.keyExtractor)).toContain(BOT);
        // The list lays the conversation out over several frames, and reports offset 0 meanwhile.
        await act(async () => {
          view().props.onContentSizeChange(390, 455);
          reportScroll(drawn, 0, 455);
        });
        expect(view().props.maintainScrollAtEnd).toBe(false);
        await act(async () => {
          layRows(drawn, { "user:u1": [16, 40], [BOT]: [900, row] });
          view().props.onContentSizeChange(390, 2074);
        });
        // Still the loading view's header: no place is kept against it.
        expect(scroll.scrollTo).not.toHaveBeenCalled();
        await act(async () => {
          layHeader(drawn, 8);
          // The check waits two frames for the list's own move. Two frames asked for now come
          // after its two, however long the machine stalls; a fixed wait could end between them.
          await new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          );
        });
        await act(async () => reportScroll(drawn, to, 2074));
        expect(scroll.scrollTo.mock.calls.map(([at]) => at.y)).toEqual(to ? [to] : []);
        expect(view().props.maintainScrollAtEnd).toBe(true);
        expect(view().props.keyboardLiftBehavior).toBe("never");
        expect(all(drawn, "jump-to-latest")).toHaveLength(1);
        await act(async () => view().props.onContentSizeChange(390, 2200));
        expect(scroll.scrollTo).toHaveBeenCalledTimes(to ? 1 : 0);
        expect(scroll.scrollToEnd).not.toHaveBeenCalled();
      } finally {
        client.stop();
      }
    },
  );

  it("#3400: a drag before the conversation arrives leaves the reader where they are", async () => {
    const { client } = await phone({ empty: true });
    try {
      const drawn = await draw(client, null, new Map([[KEY, { key: BOT, into: 12, height: 48 }]]));
      const view = () => one(drawn, "transcript");
      scroll.scrollTo.mockClear();
      scroll.scrollToKey.mockClear();
      await act(async () => {
        view().props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
        view().props.onContentSizeChange(390, 256);
        view().props.onScrollBeginDrag();
      });
      expect(view().props.maintainScrollAtEnd).toBe(true);
      await act(async () => client.transcript(KEY, (now) => ({ ...now, items: HISTORY })));
      await act(async () => {
        layRows(drawn, { [BOT]: [900, 48] });
        view().props.onContentSizeChange(390, 2074);
      });
      expect(scroll.scrollTo).not.toHaveBeenCalled();
      expect(scroll.scrollToKey).not.toHaveBeenCalled();
    } finally {
      client.stop();
    }
  });

  it("#3400: a task with no saved place still opens at its latest message", async () => {
    const { client } = await phone();
    try {
      const drawn = await draw(client, null, new Map());
      const view = () => one(drawn, "transcript");
      expect(view().props.initialScrollAtEnd).toBe(true);
      expect(view().props.maintainScrollAtEnd).toBe(true);
    } finally {
      client.stop();
    }
  });
});

it("#3273: Jump to latest shows when the keyboard covers 240 points of a short transcript", async () => {
  const { client } = await phone();
  try {
    native.keyboard = 300;
    const drawn = await draw(client);
    const view = one(drawn, "transcript");
    await act(async () => {
      view.props.onLayout({ nativeEvent: { layout: { width: 390, height: 600 } } });
      view.props.onContentSizeChange(390, 540);
      view.props.onScroll({
        nativeEvent: {
          contentOffset: { y: 0 },
          contentInset: { bottom: 300 },
          contentSize: { height: 540 },
          layoutMeasurement: { height: 600 },
        },
      });
    });
    expect(all(drawn, "jump-to-latest")).toHaveLength(1);
  } finally {
    native.keyboard = 0;
    client.stop();
  }
});

it("#3273: the keyboard lifts a reader 50 points from the end and leaves older history alone", async () => {
  const { client } = await phone();
  try {
    const drawn = await draw(client);
    const view = () => one(drawn, "transcript");
    const scroll = (left: number) =>
      act(async () =>
        view().props.onScroll({
          nativeEvent: {
            contentOffset: { y: 300 - left },
            contentSize: { height: 900 },
            layoutMeasurement: { height: 600 },
          },
        }),
      );
    await scroll(50);
    expect(view().props.keyboardLiftBehavior).toBe("always");
    await scroll(96);
    expect(view().props.keyboardLiftBehavior).toBe("always");
    await scroll(97);
    expect(view().props.keyboardLiftBehavior).toBe("never");
  } finally {
    client.stop();
  }
});

it("#3273: prepending gateway history keeps the same message keys", async () => {
  const { client } = await phone();
  try {
    const messages = [
      { role: "user", content: "Plan Saturday", __openclaw: { id: "u1" } },
      { role: "assistant", content: BOT_TEXT, __openclaw: { id: "b1" } },
    ];
    client.transcript(KEY, (now) => ({ ...now, items: mapHistory(messages) }));
    const drawn = await draw(client);
    const keys = () => {
      const { data, keyExtractor } = one(drawn, "transcript").props;
      return (data as unknown[])
        .map(keyExtractor as (row: unknown) => string)
        .filter((key) => !key.startsWith("stamp:"));
    };
    const read = keys();
    expect(read).toHaveLength(2);
    await act(async () =>
      client.transcript(KEY, (now) => ({
        ...now,
        items: mapHistory([
          { role: "user", content: "Pack", __openclaw: { id: "u0" } },
          ...messages,
        ]),
      })),
    );
    expect(keys().slice(-2)).toEqual(read);
  } finally {
    client.stop();
  }
});

it("F-071: Jump to latest shows until the reader reaches the end above the keyboard, which then keeps following within 96 points", async () => {
  const { client } = await phone();
  try {
    const drawn = await draw(client);
    const transcript = () => one(drawn, "transcript");
    const at = (y: number) =>
      transcript().props.onScroll({
        nativeEvent: {
          contentOffset: { y },
          contentInset: { bottom: 300 },
          contentSize: { height: 900 },
          layoutMeasurement: { height: 700 },
        },
      });
    await act(async () => {
      transcript().props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
      transcript().props.onContentSizeChange(390, 900);
      at(403);
    });
    expect(transcript().props.keyboardLiftBehavior).toBe("never");
    expect(transcript().props.maintainScrollAtEndThreshold).toBe(0);
    expect(all(drawn, "jump-to-latest")).toHaveLength(1);
    await act(async () => at(404));
    expect(all(drawn, "jump-to-latest")).toHaveLength(1);
    await act(async () => at(500));
    expect(all(drawn, "jump-to-latest")).toHaveLength(0);
    expect(transcript().props.keyboardLiftBehavior).toBe("always");
    expect(transcript().props.maintainScrollAtEndThreshold).toBe(96 / 700);
    // Followed, a move that isn't the reader's, such as the keyboard rising, keeps following.
    await act(async () => at(404));
    expect(all(drawn, "jump-to-latest")).toHaveLength(0);
  } finally {
    client.stop();
  }
});

it("#3402: a drag up of a point or more stops following, however near the end; rounding and bounce don't", async () => {
  const { client } = await phone();
  try {
    const drawn = await draw(client);
    const transcript = () => one(drawn, "transcript");
    const END = 200;
    const at = (y: number, content = 900) =>
      transcript().props.onScroll({
        nativeEvent: {
          contentOffset: { y },
          contentSize: { height: content },
          layoutMeasurement: { height: 700 },
        },
      });
    const following = () => {
      const view = transcript().props;
      return (
        view.keyboardLiftBehavior === "always" &&
        view.maintainScrollAtEndThreshold === 96 / 700 &&
        all(drawn, "jump-to-latest").length === 0
      );
    };
    const drag = async (y: number, momentum?: number) => {
      await act(async () => {
        transcript().props.onScrollBeginDrag();
        at(y);
        transcript().props.onScrollEndDrag();
      });
      if (momentum === undefined) return;
      await act(async () => {
        transcript().props.onMomentumScrollBegin();
        at(momentum);
        transcript().props.onMomentumScrollEnd();
      });
    };
    await act(async () => {
      transcript().props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
      transcript().props.onContentSizeChange(390, 900);
      at(END);
    });
    expect(following()).toBe(true);
    for (const pt of [1, 12, 48, 95, 96, 97]) {
      await drag(END - pt);
      expect(following(), `dragged up ${pt} pt`).toBe(false);
      // More of the reply comes in under the reader, and the keyboard moves the list: still not followed.
      await act(async () => {
        transcript().props.onContentSizeChange(390, 1009);
        at(END - pt, 1009);
      });
      expect(following(), `dragged up ${pt} pt, then the reply grew`).toBe(false);
      await act(async () => transcript().props.onContentSizeChange(390, 900));
      await drag(END);
      expect(following(), `dragged back to the end from ${pt} pt`).toBe(true);
    }
    // A fling's momentum is the reader's too.
    await drag(END, END - 30);
    expect(following()).toBe(false);
    await drag(END);
    // Rounding, and a bounce past the end and back, keep following.
    await drag(END - 0.4);
    expect(following()).toBe(true);
    await drag(END + 40, END);
    expect(following()).toBe(true);
  } finally {
    client.stop();
  }
});

it.each([true, false])(
  "F-646: an empty task shows its creature large, and a task with messages a compact header (empty=%s)",
  async (empty) => {
    const { client } = await phone({ empty });
    try {
      const drawn = await draw(client);
      expect(all(drawn, "chat-header-overlay")).toHaveLength(empty ? 1 : 0);
      expect(all(drawn, "chat-header-compact")).toHaveLength(empty ? 0 : 1);
      const face = one(drawn, "chat-face").find((node) => String(node.type) === "Avatar");
      expect(face.props.size).toBe(empty ? 76 : 20);
      expect(one(drawn, "task-line").props.numberOfLines).toBe(empty ? 2 : 1);
      // The compact header's own padding parts it from the transcript.
      expect(one(drawn, "transcript").props.contentContainerStyle.paddingTop).toBe(empty ? 8 : 0);
    } finally {
      client.stop();
    }
  },
);

it("F-694: a task that isn't its bot's main conversation opens at its latest message, its name in view", async () => {
  const { client } = await phone();
  try {
    const task = client.state.tasksByBot.otto!.find((each) => each.key === KEY)!;
    expect(task.isMain).not.toBe(true);
    const drawn = await draw(client);
    // The transcript's start scrolls away, so the task is named in the header, which stays.
    expect(one(drawn, "task-line").props.children).toBe(task.title);
    const transcript = () => one(drawn, "transcript");
    expect(transcript().props.initialScrollAtEnd).toBe(true);
    await act(async () => {
      transcript().props.onLayout({ nativeEvent: { layout: { width: 390, height: 280 } } });
      transcript().props.onContentSizeChange(390, 1540);
    });
    expect(all(drawn, "jump-to-latest")).toHaveLength(0);
  } finally {
    client.stop();
  }
});

describe("#2284: a task with history before its latest page", () => {
  const words = (client: PhoneClient) =>
    client.state.transcripts[KEY]!.items.map((item) =>
      item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join(""),
    );

  it.each(["a new reply", "a new reply with the loading line", "a growing live reply", "a fling"])(
    "F-694: keeps the reader's row when reading earlier messages during %s",
    async (change) => {
      const page = Promise.withResolvers<void>();
      const { client, sent } = await phone({ earlier: page.promise });
      try {
        const live = change === "a growing live reply";
        const loading = change === "a new reply with the loading line";
        client.store.update((now) => ({ ...now, connection: { ...now.connection, engine: true } }));
        client.transcript(KEY, (now) => ({
          ...now,
          items: [{ ...HISTORY[0]!, timestamp: 2 }, HISTORY[1]!],
          ...(live && { runs: [run(RUN, { text: "Still checking" })] }),
        }));
        const drawn = await draw(client);
        const view = () => one(drawn, "transcript");
        // The list moves the rows. Only the loading line needs a separate adjustment.
        expect(view().props.maintainVisibleContentPosition).toBe(true);
        const header = (height: number) =>
          one(drawn, "transcript-start").parent!.props.onLayout({
            nativeEvent: { layout: { width: 390, height } },
          });
        const keys = () =>
          (view().props.data as unknown[])
            .map(view().props.keyExtractor as (row: unknown) => string)
            .filter((key) => !key.startsWith("stamp:"));
        const append = () =>
          client.transcript(KEY, (now) => ({
            ...now,
            items: [...now.items, botSaid("b2:2", "Bring a coat.")],
          }));
        await act(async () => {
          view().props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
          view().props.onContentSizeChange(390, 1540);
          header(8);
        });
        scroll.setVisibleContentAnchorOffset.mockClear();
        scroll.scrollTo.mockClear();
        scroll.scrollToEnd.mockClear();
        await act(async () => {
          view().props.onScrollBeginDrag();
          view().props.onScroll({
            nativeEvent: {
              contentOffset: { y: change === "a fling" || live ? 300 : 0 },
              contentSize: { height: 1540 },
              layoutMeasurement: { height: 700 },
            },
          });
          if (loading) append();
        });
        expect(sent("loadEarlier")).toHaveLength(1);
        expect(one(drawn, "earlier-loading").props.children).toBe("Loading earlier messages…");
        expect(all(drawn, "earlier-note")).toHaveLength(0);
        header(44);
        const read = keys();
        await act(async () => {
          if (live)
            client.transcript(KEY, (now) => ({
              ...now,
              runs: [run(RUN, { text: "Still checking the weather for the weekend." })],
            }));
          else if (change === "a new reply") append();
          page.resolve();
          await page.promise;
        });
        await settle(() => words(client)[0] === "Pack the tent");
        expect(all(drawn, "earlier-loading")).toHaveLength(0);
        expect(client.state.transcripts[KEY]!.hasMore).toBe(false);
        header(8);
        expect(
          scroll.setVisibleContentAnchorOffset.mock.calls.map(([change]) => change(100)),
        ).toEqual(change === "a fling" || live ? [136, 64] : []);
        const now = keys();
        expect(now.slice(now.indexOf(read[0]!), now.indexOf(read[0]!) + read.length)).toEqual(read);
        await act(async () => view().props.onContentSizeChange(390, 1900));
        expect(scroll.scrollTo).not.toHaveBeenCalled();
        expect(scroll.scrollToEnd).not.toHaveBeenCalled();
        expect(sent("loadEarlier")).toHaveLength(1);
      } finally {
        client.stop();
      }
    },
  );

  it.each(["the viewport", "the content"])(
    "#3400: a short first page reads the page before it when %s reports first",
    async (first) => {
      const page = Promise.withResolvers<void>();
      const { client, sent } = await phone({ earlier: page.promise });
      try {
        const drawn = await draw(client);
        const view = () => one(drawn, "transcript");
        await act(async () => {
          const viewport = () =>
            view().props.onLayout({ nativeEvent: { layout: { width: 390, height: 600 } } });
          const content = () => view().props.onContentSizeChange(390, 510);
          if (first === "the viewport") {
            viewport();
            content();
          } else {
            content();
            viewport();
          }
        });
        expect(sent("loadEarlier")).toHaveLength(1);
        await act(async () => view().props.onContentSizeChange(390, 520));
        expect(sent("loadEarlier")).toHaveLength(1);
        page.resolve();
        await settle(() => words(client)[0] === "Pack the tent");
      } finally {
        client.stop();
      }
    },
  );

  it("#5913: a second short page measured before the read ends asks once more, stopping without progress", async () => {
    const page = Promise.withResolvers<void>();
    const { client } = await phone({ earlier: page.promise });
    const send = client.send;
    let reads = 0;
    client.send = async (command) => {
      if (command.type !== "loadEarlier") return send(command);
      reads++;
      if (reads === 1) await page.promise;
    };
    try {
      const drawn = await draw(client);
      const view = () => one(drawn, "transcript");
      await act(async () => {
        view().props.onLayout({ nativeEvent: { layout: { width: 390, height: 800 } } });
        view().props.onContentSizeChange(390, 250);
      });
      await act(async () =>
        client.transcript(KEY, (now) => ({ ...now, items: [...EARLIER, ...now.items] })),
      );
      await act(async () => view().props.onContentSizeChange(390, 500));
      expect(reads).toBe(1);
      await act(async () => page.resolve());
      expect(reads).toBe(2);
      await act(async () => view().props.onContentSizeChange(390, 510));
      expect(reads).toBe(2);
      expect(view().props.maintainScrollAtEnd).toBe(true);
    } finally {
      client.stop();
    }
  });

  it.each([
    "as the loading line goes",
    "a render before the loading line goes",
    "as rows above it measure anew",
  ])(
    "#3400: an earlier page that shows %s keeps the message being read at its place on screen",
    async (when) => {
      const page = Promise.withResolvers<void>();
      const answered = Promise.withResolvers<void>();
      const early = when === "a render before the loading line goes";
      const anew = when === "as rows above it measure anew";
      if (!early) answered.resolve();
      const { client, sent } = await phone({ earlier: page.promise, answered: answered.promise });
      try {
        client.store.update((now) => ({ ...now, connection: { ...now.connection, engine: true } }));
        client.transcript(KEY, (now) => ({
          ...now,
          items: [{ ...HISTORY[0]!, timestamp: 2 }, HISTORY[1]!],
        }));
        const drawn = await draw(client);
        const view = () => one(drawn, "transcript");
        const header = (height: number) =>
          one(drawn, "transcript-start").parent!.props.onLayout({
            nativeEvent: { layout: { width: 390, height } },
          });
        const keys = () =>
          (view().props.data as unknown[]).map(
            view().props.keyExtractor as (row: unknown) => string,
          );
        await act(async () => {
          view().props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
          view().props.onContentSizeChange(390, 1540);
          header(8);
        });
        await act(async () => {
          view().props.onScrollBeginDrag();
          reportScroll(drawn, 0, 1540);
          view().props.onScrollEndDrag();
        });
        expect(sent("loadEarlier")).toHaveLength(1);
        // The loading line shows above the first stamp, the message being read below it.
        await act(async () => header(27));
        const [stamp, message, reply] = keys();
        expect(stamp).toMatch(/^stamp:/);
        await act(async () =>
          layRows(drawn, { [stamp!]: [27, 31], [message!]: [62, 40], [reply!]: [106, 60] }),
        );
        await act(async () => reportScroll(drawn, 0, 1540));
        scroll.setVisibleContentAnchorOffset.mockClear();
        await act(async () => {
          page.resolve();
          await page.promise;
        });
        await settle(() => words(client)[0] === "Pack the tent");
        if (early) {
          // The list moves the rows by the page before it moves the reader, and the loading line
          // goes in between.
          await act(async () => layRows(drawn, { [message!]: [565, 40] }));
          expect(one(drawn, "earlier-loading")).toBeDefined();
          await act(async () => {
            answered.resolve();
            await answered.promise;
          });
          await settle(() => all(drawn, "earlier-loading").length === 0);
        }
        // As the list lays the page out: the loading line goes, the list moves the reader by the
        // rows above, and the message's margin grows as its stamp moves to the page's top.
        await act(async () => {
          header(8);
          reportScroll(drawn, 513, 2050);
          layRows(drawn, { [message!]: [565, 40] });
          view().props.onContentSizeChange(390, 2050);
        });
        // Two rows above come out a point shorter each: the list places the message 2 points higher
        // at once, and moves the reader with it by a scroll still to come.
        if (anew) await act(async () => layRows(drawn, { [message!]: [563, 40] }));
        await act(() => new Promise((done) => setTimeout(done, 20)));
        const moves = () =>
          scroll.setVisibleContentAnchorOffset.mock.calls.map(([change]) => change(100));
        // 565 - 513 puts it at 52 on screen, 10 points above the 62 it was read at, and 563 at 50.
        expect(moves()).toEqual([anew ? 88 : 90]);
        // The pin's move lands as a scroll, with the list's own 2 points when they come late.
        await act(async () => reportScroll(drawn, anew ? 513 - 12 - 2 : 513 - 10, 2050));
        await act(() => new Promise((done) => setTimeout(done, 20)));
        expect(moves()).toEqual(anew ? [88, 102] : [90]);
      } finally {
        client.stop();
      }
    },
  );

  it("reads it with no scroll when the end the task opens at is near the top", async () => {
    const page = Promise.withResolvers<void>();
    const { client, sent } = await phone({ earlier: page.promise });
    try {
      const drawn = await draw(client);
      const transcript = () => one(drawn, "transcript");
      // A first page a little taller than the chat: at its end, the top is within reach.
      await act(async () => {
        transcript().props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
        transcript().props.onContentSizeChange(390, 900);
      });
      expect(sent("loadEarlier")).toHaveLength(1);
      expect(one(drawn, "earlier-loading").props.children).toBe("Loading earlier messages…");
      page.resolve();
      await settle(() => words(client)[0] === "Pack the tent");
      await act(async () => transcript().props.onContentSizeChange(390, 1160));
      // The reader never left the end, so the page above leaves them there.
      expect(transcript().props.maintainScrollAtEnd).toBe(true);
      expect(sent("loadEarlier")).toHaveLength(1);
    } finally {
      client.stop();
    }
  });

  it("waits until the reader nears the top when it isn't in view", async () => {
    const page = Promise.withResolvers<void>();
    page.resolve();
    const { client, sent } = await phone({ earlier: page.promise });
    try {
      const drawn = await draw(client);
      const transcript = () => one(drawn, "transcript");
      const at = (y: number) =>
        transcript().props.onScroll({
          nativeEvent: {
            contentOffset: { y },
            contentSize: { height: 1540 },
            layoutMeasurement: { height: 700 },
          },
        });
      await act(async () => {
        transcript().props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
        at(840);
        transcript().props.onContentSizeChange(390, 1540);
      });
      expect(sent("loadEarlier")).toHaveLength(0);
      await act(async () => at(500));
      expect(sent("loadEarlier")).toHaveLength(0);
      await act(async () => at(300));
      await settle(() => words(client)[0] === "Pack the tent");
      expect(sent("loadEarlier")).toHaveLength(1);
    } finally {
      client.stop();
    }
  });
});

it("#1862: a More choice cannot open Task details before the replacement session renders", async () => {
  const { client } = await phone();
  try {
    const drawn = await draw(client);
    const offer = one(drawn, "chat-more").props.menu.offer;
    await act(async () => {
      client.task("otto", KEY, (task) => ({ ...task, sessionId: "replacement", updatedAt: 21 }));
      // The store has changed, but the button still shows the old menu.
      const more = one(drawn, "chat-more");
      expect(more.props.menu.offer).toBe(offer);
      more.props.onChoose({ nativeEvent: { id: "details", offer } });
    });
    expect(one(drawn, "chat-more").props.menu.offer).not.toBe(offer);
    expect(native.alerts.at(-1)?.title).toContain("This task changed");
    expect(all(drawn, "task-info")).toHaveLength(0);
  } finally {
    client.stop();
  }
});

it("F-646 MENU: a choice for a replaced session does not open Task details", async () => {
  const { client } = await phone();
  try {
    const drawn = await draw(client);
    const offer = one(drawn, "chat-more").props.menu.offer;
    // The key's session is replaced.
    await act(async () =>
      client.task("otto", KEY, (task) => ({ ...task, sessionId: "replacement", updatedAt: 21 })),
    );
    const more = one(drawn, "chat-more");
    const chooseDetails = (offer: number) =>
      act(async () => more.props.onChoose({ nativeEvent: { id: "details", offer } }));
    await chooseDetails(offer);
    expect(native.alerts.at(-1)?.title).toContain("This task changed");
    expect(all(drawn, "task-info")).toHaveLength(0);
    await chooseDetails(more.props.menu.offer);
    expect(all(drawn, "task-info")).toHaveLength(1);
  } finally {
    client.stop();
  }
});

it("F-059: Task details shows only the task's own context count and follows later runs", async () => {
  const { client } = await phone();
  try {
    const drawn = await draw(client);
    /** The task's context after a run: tokens used of its window, or none known. */
    const report = (key: string, updatedAt: number, context?: TaskContext) =>
      act(async () =>
        client.task("otto", key, (task) => {
          const { context: _was, ...rest } = task;
          return { ...rest, updatedAt, ...(context && { context }) };
        }),
      );
    expect(all(drawn, "task-context")).toHaveLength(0);
    const openDetails = async () => {
      const more = one(drawn, "chat-more");
      await act(async () =>
        more.props.onChoose({ nativeEvent: { id: "details", offer: more.props.menu.offer } }),
      );
    };
    await openDetails();
    expect(all(drawn, "task-context")).toHaveLength(0);
    await report(KEY, 21);
    // Another task's count isn't this one's.
    await report(BACKUPS, 22, { used: 400, window: 32_000, fresh: true });
    expect(all(drawn, "task-context")).toHaveLength(0);
    const window = (128_000).toLocaleString();
    await report(KEY, 24, { used: 0, window: 128_000, fresh: true });
    expect(one(drawn, "task-context").children).toEqual([
      `${(0).toLocaleString()} of ${window} tokens`,
    ]);
    await report(KEY, 25, { used: 1_234, window: 128_000, fresh: true });
    expect(one(drawn, "task-context").children).toEqual([
      `${(1_234).toLocaleString()} of ${window} tokens`,
    ]);
    // A count from before the latest run is about that much.
    await report(KEY, 26, { used: 2_345, window: 128_000, fresh: false });
    expect(one(drawn, "task-context").children).toEqual([
      `about ${(2_345).toLocaleString()} of ${window} tokens`,
    ]);
    await act(async () => one(drawn, `task-${BACKUPS}`).props.onPress({ nativeEvent: {} }));
    await openDetails();
    expect(one(drawn, "task-context").children).toEqual([
      `${(400).toLocaleString()} of ${(32_000).toLocaleString()} tokens`,
    ]);
  } finally {
    await act(async () => client.stop());
  }
});

it("F-627: the setup button can be pressed beside the bot's existing reply", async () => {
  const { client } = await phone();
  try {
    const ask = vi.fn();
    const drawn = await draw(client, { state: "unasked", ask });
    expect(one(drawn, "turn-bot")).toBeDefined();
    const button = one(drawn, "ask-to-set-up");
    expect(button.props.disabled).toBe(false);
    expect(ask).not.toHaveBeenCalled();
    await act(async () => button.props.onPress({ nativeEvent: {} }));
    expect(ask).toHaveBeenCalledOnce();
  } finally {
    client.stop();
  }
});

it("#4899: a refused setup ask says why above its button, in the engine's words", async () => {
  const { client } = await phone();
  try {
    const refused = "Otto has used its 1,000 tokens this week. New work can start on Monday.";
    const drawn = await draw(client, { state: "unasked", ask: vi.fn(), refused });
    expect(one(drawn, "setup-ask-refused").children).toEqual([refused]);
    expect(one(drawn, "ask-to-set-up")).toBeDefined();
  } finally {
    client.stop();
  }
});

it("#8954: a setup refused under Task info is said once the chat is in view again, and only once", async () => {
  const { client } = await phone();
  try {
    const refused = "Otto has used its 1,000 tokens this week.";
    const setup: ComponentProps<typeof Chat>["setupAsk"] = { state: "unasked", ask: vi.fn() };
    const drawn = await draw(client, setup);
    const details = async () => {
      const more = one(drawn, "chat-more");
      await act(async () =>
        more.props.onChoose({ nativeEvent: { id: "details", offer: more.props.menu.offer } }),
      );
    };
    const back = () => act(async () => drawn.renderer.root.findByType(TaskInfo).props.onClose());
    const said = () => native.announced.filter((words) => words === refused).length;
    await details();
    await act(async () => {
      setup.refused = refused;
      client.store.update((now) => ({ ...now }));
    });
    expect(said()).toBe(0);
    await back();
    expect(said()).toBe(1);
    await details();
    await back();
    expect(said()).toBe(1);
  } finally {
    client.stop();
  }
});

describe("a task deleted while its chat is open beside the list", () => {
  it("#7842: a late refusal names the first chat without replacing the second question", async () => {
    const step = deferred<void>();
    const { client, sent } = await phone({
      readDelete: () => ({ seen: 4 }),
      archived: () => step.promise,
    });
    client.store.update((now) => ({ ...now, connection: { ...now.connection, engine: true } }));
    const drawn = await draw(client);
    await choose(await hold(one(drawn, `task-${KEY}`)), "Delete…");
    await answer("Delete");
    await choose(await hold(one(drawn, `task-${BACKUPS}`)), "Delete…");
    await act(async () =>
      step.reject(
        Object.assign(new Error("This chat has new messages."), { kind: "new-messages" }),
      ),
    );
    expect(native.alerts.at(-1)?.title).toBe("Delete “Backups”?");
    expect(sent("deleteTask")).toHaveLength(1);
    expect(native.announced).toContain("Couldn't delete Saturday. This chat has new messages.");
    expect(one(drawn, "task-notice-text").children).toEqual([
      "Couldn't delete Saturday. This chat has new messages.",
    ]);
    client.stop();
  });

  it("#7842: an unanswered read leaves the row available and a late answer cannot delete it after another question", async () => {
    const read = deferred<{ seen: number }>();
    const { client, sent } = await phone({ readDelete: () => read.promise });
    client.store.update((now) => ({ ...now, connection: { ...now.connection, engine: true } }));
    const drawn = await draw(client);
    await choose(await hold(one(drawn, `task-${KEY}`)), "Delete…");
    await answer("Delete");
    await choose(await hold(one(drawn, `task-${KEY}`)), "Delete…");
    await answer("Cancel");
    await act(async () => read.resolve({ seen: 4 }));
    expect(sent("deleteTask")).toHaveLength(0);
    client.stop();
  });

  it("#7842: a chat that disappeared before the refusal is not offered again", async () => {
    const { client, sent } = await phone({
      readDelete: () => ({ seen: 4 }),
      deleted: async () => {
        throw Object.assign(new Error("This chat has new messages."), { kind: "new-messages" });
      },
    });
    client.store.update((now) => ({ ...now, connection: { ...now.connection, engine: true } }));
    const drawn = await draw(client);
    await choose(await hold(one(drawn, `task-${KEY}`)), "Delete…");
    await answer("Delete");
    expect(native.alerts).toHaveLength(1);
    expect(sent("readTaskDelete")).toHaveLength(1);
    client.stop();
  });

  it("#7842: a failed opening read reports the error on Delete and keeps the chat", async () => {
    const { client, sent } = await phone({
      readDelete: () => {
        throw new Error("Read failed.");
      },
    });
    client.store.update((now) => ({ ...now, connection: { ...now.connection, engine: true } }));
    const drawn = await draw(client);
    await choose(await hold(one(drawn, `task-${KEY}`)), "Delete…");
    expect(all(drawn, "task-notice-text")).toHaveLength(0);
    await answer("Delete");
    expect(sent("deleteTask")).toHaveLength(0);
    expect(native.announced.at(-1)).toContain("Read failed.");
    client.stop();
  });

  it("F-278: the chat goes once the list no longer has the task, its message sheet with it, and a late choice on that sheet does nothing", async () => {
    const step = deferred<void>();
    const { client, sent } = await phone({ archived: () => step.promise });
    const drawn = await draw(client);
    // Delete from the list; while its first step is on its way, a message's sheet opens.
    await choose(await hold(one(drawn, `task-${KEY}`)), "Delete…");
    await answer("Delete");
    await settle(() => sent("deleteTask").length === 1);
    const messageSheet = await hold(one(drawn, "turn-bot"));
    expect(messageSheet.titles).toContain("Copy");
    expect(all(drawn, "transcript")).toHaveLength(1);
    step.resolve();
    await settle(() => all(drawn, "transcript").length === 0);
    await settle(() => native.announced.includes("Deleted Saturday."));
    await choose(messageSheet, "Copy");
    expect(native.copied).toEqual([]);
    client.stop();
  });

  it("F-278: a delete the gateway refuses keeps the chat", async () => {
    const { client } = await phone({
      archived: async () => {
        throw new Error("not now");
      },
    });
    const drawn = await draw(client);
    await choose(await hold(one(drawn, `task-${KEY}`)), "Delete…");
    await answer("Delete");
    await settle(() => all(drawn, "task-notice-text").length === 1);
    expect(all(drawn, "transcript")).toHaveLength(1);
    client.stop();
  });

  it("F-278: a confirmed delete takes the task's question answer so far, kept after its chat closed, and a late outcome doesn't bring it back; a refused one keeps it", async () => {
    let refuse = true;
    const { client } = await phone({
      question: true,
      archived: async () => {
        if (refuse) throw new Error("not now");
      },
    });
    const drawn = await draw(client);
    await act(async () => one(drawn, "question-own").props.onChangeText("Lake, then ridge"));
    // Back to the list: the card is gone from the screen, its answer so far is kept.
    await drawn.closeChat();
    expect(entryOf(drawn, client).choices).not.toEqual({});
    await choose(await hold(one(drawn, `task-${KEY}`)), "Delete…");
    await answer("Delete");
    await settle(() => all(drawn, "task-notice-text").length === 1);
    expect(entryOf(drawn, client).choices).not.toEqual({});
    refuse = false;
    await act(async () => one(drawn, "task-notice-dismiss").props.onPress({ nativeEvent: {} }));
    await choose(await hold(one(drawn, `task-${KEY}`)), "Delete…");
    await answer("Delete");
    await settle(() => native.announced.includes("Deleted Saturday."));
    expect(entryOf(drawn, client).choices).toEqual({});
    const key = questionKey(draftKey(gatewayStamp(client.state.connection), KEY), ASKED);
    drawn.runtime.questions.update(key, (was) => ({ ...was, refused: "late" }));
    expect(drawn.runtime.questions.get(key).refused).toBeNull();
    client.stop();
  });
});

describe("the list's menus and the chat's", () => {
  it("#3417: a message's menu does nothing once its chat has gone, and the list's beside it still acts", async () => {
    const { client, sent } = await phone();
    const drawn = await draw(client);
    const messageSheet = await hold(one(drawn, "turn-bot"));
    const taskSheet = await hold(one(drawn, `task-${BACKUPS}`));
    expect(taskSheet.menu.title).toBe("Backups");
    await drawn.closeChat();
    await choose(messageSheet, "Copy");
    expect(native.copied).toEqual([]);
    await choose(taskSheet, "Settle");
    await settle(() => sent("archiveTask").length === 1);
    expect(sent("archiveTask")).toMatchObject([{ key: BACKUPS }]);
    client.stop();
  });

  it("an owner puts away only its own sheet", () => {
    const list = {};
    const chat = {};
    const heard: string[] = [];
    showSheet(list, { options: ["Archive", "Cancel"] }, (index) => heard.push(`list ${index}`));
    dismissSheet(chat);
    expect(native.dismissed).toBe(0);
    showSheet(chat, { options: ["Copy", "Cancel"] }, (index) => heard.push(`chat ${index}`));
    expect(native.dismissed).toBe(1);
    // The older sheet's choice never comes; the newer's does, once.
    native.sheets[0]!.choose(0);
    native.sheets[1]!.choose(0);
    native.sheets[1]!.choose(0);
    expect(heard).toEqual(["chat 0"]);
    dismissSheet(list);
    dismissSheet(chat);
    expect(native.dismissed).toBe(1);
  });
});

/** A file the system's picker hands over: the app's copy, by its own address. */
const file = (name: string) => ({
  uri: `file:///cache/${name}`,
  name,
  mimeType: "text/plain",
  bytes: 12,
});
const picked = (name: string): Picked => ({ status: "picked", files: [file(name)] });
/** "+" in the chat's composer, then Files in its menu. */
async function attach(drawn: Drawn) {
  await act(async () => {
    one(drawn, "attach").props.onChoose({ nativeEvent: { id: "attach:files", offer: 0 } });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

describe("a deleted task's chosen files (#53, #56)", () => {
  it("F-278: a confirmed delete takes the files chosen for the task's next message and their copies, and a pick that lands after it adds nothing; another task's files stay", async () => {
    const { client } = await phone();
    const drawn = await draw(client);
    const place = draftKey(gatewayStamp(client.state.connection), KEY);
    const backups = draftKey(gatewayStamp(client.state.connection), BACKUPS);
    drawn.picks.next = picked("route.txt");
    await attach(drawn);
    expect(drawn.runtime.attached.get(place).map((chip) => chip.name)).toEqual(["route.txt"]);
    expect(all(drawn, "attached-file")).toHaveLength(1);
    drawn.runtime.attached.add(backups, [file("backups.txt")]);
    // A second pick is open in the system's picker as the task is deleted.
    const late = deferred<void>();
    drawn.picks.wait = late.promise;
    drawn.picks.next = picked("late.txt");
    await attach(drawn);
    await choose(await hold(one(drawn, `task-${KEY}`)), "Delete…");
    await answer("Delete");
    await settle(() => native.announced.includes("Deleted Saturday."));
    expect(drawn.runtime.attached.get(place)).toEqual([]);
    expect(drawn.picks.removed).toEqual(["file:///cache/route.txt"]);
    late.resolve();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(drawn.runtime.attached.get(place)).toEqual([]);
    expect(drawn.picks.removed).toEqual(["file:///cache/route.txt", "file:///cache/late.txt"]);
    expect(drawn.runtime.attached.get(backups).map((chip) => chip.name)).toEqual(["backups.txt"]);
    client.stop();
  });

  it("F-278: a delete the gateway refuses keeps the chosen files", async () => {
    const { client } = await phone({
      archived: async () => {
        throw new Error("not now");
      },
    });
    const drawn = await draw(client);
    const place = draftKey(gatewayStamp(client.state.connection), KEY);
    drawn.picks.next = picked("route.txt");
    await attach(drawn);
    await choose(await hold(one(drawn, `task-${KEY}`)), "Delete…");
    await answer("Delete");
    await settle(() => all(drawn, "task-notice-text").length === 1);
    expect(drawn.runtime.attached.get(place).map((chip) => chip.name)).toEqual(["route.txt"]);
    expect(drawn.picks.removed).toEqual([]);
    client.stop();
  });

  it("a drop leaves another task's pick under way as it was, and a pick opened after the drop keeps its files", () => {
    const removed: string[] = [];
    const attached = createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: (uri) => void removed.push(uri),
    });
    const other = { generation: attached.generation(), most: 10 };
    attached.drop("gateway-a|agent:otto:disk");
    expect(attached.add("gateway-a|agent:otto:backups", [file("notes.txt")], other)).toBe(0);
    expect(attached.get("gateway-a|agent:otto:backups").map((chip) => chip.name)).toEqual([
      "notes.txt",
    ]);
    const after = { generation: attached.generation(), most: 10 };
    attached.add("gateway-a|agent:otto:disk", [file("again.txt")], after);
    expect(attached.get("gateway-a|agent:otto:disk").map((chip) => chip.name)).toEqual([
      "again.txt",
    ]);
    expect(removed).toEqual([]);
  });
});

it.each(["drag", "Back"])(
  "#3273: a quote can retry a jump cancelled by %s before its row lays out",
  async (cancel) => {
    const { client } = await phone();
    try {
      client.transcript(KEY, (now) => ({
        ...now,
        items: [
          ...HISTORY,
          said("user", "u2:2", "Which day?", {
            messageId: "u2",
            quotes: [
              { messageId: "b1", at: 0, text: "Saturday", comment: "", cut: false, from: "Otto" },
            ],
          }),
        ],
      }));
      const drawn = await draw(client);
      const view = () => one(drawn, "transcript");
      await act(async () => {
        view().props.onLayout({ nativeEvent: { layout: { width: 390, height: 600 } } });
        view().props.onContentSizeChange(390, 3000);
      });
      scroll.scrollToKey.mockClear();
      const press = (node: ReactTestInstance) =>
        act(async () => node.props.onPress({ nativeEvent: {} }));
      await press(one(drawn, "quoted-passage"));
      expect(all(drawn, "turn-bot-quoted")).toHaveLength(1);
      expect(all(drawn, "quote-back")).toHaveLength(1);
      expect(scroll.scrollToKey).toHaveBeenCalledTimes(1);
      if (cancel === "drag") await act(async () => view().props.onScrollBeginDrag());
      else await press(one(drawn, "quote-back"));
      await press(one(drawn, "quoted-passage"));
      expect(scroll.scrollToKey).toHaveBeenCalledTimes(2);
    } finally {
      client.stop();
    }
  },
);

it.each([false, true])(
  "#5913: a quote above a short page waits for its passage (drag away: %s)",
  async (drag) => {
    const page = Promise.withResolvers<void>();
    const { client, sent } = await phone({ earlier: page.promise });
    try {
      client.store.update((now) => ({ ...now, connection: { ...now.connection, engine: true } }));
      client.transcript(KEY, (now) => ({
        ...now,
        items: [
          ...HISTORY,
          said("user", "u2:2", "Which tent?", {
            messageId: "u2",
            quotes: [
              { messageId: "b0", at: 0, text: "Tent", comment: "", cut: false, from: "Otto" },
            ],
          }),
        ],
      }));
      const drawn = await draw(client);
      await act(async () => one(drawn, "quoted-passage").props.onPress({ nativeEvent: {} }));
      expect(sent("loadEarlier")).toHaveLength(1);
      if (drag) await act(async () => one(drawn, "transcript").props.onScrollBeginDrag());
      await act(async () => page.resolve());
      expect(all(drawn, "turn-bot-quoted")).toHaveLength(drag ? 0 : 1);
      expect(all(drawn, "quote-back")).toHaveLength(drag ? 0 : 1);
      expect(sent("loadEarlier")).toHaveLength(1);
    } finally {
      client.stop();
    }
  },
);
