// Pinning, hiding and unhiding a bot on iPhone (#53), rendered: Home over the real core client and
// bridge session, against the in-memory gateway core's own tests use, which here keeps the person's
// preferences as `users.prefs` does (a compare-and-set) or keeps none for the connection (a shared
// token). React Native's components are host elements that keep their props, as in
// held-tasks.test.ts; the system's sheet is a list of what was asked of it, a hold is the press-in
// and the long press iOS reports for it, and a swipe is what React Native's responder hears.

import {
  createBridgeSession,
  SIDEBAR_PREF_KEY,
  taskLinkMarkdown,
  type BridgeCommand,
  type ClawtrateClient,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { grantingGateway, openTask } from "../../../packages/core/test/client-harness.ts";
import { GatewayError, until } from "../../../packages/core/test/fake-gateway.ts";
import { READ_SCOPES } from "../../../packages/core/src/scopes.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { ARRANGEMENTS_KEY, createArrangements, type Arrangements } from "../src/arrangements.ts";
import { FOLDED_KEY } from "../src/folded.ts";
import { BOT_ACTION_WORDS as W } from "../src/presentation/bot-actions.ts";
import { REDACTED } from "../src/host/secrets.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { ConversationList } from "../src/screens/ConversationList.tsx";
import { Home } from "../src/screens/Home.tsx";
import { VerticalBarHost, type BarProps } from "../src/components/VerticalBar.tsx";
import type { WindowShape } from "../src/presentation/panes.ts";
import { FONTS, S, ThemeContext, themeFor } from "../src/theme/index.ts";

type Sheet = {
  options: { title?: string; message?: string; options: string[]; cancelButtonIndex?: number };
  choose: (index: number) => void;
};
/** A touch as React Native's responder reports it. */
type Touch = { nativeEvent: { pageX: number; pageY: number; timestamp: number } };
type Handlers = {
  onStartShouldSetResponderCapture: (touch: Touch) => boolean;
  onMoveShouldSetResponder: (touch: Touch) => boolean;
  onResponderGrant: (touch: Touch) => void;
  onResponderMove: (touch: Touch) => void;
  onResponderRelease: (touch: Touch) => void;
};
const touch = (pageX: number, pageY: number, timestamp: number): Touch => ({
  nativeEvent: { pageX, pageY, timestamp },
});
const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  copied: [] as string[],
  sheets: [] as Sheet[],
  /** Times the app put an open sheet away. */
  dismissed: 0,
  reduceMotion: false,
  /** What moved a swiped row: set at once, or a spring. */
  moves: [] as Array<{ how: "set" | "spring"; to: number }>,
  /** Where Home's list was asked to scroll. */
  scrolls: [] as Array<{ index: number; viewPosition?: number }>,
  /** The phone's settings. */
  settings: new Map<string, unknown>(),
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  class Value {
    value: number;
    constructor(value: number) {
      this.value = value;
    }
    setValue(to: number) {
      this.value = to;
      native.moves.push({ how: "set", to });
    }
  }
  return {
    FlatList: (await import("./flat-list-native.ts")).FlatList,
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    RefreshControl: "RefreshControl",
    Modal: "Modal",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    useWindowDimensions: () => native.window,
    Animated: {
      View: "Animated.View",
      Value,
      spring: (value: Value, config: { toValue: number }) => ({
        start: () => {
          value.value = config.toValue;
          native.moves.push({ how: "spring", to: config.toValue });
        },
      }),
    },
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => void (native.dismissed += 1),
    },
    Alert: { alert: () => {} },
    StyleSheet: { hairlineWidth: 0.5 },
    AccessibilityInfo: {
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => native.reduceMotion,
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    Settings: {
      get: (key: string) => native.settings.get(key),
      set: (values: Record<string, unknown>) =>
        Object.entries(values).forEach(([key, value]) => native.settings.set(key, value)),
    },
  };
});
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (text: string) => !!native.copied.push(text),
}));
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SECRET = "device-token-7f3a9c2e";
const OTTO_TASK = "agent:otto:disk";
const OTTO_MAIN = {
  key: "agent:otto:main",
  agentId: "otto",
  sessionId: "s-main",
  label: "Main",
  updatedAt: 30,
};

beforeEach(() => {
  native.announced = [];
  native.copied = [];
  native.sheets = [];
  native.dismissed = 0;
  native.reduceMotion = false;
  native.moves = [];
  native.scrolls = [];
  native.settings = new Map();
});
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

type GatewayOptions = {
  prefs?: unknown;
  identity?: boolean;
  extras?: string[];
  main?: boolean;
  /** More of Otto's tasks, older than Disk space. */
  ottoTasks?: number;
  /** Otto's job, the label beside its name. */
  ottoJob?: string;
};

/**
 * A gateway with Otto and Pip, and the gateway's own bot, that keeps the person's preferences as
 * `users.prefs` does, or none for this connection (`identity: false`, a shared token). `id` is the
 * identity it names, which a test changes to stand in for another gateway at the same address.
 */
function prefsGateway(options: GatewayOptions = {}) {
  const gateway = grantingGateway();
  const id = { value: options.main ? "a".repeat(64) : "gateway-a" };
  gateway.handlers["gateway.identity.get"] = () => ({ deviceId: id.value });
  gateway.handlers["agents.list"] = () => ({
    defaultId: "main",
    mainKey: "main",
    scope: "per-sender",
    agents: [
      { id: "main", identity: { name: "Juniper" } },
      ...(options.extras ?? []).map((id) => ({ id })),
      { id: "otto", identity: { name: "Otto", theme: options.ottoJob } },
      { id: "pip", identity: { name: "Pip" } },
    ],
  });
  const sessions = [
    { key: OTTO_TASK, agentId: "otto", sessionId: "s-disk", label: "Disk space", updatedAt: 20 },
    { key: "agent:pip:plan", agentId: "pip", sessionId: "s-plan", label: "Plan", updatedAt: 10 },
    ...(options.main ? [OTTO_MAIN] : []),
    ...Array.from({ length: options.ottoTasks ?? 0 }, (_, n) => ({
      key: `agent:otto:more-${n}`,
      agentId: "otto",
      sessionId: `s-more-${n}`,
      label: `Errand ${n + 1}`,
      updatedAt: 19 - n,
    })),
  ];
  gateway.handlers["sessions.subscribe"] = () => ({
    subscribed: true,
    list: { sessions, hasMore: false },
  });
  gateway.handlers["sessions.list"] = () => ({ sessions, hasMore: false });
  const kept = { prefs: options.prefs };
  // Whether this connection has a durable user, which a test changes.
  const identity = { durable: options.identity !== false };
  const durable = () => identity.durable;
  gateway.handlers["users.prefs.get"] = () =>
    durable()
      ? {
          status: "ok",
          entries: kept.prefs === undefined ? {} : { [SIDEBAR_PREF_KEY]: kept.prefs },
        }
      : { status: "no_durable_identity" };
  gateway.handlers["users.prefs.set"] = (params) => {
    if (!durable()) return { status: "no_durable_identity" };
    const { entries, expectedEntries } = params as {
      entries: Record<string, unknown>;
      expectedEntries: Record<string, unknown>;
    };
    if (JSON.stringify(expectedEntries[SIDEBAR_PREF_KEY]) !== JSON.stringify(kept.prefs ?? null))
      return { status: "conflict" };
    kept.prefs = entries[SIDEBAR_PREF_KEY];
    return { status: "ok" };
  };
  return { gateway, id, kept, identity };
}

/** An answer held back until the test lets it go. */
function later() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

/** Hold the next `users.prefs.get` the gateway answers until `release`. */
function holdNextRead(made: ReturnType<typeof prefsGateway>) {
  const read = made.gateway.handlers["users.prefs.get"]!;
  const wait = later();
  let first = true;
  made.gateway.handlers["users.prefs.get"] = async (params) => {
    if (first) {
      first = false;
      await wait.promise;
    }
    return read(params);
  };
  return wait.release;
}

/** Another of the person's devices changes the arrangement the gateway keeps. */
function changedElsewhere(made: ReturnType<typeof prefsGateway>, prefs: unknown) {
  made.kept.prefs = prefs;
  made.gateway.emit("users.prefs.changed", { profileId: "owner", keys: [SIDEBAR_PREF_KEY] });
}

/** A phone paired with write (or only read), its bots listed and the gateway named. */
async function phone(
  options: GatewayOptions & { read?: boolean } = {},
): Promise<ReturnType<typeof prefsGateway> & { client: ClawtrateClient }> {
  const made = prefsGateway(options);
  const { client } = await openTask({
    gateway: made.gateway,
    key: OTTO_TASK,
    ...(options.read ? { held: READ_SCOPES } : {}),
  });
  clients.push(client);
  await until(
    () =>
      client.state.connection.gatewayId === made.id.value &&
      client.state.sidebar?.status !== "unknown",
  );
  return { client, ...made };
}

