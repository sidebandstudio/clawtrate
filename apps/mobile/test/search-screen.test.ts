// Search on iPhone, rendered (docs/design/search.md, sections 9, 11 and 12): the screen drawn
// from core's state (fixtures/plain-state.ts), its search and its reads of a task answered as
// core answers them, and a task's chat opened at the message a result names. React Native's components are host elements
// that keep their props, as in held-bots.test.ts; a control is found as VoiceOver finds it, by
// its role and name, or by its test id as the Simulator checks do. The screen's field, groups,
// spoken counts, matched words, Bots scope and scrubbing are in engine-search.test.ts, on the
// engine.

import {
  AttachmentStore,
  parseRoutine,
  type BridgeCommand,
  type BridgeResultFor,
  type ConnectionState,
  type Task,
  type TranscriptItem,
} from "@clawtrate/core";
import { NotAvailable } from "@clawtrate/engine-client";
import type { NativeStackNavigationOptions } from "@react-navigation/native-stack";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connected, plainBot, plainClient, type PlainClient } from "./fixtures/plain-state.ts";
import { said, task, transcript } from "./fixtures/run-model.ts";
import { deferred, memoryStorage, sleep, until } from "./fixtures/waits.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";
import { findIn } from "../../../packages/ui/src/search/match.ts";
import { PAUSE_MS, SAY_AFTER_MS } from "../../../packages/ui/src/search/rules.ts";
import { createAttached } from "../src/attached.ts";
import { Composer } from "../src/components/Composer.tsx";
import { historyStamps } from "../src/bot-files.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { NavBarScreen, type NavBarScreenValue } from "../src/components/NavBar.tsx";
import { createArrangements } from "../src/arrangements.ts";
import { createDrafts } from "../src/drafts.ts";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { countedHolds } from "../src/holds.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { createQuestionDrafts } from "../src/question-drafts.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat, RING_MS } from "../src/screens/Chat.tsx";
import { Search, type SearchTarget } from "../src/screens/Search.tsx";
import { S, ThemeContext, themeFor } from "../src/theme/index.ts";

vi.mock("../../../packages/ui/src/search/match.ts", { spy: true });

const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  activity: new Set<(status: string) => void>(),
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
    AppState: {
      ...motion.AppState,
      addEventListener: (_: string, fn: (status: string) => void) => {
        native.activity.add(fn);
        return { remove: () => native.activity.delete(fn) };
      },
    },
    Easing: motion.Easing,
    Animated: { ...motion.Animated, View: "Animated.View" },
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
vi.mock("react-native-reanimated", async (load) => {
  let ended: ((finished: boolean) => void) | undefined;
  return {
    ...(await load()),
    withTiming: (to: number, _config?: object, done?: (finished: boolean) => void) => {
      ended = done;
      return to;
    },
    withDelay: (delay: number, animation: number) => {
      const done = ended;
      native.fades.push({ delay, end: () => done?.(true) });
      return animation;
    },
  };
});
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

const SECRET = "device-token-7f3a9c2e";
const DISK = "agent:otto:disk";
const PLAN = "agent:pip:plan";
const AT = Date.UTC(2026, 10, 16, 14, 0);
const DISK_HISTORY = [
  said("user", "u1:0", "Is the disk full?", { timestamp: AT, messageId: "u1" }),
  said(
    "assistant",
    "b1:1",
    [{ kind: "text", text: "Yes. Clear the transcode cache.", messageId: "b1" }],
    {
      timestamp: AT + 60_000,
      messageId: "b1",
      runless: true,
    },
  ),
];

const PLAN_HISTORY = [said("user", "p1:0", "Plan the week", { timestamp: AT, messageId: "p1" })];

