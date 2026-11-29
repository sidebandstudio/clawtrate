// Search on iPhone, rendered (docs/design/search.md, sections 9, 11 and 12): the screen over the
// real core client and bridge session, against the in-memory gateway core's own tests use, and a
// task's chat opened at the message a result names. React Native's components are host elements
// that keep their props, as in held-bots.test.ts; a control is found as VoiceOver finds it, by
// its role and name, or by its test id as the Simulator checks do.

import {
  AttachmentStore,
  createBridgeSession,
  MAX_SEARCH_QUERY_CHARS,
  type BridgeCommand,
  type ClawtrateClient,
  type Task,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { grantingGateway, openTask } from "../../../packages/core/test/client-harness.ts";
import { deferred, memoryStorage, sleep, until } from "../../../packages/core/test/fake-gateway.ts";
import { PAUSE_MS, SAY_AFTER_MS } from "../../../packages/ui/src/search/rules.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { PROTECTED_BAND } from "../src/components/Top.tsx";
import { createDrafts } from "../src/drafts.ts";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { createQuestionDrafts } from "../src/question-drafts.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat, RING_MS } from "../src/screens/Chat.tsx";
import { Search, type SearchTarget } from "../src/screens/Search.tsx";
import { S, ThemeContext, themeFor } from "../src/theme/index.ts";

const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  focused: [] as unknown[],
  reduceMotion: false,
  /** Fades started, each with its delay and what ends it. */
  fades: [] as Array<{ delay: number; end: () => void }>,
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  class Value {
    value: number;
    constructor(value: number) {
      this.value = value;
    }
  }
  return {
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    KeyboardAvoidingView: "KeyboardAvoidingView",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    useWindowDimensions: () => native.window,
    findNodeHandle: (node: unknown) => (node ? 7 : null),
    Animated: {
      View: "Animated.View",
      Value,
      timing: (_value: Value, config: { delay: number }) => ({
        start: (done: (result: { finished: boolean }) => void) =>
          native.fades.push({ delay: config.delay, end: () => done({ finished: true }) }),
        stop: () => {},
      }),
    },
    AccessibilityInfo: {
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
      setAccessibilityFocus: (node: unknown) => native.focused.push(node),
      sendAccessibilityEvent: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => native.reduceMotion,
    },
  };
});
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SECRET = "device-token-7f3a9c2e";
const DISK = "agent:otto:disk";
const PLAN = "agent:pip:plan";
const AT = Date.UTC(2026, 10, 16, 14, 0);
const DISK_HISTORY = [
  { role: "user", content: "Is the disk full?", timestamp: AT, __openclaw: { id: "u1", seq: 1 } },
  {
    role: "assistant",
    content: [{ type: "text", text: "Yes. Clear the transcode cache." }],
    timestamp: AT + 60_000,
    __openclaw: { id: "b1", seq: 2 },
  },
];

const PLAN_HISTORY = [
  { role: "user", content: "Plan the week", timestamp: AT, __openclaw: { id: "p1", seq: 1 } },
];