/**
 * Drop the connection and hold the reconnect's `gateway.identity.get`, so Home draws with
 * `gatewayId: null`. Calling what it returns lets the gateway answer.
 */
async function reconnectUnnamed(made: Awaited<ReturnType<typeof phone>>) {
  const hellosBefore = made.client.state.connection.hello;
  const identity = made.gateway.handlers["gateway.identity.get"]!;
  let releaseIdentity!: () => void;
  made.gateway.handlers["gateway.identity.get"] = (params) =>
    new Promise((resolve) => {
      releaseIdentity = () => {
        made.gateway.handlers["gateway.identity.get"] = identity;
        resolve(identity(params));
      };
    });
  made.gateway.dropAll();
  await settle(
    () =>
      made.client.state.connection.hello > hellosBefore &&
      made.client.state.connection.gatewayId === null,
  );
  return releaseIdentity;
}

/** A key and value store, as the phone's settings are. */
function settings() {
  const data = new Map<string, string>();
  return {
    get: (key: string) => data.get(key) ?? null,
    set: (k: string, v: string) => void data.set(k, v),
  };
}

type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  /** What each command answered. */
  answers: Array<Promise<unknown>>;
  arrangements: Arrangements;
  /** The bots whose new task's chat a held bot's New task opened. */
  newTasks: string[];
  profiles: string[];
};

/**
 * Home, drawn from the client's state; with `engine`, as a phone on the engine draws it; with
 * `list`, the list iPhone Duo shows beside an open chat instead.
 */
