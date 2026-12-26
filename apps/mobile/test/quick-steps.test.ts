// A step that ends at once keeps its running words for a second on iPhone before its result or its
// error, on its card and in the live line, and only for one that starts in the open chat (#1649).
// The real chat, drawn from the engine client's fold of the task's events, on a stand-in clock.
// React Native's components are host elements that keep their props, as in action-cards.test.ts.
// Every name and text is invented.

import {
  AttachmentStore,
  type BridgeCommand,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyEvents, fromSnapshot } from "../../../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../../../packages/engine-client/src/fold/transcript.ts";
import { READABLE_MS } from "../../../packages/ui/src/actions/quick-steps.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { createDrafts } from "../src/drafts.ts";
import { createQuestionDrafts } from "../src/question-drafts.ts";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { RuntimeContext, throttleSnapshots, type Runtime } from "../src/runtime.ts";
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

type StoredEvent = Parameters<typeof applyEvents>[1][number];
type Said = [kind: string, payload: Record<string, unknown>];

const sent = (turnId = "u1"): Said[] => [
  [
    "message.sent",
    {
      ...{ messageId: `m-${turnId}`, role: "person", text: "Look around" },
      ...{ ordinal: Number(turnId.slice(1)) * 10, startsTurn: turnId },
    },
  ],
  ["turn.began", { turnId, canSteer: false }],
];
/** A call of a command, as its record keeps it. */
const step = (itemId: string, status: string, more: Record<string, unknown> = {}): Said => [
  "item.changed",
  { ...{ turnId: "u1", itemId, kind: "command", status, title: `ls ${itemId}` }, ...more },
];
const ended = (status = "finished"): Said => ["turn.ended", { turnId: "u1", status }];

/** The task's record after `said`, as the engine client folds it, read at `loadedAt`. */
const fold = (said: readonly Said[], loadedAt: number) =>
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
    loadedAt,
  );

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

/** The chat, open on `events`; `add` is what the engine says next. */
async function chat(events: Said[]) {
  const said = [...events];
  let loadedAt = 5;
  const client = plainClient(connected({ transcripts: { [KEY]: fold(said, loadedAt) } }, ENGINE));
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
  const tree = createElement(
    RuntimeContext.Provider,
    { value: runtime },
    createElement(ThemeContext.Provider, { value: themeFor("light") }, createElement(Live)),
  );
  const renderer: ReactTestRenderer = await mount(tree);
  const all = (id: string) =>
    renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
  // The run's actions show under its line once it is opened.
  const unfold = () =>
    act(async () => {
      for (const line of [...all("running"), ...all("run-line")])
        if (line.props.accessibilityState?.expanded === false)
          line.props.onPress({ nativeEvent: {} });
    });
  await unfold();
  const set = async (change: (now: ClawtrateState) => ClawtrateState) => {
    await act(async () => client.set(change));
    await unfold();
  };
  return {
    add: (...events: Said[]) => {
      said.push(...events);
      return set((now) => ({ ...now, transcripts: { [KEY]: fold(said, loadedAt) } }));
    },
    /**
     * The connection drops; `back` it comes back, and the task is read again with what the engine
     * said meanwhile.
     */
    connection: (back: boolean, ...events: Said[]) => {
      said.push(...events);
      if (back) loadedAt = 20;
      return set((now) => ({
        ...now,
        connection: back
          ? { ...now.connection, status: "connected", connectedAt: 10 }
          : { ...now.connection, status: "disconnected" },
        transcripts: { [KEY]: fold(said, loadedAt) },
      }));
    },
    wait: (ms: number) => act(async () => void vi.advanceTimersByTime(ms)),
    /** Each card's line, as VoiceOver reads it. */
    cards: () => all("action-line").map((node) => String(node.props.accessibilityLabel)),
    /** Each card's line as drawn: its sentence, and whether its working mark shows. */
    drawn: () =>
      all("action-line").map((node) => [
        textOf(node.findAll((each) => each.props.testID === "action-sentence")[0]!).replace(
          /\s+/g,
          " ",
        ),
        node.findAll((each) => each.props.testID === "action-working").length > 0,
      ]),
    /** The rows of an opened fold, as VoiceOver reads them. */
    rows: () => all("action-row").map((node) => String(node.props.accessibilityLabel)),
    press: (id: string) => act(async () => all(id)[0]!.props.onPress({ nativeEvent: {} })),
    line: () => all("running-text").map(textOf)[0],
    words: () => textOf(renderer.root),
    replies: () =>
      renderer.root
        .findAll((node) => String(node.type) === "Markdown")
        .map((node) => node.props.text),
  };
}

