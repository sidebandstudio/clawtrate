// #652: the iPhone says what #595 made core keep. A task whose live updates couldn't be started
// says so with Try again, in the chat's note, in the strip after a drop or as its empty state; bots
// and tasks that failed to load put the gateway's own message behind the strip's "Details"
// disclosure; and only the connection says offline. One place at a time offers Try
// again, says "Retrying…" until the task settles, and the note's coming or going keeps the reader
// at the same message. The Simulator can't make the gateway give every answer, so the screens are
// drawn here without a native runtime.

import {
  actionWords,
  DISCOVERY_NOT_READY,
  emptyActivity,
  initialState,
  LIVE_UPDATES_NOT_STARTED,
  newRun,
  type BridgeCommand,
  type Bot,
  type ClawtrateState,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import type * as ReactModule from "react";
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DETAIL_SHOWN_CHARS } from "../../../packages/ui/src/strip-detail.ts";
import { createDrafts } from "../src/drafts.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { homeModel } from "../src/lists.ts";
import { panesFor, statusPane } from "../src/navigation.ts";
import type { ChatMenu } from "../src/presentation/chat-menu.ts";
import { CONVERSATION_WORDS } from "../src/presentation/conversation-words.ts";
import { GATEWAY_APPEARANCE, gatewayState } from "../src/presentation/gateway-state.ts";
import {
  DETAIL_MAX_SHARE,
  DETAIL_TOGGLE,
  type DETAIL_TOGGLE_SLOP,
  failureInChat,
  refreshNoteShown,
  refreshNoteWords,
  reloadCommand,
  STRIP_BUTTON_HEIGHT,
  STRIP_DETAIL_LABEL,
  STRIP_HEIGHT,
  stripDetail,
  stripFor,
  taskSyncAfter,
  type Strip,
  type SyncPhase,
} from "../src/presentation/strip.ts";
import type * as ThemeModule from "../src/theme/index.ts";
import { SIZE_TOKENS } from "../src/theme/tokens.ts";
import { memoryStorage } from "./fixtures/waits.ts";

// Every state and ref a component asks for, kept by the order it asks in, so a later draw shows
// what a press or a layout set. `phase` is the strip's phase as the chat reads it. A layout effect
// runs as the draw does, before any layout is reported.
const state = vi.hoisted(() => ({
  slots: [] as unknown[],
  next: 0,
  phase: "none" as SyncPhase,
  announceEffects: false,
  announcement: null as ((problem: string | null) => void) | null,
  keyboardHeight: 0,
  scheme: "light" as "light" | "dark",
}));
const send = vi.hoisted(() => vi.fn<(command: unknown) => Promise<unknown>>());
const redact = vi.hoisted(() => vi.fn<(text: string) => string>());
const announce = vi.hoisted(() => vi.fn<(words: string) => void>());
const announceProblem = vi.hoisted(() =>
  vi.fn<(words: string, options: { queue: boolean }) => void>(),
);
const WINDOW = vi.hoisted(() => ({ width: 402, height: 874, scale: 3, fontScale: 1 }));
vi.mock("react", async (load) => {
  const slot = (initial: unknown) => {
    const index = state.next++;
    if (!(index in state.slots))
      state.slots[index] = typeof initial === "function" ? initial() : initial;
    return index;
  };
  return {
    ...(await load<typeof ReactModule>()),
    useState: (initial: unknown) => {
      const index = slot(initial);
      return [
        state.slots[index],
        (next: unknown) => {
          state.slots[index] = typeof next === "function" ? next(state.slots[index]) : next;
        },
      ];
    },
    useRef: (initial: unknown) => state.slots[slot(() => ({ current: initial }))],
    useContext: () => state.announcement,
    useEffect: (effect: () => (() => void) | undefined) => {
      if (state.announceEffects) effect()?.();
    },
    useEffectEvent: (callback: unknown) => callback,
    useCallback: (callback: unknown) => callback,
    useMemo: (factory: () => unknown) => factory(),
    useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
    useLayoutEffect: (effect: () => void) => effect(),
  };
});
vi.mock("../src/components/ChatFileLinks.tsx", () => ({ ChatFileLinks: "ChatFileLinks" }));
vi.mock("../src/components/VerticalBar.tsx", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  useVerticalBar: () => false,
}));
vi.mock("../src/components/NavBar.tsx", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  useNavBar: () => false,
}));
vi.mock("react-native", async () => ({
  ...(await import("./animated-native.ts")).animatedNative(),
  AccessibilityInfo: {
    announceForAccessibility: announce,
    announceForAccessibilityWithOptions: announceProblem,
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => true,
  },
  Keyboard: {
    dismiss: () => {},
    metrics: () => ({ height: state.keyboardHeight }),
    addListener: () => ({ remove: () => {} }),
  },
  Pressable: "Pressable",
  Text: "Text",
  FlatList: (await import("./flat-list-native.ts")).FlatList,
  View: "View",
  ScrollView: "ScrollView",
  useWindowDimensions: () => WINDOW,
}));
vi.mock("react-native-svg", () => ({ default: "Svg", SvgAst: "SvgAst", parse: () => null }));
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
vi.mock("../src/host/index.ts", () => ({ APP_VERSION: "0.2.4" }));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("../src/system-sheet.ts", () => ({
  dismissSheet: () => {},
  showSheet: () => {},
}));
vi.mock("../src/components/ChatMenuButton.tsx", () => ({
  ChatMenuButton: (props: object) => createElement("View", { ...props, testID: "chat-more" }),
}));
vi.mock("../src/screens/TaskInfo.tsx", () => ({
  TaskInfo: ({ status }: { status: ReactNode }) =>
    createElement("View", { testID: "task-info" }, status),
}));
vi.mock("../src/components/RoutineEditor.tsx", () => ({ RoutineEditor: "RoutineEditor" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/WidgetCard.tsx", () => ({ WidgetCard: "WidgetCard" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/ChatBackdrop.tsx", () => ({ ChatBackdrop: "ChatBackdrop" }));
vi.mock("../src/components/icons.tsx", () => ({
  BackIcon: "BackIcon",
  ChevronIcon: "ChevronIcon",
  EyeIcon: "EyeIcon",
  MoreIcon: "MoreIcon",
  SettingsIcon: "SettingsIcon",
}));
// Leave the strip in the chat's tree so tests can inspect which pane owns it.
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<object>()),
  StatusStrip: "StatusStrip",
}));
// Its reads of a task are checked in engine-task-read.test.ts.
vi.mock("../src/gateway-read.ts", async () => ({
  useGatewayRead: () => {},
  useOpenedOn: (await import("@clawtrate/core")).gatewayStamp,
}));
const drafts = createDrafts(memoryStorage());
const attached = { subscribe: () => () => {}, get: () => [] };
vi.mock("../src/runtime.ts", () => ({
  useRuntime: () => ({
    drafts,
    attached,
    send,
    redact,
    readOn: () => null,
    client: { store: { get: () => withTask(connected(), transcript()) } },
  }),
}));
vi.mock("../src/theme/index.ts", async (load) => {
  const theme = await load<typeof ThemeModule>();
  return { ...theme, useTheme: () => theme.themeFor(state.scheme) };
});

type Props = Record<string, unknown> & { children?: ReactNode; testID?: string };
type Element = ReactElement<Props>;

// Loaded at run time, so Expo's globals stay out of the Node project.
const { Chat } = await vi.importActual<{
  Chat(props: {
    state: ClawtrateState;
    bot: Bot;
    task: Task;
    duo?: boolean;
    now: number;
    syncPhase: SyncPhase;
    onBack: () => void;
    onRead: (task: Task) => void;
  }): Element;
}>("../src/screens/Chat.tsx");
type Retry = { pending: boolean; shown: Transcript | undefined; retry: () => void };
const Strip = await vi.importActual<{
  createStatusAnnouncement(): (problem: string | null) => void;
  StatusStrip(props: {
    state: ClawtrateState;
    taskKey: string | null;
    retry?: Retry;
    phase?: SyncPhase;
  }): Element | null;
  useTaskRetry(key: string, transcript: Transcript | undefined, connected: boolean): Retry;
}>("../src/components/Strip.tsx");
const { SettingsButton, Top } = await vi.importActual<{
  SettingsButton(props: { state: ClawtrateState; onPress: () => void }): Element;
  Top(props: { state: ClawtrateState; showStatus: boolean }): Element;
}>("../src/components/Top.tsx");