async function draw(
  client: ClawtrateClient,
  arrangements: Arrangements = createArrangements(settings()),
  shape: WindowShape | null = null,
  engine = false,
  list = false,
  selectedKey: string | null = null,
  /** Drawn while the gateway has yet to say which it is. */
  unnamed = false,
): Promise<Drawn> {
  const session = createBridgeSession(client);
  const commands: BridgeCommand[] = [];
  const answers: Array<Promise<unknown>> = [];
  const send = (command: BridgeCommand) => {
    commands.push(command);
    const answer = session.apply(command);
    answers.push(answer);
    return answer;
  };
  const runtime = {
    client,
    send,
    redact: (text: string) => text.replaceAll(SECRET, REDACTED),
    arrangements,
  } as unknown as Runtime;
  const newTasks: string[] = [];
  const profiles: string[] = [];
  function Live() {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    const state =
      engine || unnamed
        ? {
            ...live,
            connection: {
              ...live.connection,
              ...(engine ? { engine: true as const } : {}),
              ...(unnamed ? { gatewayId: null } : {}),
            },
          }
        : live;
    if (list)
      return createElement(ConversationList, {
        state,
        seen: {},
        now: Date.now(),
        kept: null,
        selectedKey,
        onOpen: () => {},
        onSearch: () => {},
        onNewTask: (botId: string) => void newTasks.push(botId),
        onProfile: (botId: string) => void profiles.push(botId),
      });
    return createElement(Home, {
      state,
      seen: {},
      now: Date.now(),
      kept: null,
      onOpenBot: () => {},
      onNewBot: () => {},
      onProfile: (botId: string) => void profiles.push(botId),
      onNewTask: (botId: string) => void newTasks.push(botId),
      onSettings: () => {},
      onSearch: () => {},
    });
  }
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(
          ThemeContext.Provider,
          { value: themeFor("light") },
          createElement(
            VerticalBarHost.Provider,
            { value: { shape, BarView: NativeBar } },
            createElement(Live),
          ),
        ),
      ),
      {
        createNodeMock: (element) =>
          (element.props as { testID?: string }).testID === "conversation-list"
            ? { scrollToIndex: (to: (typeof native.scrolls)[number]) => native.scrolls.push(to) }
            : null,
      },
    );
  });
  shown.push(renderer);
  return { renderer, commands, answers, arrangements, newTasks, profiles };
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const all = (drawn: Drawn, id: string) =>
  drawn.renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (drawn: Drawn, id: string) => {
  const found = all(drawn, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
const has = (drawn: Drawn, id: string) => all(drawn, id).length > 0;
/** The bar the native host draws, as the test sees it: an element carrying the items. */
const NativeBar = (props: BarProps) => createElement("NativeBar", props);
/** iPhone Duo folded: the outer display, with the vertical bar on the right. */
const DUO_FOLDED: WindowShape = {
  width: 459,
  height: 667,
  hasHinge: true,
  sizeClass: "compact",
  verticalBarEdge: "right",
  nativeBar: true,
  safeArea: { top: 0, bottom: 34, left: 0, right: 82 },
  regions: [],
};
const settle = (check: () => boolean) => act(() => until(check));
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
/** The bots Home shows as tiles, as rows, and hidden. */
const where = (drawn: Drawn) => {
  const ids = (prefix: string) =>
    drawn.renderer.root
      .findAll(
        (node) =>
          (node.type as unknown) === "Pressable" &&
          typeof node.props.testID === "string" &&
          new RegExp(`^${prefix}-[a-z]+$`).test(node.props.testID),
      )
      .map((node) => (node.props.testID as string).slice(prefix.length + 1));
  return { pinned: ids("pin"), rows: ids("bot") };
};

/** Touch and hold a bot's row or tile: the sheet it opened, if any. */
async function hold(drawn: Drawn, id: string): Promise<Sheet | undefined> {
  const before = native.sheets.length;
  await act(async () => {
    const target = one(drawn, id);
    target.props.onPressIn?.({ nativeEvent: {} });
    target.props.onLongPress?.({ nativeEvent: {} });
  });
  return native.sheets.length > before ? native.sheets.at(-1) : undefined;
}
const choose = (sheet: Sheet, words: string) =>
  act(async () => {
    const index = sheet.options.options.indexOf(words);
    expect(index, words).toBeGreaterThanOrEqual(0);
    sheet.choose(index);
  });
/** The swipeable wrapper around a bot's row: the element the responder's handlers are on. */
const swipeOf = (drawn: Drawn, botId: string) =>
  drawn.renderer.root.find(
    (node) =>
      (node.type as unknown) === "Animated.View" &&
      node.findAll((inner) => inner.props.testID === `bot-${botId}`).length > 0,
  );
/**
 * A touch on a row that moves `dx` sideways and `dy` down, as the responder hears it: started,
 * asked whether the row takes it, then, taken, moved and let go, still. Whether the row took it.
 */
async function swipe(drawn: Drawn, botId: string, dx: number, dy = 2): Promise<boolean> {
  const handlers = swipeOf(drawn, botId).props as Handlers;
  expect(handlers.onStartShouldSetResponderCapture(touch(300, 100, 0))).toBe(false);
  if (!handlers.onMoveShouldSetResponder(touch(300 + dx, 100 + dy, 50))) return false;
  await act(async () => {
    handlers.onResponderGrant(touch(300 + dx, 100 + dy, 50));
    handlers.onResponderMove(touch(300 + dx, 100 + dy, 100));
    handlers.onResponderRelease(touch(300 + dx, 100 + dy, 150));
  });
  return true;
}
const prefsSet = (drawn: { gateway: ReturnType<typeof grantingGateway> }) =>
  drawn.gateway.calls("users.prefs.set") as Array<{ entries: Record<string, unknown> }>;

it("F-017: the bot name leads its preview and time on Home", async () => {
  const { client } = await phone();
  const drawn = await draw(client);
  const { c } = themeFor("light");
  expect(one(drawn, "bot-name-otto").props.style[0]).toMatchObject({
    fontFamily: FONTS.strong,
  });
  expect(one(drawn, "bot-preview-otto").props.style[0]).toMatchObject({
    fontFamily: FONTS.regular,
    color: c["text-muted"],
  });
  const layout = (width: number) => ({ nativeEvent: { layout: { width } } });
  const row = one(drawn, "bot-otto");
  const line = row.find(
    (node) => String(node.type) === "View" && typeof node.props.onLayout === "function",
  );
  const fitAt = async (width: number) => {
    await act(async () => line.props.onLayout(layout(width)));
    const measurements = line.findAll(
      (node) => String(node.type) === "Text" && typeof node.props.onLayout === "function",
    );
    expect(measurements).toHaveLength(2);
    await act(async () => {
      measurements[0]!.props.onLayout(layout(36));
      measurements[1]!.props.onLayout(layout(34));
    });
  };
  await fitAt(200);
  const time = one(drawn, "bot-time-otto");
  expect(time.props.style[0]).toMatchObject({
    fontSize: S["text-xs"],
    color: c["text-faint"],
  });
  const words = time.children[0];
  expect(words).toEqual(expect.any(String));
  await fitAt(50);
  expect(all(drawn, "bot-time-otto")).toHaveLength(0);
  expect(one(drawn, "bot-name-otto").children).toEqual(["Otto"]);
  expect(row.props.accessibilityLabel).toContain(words);
});

it("F-017: a bot's job shows beside its name on Home only when it fits whole", async () => {
  const JOB = {
    long: "Keeps the media box tidy and its backups running",
    short: "Nightly\nbackups",
  };
  const layout = (width: number) => ({ nativeEvent: { layout: { width } } });
  /** Home at 200 points with Otto's name 36 wide, its time 34, and its job as wide as `jobWidth`. */
  const drawAt = async (job: string, jobWidth: number) => {
    const { client } = await phone({ ottoJob: job });
    const drawn = await draw(client);
    const line = one(drawn, "bot-otto").find(
      (node) => String(node.type) === "View" && typeof node.props.onLayout === "function",
    );
    await act(async () => line.props.onLayout(layout(200)));
    const measured = line.findAll(
      (node) => String(node.type) === "Text" && typeof node.props.onLayout === "function",
    );
    // The name, the time, the job, and the job cut to its first letter where a row may shorten it.
    const widths = [36, 34, jobWidth, 20];
    await act(async () => measured.forEach((node, i) => node.props.onLayout(layout(widths[i]!))));
    return drawn;
  };
  // 114 points are left for the job's pill, 16 of them its padding.
  const long = await drawAt(JOB.long, 140);
  expect(all(long, "bot-label-otto")).toHaveLength(0);
  expect(one(long, "bot-name-otto").children).toEqual(["Otto"]);
  expect(one(long, "bot-time-otto").props.style[1]).toContainEqual({ marginLeft: "auto" });

  const short = await drawAt(JOB.short, 40);
  // A line break in the job is a space, so the width measured is the whole job's.
  expect(one(short, "bot-label-otto").children).toEqual(["Nightly backups"]);
  let pill = one(short, "bot-label-otto");
  while (String(pill.type) !== "View") pill = pill.parent!;
  expect(pill.props.style[1]).toMatchObject({ width: 56 });
  expect(one(short, "bot-name-otto").children).toEqual(["Otto"]);
  expect(one(short, "bot-time-otto").props.style[1]).toContainEqual({ marginLeft: "auto" });
});

it("F-017: at a large text size a bot's job wraps whole in a rounded box under its name", async () => {
  const job = "Keeps the media box tidy and its backups running";
  native.window = { ...native.window, fontScale: 2 };
  try {
    const { client } = await phone({ ottoJob: job });
    const drawn = await draw(client);
    const label = one(drawn, "bot-label-otto");
    expect(label.children).toEqual([job]);
    expect(label.props.numberOfLines).toBeUndefined();
    let box = label;
    while (String(box.type) !== "View") box = box.parent!;
    expect(box.props.style).toMatchObject({ borderRadius: S["radius-sm"] });
  } finally {
    native.window = { ...native.window, fontScale: 1 };
  }
});

it("Home draws its main bot's creature on the centre line, and a row's as cropped", async () => {
  const { client } = await phone({ extras: ["clawtrate-main-bot"] });
  const drawn = await draw(client);
  const face = (id: string) =>
    one(drawn, id).find((node) => (node.type as unknown) === "Avatar").props;
  expect(face("main-bot-face")).toMatchObject({ size: 84, centred: true });
  expect(face("bot-otto").centred).toBeFalsy();
});

it("Home lifts the Main Bot on a gateway, and no bot on the engine, whatever its id", async () => {
  const { client } = await phone({ extras: ["clawtrate-main-bot"] });
  const gateway = await draw(client);
  expect(has(gateway, "main-bot-face")).toBe(true);
  const engine = await draw(client, undefined, null, true);
  expect(has(engine, "main-bot-face")).toBe(false);
  expect(has(engine, "bot-clawtrate-main-bot")).toBe(true);
});

describe("copying a main task from Home", () => {
  it("F-670: Home copies the bot's listed main task on read access and leaves out unused conversations", async () => {
    const made = await phone({ main: true, read: true, prefs: { pins: [] } });
    const drawn = await draw(made.client);
    const listed = made.client.state.tasksByBot.otto!.find((task) => task.key === OTTO_MAIN.key)!;
    const sheet = (await hold(drawn, "bot-otto"))!;
    expect(sheet.options.options).toEqual(["Profile", "Copy link", "Cancel"]);
    expect(one(drawn, "bot-otto").props.accessibilityActions).toContainEqual({
      name: "copy",
      label: "Copy link",
    });
    expect((await hold(drawn, "bot-pip"))!.options.options).toEqual(["Profile", "Cancel"]);
    await choose((await hold(drawn, "bot-otto"))!, "Copy link");
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual([taskLinkMarkdown(listed, made.id.value)]);
    expect(native.announced).toContain("Copied link");
    expect(drawn.commands).toEqual([]);
  });
});

describe("pinning and hiding a bot on Home, on a connection that writes", () => {
  it("F-034: Home shows New bot only on a connection that writes", async () => {
    const writable = await phone();
    const readOnly = await phone({ read: true });
    expect(has(await draw(writable.client), "new-bot-open")).toBe(true);
    expect(has(await draw(readOnly.client), "new-bot-open")).toBe(false);
  });

  it("F-034 F-622: on iPhone Duo's vertical bar, New bot is a bar item, only on a connection that writes", async () => {
    const barIds = (drawn: Drawn) =>
      drawn.renderer.root
        .findAllByType(NativeBar)
        .flatMap((bar) => (bar.props as BarProps).items.map((item) => item.id));
    const writable = await phone();
    const readOnly = await phone({ read: true });
    const onBar = await draw(writable.client, undefined, DUO_FOLDED);
    expect(barIds(onBar)).toEqual([
      "settings-button",
      "home-sort",
      "new-bot-open",
      "search-button",
    ]);
    expect(has(onBar, "new-bot-open")).toBe(false);
    expect(barIds(await draw(readOnly.client, undefined, DUO_FOLDED))).toEqual([
      "settings-button",
      "search-button",
    ]);
  });

  it("F-014: touching and holding a row opens the sheet with New task, Pin and Hide from sidebar; Pin puts it among the tiles at once and keeps it on the gateway", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    expect(where(drawn)).toEqual({ pinned: [], rows: ["otto", "pip"] });
    const sheet = (await hold(drawn, "bot-otto"))!;
    expect(sheet.options).toMatchObject({
      title: "Otto",
      options: [
        "New task",
        "Profile",
        "Pin",
        "Move to…",
        "Move down",
        "Hide from sidebar",
        "Cancel",
      ],
      cancelButtonIndex: 6,
    });
    expect(sheet.options.message).toBeUndefined();
    // The gateway holds the write until the tile has been looked at.
    const write = later();
    const set = made.gateway.handlers["users.prefs.set"]!;
    made.gateway.handlers["users.prefs.set"] = async (params) => {
      await write.promise;
      return set(params);
    };
    await choose(sheet, "Pin");
    // At once, before the gateway has answered.
    expect(where(drawn)).toEqual({ pinned: ["otto"], rows: ["pip"] });
    expect(made.kept.prefs).toBeUndefined();
    write.release();
    await settle(() => made.client.state.sidebar?.prefs?.pins.includes("otto") === true);
    expect(made.kept.prefs).toMatchObject({ pins: ["otto"] });
    expect(drawn.commands.filter((c) => c.type === "changeSidebar")).toEqual([
      {
        type: "changeSidebar",
        change: { op: "pin", botId: "otto", pinned: true },
        base: null,
        // Where it was offered: core sends it nowhere else.
        stamp: { gatewayId: "gateway-a", target: made.client.state.connection.target },
      },
    ]);
    expect(where(drawn)).toEqual({ pinned: ["otto"], rows: ["pip"] });
    // The tile, held: Unpin, which puts it back among the rows.
    const tile = (await hold(drawn, "pin-otto"))!;
    expect(tile.options.options).toEqual([
      "New task",
      "Profile",
      "Unpin",
      "Hide from sidebar",
      "Cancel",
    ]);
    await choose(tile, "Unpin");
    await settle(() => where(drawn).pinned.length === 0);
    expect(made.kept.prefs).toMatchObject({ pins: [] });
  });

  it("F-014: New task in the sheet opens the bot's new task", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    await choose((await hold(drawn, "bot-pip"))!, "New task");
    expect(drawn.newTasks).toEqual(["pip"]);
  });

  it("F-242: Profile in the sheet opens the selected bot without writing", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    await choose((await hold(drawn, "bot-pip"))!, "Profile");
    expect(drawn.profiles).toEqual(["pip"]);
    expect(drawn.commands).toEqual([]);
  });

  it("F-014: a change the gateway refuses puts the row back and says why", async () => {
    const made = await phone();
    made.gateway.handlers["users.prefs.set"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: `store busy ${SECRET}` });
    };
    const drawn = await draw(made.client);
    await choose((await hold(drawn, "bot-otto"))!, "Pin");
    await settle(() => has(drawn, "task-notice-text"));
    expect(where(drawn)).toEqual({ pinned: [], rows: ["otto", "pip"] });
    const said = textOf(one(drawn, "task-notice-text"));
    expect(said).toMatch(/^Couldn't pin Otto\. .*store busy/);
    expect(said).not.toContain(SECRET);
    expect(native.announced).toContain(said);
  });

  it("F-014 F-027: a change made on another device shows at once", async () => {
    const made = await phone({ prefs: { pins: [], sections: [], hidden: [], order: [] } });
    const drawn = await draw(made.client);
    made.kept.prefs = { pins: ["pip"], sections: [], hidden: ["otto"], order: [], rev: 1 };
    made.gateway.emit("users.prefs.changed", { profileId: "owner", keys: [SIDEBAR_PREF_KEY] });
    await settle(() => where(drawn).pinned.includes("pip"));
    expect(where(drawn)).toEqual({ pinned: ["pip"], rows: [] });
    expect(has(drawn, "hidden-toggle")).toBe(true);
  });

  it("a hold Home scrolled during opens nothing", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    await act(async () => {
      const row = one(drawn, "bot-otto");
      row.props.onPressIn({ nativeEvent: {} });
      one(drawn, "home").props.onScrollBeginDrag();
      row.props.onLongPress({ nativeEvent: {} });
    });
    expect(native.sheets).toEqual([]);
  });

  it("F-266 F-624: a reconnect to the same gateway keeps an open bot sheet so Move down still works", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    const sheet = (await hold(drawn, "bot-otto"))!;
    expect(sheet.options.options).toContain("Move down");
    const identify = made.gateway.handlers["gateway.identity.get"]!;
    const named = later();
    made.gateway.handlers["gateway.identity.get"] = async (params) => {
      await named.promise;
      return identify(params);
    };
    made.gateway.dropAll();
    await settle(
      () =>
        made.client.state.connection.status === "connected" &&
        made.client.state.connection.gatewayId === null,
    );
    expect(native.dismissed).toBe(0);
    named.release();
    await settle(() => made.client.state.connection.gatewayId === "gateway-a");
    expect(native.dismissed).toBe(0);
    await choose(sheet, "Move down");
    await settle(() => prefsSet(made).length === 1);
    expect(where(drawn)).toEqual({ pinned: [], rows: ["pip", "otto"] });
  });

  it("a choice offered before another gateway answered at the address acts on nothing there: its sheet goes, and a swipe's action says why", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    const sheet = (await hold(drawn, "bot-otto"))!;
    await swipe(drawn, "pip", -120);
    const pin = one(drawn, "swipe-pin-pip").props.onPress as (event: unknown) => void;
    const identify = made.gateway.handlers["gateway.identity.get"]!;
    const named = later();
    made.gateway.handlers["gateway.identity.get"] = async (params) => {
      await named.promise;
      return identify(params);
    };
    made.id.value = "gateway-b";
    made.gateway.dropAll();
    await settle(
      () =>
        made.client.state.connection.status === "connected" &&
        made.client.state.connection.gatewayId === null,
    );
    expect(native.dismissed).toBe(0);
    named.release();
    await settle(() => made.client.state.connection.gatewayId === "gateway-b");
    expect(native.dismissed).toBe(1);
    await choose(sheet, "Pin");
    await act(async () => pin({ nativeEvent: {} }));
    expect(prefsSet(made)).toEqual([]);
    expect(textOf(one(drawn, "task-notice-text"))).toMatch(/^The connection changed/);
    expect(where(drawn)).toEqual({ pinned: [], rows: ["otto", "pip"] });
  });
});