/** A web search, which never folds with a command. */
const SEARCH = { kind: "search", title: "tides" };
const RUNNING_A = "Running ls a, running";
const SEARCHING = 'Searching the web for "tides", running';
const SEARCHING_LINE = 'Searching the web for "tides"';

it("#1649: a step that ends at once says what it does for a second, on its card and in the live line, then its result", async () => {
  const open = await chat(sent());
  await open.add(step("a", "running"));
  expect(open.line()).toBe("Running ls");
  await open.wait(100);
  await open.add(step("a", "completed"));
  expect(open.cards()).toEqual([RUNNING_A]);
  expect(open.drawn()).toEqual([["Running ls a", true]]);
  expect(open.line()).toBe("Running ls");
  // The second is from when the step first showed, not from its end.
  await open.wait(READABLE_MS - 101);
  expect(open.cards()).toEqual([RUNNING_A]);
  expect(open.line()).toBe("Running ls");
  await open.wait(1);
  expect(open.cards()).toEqual([expect.stringMatching(/^Ran ls a, /)]);
  expect(open.drawn()).toEqual([["Ran ls a", false]]);
  expect(open.line()).toBe("Thinking");
});

it("#1649: a step that fails at once says what it does before its error, also when it ends its turn in the same update", async () => {
  const open = await chat(sent());
  await open.add(
    step("a", "running", SEARCH),
    step("a", "failed", { ...SEARCH, detail: "Nothing found." }),
    ended("failed"),
  );
  expect(open.cards()).toEqual([SEARCHING]);
  expect(open.words()).not.toContain("Nothing found.");
  // The turn's own end isn't held back.
  expect(open.words()).toContain("Ada couldn't finish this turn");
  await open.wait(READABLE_MS);
  expect(open.cards()).toEqual([`Couldn't search the web for "tides", Nothing found., failed`]);
});

it("#1649: an old chat, and what came while the connection was down, show their results at once; a step after that has its second again", async () => {
  const open = await chat([...sent(), step("a", "running"), step("a", "completed")]);
  expect(open.cards()).toEqual([expect.stringMatching(/^Ran ls a, /)]);
  expect(open.line()).toBe("Thinking");
  await open.add(step("b", "running", SEARCH), step("b", "completed", SEARCH));
  expect(open.cards()[1]).toBe(SEARCHING);
  await open.connection(false);
  expect(open.cards()[1]).toMatch(/^Searched the web for "tides", /);
  expect(open.line()).not.toMatch(/searching/i);
  await open.connection(true, step("c", "running"), step("c", "completed"));
  expect(open.cards()[2]).toMatch(/^Ran ls c, /);
  expect(open.line()).toBe("Thinking");
  await open.add(step("d", "running", SEARCH), step("d", "completed", SEARCH));
  expect(open.cards()[3]).toBe(SEARCHING);
  expect(open.line()).toBe(SEARCHING_LINE);
});

it("#1649: two quick steps in a row don't add up: each has its own second, and the live line goes on to the next at once", async () => {
  const open = await chat(sent());
  await open.add(step("a", "running"), step("a", "completed"));
  await open.wait(400);
  await open.add(step("b", "running", SEARCH));
  expect(open.line()).toBe(SEARCHING_LINE);
  await open.add(step("b", "completed", SEARCH));
  expect(open.cards()).toEqual([RUNNING_A, SEARCHING]);
  await open.wait(600);
  expect(open.cards()).toEqual([expect.stringMatching(/^Ran ls a, /), SEARCHING]);
  await open.wait(400);
  expect(open.cards()).toEqual([
    expect.stringMatching(/^Ran ls a, /),
    expect.stringMatching(/^Searched the web for "tides", /),
  ]);
  expect(open.line()).toBe("Thinking");
});