beforeEach(() => {
  state.slots.length = 0;
  state.phase = "none";
  state.scheme = "light";
  state.announceEffects = false;
  state.announcement = Strip.createStatusAnnouncement();
  state.keyboardHeight = 0;
  announceProblem.mockReset();
  WINDOW.width = 402;
  WINDOW.height = 874;
  WINDOW.fontScale = 1;
  send.mockReset();
  send.mockResolvedValue(undefined);
  announce.mockReset();
  redact.mockReset();
  redact.mockImplementation((text) => text);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** `node` with each component drawn down to the native elements. */
function drawn(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(drawn);
  if (!isValidElement<Props>(node)) return node;
  if (typeof node.type === "function") {
    return drawn((node.type as (props: Props) => ReactNode)(node.props));
  }
  return { ...node, props: { ...node.props, children: drawn(node.props.children) } } as Element;
}

/** Draw a screen or the strip again from the top, as React would after a state change. */
function draw(element: () => ReactNode): Element {
  state.next = 0;
  return drawn(element()) as Element;
}

function walk(node: ReactNode, visit: (element: Element) => void): void {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<Props>(child)) continue;
    visit(child);
    walk(child.props.children, visit);
  }
}

function all(node: ReactNode, test: (element: Element) => boolean): Element[] {
  const found: Element[] = [];
  walk(node, (element) => {
    if (test(element)) found.push(element);
  });
  return found;
}

const byId = (node: ReactNode, id: string) => all(node, (e) => e.props.testID === id)[0];

/** Every string drawn under `node`. */
function strings(node: ReactNode): string[] {
  const found: string[] = [];
  const visit = (each: ReactNode) => {
    for (const child of Children.toArray(each)) {
      if (typeof child === "string" || typeof child === "number") found.push(String(child));
      else if (isValidElement<Props>(child)) visit(child.props.children);
    }
  };
  visit(node);
  return found;
}

const press = (element: Element | undefined) => {
  expect(element?.props.onPress).toBeTypeOf("function");
  (element!.props.onPress as (event: unknown) => void)({ nativeEvent: {} });
};

/** A style as one object, however it was given. */
function flat(style: unknown): Record<string, unknown> {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flat));
  return typeof style === "object" && style !== null ? (style as Record<string, unknown>) : {};
}

/**
 * Where VoiceOver stops under `node`, in order: a group made one element, a button, or a text
 * outside both. Each is read once, by its own words.
 */
function stops(node: ReactNode): Element[] {
  const found: Element[] = [];
  const visit = (each: ReactNode) => {
    for (const child of Children.toArray(each)) {
      if (!isValidElement<Props>(child)) continue;
      if (child.props.accessible === true || child.type === "Pressable" || child.type === "Text")
        found.push(child);
      else visit(child.props.children);
    }
  };
  visit(node);
  return found;
}

/** What VoiceOver says at a stop: its name, or the text it holds. */
const said = (stop: Element) =>
  (stop.props.accessibilityLabel as string | undefined) ?? strings(stop).join("");

const KEY = "agent:otto:disk-space";
const TASK: Task = {
  key: KEY,
  botId: "otto",
  sessionId: null,
  title: "Disk space",
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: false,
};
const BOT: Bot = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: true,
};
const ITEMS: TranscriptItem[] = [
  {
    id: "u1",
    role: "user",
    timestamp: 1_800_000_000_000,
    blocks: [{ kind: "text", text: "What is eating the space?" }],
    model: null,
  },
];
const MESSAGE = "Could not load tasks: The task list is not available";

function transcript(extra: Partial<Transcript> = {}): Transcript {
  return {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: KEY,
    status: "ready",
    items: ITEMS,
    error: null,
    hasMore: false,
    live: null,
    loadedAt: 2,
    ...extra,
  };
}
/** History shown, and nothing live reaching it after core's tries (#595). */
const unsubscribed = (extra: Partial<Transcript> = {}) =>
  transcript({ status: "error", error: LIVE_UPDATES_NOT_STARTED, ...extra });
/** A reload that failed, with what was loaded before still shown. */
const failedReload = transcript({ status: "error", error: "chat.history failed" });

function connected(extra: Partial<ClawtrateState> = {}): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayUrl: "ws://127.0.0.1:19201",
      connectedAt: 1,
    },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [BOT],
    ...extra,
  };
}
/** Bots and tasks failed while connected, as core keeps it after its tries. */
const discoveryFailed = (error: string | null = null, detail: string | null = MESSAGE) =>
  connected({
    discovery: { status: "error", error, detail, partial: false, tasksRead: null },
  });
const withTask = (base: ClawtrateState, task: Transcript | undefined) => ({
  ...base,
  transcripts: task ? { [KEY]: task } : {},
});

const chat =
  (shown: ClawtrateState, duo = false) =>
  () =>
    Chat({
      state: shown,
      bot: BOT,
      task: TASK,
      duo,
      now: 0,
      syncPhase: state.phase,
      onBack: () => {},
      onRead: () => {},
    });
const strip =
  (shown: ClawtrateState, taskKey: string | null = null, phase: SyncPhase = "none") =>
  () =>
    Strip.StatusStrip({ state: shown, taskKey, phase });
/** The strip as the chat draws it: with the chat's Try again for the open task. */
const stripWithRetry = (shown: ClawtrateState) => () =>
  Strip.StatusStrip({
    state: shown,
    taskKey: KEY,
    phase: state.phase,
    retry: Strip.useTaskRetry(KEY, shown.transcripts[KEY], shown.connection.status === "connected"),
  });
/** A connection that dropped while the gateway is trying to reconnect. */
const reconnecting = () => ({
  ...connected(),
  connection: { ...connected().connection, status: "reconnecting" as const },
});

/** The strip's own frame: its state, its chevron and its action. */
const stripRow = (drawnStrip: Element) => byId(drawnStrip, "status-strip")!;
/** A Pressable's style as drawn at rest. */
const restStyle = (element: Element) => {
  const style = element.props.style;
  return (typeof style === "function" ? style({ pressed: false }) : style) as Record<
    string,
    number
  >;
};