describe("a bot's tasks in the list beside a chat", () => {
  it("F-667: beside a chat, Show fewer folds a bot's tasks and goes back to its row when that row is scrolled away", async () => {
    const { client } = await phone({ ottoTasks: 4 });
    const drawn = await draw(client, undefined, null, false, true);
    const more = () => one(drawn, "pane-more-otto");
    const rows = one(drawn, "conversation-list").props.data as Array<{
      key: string;
      bot: { id: string };
    }>;
    // Otto's own row is its main conversation, with Disk space and the errands under it.
    const ottoAt = rows.findIndex((row) => row.bot.id === "otto");
    const otto = rows[ottoAt]!.key;
    expect(textOf(more())).toContain("Show all 5");
    expect(more().props.accessibilityState).toEqual({ expanded: false });

    await press(more());
    expect(textOf(more())).toContain("Show fewer");
    expect(more().props.accessibilityState).toEqual({ expanded: true });
    expect(native.scrolls).toEqual([]);

    // Otto's row is in view: the list stays where it is.
    const seen = (keys: string[]) =>
      act(() =>
        one(drawn, "conversation-list").props.onViewableItemsChanged({
          viewableItems: keys.map((key) => ({ key })),
          changed: [],
        }),
      );
    seen([otto, OTTO_TASK]);
    await press(more());
    expect(native.scrolls).toEqual([]);

    // Scrolled down to Show fewer, past Otto's row: it comes back to the top.
    await press(more());
    seen(["agent:otto:more-3", "more:otto"]);
    await press(more());
    expect(native.scrolls).toEqual([{ index: ottoAt, viewPosition: 0 }]);
    expect(textOf(more())).toContain("Show all 5");
  });
});

describe("folding a bot's tasks in the list beside a chat (F-695)", () => {
  it("F-695: a bot's chevron folds and unfolds its tasks, turns, says whether they show, and this phone keeps it for the gateway", async () => {
    const { client } = await phone({ ottoTasks: 4 });
    const drawn = await draw(client, undefined, null, false, true);
    const fold = (on = drawn) => one(on, "pane-fold-otto");
    const turned = (on = drawn) =>
      fold(on).findByType("View" as never).props.style.transform[0].rotate as string;
    expect(fold().props.accessibilityLabel).toBe("Otto's tasks");
    expect(fold().props.accessibilityState).toEqual({ expanded: true });
    expect(turned()).toBe("90deg");
    expect(has(drawn, `pane-task-${OTTO_TASK}`)).toBe(true);

    await press(fold());
    expect(fold().props.accessibilityState).toEqual({ expanded: false });
    expect(turned()).toBe("0deg");
    expect(has(drawn, `pane-task-${OTTO_TASK}`)).toBe(false);
    expect(has(drawn, "pane-more-otto")).toBe(false);
    // Pip's tasks stay as they were.
    expect(has(drawn, "pane-task-agent:pip:plan")).toBe(true);
    expect(JSON.parse(native.settings.get(FOLDED_KEY) as string)).toEqual({
      "gateway-a": ["otto"],
    });

    // Drawn again, as after a relaunch: still folded, until unfolded.
    const again = await draw(client, undefined, null, false, true);
    expect(fold(again).props.accessibilityState).toEqual({ expanded: false });
    expect(has(again, `pane-task-${OTTO_TASK}`)).toBe(false);
    await press(fold(again));
    expect(fold(again).props.accessibilityState).toEqual({ expanded: true });
    expect(has(again, `pane-task-${OTTO_TASK}`)).toBe(true);
    expect(has(again, "pane-more-otto")).toBe(true);
    expect(JSON.parse(native.settings.get(FOLDED_KEY) as string)).toEqual({});
  });

  it("F-695: the open task stays in view while its bot is folded", async () => {
    const { client } = await phone({ ottoTasks: 4 });
    const drawn = await draw(client, undefined, null, false, true, "agent:otto:more-3");
    await press(one(drawn, "pane-fold-otto"));
    expect(has(drawn, "pane-task-agent:otto:more-3")).toBe(true);
    expect(has(drawn, `pane-task-${OTTO_TASK}`)).toBe(false);
    expect(has(drawn, "pane-task-agent:otto:more-0")).toBe(false);
    expect(has(drawn, "pane-more-otto")).toBe(false);
  });

  it("F-695: until the gateway says which it is, no bot offers a chevron, so no fold is kept under no gateway", async () => {
    const { client } = await phone({ ottoTasks: 4 });
    const drawn = await draw(client, undefined, null, false, true, null, true);
    expect(has(drawn, "pane-fold-otto")).toBe(false);
    expect(has(drawn, `pane-task-${OTTO_TASK}`)).toBe(true);
  });

  it("F-695: Show all on a bot with more tasks than a store holds listeners draws every one", async () => {
    const { client } = await phone({ ottoTasks: 40 });
    const drawn = await draw(client, undefined, null, false, true);
    await press(one(drawn, "pane-more-otto"));
    expect(has(drawn, "pane-task-agent:otto:more-39")).toBe(true);
  });
});

