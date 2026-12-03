// The status line on iPhone while a bot works (#55): rendered, the real chat over the real core
// client and bridge session, against the in-memory gateway core's own tests use, as in
// long-chat.test.ts; and the line alone, with the app's state, Reduce Motion and the native
// driver's loops in the test's hands. The avatar is a host element that keeps its props. Every
// name and text is invented.

import {
  AttachmentStore,
  activeRun,
  createBridgeSession,
  emptyActivity,
  newRun,
  type BridgeCommand,
  type Bot,
  type Run,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentEvent,
  grantingGateway,
  KEY,
  openTask,
} from "../../../packages/core/test/client-harness.ts";
import { deferred, memoryStorage, sleep, until } from "../../../packages/core/test/fake-gateway.ts";
import { statusLineFor } from "../../../packages/ui/src/live.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { StatusLine, useRunAnnouncement } from "../src/components/StatusLine.tsx";
import { StateMark } from "../src/components/StateMark.tsx";
import { useInFront } from "../src/components/motion.ts";
import { PROTECTED_BAND } from "../src/components/Top.tsx";
import { createDrafts } from "../src/drafts.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { scrollToShow } from "../src/presentation/status-line.ts";
import { summarize } from "../src/presentation/summary.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { S, ThemeContext, themeFor } from "../src/theme/index.ts";
import { LIGHT } from "../src/theme/tokens.ts";
import { runningWords, type Link, type RunningLine } from "../src/transcript.ts";