describe("F-665: iPhone connection notices keep the conversation readable", () => {
  it("shows no strip on a healthy connection, including after reconnecting", () => {
    const loaded = withTask(connected(), transcript());
    expect(draw(strip(loaded, KEY))).toBeNull();
    expect(byId(draw(strip(reconnecting(), KEY)), "status-strip")).toBeDefined();
    expect(draw(strip(loaded, KEY))).toBeNull();
    expect(draw(strip(loaded, KEY))).toBeNull();
  });

  it("shows one strip above the transcript when the task list and chat are side by side", () => {
    const show = panesFor({ name: "new", botId: BOT.id, key: KEY }, true);
    expect(show).toEqual({ list: "bot", chat: "task" });
    const shown = reconnecting();
    const listHeader = draw(() => Top({ state: shown, showStatus: statusPane(show) === "list" }));
    const conversation = draw(chat(shown));
    const isStrip = (element: Element) => element.type === "StatusStrip";
    expect(all(listHeader, isStrip)).toHaveLength(0);
    expect(all(conversation, isStrip)).toHaveLength(1);
    const [container] = all(conversation, (element) =>
      Children.toArray(element.props.children).some(
        (child) => isValidElement<Props>(child) && child.props.testID === "chat-notice",
      ),
    );
    const children = Children.toArray(container?.props.children) as Element[];
    expect(children.slice(0, 2).map((child) => child.props.testID)).toEqual([
      "chat-notice",
      "chat-header-overlay",
    ]);
    expect(byId(children[2], "transcript")).toBeDefined();
    expect(all(children[0], isStrip)).toHaveLength(1);
    const noticeLayout = children[0]!.props.onLayout as (event: {
      nativeEvent: { layout: { height: number } };
    }) => void;
    noticeLayout({ nativeEvent: { layout: { height: STRIP_HEIGHT } } });
    const withNotice = draw(chat(shown));
    expect(byId(withNotice, "chat-header-overlay")?.props.style).toMatchObject({
      top: STRIP_HEIGHT,
    });
  });

  it("keeps a compact notice and name pill when the AX5 keyboard is up on the wide Duo", () => {
    WINDOW.width = 951;
    WINDOW.height = 669;
    WINDOW.fontScale = 3.12;
    state.keyboardHeight = 267;
    const conversation = draw(chat(reconnecting(), true));
    expect(byId(conversation, "chat-header-compact")).toBeDefined();
    const notice = byId(conversation, "chat-notice");
    expect(notice?.props.style).toMatchObject({ flexShrink: 0 });
    expect(all(notice, (element) => element.type === "StatusStrip")).toMatchObject([
      { props: { compact: true } },
    ]);
  });

  it("keeps the failure and Try again when returning to a covered chat after a drop", () => {
    const other = "agent:otto:other";
    const before = connected({ transcripts: { [KEY]: transcript(), [other]: transcript() } });
    const dropped = { ...before, connection: reconnecting().connection };
    const known = taskSyncAfter(taskSyncAfter(null, before), dropped);
    const after = connected({
      connection: { ...before.connection, connectedAt: 2 },
      transcripts: {
        [KEY]: unsubscribed(),
        [other]: transcript({ loadedAt: 2 }),
      },
    });
    const sync = taskSyncAfter(known, after);
    expect([...sync.dropped]).toEqual([KEY]);
    state.phase = sync.dropped.has(KEY) ? "dropped" : "none";
    const returned = draw(chat(after));
    expect(byId(returned, "refresh-note")).toBeUndefined();
    const [owner] = all(returned, (element) => element.type === "StatusStrip");
    expect(owner?.props.phase).toBe("dropped");
    state.slots.length = 0;
    const notice = draw(strip(after, KEY, owner?.props.phase as SyncPhase));
    press(byId(notice, "status-strip-action"));
    expect(send).toHaveBeenCalledExactlyOnceWith(reloadCommand(KEY, unsubscribed()));
    expect(taskSyncAfter(sync, withTask(after, transcript({ loadedAt: 2 }))).dropped.size).toBe(0);
  });

  it("puts the one notice and its retry in Task info beside the task list", () => {
    const split = panesFor({ name: "new", botId: BOT.id, key: KEY }, true);
    const shown = withTask(connected(), unsubscribed());
    const listHeader = draw(() => Top({ state: shown, showStatus: statusPane(split) === "list" }));
    state.slots.length = 0;
    const more = byId(draw(chat(withTask(connected(), transcript()))), "chat-more");
    const { offer, rows } = more?.props.menu as ChatMenu;
    const details = rows.find((row) => row.id === "details");
    expect(details?.title).toBe("Task details");
    (more?.props.onChoose as (event: unknown) => void)({ nativeEvent: { id: details!.id, offer } });
    state.phase = "dropped";
    const screen = draw(chat(shown));
    const isStrip = (element: Element) => element.type === "StatusStrip";
    expect(all(listHeader, isStrip)).toHaveLength(0);
    expect(all(screen, isStrip)).toHaveLength(1);
    const [owner] = all(byId(screen, "task-info"), isStrip);
    expect(owner?.props.phase).toBe("dropped");
    expect(owner?.props.retry).toMatchObject({ retry: expect.any(Function) });
    state.slots.length = 0;
    const notice = draw(strip(shown, KEY, owner?.props.phase as SyncPhase));
    expect(strings(stripRow(notice))).toContain("Try again");
  });

  it("announces a new problem once and omits the countdown", () => {
    state.announceEffects = true;
    const problem = reconnecting();
    draw(strip(problem, KEY));
    state.slots.length = 0;
    draw(
      strip(
        { ...problem, connection: { ...problem.connection, retryAt: Date.now() + 3_000 } },
        KEY,
      ),
    );
    expect(announceProblem.mock.calls).toEqual([["Reconnecting", { queue: true }]]);
    draw(strip(withTask(connected(), transcript()), KEY));
    draw(strip(problem, KEY));
    expect(announceProblem.mock.calls).toEqual([
      ["Reconnecting", { queue: true }],
      ["Reconnecting", { queue: true }],
    ]);
  });
});

describe("#652: a task whose live updates couldn't be started, on iPhone", () => {
  it("says the desktop's words above what was loaded, with Try again, the request core offers the desktop", () => {
    const screen = draw(chat(withTask(connected(), unsubscribed())));
    const note = byId(screen, "refresh-note");
    expect(note?.props.accessibilityRole).toBe("alert");
    expect(strings(note)).toContain(LIVE_UPDATES_NOT_STARTED);
    expect(strings(note)).not.toContain(CONVERSATION_WORDS.refreshFailed);
    // What was loaded stays under it.
    expect(byId(screen, "turn-user")).toBeDefined();
    press(byId(note, "refresh-try-again"));
    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: "reloadSession",
      key: KEY,
      failed: LIVE_UPDATES_NOT_STARTED,
    } satisfies BridgeCommand);
  });

  it("says a reload that failed as before, and asks for it again the same way", () => {
    const note = byId(draw(chat(withTask(connected(), failedReload))), "refresh-note");
    expect(strings(note)).toContain(CONVERSATION_WORDS.refreshFailed);
    expect(strings(note)).not.toContain(LIVE_UPDATES_NOT_STARTED);
    press(byId(note, "refresh-try-again"));
    expect(send).toHaveBeenCalledWith({
      type: "reloadSession",
      key: KEY,
      failed: "chat.history failed",
    });
  });

  it("with its history loaded empty, says it as the desktop's empty state does", () => {
    const screen = draw(chat(withTask(connected(), unsubscribed({ items: [] }))));
    const empty = byId(screen, "chat-empty");
    expect(strings(empty)).toEqual([
      CONVERSATION_WORDS.liveNotStarted,
      LIVE_UPDATES_NOT_STARTED,
      CONVERSATION_WORDS.tryAgain,
    ]);
    expect(CONVERSATION_WORDS.liveNotStarted).toBe("Live updates didn't start");
    press(byId(empty, "chat-try-again"));
    expect(send).toHaveBeenCalledWith({
      type: "reloadSession",
      key: KEY,
      failed: LIVE_UPDATES_NOT_STARTED,
    });
    // So does one whose items draw nothing: a reply of thinking alone, with no time to stamp.
    const thinking: TranscriptItem = {
      id: "a1",
      role: "assistant",
      timestamp: null,
      blocks: [{ kind: "reasoning", text: "Which disk is it?" }],
      model: null,
    };
    const hidden = draw(chat(withTask(connected(), unsubscribed({ items: [thinking] }))));
    expect(strings(byId(hidden, "chat-empty"))).toEqual(strings(empty));
    // A history that couldn't be read keeps its own title.
    const unread = draw(
      chat(withTask(connected(), transcript({ status: "error", error: "busy", items: [] }))),
    );
    expect(strings(byId(unread, "chat-empty"))[0]).toBe(CONVERSATION_WORDS.loadFailed);
  });

  it("after a drop, leaves the words to the strip, unless the strip says bots and tasks failed", () => {
    state.phase = "dropped";
    expect(byId(draw(chat(withTask(connected(), unsubscribed()))), "refresh-note")).toBeUndefined();
    const both = withTask(discoveryFailed(), unsubscribed());
    expect(strings(byId(draw(chat(both)), "refresh-note"))).toContain(LIVE_UPDATES_NOT_STARTED);
    // The same rule, as the strip and the note share it.
    expect(refreshNoteShown(withTask(connected(), unsubscribed()), "dropped", unsubscribed())).toBe(
      false,
    );
    expect(refreshNoteShown(both, "dropped", unsubscribed())).toBe(true);
    expect(refreshNoteShown(withTask(connected(), unsubscribed()), "none", unsubscribed())).toBe(
      true,
    );
  });

  it("in the strip after a drop, says the task couldn't sync and why, and Try again asks as the chat does", () => {
    const task = unsubscribed();
    const after = draw(strip(withTask(connected(), task), KEY, "dropped"));
    expect(strings(stripRow(after))).toEqual([
      "Couldn't sync this task",
      ` · ${LIVE_UPDATES_NOT_STARTED}`,
      "Try again",
    ]);
    press(byId(after, "status-strip-action"));
    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: "reloadSession",
      key: KEY,
      failed: LIVE_UPDATES_NOT_STARTED,
    });
    // A reload that failed says only that.
    expect(stripFor(withTask(connected(), failedReload), "dropped", KEY)).toMatchObject({
      text: "Couldn't sync this task",
      more: null,
      action: "reload",
    });
  });

  it("when the retry works, the words go and the chat is live", () => {
    // Try again: core reads again, the task loading while what was loaded stays, and the note
    // says it is retrying.
    press(byId(draw(chat(withTask(connected(), unsubscribed()))), "refresh-try-again"));
    const retrying = draw(
      chat(withTask(connected(), unsubscribed({ status: "loading", error: null }))),
    );
    expect(strings(byId(retrying, "refresh-note"))).toContain(CONVERSATION_WORDS.retrying);
    const live = withTask(connected(), transcript());
    const screen = draw(chat(live));
    expect(byId(screen, "refresh-note")).toBeUndefined();
    expect(strings(screen).join(" ")).not.toContain(LIVE_UPDATES_NOT_STARTED);
    expect(stripFor(live, "none", KEY)).toBeNull();
    // A run going on now is said in live words, beside the avatar of a live connection.
    const running = withTask(
      connected(),
      transcript({
        runs: [newRun("run-1", { state: "running", origin: "local", bound: true }, 1)],
      }),
    );
    const runningScreen = draw(chat(running));
    expect(strings(byId(runningScreen, "running-text"))).toEqual([actionWords.PHRASES.thinking]);
    expect(byId(runningScreen, "running-avatar-live")).toBeDefined();
  });

  it("#1180: a run going on while its live updates didn't start is said as last seen, its avatar not live, until they start", () => {
    const run = newRun("run-1", { state: "running", origin: "local", bound: true }, 1);
    const screen = draw(chat(withTask(connected(), unsubscribed({ runs: [run] }))));
    expect(strings(byId(screen, "running-text"))).toEqual(["Last seen thinking"]);
    expect(byId(screen, "running-avatar-lost")).toBeDefined();
    expect(byId(screen, "running-avatar-live")).toBeUndefined();
    const live = draw(chat(withTask(connected(), transcript({ runs: [run] }))));
    expect(strings(byId(live, "running-text"))).toEqual([actionWords.PHRASES.thinking]);
  });

  it("asks for a task that hasn't failed without naming a failure", () => {
    expect(reloadCommand(KEY, transcript())).toEqual({ type: "reloadSession", key: KEY });
    expect(reloadCommand(KEY, undefined)).toEqual({ type: "reloadSession", key: KEY });
    expect(refreshNoteWords(unsubscribed())).toBe(LIVE_UPDATES_NOT_STARTED);
    expect(refreshNoteWords(failedReload)).toBe(CONVERSATION_WORDS.refreshFailed);
  });
});