describe("hiding a bot", () => {
  it("F-027 F-399: Hide moves the bot into a Hidden bots section at the foot, folded, where it keeps its row; Unhide brings it back", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    await choose((await hold(drawn, "bot-otto"))!, "Hide from sidebar");
    expect(native.announced).toContain("Otto is hidden. Hidden bots keep working.");
    await settle(() => made.client.state.sidebar?.prefs?.hidden.includes("otto") === true);
    expect(where(drawn)).toEqual({ pinned: [], rows: ["pip"] });
    const toggle = one(drawn, "hidden-toggle");
    expect(toggle.props.accessibilityLabel).toBe("Hidden bots, 1");
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });
    await press(toggle);
    expect(where(drawn)).toEqual({ pinned: [], rows: ["pip", "otto"] });
    // Its row still says what it does: hidden bots keep working.
    expect(one(drawn, "bot-otto").props.accessibilityLabel).toMatch(/^Otto, 1 task/);
    const sheet = (await hold(drawn, "bot-otto"))!;
    expect(sheet.options.options).toEqual(["New task", "Profile", "Unhide", "Cancel"]);
    await press(one(drawn, "unhide-otto"));
    await settle(() => !has(drawn, "hidden-toggle"));
    expect(where(drawn)).toEqual({ pinned: [], rows: ["otto", "pip"] });
    expect(made.kept.prefs).toMatchObject({ hidden: [] });
    // Hidden again, the section comes back folded.
    await choose((await hold(drawn, "bot-otto"))!, "Hide from sidebar");
    await settle(() => has(drawn, "hidden-toggle"));
    expect(one(drawn, "hidden-toggle").props.accessibilityState).toEqual({ expanded: false });
  });

  it("F-027: with every bot hidden, Home shows Show hidden bots", async () => {
    const made = await phone({
      prefs: { pins: [], sections: [], hidden: ["otto", "pip"], order: [] },
    });
    const drawn = await draw(made.client);
    expect(where(drawn)).toEqual({ pinned: [], rows: [] });
    const toggle = one(drawn, "hidden-toggle");
    expect(textOf(toggle)).toBe("Show hidden bots2");
    await press(toggle);
    expect(textOf(one(drawn, "hidden-toggle"))).toBe("Hidden bots2");
    expect(where(drawn).rows).toEqual(["otto", "pip"]);
  });
});

describe("swiping a row", () => {
  it("F-244 F-399: a swipe left shows Pin and Hide behind the row; Pin pins it, and the row closes", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    expect(has(drawn, "swipe-pin-otto")).toBe(false);
    expect(await swipe(drawn, "otto", -120)).toBe(true);
    expect(textOf(one(drawn, "swipe-pin-otto"))).toBe("Pin");
    expect(textOf(one(drawn, "swipe-hide-otto"))).toBe("Hide");
    expect(native.moves.at(-1)).toEqual({ how: "spring", to: -168 });
    await press(one(drawn, "swipe-pin-otto"));
    expect(where(drawn)).toEqual({ pinned: ["otto"], rows: ["pip"] });
    await settle(() => made.client.state.sidebar?.prefs?.pins.includes("otto") === true);
    expect(has(drawn, "swipe-pin-otto")).toBe(false);
  });

  it("F-244: a row slides only for a sideways move: a tap, a hold and Home's scroll stay theirs; a tap or a scroll closes an open row", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    // Up or down, or hardly moved: not the row's.
    expect(await swipe(drawn, "otto", 0, 40)).toBe(false);
    expect(await swipe(drawn, "otto", -4, 1)).toBe(false);
    expect(has(drawn, "swipe-hide-otto")).toBe(false);
    await swipe(drawn, "otto", -120);
    expect(has(drawn, "swipe-hide-otto")).toBe(true);
    // A tap on a row while one is open closes it, and opens nothing.
    await press(one(drawn, "bot-pip"));
    expect(has(drawn, "swipe-hide-otto")).toBe(false);
    await swipe(drawn, "otto", -120);
    await act(async () => one(drawn, "home").props.onScrollBeginDrag());
    expect(has(drawn, "swipe-hide-otto")).toBe(false);
  });

  it("F-244: with Reduce Motion on, the row doesn't follow the finger and its actions appear without sliding", async () => {
    native.reduceMotion = true;
    const made = await phone();
    const drawn = await draw(made.client);
    native.moves = [];
    await swipe(drawn, "otto", -120);
    expect(native.moves).toEqual([{ how: "set", to: -168 }]);
    expect(has(drawn, "swipe-pin-otto")).toBe(true);
  });

  it("F-244 F-399: VoiceOver has the same choices as the row's actions, and they act", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    const row = one(drawn, "bot-otto");
    expect(row.props.accessibilityActions).toEqual([
      { name: "new", label: "New task" },
      { name: "profile", label: "Profile" },
      { name: "pin", label: "Pin" },
      { name: "section", label: "Move to…" },
      { name: "move-down", label: "Move down" },
      { name: "hide", label: "Hide from sidebar" },
    ]);
    await act(async () => row.props.onAccessibilityAction({ nativeEvent: { actionName: "pin" } }));
    expect(where(drawn)).toEqual({ pinned: ["otto"], rows: ["pip"] });
  });
});