beforeEach(() => {
  native.announced = [];
  native.focused = [];
  native.reduceMotion = false;
  native.fades = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
afterEach(() => vi.unstubAllGlobals());
const shown: ReactTestRenderer[] = [];
const clients: ClawtrateClient[] = [];
afterEach(async () => {
  try {
    await act(async () => {
      for (const renderer of shown.splice(0)) renderer.unmount();
    });
  } finally {
    for (const client of clients.splice(0)) client.stop();
  }
});

/**
 * A gateway with Otto and Pip, a task each, and its own bot, which F-562 leaves out; and a message
 * search that answers `hits`, or `answer` once it is given.
 */
async function phone(hits: unknown[] = [], answer?: Promise<unknown>) {
  const gateway = grantingGateway();
  gateway.handlers["agents.list"] = () => ({
    defaultId: "main",
    agents: [
      { id: "main", identity: { name: "Juniper" } },
      { id: "otto", identity: { name: "Otto" } },
      { id: "pip", identity: { name: "Pip" } },
    ],
  });
  const sessions = [
    { key: DISK, agentId: "otto", sessionId: "s-disk", label: "Disk almost full", updatedAt: 20 },
    { key: PLAN, agentId: "pip", sessionId: "s-plan", label: "Plan the week", updatedAt: 10 },
  ];
  gateway.handlers["sessions.subscribe"] = () => ({
    subscribed: true,
    list: { sessions, hasMore: false },
  });
  gateway.handlers["sessions.list"] = () => ({ sessions, hasMore: false });
  gateway.handlers["chat.history"] = (params) =>
    (params as { sessionKey: string }).sessionKey === DISK
      ? { messages: DISK_HISTORY, hasMore: false }
      : { messages: PLAN_HISTORY, hasMore: false };
  gateway.handlers["sessions.search"] = () => answer ?? { results: hits };
  // Pip's task is the one the harness opens: Otto's is not loaded on the phone yet.
  const { client } = await openTask({ gateway, key: PLAN });
  clients.push(client);
  await until(() => client.state.bots.length === 3);
  return { client, gateway };
}

function runtimeOf(client: ClawtrateClient) {
  const session = createBridgeSession(client);
  const commands: BridgeCommand[] = [];
  const runtime = {
    client,
    send: (command: BridgeCommand) => {
      commands.push(command);
      return session.apply(command);
    },
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    questions: createQuestionDrafts(client.store),
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
  } as unknown as Runtime;
  return { runtime, commands };
}

const scroll = { scrollTo: vi.fn(), scrollToEnd: vi.fn(), measureInWindow: () => {} };
const field = { blur: vi.fn(), focus: vi.fn() };
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView" ? scroll : element.type === "TextInput" ? field : {};

async function mount(runtime: Runtime, tree: ReactElement) {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(ThemeContext.Provider, { value: themeFor("dark") }, tree),
      ),
      { createNodeMock },
    );
  });
  shown.push(renderer);
  return renderer;
}

/** Search over Home, drawn from the client's state. */
async function searchOn(client: ClawtrateClient) {
  const { runtime, commands } = runtimeOf(client);
  const opened: SearchTarget[] = [];
  const cancelled: number[] = [];
  function Live() {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Search, {
      state,
      kept: null,
      now: AT + 120_000,
      covered: false,
      onCancel: () => void cancelled.push(1),
      onOpen: (target: SearchTarget) => void opened.push(target),
    });
  }
  const renderer = await mount(runtime, createElement(Live));
  return { renderer, commands, opened, cancelled };
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const isHost = (node: ReactTestInstance) => typeof node.type === "string";
const all = (renderer: ReactTestRenderer, id: string) =>
  renderer.root.findAll((node) => isHost(node) && node.props.testID === id);
