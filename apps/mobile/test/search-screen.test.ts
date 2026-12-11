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
  type ConnectionState,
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
import { createDrafts } from "../src/drafts.ts";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { countedHolds } from "../src/holds.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { createQuestionDrafts } from "../src/question-drafts.ts";
import { KeyboardPadding } from "../src/components/KeyboardPadding.tsx";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat, RING_MS } from "../src/screens/Chat.tsx";
import { Search, type SearchTarget } from "../src/screens/Search.tsx";
import { FONTS, S, ThemeContext, themeFor } from "../src/theme/index.ts";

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
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    useWindowDimensions: () => native.window,
    findNodeHandle: (node: unknown) => (node ? 7 : null),
    AppState: motion.AppState,
    Easing: motion.Easing,
    Animated: {
      ...motion.Animated,
      View: "Animated.View",
      timing: (_value: unknown, config: { delay: number }) => ({
        start: (done: (result: { finished: boolean }) => void) =>
          native.fades.push({ delay: config.delay, end: () => done({ finished: true }) }),
        stop: () => {},
      }),
    },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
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
 * search that answers `hits`, or `answer` once it is given. `history` answers a task's history
 * read in place of the usual, by its key.
 */
async function phone(
  hits: unknown[] = [],
  { answer, history = {} }: { answer?: Promise<unknown>; history?: Record<string, unknown> } = {},
) {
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
  gateway.handlers["chat.history"] = (params) => {
    const key = (params as { sessionKey: string }).sessionKey;
    if (key in history) return history[key];
    return { messages: key === DISK ? DISK_HISTORY : PLAN_HISTORY, hasMore: false };
  };
  gateway.handlers["sessions.search"] = () => answer ?? { results: hits };
  // Pip's task is the one the harness opens: Otto's is not loaded on the phone yet.
  const { client } = await openTask({ gateway, key: PLAN });
  clients.push(client);
  await until(() => client.state.bots.length === 3);
  return { client, gateway };
}

/**
 * The app's runtime over the client: its counted holds, and its scrubbing with SECRET known.
 * `commands` is what the screens sent, `bridge` what reached the bridge session past the holds.
 */
function runtimeOf(client: ClawtrateClient) {
  const session = createBridgeSession(client);
  const commands: BridgeCommand[] = [];
  const bridge: BridgeCommand[] = [];
  const holds = countedHolds((command) => {
    bridge.push(command);
    return session.apply(command);
  });
  const secrets = createSecrets();
  secrets.learn("deviceToken:wss://test", JSON.stringify({ token: SECRET }));
  const runtime = {
    client,
    send: (command: BridgeCommand) => {
      commands.push(command);
      return holds.apply(command);
    },
    handOver: holds.handOver,
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    questions: createQuestionDrafts(client.store),
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
  } as unknown as Runtime;
  return { runtime, commands, bridge };
}

const scroll = { scrollTo: vi.fn(), scrollToEnd: vi.fn(), measureInWindow: () => {} };
const field = { blur: vi.fn(), focus: vi.fn() };
const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView" ? scroll : element.type === "TextInput" ? field : {};

const within = (runtime: Runtime, tree: ReactElement) =>
  createElement(
    RuntimeContext.Provider,
    { value: runtime },
    createElement(ThemeContext.Provider, { value: themeFor("dark") }, tree),
  );

async function mount(runtime: Runtime, tree: ReactElement) {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(within(runtime, tree), { createNodeMock });
  });
  shown.push(renderer);
  return renderer;
}

/**
 * Search over Home, drawn from the client's state; `cover` puts a place over it or takes it
 * away (Back). `ahead` moves core's connection, as a press reads it, before the screen has heard.
 */