describe("moving bots on Home", () => {
  const button = (drawn: Drawn, label: string) =>
    drawn.renderer.root.find(
      (node) => (node.type as unknown) === "Pressable" && node.props.accessibilityLabel === label,
    );

  it("F-016: VoiceOver opens Move to; a new section retries a conflict and keeps the other device's hidden bot and order", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    const row = one(drawn, "bot-otto");
    await act(async () =>
      row.props.onAccessibilityAction({ nativeEvent: { actionName: "section" } }),
    );
    expect(button(drawn, "Create section").props.disabled).toBe(true);
    await act(async () => one(drawn, "section-name").props.onChangeText("  Field   work "));
    const set = made.gateway.handlers["users.prefs.set"]!;
    let first = true;
    made.gateway.handlers["users.prefs.set"] = (params) => {
      if (first) {
        first = false;
        made.kept.prefs = { hidden: ["main"], order: ["pip", "otto"], rev: 1 };
      }
      return set(params);
    };
    await press(button(drawn, "Create section"));
    await settle(() => made.client.state.sidebar?.prefs?.rev === 2);
    expect(made.kept.prefs).toMatchObject({
      hidden: ["main"],
      order: ["pip", "otto"],
      sections: [{ name: "Field work", bots: ["otto"] }],
    });
    expect(prefsSet(made)).toHaveLength(2);
    expect(has(drawn, "section-Field work")).toBe(true);
  });

  it("F-016: a writing connection without a durable user keeps its section only on this phone for this gateway", async () => {
    const made = await phone({ identity: false });
    const store = settings();
    const drawn = await draw(made.client, createArrangements(store));
    await choose((await hold(drawn, "bot-otto"))!, "Move to…");
    expect(textOf(drawn.renderer.root)).toContain(W.deviceOnly);
    await act(async () => one(drawn, "section-name").props.onChangeText("Planning"));
    await press(button(drawn, "Create section"));
    expect(createArrangements(store).get("gateway-a")?.sections).toEqual([
      { name: "Planning", bots: ["otto"] },
    ]);
    expect(createArrangements(store).get("gateway-b")).toBeNull();
    expect(prefsSet(made)).toEqual([]);
  });

  it("F-016: a section choice shown before another device deletes the section cannot recreate it", async () => {
    const made = await phone({ prefs: { sections: [{ name: "Planning", bots: ["pip"] }] } });
    const drawn = await draw(made.client);
    await choose((await hold(drawn, "bot-otto"))!, "Move to…");
    const chooseOld = button(drawn, "Move to Planning").props.onPress;
    await act(async () => changedElsewhere(made, { sections: [], rev: 1 }));
    await settle(() => made.client.state.sidebar?.prefs?.rev === 1);
    await act(async () => chooseOld());
    expect(textOf(one(drawn, "task-notice-text"))).toBe(W.changed);
    expect(prefsSet(made)).toEqual([]);
  });

  it.each([
    {
      choice: "Move to Planning",
      before: [{ name: "Planning", bots: ["pip"] }],
      after: [],
      reason: "That section no longer exists.",
    },
    {
      choice: "Remove from Planning",
      before: [{ name: "Planning", bots: ["pip", "otto"] }],
      after: [
        { name: "Planning", bots: ["pip"] },
        { name: "Research", bots: ["otto"] },
      ],
      reason: "The bot is no longer in that section.",
    },
  ])(
    "F-016: $choice preserves the other device's edit when the first write conflicts",
    async ({ choice, before, after, reason }) => {
      const made = await phone({ prefs: { sections: before } });
      const drawn = await draw(made.client);
      await choose((await hold(drawn, "bot-otto"))!, "Move to…");
      const concurrent = { sections: after, order: ["pip", "otto"], rev: 1 };
      const set = made.gateway.handlers["users.prefs.set"]!;
      made.gateway.handlers["users.prefs.set"] = (params) => {
        made.gateway.handlers["users.prefs.set"] = set;
        made.kept.prefs = concurrent;
        return set(params);
      };

      await press(button(drawn, choice));
      expect(made.kept.prefs).toEqual(concurrent);
      expect(prefsSet(made)).toHaveLength(1);
      expect(textOf(one(drawn, "task-notice-text"))).toContain(reason);
    },
  );

  const editOrder = async (drawn: Drawn) => {
    await press(one(drawn, "home-sort"));
    const sheet = native.sheets.at(-1)!;
    await choose(sheet, "Edit order");
    return sheet;
  };
  const adjust = (drawn: Drawn, id: string, actionName: "increment" | "decrement") =>
    act(async () =>
      one(drawn, `order-handle-${id}`).props.onAccessibilityAction({ nativeEvent: { actionName } }),
    );

  it("F-417: Home's Sort opens Edit order and Done keeps the handle's move alongside another device's change", async () => {
    const made = await phone({ prefs: { order: ["otto", "pip"] } });
    const drawn = await draw(made.client);
    await editOrder(drawn);
    await adjust(drawn, "pip", "decrement");
    expect(prefsSet(made)).toHaveLength(0);
    const set = made.gateway.handlers["users.prefs.set"]!;
    made.gateway.handlers["users.prefs.set"] = (params) => {
      made.gateway.handlers["users.prefs.set"] = set;
      made.kept.prefs = { order: ["otto", "pip"], hidden: ["main"], rev: 1 };
      return set(params);
    };
    await press(one(drawn, "order-done"));
    await settle(() => made.client.state.sidebar?.prefs?.rev === 2);
    expect(where(drawn).rows).toEqual(["pip", "otto"]);
    expect(made.kept.prefs).toMatchObject({ order: ["pip", "otto"], hidden: ["main"], rev: 2 });
    expect(prefsSet(made)).toHaveLength(2);
  });

  it("F-417: an edited section stays intact when another device pins one of its bots before Done", async () => {
    const made = await phone({
      prefs: { sections: [{ name: "Planning", bots: ["pip", "otto"] }] },
    });
    const drawn = await draw(made.client);
    await editOrder(drawn);
    await adjust(drawn, "pip", "decrement");
    const remote = {
      sections: [{ name: "Planning", bots: ["otto", "pip"] }],
      pins: ["pip"],
      rev: 1,
    };
    changedElsewhere(made, remote);
    await settle(() => made.client.state.sidebar?.prefs?.pins.includes("pip") === true);
    await press(one(drawn, "order-done"));
    await settle(() => has(drawn, "task-notice-text"));
    expect(textOf(one(drawn, "task-notice-text"))).toContain(W.changed);
    expect(made.kept.prefs).toEqual(remote);
    expect(prefsSet(made)).toEqual([]);
  });

  it("F-417: Cancel discards a draft and device-only Done keeps the new order for the next launch", async () => {
    const made = await phone({ identity: false });
    const store = settings();
    const local = createArrangements(store);
    const drawn = await draw(made.client, local);
    expect((await editOrder(drawn)).options.message).toBe("This device only");
    await adjust(drawn, "otto", "increment");
    await press(button(drawn, "Cancel"));
    expect(where(drawn).rows).toEqual(["otto", "pip"]);
    expect(local.get("gateway-a")).toBeNull();
    await editOrder(drawn);
    await adjust(drawn, "otto", "increment");
    await press(one(drawn, "order-done"));
    const relaunched = await draw(made.client, createArrangements(store));
    expect(where(relaunched).rows).toEqual(["pip", "otto"]);
    expect(prefsSet(made)).toEqual([]);
  });

  it.each(["order", "pins"] as const)(
    "F-417: Done keeps a live bot outside the phone's 32-bot roster in its saved %s slot",
    async (field) => {
      const made = await phone({
        extras: Array.from({ length: 31 }, (_, i) => `extra-${i}`),
        prefs: { [field]: ["otto", "extra-0", "pip"] },
      });
      expect(made.client.state.bots).toHaveLength(32);
      expect(made.client.state.bots.some((bot) => bot.id === "extra-0")).toBe(false);
      const drawn = await draw(made.client);
      await editOrder(drawn);
      await adjust(drawn, "pip", "decrement");
      await press(one(drawn, "order-done"));
      await settle(
        () => made.client.state.sidebar?.prefs?.rev === 1 || has(drawn, "task-notice-text"),
      );
      expect(prefsSet(made)).toHaveLength(1);
      expect(made.client.state.sidebar?.prefs?.[field].slice(0, 3)).toEqual([
        "pip",
        "extra-0",
        "otto",
      ]);
    },
  );

  it("F-417: a handle drops a vanished bot from the order and keeps an unrelated order added during a conflict", async () => {
    const extras: string[] = [];
    const made = await phone({ prefs: { order: ["otto", "gone", "pip"] }, extras });
    const drawn = await draw(made.client);
    await editOrder(drawn);
    await adjust(drawn, "otto", "increment");
    // A bot newly listed on the other device was never shown as gone here.
    const set = made.gateway.handlers["users.prefs.set"]!;
    made.gateway.handlers["users.prefs.set"] = (params) => {
      made.gateway.handlers["users.prefs.set"] = set;
      extras.push("new");
      made.kept.prefs = { order: ["otto", "gone", "pip", "new"], rev: 1 };
      return set(params);
    };
    await press(one(drawn, "order-done"));
    await settle(() => made.client.state.sidebar?.prefs?.rev === 2);
    expect(made.kept.prefs).toMatchObject({ order: ["pip", "otto", "new"] });
  });

  it.each(["order", "pins"] as const)(
    "F-417: a retry preserves the %s slot of a bot restored on another device",
    async (field) => {
      const extras: string[] = [];
      const made = await phone({ prefs: { [field]: ["otto", "gone", "pip"] }, extras });
      const drawn = await draw(made.client);
      await editOrder(drawn);
      await adjust(drawn, "pip", "decrement");
      const set = made.gateway.handlers["users.prefs.set"]!;
      made.gateway.handlers["users.prefs.set"] = (params) => {
        made.gateway.handlers["users.prefs.set"] = set;
        extras.push("gone");
        made.kept.prefs = { [field]: ["gone", "otto", "pip"], rev: 1 };
        return set(params);
      };
      await press(one(drawn, "order-done"));
      await settle(() => made.client.state.sidebar?.prefs?.rev === 2);
      expect(prefsSet(made)).toHaveLength(2);
      expect(made.kept.prefs).toMatchObject({ [field]: ["gone", "pip", "otto"] });
    },
  );

  it("F-417: Edit order stays open and keeps its draft across a same-gateway reconnect, and closes when another gateway answers", async () => {
    const made = await phone({ prefs: { order: ["otto", "pip"] } });
    const drawn = await draw(made.client);
    await editOrder(drawn);
    await adjust(drawn, "pip", "decrement");
    const releaseIdentity = await reconnectUnnamed(made);
    expect(has(drawn, "order-editor")).toBe(true);
    await act(async () => releaseIdentity());
    await settle(() => made.client.state.connection.gatewayId === "gateway-a");
    expect(has(drawn, "order-editor")).toBe(true);
    await press(one(drawn, "order-done"));
    await settle(() => made.client.state.sidebar?.prefs?.rev === 1);
    expect(where(drawn).rows).toEqual(["pip", "otto"]);
    expect(made.kept.prefs).toMatchObject({ order: ["pip", "otto"], rev: 1 });

    // When another gateway answers at the same address, the open editor closes.
    await editOrder(drawn);
    expect(has(drawn, "order-editor")).toBe(true);
    made.id.value = "gateway-b";
    made.gateway.dropAll();
    await settle(() => made.client.state.connection.gatewayId === "gateway-b");
    expect(has(drawn, "order-editor")).toBe(false);
  });

  it("F-417: Done pressed while a same-gateway reconnect asks who it is saves once the gateway answers", async () => {
    const made = await phone({ prefs: { order: ["otto", "pip"] } });
    const drawn = await draw(made.client);
    await editOrder(drawn);
    await adjust(drawn, "pip", "decrement");
    const releaseIdentity = await reconnectUnnamed(made);
    await press(one(drawn, "order-done"));
    expect(has(drawn, "order-editor")).toBe(false);
    expect(drawn.commands.filter((command) => command.type === "changeSidebar")).toEqual([]);
    await act(async () => releaseIdentity());
    await settle(() => made.client.state.sidebar?.prefs?.rev === 1);
    expect(where(drawn).rows).toEqual(["pip", "otto"]);
    expect(made.kept.prefs).toMatchObject({ order: ["pip", "otto"], rev: 1 });
    expect(has(drawn, "task-notice-text")).toBe(false);
  });

  it("F-016: Move to section stays open across a same-gateway reconnect and closes when another gateway answers", async () => {
    const made = await phone({ prefs: { sections: [{ name: "Planning", bots: [] }] } });
    const drawn = await draw(made.client);
    await choose((await hold(drawn, "bot-otto"))!, "Move to…");
    expect(has(drawn, "section-name")).toBe(true);
    const releaseIdentity = await reconnectUnnamed(made);
    expect(has(drawn, "section-name")).toBe(true);
    await act(async () => releaseIdentity());
    await settle(() => made.client.state.connection.gatewayId === "gateway-a");
    expect(has(drawn, "section-name")).toBe(true);

    made.id.value = "gateway-b";
    made.gateway.dropAll();
    await settle(() => made.client.state.connection.gatewayId === "gateway-b");
    expect(has(drawn, "section-name")).toBe(false);
  });

  it("F-624: a VoiceOver move retries a conflict without losing another device's changes", async () => {
    const made = await phone({ prefs: { pins: [], sections: [], hidden: [], order: [] } });
    const set = made.gateway.handlers["users.prefs.set"]!;
    let conflict = true;
    made.gateway.handlers["users.prefs.set"] = (params) => {
      if (conflict) {
        conflict = false;
        made.kept.prefs = { pins: [], sections: [], hidden: ["main"], order: [], rev: 1 };
      }
      return set(params);
    };
    const drawn = await draw(made.client);
    const row = one(drawn, "bot-pip");
    expect(row.props.accessibilityActions).toContainEqual({ name: "move-up", label: "Move up" });
    await act(async () =>
      row.props.onAccessibilityAction({ nativeEvent: { actionName: "move-up" } }),
    );
    await settle(() => made.client.state.sidebar?.prefs?.rev === 2);
    expect(where(drawn).rows).toEqual(["pip", "otto"]);
    expect(made.kept.prefs).toMatchObject({ order: ["pip", "otto"], hidden: ["main"], rev: 2 });
    expect(drawn.commands.filter((command) => command.type === "changeSidebar")).toHaveLength(1);
    expect(prefsSet(made)).toHaveLength(2);
    expect(has(drawn, "task-notice-text")).toBe(false);
  });

  it("F-624: a read-only connection shows the shared order and offers no move actions", async () => {
    const made = await phone({
      read: true,
      prefs: { pins: [], sections: [], hidden: [], order: ["pip", "otto"] },
    });
    const drawn = await draw(made.client);
    expect(where(drawn).rows).toEqual(["pip", "otto"]);
    expect(has(drawn, "home-sort")).toBe(false);
    expect((await hold(drawn, "bot-pip"))!.options.options).toEqual(["Profile", "Cancel"]);
    expect(one(drawn, "bot-pip").props.accessibilityActions).toEqual([
      { name: "profile", label: "Profile" },
    ]);
  });
});