const one = (renderer: ReactTestRenderer, id: string) => {
  const found = all(renderer, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
const startsWith = (renderer: ReactTestRenderer, prefix: string) =>
  renderer.root.findAll(
    (node) =>
      isHost(node) && typeof node.props.testID === "string" && node.props.testID.startsWith(prefix),
  );
/** What VoiceOver reads for each result and action, in order. */
const options = (renderer: ReactTestRenderer) =>
  startsWith(renderer, "search-option-").map((node) => node.props.accessibilityLabel as string);
const type = (renderer: ReactTestRenderer, text: string) =>
  act(async () => one(renderer, "search-field").props.onChangeText(text));
const press = (node: ReactTestInstance) => act(async () => node.props.onPress());
const settle = (check: () => boolean) => act(() => until(check));
const option = (renderer: ReactTestRenderer, key: string) => one(renderer, `search-option-${key}`);

const hit = (over: Record<string, unknown> = {}) => ({
  sessionKey: DISK,
  sessionId: "s-disk",
  messageId: "b1",
  role: "assistant",
  timestamp: AT + 60_000,
  snippet: "Clear the transcode cache.",
  ...over,
});

describe("the search screen", () => {
  it("opens with its field named Search, the keyboard up, and nothing below the scope bar", async () => {
    const { client } = await phone();
    const { renderer, cancelled } = await searchOn(client);
    const input = one(renderer, "search-field");
    expect(input.props).toMatchObject({
      accessibilityLabel: "Search",
      placeholder: "Search",
      autoFocus: true,
      maxLength: MAX_SEARCH_QUERY_CHARS,
      returnKeyType: "search",
      autoCorrect: false,
      autoComplete: "off",
      keyboardAppearance: "dark",
    });
    // The scope bar is a tab list: All, Messages, Bots, All chosen first.
    const tabs = renderer.root.findAll(
      (node) => isHost(node) && node.props.accessibilityRole === "tab",
    );
    expect(tabs.map((tab) => [tab.props.accessibilityLabel, tab.props.accessibilityState])).toEqual(
      [
        ["All", { selected: true }],
        ["Messages", { selected: false }],
        ["Bots", { selected: false }],
      ],
    );
    expect(startsWith(renderer, "search-group-")).toEqual([]);
    expect(all(renderer, "search-status")).toEqual([]);
    await press(one(renderer, "search-cancel"));
    expect(cancelled).toEqual([1]);
  });

  it("filters bots and task titles at once, and asks for messages once typing pauses", async () => {
    const { client, gateway } = await phone([hit()]);
    const { renderer } = await searchOn(client);
    await type(renderer, "ott");
    // The phone's own groups at once, and the gateway not asked yet.
    expect(options(renderer)).toEqual(["Bot Otto"]);
    expect(gateway.calls("sessions.search")).toEqual([]);
    expect(textOf(one(renderer, "search-status"))).toBe("Searching…");
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => all(renderer, "search-group-messages").length === 1);
    expect(gateway.calls("sessions.search")).toHaveLength(1);
    expect(gateway.calls("sessions.search")[0]).toMatchObject({ query: "ott" });
    expect(options(renderer)).toEqual([
      "Bot Otto",
      expect.stringMatching(
        /^Message in Disk almost full, from Otto, .+: Clear the transcode cache\.$/,
      ),
    ]);
  });

  it("says how many results of which kinds once nothing is pending, and only then", async () => {
    const answer = deferred<unknown>();
    const { client } = await phone([], answer.promise);
    const { renderer } = await searchOn(client);
    await type(renderer, "disk");
    // The task title is found at once, but the message search is still out: nothing is said.
    await act(() => sleep(PAUSE_MS + SAY_AFTER_MS + 100));
    expect(native.announced).toEqual([]);
    await act(async () => answer.resolve({ results: [hit()] }));
    await settle(() => native.announced.length > 0);
    expect(native.announced).toEqual(["2 results: 1 task, 1 message."]);
    expect(all(renderer, "search-status")).toEqual([]);
  });

  it("Bots asks the gateway nothing, and shows only bots", async () => {
    const { client, gateway } = await phone([hit()]);
    const { renderer } = await searchOn(client);
    await press(one(renderer, "search-scope-bots"));
    await type(renderer, "o");
    await act(() => sleep(PAUSE_MS + 50));
    expect(gateway.calls("sessions.search")).toEqual([]);
    expect(startsWith(renderer, "search-group-").map((node) => node.props.testID)).toEqual([
      "search-group-bots",
    ]);
  });

  it("draws no credential the phone holds, in a snippet or anywhere else", async () => {
    const { client } = await phone([hit({ snippet: `token ${SECRET}` })]);
    const { renderer } = await searchOn(client);
    await type(renderer, "token");
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => all(renderer, "search-group-messages").length === 1);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(SECRET);
    expect(JSON.stringify(renderer.toJSON())).toContain(REDACTED);
  });
});

describe("opening a message result", () => {
  it("reads its task's history and opens the chat at that message", async () => {
    const { client } = await phone([hit()]);
    const { renderer, commands, opened } = await searchOn(client);
    await type(renderer, "cache");
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => all(renderer, `search-option-message:${DISK}:b1`).length === 1);
    await press(option(renderer, `message:${DISK}:b1`));
    // Its task is held while its history is read; Search stays as it was meanwhile.
    expect(commands).toContainEqual({ type: "openSession", key: DISK });
    await settle(() => opened.length === 1);
    expect(opened).toEqual([
      {
        kind: "message",
        botId: "otto",
        key: DISK,
        messageId: "b1",
        said: expect.stringMatching(/^Opened Disk almost full, at Otto's reply of .+/),
      },
    ]);
    // Back on Search, the row is as it was: nothing says it is opening.
    expect(all(renderer, "search-row-note")).toEqual([]);
  });

  it("in a task the phone already holds, opens at once, without asking for it again", async () => {
    const { client } = await phone([
      hit({ sessionKey: PLAN, sessionId: "s-plan", botId: "pip", messageId: "p1", role: "user" }),
    ]);
    const { renderer, commands, opened } = await searchOn(client);
    await type(renderer, "plan");
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => all(renderer, `search-option-message:${PLAN}:p1`).length === 1);
    await press(option(renderer, `message:${PLAN}:p1`));
    expect(opened).toMatchObject([{ kind: "message", key: PLAN, messageId: "p1" }]);
    expect(commands.filter((command) => command.type === "openSession")).toEqual([]);
  });

  it("a message its loaded history lacks says so, and offers the task at its latest", async () => {
    const { client } = await phone([hit({ messageId: "gone-1" })]);
    const { renderer, opened } = await searchOn(client);
    await type(renderer, "cache");
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => all(renderer, `search-option-message:${DISK}:gone-1`).length === 1);
    await press(option(renderer, `message:${DISK}:gone-1`));
    await settle(() => all(renderer, "search-row-note").length === 1);
    expect(textOf(one(renderer, "search-row-note"))).toBe(
      "This message isn't in the conversation's loaded messages.",
    );
    expect(opened).toEqual([]);
    await press(option(renderer, `message:${DISK}:gone-1:latest`));
    expect(opened).toEqual([{ kind: "task", botId: "otto", key: DISK }]);
  });

  it("a bot no longer listed says so in place of opening", async () => {
    const { client } = await phone([hit({ botId: "juniper", sessionKey: "agent:juniper:x" })]);
    const { renderer, opened } = await searchOn(client);
    await type(renderer, "cache");
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => startsWith(renderer, "search-option-message:").length === 1);
    await press(startsWith(renderer, "search-option-message:")[0]!);
    expect(textOf(one(renderer, "search-row-note"))).toBe(
      "juniper is no longer in this connection's list of bots.",
    );
    expect(opened).toEqual([]);
  });
});