beforeEach(() => {
  native.window.fontScale = 1;
  native.announced = [];
  native.focused = [];
  native.reduceMotion = false;
  native.fades = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
afterEach(() => vi.unstubAllGlobals());
afterEach(() => void vi.useRealTimers());
const shown: ReactTestRenderer[] = [];
const clients: PlainClient[] = [];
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
 * Otto and Pip, a task each, and the connection's own bot, which F-562 leaves out; a message
 * search that answers `hits`, or `answer` once it is given; and a task's history read as core
 * reads it once the task is opened, `history` in place of the usual, by its key, once it settles.
 * Pip's task is the one already open: Otto's is not loaded on the phone yet.
 */
async function phone(
  hits: unknown[] = [],
  {
    answer,
    history = {},
    cached = {},
  }: {
    answer?: Promise<unknown>;
    history?: Record<string, Promise<TranscriptItem[]>>;
    /** What the phone still has of a task from before, shown behind until its history comes. */
    cached?: Record<string, TranscriptItem[]>;
  } = {},
) {
  const client = plainClient(
    connected({
      bots: [
        plainBot("main", "Juniper", { isDefault: true }),
        plainBot("otto", "Otto"),
        plainBot("pip", "Pip"),
      ],
      tasksByBot: {
        otto: [
          task({
            key: DISK,
            botId: "otto",
            sessionId: "s-disk",
            title: "Disk almost full",
            updatedAt: 20,
          }),
        ],
        pip: [
          task({
            key: PLAN,
            botId: "pip",
            sessionId: "s-plan",
            title: "Plan the week",
            updatedAt: 10,
          }),
        ],
      },
      transcripts: { [PLAN]: transcript(PLAN, PLAN_HISTORY) },
    }),
  );
  clients.push(client);
  /** Opens `key`: its history is read, and is ready once it comes. */
  const open = (key: string) => {
    if (client.state.transcripts[key]?.status === "ready") return;
    const kept = cached[key];
    client.store.update((now) => ({
      ...now,
      transcripts: {
        ...now.transcripts,
        [key]: kept
          ? { ...transcript(key, kept), behind: true }
          : transcript(key, [], { status: "loading" }),
      },
    }));
    void Promise.resolve(history[key] ?? (key === DISK ? DISK_HISTORY : PLAN_HISTORY)).then(
      (items) =>
        client.transcript(key, ({ behind: _, ...now }) => ({ ...now, status: "ready", items })),
    );
  };
  const session = async (command: BridgeCommand): Promise<unknown> => {
    if (command.type === "searchFiles")
      return { status: "searched", botId: command.botId, paths: [], truncated: false, returned: 0 };
    if (command.type === "searchMessages")
      return (
        answer ?? {
          hits: [...hits],
          titles: {},
          truncated: false,
          indexing: false,
          archivedExcluded: 0,
        }
      );
    if (command.type === "openSession") open(command.key);
    return undefined;
  };
  return { client: Object.assign(client, { session }) };
}
type SearchClient = Awaited<ReturnType<typeof phone>>["client"];

/**
 * The app's runtime over the client: its counted holds, and its scrubbing with SECRET known.
 * `commands` is what the screens sent, `bridge` what reached the session past the holds.
 */
function runtimeOf(client: SearchClient) {
  const commands: BridgeCommand[] = [];
  const bridge: BridgeCommand[] = [];
  const holds = countedHolds(<C extends BridgeCommand>(command: C) => {
    bridge.push(command);
    return client.session(command) as Promise<BridgeResultFor<C>>;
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
    arrangements: createArrangements({ get: () => null, set: () => {} }),
    drafts: createDrafts(memoryStorage(), client.store),
    questions: createQuestionDrafts(client.store),
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
  } as unknown as Runtime;
  return { runtime, commands, bridge, secrets };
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
async function searchOn(client: SearchClient, bar?: NavBarScreenValue) {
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
      seen: {},
      besideChat: !bar,
      kept: null,
      now: AT + 120_000,
      covered,
      onCancel: () => void cancelled.push(1),
      onOpen: (target: SearchTarget) => void opened.push(target),
    });
  }
  const page = (covered: boolean) =>
    bar
      ? createElement(NavBarScreen.Provider, { value: bar }, createElement(Live, { covered }))
      : createElement(Live, { covered });
  const renderer = await mount(runtime, page(false));
  const cover = (covered: boolean) =>
    act(async () => renderer.update(within(runtime, page(covered))));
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
const type = (renderer: ReactTestRenderer, text: string) =>
  act(async () => one(renderer, "search-field").props.onChangeText(text));
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const settle = (check: () => boolean) => act(() => until(check));
const option = (renderer: ReactTestRenderer, key: string) => one(renderer, `search-option-${key}`);

const hit = (over: Record<string, unknown> = {}) => ({
  sessionKey: DISK,
  sessionId: "s-disk",
  botId: "otto",
  messageId: "b1",
  role: "assistant",
  timestamp: AT + 60_000,
  snippet: "Clear the transcode cache.",
  ...over,
});

it("#8458: Search continues through equal-time messages across three bots and counts them only at the end", async () => {
  const { client } = await phone();
  const hits = ["otto", "pip", "fern"].flatMap((botId, i) =>
    Array.from({ length: i ? 70 : 60 }, (_, n) =>
      hit({ botId, messageId: String(999 - i * 100 - n) }),
    ),
  );
  const session = client.session;
  let fail = true;
  vi.spyOn(client, "session").mockImplementation(async (command) => {
    if (command.type !== "searchMessages") return session(command);
    const { after, readsOn } = command;
    const start = after
      ? hits.findIndex((row) => row.messageId === after.id && row.timestamp === after.at) + 1
      : 0;
    if (start && fail) {
      fail = false;
      throw new Error("Read interrupted");
    }
    const page = hits.slice(start, start + 25);
    const truncated = start + page.length < hits.length;
    const last = page.at(-1)!;
    return {
      hits: page,
      titles: {},
      indexing: false,
      archivedExcluded: 0,
      truncated,
      ...(truncated && readsOn && { searchedTo: { at: last.timestamp, id: last.messageId } }),
    };
  });
  const { renderer } = await searchOn(client);
  await act(async () =>
    renderer.root.findByType("Picker" as never).props.onSelectionChange("messages"),
  );
  await type(renderer, "transcode");
  await settle(() => all(renderer, "search-option-messages:older").length === 1);
  const group = () => textOf(one(renderer, "search-group-messages"));
  expect(group()).toContain("Search older messages");
  expect(group()).not.toContain("Show all");
  expect(group()).toContain("25+");
  await settle(() => native.announced.some((line) => line.startsWith("At least 25 results")));
  hits.unshift(hit({ messageId: "later" }));
  await press(option(renderer, "messages:older"));
  expect(group()).toContain("Show all 200 messages");
  await press(option(renderer, "messages:all"));
  expect(startsWith(renderer, "search-option-message:").map((row) => row.props.testID)).toEqual(
    hits.slice(1).map(({ messageId }) => `search-option-message:${DISK}:${messageId}`),
  );
  await act(async () =>
    client.transcript(PLAN, (chat) => ({
      ...chat,
      items: [...chat.items, said("user", "later", "transcode", { messageId: "later" })],
    })),
  );
  await settle(() => startsWith(renderer, "search-option-message:").length === 201);
});

it.each(["covered", "background"])(
  "#8458: Search catches up after being %s without pushing away the fifth row",
  async (away) => {
    const hits = Array.from({ length: 5 }, (_, i) => hit({ messageId: String(i) }));
    const { client } = await phone(hits);
    const { renderer, cover, commands } = await searchOn(client);
    const hide = (hidden: boolean) =>
      away === "covered"
        ? cover(hidden)
        : act(async () => {
            for (const change of native.activity) change(hidden ? "background" : "active");
          });
    const rows = () => startsWith(renderer, "search-option-message:");
    await act(async () =>
      renderer.root.findByType("Picker" as never).props.onSelectionChange("messages"),
    );
    await type(renderer, "transcode");
    await settle(() => rows().length === 5);
    await hide(true);
    hits.unshift(hit({ messageId: "new" }));
    await act(async () =>
      client.transcript(PLAN, (chat) => ({
        ...chat,
        items: [...chat.items, said("user", "new", "transcode")],
      })),
    );
    await act(() => sleep(PAUSE_MS + 50));
    expect(commands.filter((c) => c.type === "searchMessages")).toHaveLength(1);
    await hide(false);
    await settle(() => rows().length === 6);
    expect(rows().at(-1)!.props.testID).toBe(`search-option-message:${DISK}:4`);
  },
);

it("#8288: one title scan per key, scrubbing 1,500 chats only when needed", async () => {
  const { client } = await phone();
  const tasks = Array.from({ length: 1500 }, (_, i) =>
    task({ key: `agent:otto:${i}`, botId: "otto", title: `Project ${i}` }),
  );
  client.store.update((state) => ({ ...state, tasksByBot: { otto: tasks } }));
  const { renderer, runtime, secrets } = await searchOn(client);
  // The typing pause draws Search again, so a slow machine would count its scan with the key's.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const scrub = vi.spyOn(runtime, "redactExcerpt");
  const scan = vi.mocked(findIn);
  const key = async (text: string, scrubs: number) => {
    scan.mockClear();
    scrub.mockClear();
    await type(renderer, text);
    expect(scan.mock.calls.filter(([name]) => name.startsWith("Project "))).toHaveLength(1500);
    expect(scrub.mock.calls.filter(([name]) => name.startsWith("Project "))).toHaveLength(scrubs);
  };
  await key("p", 1500);
  expect(startsWith(renderer, "search-option-task:")).toHaveLength(3);
  await key("px", 0);
  expect(startsWith(renderer, "search-option-task:")).toHaveLength(0);
  await key("pr", 0);

  scrub.mockClear();
  const first = tasks[0]!.key;
  await act(async () =>
    client.task("otto", first, (row) => ({ ...row, title: "Project private-value" })),
  );
  expect(scrub.mock.calls).toEqual([["Project private-value"]]);
  const title = () => textOf(option(renderer, `task:${first}`));
  expect(title()).toContain("private-value");
  secrets.learn("connection", JSON.stringify({ token: "private-value" }));
  await key("pro", 1500);
  expect(title()).toContain(REDACTED);
  expect(JSON.stringify(renderer.toJSON())).not.toContain("private-value");

  await act(async () =>
    client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, target: state.connection.target + 1 },
    })),
  );
  expect(one(renderer, "search-field").props.value).toBe("");
  expect(startsWith(renderer, "search-option-task:")).toHaveLength(0);
  await key("p", 1500);
});