const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  /** The app's state as iOS reports it, and who listens for its changes. */
  app: "active",
  appListeners: new Set<(state: string) => void>(),
  /** Reduce Motion, who listens for its changes, and an answer to a read of it held back. */
  reduce: false,
  reduceListeners: new Set<(on: boolean) => void>(),
  reduceRead: null as Promise<boolean> | null,
  /** The views drawn, by the handle iOS gives each, and where VoiceOver was sent. */
  views: new Map<number, { props: Record<string, unknown> }>(),
  focused: [] as number[],
  /** The native driver's loops running now. */
  loops: 0,
  scrolledTo: [] as Array<{ y: number; animated: boolean }>,
  /** How many times the chat scrolled to its end. */
  toEnd: 0,
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  return {
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Modal: "Modal",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    KeyboardAvoidingView: "KeyboardAvoidingView",
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => native.window,
    ActionSheetIOS: { showActionSheetWithOptions: () => {}, dismissActionSheet: () => {} },
    AppState: {
      get currentState() {
        return native.app;
      },
      addEventListener: (_: string, listener: (state: string) => void) => {
        native.appListeners.add(listener);
        return { remove: () => native.appListeners.delete(listener) };
      },
    },
    AccessibilityInfo: {
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
      sendAccessibilityEvent: () => {},
      addEventListener: (_: string, listener: (on: boolean) => void) => {
        native.reduceListeners.add(listener);
        return { remove: () => native.reduceListeners.delete(listener) };
      },
      isReduceMotionEnabled: async () => native.reduceRead ?? native.reduce,
      setAccessibilityFocus: (node: number) => native.focused.push(node),
    },
    findNodeHandle: (view: { handle?: number } | null) => view?.handle ?? null,
    Animated: {
      Value: class {
        value: number;
        constructor(value: number) {
          this.value = value;
        }
        setValue(value: number) {
          this.value = value;
        }
      },
      View: "Animated.View",
      add: () => ({}),
      multiply: () => ({}),
      timing: () => ({}),
      loop: () => ({
        start: () => (native.loops += 1),
        stop: () => (native.loops -= 1),
      }),
    },
    Easing: { linear: (t: number) => t },
  };
});
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
// The gateway's read mark has tests of its own (access.test.ts).
vi.mock("../src/gateway-read.ts", async (load) => ({
  ...(await load<typeof GatewayReadModule>()),
  useGatewayRead: () => {},
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.app = "active";
  native.appListeners.clear();
  native.reduce = false;
  native.reduceListeners.clear();
  native.reduceRead = null;
  native.views.clear();
  native.focused = [];
  native.loops = 0;
  native.scrolledTo = [];
  native.toEnd = 0;
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
afterEach(() => vi.unstubAllGlobals());

const AT = 1_800_000_000_000;
const RUN = "run-live";
const BOT: Bot = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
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
const user = (id: string, seq: number, content: string) => ({
  role: "user",
  content,
  timestamp: AT + seq * 1000,
  __openclaw: { id, seq },
});
const assistant = (id: string, seq: number, content: unknown[]) => ({
  role: "assistant",
  content,
  timestamp: AT + seq * 1000,
  __openclaw: { id, seq, runId: "run-0" },
});
/** Your question, and the bot's turn so far: two commands, the second one's row not yet there. */
const HISTORY = [
  user("u1", 1, "Is the disk full?"),
  assistant("a1", 2, [
    { type: "toolCall", id: "c1", name: "exec", arguments: { command: "du -sh /srv" } },
  ]),
];

const createNodeMock = (element: ReactElement) => {
  if (element.type === "View" || element.type === "Pressable") {
    const handle = native.views.size + 1;
    native.views.set(handle, element as { props: Record<string, unknown> });
    return { handle };
  }
  return element.type === "ScrollView"
    ? {
        scrollTo: (to: { y: number; animated: boolean }) => native.scrolledTo.push(to),
        scrollToEnd: () => (native.toEnd += 1),
      }
    : null;
};

const isHost = (node: ReactTestInstance) => typeof node.type === "string";
const all = (renderer: ReactTestRenderer, id: string) =>
  renderer.root.findAll((node) => isHost(node) && node.props.testID === id);
const one = (renderer: ReactTestRenderer, id: string) => {
  const found = all(renderer, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
/** The avatar the line draws, with the props it was given. */
const avatarOf = (renderer: ReactTestRenderer) =>
  one(renderer, "running").findByType("Avatar" as never);
const layout = (y: number, height: number, width = 390) => ({
  nativeEvent: { layout: { x: 0, y, width, height } },
});
/** The nearest host element above `node` that reports its layout. */
function laidOutAbove(node: ReactTestInstance): ReactTestInstance {
  let at = node.parent;
  while (at && !(isHost(at) && typeof at.props.onLayout === "function")) at = at.parent;
  if (!at) throw new Error("nothing above reports its layout");
  return at;
}

/** The chat open on a task with this history and bot, its gateway's run started as `start` says. */
async function opened(history: unknown[] = HISTORY, start = true, bot: Bot = BOT) {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = () => ({ messages: history, hasMore: false });
  const { client } = await openTask({ gateway });
  const secrets = createSecrets();
  const session = createBridgeSession(client);
  const runtime = {
    client,
    send: (command: BridgeCommand) => session.apply(command),
    redact: secrets.redact,
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
  } as unknown as Runtime;
  function Live() {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Chat, {
      state,
      bot,
      task: TASK,
      now: AT + 600_000,
      onBack: () => {},
      onRead: () => {},
    });
  }
  /** Another chat on the same task, opened now. */
  const draw = async () => {
    let drawn!: ReactTestRenderer;
    await act(async () => {
      drawn = create(
        createElement(
          RuntimeContext.Provider,
          { value: runtime },
          createElement(ThemeContext.Provider, { value: themeFor("light") }, createElement(Live)),
        ),
        { createNodeMock },
      );
    });
    return drawn;
  };
  const renderer = await draw();
  let seq = 0;
  /** The run says what it did. */
  const emit = (kind: string, data: Record<string, unknown>) =>
    act(async () => {
      gateway.emit("agent", agentEvent(RUN, (seq += 1), kind, data, KEY));
      await sleep(20);
    });
  if (start) await emit("lifecycle", { phase: "start" });
  const transcript = () => client.store.get().transcripts[KEY]!;
  return { client, gateway, renderer, emit, transcript, draw, secrets };
}

/**
 * The chat 600 points tall over 3,000 of content, scrolled to `top`, with the line and each of
 * `rows` (a test id inside the row, and its top) where they say.
 */
async function lay(
  renderer: ReactTestRenderer,
  top: number,
  rows: Record<string, number> = {},
  line = 2_900,
) {
  const scroller = one(renderer, "transcript");
  const lineRow = laidOutAbove(one(renderer, "running"));
  const body = laidOutAbove(lineRow);
  await act(async () => {
    scroller.props.onLayout(layout(0, 600));
    scroller.props.onContentSizeChange(390, 3_000);
    body.props.onLayout(layout(60, 2_940));
    for (const [id, y] of Object.entries(rows))
      laidOutAbove(one(renderer, id)).props.onLayout(layout(y, 60));
    lineRow.props.onLayout(layout(line, 44));
    scroller.props.onScroll({
      nativeEvent: {
        contentOffset: { x: 0, y: top },
        contentSize: { width: 390, height: 3_000 },
        layoutMeasurement: { width: 390, height: 600 },
      },
    });
  });
  await act(() => sleep(5));
}

/** The chat reports a scroll to `y`, 600 points tall over `content`. */
const scrollEvent = (renderer: ReactTestRenderer, y: number, content = 3_000) =>
  act(async () =>
    one(renderer, "transcript").props.onScroll({
      nativeEvent: {
        contentOffset: { x: 0, y },
        contentSize: { width: 390, height: content },
        layoutMeasurement: { width: 390, height: 600 },
      },
    }),
  );
/** A credential this device holds, long enough that a phrase shortens it. */
const CREDENTIAL = "device-token-7f3a9c2e5b8d1f4a6c0e9b7d3a5f8c1e2b4d6f8a0c";

describe("#55: the status line while a bot works", () => {
  it("F-081 F-083 F-085: right after a send, before the gateway answers, the line shows the bot's avatar thinking and the phrase Thinking, with no bot name in front", async () => {
    const { client, gateway, renderer } = await opened([user("u0", 1, "Hello")], false);
    // The gateway takes the message and says nothing yet.
    const answer = deferred<unknown>();
    gateway.handlers["chat.send"] = () => answer.promise;
    expect(all(renderer, "running")).toHaveLength(0);
    await act(async () => one(renderer, "composer-field").props.onChangeText("Is the disk full?"));
    await act(async () => one(renderer, "send").props.onPress({ nativeEvent: {} }));
    expect(gateway.calls("chat.send")).toHaveLength(1);
    expect(textOf(one(renderer, "running-text"))).toBe("Thinking");
    expect(avatarOf(renderer).props).toMatchObject({ bot: BOT, size: 28, state: "thinking" });
    expect(one(renderer, "running").props.accessibilityLabel).toBe("Otto, thinking.");
    client.stop();
  });

  it("F-082 F-086 F-089: an action's running words replace Thinking with the avatar working, as the desktop says them; the line stays while bubbles and cards arrive, and leaves only as the run ends", async () => {
    const { client, renderer, emit, transcript } = await opened();
    const desktop = () => {
      const t = transcript();
      return statusLineFor(activeRun(t)!, t, { connected: true, interactive: true }).phrase;
    };
    expect(textOf(one(renderer, "running-text"))).toBe("Thinking");
    await emit("tool", { phase: "start", name: "exec", toolCallId: "c1", args: {} });
    expect(textOf(one(renderer, "running-text"))).toBe(desktop());
    expect(desktop()).not.toBe("Thinking");
    expect(avatarOf(renderer).props.state).toBe("working");
    await emit("tool", { phase: "result", name: "exec", toolCallId: "c1", result: "91G\t/srv" });
    await emit("assistant", { text: "It is 91% full.", delta: "It is 91% full." });
    // A bubble came, and the card's call ended: the line stays, at the end.
    expect(all(renderer, "running")).toHaveLength(1);
    expect(all(renderer, "turn-bot").length).toBeGreaterThan(0);
    await emit("lifecycle", { phase: "end" });
    await act(async () => until(() => activeRun(transcript()) === undefined));
    expect(all(renderer, "running")).toHaveLength(0);
    client.stop();
  });

  it("F-084: in the chat, the line moves only while it is on screen", async () => {
    const { client, renderer } = await opened();
    // Laid out below the view: still.
    await lay(renderer, 0);
    expect(avatarOf(renderer).props.animate).toBe(false);
    // Scrolled to it: it moves.
    await lay(renderer, 2_400);
    expect(avatarOf(renderer).props.animate).toBe(true);
    // Scrolled away: still again.
    await lay(renderer, 1_000);
    expect(avatarOf(renderer).props.animate).toBe(false);
    client.stop();
  });

  it("F-087: a tap brings the running action's card into view by the smallest scroll without opening it; with no card to bring, the line is not a button", async () => {
    const { client, renderer, emit } = await opened();
    // Thinking: nothing to bring into view.
    expect(one(renderer, "running").props.accessibilityRole).toBeUndefined();
    expect(one(renderer, "running").props.onPress).toBeUndefined();
    await emit("tool", { phase: "start", name: "exec", toolCallId: "c1", args: {} });
    const line = one(renderer, "running");
    expect(line.props.accessibilityRole).toBe("button");
    expect(line.props.accessibilityLabel).toMatch(/^Otto, working: .+\. Show the action\.$/);
    // The card 500 points down the rows, above the view at the end.
    await lay(renderer, 2_400, { "action-card": 500 });
    native.scrolledTo = [];
    await act(async () => one(renderer, "running").props.onPress({ nativeEvent: {} }));
    expect(native.scrolledTo).toEqual([
      { y: 60 + 500 - PROTECTED_BAND - S["space-2"], animated: true },
    ]);
    expect(all(renderer, "action-body")).toHaveLength(0);
    // VoiceOver goes to the card's line, the element it stands on, once the reveal brings it in.
    const focusedOn = () => native.views.get(native.focused.at(-1)!)?.props;
    expect(native.focused).toEqual([]);
    await scrollEvent(renderer, native.scrolledTo[0]!.y);
    expect(native.focused).toHaveLength(1);
    expect(focusedOn()).toMatchObject({
      testID: "action-line",
      accessibilityLabel: one(renderer, "action-line").props.accessibilityLabel,
    });
    // In view already: nothing moves, and VoiceOver goes there at once.
    await lay(renderer, 400, { "action-card": 500 });
    native.scrolledTo = [];
    await act(async () => one(renderer, "running").props.onPress({ nativeEvent: {} }));
    expect(native.scrolledTo).toEqual([]);
    expect(native.focused).toHaveLength(2);
    expect(focusedOn()?.testID).toBe("action-line");
    client.stop();
  });

  it("F-087: a status line tap reveals and focuses the running Messaged card", async () => {
    const args = { agentId: "marlow", message: "Check the schedule." };
    const { client, renderer, emit } = await opened([
      user("u1", 1, "Check with Marlow"),
      assistant("a1", 2, [
        { type: "toolCall", id: "c-message", name: "sessions_send", arguments: args },
      ]),
    ]);
    try {
      await emit("tool", {
        phase: "start",
        name: "sessions_send",
        toolCallId: "c-message",
        args,
      });
      expect(one(renderer, "running").props.accessibilityRole).toBe("button");
      await lay(renderer, 2_400, { "messaged-card": 500 });
      native.scrolledTo = [];
      await act(async () => one(renderer, "running").props.onPress({ nativeEvent: {} }));
      expect(native.scrolledTo).toHaveLength(1);
      await scrollEvent(renderer, native.scrolledTo[0]!.y);
      expect(native.views.get(native.focused.at(-1)!)?.props.testID).toBe("messaged-toggle");
    } finally {
      client.stop();
    }
  });

  it("F-087: focus stays with the action chosen before another action starts during the reveal", async () => {
    const { client, renderer, emit } = await opened([
      ...HISTORY,
      assistant("a2", 3, [
        { type: "toolCall", id: "c2", name: "read", arguments: { path: "notes.txt" } },
      ]),
    ]);
    try {
      await emit("tool", { phase: "start", name: "exec", toolCallId: "c1", args: {} });
      await lay(renderer, 2_400);
      await act(async () =>
        laidOutAbove(all(renderer, "action-card")[0]!).props.onLayout(layout(500, 60)),
      );
      native.scrolledTo = [];
      await act(async () => one(renderer, "running").props.onPress({ nativeEvent: {} }));
      const to = native.scrolledTo[0]!.y;
      await emit("tool", { phase: "result", name: "exec", toolCallId: "c1", result: {} });
      await emit("tool", {
        phase: "start",
        name: "read",
        toolCallId: "c2",
        args: { path: "notes.txt" },
      });
      expect(all(renderer, "action-line")).toHaveLength(2);
      const original = all(renderer, "action-line")[0]!.props.accessibilityLabel;
      expect(original).not.toBe(all(renderer, "action-line")[1]!.props.accessibilityLabel);
      await scrollEvent(renderer, to);
      expect(native.views.get(native.focused.at(-1)!)?.props.accessibilityLabel).toBe(original);
    } finally {
      client.stop();
    }
  });

  it("F-087: what the reveal passes near the end, and what comes in meanwhile, doesn't pull the chat back to the end; once it settles, or the reader drags, the end is followed again", async () => {
    const { client, renderer, emit } = await opened();
    await emit("tool", { phase: "start", name: "exec", toolCallId: "c1", args: {} });
    await lay(renderer, 2_400, { "action-card": 500 });
    await act(async () => one(renderer, "running").props.onPress({ nativeEvent: {} }));
    native.toEnd = 0;
    // On its way up, the scroll still reports a place near the end, and the content grows.
    await scrollEvent(renderer, 2_380);
    await act(async () => one(renderer, "transcript").props.onContentSizeChange(390, 3_100));
    expect(native.toEnd).toBe(0);
    // It settles: back at the end, what comes in is followed again.
    await act(async () => one(renderer, "transcript").props.onMomentumScrollEnd());
    await scrollEvent(renderer, 2_500, 3_100);
    await act(async () => one(renderer, "transcript").props.onContentSizeChange(390, 3_200));
    expect(native.toEnd).toBe(1);
    // A second reveal, which the reader takes over by dragging.
    await lay(renderer, 2_400, { "action-card": 500 });
    await act(async () => one(renderer, "running").props.onPress({ nativeEvent: {} }));
    await act(async () => one(renderer, "transcript").props.onScrollBeginDrag());
    native.toEnd = 0;
    await scrollEvent(renderer, 2_400);
    await act(async () => one(renderer, "transcript").props.onContentSizeChange(390, 3_100));
    expect(native.toEnd).toBe(1);
    client.stop();
  });

  it("scrubs a credential from the phrase before it shortens it, and from the bot's name in the label and what VoiceOver hears", async () => {
    const named = { ...BOT, name: `Otto ${CREDENTIAL}` };
    const { client, renderer, emit, secrets } = await opened(HISTORY, false, named);
    await act(async () => secrets.learn("connection", JSON.stringify({ token: CREDENTIAL })));
    await emit("lifecycle", { phase: "start" });
    const query = `quarterly numbers ${CREDENTIAL} and more words after it`;
    await emit("tool", { phase: "start", name: "web_search", toolCallId: "s1", args: { query } });
    const phrase = textOf(one(renderer, "running-text"));
    expect(phrase).toMatch(/^Searching the web for /);
    const label = one(renderer, "running").props.accessibilityLabel as string;
    // Not even the credential's start, which shortening would leave.
    for (const said of [phrase, label, ...native.announced])
      expect(said).not.toContain(CREDENTIAL.slice(0, 16));
    expect(label.startsWith(`Otto ${REDACTED}, working: Searching the web for `)).toBe(true);
    expect(native.announced).toEqual([`Otto ${REDACTED} is working`]);
    client.stop();
  });

  it("after a reconnect, says what was last seen and holds still until the task has loaded again", async () => {
    const { client, gateway, renderer } = await opened();
    expect(textOf(one(renderer, "running-text"))).toBe("Thinking");
    const reload = deferred<unknown>();
    gateway.handlers["chat.history"] = () => reload.promise;
    await act(async () => {
      gateway.dropAll();
      await until(() => client.store.get().connection.status !== "connected");
      await until(() => client.store.get().connection.status === "connected");
      await sleep(20);
    });
    expect(textOf(one(renderer, "running-text"))).toBe("Catching up. Last seen thinking");
    expect(all(renderer, "running-avatar-lost")).toHaveLength(1);
    await lay(renderer, 2_400);
    expect(avatarOf(renderer).props.animate).toBe(false);
    client.stop();
  });

  it("VoiceOver hears the run's lifecycle once for each change, as the desktop says it, and not for each action", async () => {
    const { client, renderer, emit, draw } = await opened();
    // The run started after the chat opened.
    expect(native.announced).toEqual(["Otto is working"]);
    await emit("tool", { phase: "start", name: "exec", toolCallId: "c1", args: {} });
    await emit("tool", { phase: "result", name: "exec", toolCallId: "c1", result: "91G" });
    await emit("tool", { phase: "start", name: "exec", toolCallId: "c2", args: {} });
    await emit("assistant", { text: "It is full.", delta: "It is full." });
    expect(native.announced).toEqual(["Otto is working"]);
    // The line is one element, by its name.
    expect(one(renderer, "running").props.accessibilityLabel).toMatch(/^Otto, working: /);
    // A chat opened on the run going on shows it, and doesn't say it.
    const other = await draw();
    expect(all(other, "running")).toHaveLength(1);
    expect(native.announced).toEqual(["Otto is working"]);
    await emit("lifecycle", { phase: "end" });
    await act(async () => until(() => native.announced.length > 1));
    await act(() => sleep(20));
    // Said once by each chat open on it.
    expect(native.announced).toEqual(["Otto is working", "Otto finished", "Otto finished"]);
    client.stop();
  });

  it.each([
    { size: "standard", fontScale: 1, lines: 1, query: "winter travel deals in Spain" },
    { size: "accessibility", fontScale: 3.2, lines: undefined, query: "winter travel" },
  ])(
    "F-082: Jump to latest keeps its action and the live phrase at $size text size",
    async ({ fontScale, lines, query }) => {
      native.window = { width: 375, height: 667, fontScale, scale: 2 };
      const { client, renderer, emit } = await opened(HISTORY, false);
      try {
        const scroll = one(renderer, "transcript");
        await act(async () => {
          scroll.props.onLayout(layout(0, 538, 375));
          scroll.props.onContentSizeChange(375, 3000);
          scroll.props.onScrollBeginDrag();
          scroll.props.onScroll({
            nativeEvent: {
              contentOffset: { x: 0, y: 250 },
              contentSize: { width: 375, height: 3000 },
              layoutMeasurement: { width: 375, height: 538 },
            },
          });
        });
        const endCalls = native.toEnd;
        const checkButton = (words: string, name: string) => {
          const button = one(renderer, "jump-to-latest");
          expect(button.props.accessibilityRole).toBe("button");
          expect(button.props.accessibilityLabel).toBe(name);
          expect(textOf(button)).toBe(`${words} ↓`);
          const label = button.findByType("Text" as never);
          expect(label.props.numberOfLines).toBe(lines);
          expect(button.props.style).toMatchObject({ flexShrink: 1, minHeight: 44 });
          return button;
        };
        checkButton("Jump to latest", "Jump to latest");
        await emit("lifecycle", { phase: "start" });
        await emit("tool", {
          phase: "start",
          name: "web_search",
          toolCallId: "search",
          args: { query },
        });
        const phrase = textOf(one(renderer, "running-text"));
        expect(phrase).toBe(`Searching the web for "${query}"`);
        const live = checkButton(phrase, `${phrase}. Jump to latest`);
        const { left, right } = live.parent!.props.style;
        if (fontScale === 1) {
          const { maxWidth, paddingHorizontal, borderWidth } = live.props.style;
          const buttonWidth = Math.min(native.window.width - left - right, maxWidth);
          // Core Text measures this phrase and arrow at 334.7 pt in 14 pt Figtree Medium.
          expect(buttonWidth - 2 * (paddingHorizontal + borderWidth)).toBeGreaterThanOrEqual(335);
        } else {
          expect([left, right]).toEqual([8, 8]);
        }
        expect(native.toEnd).toBe(endCalls);
        expect(native.scrolledTo).toEqual([]);
        await act(async () => live.props.onPress({ nativeEvent: {} }));
        expect(native.toEnd).toBe(endCalls + 1);
      } finally {
        await act(async () => client.stop());
      }
    },
  );
});

describe("the status line, alone", () => {
  const LINE: RunningLine = {
    text: "Thinking",
    name: "Otto",
    tone: "live",
    state: "thinking",
    badge: null,
    shimmer: true,
    callId: null,
  };
  async function drawLine(line: RunningLine, onScreen = true, onShow: (() => void) | null = null) {
    const tree = (shown: RunningLine, seen: boolean) =>
      createElement(
        ThemeContext.Provider,
        { value: themeFor("light") },
        createElement(StatusLine, { line: shown, bot: BOT, onScreen: seen, onShow }),
      );
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(tree(line, onScreen));
    });
    // The phrase reports its size.
    const phrase = laidOutAbove(one(renderer, "running-text"));
    await act(async () => phrase.props.onLayout(layout(0, 21, 240)));
    await act(() => sleep(5));
    return {
      renderer,
      redraw: (shown: RunningLine, seen = onScreen) =>
        act(async () => renderer.update(tree(shown, seen))),
    };
  }
  /** The light crosses the phrase, and the creature moves. */
  const moving = (renderer: ReactTestRenderer) => ({
    light: all(renderer, "running-light").length === 1 && native.loops === 1,
    creature: avatarOf(renderer).props.animate as boolean,
  });

  it("F-084 F-291: the light crosses the phrase and the creature moves only on screen, with the app in front and Reduce Motion off", async () => {
    const { renderer, redraw } = await drawLine(LINE);
    expect(moving(renderer)).toEqual({ light: true, creature: true });
    // The app goes behind another: both stop.
    await act(async () => {
      native.app = "background";
      for (const listener of native.appListeners) listener("background");
    });
    expect(moving(renderer)).toEqual({ light: false, creature: false });
    await act(async () => {
      native.app = "active";
      for (const listener of native.appListeners) listener("active");
    });
    expect(moving(renderer)).toEqual({ light: true, creature: true });
    // Reduce Motion turned on: both stop.
    await act(async () => {
      for (const listener of native.reduceListeners) listener(true);
    });
    expect(moving(renderer)).toEqual({ light: false, creature: false });
    await act(async () => {
      for (const listener of native.reduceListeners) listener(false);
    });
    // Off screen: both stop, and nothing listens to iOS.
    await redraw(LINE, false);
    expect(moving(renderer)).toEqual({ light: false, creature: false });
    expect([native.appListeners.size, native.reduceListeners.size]).toEqual([0, 0]);
  });

  it("F-084 F-291: Reduce Motion turned on while the line is off screen: back on screen, nothing moves before iOS answers, nor after", async () => {
    const { renderer, redraw } = await drawLine(LINE);
    expect(moving(renderer)).toEqual({ light: true, creature: true });
    await redraw(LINE, false);
    // Turned on in Settings meanwhile, with nothing listening.
    native.reduce = true;
    const read = deferred<boolean>();
    native.reduceRead = read.promise;
    await redraw(LINE, true);
    expect(moving(renderer)).toEqual({ light: false, creature: false });
    await act(async () => read.resolve(true));
    expect(moving(renderer)).toEqual({ light: false, creature: false });
  });

  it("F-084 F-291: nothing moves with Reduce Motion on from the start, and the light only while the bot thinks or works", async () => {
    native.reduce = true;
    const still = await drawLine(LINE);
    expect(moving(still.renderer)).toEqual({ light: false, creature: false });
    native.reduce = false;
    // Waiting for you: the creature asks, the phrase has no light, in the warning colour.
    const waiting = await drawLine({
      ...LINE,
      text: "Waiting for you",
      warn: true,
      state: "waiting",
      badge: "waiting",
      shimmer: false,
    });
    expect(moving(waiting.renderer)).toEqual({ light: false, creature: true });
    expect(one(waiting.renderer, "running-text").props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ color: LIGHT.warn })]),
    );
    expect(all(waiting.renderer, "state-waiting")).toHaveLength(1);
  });

  it("F-084: a lost connection stops every motion, whatever the setting, and shows the blocked badge", async () => {
    const lost = await drawLine({
      ...LINE,
      text: "Reconnecting. Last seen thinking",
      tone: "lost",
      state: "blocked",
      badge: "blocked",
      shimmer: false,
    });
    expect(moving(lost.renderer)).toEqual({ light: false, creature: false });
    expect(all(lost.renderer, "state-blocked")).toHaveLength(1);
    expect(all(lost.renderer, "running-avatar-lost")).toHaveLength(1);
  });

  it("is one element for VoiceOver by the desktop's name, a button only with a card to bring, and wraps at the largest text sizes", async () => {
    const plain = await drawLine(LINE, false);
    const line = one(plain.renderer, "running");
    expect(line.props).toMatchObject({ accessible: true, accessibilityLabel: "Otto, thinking." });
    expect(line.props.accessibilityRole).toBeUndefined();
    // No line count: the phrase wraps rather than being cut.
    expect(one(plain.renderer, "running-text").props.numberOfLines).toBeUndefined();
    const onShow = vi.fn();
    const button = await drawLine(
      { ...LINE, text: "Running du -sh /srv", state: "working", callId: "c1" },
      false,
      onShow,
    );
    const pressable = one(button.renderer, "running");
    expect(pressable.props).toMatchObject({
      accessibilityRole: "button",
      accessibilityLabel: "Otto, working: Running du -sh /srv. Show the action.",
    });
    await act(async () => pressable.props.onPress({ nativeEvent: {} }));
    expect(onShow).toHaveBeenCalledTimes(1);
  });
});