describe("#652: the gateway's message in the iPhone's strip", () => {
  it("reads that bots and tasks couldn't load, adding that the gateway wasn't ready only when core says so", () => {
    const plain = draw(strip(discoveryFailed()));
    const row = stripRow(plain);
    // The whole state is read; the phone shows its shorter words, as the desktop's phone does.
    expect(byId(row, "status-strip-text")?.props.accessibilityLabel).toBe(
      "Couldn't load bots and tasks",
    );
    expect(strings(byId(row, "status-strip-text"))).toEqual(["Couldn't load bots"]);
    const notReady = stripRow(draw(strip(discoveryFailed(DISCOVERY_NOT_READY))));
    expect(byId(notReady, "status-strip-text")?.props.accessibilityLabel).toBe(
      `Couldn't load bots and tasks · ${DISCOVERY_NOT_READY}`,
    );
    expect(strings(byId(notReady, "status-strip-text"))).toEqual([
      "Couldn't load bots",
      ` · ${DISCOVERY_NOT_READY}`,
    ]);
    expect(stripFor(discoveryFailed(), "none", null)).toMatchObject({
      text: "Couldn't load bots and tasks",
      more: null,
      detail: MESSAGE,
      action: "retry",
    });
  });

  it("puts the message behind a chevron, a 44-point target that says whether it is open", () => {
    const closed = draw(strip(discoveryFailed()));
    // Closed, nothing of the message is drawn, in the strip or under it.
    expect(strings(closed).join(" ")).not.toContain("not available");
    expect(byId(closed, "status-strip-detail")).toBeUndefined();
    const toggle = byId(closed, "status-strip-detail-toggle")!;
    expect(toggle.props).toMatchObject({
      accessibilityRole: "button",
      accessibilityLabel: STRIP_DETAIL_LABEL,
      accessibilityState: { expanded: false },
    });
    // The chevron alone, as on the desktop's phone layout.
    expect(strings(toggle)).toEqual([]);
    expect(all(toggle, (e) => e.type === "ChevronIcon")).toHaveLength(1);
    const { width = 0, height = 0 } = restStyle(toggle);
    const slop = toggle.props.hitSlop as typeof DETAIL_TOGGLE_SLOP;
    expect(width + slop.left + slop.right).toBeGreaterThanOrEqual(SIZE_TOKENS["tap-min"]);
    expect(height + slop.top + slop.bottom).toBeGreaterThanOrEqual(SIZE_TOKENS["tap-min"]);
    // Its touch ends before Retry now's begins.
    const action = byId(closed, "status-strip-action")!;
    const gap = flat(stripRow(closed).props.style).gap as number;
    expect(gap + restStyle(toggle).marginRight!).toBeGreaterThanOrEqual(
      slop.right + (action.props.hitSlop as number),
    );
    // Opened, it says so, and the message shows.
    press(toggle);
    const open = draw(strip(discoveryFailed()));
    expect(byId(open, "status-strip-detail-toggle")!.props.accessibilityState).toEqual({
      expanded: true,
    });
    expect(strings(byId(open, "status-strip-detail"))).toEqual([MESSAGE]);
    // Pressed again, it closes.
    press(byId(open, "status-strip-detail-toggle"));
    expect(byId(draw(strip(discoveryFailed())), "status-strip-detail")).toBeUndefined();
  });

  it("keeps the strip's action at its size in dark, its line drawn outside layout (#2817)", () => {
    state.scheme = "dark";
    const action = byId(draw(strip(discoveryFailed())), "status-strip-action")!;
    expect(restStyle(action)).toMatchObject({
      paddingHorizontal: SIZE_TOKENS["space-3"],
      outlineColor: "transparent",
    });
    expect(restStyle(action).borderWidth).toBeUndefined();
  });

  it("opens the message under the strip, outside its words, as plain text that scrolls within its bound", () => {
    const markdown = "See [the logs](https://gateway.example/logs) and **retry**";
    draw(strip(discoveryFailed(null, markdown)));
    press(byId(draw(strip(discoveryFailed(null, markdown))), "status-strip-detail-toggle"));
    const open = draw(strip(discoveryFailed(null, markdown)));
    const [row, panel] = Children.toArray(open.props.children).filter(isValidElement<Props>);
    expect(row?.props.testID).toBe("status-strip");
    expect(panel?.props.testID).toBe("status-strip-detail");
    // Nothing of it is in the strip's own words or name.
    expect(strings(row).join(" ")).not.toContain("logs");
    expect(String(byId(row, "status-strip-text")?.props.accessibilityLabel)).not.toContain("logs");
    // Its words as written, in one text, never Markdown or a link.
    const text = byId(panel, "status-strip-detail-text")!;
    expect(text.type).toBe("Text");
    expect(text.props.children).toBe(markdown);
    expect(all(panel, (e) => e.type === "Markdown" || e.props.onPress !== undefined)).toEqual([]);
    expect(panel?.props.accessibilityLabel).toBe(STRIP_DETAIL_LABEL);
    // Whole on screen at any text size: at most this share of the window, scrolling within.
    expect(panel?.type).toBe("ScrollView");
    const style = panel?.props.style as { maxHeight: number };
    expect(style.maxHeight).toBe(WINDOW.height * DETAIL_MAX_SHARE);
    expect(style.maxHeight).toBeLessThanOrEqual(WINDOW.height / 2);
    // Nothing above it takes touches meant for the chat beside the strip.
    expect(open.props.pointerEvents).toBe("box-none");
  });

  it("removes control characters and shows at most 600 characters, as the desktop does", () => {
    expect(stripDetail(stripWith("  a\u0000b\u0007c\td\u007f  "), (t) => t)).toBe("a b c d");
    const long = stripDetail(stripWith("x".repeat(5_000)), (t) => t)!;
    expect(DETAIL_SHOWN_CHARS).toBe(600);
    expect(long).toHaveLength(600);
    expect(long.endsWith("…")).toBe(true);
    // Nothing left to show is no disclosure.
    expect(stripDetail(stripWith("\u0000\u0001 \t"), (t) => t)).toBeNull();
    expect(stripDetail(stripWith(null), (t) => t)).toBeNull();
    expect(byId(draw(strip(discoveryFailed(null, null))), "status-strip-detail-toggle")).toBe(
      undefined,
    );
  });

  it("redacts every credential this host holds, before the bound can cut one in two", () => {
    const token = "example-gateway-credential-0123456789";
    const secrets = createSecrets();
    secrets.learn("connection", JSON.stringify({ token }));
    // The token starts 10 characters before the bound and runs past it.
    const message = `${"x".repeat(590)}${token} and more`;
    const shown = stripDetail(stripWith(message), secrets.redact)!;
    expect(shown).toContain(REDACTED);
    expect(shown).not.toContain(token.slice(0, 8));
    // Drawn, the panel shows the redacted words.
    redact.mockImplementation(secrets.redact);
    const said = `Could not load tasks: refused ${token}`;
    press(byId(draw(strip(discoveryFailed(null, said))), "status-strip-detail-toggle"));
    const panel = byId(draw(strip(discoveryFailed(null, said))), "status-strip-detail");
    expect(strings(panel)).toEqual([`Could not load tasks: refused ${REDACTED}`]);
  });

  it("starts closed again once the message has gone and another comes", () => {
    press(byId(draw(strip(discoveryFailed())), "status-strip-detail-toggle"));
    expect(byId(draw(strip(discoveryFailed())), "status-strip-detail")).toBeDefined();
    // Loaded: no strip, and the disclosure closes.
    expect(draw(strip(connected()))).toBeNull();
    expect(byId(draw(strip(discoveryFailed())), "status-strip-detail")).toBeUndefined();
  });

  it("#1985: calls the disclosure Details, to the eye and to VoiceOver, never the gateway's message", () => {
    const closed = draw(strip(discoveryFailed(DISCOVERY_NOT_READY)));
    expect(stops(stripRow(closed)).map(said)).toEqual([
      `Couldn't load bots and tasks · ${DISCOVERY_NOT_READY}`,
      "Details",
      "Retry now",
    ]);
    press(byId(closed, "status-strip-detail-toggle"));
    const open = draw(strip(discoveryFailed(DISCOVERY_NOT_READY)));
    expect(byId(open, "status-strip-detail")?.props.accessibilityLabel).toBe("Details");
    const heard = all(open, () => true).flatMap((e) => [
      e.props.accessibilityLabel,
      e.props.accessibilityHint,
    ]);
    expect([...strings(open), ...heard].join(" ")).not.toMatch(/gateway's message/i);
  });
});

/** A strip that failed with the gateway's message `detail`. */
function stripWith(detail: string | null): Strip {
  return { ...stripFor(discoveryFailed(null, detail), "none", null)!, detail };
}

describe("#652: on iPhone, only the connection says offline", () => {
  const OFFLINE = /offline|reconnect|disconnected/i;
  const loading = connected({
    discovery: { status: "loading", error: null, detail: null, partial: false, tasksRead: null },
  });
  const loads: [string, ClawtrateState][] = [
    ["bots and tasks being asked again", loading],
    ["bots and tasks failed", discoveryFailed()],
    ["bots and tasks failed, the gateway not ready", discoveryFailed(DISCOVERY_NOT_READY)],
    ["loaded", connected()],
  ];
  const tasks: [string, Transcript | undefined][] = [
    ["no task open", undefined],
    ["its live updates not started", unsubscribed()],
    ["its reload failed", failedReload],
    ["read again after Try again", unsubscribed({ status: "loading", error: null })],
  ];

  it("in the strip, in every phase, whatever bots, tasks and the open task are doing", () => {
    let checked = 0;
    for (const [, load] of loads)
      for (const [, task] of tasks)
        for (const phase of ["none", "dropped"] as SyncPhase[]) {
          const shown = stripFor(withTask(load, task), phase, task ? KEY : null);
          for (const words of [shown?.text, shown?.short, shown?.more])
            expect(words ?? "").not.toMatch(OFFLINE);
          checked += 1;
        }
    expect(checked).toBe(32);
  });

  it("on the engine, the Settings button is Settings, and VoiceOver hears the machine's connection as its value", () => {
    const [, load] = loads[0]!;
    const on = (connection: Partial<typeof load.connection>) => ({
      ...load,
      connection: { ...load.connection, engine: true as const, ...connection },
    });
    const heard = (state: typeof load) => {
      const button = byId(
        draw(() => SettingsButton({ state, onPress: () => {} })),
        "settings-button",
      );
      return [
        button?.props.accessibilityLabel,
        (button?.props.accessibilityValue as { text?: string } | undefined)?.text,
      ];
    };
    expect(heard(on({ computer: "Garden Mac" }))).toEqual(["Settings", "Connected to Garden Mac"]);
    expect(heard(on({ computer: "Garden Mac", status: "connecting", retryAt: null }))).toEqual([
      "Settings",
      "Connecting to Garden Mac",
    ]);
    // Waiting for the next try is still trying, as the strip's Reconnecting says (#1435).
    expect(heard(on({ computer: "Garden Mac", status: "reconnecting", retryAt: 1 }))).toEqual([
      "Settings",
      "Connecting to Garden Mac",
    ]);
    expect(heard(on({ computer: "Garden Mac", status: "error", retryAt: null }))).toEqual([
      "Settings",
      "Can't reach Garden Mac",
    ]);
    // With no name from the machine yet, the phone's own word for it.
    expect(heard(on({}))).toEqual(["Settings", "Connected to your computer"]);
    // A gateway keeps its words in the label, with no value.
    expect(heard(load)).toEqual([
      `Settings. Gateway ${GATEWAY_APPEARANCE.connected.label.toLowerCase()}.`,
      undefined,
    ]);
  });

  it("#1435: while the engine restarts for its update, the Settings button's dot is grey and VoiceOver hears the strip's restart words", () => {
    const [, load] = loads[0]!;
    for (const status of ["reconnecting", "connecting", "error"] as const) {
      const restarting: ClawtrateState = {
        ...load,
        connection: {
          ...load.connection,
          engine: true,
          computer: "Garden Mac",
          status,
          retryAt: status === "reconnecting" ? 1 : null,
        },
        engineUpdate: { phase: "restarting" },
      };
      const button = draw(() => SettingsButton({ state: restarting, onPress: () => {} }));
      expect(stripFor(restarting, "none", null)?.text, status).toBe(
        "Garden Mac is restarting Clawtrate…",
      );
      expect(byId(button, "settings-button")?.props.accessibilityValue, status).toEqual({
        text: "Garden Mac is restarting Clawtrate…",
      });
      expect(byId(button, "connection-dot-off"), status).toBeDefined();
    }
  });

  it("on the Settings button, on Home's rows and in a running task's line", () => {
    for (const [name, load] of loads) {
      expect(gatewayState(load.connection), name).toBe("connected");
      const button = draw(() => SettingsButton({ state: load, onPress: () => {} }));
      expect(byId(button, "settings-button")?.props.accessibilityLabel, name).toBe(
        `Settings. Gateway ${GATEWAY_APPEARANCE.connected.label.toLowerCase()}.`,
      );
      const rows = homeModel(
        { ...load, tasksByBot: load.discovery.status === "ready" ? { otto: [TASK] } : {} },
        {},
        0,
      ).rows;
      expect(rows.map((row) => `${row.preview} ${row.spoken}`).join(" "), name).not.toMatch(
        OFFLINE,
      );
      for (const [taskName, task] of tasks) {
        if (!task) continue;
        const run = newRun("run-1", { state: "running", origin: "local", bound: true }, 1);
        const screen = draw(chat(withTask(load, { ...task, runs: [run] })));
        const line = strings(byId(screen, "running-text")).join(" ");
        expect(line, `${name}, ${taskName}`).not.toBe("");
        expect(line, `${name}, ${taskName}`).not.toMatch(OFFLINE);
        expect(strings(screen).join(" "), `${name}, ${taskName}`).not.toMatch(OFFLINE);
      }
    }
  });
});

describe("#652: Try again on iPhone, in one place at a time", () => {
  /** A Button as drawn: its words, and whether it says it is busy. */
  const button = (element: Element | undefined) => ({
    words: strings(element).join(""),
    label: element?.props.accessibilityLabel,
    busy: (element?.props.accessibilityState as { busy?: boolean } | undefined)?.busy ?? false,
  });

  it("in the note, says it is retrying, to the eye and to VoiceOver, until the task settles, and a second press sends nothing", () => {
    const failed = unsubscribed();
    press(byId(draw(chat(withTask(connected(), failed))), "refresh-try-again"));
    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: "reloadSession",
      key: KEY,
      failed: LIVE_UPDATES_NOT_STARTED,
    });
    expect(announce).toHaveBeenCalledExactlyOnceWith(CONVERSATION_WORDS.retrying);
    expect(CONVERSATION_WORDS.retrying).toBe("Retrying…");
    // Before core's next snapshot, and while it reads again, the words stay and it says it tries.
    for (const shown of [failed, unsubscribed({ status: "loading", error: null })]) {
      const screen = draw(chat(withTask(connected(), shown)));
      const note = byId(screen, "refresh-note");
      expect(strings(note)).toContain(LIVE_UPDATES_NOT_STARTED);
      expect(button(byId(note, "refresh-try-again"))).toEqual({
        words: "Retrying…",
        label: "Retrying…",
        busy: true,
      });
      press(byId(note, "refresh-try-again"));
    }
    expect(send).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledTimes(1);
    // It failed again: Try again is back, and asks again.
    const again = byId(draw(chat(withTask(connected(), unsubscribed()))), "refresh-try-again");
    expect(button(again)).toEqual({ words: "Try again", label: "Try again", busy: false });
    press(again);
    expect(send).toHaveBeenCalledTimes(2);
    // It worked: the words go.
    expect(byId(draw(chat(withTask(connected(), transcript()))), "refresh-note")).toBeUndefined();
  });

  it("stops saying it retries when the connection goes or another task is open, and says nothing of it offline", () => {
    const failed = unsubscribed();
    const retryOf =
      (key: string, shown: Transcript, connected = true) =>
      () =>
        Strip.useTaskRetry(key, shown, connected);
    const draw1 = (make: () => Retry) => {
      state.next = 0;
      return make();
    };
    draw1(retryOf(KEY, failed)).retry();
    expect(draw1(retryOf(KEY, failed)).pending).toBe(true);
    // The gateway goes before core has read the task again: the strip says that instead.
    expect(draw1(retryOf(KEY, failed, false)).pending).toBe(false);
    // Back, with the task as it was, nothing is being retried until it's asked again.
    expect(draw1(retryOf(KEY, failed)).pending).toBe(false);
    draw1(retryOf(KEY, failed)).retry();
    expect(send).toHaveBeenCalledTimes(2);
    // Another task opened in its place, and this one again: not retrying either.
    expect(draw1(retryOf("agent:marlow:other", unsubscribed())).pending).toBe(false);
    expect(draw1(retryOf(KEY, failed)).pending).toBe(false);
    // Asked while offline, core takes it for the next connection; nothing says it retries now.
    announce.mockClear();
    draw1(retryOf(KEY, failed, false)).retry();
    expect(send).toHaveBeenCalledTimes(3);
    expect(announce).not.toHaveBeenCalled();
    expect(draw1(retryOf(KEY, failed, false)).pending).toBe(false);
  });

  it("with nothing loaded, keeps the empty state's words while it retries rather than a blank skeleton", () => {
    const failed = unsubscribed({ items: [] });
    press(byId(draw(chat(withTask(connected(), failed))), "chat-try-again"));
    const retrying = draw(
      chat(withTask(connected(), unsubscribed({ items: [], status: "loading", error: null }))),
    );
    expect(byId(retrying, "chat-loading")).toBeUndefined();
    expect(strings(byId(retrying, "chat-empty"))).toEqual([
      CONVERSATION_WORDS.liveNotStarted,
      LIVE_UPDATES_NOT_STARTED,
      CONVERSATION_WORDS.retrying,
    ]);
    expect(button(byId(retrying, "chat-try-again")).busy).toBe(true);
    // Settled with nothing in it: the task's own empty state.
    const settled = draw(chat(withTask(connected(), transcript({ items: [] }))));
    expect(strings(byId(settled, "chat-empty"))[0]).toBe(CONVERSATION_WORDS.emptyTitle);
  });

  it("after a drop, leaves Try again to the strip, which shares the chat's retry and says it is retrying", () => {
    state.phase = "dropped";
    const failed = unsubscribed({ items: [] });
    const screen = draw(chat(withTask(connected(), failed)));
    // The empty chat still says why it is empty, without a second Try again.
    expect(strings(byId(screen, "chat-empty"))).toEqual([
      CONVERSATION_WORDS.liveNotStarted,
      LIVE_UPDATES_NOT_STARTED,
    ]);
    expect(byId(screen, "chat-try-again")).toBeUndefined();
    // With messages, no note either.
    expect(byId(draw(chat(withTask(connected(), unsubscribed()))), "refresh-note")).toBeUndefined();
    // The strip, given the chat's Try again, offers it.
    const strip = all(screen, (e) => e.type === "StatusStrip")[0];
    expect(strip?.props.retry).toMatchObject({ pending: false, retry: expect.any(Function) });
    expect(failureInChat(withTask(connected(), failed), "dropped")).toBe(false);
    state.slots.length = 0;
    draw(stripWithRetry(reconnecting()));
    const offered = draw(stripWithRetry(withTask(connected(), failed)));
    expect(strings(stripRow(offered))).toEqual([
      "Couldn't sync this task",
      ` · ${LIVE_UPDATES_NOT_STARTED}`,
      "Try again",
    ]);
    press(byId(offered, "status-strip-action"));
    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: "reloadSession",
      key: KEY,
      failed: LIVE_UPDATES_NOT_STARTED,
    });
    expect(announce).toHaveBeenCalledWith(CONVERSATION_WORDS.retrying);
    // While core reads again, the strip keeps its words and says it tries; a press sends nothing.
    const loading = unsubscribed({ items: [], status: "loading", error: null });
    const trying = draw(stripWithRetry(withTask(connected(), loading)));
    expect(strings(stripRow(trying))).toEqual([
      "Couldn't sync this task",
      ` · ${LIVE_UPDATES_NOT_STARTED}`,
      "Retrying…",
    ]);
    const action = byId(trying, "status-strip-action")!;
    expect(action.props.accessibilityLabel).toBe("Retrying…");
    expect(action.props.accessibilityState).toEqual({ busy: true });
    press(action);
    expect(send).toHaveBeenCalledTimes(1);
    const loadedEmpty = withTask(connected(), transcript({ items: [] }));
    expect(draw(stripWithRetry(loadedEmpty))).toBeNull();
    expect(draw(stripWithRetry(loadedEmpty))).toBeNull();
  });
});