const maps = parseRoutine({
  id: "one",
  agentId: "otto",
  name: "Maps",
  enabled: false,
  schedule: { kind: "cron", expr: "0 8 * * *" },
  sessionTarget: "isolated",
  payload: { kind: "agentTurn", message: "Read the atlas." },
})!;

it("#8228: Search waits for this connection's list once, retries a failure and says what was omitted", async () => {
  const { client } = await phone();
  client.store.update((state) => ({
    ...state,
    connection: { ...state.connection, engine: true },
    routines: { ...state.routines, status: "loaded", listedOn: 0, routines: [maps] },
  }));
  const session = client.session;
  const held = deferred<void>();
  let failed = false;
  vi.spyOn(client, "session").mockImplementation(async (command) => {
    if (command.type !== "refreshRoutines") return session(command);
    await held.promise;
    client.store.update((state) => ({
      ...state,
      routines: failed
        ? { ...state.routines, status: "loaded", listedOn: state.connection.hello, omitted: 7 }
        : { ...state.routines, status: "error", error: "busy" },
    }));
    failed = true;
  });
  const { renderer, commands } = await searchOn(client);
  const reads = () => commands.filter((c) => c.type === "refreshRoutines");
  expect(reads()).toHaveLength(1);
  await type(renderer, "maps");
  await settle(() => commands.some((c) => c.type === "searchMessages"));
  expect(startsWith(renderer, "search-option-routine:")).toEqual([]);
  expect(textOf(one(renderer, "search-status"))).toContain("Searching");
  await act(async () => held.resolve());
  expect(textOf(one(renderer, "search-group-routines"))).toContain("Couldn't refresh routines.");
  await press(option(renderer, "routines:retry"));
  expect(textOf(option(renderer, "routine:one"))).toContain("Maps");
  await type(renderer, "atlas");
  expect(startsWith(renderer, "search-option-routine:")).toEqual([]);
  expect(textOf(one(renderer, "search-group-routines"))).toContain(
    "7 more routines than Clawtrate keeps. Choose a bot to see all of its routines.",
  );
  expect(reads()).toHaveLength(2);
  expect(commands.some((c) => c.type === "searchRoutines")).toBe(false);
});

it("#8228: an older engine says which searches are unavailable without retrying each bot", async () => {
  const { client } = await phone();
  client.store.update((state) => ({ ...state, connection: { ...state.connection, engine: true } }));
  const session = client.session;
  vi.spyOn(client, "session").mockImplementation(async (command) => {
    if (command.type === "searchFiles" || command.type === "refreshRoutines")
      throw new NotAvailable();
    return session(command);
  });
  const { renderer, commands } = await searchOn(client);
  await type(renderer, "disk");
  await settle(() =>
    all(renderer, "search-status").some((node) =>
      textOf(node).includes("File search isn't available yet."),
    ),
  );
  expect(textOf(one(renderer, "search-status"))).toContain("Routines aren't available yet.");
  expect(commands.filter((c) => c.type === "searchFiles")).toHaveLength(1);
  expect(startsWith(renderer, "search-option-")).toEqual([option(renderer, "task:" + DISK)]);
});