describe("where the gateway keeps none", () => {
  it("F-014 F-027 F-266: on a shared-token connection the phone keeps it for this gateway, the sheet says This device only, and nothing is asked of the gateway", async () => {
    const made = await phone({ identity: false });
    const drawn = await draw(made.client);
    const sheet = (await hold(drawn, "bot-otto"))!;
    expect(sheet.options).toMatchObject({
      title: "Otto",
      message: "This device only",
      options: [
        "New task",
        "Profile",
        "Pin",
        "Move to…",
        "Move down",
        "Hide from sidebar",
        "Cancel",
      ],
    });
    await choose(sheet, "Pin");
    expect(where(drawn)).toEqual({ pinned: ["otto"], rows: ["pip"] });
    expect(drawn.arrangements.get("gateway-a")).toMatchObject({ pins: ["otto"] });
    expect(prefsSet(made)).toEqual([]);
    expect(one(drawn, "bot-pip").props.accessibilityActions[2]).toEqual({
      name: "pin",
      label: "Pin, this device only",
    });
    // Another gateway at the address: its own arrangement, which has nothing.
    made.id.value = "gateway-b";
    made.gateway.dropAll();
    await settle(() => made.client.state.connection.gatewayId === "gateway-b");
    await settle(() => where(drawn).pinned.length === 0);
    expect(where(drawn)).toEqual({ pinned: [], rows: ["otto", "pip"] });
    // The first again: its own.
    made.id.value = "gateway-a";
    made.gateway.dropAll();
    await settle(() => where(drawn).pinned.includes("otto"));
  });

  it("F-014: on a read-only connection whose gateway holds none, the phone keeps its own too", async () => {
    const made = await phone({ read: true });
    const drawn = await draw(made.client);
    const sheet = (await hold(drawn, "bot-otto"))!;
    expect(sheet.options).toMatchObject({
      message: "This device only",
      options: ["Profile", "Pin", "Hide from sidebar", "Cancel"],
    });
    await choose(sheet, "Hide from sidebar");
    expect(where(drawn)).toEqual({ pinned: [], rows: ["pip"] });
    expect(prefsSet(made)).toEqual([]);
  });

  it("F-014: a read-only connection with a gateway arrangement offers Profile with no swipe", async () => {
    const made = await phone({
      read: true,
      prefs: { pins: ["pip"], sections: [], hidden: [], order: [] },
    });
    const drawn = await draw(made.client);
    expect(where(drawn)).toEqual({ pinned: ["pip"], rows: ["otto"] });
    expect((await hold(drawn, "bot-otto"))?.options.options).toEqual(["Profile", "Cancel"]);
    expect((await hold(drawn, "pin-pip"))?.options.options).toEqual(["Profile", "Cancel"]);
    expect(one(drawn, "bot-otto").props.accessibilityActions).toEqual([
      { name: "profile", label: "Profile" },
    ]);
    expect(
      drawn.renderer.root.findAll((node) => (node.type as unknown) === "Animated.View"),
    ).toHaveLength(0);
  });
});

describe("a choice, checked again when it is made", () => {
  const notice = (drawn: Drawn) => textOf(one(drawn, "task-notice-text"));

  it("F-014 F-266: a sheet that said This device only never writes to the gateway, even once the gateway keeps one", async () => {
    const made = await phone({ identity: false });
    const drawn = await draw(made.client);
    const sheet = (await hold(drawn, "bot-otto"))!;
    expect(sheet.options.message).toBe("This device only");
    made.identity.durable = true;
    changedElsewhere(made, undefined);
    await settle(() => made.client.state.sidebar?.status === "ok");
    await choose(sheet, "Pin");
    expect(notice(drawn)).toBe(W.changed);
    expect(prefsSet(made)).toEqual([]);
    expect(drawn.arrangements.get("gateway-a")).toBeNull();
    expect(where(drawn)).toEqual({ pinned: [], rows: ["otto", "pip"] });
  });

  it("F-014 F-027: a Pin offered for a bot another device has since hidden does nothing, and says why", async () => {
    const made = await phone({ prefs: { pins: [], sections: [], hidden: [], order: [] } });
    const drawn = await draw(made.client);
    const sheet = (await hold(drawn, "bot-otto"))!;
    changedElsewhere(made, { pins: [], sections: [], hidden: ["otto"], order: [], rev: 1 });
    await settle(() => where(drawn).rows.length === 1);
    await choose(sheet, "Pin");
    expect(notice(drawn)).toBe(W.changed);
    expect(prefsSet(made)).toEqual([]);
    expect(made.kept.prefs).toMatchObject({ pins: [], hidden: ["otto"] });
  });

  it("a choice for a bot the gateway no longer lists does nothing, and says why", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    const sheet = (await hold(drawn, "bot-pip"))!;
    made.gateway.handlers["agents.list"] = () => ({
      defaultId: "main",
      agents: [
        { id: "main", identity: { name: "Juniper" } },
        { id: "otto", identity: { name: "Otto" } },
      ],
    });
    made.gateway.dropAll();
    await settle(
      () =>
        made.client.state.connection.gatewayId === "gateway-a" &&
        !made.client.state.bots.some((bot) => bot.id === "pip"),
    );
    await choose(sheet, "Pin");
    expect(notice(drawn)).toBe(W.changed);
    expect(prefsSet(made)).toEqual([]);
  });

  it("F-014: a preference read that failed offers no Pin or Hide, nor a swipe, until the gateway answers", async () => {
    const made = prefsGateway();
    const answer = made.gateway.handlers["users.prefs.get"]!;
    made.gateway.handlers["users.prefs.get"] = () => {
      throw new GatewayError({ code: "FORBIDDEN", message: "refused" });
    };
    const { client } = await openTask({ gateway: made.gateway, key: OTTO_TASK });
    clients.push(client);
    await until(
      () =>
        client.state.connection.gatewayId === "gateway-a" &&
        made.gateway.calls("users.prefs.get").length > 0,
    );
    // Its refusal reaches the client.
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    const drawn = await draw(client);
    expect((await hold(drawn, "bot-otto"))!.options.options).toEqual([
      "New task",
      "Profile",
      "Cancel",
    ]);
    expect(
      drawn.renderer.root.findAll((node) => (node.type as unknown) === "Animated.View"),
    ).toHaveLength(0);
    made.gateway.handlers["users.prefs.get"] = answer;
    changedElsewhere(made, undefined);
    await settle(() => client.state.sidebar?.status === "ok");
    expect((await hold(drawn, "bot-otto"))!.options.options).toEqual([
      "New task",
      "Profile",
      "Pin",
      "Move to…",
      "Move down",
      "Hide from sidebar",
      "Cancel",
    ]);
  });
});