it("#1649: only the words wait: a fold's count, the reply and the turn's count say what is so at once", async () => {
  const open = await chat(sent());
  await open.add(
    ...[step("a", "running"), step("a", "completed")],
    ...[step("b", "running"), step("b", "completed")],
  );
  expect(open.cards()).toEqual(["Commands · 2 calls, ls b, done"]);
  await open.press("action-line");
  expect(open.rows()).toEqual([RUNNING_A, "Running ls b, running"]);
  const reply = { ...{ messageId: "r1", turnId: "u1", text: "There" }, ordinal: 11 };
  await open.add(["bot.message", { ...reply, status: "streaming" }]);
  expect(open.line()).toBe("Writing");
  expect(open.replies()).toEqual(["There"]);
  await open.add(["bot.message", { ...reply, status: "whole" }], ended());
  expect(open.words()).toContain("Worked · 2 actions");
  expect(open.rows()).toEqual([RUNNING_A, "Running ls b, running"]);
  await open.wait(READABLE_MS);
  expect(open.rows()).toEqual([
    expect.stringMatching(/^Ran ls a, /),
    expect.stringMatching(/^Ran ls b, /),
  ]);
});

it("#1649: only the words wait: an approval and a question show at once, and a step that asked shows what came of it at once", async () => {
  const open = await chat(sent());
  await open.add(step("a", "running"), step("a", "completed"), step("b", "running", SEARCH));
  const asks = { turnId: "u1", requestId: "r1", itemId: "b", kind: "approval" };
  const options = [
    { id: "approved", label: "Allow" },
    { id: "denied", label: "Decline" },
  ];
  await open.add([
    "request.changed",
    { ...asks, prompt: "Search the tides?", options, status: "open" },
  ]);
  expect(open.line()).toBe("Waiting for you");
  expect(open.words()).toContain("Search the tides?");
  expect(open.cards()).toEqual([RUNNING_A, 'Searching the web for "tides", waiting for approval']);
  await open.add(
    ["request.closed", { turnId: "u1", requestId: "r1" }],
    step("b", "completed", SEARCH),
  );
  expect(open.cards()).toEqual([RUNNING_A, expect.stringMatching(/^Searched the web for /)]);
  const which = { turnId: "u1", requestId: "q1", kind: "question", prompt: "Which folder?" };
  await open.add([
    "request.changed",
    { ...which, options: [{ id: "notes", label: "Notes" }], status: "open" },
  ]);
  expect(open.line()).toBe("Waiting for you");
  expect(open.words()).toContain("Which folder?");
  expect(open.cards()[0]).toBe(RUNNING_A);
  await open.wait(READABLE_MS);
  expect(open.cards()[0]).toMatch(/^Ran ls a, /);
});

it("#5524: throttleSnapshots delivers immediately when idle and coalesces bursts within 16ms", () => {
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  let calls = 0;
  const stop = throttleSnapshots(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => {
      calls += 1;
    },
    16,
  );

  // Idle transition fires synchronously with zero artificial delay.
  emit();
  expect(calls).toBe(1);

  // Burst updates within the 16ms window coalesce into a single trailing delivery.
  emit();
  emit();
  emit();
  expect(calls).toBe(1);
  vi.advanceTimersByTime(15);
  expect(calls).toBe(1);
  vi.advanceTimersByTime(1);
  expect(calls).toBe(2);

  // Once idle past the interval again, the next discrete update fires immediately.
  vi.advanceTimersByTime(20);
  emit();
  expect(calls).toBe(3);

  stop();
  emit();
  vi.advanceTimersByTime(50);
  expect(calls).toBe(3);
});