describe("F-665: the reader's place on iPhone when the note comes or goes", () => {
  const VIEW = 500;
  const ROW = 100;
  const NOTE = 96;
  const BODY_TOP = 130;
  /** Six messages half an hour apart: a stamp before each, twelve rows. */
  const MESSAGES: TranscriptItem[] = Array.from({ length: 6 }, (_, i) => ({
    id: `u${i}`,
    role: "user" as const,
    timestamp: 1_800_000_000_000 + i * 30 * 60_000,
    blocks: [{ kind: "text" as const, text: `Message ${i}` }],
    model: null,
  }));
  type Layout = {
    nativeEvent: { layout: { x: number; y: number; width: number; height: number } };
  };
  const layout = (y: number, height: number, width = 390): Layout => ({
    nativeEvent: { layout: { x: 0, y, width, height } },
  });
  type Handler<T> = (event: T) => void;

  /** The chat on screen, laid out as the native views would lay it out after each draw. */
  function onScreen() {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      frames.push(callback),
    );
    const scrollTo = vi.fn<(to: { y: number; animated: boolean }) => void>();
    const scrollToEnd = vi.fn<(to: { animated: boolean }) => void>();
    let height = 0;
    let offset = 0;
    const setVisibleContentAnchorOffset = (change: (value: number) => number) => {
      offset = change(offset);
    };
    let first = true;
    let screen: Element;
    const scroller = () => byId(screen, "transcript")!;
    /** Draw `shown`; then the rows report where they are, the content its size, and a frame runs. */
    const show = (
      shown: ClawtrateState,
      before?: () => void,
      width = 390,
      measureSavedRow = true,
    ) => {
      screen = draw(chat(shown));
      const view = scroller();
      (view.props.ref as (node: unknown) => void)({
        scrollTo,
        scrollToEnd,
        setVisibleContentAnchorOffset,
      });
      const [header, ...items] = Children.toArray(view.props.children).filter(
        isValidElement<Props>,
      );
      const [line] = Children.toArray(header!.props.children).filter(isValidElement<Props>);
      const note = byId(header, "refresh-note") !== undefined;
      const rows = items.flatMap((item) =>
        Children.toArray(item.props.children).filter(isValidElement<Props>),
      );
      expect(rows).toHaveLength(12);
      const top = BODY_TOP + (note ? NOTE + 4 : 0);
      height = top + rows.length * ROW + 24;
      if (first) {
        (view.props.onLayout as Handler<Layout>)(layout(0, VIEW));
        (line!.props.onLayout as Handler<Layout>)(layout(98, 24));
        first = false;
      }
      before?.();
      (header!.props.onLayout as Handler<Layout>)(layout(0, note ? NOTE + 8 : 8));
      rows.forEach((row, i) => {
        if (!measureSavedRow && i === 5) return;
        (row.props.onLayout as Handler<Layout>)(
          layout(top + i * ROW, width === 390 ? ROW - 8 : (ROW - 8) / 2, width - 32),
        );
      });
      (view.props.onContentSizeChange as (width: number, height: number) => void)(width, height);
      for (const frame of frames.splice(0)) frame(0);
    };
    /** The reader scrolls to `y`. */
    const scroll = (y: number) =>
      (view().props.onScroll as Handler<unknown>)({
        nativeEvent: {
          contentOffset: { y },
          contentSize: { height },
          layoutMeasurement: { height: VIEW },
        },
      });
    const view = scroller;
    return {
      show,
      scroll,
      transcript: scroller,
      scrollTo,
      scrollToEnd,
      resize: (width: number) => (view().props.onLayout as Handler<Layout>)(layout(0, VIEW, width)),
      frame: () => frames.splice(0).forEach((frame) => frame(0)),
      offset: () => offset,
      strip: (height: number) => {
        (byId(screen, "chat-notice")!.props.onLayout as Handler<Layout>)(layout(0, height));
        (view().props.onLayout as Handler<Layout>)(layout(0, VIEW - height));
      },
      drag: () => (view().props.onScrollBeginDrag as () => void)(),
    };
  }

  const failed = withTask(connected(), unsubscribed({ items: MESSAGES }));
  const loaded = withTask(connected(), transcript({ items: MESSAGES }));

  it.each([false, true])(
    "F-555: waits for the list's second layout and yields to a drag (drag=%s)",
    (drag) => {
      const chatShown = onScreen();
      chatShown.show(loaded);
      chatShown.scroll(BODY_TOP + 5 * ROW + 46);
      chatShown.show(loaded, undefined, 600);
      expect(chatShown.scrollTo).not.toHaveBeenCalled();
      chatShown.resize(600);
      if (drag) chatShown.drag();
      chatShown.frame();
      if (drag) expect(chatShown.scrollTo).not.toHaveBeenCalled();
      else
        expect(chatShown.scrollTo).toHaveBeenCalledExactlyOnceWith({
          y: BODY_TOP + 5 * ROW + 23,
          animated: false,
        });
    },
  );

  it("keeps a message in place as the connection strip appears and clears", () => {
    const chatShown = onScreen();
    chatShown.show(loaded);
    chatShown.drag();
    chatShown.scroll(700);
    chatShown.scrollTo.mockClear();
    chatShown.scrollToEnd.mockClear();
    chatShown.show(withTask(reconnecting(), transcript({ items: MESSAGES })));
    chatShown.strip(STRIP_HEIGHT);
    expect(chatShown.offset()).toBe(STRIP_HEIGHT);
    chatShown.show(loaded);
    chatShown.strip(0);
    expect(chatShown.offset()).toBe(0);
    expect(chatShown.scrollToEnd).not.toHaveBeenCalled();
  });

  it("#3273: keeps the original reading place when a resize scroll arrives before row layout", () => {
    const chatShown = onScreen();
    chatShown.show(loaded);
    chatShown.scroll(BODY_TOP + 5 * ROW + 46);
    (chatShown.transcript().props.onLayout as Handler<Layout>)(layout(0, VIEW, 600));
    chatShown.scroll(BODY_TOP + 2 * ROW);
    chatShown.show(loaded, undefined, 600);
    chatShown.frame();
    expect(chatShown.scrollTo).toHaveBeenLastCalledWith({
      y: BODY_TOP + 5 * ROW + 23,
      animated: false,
    });
  });

  it("#3273: a late content layout at the previous width cannot finish the next resize", () => {
    const chatShown = onScreen();
    chatShown.show(loaded);
    chatShown.scroll(BODY_TOP + 5 * ROW + 46);
    chatShown.resize(600);
    chatShown.resize(720);
    chatShown.show(loaded, undefined, 600);
    chatShown.frame();
    chatShown.frame();
    expect(chatShown.scrollTo).not.toHaveBeenCalled();
    chatShown.scroll(BODY_TOP + 2 * ROW);
    chatShown.show(loaded, undefined, 720);
    chatShown.frame();
    expect(chatShown.scrollTo).toHaveBeenCalledExactlyOnceWith({
      y: BODY_TOP + 5 * ROW + 23,
      animated: false,
    });
  });

  it("#3273: keeps the original place when content lays out several frames before the viewport", () => {
    const chatShown = onScreen();
    chatShown.show(loaded);
    chatShown.scroll(BODY_TOP + 5 * ROW + 46);
    chatShown.show(loaded, undefined, 600);
    chatShown.frame();
    chatShown.scroll(BODY_TOP + 2 * ROW);
    chatShown.frame();
    expect(chatShown.scrollTo).not.toHaveBeenCalled();
    chatShown.resize(600);
    chatShown.frame();
    expect(chatShown.scrollTo).toHaveBeenCalledExactlyOnceWith({
      y: BODY_TOP + 5 * ROW + 23,
      animated: false,
    });
  });

  it("#3273: recovers when the saved row leaves the render window during a resize", () => {
    const chatShown = onScreen();
    chatShown.show(loaded);
    chatShown.scroll(BODY_TOP + 5 * ROW + 46);
    chatShown.resize(600);
    chatShown.show(loaded, undefined, 600, false);
    expect(chatShown.scrollTo).not.toHaveBeenCalled();
    chatShown.frame();
    expect(chatShown.scrollTo).toHaveBeenCalledExactlyOnceWith({
      y: BODY_TOP + 5 * ROW + 46,
      animated: false,
    });
    chatShown.scroll(BODY_TOP + 12 * ROW + 24 - VIEW);
    chatShown.show(loaded, undefined, 600, false);
    expect(chatShown.transcript().props.keyboardLiftBehavior).toBe("always");
  });

  it.each([false, true])(
    "#3273: corrects the fallback when the folded row measures unless the reader dragged (drag=%s)",
    (drag) => {
      const chatShown = onScreen();
      chatShown.show(loaded);
      chatShown.scroll(BODY_TOP + 5 * ROW + 46);
      chatShown.resize(600);
      chatShown.show(loaded, undefined, 600, false);
      chatShown.frame();
      chatShown.scroll(BODY_TOP + 5 * ROW + 46);
      chatShown.scrollTo.mockClear();
      if (drag) chatShown.drag();
      chatShown.show(loaded, undefined, 600);
      chatShown.show(loaded, undefined, 600);
      if (drag) expect(chatShown.scrollTo).not.toHaveBeenCalled();
      else
        expect(chatShown.scrollTo).toHaveBeenCalledExactlyOnceWith({
          y: BODY_TOP + 5 * ROW + 23,
          animated: false,
        });
    },
  );

  it("keeps the message being read where it was when the note goes after a retry", () => {
    const chatShown = onScreen();
    chatShown.show(failed);
    chatShown.drag();
    chatShown.scroll(700);
    chatShown.scrollTo.mockClear();
    chatShown.show(loaded);
    expect(chatShown.offset()).toBe(-NOTE);
    expect(chatShown.transcript().props.maintainVisibleContentPosition).toBe(true);
    expect(chatShown.scrollTo).not.toHaveBeenCalled();
    expect(chatShown.scrollToEnd).not.toHaveBeenCalled();
  });

  it("keeps it when the note comes", () => {
    const chatShown = onScreen();
    chatShown.show(loaded);
    chatShown.drag();
    chatShown.scroll(600);
    chatShown.scrollTo.mockClear();
    chatShown.show(failed);
    expect(chatShown.offset()).toBe(NOTE);
    expect(byId(chatShown.transcript(), "refresh-note")).toBeDefined();
    expect(chatShown.transcript().props.maintainVisibleContentPosition).toBe(true);
    expect(chatShown.scrollTo).not.toHaveBeenCalled();
  });

  it("keeps a reader who follows the end at the end", () => {
    const chatShown = onScreen();
    chatShown.show(failed);
    chatShown.scroll(BODY_TOP + NOTE + 4 + 12 * ROW + 24 - VIEW);
    chatShown.scrollTo.mockClear();
    chatShown.show(loaded);
    expect(chatShown.offset()).toBe(0);
    expect(chatShown.transcript().props.maintainScrollAtEnd).toBe(true);
    expect(chatShown.scrollTo).not.toHaveBeenCalled();
  });

  it("leaves a reader who scrolls meanwhile where they scroll to", () => {
    const chatShown = onScreen();
    chatShown.show(failed);
    chatShown.scroll(700);
    chatShown.scrollTo.mockClear();
    // The reader's finger comes down as the note goes, before the rows have moved.
    chatShown.show(loaded, chatShown.drag);
    expect(chatShown.scrollTo).not.toHaveBeenCalled();
  });
});