it("#8228: Back keeps file matches and only listed bots count toward Show all for routines and files", async () => {
  const { client } = await phone();
  client.store.update((state) => ({
    ...state,
    connection: { ...state.connection, engine: true },
    routines: {
      ...state.routines,
      status: "loaded",
      listedOn: state.connection.hello,
      routines: [
        maps,
        { ...maps, id: "private", botId: "main" },
        ...["two", "three", "four"].map((id) => ({ ...maps, id, name: "Maps " + id })),
      ],
    },
  }));
  const session = client.session;
  let fail = true;
  const calls = vi.spyOn(client, "session").mockImplementation(async (command) => {
    if (command.type === "searchFiles") {
      if (command.botId === "pip" && fail) throw new Error("folder busy");
      const paths =
        command.botId === "otto" ? ["a", "b", "c", "d"].map((name) => `maps/${name}.pdf`) : [];
      return {
        status: "searched",
        botId: command.botId,
        paths,
        returned: paths.length,
        truncated: paths.length > 0,
      };
    }
    return session(command);
  });
  const { renderer, opened, cover, ahead } = await searchOn(client);
  await type(renderer, "maps");
  await settle(() => all(renderer, "search-option-files:retry:pip").length === 1);
  expect(startsWith(renderer, "search-option-file:")).toHaveLength(3);
  expect(textOf(one(renderer, "search-group-files"))).toContain(
    "Not all of Otto's files were searched.",
  );
  expect(textOf(one(renderer, "search-group-files"))).toContain("folder busy");
  expect(all(renderer, "search-option-routine:private")).toEqual([]);
  expect(textOf(option(renderer, "routine:one"))).toContain("Otto · Off");
  fail = false;
  await press(option(renderer, "files:retry:pip"));
  expect(calls.mock.calls.flatMap(([c]) => (c.type === "searchFiles" ? [c.botId] : []))).toEqual([
    "otto",
    "pip",
    "pip",
  ]);
  expect(textOf(option(renderer, "routines:all"))).toBe("Show all 4 routines");
  expect(textOf(option(renderer, "files:all"))).toBe("Show all 4 files");
  expect(
    calls.mock.calls.some(([c]) => c.type === "refreshRoutines" || c.type === "searchRoutines"),
  ).toBe(false);
  await press(option(renderer, "routines:all"));
  await press(option(renderer, "files:all"));
  await press(option(renderer, "file:otto:maps/d.pdf"));
  await cover(true);
  await cover(false);
  expect(one(renderer, "search-field").props.value).toBe("maps");
  expect(startsWith(renderer, "search-option-file:")).toHaveLength(4);
  await press(option(renderer, "routine:two"));
  ahead.connection = { ...client.state.connection, hello: 2 };
  await press(option(renderer, "routine:one"));
  await press(option(renderer, "file:otto:maps/a.pdf"));
  expect(opened).toEqual([
    { kind: "file", botId: "otto", path: "maps/d.pdf" },
    { kind: "routine", botId: "otto", id: "two" },
  ]);
  await act(async () =>
    client.store.update((state) => ({ ...state, bots: state.bots.filter((b) => b.id !== "otto") })),
  );
  expect(all(renderer, "search-group-files")).toEqual([]);
  expect(all(renderer, "search-group-routines")).toEqual([]);
});

it("#8228: the next file batch waits for a tap and leaves out bots hidden since the first batch", async () => {
  const { client } = await phone();
  client.store.update((state) => ({
    ...state,
    showGatewayBot: true,
    bots: [...Array.from({ length: 9 }, (_, i) => plainBot(String(i), `Bot ${i}`)), state.bots[0]!],
  }));
  const { renderer, commands } = await searchOn(client);
  await type(renderer, "maps");
  await settle(() => all(renderer, "search-option-files:next").length === 1);
  const files = () => commands.flatMap((c) => (c.type === "searchFiles" ? [c.botId] : []));
  expect(files()).toHaveLength(8);
  await act(async () => client.store.update((state) => ({ ...state, showGatewayBot: false })));
  expect(textOf(option(renderer, "files:next"))).toContain("next 1 ");
  await press(option(renderer, "files:next"));
  expect(files()).toEqual(client.state.bots.slice(0, 9).map((bot) => bot.id));
});

it("#8228: a scope change, new words and closing Search drop outstanding file searches", async () => {
  const { client } = await phone();
  const session = client.session;
  const held = deferred<unknown>();
  vi.spyOn(client, "session").mockImplementation((command) =>
    command.type === "searchFiles" ? held.promise : session(command),
  );
  const { renderer, commands } = await searchOn(client);
  const files = () => commands.filter((c) => c.type === "searchFiles");
  const choose = (scope: string) =>
    act(async () => renderer.root.findByType("Picker" as never).props.onSelectionChange(scope));
  await type(renderer, "a");
  await settle(() => commands.some((c) => c.type === "searchMessages"));
  expect(files()).toHaveLength(0);
  await type(renderer, "ab");
  await settle(() => files().length === 1);
  await choose("messages");
  await choose("all");
  expect(files()).toHaveLength(2);
  await type(renderer, "abc");
  await settle(() => files().length === 3);
  await act(async () => renderer.unmount());
  held.resolve({
    status: "searched",
    botId: "otto",
    paths: ["ab.txt"],
    returned: 1,
    truncated: false,
  });
  await act(async () => {});
  expect(files()).toHaveLength(3);
  expect(commands.filter((c) => c.type === "endFileSearches")).toHaveLength(3);
});