describe("F-086: the state marks the line and the rows show", () => {
  it("Home's row shows the most urgent of its tasks' states, in section 4's order; a queued task is idle", () => {
    const tasks = (
      [
        "queued",
        "stopped",
        "running",
        "done-with-failures",
        "blocked",
        "failed",
        "waiting",
      ] as const
    ).map((status, i) => ({ ...TASK, key: `agent:otto:t${i}`, status, updatedAt: 10 }));
    const order = tasks.map((_, i) => summarize(tasks.slice(0, tasks.length - i), {}, null).state);
    expect(order).toEqual([
      "waiting",
      "failed",
      "blocked",
      "done-with-failures",
      "working",
      "stopped",
      null,
    ]);
  });

  it("blocked is a warning and failed a danger, so the two are told apart", async () => {
    const colour = async (state: "blocked" | "failed" | "waiting") => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          createElement(
            ThemeContext.Provider,
            { value: themeFor("light") },
            createElement(StateMark, { state }),
          ),
        );
      });
      return one(renderer, `state-${state}`).props.style.backgroundColor as string;
    };
    expect(await colour("blocked")).toBe(LIGHT.warn);
    expect(await colour("waiting")).toBe(LIGHT.warn);
    expect(await colour("failed")).toBe(LIGHT.danger);
  });
});

