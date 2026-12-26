// A run that has sent nothing for a while says how long on iPhone, after its status line's phrase,
// in the desktop's words and by its rule (F-642): core's one watch, fed what the open chat holds.
// The real chat, drawn from the engine client's fold of the task's events, on a stand-in clock.
// React Native's components are host elements that keep their props, as in quick-steps.test.ts.
// Every name and text is invented.

import { AttachmentStore, type BridgeCommand, type Task } from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { act, type ReactTestInstance } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../../../packages/engine-client/src/fold/transcript.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { createDrafts } from "../src/drafts.ts";
import { createQuestionDrafts } from "../src/question-drafts.ts";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { connected, plainClient } from "./fixtures/plain-chat.ts";
import { mount, stubAnimationFrames } from "./fixtures/render.ts";
import { memoryStorage } from "./fixtures/waits.ts";

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Modal: "Modal",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
    ActionSheetIOS: { showActionSheetWithOptions: () => {}, dismissActionSheet: () => {} },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: () => {},
      sendAccessibilityEvent: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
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
vi.mock("../src/components/Markdown.tsx", () => ({
  Markdown: "Markdown",
  QuestionText: ({ text }: { text: string }) => text,
}));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
vi.mock("../src/gateway-read.ts", async (load) => ({
  ...(await load<typeof GatewayReadModule>()),
  useGatewayRead: () => {},
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

beforeEach(() => {
  vi.useFakeTimers({ now: 100 });
  stubAnimationFrames();
});
afterEach(() => vi.useRealTimers());

const KEY = "t1";
const BOT = {
  ...{ id: "ada", name: "Ada", emoji: null, avatarUrl: null },
  ...{ theme: null, model: null, isDefault: false },
};
const TASK = { key: KEY, botId: "ada", title: "Threads", status: "idle" } as Task;
const ENGINE = { engine: true as const, computer: "Garden Mac", gatewayId: "engine-test" };
const MINUTE = 60_000;

type StoredEvent = Parameters<typeof applyEvents>[1][number];
type Said = [kind: string, payload: Record<string, unknown>];

const SENT: Said[] = [
  [
    "message.sent",
    {
      ...{ messageId: "m-u1", role: "person", text: "Look around" },
      ...{ ordinal: 10, startsTurn: "u1" },
    },
  ],
  ["turn.began", { turnId: "u1", canSteer: false }],
];
const step = (status: string): Said => [
  "item.changed",
  { ...{ turnId: "u1", itemId: "a", kind: "command", status, title: "ls a" } },
];

const fold = (said: readonly Said[]) =>
  transcriptOf(
    KEY,
    applyEvents(
      fromSnapshot({
        ...{ t: "task.snapshot", taskId: KEY, sequence: 0, earlier: false },
        task: {
          ...{ id: KEY, botId: "ada", title: "Threads", status: "running", waitingFor: null },
          ...{ agentSessionId: null, agentSubscription: null, titleSource: "person" },
          ...{ pinned: false, unread: false, archivedAt: null, startedBy: null, isMain: false },
          ...{ model: null, effort: null, fast: null, fastUnavailable: false },
          ...{ createdAt: 1, updatedAt: 2, lastSequence: 0 },
        },
        ...{ messages: [], turns: [], items: [], requests: [] },
      } as Parameters<typeof fromSnapshot>[0]),
      said.map(
        ([kind, payload], i) =>
          ({
            ...{ sequence: i + 1, eventId: `e${i}`, commandId: `c${i}`, taskId: KEY },
            ...{ kind, occurredAt: 100 + i, payload },
          }) as StoredEvent,
      ),
    ),
    5,
  );

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

/** The chat, open on what the engine said; `add` is what it says next. */
async function chat(events: Said[]) {
  const said = [...events];
  const client = plainClient(connected({ transcripts: { [KEY]: fold(said) } }, ENGINE));
  const runtime = {
    send: async (command: BridgeCommand) => {
      if (["openSession", "closeSession", "markRead", "keepPlace"].includes(command.type)) return;
      throw new Error(`${command.type} isn't answered here`);
    },
    client,
    engine: true,
    redact: (text: string) => text,
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    questions: createQuestionDrafts(client.store),
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
  } as unknown as Runtime;
  function Live() {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Chat, {
      ...{ state, bot: BOT, task: TASK, now: 0 },
      ...{ onBack: () => {}, onRead: () => {} },
    });
  }
  const renderer = await mount(
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(ThemeContext.Provider, { value: themeFor("light") }, createElement(Live)),
    ),
  );
  const one = (id: string) =>
    renderer.root.find((node) => typeof node.type === "string" && node.props.testID === id);
  return {
    add: (...events: Said[]) => {
      said.push(...events);
      return act(async () => client.set((now) => ({ ...now, transcripts: { [KEY]: fold(said) } })));
    },
    wait: (ms: number) => act(async () => void vi.advanceTimersByTime(ms)),
    /** The line as drawn, and as VoiceOver reads it. */
    line: () => [textOf(one("running-text")), String(one("running").props.accessibilityLabel)],
  };
}

it("#1680: a run quiet for two minutes says how long in the desktop's words, seen and heard, each minute, until something new comes", async () => {
  const open = await chat(SENT);
  expect(open.line()).toEqual(["Thinking", "Ada, thinking."]);
  await open.wait(2 * MINUTE - 1);
  expect(open.line()).toEqual(["Thinking", "Ada, thinking."]);
  await open.wait(1);
  expect(open.line()).toEqual([
    "Thinking · nothing new for 2 min",
    "Ada, thinking: Thinking · nothing new for 2 min.",
  ]);
  await open.wait(MINUTE);
  expect(open.line()[0]).toBe("Thinking · nothing new for 3 min");

  // A step's start is something new: the words go at once, and the count starts again.
  await open.add(step("running"));
  expect(open.line()[0]).toBe("Running ls");
  await open.wait(2 * MINUTE);
  // The line now opens the run's actions; its button says the same.
  expect(open.line()).toEqual([
    "Running ls · nothing new for 2 min",
    "Ada, working: Running ls · nothing new for 2 min.",
  ]);
  await open.add(step("completed"));
  expect(open.line()[0]).not.toContain("nothing new");
});