it("#7785: Search opens a saved app without its bot and shows more matches in All", async () => {
  const { client } = await phone();
  client.store.set({
    ...client.store.get(),
    bots: [],
    tasksByBot: {},
    apps: Array.from({ length: 5 }, (_, i) => ({
      id: String(i),
      name: `List ${i}`,
      botId: "",
      taskId: null,
      saved: i !== 0,
      icon: "cart",
      tint: "green",
      pinnedAt: null,
      openedAt: null,
      version: 1,
      proposed: null,
      changed: 0,
      updatedAt: i,
    })),
  });
  const { renderer, opened } = await searchOn(client);
  expect(textOf(one(renderer, "search-empty"))).toContain("apps");
  await type(renderer, "list");
  await press(option(renderer, "apps:all"));
  expect(startsWith(renderer, "search-option-app:")).toHaveLength(4);
  const result = option(renderer, "app:4");
  expect(result.props.accessibilityLabel).toBe("App List 4");
  await press(result);
  expect(opened).toEqual([{ kind: "app", id: "4" }]);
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
        query: "cache",
        said: expect.stringMatching(/^Opened Disk almost full, at Otto's reply of .+/),
      },
    ]);
    // Back on Search, the row is as it was: nothing says it is opening.
    expect(all(renderer, "search-row-note")).toEqual([]);
  });

  it.each([false, true])(
    "#5913: Search loads a hit above a short first page unless covered (covered: %s)",
    async (covered) => {
      const { client } = await phone([hit()]);
      client.store.update((now) => ({
        ...now,
        connection: { ...now.connection, engine: true },
        transcripts: {
          ...now.transcripts,
          [DISK]: transcript(
            DISK,
            [said("user", "u2:2", "Next", { timestamp: AT + 60_000, messageId: "u2" })],
            { hasMore: true },
          ),
        },
      }));
      const page = Promise.withResolvers<void>();
      let reads = 0;
      const send = client.session;
      client.session = async (command) => {
        if (command.type === "loadEarlier") {
          reads++;
          await page.promise;
          client.transcript(DISK, (now) => ({
            ...now,
            items: [
              ...(reads === 1
                ? [said("user", "u3:1", "Before", { timestamp: AT + 60_000, messageId: "u3" })]
                : DISK_HISTORY),
              ...now.items,
            ],
            hasMore: reads === 1,
          }));
        }
        return send(command);
      };
      const { renderer, opened, cover } = await searchOn(client);
      await type(renderer, "cache");
      await act(() => sleep(PAUSE_MS + 50));
      await settle(() => all(renderer, `search-option-message:${DISK}:b1`).length === 1);
      await press(option(renderer, `message:${DISK}:b1`));
      if (covered) await cover(true);
      await act(async () => page.resolve());
      if (covered) await cover(false);
      expect(reads).toBe(covered ? 1 : 2);
      expect(opened).toMatchObject(
        covered ? [] : [{ kind: "message", key: DISK, messageId: "b1" }],
      );
    },
  );

  it("a second result of a task whose history is still loading keeps the task held for that load, and opens", async () => {
    const asked = hit({
      messageId: "u1",
      role: "user",
      timestamp: AT,
      snippet: "Is the disk full?",
    });
    const history = deferred<TranscriptItem[]>();
    const { client } = await phone([hit(), asked], { history: { [DISK]: history.promise } });
    const release = () => history.resolve(DISK_HISTORY);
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

  it("#5956: in a chat the phone still has from before, waits for its first fresh page before saying the message isn't there", async () => {
    const history = deferred<TranscriptItem[]>();
    const { client } = await phone([hit()], {
      history: { [DISK]: history.promise },
      cached: { [DISK]: DISK_HISTORY.slice(0, 1) },
    });
    const { renderer, opened } = await searchOn(client);
    await type(renderer, "cache");
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => all(renderer, `search-option-message:${DISK}:b1`).length === 1);
    await press(option(renderer, `message:${DISK}:b1`));
    await settle(() => client.state.transcripts[DISK]?.behind === true);
    await act(() => sleep(20));
    expect(all(renderer, "search-row-note").map(textOf)).not.toContain(
      "This message isn't in the conversation's loaded messages.",
    );
    expect(opened).toEqual([]);
    await act(async () => history.resolve(DISK_HISTORY));
    await settle(() => opened.length === 1);
    expect(opened).toMatchObject([{ kind: "message", key: DISK, messageId: "b1" }]);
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

/** Search with `hits` found for `text`, once the answer is drawn. */
async function found(text: string, hits: unknown[], more: Parameters<typeof phone>[1] = {}) {
  const made = await phone(hits, more);
  const drawn = await searchOn(made.client);
  await type(drawn.renderer, text);
  await act(() => sleep(PAUSE_MS + 50));
  await settle(() => all(drawn.renderer, "search-group-messages").length === 1);
  return { ...made, ...drawn };
}
const MESSAGE = `message:${DISK}:b1`;

describe("a message row", () => {
  it("F-732: gives way at the task's title, and keeps who sent it and when whole", async () => {
    const { renderer } = await found("disk", [
      hit({ messageId: "u1", role: "user", timestamp: AT, snippet: "Is the disk full?" }),
    ]);
    const sender = one(renderer, `search-sender-message:${DISK}:u1`);
    expect(textOf(sender)).toMatch(/^ · You to Otto · .+/);
    expect(sender.props.numberOfLines).toBe(1);
    expect(sender.props.style.flat(Infinity)).toContainEqual({ flexShrink: 0, maxWidth: "100%" });
    const title = sender.parent!.parent!.findAll((node) => String(node.type) === "Text")[0]!;
    expect(textOf(title)).toBe("Disk almost full");
    expect(title.props.numberOfLines).toBe(1);
    expect(title.props.style.flat(Infinity)).toContainEqual({ flexShrink: 1 });
  });
});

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
    const history = deferred<TranscriptItem[]>();
    const { renderer, bridge, opened } = await found("ott", [hit()], {
      history: { [DISK]: history.promise },
    });
    await press(option(renderer, MESSAGE));
    expect(textOf(one(renderer, "search-row-note"))).toBe("Opening…");
    await press(option(renderer, "bot:otto"));
    expect(bridge).toContainEqual({ type: "closeSession", key: DISK });
    await act(async () => history.resolve(DISK_HISTORY));
    await act(() => sleep(50));
    expect(opened).toEqual([{ kind: "bot", botId: "otto" }]);
  });

  it("goes when the text changes, and the message being read never opens", async () => {
    const history = deferred<TranscriptItem[]>();
    const { renderer, bridge, opened } = await found("cache", [hit()], {
      history: { [DISK]: history.promise },
    });
    await press(option(renderer, MESSAGE));
    await type(renderer, "cache full");
    expect(bridge).toContainEqual({ type: "closeSession", key: DISK });
    await act(async () => history.resolve(DISK_HISTORY));
    await act(() => sleep(50));
    expect(opened).toEqual([]);
  });

  it("#8288: goes when Bots is chosen, and the message being read never opens", async () => {
    const history = deferred<TranscriptItem[]>();
    const { renderer, bridge, opened } = await found("cache", [hit()], {
      history: { [DISK]: history.promise },
    });
    await press(option(renderer, MESSAGE));
    await act(async () => one(renderer, "search-scopes").props.onSelectionChange("bots"));
    expect(bridge).toContainEqual({ type: "closeSession", key: DISK });
    await act(async () => history.resolve(DISK_HISTORY));
    await act(() => sleep(50));
    expect(opened).toEqual([]);
  });
});

describe("a message still being read", () => {
  it("never opens once core's connection is another, and its task is let go", async () => {
    const history = deferred<TranscriptItem[]>();
    const { client, renderer, bridge, opened, ahead } = await found("cache", [hit()], {
      history: { [DISK]: history.promise },
    });
    await press(option(renderer, MESSAGE));
    const now = client.state.connection;
    ahead.connection = { ...now, gatewayUrl: "wss://cabin.example", target: now.target + 1 };
    await act(async () => history.resolve(DISK_HISTORY));
    await act(() => sleep(50));
    expect(opened).toEqual([]);
    expect(bridge).toContainEqual({ type: "closeSession", key: DISK });
  });

  it("whose task leaves the list meanwhile says so in the list's words", async () => {
    const history = deferred<TranscriptItem[]>();
    const { client, renderer, opened } = await found("cache", [hit()], {
      history: { [DISK]: history.promise },
    });
    await press(option(renderer, MESSAGE));
    // The task is deleted elsewhere.
    await act(async () =>
      client.store.update((now) => ({ ...now, tasksByBot: { ...now.tasksByBot, otto: [] } })),
    );
    await act(async () => history.resolve(DISK_HISTORY));
    await settle(() => textOf(one(renderer, "search-row-note")) !== "Opening…");
    expect(textOf(one(renderer, "search-row-note"))).toBe(
      "This task is no longer in this device's task list.",
    );
    expect(opened).toEqual([]);
  });
});