describe("a refresh of Home after the first read of the preferences failed", () => {
  it("F-014: reads them again, so Pin and Hide are offered once the gateway answers", async () => {
    const made = prefsGateway();
    const answer = made.gateway.handlers["users.prefs.get"]!;
    // A refusal core doesn't ask again by itself.
    made.gateway.handlers["users.prefs.get"] = () => {
      throw new GatewayError({ code: "FORBIDDEN", message: "refused" });
    };
    const { client } = await openTask({ gateway: made.gateway, key: OTTO_TASK });
    clients.push(client);
    await until(
      () =>
        client.state.connection.gatewayId === "gateway-a" &&
        made.gateway.calls("users.prefs.get").length > 0,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(client.state.sidebar?.status).toBe("unknown");
    const drawn = await draw(client);
    made.gateway.handlers["users.prefs.get"] = answer;
    // Nothing reads them again by itself.
    const reads = made.gateway.calls("users.prefs.get").length;
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
    expect(made.gateway.calls("users.prefs.get")).toHaveLength(reads);
    expect(client.state.sidebar?.status).toBe("unknown");
    // Home pulled down, with no event from the gateway.
    const home = drawn.renderer.root.find(
      (node) => (node.type as unknown) === "ScrollView" && node.props.refreshControl,
    );
    await act(async () => home.props.refreshControl.props.onRefresh());
    await settle(() => client.state.sidebar?.status === "ok");
    expect((await hold(drawn, "bot-otto"))!.options.options).toEqual([
      "New task",
      "Profile",
      "Pin",
      "Move to…",
      "Move down",
      "Hide from sidebar",
      "Cancel",
    ]);
  });
});

describe("one change at a time, and only where it was offered", () => {
  it("F-014: a Pin still on its way never lands after a later Unpin", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    const release = holdNextRead(made);
    await choose((await hold(drawn, "bot-otto"))!, "Pin");
    expect(where(drawn).pinned).toEqual(["otto"]);
    await choose((await hold(drawn, "pin-otto"))!, "Unpin");
    expect(where(drawn).pinned).toEqual([]);
    await act(async () => release());
    await settle(() => made.client.state.sidebar?.prefs?.rev === 2);
    expect(made.kept.prefs).toMatchObject({ pins: [], rev: 2 });
    expect(where(drawn)).toEqual({ pinned: [], rows: ["otto", "pip"] });
  });

  it("F-014: a change waiting its turn goes only to the gateway it was offered on, never to another at the address", async () => {
    const made = await phone();
    const drawn = await draw(made.client);
    const release = holdNextRead(made);
    await choose((await hold(drawn, "bot-otto"))!, "Pin");
    await choose((await hold(drawn, "bot-pip"))!, "Hide from sidebar");
    made.id.value = "gateway-b";
    made.gateway.dropAll();
    await settle(() => made.client.state.connection.gatewayId === "gateway-b");
    await act(async () => release());
    await settle(() => drawn.commands.filter((c) => c.type === "changeSidebar").length === 2);
    await act(async () => void (await Promise.allSettled(drawn.answers)));
    expect(prefsSet(made)).toEqual([]);
    expect(made.kept.prefs).toBeUndefined();
    expect(where(drawn)).toEqual({ pinned: [], rows: ["otto", "pip"] });
  });

  it("F-244: a row swiped open closes when another device takes its bot out of the rows", async () => {
    const made = await phone({ prefs: { pins: [], sections: [], hidden: [], order: [] } });
    const drawn = await draw(made.client);
    await swipe(drawn, "otto", -120);
    expect(has(drawn, "swipe-pin-otto")).toBe(true);
    changedElsewhere(made, { pins: ["otto"], sections: [], hidden: [], order: [], rev: 1 });
    await settle(() => where(drawn).pinned.includes("otto"));
    changedElsewhere(made, { pins: [], sections: [], hidden: [], order: [], rev: 2 });
    await settle(() => where(drawn).rows.includes("otto"));
    expect(has(drawn, "swipe-pin-otto")).toBe(false);
  });
});

describe("what a change says of itself", () => {
  const notice = (drawn: Drawn) => textOf(one(drawn, "task-notice-text"));

  it("F-027: a Hide the gateway refuses is never said as done", async () => {
    const made = await phone();
    made.gateway.handlers["users.prefs.set"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "store busy" });
    };
    const drawn = await draw(made.client);
    await choose((await hold(drawn, "bot-otto"))!, "Hide from sidebar");
    await settle(() => has(drawn, "task-notice-text"));
    expect(native.announced).toEqual([notice(drawn)]);
    expect(notice(drawn)).toMatch(/^Couldn't hide Otto\. /);
  });

  it("F-014: a change whose answer the connection lost says it couldn't be confirmed, and the next read shows what the gateway kept", async () => {
    const made = await phone();
    const keep = made.gateway.handlers["users.prefs.set"]!;
    made.gateway.handlers["users.prefs.set"] = (params) => {
      // Kept, and the connection drops before the answer goes.
      keep(params);
      made.gateway.handlers["users.prefs.set"] = keep;
      made.gateway.dropAll();
      return new Promise(() => {});
    };
    const drawn = await draw(made.client);
    await choose((await hold(drawn, "bot-otto"))!, "Pin");
    await settle(() => has(drawn, "task-notice-text"));
    expect(notice(drawn)).toBe(W.unconfirmed("Otto"));
    await settle(() => where(drawn).pinned.includes("otto"));
    expect(made.kept.prefs).toMatchObject({ pins: ["otto"], rev: 1 });
  });

  it("F-014: a change this iPhone couldn't save says so, shows nothing, and isn't said as done", async () => {
    const made = await phone({ identity: false });
    const broken = {
      get: () => null,
      set: () => {
        throw new Error("the disk is full");
      },
    };
    const drawn = await draw(made.client, createArrangements(broken));
    await choose((await hold(drawn, "bot-otto"))!, "Hide from sidebar");
    expect(notice(drawn)).toBe("Couldn't hide Otto. This iPhone couldn't save it.");
    expect(native.announced).toEqual([notice(drawn)]);
    expect(where(drawn)).toEqual({ pinned: [], rows: ["otto", "pip"] });
    expect(drawn.arrangements.get("gateway-a")).toBeNull();
  });

  it("F-027: hidden on this device only, a pinned bot keeps its pin and its place, and Unhide puts it back there", async () => {
    const made = await phone({ identity: false });
    const drawn = await draw(made.client);
    await choose((await hold(drawn, "bot-otto"))!, "Pin");
    await choose((await hold(drawn, "bot-pip"))!, "Pin");
    expect(where(drawn).pinned).toEqual(["otto", "pip"]);
    await choose((await hold(drawn, "pin-otto"))!, "Hide from sidebar");
    expect(where(drawn)).toEqual({ pinned: ["pip"], rows: [] });
    expect(native.announced).toEqual(["Otto is hidden. Hidden bots keep working."]);
    await press(one(drawn, "hidden-toggle"));
    await press(one(drawn, "unhide-otto"));
    expect(where(drawn)).toEqual({ pinned: ["otto", "pip"], rows: [] });
  });

  it("F-027: a Hide past the 32 hidden bots this device keeps is refused and takes nothing with it", async () => {
    const old = Array.from({ length: 32 }, (_, index) => `gone-${index}`);
    const store = settings();
    store.set(
      ARRANGEMENTS_KEY,
      JSON.stringify({
        "gateway-a": {
          usedAt: 1,
          prefs: { pins: ["otto"], sections: [], hidden: old, order: [] },
        },
      }),
    );
    const made = await phone({ identity: false });
    const drawn = await draw(made.client, createArrangements(store));
    expect(where(drawn)).toEqual({ pinned: ["otto"], rows: ["pip"] });
    await choose((await hold(drawn, "pin-otto"))!, "Hide from sidebar");
    expect(notice(drawn)).toBe("Couldn't hide Otto. At most 32 bots can be hidden.");
    expect(native.announced).toEqual([notice(drawn)]);
    expect(where(drawn)).toEqual({ pinned: ["otto"], rows: ["pip"] });
    expect(drawn.arrangements.get("gateway-a")).toMatchObject({ pins: ["otto"], hidden: old });
  });
});