describe("#652: the iPhone strip for VoiceOver and at large text sizes", () => {
  /** The strip after a drop, its task's live updates not started. */
  const afterDrop = () => {
    draw(strip(reconnecting(), KEY));
    return draw(strip(withTask(discoveryFailed(DISCOVERY_NOT_READY), unsubscribed()), KEY));
  };

  it("is read once: its whole words, then the chevron with its state, then the action", () => {
    const row = stripRow(draw(strip(discoveryFailed(DISCOVERY_NOT_READY))));
    // The strip itself is not a stop of its own.
    expect(row.props.accessible).toBeUndefined();
    expect(row.props.accessibilityLabel).toBeUndefined();
    const found = stops(row);
    expect(found.map(said)).toEqual([
      `Couldn't load bots and tasks · ${DISCOVERY_NOT_READY}`,
      STRIP_DETAIL_LABEL,
      "Retry now",
    ]);
    expect(found[0]?.props.testID).toBe("status-strip-text");
    expect(found[1]?.props.accessibilityState).toEqual({ expanded: false });
    expect(found[2]?.props.accessibilityRole).toBe("button");
  });

  it("at the usual size is one 34-point line whose explanation gives way before the state", () => {
    const row = stripRow(afterDrop());
    const style = flat(row.props.style);
    expect(style).toMatchObject({ flexDirection: "row", minHeight: STRIP_HEIGHT });
    const [stateText, reason] = all(byId(row, "status-strip-text"), (e) => e.type === "Text");
    // The state is never cut: on a narrow column it takes a second line instead.
    expect(stateText?.props.numberOfLines).toBeUndefined();
    // The explanation is laid out with room for a second line only to learn it doesn't fit.
    expect(reason?.props.numberOfLines).toBe(2);
    expect(flat(reason?.props.style).flexShrink as number).toBeGreaterThan(
      flat(stateText?.props.style).flexShrink as number,
    );
  });

  it("#1985: at the usual size an explanation that doesn't fit whole is left out, never cut mid-phrase, and VoiceOver still hears it", () => {
    const texts = () =>
      all(
        byId(stripRow(draw(strip(reconnecting()))), "status-strip-text"),
        (e) => e.type === "Text",
      );
    const laidOut = (...lines: string[]) =>
      (texts()[1]!.props.onTextLayout as (event: unknown) => void)({
        nativeEvent: { lines: lines.map((text) => ({ text, width: 120, height: 18 })) },
      });
    laidOut(" · showing saved messages");
    expect(texts().map((text) => strings(text).join(""))).toEqual([
      "Reconnecting…",
      " · showing saved messages",
    ]);
    laidOut(" · showing saved ", "messages");
    expect(texts().map((text) => strings(text).join(""))).toEqual(["Reconnecting…"]);
    const words = byId(stripRow(draw(strip(reconnecting()))), "status-strip-text")!;
    expect(words.props.accessibilityLabel).toBe("Reconnecting… · showing saved messages");
    // A wider window gives it room again.
    WINDOW.width = 840;
    expect(texts()).toHaveLength(2);
  });

  it("#1985: the explanation is unseen until its lines are known, then seen when it fits, and VoiceOver hears it throughout", () => {
    const words = () => byId(stripRow(draw(strip(reconnecting()))), "status-strip-text")!;
    const explanation = () => all(words(), (e) => e.type === "Text")[1]!;
    const laidOut = (...lines: string[]) =>
      (explanation().props.onTextLayout as (event: unknown) => void)({
        nativeEvent: { lines: lines.map((text) => ({ text, width: 120, height: 19 })) },
      });
    const unseen = flat(explanation().props.style);
    expect(unseen.opacity).toBe(0);
    // No taller than one line meanwhile, so the 34-point strip keeps its height.
    expect(-2 * (unseen.marginVertical as number)).toBe(unseen.lineHeight);
    expect(words().props.accessibilityLabel).toBe("Reconnecting… · showing saved messages");
    laidOut(" · showing saved messages");
    const seen = flat(explanation().props.style);
    expect(seen.opacity).toBeUndefined();
    expect(seen.marginVertical).toBeUndefined();
    // A new width lays it out again, unseen until that layout's lines are known.
    WINDOW.width = 320;
    expect(flat(explanation().props.style).opacity).toBe(0);
    expect(words().props.accessibilityLabel).toBe("Reconnecting… · showing saved messages");
  });

  it("#1985: Can't reach… puts an error that doesn't fit whole behind Details, which opens it under the strip, and offers none for one that fits", () => {
    const refused = "connect ECONNREFUSED: the gateway refused the connection";
    const unreachable = {
      ...connected(),
      connection: {
        ...connected().connection,
        status: "error" as const,
        error: { code: "UNREACHABLE", message: refused, hint: null },
      },
    };
    const shown = () => draw(strip(unreachable));
    const explanation = (drawnStrip: Element) =>
      all(byId(stripRow(drawnStrip), "status-strip-text"), (e) => e.type === "Text")[1];
    const laidOut = (...lines: string[]) =>
      (explanation(shown())!.props.onTextLayout as (event: unknown) => void)({
        nativeEvent: { lines: lines.map((text) => ({ text, width: 120, height: 19 })) },
      });
    // Before its lines are known, and once they fit whole, the error is the strip's own.
    expect(byId(shown(), "status-strip-detail-toggle")).toBeUndefined();
    laidOut(` · ${refused}`);
    expect(strings(explanation(shown()))).toEqual([` · ${refused}`]);
    expect(byId(shown(), "status-strip-detail-toggle")).toBeUndefined();
    // A narrower window needs a second line for it: left out of the strip, and behind Details.
    WINDOW.width = 320;
    laidOut(" · connect ECONNREFUSED: the gateway", "refused the connection");
    const cut = shown();
    expect(explanation(cut)).toBeUndefined();
    const found = stops(stripRow(cut));
    expect(said(found[0]!)).toMatch(new RegExp(`^Can't reach .+ · ${refused}$`));
    expect(found.slice(1).map(said)).toEqual(["Details", "Retry now"]);
    expect(found[1]?.props.accessibilityState).toEqual({ expanded: false });
    press(found[1]);
    const open = shown();
    const panel = byId(open, "status-strip-detail");
    expect(panel?.props.accessibilityLabel).toBe("Details");
    expect(strings(panel)).toEqual([refused]);
    // Outside the strip's own words, as the gateway's message is.
    expect(strings(stripRow(open)).join(" ")).not.toContain(refused);
  });

  it("at the larger sizes gives the explanation and the buttons lines of their own, nothing cut", () => {
    WINDOW.fontScale = 2;
    const row = stripRow(afterDrop());
    expect(flat(row.props.style).flexDirection).toBeUndefined();
    const words = byId(row, "status-strip-text")!;
    const texts = all(words, (e) => e.type === "Text");
    expect(texts.map((text) => strings(text).join(""))).toEqual([
      "Couldn't load bots",
      DISCOVERY_NOT_READY,
    ]);
    for (const text of texts) expect(text.props.numberOfLines).toBeUndefined();
    // The chevron and the action are on their own line, after the words.
    const [, buttons] = Children.toArray(row.props.children)
      .filter(isValidElement<Props>)
      .filter((child) => child.props.pointerEvents !== "none");
    expect(buttons).not.toBe(words);
    expect(stops(buttons).map(said)).toEqual([STRIP_DETAIL_LABEL, "Retry now"]);
    // The action grows with its words.
    const action = byId(buttons, "status-strip-action")!;
    expect(typeof action.props.style).toBe("function");
    const actionStyle = action.props.style as (state: { pressed: boolean }) => unknown;
    const resting = flat(actionStyle({ pressed: false }));
    expect(resting).toMatchObject({ minHeight: STRIP_BUTTON_HEIGHT });
    expect(resting.height).toBeUndefined();
    expect(flat(actionStyle({ pressed: true })).backgroundColor).not.toBe(resting.backgroundColor);
  });

  it("at the larger sizes keeps the dot beside the first line and grows the chevron with the text, as tall as the action", () => {
    const parts = (fontScale: number) => {
      WINDOW.fontScale = fontScale;
      const row = stripRow(afterDrop());
      const [stateLine] = Children.toArray(byId(row, "status-strip-text")!.props.children).filter(
        isValidElement<Props>,
      );
      const [dot, text] = Children.toArray(stateLine!.props.children).filter(isValidElement<Props>);
      const toggle = byId(row, "status-strip-detail-toggle")!;
      return {
        line: flat(stateLine!.props.style),
        dot: flat(dot!.props.style),
        text: flat(text!.props.style).lineHeight as number,
        toggle: restStyle(toggle),
        chevron: all(toggle, (e) => e.type === "ChevronIcon")[0]!.props.size,
      };
    };
    const usual = parts(1);
    expect(usual.line.alignItems).toBe("center");
    expect(usual.dot).toEqual({});
    expect(usual.toggle).toMatchObject(DETAIL_TOGGLE);
    expect(usual.chevron).toBe(14);
    for (const fontScale of [1.41, 2, 3.12]) {
      const { line, dot, text, toggle, chevron } = parts(fontScale);
      // Centred on a box as tall as the first line, however many lines the state takes.
      expect(line.alignItems).toBe("flex-start");
      expect(dot).toMatchObject({ height: text * fontScale, justifyContent: "center" });
      expect(toggle.height).toBeCloseTo(Math.max(STRIP_BUTTON_HEIGHT, text * fontScale));
      expect(toggle.width! / toggle.height!).toBeCloseTo(
        DETAIL_TOGGLE.width / DETAIL_TOGGLE.height,
      );
      // The icon grows with the text itself (`icons.tsx`), and stays inside its button.
      expect(chevron).toBe(14);
      expect(14 * Math.min(fontScale, 2)).toBeLessThan(toggle.height!);
    }
  });
});