describe("where a result opens", () => {
  it("Open the task at its latest opens no conversation that replaced the one searched", async () => {
    const { client, renderer, opened } = await found("cache", [hit({ messageId: "gone-1" })]);
    await press(option(renderer, `message:${DISK}:gone-1`));
    await settle(() => all(renderer, `search-option-message:${DISK}:gone-1:latest`).length === 1);
    // Another conversation replaces the task's.
    await act(async () =>
      client.task("otto", DISK, (task) => ({ ...task, sessionId: "s-new", updatedAt: 30 })),
    );
    await settle(() => client.state.tasksByBot.otto?.[0]?.sessionId === "s-new");
    await press(option(renderer, `message:${DISK}:gone-1:latest`));
    expect(textOf(one(renderer, "search-row-note"))).toBe(
      "This task's conversation was replaced since the search. Search again.",
    );
    expect(opened).toEqual([]);
  });

  it("a task not in this device's task list says so in the list's words, and isn't read", async () => {
    const other = "agent:otto:other";
    const history = Promise.resolve([
      said(
        "assistant",
        "o1:0",
        [{ kind: "text", text: "Clear the transcode cache.", messageId: "o1" }],
        {
          timestamp: AT,
          messageId: "o1",
          runless: true,
        },
      ),
    ]);
    const { renderer, commands, opened } = await found(
      "cache",
      [hit({ sessionKey: other, sessionId: "s-other", messageId: "o1" })],
      { history: { [other]: history } },
    );
    await press(option(renderer, `message:${other}:o1`));
    expect(textOf(one(renderer, "search-row-note"))).toBe(
      "This task isn't in this device's task list.",
    );
    expect(opened).toEqual([]);
    expect(commands).not.toContainEqual({ type: "openSession", key: other });
  });
});