describe("the status line's words (section 5's order, the desktop's rule)", () => {
  const LINK = { connected: true, closed: false };
  function transcript(runs: Run[], extra: Partial<Transcript> = {}): Transcript {
    return {
      ...emptyActivity,
      linkedRuns: {},
      interSession: [],
      mcpTools: {},
      sessionKey: KEY,
      status: "ready",
      items: [],
      error: null,
      hasMore: false,
      live: null,
      loadedAt: 1,
      runs,
      ...extra,
    };
  }
  const run = (extra: Partial<Run> = {}): Run => ({
    ...newRun(RUN, { state: "running", origin: "local", bound: true }, 1),
    ...extra,
  });
  const line = (r: Run, link: Link = LINK) => runningWords(TASK, transcript([r]), "Otto", link)!;

  it("F-082 F-085: stopping, then waiting for you, then a retry, then the reported phase, then Thinking; never empty", () => {
    const waiting = { pendingCards: [{ kind: "question" as const, id: "ask_1", since: 10 }] };
    const retry = { retry: { attempt: 2, of: 5, reason: "rate_limit" } };
    const phase = { phase: "preparing workspace" };
    expect(line(run({ state: "stopping", ...waiting, ...retry }))).toMatchObject({
      text: "Stopping…",
      state: "idle",
      shimmer: false,
    });
    expect(line(run({ state: "waiting", ...waiting, ...retry }))).toMatchObject({
      text: "Waiting for you",
      state: "waiting",
      badge: "waiting",
      warn: true,
      shimmer: false,
    });
    expect(line(run({ ...retry, ...phase }))).toMatchObject({
      text: "Rate limited. Retrying, attempt 2 of 5",
      state: "thinking",
      shimmer: true,
    });
    expect(line(run(phase))).toMatchObject({ text: "Setting up the workspace", shimmer: true });
    expect(line(run())).toMatchObject({ text: "Thinking", state: "thinking", shimmer: true });
  });

  it("F-082: a lost connection says what was last seen, blocked and still, and keeps the card it brings into view", () => {
    expect(line(run(), { connected: false, closed: false })).toMatchObject({
      text: "Reconnecting. Last seen thinking",
      tone: "lost",
      state: "blocked",
      badge: "blocked",
      shimmer: false,
      callId: null,
    });
    expect(line(run(), { connected: false, closed: true }).text).toBe(
      "Disconnected. Last seen thinking",
    );
    // A running action's card stays the one the line brings into view, offline too.
    const working = run({
      steps: [
        {
          id: "tool:c1",
          kind: "tool",
          title: "exec",
          toolName: "exec",
          toolCallId: "c1",
          status: "running",
          startedAt: 1,
          endedAt: null,
          argsText: null,
          args: { command: "du -sh /srv" },
          output: null,
          result: null,
          error: null,
          approvalId: null,
          failureKind: null,
          truncated: false,
          replaceable: false,
          correction: 0,
          continuation: null,
          raw: null,
          rawSize: null,
        } as Run["steps"][number],
      ],
    });
    expect(line(working).callId).toBe("c1");
    for (const closed of [false, true])
      expect(line(working, { connected: false, closed })).toMatchObject({
        state: "blocked",
        callId: "c1",
      });
  });

  it("a confirmed end wins over an older row that says the task runs; the row speaks for a run the transcript hasn't seen", () => {
    const running = { ...TASK, status: "running" as const, updatedAt: 100 };
    const ended = (extra: Partial<Run>) =>
      transcript([run({ state: "completed", outcomeKnown: true, endedAt: 200, ...extra })]);
    // The row was read before the end the gateway confirmed.
    expect(runningWords(running, ended({}), "Otto", LINK)).toBeNull();
    expect(runningWords(running, ended({}), "Otto", { connected: false, closed: true })).toBeNull();
    // A row newer than every end speaks of a run not seen yet; so does an end nothing confirmed.
    expect(runningWords({ ...running, updatedAt: 300 }, ended({}), "Otto", LINK)?.text).toBe(
      "The gateway reports a run for Otto.",
    );
    expect(runningWords(running, ended({ outcomeKnown: false }), "Otto", LINK)?.text).toBe(
      "The gateway reports a run for Otto.",
    );
  });

  it("a task not caught up with this connection says what was last seen, blocked and still", () => {
    expect(line(run(), { connected: true, closed: false, current: false })).toMatchObject({
      text: "Catching up. Last seen thinking",
      tone: "lost",
      state: "blocked",
      shimmer: false,
    });
    expect(line(run(), { connected: true, closed: false, current: true })).toMatchObject({
      text: "Thinking",
      tone: "live",
    });
  });

  it("F-087: the smallest scroll that shows a card: under the header band from above, its foot at the view's foot from below, none when it shows", () => {
    // A 600-point view at 1,000, a 100-point band.
    expect(scrollToShow({ y: 400, height: 60 }, 1_000, 600, 3_000, 100)).toBe(300);
    expect(scrollToShow({ y: 1_800, height: 60 }, 1_000, 600, 3_000, 100)).toBe(1_260);
    expect(scrollToShow({ y: 1_200, height: 60 }, 1_000, 600, 3_000, 100)).toBeNull();
    // Taller than what the band leaves: its top under the band.
    expect(scrollToShow({ y: 1_800, height: 700 }, 1_000, 600, 3_000, 100)).toBe(1_700);
    // Never past the ends.
    expect(scrollToShow({ y: 50, height: 60 }, 1_000, 600, 3_000, 100)).toBe(0);
    expect(scrollToShow({ y: 2_980, height: 60 }, 1_000, 600, 3_000, 100)).toBe(2_400);
  });

  /** A chat's announcements over these transcripts, one after another. */
  async function hearing(first: Transcript | undefined, redact = (text: string) => text) {
    function Hear({
      shown,
      covered = false,
    }: {
      shown: Transcript | undefined;
      covered?: boolean;
    }) {
      useRunAnnouncement("Otto", shown, redact, redact, covered);
      return null;
    }
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(createElement(Hear, { shown: first }));
    });
    return (next: Transcript | undefined, covered = false) =>
      act(async () => renderer.update(createElement(Hear, { shown: next, covered })));
  }
  const ending = (id: string, state: Run["state"], outcomeKnown = true) =>
    run({ id, state, outcomeKnown, endedAt: 200 });

  it("F-102: follows the run under another chat without speaking its end on return", async () => {
    const hear = await hearing(transcript([]));
    await hear(transcript([run({ id: "covered" })]), true);
    const finished = transcript([ending("covered", "failed")]);
    await hear(finished, true);
    await hear(finished);
    expect(native.announced).toEqual([]);
    await hear(transcript([run({ id: "next" })]));
    expect(native.announced).toEqual(["Otto is working"]);
  });

  it("F-102: speaks a failure discovered by history after a confirmed finish once", async () => {
    const hear = await hearing(transcript([]));
    await hear(transcript([run({ id: "corrected" })]));
    await hear(transcript([ending("corrected", "completed")]));
    const failed = () => transcript([ending("corrected", "failed")]);
    await hear(failed());
    await hear(failed());
    expect(native.announced).toEqual([
      "Otto is working",
      "Otto finished",
      "The gateway couldn't run an earlier message. The gateway didn't say why.",
    ]);
  });

  it("says the end of the run it followed, by its id, and only as the gateway confirmed it", async () => {
    const hear = await hearing(transcript([]));
    await hear(transcript([run({ id: "run-a" }), run({ id: "run-b" })]));
    expect(native.announced).toEqual(["Otto is working"]);
    // The later run ends first; the one followed goes on.
    await hear(transcript([run({ id: "run-a" }), ending("run-b", "completed")]));
    expect(native.announced).toEqual(["Otto is working"]);
    // A failure is heard in its card's words, once.
    await hear(transcript([ending("run-a", "failed"), ending("run-b", "completed")]));
    expect(native.announced).toEqual([
      "Otto is working",
      "The gateway couldn't run an earlier message. The gateway didn't say why.",
    ]);
    // An end nothing confirmed isn't said.
    native.announced = [];
    const unconfirmed = await hearing(transcript([]));
    await unconfirmed(transcript([run({ id: "run-c" })]));
    await unconfirmed(transcript([ending("run-c", "failed", false)]));
    expect(native.announced).toEqual(["Otto is working"]);
  });

  it("is in front once the app came to the front between drawing and listening, which iOS doesn't tell again", async () => {
    native.app = "background";
    const seen: boolean[] = [];
    function Front() {
      seen.push(useInFront(true));
      return null;
    }
    const listen = native.appListeners.add.bind(native.appListeners);
    vi.spyOn(native.appListeners, "add").mockImplementationOnce((listener) => {
      native.app = "active";
      return listen(listener);
    });
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(createElement(Front));
    });
    expect(seen.at(-1)).toBe(true);
    act(() => renderer.unmount());
  });

  it("says nothing for a run the history shows once it loads after a failed first read", async () => {
    const hear = await hearing({ ...transcript([]), status: "error" });
    await hear(transcript([run({ id: "run-a" })]));
    expect(native.announced).toEqual([]);
    await hear(transcript([ending("run-a", "completed")]));
    expect(native.announced).toEqual([expect.stringContaining("Otto")]);
  });

  it("says the wait in the line's words: Waiting for an answer where this phone can't answer", async () => {
    const approval = run({
      state: "waiting",
      pendingCards: [{ kind: "approval", id: "ap-1", since: 10 }],
    });
    expect(line(approval).text).toBe("Waiting for an answer");
    const hear = await hearing(transcript([]));
    await hear(transcript([approval]));
    const question = run({
      state: "waiting",
      pendingCards: [{ kind: "question", id: "ask_1", since: 10 }],
    });
    // A question it can answer here: Waiting for you, as the line says.
    await hear(transcript([question]));
    expect(line(question).text).toBe("Waiting for you");
    expect(native.announced).toEqual(["Otto is waiting for an answer", "Otto is waiting for you"]);
  });

  it("opened on a run going on, says nothing of it while the history loads empty, then only its end", async () => {
    const hear = await hearing(transcript([], { status: "loading", loadedAt: null }));
    await hear(transcript([run({ id: "run-a" })]));
    expect(native.announced).toEqual([]);
    await hear(transcript([ending("run-a", "completed")]));
    expect(native.announced).toEqual(["Otto finished"]);
  });

  it("scrubs every word it says", async () => {
    const hear = await hearing(transcript([]), (text) => text.replace("Otto", "[redacted]"));
    await hear(transcript([run()]));
    expect(native.announced).toEqual(["[redacted] is working"]);
  });
});