describe("the chat a message result opened", () => {
  const TASK: Task = {
    key: DISK,
    botId: "otto",
    sessionId: "s-disk",
    title: "Disk almost full",
    preview: null,
    updatedAt: AT,
    status: "idle",
    unread: false,
  };
  const OTTO = {
    id: "otto",
    name: "Otto",
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: false,
  };
  const SAID = "Opened Disk almost full, at Otto's reply of Nov 16";

  /** The chat on Otto's task, opened at its reply, laid out 600 points tall over 3,000. */
  async function openedAt() {
    const { client } = await phone();
    const { runtime } = runtimeOf(client);
    const at = { messageId: "b1", said: SAID };
    function Live() {
      const state = useSyncExternalStore(client.store.subscribe, client.store.get);
      return createElement(Chat, {
        state,
        bot: OTTO,
        task: TASK,
        now: AT + 120_000,
        onBack: () => {},
        onRead: () => {},
        at,
      });
    }
    const renderer = await mount(runtime, createElement(Live));
    await settle(() => all(renderer, "turn-bot").length === 1);
    const laidOut = (node: ReactTestInstance) => {
      let up = node.parent;
      while (up && !(isHost(up) && typeof up.props.onLayout === "function")) up = up.parent;
      return up!;
    };
    const row = laidOut(one(renderer, "turn-bot"));
    const body = laidOut(row);
    scroll.scrollTo.mockClear();
    const layout = (y: number, height: number) => ({
      nativeEvent: { layout: { x: 0, y, width: 390, height } },
    });
    await act(async () => {
      one(renderer, "transcript").props.onLayout(layout(0, 600));
      one(renderer, "transcript").props.onContentSizeChange(390, 3_000);
      body.props.onLayout(layout(60, 2_900));
      row.props.onLayout(layout(1_500, 120));
    });
    await act(() => sleep(5));
    return { renderer, row };
  }

  it("brings the message into view by the smallest scroll, rings it, says where, and goes to it", async () => {
    const { renderer } = await openedAt();
    expect(scroll.scrollTo.mock.calls.map(([to]) => to)).toEqual([
      { y: 60 + 1_500 + 120 + S["space-2"] - 600, animated: false },
    ]);
    expect(60 + 1_500 - PROTECTED_BAND).toBeGreaterThan(60 + 1_500 + 120 + S["space-2"] - 600);
    expect(all(renderer, "message-ring")).toHaveLength(1);
    expect(native.announced).toEqual([SAID]);
    expect(native.focused).toEqual([7]);
  });

  it("lets the ring fade after 2 seconds", async () => {
    const { renderer } = await openedAt();
    await settle(() => native.fades.length > 0);
    expect(native.fades.map((fade) => fade.delay)).toEqual([RING_MS]);
    await act(async () => native.fades[0]!.end());
    expect(all(renderer, "message-ring")).toEqual([]);
  });

  it("with Reduce Motion, keeps the ring until the reader scrolls", async () => {
    native.reduceMotion = true;
    const { renderer } = await openedAt();
    await act(() => sleep(20));
    expect(native.fades).toEqual([]);
    expect(all(renderer, "message-ring")).toHaveLength(1);
    await act(async () => one(renderer, "transcript").props.onScrollBeginDrag());
    expect(all(renderer, "message-ring")).toEqual([]);
  });
});