async function searchOn(client: ClawtrateClient) {
  const made = runtimeOf(client);
  const ahead: { connection: ConnectionState | null } = { connection: null };
  const store = {
    get: () =>
      ahead.connection
        ? { ...client.store.get(), connection: ahead.connection }
        : client.store.get(),
    subscribe: client.store.subscribe,
  };
  const runtime = { ...made.runtime, client: { store } } as unknown as Runtime;
  const opened: SearchTarget[] = [];
  const cancelled: number[] = [];
  function Live({ covered }: { covered: boolean }) {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Search, {
      state,
      kept: null,
      now: AT + 120_000,
      covered,
      onCancel: () => void cancelled.push(1),
      onOpen: (target: SearchTarget) => void opened.push(target),
    });
  }
  const renderer = await mount(runtime, createElement(Live, { covered: false }));
  const cover = (covered: boolean) =>
    act(async () => renderer.update(within(runtime, createElement(Live, { covered }))));
  return { ...made, runtime, renderer, opened, cancelled, cover, ahead };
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
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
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
  it("opens with its field named Search, the keyboard up, and a centered hint", async () => {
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
    const hint = one(renderer, "search-empty");
    expect(textOf(hint)).toBe("Search bots, tasks, links and messages.");
    expect(hint.props.style).toMatchObject({ flex: 1, justifyContent: "center" });
    // The hint centres in the room the keyboard leaves, and moves with it (#2060).
    const padding = renderer.root.findByType(KeyboardPadding);
    expect(padding.findAll((node) => node === hint)).toHaveLength(1);
    await press(one(renderer, "search-cancel"));
    expect(cancelled).toEqual([1]);
  });

  it("filters bots and task titles at once, and asks for messages once typing pauses", async () => {
    const { client, gateway } = await phone([hit()]);
    const { renderer } = await searchOn(client);
    await type(renderer, "ott");
    expect(all(renderer, "search-empty")).toEqual([]);
    // The phone's own groups at once, and the gateway not asked yet.
    expect(options(renderer)).toEqual(["Bot Otto"]);
    // With a query typed, the results keep the keyboard's room too (#2209).
    const padding = renderer.root.findByType(KeyboardPadding);
    expect(padding.findAll((node) => node === one(renderer, "search-results"))).toHaveLength(1);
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
    const { client } = await phone([], { answer: answer.promise });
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

  it("F-693: draws matched task title text heavier than the rest of the title", async () => {
    const { client } = await phone();
    const { renderer } = await searchOn(client);
    await type(renderer, "full");

    const row = option(renderer, `task:${DISK}`);
    expect(row.props).toMatchObject({
      accessibilityRole: "button",
      accessibilityLabel: expect.stringMatching(/^Task Disk almost full, Otto(?:,|$)/),
    });
    const title = row.find(
      (node) => String(node.type) === "Text" && textOf(node) === "Disk almost full",
    );
    const match = title.find((node) => String(node.type) === "Text" && textOf(node) === "full");
    expect(Object.assign({}, ...title.props.style).fontFamily).toBe(FONTS.medium);
    expect(Object.assign({}, ...match.props.style).fontFamily).toBe(FONTS.strong);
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

  it("a second result of a task whose history is still loading keeps the task held for that load, and opens", async () => {
    const asked = hit({
      messageId: "u1",
      role: "user",
      timestamp: AT,
      snippet: "Is the disk full?",
    });
    const { client, gateway } = await phone([hit(), asked]);
    const read = gateway.handlers["chat.history"]!;
    let release = () => {};
    gateway.handlers["chat.history"] = (params) =>
      (params as { sessionKey: string }).sessionKey === DISK
        ? new Promise((resolve) => (release = () => resolve(read(params))))
        : read(params);
    const { renderer, opened, bridge } = await searchOn(client);
    await type(renderer, "cache");
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => all(renderer, `search-option-message:${DISK}:u1`).length === 1);
    await press(option(renderer, `message:${DISK}:b1`));
    await settle(() => client.state.transcripts[DISK]?.status === "loading");
    await press(option(renderer, `message:${DISK}:u1`));
    expect(bridge).not.toContainEqual({ type: "closeSession", key: DISK });
    await act(async () => release());
    await settle(() => opened.length === 1);
    expect(opened).toMatchObject([{ kind: "message", key: DISK, messageId: "u1" }]);
  });

  it("a history that loads before Search listens for it still opens the message", async () => {
    const { client } = await phone([hit()]);
    const { renderer, opened } = await searchOn(client);
    await type(renderer, "cache");
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => all(renderer, `search-option-message:${DISK}:b1`).length === 1);
    // Loaded within the press, before the screen has drawn "Opening…" and listens.
    await act(async () => {
      option(renderer, `message:${DISK}:b1`).props.onPress({ nativeEvent: {} });
      await until(() => client.state.transcripts[DISK]?.status === "ready");
    });
    await settle(() => opened.length === 1);
    expect(opened).toMatchObject([{ kind: "message", key: DISK, messageId: "b1" }]);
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

  it("a message its loaded history lacks says so, lets go of its task, and offers the task at its latest", async () => {
    const { client } = await phone([hit({ messageId: "gone-1" })]);
    const { renderer, opened, bridge } = await searchOn(client);
    await type(renderer, "cache");
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => all(renderer, `search-option-message:${DISK}:gone-1`).length === 1);
    await press(option(renderer, `message:${DISK}:gone-1`));
    await settle(() => all(renderer, "search-row-note").length === 1);
    expect(textOf(one(renderer, "search-row-note"))).toBe(
      "This message isn't in the conversation's loaded messages.",
    );
    expect(opened).toEqual([]);
    expect(bridge).toContainEqual({ type: "closeSession", key: DISK });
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

/** Search with `hits` found for `text`, once the gateway's answer is drawn. */
async function found(text: string, hits: unknown[], more: Parameters<typeof phone>[1] = {}) {
  const made = await phone(hits, more);
  const drawn = await searchOn(made.client);
  await type(drawn.renderer, text);
  await act(() => sleep(PAUSE_MS + 50));
  await settle(() => all(drawn.renderer, "search-group-messages").length === 1);
  return { ...made, ...drawn };
}
const MESSAGE = `message:${DISK}:b1`;

describe("the connection a row was drawn for", () => {
  it("a row drawn before core's connection changed to another gateway opens nothing", async () => {
    const { client, renderer, commands, opened, ahead } = await found("ott", [hit()]);
    const message = option(renderer, MESSAGE);
    const bot = option(renderer, "bot:otto");
    // Core points the host at another gateway; the screen hasn't heard of it yet.
    const now = client.state.connection;
    ahead.connection = { ...now, gatewayUrl: "wss://cabin.example", target: now.target + 1 };
    await press(message);
    await press(bot);
    expect(opened).toEqual([]);
    expect(commands.filter((command) => command.type === "openSession")).toEqual([]);
  });

  it("a message row needs the same connection; a bot row only the same gateway", async () => {
    const { client, renderer, commands, opened, ahead } = await found("ott", [hit()]);
    const message = option(renderer, MESSAGE);
    const bot = option(renderer, "bot:otto");
    ahead.connection = { ...client.state.connection, status: "reconnecting" };
    await press(message);
    expect(commands.filter((command) => command.type === "openSession")).toEqual([]);
    await press(bot);
    expect(opened).toEqual([{ kind: "bot", botId: "otto" }]);
  });
});

describe("Search's hold on the task it reads", () => {
  it("goes to the chat that opens the task, which then holds it alone", async () => {
    const { renderer, runtime, bridge, opened } = await found("cache", [hit()]);
    await press(option(renderer, MESSAGE));
    await settle(() => opened.length === 1);
    const touched = () => bridge.filter((command) => "key" in command && command.key === DISK);
    // The chat opens the task as it mounts: the hold Search handed over is its own.
    await act(async () => void (await runtime.send({ type: "openSession", key: DISK })));
    expect(touched()).toEqual([{ type: "openSession", key: DISK }]);
    // So once the chat lets go, with Search still in the stack, the task closes.
    await act(async () => void (await runtime.send({ type: "closeSession", key: DISK })));
    expect(touched()).toEqual([
      { type: "openSession", key: DISK },
      { type: "closeSession", key: DISK },
    ]);
  });

  it("is let go on Back when no chat took it", async () => {
    const { renderer, bridge, opened, cover } = await found("cache", [hit()]);
    await press(option(renderer, MESSAGE));
    await settle(() => opened.length === 1);
    await cover(true);
    expect(bridge).not.toContainEqual({ type: "closeSession", key: DISK });
    await cover(false);
    expect(bridge).toContainEqual({ type: "closeSession", key: DISK });
  });

  it("goes when another result takes the screen, and the message being read never opens", async () => {
    const history = deferred<unknown>();
    const { renderer, bridge, opened } = await found("ott", [hit()], {
      history: { [DISK]: history.promise },
    });
    await press(option(renderer, MESSAGE));
    expect(textOf(one(renderer, "search-row-note"))).toBe("Opening…");
    await press(option(renderer, "bot:otto"));
    expect(bridge).toContainEqual({ type: "closeSession", key: DISK });
    await act(async () => history.resolve({ messages: DISK_HISTORY, hasMore: false }));
    await act(() => sleep(50));
    expect(opened).toEqual([{ kind: "bot", botId: "otto" }]);
  });

  it("goes when the text changes, and the message being read never opens", async () => {
    const history = deferred<unknown>();
    const { renderer, bridge, opened } = await found("cache", [hit()], {
      history: { [DISK]: history.promise },
    });
    await press(option(renderer, MESSAGE));
    await type(renderer, "cache full");
    expect(bridge).toContainEqual({ type: "closeSession", key: DISK });
    await act(async () => history.resolve({ messages: DISK_HISTORY, hasMore: false }));
    await act(() => sleep(50));
    expect(opened).toEqual([]);
  });
});

describe("a message still being read", () => {
  it("never opens once core's connection is another, and its task is let go", async () => {
    const history = deferred<unknown>();
    const { client, renderer, bridge, opened, ahead } = await found("cache", [hit()], {
      history: { [DISK]: history.promise },
    });
    await press(option(renderer, MESSAGE));
    const now = client.state.connection;
    ahead.connection = { ...now, gatewayUrl: "wss://cabin.example", target: now.target + 1 };
    await act(async () => history.resolve({ messages: DISK_HISTORY, hasMore: false }));
    await act(() => sleep(50));
    expect(opened).toEqual([]);
    expect(bridge).toContainEqual({ type: "closeSession", key: DISK });
  });

  it("whose task leaves the list meanwhile says so in the list's words", async () => {
    const history = deferred<unknown>();
    const { gateway, renderer, opened } = await found("cache", [hit()], {
      history: { [DISK]: history.promise },
    });
    await press(option(renderer, MESSAGE));
    gateway.emit("sessions.changed", { sessionKey: DISK, agentId: "otto", reason: "deleted" });
    await act(async () => history.resolve({ messages: DISK_HISTORY, hasMore: false }));
    await settle(() => textOf(one(renderer, "search-row-note")) !== "Opening…");
    expect(textOf(one(renderer, "search-row-note"))).toBe(
      "This task is no longer in this device's task list.",
    );
    expect(opened).toEqual([]);
  });
});

describe("where a result opens", () => {
  it("Open the task at its latest opens no conversation that replaced the one searched", async () => {
    const { client, gateway, renderer, opened } = await found("cache", [
      hit({ messageId: "gone-1" }),
    ]);
    await press(option(renderer, `message:${DISK}:gone-1`));
    await settle(() => all(renderer, `search-option-message:${DISK}:gone-1:latest`).length === 1);
    const row = { key: DISK, agentId: "otto", sessionId: "s-new", label: "Disk almost full" };
    gateway.emit("sessions.changed", { ...row, sessionKey: DISK, updatedAt: 30 });
    await settle(() => client.state.tasksByBot.otto?.[0]?.sessionId === "s-new");
    await press(option(renderer, `message:${DISK}:gone-1:latest`));
    expect(textOf(one(renderer, "search-row-note"))).toBe(
      "This task's conversation was replaced since the search. Search again.",
    );
    expect(opened).toEqual([]);
  });

  it("a task not in this device's task list says so in the list's words, and isn't read", async () => {
    const other = "agent:otto:other";
    const history = {
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "Clear the transcode cache." }],
          timestamp: AT,
          __openclaw: { id: "o1", seq: 1 },
        },
      ],
      hasMore: false,
    };
    const { renderer, commands, opened } = await found(
      "cache",
      [hit({ sessionKey: other, sessionId: "s-other", messageId: "o1" })],
      { history: { [other]: history } },
    );
    await press(option(renderer, `message:${other}:o1`));
    expect(textOf(one(renderer, "search-row-note"))).toBe(
      "This task isn't in this device's task list, which keeps up to 500 tasks.",
    );
    expect(opened).toEqual([]);
    expect(commands).not.toContainEqual({ type: "openSession", key: other });
  });
});

describe("what VoiceOver hears with no results", () => {
  it("is scrubbed of a credential the query holds", async () => {
    const { client } = await phone();
    const { renderer } = await searchOn(client);
    await type(renderer, `zz ${SECRET}`);
    await act(() => sleep(PAUSE_MS + SAY_AFTER_MS + 100));
    await settle(() => native.announced.length > 0);
    expect(native.announced).toEqual([`No results for “zz ${REDACTED}”.`]);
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

  type At = { messageId: string; said: string } | null;
  /**
   * The chat on Otto's task, opened at its reply, laid out 600 points tall over 3,000: the view
   * and its content first, or its rows first. `then` runs in the same moment, before the next
   * frame, with a way to open the chat at another message.
   */
  async function openedAt(
    order: "view first" | "rows first" | "view last" | "content a frame late" = "view first",
    then: (renderer: ReactTestRenderer, openAt: (at: At) => void) => void = () => {},
  ) {
    const { client } = await phone();
    const { runtime } = runtimeOf(client);
    function Live({ at }: { at: At }) {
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
    const renderer = await mount(
      runtime,
      createElement(Live, { at: { messageId: "b1", said: SAID } }),
    );
    const openAt = (at: At) => renderer.update(within(runtime, createElement(Live, { at })));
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
    const view = () => {
      one(renderer, "transcript").props.onLayout(layout(0, 600));
      one(renderer, "transcript").props.onContentSizeChange(390, 3_000);
    };
    const rows = () => {
      body.props.onLayout(layout(60, 2_900));
      row.props.onLayout(layout(1_500, 120));
    };
    await act(async () => {
      if (order === "view first") {
        view();
        rows();
      } else if (order === "rows first") {
        rows();
        view();
      } else if (order === "view last") {
        rows();
        one(renderer, "transcript").props.onContentSizeChange(390, 3_000);
        one(renderer, "transcript").props.onLayout(layout(0, 600));
      } else {
        one(renderer, "transcript").props.onLayout(layout(0, 600));
        rows();
      }
      then(renderer, openAt);
    });
    if (order === "content a frame late") {
      await act(() => sleep(5));
      await act(async () => one(renderer, "transcript").props.onContentSizeChange(390, 3_000));
    }
    await act(() => sleep(5));
    return { renderer, row };
  }
  const moves = () => scroll.scrollTo.mock.calls.map(([to]) => to);
  const REVEAL = { y: 60 + 1_500 + 120 + S["space-2"] - 600, animated: false };

  it("jumps once its row, the view and the content have each reported, whichever comes last", async () => {
    const { renderer } = await openedAt("rows first");
    expect(moves()).toEqual([REVEAL]);
    expect(all(renderer, "message-ring")).toHaveLength(1);
    expect(native.announced).toEqual([SAID]);
  });

  it("waits for the content to report, however late, before it jumps", async () => {
    await openedAt("content a frame late");
    expect(moves()).toEqual([REVEAL]);
  });

  it("jumps when the view is the last to report", async () => {
    await openedAt("view last");
    expect(moves()).toEqual([REVEAL]);
  });

  it("drops a jump still queued when the chat closes", async () => {
    await openedAt("view first", (renderer) => {
      renderer.unmount();
      shown.splice(shown.indexOf(renderer), 1);
    });
    expect(moves()).toEqual([]);
    expect(native.announced).toEqual([]);
  });

  it("drops a jump still queued when another message is opened", async () => {
    const { renderer } = await openedAt("view first", (_, openAt) =>
      openAt({ messageId: "u1", said: "Opened Disk almost full, at the user message" }),
    );
    expect(moves()).toEqual([]);
    expect(all(renderer, "message-ring")).toEqual([]);
    expect(native.announced).toEqual([]);
  });

  it("leaves the reader where they are after a drag that came before the content reported", async () => {
    const { renderer } = await openedAt("content a frame late", (drawn) =>
      one(drawn, "transcript").props.onScrollBeginDrag(),
    );
    expect(moves()).toEqual([]);
    expect(all(renderer, "message-ring")).toEqual([]);
    expect(native.announced).toEqual([]);
  });

  it("brings the message into view by the smallest scroll, rings it, says where, and goes to it", async () => {
    const { renderer } = await openedAt();
    expect(moves()).toEqual([REVEAL]);
    expect(60 + 1_500).toBeGreaterThan(60 + 1_500 + 120 + S["space-2"] - 600);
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