describe("#3483: Search under the system navigation bar", () => {
  async function barred() {
    const { client } = await phone([hit()]);
    const setOptions = vi.fn<(options: NativeStackNavigationOptions) => void>();
    const systemField = { focus: vi.fn(), blur: vi.fn(), setText: vi.fn() };
    const ends = new Set<() => void>();
    const onShown = (run: () => void) => {
      ends.add(run);
      return () => void ends.delete(run);
    };
    const drawn = await searchOn(client, { setOptions, holdBack: vi.fn(), onShown });
    const pushEnds = () => act(async () => [...ends].forEach((run) => run()));
    const options = () => setOptions.mock.lastCall![0].headerSearchBarOptions!;
    // The bar draws its field and hands the screen its ref.
    (options().ref as { current: unknown }).current = systemField;
    await act(() => sleep(10));
    const typeInBar = (text: string) =>
      act(async () => options().onChangeText!({ nativeEvent: { text } } as never));
    return { ...drawn, setOptions, systemField, options, typeInBar, pushEnds };
  }
  const scopes = (renderer: ReactTestRenderer) => renderer.root.findByType("Picker" as never);
  const choose = (renderer: ReactTestRenderer, scope: string) =>
    act(async () => scopes(renderer).props.onSelectionChange(scope));

  it("#3483: the search bar's options name it Search and focus it, with no field of its own", async () => {
    const { renderer, setOptions, options, systemField, pushEnds } = await barred();
    expect(setOptions.mock.lastCall![0]).toMatchObject({
      title: "Search",
      headerTransparent: false,
    });
    expect(options()).toMatchObject({
      placeholder: "Search",
      placement: "stacked",
      hideWhenScrolling: false,
      autoCapitalize: "none",
    });
    // Focused once the push has drawn the bar, and only after that first push.
    systemField.focus.mockClear();
    await pushEnds();
    expect(systemField.focus).toHaveBeenCalledTimes(1);
    await pushEnds();
    expect(systemField.focus).toHaveBeenCalledTimes(1);
    // The search key only puts the keyboard away.
    await act(async () => options().onSearchButtonPress!({} as never));
    expect(systemField.blur).toHaveBeenCalledTimes(1);
    expect(all(renderer, "search-field")).toEqual([]);
    expect(all(renderer, "search-cancel")).toEqual([]);
    // The scopes are a segmented control, All chosen first.
    expect(scopes(renderer).props.selection).toBe("all");
    expect(modifierOf(scopes(renderer).props, "pickerStyle")).toBe("segmented");
    expect(
      scopes(renderer).props.children.map((each: ReactElement<{ children: string }>) => [
        each.props.children,
        modifierOf(each.props as never, "tag"),
      ]),
    ).toEqual([
      ["All", "all"],
      ["Messages", "messages"],
      ["Bots", "bots"],
      ["Unread", "unread"],
    ]);
  });

  it("#8180: beside a chat, larger text keeps the query and choices and turns Cancel into a close icon", async () => {
    const { client } = await phone();
    const { renderer, cover, cancelled } = await searchOn(client);
    await type(renderer, "Pip");
    const cancel = () => one(renderer, "search-cancel");
    expect(textOf(cancel())).toBe("Cancel");
    native.window.fontScale = 3.12;
    await cover(false);
    expect(cancel().findByProps({ name: "xmark" })).toBeDefined();
    expect(cancel().props.accessibilityLabel).toBe("Cancel");
    expect(one(renderer, "search-field").props.value).toBe("Pip");
    expect(textOf(scopes(renderer))).toBe("AllChatsBotsUnread");
    await press(cancel());
    expect(cancelled).toEqual([1]);
  });

  it("#6366: Unread opens a task through Search and stays current without reading or fetching on its own", async () => {
    const { client } = await phone();
    client.store.update((state) => ({
      ...state,
      discovery: { ...state.discovery, status: "ready" },
    }));
    client.task("otto", DISK, (row) => ({ ...row, unread: true }));
    const { renderer, commands, opened, cancelled, cover } = await searchOn(client);
    expect(textOf(scopes(renderer))).toBe("AllChatsBotsUnread");
    await choose(renderer, "messages");
    expect(one(renderer, "search-results").props.accessibilityLabel).toBe("Chats");
    await choose(renderer, "unread");
    expect(one(renderer, "search-results").props.accessibilityLabel).toBe("Unread");
    expect(all(renderer, "search-empty")).toHaveLength(0);
    expect(option(renderer, `task:${DISK}`).props.accessibilityLabel).toContain(
      "Disk almost full, Otto",
    );
    await type(renderer, "disk");
    await act(() => sleep(PAUSE_MS + 50));
    expect(commands).toEqual([]);
    await type(renderer, "");
    await press(option(renderer, `task:${DISK}`));
    expect(opened).toEqual([{ kind: "task", botId: "otto", key: DISK }]);
    await cover(true);
    await act(async () => client.task("otto", DISK, (row) => ({ ...row, unread: false })));
    await cover(false);
    expect(textOf(one(renderer, "search-empty"))).toBe("No unread tasks.");
    await press(one(renderer, "search-cancel"));
    expect(cancelled).toHaveLength(1);
    expect(commands).toEqual([]);
  });

  it.each(["choosing Unread", "changing the query"])(
    "#6366: a late tap on a message does not open a chat after %s",
    async (change) => {
      const { renderer, bridge, opened } = await found("cache", [hit()]);
      const tap = option(renderer, MESSAGE).props.onPress;
      if (change === "choosing Unread") await choose(renderer, "unread");
      else await type(renderer, "photos");
      await act(async () => tap({ nativeEvent: {} }));
      expect(bridge.filter((command) => command.type === "openSession")).toEqual([]);
      expect(opened).toEqual([]);
    },
  );

  it.each([
    ["moved to Needs you", { status: "waiting", waitingFor: "question" }],
    ["was marked unread again", { unreadMarker: 20 }],
    ["started another conversation", { sessionId: "s-other" }],
    ["got a newer reply", { updatedAt: AT + 180_000 }],
    ["finished streaming at the same time", { readThrough: 18 }],
  ] as const)("#6366: ignores an old tap when the unread task %s", async (_, change) => {
    const { client } = await phone();
    client.store.update((state) => ({
      ...state,
      discovery: { ...state.discovery, status: "ready" },
    }));
    client.task("otto", DISK, (row) => ({ ...row, unread: true, unreadMarker: 10 }));
    const { renderer, commands, opened } = await searchOn(client);
    await choose(renderer, "unread");
    const held = option(renderer, "task:" + DISK);
    const tap = held.props.onPress;
    await act(async () => {
      client.task("otto", DISK, (row) => ({ ...row, ...change }));
      tap({ nativeEvent: {} });
    });
    expect(opened).toEqual([]);
    expect(all(renderer, "search-option-task:" + DISK)).not.toContain(held);
    expect(commands).toEqual([]);
  });

  it("#6366: a press cannot follow a matching task to another query or scope", async () => {
    const { client } = await phone();
    client.store.update((state) => ({
      ...state,
      discovery: { ...state.discovery, status: "ready" },
    }));
    client.task("otto", DISK, (row) => ({ ...row, unread: true }));
    const { renderer } = await searchOn(client);
    await choose(renderer, "unread");
    const held = () => option(renderer, "task:" + DISK);
    const first = held();
    await type(renderer, "disk");
    expect(held()).not.toBe(first);
    const filtered = held();
    await choose(renderer, "all");
    expect(held()).not.toBe(filtered);
  });

  it("#3820: a result covering Search before the push ends keeps the keyboard down through Back", async () => {
    const frame = vi.fn<(run: () => void) => void>();
    vi.stubGlobal("requestAnimationFrame", frame);
    const { cover, systemField, pushEnds } = await barred();
    await cover(true);
    await act(async () => frame.mock.calls[0]![0]());
    await pushEnds();
    expect(systemField.focus).not.toHaveBeenCalled();
    await cover(false);
    await pushEnds();
    expect(systemField.focus).not.toHaveBeenCalled();
  });

  it("#3483: typing in the bar asks the engine once typing pauses", async () => {
    const { renderer, commands, typeInBar } = await barred();
    await typeInBar("cache");
    expect(commands.filter((each) => each.type === "searchMessages")).toEqual([]);
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => all(renderer, `search-option-${MESSAGE}`).length === 1);
    expect(commands.filter((each) => each.type === "searchMessages")).toHaveLength(1);
  });

  it("#3483: the bar's Cancel clears Search and goes Home", async () => {
    const { cancelled, options } = await barred();
    await act(async () => options().onCancelButtonPress!({} as never));
    await settle(() => cancelled.length > 0);
    expect(cancelled).toEqual([1]);
  });

  it("#8493: the bar's Close reaches Search on every iOS, and the bar is laid out again when the text size changes, so its field stays clear of the scopes", async () => {
    const { cover, options, setOptions } = await barred();
    // iOS tells the app of Close only for a field in a row of its own.
    expect(options().placement).toBe("stacked");
    const before = setOptions.mock.calls.length;
    native.window.fontScale = 3.12;
    await cover(false);
    // Not at once: iOS hasn't resized the field yet.
    expect(setOptions.mock.calls).toHaveLength(before);
    const asked = () =>
      setOptions.mock.calls.slice(before).map(([{ headerTransparent }]) => headerTransparent);
    await act(() => sleep(600));
    expect(asked()).toEqual([true, false]);
    // #9079: a busy device can take longer, so it is asked again.
    await act(() => sleep(1000));
    expect(asked()).toEqual([true, false, true, false]);
  });

  it("#3220: the bar's Close hides the scopes at once and goes a frame later with what it found, so they never show through its field as the bar grows back", async () => {
    const { renderer, cancelled, options, typeInBar } = await barred();
    await typeInBar("ott");
    const frame = vi.fn<(run: () => void) => void>();
    vi.stubGlobal("requestAnimationFrame", frame);
    const row = () => one(renderer, "search-scope-row");
    const opacity = () => Object.assign({}, ...[row().props.style].flat(Infinity)).opacity;
    expect(opacity()).toBeUndefined();
    expect(row().props.accessibilityElementsHidden).toBe(false);
    await act(async () => options().onCancelButtonPress!({} as never));
    // iOS empties the field as Close ends the search.
    await typeInBar("");
    expect(opacity()).toBe(0);
    expect(all(renderer, "search-group-bots")).toHaveLength(1);
    // Nothing VoiceOver or a finger reaches while the page closes.
    expect(row().props).toMatchObject({ accessibilityElementsHidden: true, pointerEvents: "none" });
    // Not in the same commit: that takes the page out of React before the row is drawn hidden.
    expect(cancelled).toEqual([]);
    await act(async () => frame.mock.lastCall![0]());
    expect(cancelled).toEqual([1]);
  });

  it("#3483: another scope shows only what it holds", async () => {
    const { renderer, typeInBar } = await barred();
    await typeInBar("ott");
    expect(startsWith(renderer, "search-group-").map((node) => node.props.testID)).toContain(
      "search-group-bots",
    );
    await choose(renderer, "messages");
    expect(scopes(renderer).props.selection).toBe("messages");
    expect(all(renderer, "search-group-bots")).toEqual([]);
  });

  it("#3483: Back from a result keeps the query and its results", async () => {
    const { renderer, cover, typeInBar, systemField, opened } = await barred();
    await typeInBar("cache");
    await act(() => sleep(PAUSE_MS + 50));
    await settle(() => all(renderer, `search-option-${MESSAGE}`).length === 1);
    await press(option(renderer, MESSAGE));
    await settle(() => opened.length === 1);
    systemField.setText.mockClear();
    await cover(true);
    expect(systemField.blur).toHaveBeenCalled();
    await cover(false);
    expect(systemField.setText).not.toHaveBeenCalled();
    expect(all(renderer, `search-option-${MESSAGE}`)).toHaveLength(1);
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

  type At = { messageId: string; said: string; query?: string } | null;
  /**
   * The chat on Otto's task, opened at its reply, laid out 600 points tall over 3,000: the view
   * and its content first, or its rows first. `then` runs in the same moment, before the next
   * frame, with a way to open the chat at another message.
   */
  async function openedAt(
    order:
      | "view first"
      | "rows first"
      | "view last"
      | "content a frame late"
      | "row a frame late" = "view first",
    then: (renderer: ReactTestRenderer, openAt: (at: At) => void) => void = () => {},
    routine?: At,
  ) {
    const { client } = await phone(
      [],
      routine
        ? {
            history: {
              [DISK]: Promise.resolve([
                said("user", "daily", "Check the disk", { sender: "check-in", messageId: "daily" }),
              ]),
            },
          }
        : {},
    );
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
      createElement(Live, { at: routine ?? { messageId: "b1", said: SAID } }),
    );
    const openAt = (at: At) => renderer.update(within(runtime, createElement(Live, { at })));
    const target = routine ? "messaged-card" : "turn-bot";
    await settle(() => all(renderer, target).length === 1);
    const laidOut = (node: ReactTestInstance) => {
      let up = node.parent;
      while (up && !(isHost(up) && typeof up.props.onLayout === "function")) up = up.parent;
      return up!;
    };
    const row = laidOut(one(renderer, target));
    scroll.scrollTo.mockClear();
    scroll.scrollToEnd.mockClear();
    const layout = (y: number, height: number) => ({
      nativeEvent: { layout: { x: 0, y, width: 390, height } },
    });
    const view = () => {
      one(renderer, "transcript").props.onLayout(layout(0, 600));
      one(renderer, "transcript").props.onContentSizeChange(390, 3_000);
    };
    const rows = () => {
      row.props.onLayout(layout(1_560, 120));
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
      } else if (order === "row a frame late") {
        view();
        // Read 600 points up from the end, so Jump to latest shows.
        one(renderer, "transcript").props.onScroll({
          nativeEvent: {
            contentOffset: { y: 1_800 },
            contentSize: { height: 3_000 },
            layoutMeasurement: { height: 600 },
          },
        });
        return;
      } else {
        one(renderer, "transcript").props.onLayout(layout(0, 600));
        rows();
      }
      then(renderer, openAt);
    });
    if (order === "row a frame late") {
      await act(() => sleep(5));
      await act(async () => then(renderer, openAt));
      await act(async () => rows());
    }
    if (order === "content a frame late") {
      await act(() => sleep(5));
      await act(async () => one(renderer, "transcript").props.onContentSizeChange(390, 3_000));
    }
    await act(() => sleep(5));
    return { renderer, row };
  }
  const moves = () => scroll.scrollTo.mock.calls.map(([to]) => to);
  const REVEAL = { y: 60 + 1_500 + 120 + S["space-2"] - 600, animated: false };

  it("#8198: a memory jumps to its routine's message while Search leaves that row alone", async () => {
    const at = { messageId: "daily", said: "Showing where Otto saved this." };
    await openedAt("view first", undefined, { ...at, query: "disk" });
    expect(moves()).toEqual([]);
    const { renderer } = await openedAt("view first", undefined, at);
    expect(moves()).toEqual([REVEAL]);
    expect(all(renderer, "message-ring")).toHaveLength(1);
    expect(native.announced).toEqual([at.said]);
  });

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

  it("#3401: Jump to latest before the message's row reports leaves the reader at the latest", async () => {
    const { renderer } = await openedAt("row a frame late", (drawn) =>
      one(drawn, "jump-to-latest").props.onPress({ nativeEvent: {} }),
    );
    expect(scroll.scrollToEnd).toHaveBeenCalled();
    expect(moves()).toEqual([]);
    expect(all(renderer, "message-ring")).toEqual([]);
    expect(native.announced).toEqual([]);
  });

  it("#3401: a send before the message's row reports leaves the reader at the latest", async () => {
    const { renderer } = await openedAt("row a frame late", (drawn) =>
      drawn.root.findByType(Composer).props.onSent(null, "m-new", null),
    );
    expect(scroll.scrollToEnd).toHaveBeenCalled();
    expect(moves()).toEqual([]);
    expect(all(renderer, "message-ring")).toEqual([]);
    expect(native.announced).toEqual([]);
  });

  it("#3401: with nothing done before the message's row reports, it still opens there", async () => {
    const { renderer } = await openedAt("row a frame late");
    // From 600 points above the end, up by the smallest scroll to the message's top.
    expect(moves()).toEqual([{ y: 60 + 1_500 - S["space-2"], animated: false }]);
    expect(all(renderer, "message-ring")).toHaveLength(1);
    expect(native.announced).toEqual([SAID]);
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
