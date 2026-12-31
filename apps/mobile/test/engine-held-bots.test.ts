// Home on iPhone on the engine (#53), rendered: Home over a real engine in this process
// (fixtures/engine-chat.ts) whose bots Otto and Pip have a task each, Otto's answered. Recent shows
// the task preview and Bots shows the time; no bot is lifted as the Main Bot, whatever its ID; New bot shows on a
// connection that may manage bots; and with every bot hidden on this phone, Home says Show hidden bots.
// Hiding, moving and swiping on the engine, kept on this phone and with no bot pin, are in
// engine-home-arrangement.test.ts. Every name and text is invented.

import { scrollOffset, splash } from "./row-gestures.ts";
import { createStore, type ClawtrateState } from "@clawtrate/core";
import { impactAsync } from "expo-haptics";
import { createElement, useEffect, useState, type ComponentProps, type ComponentType } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { waitForScreen as settle } from "./fixtures/render.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bot } from "../../../packages/engine-client/test/engine.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { createArrangements, type Arrangements } from "../src/arrangements.ts";
import { homeWork } from "../src/lists.ts";
import { machineLabel } from "../src/machine.ts";
import { LIST_WORDS } from "../src/presentation/summary.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Dot } from "../src/components/ui.tsx";
import { useFirstBot } from "../src/presentation/first-bot.ts";
import { Home } from "../src/screens/Home.tsx";
import { FONTS, S, ThemeContext, themeFor } from "../src/theme/index.ts";
import { NO_BOTS_WORDS } from "../../../packages/ui/src/whose.ts";
import { drawOver, engineChat, type EngineChat } from "./fixtures/engine-chat.ts";

type Sheet = {
  options: { title?: string; message?: string; options: string[]; cancelButtonIndex?: number };
  choose: (index: number) => void;
};
const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  copied: [] as string[],
  sheets: [] as Sheet[],
  /** Times the app put an open sheet away. */
  dismissed: 0,
  reduceMotion: false,
  motion: new Set<(reduce: boolean) => void>(),
  /** What moved a swiped row: set at once, or a spring. */
  moves: [] as Array<{ how: "set" | "spring"; to: number }>,
  /** Where Home's list was asked to scroll. */
  scrolls: [] as Array<{ index: number; viewPosition?: number }>,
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
    interpolate(config: object) {
      return config;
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
      addEventListener: (name: string, listener: (reduce: boolean) => void) => {
        if (name === "reduceMotionChanged") native.motion.add(listener);
        return { remove: () => native.motion.delete(listener) };
      },
      isReduceMotionEnabled: async () => native.reduceMotion,
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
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
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (text: string) => !!native.copied.push(text),
}));
vi.mock("../src/screens/FirstBot.tsx", () => ({
  FirstBot: () => createElement("View", { testID: "first-bot-name" }),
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

beforeEach(() => {
  native.announced = [];
  native.copied = [];
  native.sheets = [];
  native.dismissed = 0;
  native.reduceMotion = false;
  splash.mockClear();
  vi.mocked(impactAsync).mockClear();
  native.moves = [];
  native.scrolls = [];
});

/** Storage for the phone's own arrangements, kept in memory. */
function settings() {
  const data = new Map<string, string>();
  return {
    get: (key: string) => data.get(key) ?? null,
    set: (k: string, v: string) => void data.set(k, v),
  };
}

type Drawn = { renderer: ReactTestRenderer; chat: EngineChat; arrangements: Arrangements };

/**
 * Otto with his task and Pip with hers on an engine, and Home drawn over it with the phone's own
 * arrangements; `hidden` is what this phone kept hidden for the engine before, and `also` names
 * one more bot made there.
 */
async function home(
  hidden: string[] = [],
  also?: string,
  editable = false,
  selected = false,
  shape: (state: ClawtrateState) => ClawtrateState = (state) => state,
  recent = true,
  Screen: ComponentType<ComponentProps<typeof Home>> = Home,
): Promise<Drawn> {
  const chat = await engineChat([[{ type: "say", pieces: ["The disk is 91% full."] }]]);
  await chat.session.apply({
    type: "sendMessage",
    key: chat.key,
    text: "Is the disk full?",
    mode: "auto",
    attachmentIds: [],
  });
  await settle(() => chat.task().status === "done");
  const pip = await bot(chat.me, "Pip", "Plans the week.");
  await chat.session.apply({ type: "newTask", botId: pip, label: "Plan" });
  await settle(() => (chat.me.client.state.tasksByBot[pip]?.length ?? 0) > 0);
  if (also !== undefined) await bot(chat.me, also, "Looks after the other bots.");
  const arrangements = createArrangements(settings());
  const gatewayId = chat.me.client.state.connection.gatewayId!;
  for (const id of hidden) arrangements.change(gatewayId, { op: "hide", botId: id, hidden: true });
  const runtime = chat.runtime({
    arrangements,
    redactExcerpt: (text: string) => text,
    work: chat.me.client,
  } as never);
  const renderer = await drawOver(
    chat,
    (drawnState) => {
      const state = shape(drawnState);
      return createElement(Screen, {
        state: editable ? { ...state, sidebar: { status: "ok", prefs: null } } : state,
        seen: {},
        selectedKey: selected ? chat.key : null,
        besideChat: selected,
        onOpenBeside: selected ? vi.fn() : undefined,
        work: {
          ...homeWork(state, {}, runtime.drafts.list(gatewayId)),
          ...(!recent && { recent: [] }),
          allTasks: false,
          open: vi.fn(),
          start: vi.fn(),
          toggle: vi.fn(),
        },
        now: Date.now(),
        kept: null,
        onOpenBot: () => {},
        onOpenChat: () => {},
        onDuplicate: () => {},
        onNewBot: () => {},
        onProfile: () => {},
        onNewTask: () => {},
        onSettings: () => {},
        onSearch: () => {},
      });
    },
    {
      runtime,
      createNodeMock: (element) =>
        element.type === "ScrollView" ? { getNativeScrollRef: () => element } : null,
    },
  );
  return { renderer, chat, arrangements };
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
/** Whether the row a heading's title is drawn in holds the element with this test ID. */
function headingHolds(title: ReactTestInstance, id: string) {
  let row = title.parent;
  while (row && String(row.type) !== "View") row = row.parent;
  return row!.findAll((node) => node.props.testID === id).length > 0;
}
describe("Home on the engine", () => {
  it("#3721: at large type a narrow Home names both copies of a bot, including in VoiceOver", async () => {
    const before = native.window;
    native.window = { ...before, width: 320, fontScale: 2 };
    try {
      const machines = createStore<readonly Runtime[]>([]);
      const pair = async (generation: number) => {
        const chat = await engineChat([]);
        const runtime = chat.runtime({
          generation,
          machines,
          arrangements: createArrangements(settings()),
          redactExcerpt: (text) => text,
          engineSession: {
            host: `machine-${generation}.example`,
            computer: "Garden Mac",
            named: true,
            name: "iPhone",
            forget: vi.fn(),
          },
        });
        return { chat, runtime };
      };
      const one = await pair(1);
      const two = await pair(2);
      machines.set([one.runtime, two.runtime]);
      const props = {
        seen: {},
        now: Date.now(),
        kept: null,
        onOpenBot: vi.fn(),
        onDuplicate: vi.fn(),
        onProfile: vi.fn(),
        onNewTask: vi.fn(),
        onOpenChat: vi.fn(),
        onSettings: vi.fn(),
        onSearch: vi.fn(),
      };
      const open = vi.fn();
      const renderer = await drawOver(
        one.chat,
        (state) =>
          createElement(Home, {
            ...props,
            state,
            otherMachines: createElement(
              RuntimeContext.Provider,
              { value: two.runtime },
              createElement(Home, {
                ...props,
                state: two.chat.me.client.state,
                onOpenBot: open,
                embedded: true,
              }),
            ),
          }),
        { runtime: one.runtime, dark: true },
      );
      const rows = renderer.root.findAll(
        (node) => typeof node.type === "string" && node.props.testID === "bot-otto",
      );
      const toggles = renderer.root.findAll(
        (node) => typeof node.type === "string" && node.props.testID === "chats-toggle-otto",
      );
      expect(rows).toHaveLength(2);
      for (const [index, row] of rows.entries()) {
        const label = `Garden Mac ${index + 1}`;
        expect(textOf(row)).toContain(label);
        expect(row.props.accessibilityLabel).toContain(label);
        expect(toggles[index]!.props.accessibilityLabel).toContain(label);
      }
      await act(async () => rows[1]!.props.onPress({ nativeEvent: {} }));
      expect(open).toHaveBeenCalledWith("otto");
      expect(props.onOpenBot).not.toHaveBeenCalled();
    } finally {
      native.window = before;
    }
  });

  it("#1435: with two computers, Home's heading for one says what the app does while it tries again by itself, grey, with Reconnect while it is offline", async () => {
    const machines = createStore<readonly Runtime[]>([]);
    const pair = async (generation: number) => {
      const chat = await engineChat([]);
      const runtime = chat.runtime({
        generation,
        machines,
        arrangements: createArrangements(settings()),
        redactExcerpt: (text) => text,
        engineSession: {
          host: `machine-${generation}.example`,
          computer: "Garden Mac",
          named: true,
          name: "iPhone",
          forget: vi.fn(),
        },
      });
      return { chat, runtime };
    };
    const one = await pair(1);
    machines.set([one.runtime, (await pair(2)).runtime]);
    const { c } = themeFor("light");
    const refused = { code: "UNREACHABLE", message: "Connection refused.", hint: null };
    for (const [change, words, color, reconnect] of [
      [
        { status: "reconnecting", retryAt: Date.now() + 6_000 },
        "Offline, trying again",
        c["text-faint"],
        true,
      ],
      [{ status: "connecting", retryAt: null }, "Connecting", c["text-faint"], false],
      [{ status: "error", retryAt: null, error: refused }, "Offline", c.danger, true],
      [{ status: "pairing", retryAt: null }, "Pairing pending", c.warn, false],
      [{ status: "connected", retryAt: null }, "Connected", c["accent-line"], false],
    ] as const) {
      const renderer = await drawOver(
        one.chat,
        (state) =>
          createElement(Home, {
            state: { ...state, connection: { ...state.connection, ...change } },
            seen: {},
            now: Date.now(),
            kept: null,
            onOpenBot: () => {},
            onDuplicate: () => {},
            onProfile: () => {},
            onNewTask: () => {},
            onOpenChat: () => {},
            onSettings: () => {},
            onSearch: () => {},
          }),
        { runtime: one.runtime },
      );
      // The test's list leaves its header out: the machine's heading, after the pull's wave, is
      // drawn on its own.
      const list = renderer.root.find(
        (node) => String(node.type) === "ScrollView" && node.props.testID === "home",
      );
      const [, machineHeading] = list.props.ListHeaderComponent.props.children;
      let header!: ReactTestRenderer;
      await act(async () => {
        header = create(
          createElement(
            RuntimeContext.Provider,
            { value: one.runtime },
            createElement(ThemeContext.Provider, { value: themeFor("light") }, machineHeading),
          ),
        );
      });
      const title = header.root.find(
        (node) =>
          String(node.type) === "Text" &&
          node.props.accessibilityRole === "header" &&
          textOf(node) === "Garden Mac 1",
      );
      let heading = title.parent!;
      while (String(heading.type) !== "View") heading = heading.parent!;
      // VoiceOver reads the words as they are shown: the state's text has no label of its own.
      const [, state] = heading.findAll((node) => String(node.type) === "Text");
      expect(textOf(state!), change.status).toBe(words);
      expect(state!.props.accessibilityLabel, change.status).toBeUndefined();
      const dot = heading.findByType(Dot).children[0] as ReactTestInstance;
      expect(dot.props.style.backgroundColor, change.status).toBe(color);
      const buttons = heading.findAll(
        (node) =>
          String(node.type) === "Pressable" &&
          node.props.accessibilityLabel === "Reconnect to Garden Mac 1",
      );
      expect(buttons.map(textOf), change.status).toEqual(reconnect ? ["Reconnect"] : []);
      await act(async () => {
        header.unmount();
        renderer.unmount();
      });
    }
  });

  it("#5753: with two computers of one name, Home's line with no bots names the computer as its heading does", async () => {
    const machines = createStore<readonly Runtime[]>([]);
    const pair = async (generation: number) => {
      const chat = await engineChat([]);
      const runtime = chat.runtime({
        generation,
        machines,
        arrangements: createArrangements(settings()),
        redactExcerpt: (text) => text,
        engineSession: {
          host: `machine-${generation}.example`,
          computer: "Garden Mac",
          named: true,
          name: "iPhone",
          forget: vi.fn(),
        },
      });
      return { chat, runtime };
    };
    const one = await pair(1);
    const two = await pair(2);
    machines.set([one.runtime, two.runtime]);
    const renderer = await drawOver(
      two.chat,
      (state) =>
        createElement(Home, {
          state: { ...state, bots: [], tasksByBot: {} },
          seen: {},
          now: Date.now(),
          kept: null,
          onOpenBot: () => {},
          onDuplicate: () => {},
          onProfile: () => {},
          onNewTask: () => {},
          onOpenChat: () => {},
          onSettings: () => {},
          onSearch: () => {},
        }),
      { runtime: two.runtime },
    );
    expect(machineLabel(two.runtime)).toBe("Garden Mac 2");
    const [note] = renderer.root.findAll(
      (node) => typeof node.type === "string" && node.props.testID === "list-note-empty",
    );
    expect(textOf(note!)).toBe(`${LIST_WORDS.emptyTitle}No bots on Garden Mac 2 yet.`);
  });

  it("#4280: beside a Mac's own other engine, a row says in full that its bot works while Clawtrate is open, and its heading's Reconnect and a sentence say it too", async () => {
    const machines = createStore<readonly Runtime[]>([]);
    const pair = async (generation: number) => {
      const chat = await engineChat([]);
      const runtime = chat.runtime({
        generation,
        machines,
        arrangements: createArrangements(settings()),
        redactExcerpt: (text) => text,
        engineSession: {
          host: `machine-${generation}.example`,
          computer: "Garden Mac",
          named: true,
          withApp: generation === 2,
          name: "iPhone",
          forget: vi.fn(),
        },
      });
      return { chat, runtime };
    };
    const one = await pair(1);
    const two = await pair(2);
    machines.set([one.runtime, two.runtime]);
    let onMac = false;
    const usingMac = ({ tasksByBot }: ClawtrateState) =>
      Object.fromEntries(
        Object.entries(tasksByBot).map(([id, tasks]) => [
          id,
          tasks.map((task) => ({ ...task, usesMac: true as const })),
        ]),
      );
    const home = (bots: boolean, { chat, runtime } = two, change = {}, more = {}) =>
      drawOver(
        chat,
        (state) =>
          createElement(Home, {
            state: {
              ...state,
              connection: { ...state.connection, ...change },
              ...(!bots && { bots: [], tasksByBot: {} }),
              ...(onMac && { tasksByBot: usingMac(state) }),
            },
            seen: {},
            now: Date.now(),
            kept: null,
            onOpenBot: () => {},
            onDuplicate: () => {},
            onProfile: () => {},
            onNewTask: () => {},
            onOpenChat: () => {},
            onSettings: () => {},
            onSearch: () => {},
            ...more,
          }),
        { runtime },
      );
    // The list's header is drawn on its own, as the test's list leaves it out.
    const pressed = async (away: typeof one, label: string, more = {}) => {
      const drawn = await home(true, away, { status: "disconnected" }, more);
      const [list] = drawn.root.findAll(
        (node) => String(node.type) === "ScrollView" && node.props.testID === "home",
      );
      const [, heading] = list!.props.ListHeaderComponent.props.children;
      let header!: ReactTestRenderer;
      await act(async () => {
        header = create(
          createElement(
            RuntimeContext.Provider,
            { value: away.runtime },
            createElement(ThemeContext.Provider, { value: themeFor("light") }, heading),
          ),
        );
      });
      return header.root
        .findAll((node) => String(node.type) === "Pressable" && textOf(node) === label)
        .map((node) => node.props.accessibilityLabel);
    };
    const found = async (bots: boolean, id: RegExp) =>
      (await home(bots)).root.findAll(
        (node) => typeof node.type === "string" && id.test(String(node.props.testID)),
      )[0]!;
    const open = "Garden Mac, while Clawtrate is open";
    const preview = await found(true, /^bot-preview-/);
    expect(textOf(preview).startsWith(open)).toBe(true);
    expect(preview.props.numberOfLines).toBe(2);
    const row = await found(true, /^(bot|pin)-(?!preview)/);
    expect(row.props.accessibilityLabel).toMatch(new RegExp(`, ${open}$`));
    const note = await found(false, /^list-note-empty$/);
    expect(textOf(note)).toBe(
      `${LIST_WORDS.emptyTitle}No bots on Garden Mac (while Clawtrate is open) yet.`,
    );
    expect(await pressed(one, "Reconnect")).toEqual(["Reconnect to Garden Mac"]);
    expect(await pressed(two, "Reconnect")).toEqual([
      "Reconnect to Garden Mac (while Clawtrate is open)",
    ]);
    expect(await pressed(two, "Options", { onSessionEnded: () => {} })).toEqual([
      "Session options for Garden Mac (while Clawtrate is open)",
    ]);
    onMac = true;
    const mac = await found(true, /^mac-session$/);
    expect(mac.props.accessibilityLabel).toContain(" use Garden Mac (while Clawtrate is open), ");
  });

  it("F-707: one pull retries once with one impact, releases even on failure and lets you pull again", async () => {
    const drawn = await home();
    const control = () => one(drawn, "home").props.refreshControl.props;
    const retry = Promise.withResolvers<never>();
    vi.spyOn(drawn.chat.session, "apply").mockReturnValueOnce(retry.promise);
    await act(async () => {
      void control().onRefresh();
      void control().onRefresh();
    });
    expect(drawn.chat.commands).toEqual([{ type: "retry" }]);
    expect(control().refreshing).toBe(true);
    expect(splash).toHaveBeenCalledTimes(1);
    expect(impactAsync).toHaveBeenCalledExactlyOnceWith("medium");
    await act(async () => retry.reject(new Error("Offline")));
    expect(control().refreshing).toBe(false);
    await act(async () => control().onRefresh());
    expect(drawn.chat.commands).toEqual([{ type: "retry" }, { type: "retry" }]);
    expect(control().refreshing).toBe(false);
    expect(splash).toHaveBeenCalledTimes(2);
    expect(impactAsync).toHaveBeenCalledTimes(2);
  });

  it("F-553 F-707: Reduce Motion stops the wave without losing the open chat", async () => {
    const drawn = await home([], undefined, false, true);
    expect(scrollOffset).toHaveBeenLastCalledWith(expect.any(Function));
    await act(async () => native.motion.forEach((change) => change(true)));
    expect(scrollOffset).toHaveBeenLastCalledWith(null);
    await act(async () => one(drawn, "home").props.refreshControl.props.onRefresh());
    expect(drawn.chat.commands).toEqual([{ type: "retry" }]);
    expect(splash).not.toHaveBeenCalled();
    expect(impactAsync).toHaveBeenCalledExactlyOnceWith("medium");
    expect(one(drawn, `recent-${drawn.chat.key}`).props.accessibilityState.selected).toBe(true);
    await act(async () => native.motion.forEach((change) => change(false)));
    expect(scrollOffset).toHaveBeenLastCalledWith(expect.any(Function));
  });

  it.each(["Edit order", "Make your first bot"])(
    "#6262: when %s replaces the list as Reduce Motion turns off, Home never starts following the detached list",
    async (screen) => {
      native.reduceMotion = true;
      let drawn: Drawn;
      let replace: () => void;
      function Joining(props: ComponentProps<typeof Home>) {
        const [ready, setReady] = useState(false);
        replace = () => setReady(true);
        const state = {
          ...props.state,
          bots: [],
          discovery: { ...props.state.discovery, ...(!ready && { status: "loading" as const }) },
        };
        const firstBot = useFirstBot(state, vi.fn());
        return createElement(Home, { ...props, state, firstBot });
      }
      const observed: boolean[] = [];
      // Reanimated looks up the list's native node in an effect, after refs have detached.
      await scrollOffset.withImplementation(
        function useOffset(ref) {
          useEffect(() => {
            if (ref) observed.push(has(drawn, "home"));
          }, [ref]);
          return { value: 0 };
        },
        async () => {
          drawn =
            screen === "Edit order"
              ? await home()
              : await home([], undefined, false, false, undefined, true, Joining);
          expect(has(drawn, "home")).toBe(true);
          if (screen === "Edit order") {
            await act(async () => one(drawn, "home-sort").props.onPress({ nativeEvent: {} }));
            const sheet = native.sheets.at(-1)!;
            replace = () => sheet.choose(sheet.options.options.indexOf("Edit order"));
          }
          await act(async () => {
            replace();
            native.reduceMotion = false;
            native.motion.forEach((change) => change(false));
          });
          expect(has(drawn, "home")).toBe(false);
          expect(has(drawn, screen === "Edit order" ? "order-done" : "first-bot-name")).toBe(true);
          expect(observed).toEqual([]);
          if (screen === "Edit order") {
            await act(async () => one(drawn, "order-done").props.onPress({ nativeEvent: {} }));
            expect(observed).toEqual([true]);
          }
        },
      );
    },
  );

  it("#5746: the wave stops following a list Edit order took away, and follows the list that comes back", async () => {
    const drawn = await home();
    expect(scrollOffset).toHaveBeenLastCalledWith(expect.any(Function));
    await act(async () => one(drawn, "home-sort").props.onPress({ nativeEvent: {} }));
    const sheet = native.sheets.at(-1)!;
    await act(async () => sheet.choose(sheet.options.options.indexOf("Edit order")));
    expect(has(drawn, "home")).toBe(false);
    // On a device, following the list that went asks it for its scroll view, and the app stops.
    await act(async () => native.motion.forEach((change) => change(true)));
    await act(async () => native.motion.forEach((change) => change(false)));
    expect(scrollOffset).toHaveBeenLastCalledWith(null);
    await act(async () => one(drawn, "order-done").props.onPress({ nativeEvent: {} }));
    expect(scrollOffset).toHaveBeenLastCalledWith(expect.any(Function));
  });

  it("F-553: the open task has a rounded selection with neither adjacent divider", async () => {
    const drawn = await home([], undefined, false, true);
    const selected = one(drawn, `recent-${drawn.chat.key}`);
    expect(selected.props.accessibilityState).toEqual({ selected: true });
    expect(selected.props.style({ pressed: false })).toMatchObject({
      backgroundColor: themeFor("light").c["bg-selected"],
      borderRadius: S["radius-sm"],
    });
    const recent = drawn.renderer.root.findAll(
      (node) =>
        typeof node.type === "string" &&
        String(node.props.testID).startsWith("recent-") &&
        node.props.accessibilityRole === "button",
    );
    expect(recent).toHaveLength(2);
    const beside = { name: "beside", label: "Open beside" };
    expect(selected.props.accessibilityActions).not.toContainEqual(beside);
    expect(recent.find((row) => row !== selected)!.props.accessibilityActions).toContainEqual(
      beside,
    );
    for (const row of recent) {
      expect(
        row.find((node) => node.props.style?.borderTopWidth !== undefined).props.style
          .borderTopWidth,
      ).toBe(0);
    }
  });

  it("#3216: with Recent off, Home has no Recent heading or rows, and All tasks sits beside the Bots heading", async () => {
    const drawn = await home([], undefined, false, false, undefined, false);
    expect(all(drawn, "home-recent")).toHaveLength(0);
    expect(all(drawn, `recent-${drawn.chat.key}`)).toHaveLength(0);
    expect(textOf(one(drawn, "home-bots"))).toBe("Bots");
    expect(headingHolds(one(drawn, "home-bots"), "home-all")).toBe(true);
    expect(all(drawn, "home-all")).toHaveLength(1);
  });

  it("#3216: with Recent on, All tasks stays on the Recent heading and leaves the Bots heading", async () => {
    const drawn = await home();
    expect(textOf(one(drawn, "home-recent"))).toBe("Recent");
    expect(headingHolds(one(drawn, "home-recent"), "home-all")).toBe(true);
    expect(all(drawn, "home-all")).toHaveLength(1);
  });

  it("F-017 F-707: Recent shows the reply and the bot name leads its time on Home", async () => {
    const drawn = await home();
    const { c } = themeFor("light");
    expect(one(drawn, "bot-name-otto").props.style[0]).toMatchObject({
      fontFamily: FONTS.strong,
    });
    const preview = one(drawn, `recent-preview-${drawn.chat.key}`);
    expect(textOf(preview)).toBe("The disk is 91% full.");
    expect(preview.props.style[0]).toMatchObject({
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

  it("F-720: each bot row on Home shows its state and one grey line of what it is doing", async () => {
    const { c } = themeFor("light");
    const line = (drawn: Drawn, id: string) => {
      const node = one(drawn, `bot-preview-${id}`);
      expect(node.props.style[0]).toMatchObject({ color: c["text-muted"] });
      return textOf(node);
    };
    const idle = await home();
    // Its last reply; Pip's new task has no message yet, so its title.
    expect(line(idle, "otto")).toBe("The disk is 91% full.");
    expect(line(idle, "pip")).toBe("Plan");
    expect(one(idle, "bot-otto").findAll((node) => node.props.testID === "state-working")).toEqual(
      [],
    );
    await act(async () => idle.renderer.unmount());

    const busy = await home([], undefined, false, false, (state) => {
      const otto = state.tasksByBot.otto ?? [];
      const pip = state.tasksByBot.pip ?? [];
      return {
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          otto: otto.map((task) => ({ ...task, status: "running" as const })),
          pip: pip.map((task, i) =>
            i === 0
              ? { ...task, status: "waiting" as const, waitingFor: "question" as const }
              : task,
          ),
        },
      };
    });
    const ottoRow = one(busy, "bot-otto");
    expect(ottoRow.findAll((node) => node.props.testID === "state-working")).toHaveLength(1);
    const layout = (width: number) => ({ nativeEvent: { layout: { width } } });
    const fit = ottoRow.find(
      (node) => String(node.type) === "View" && typeof node.props.onLayout === "function",
    );
    await act(async () => fit.props.onLayout(layout(200)));
    await act(async () => {
      for (const text of fit.findAll(
        (node) => String(node.type) === "Text" && typeof node.props.onLayout === "function",
      ))
        text.props.onLayout(layout(40));
    });
    const working = one(busy, "bot-time-otto");
    expect(textOf(working)).toBe("Working");
    expect(working.props.style[0]).toMatchObject({ color: c["text-muted"] });
    expect(line(busy, "otto")).toBe("The disk is 91% full.");
    expect(ottoRow.props.accessibilityLabel).toMatch(/^Otto, working, /);
    const pipRow = one(busy, "bot-pip");
    expect(pipRow.findAll((node) => node.props.testID === "state-waiting")).toHaveLength(1);
    expect(line(busy, "pip")).toBe("Waiting for you: a question");
    expect(pipRow.props.accessibilityLabel).toMatch(/^Pip, waiting for you, /);
  });

  it("lifts no bot as the Main Bot on the engine, not even one whose ID is a gateway's Main Bot's: it is a row", async () => {
    const drawn = await home([], "Clawtrate Main Bot");
    // The engine names it as a gateway names its Main Bot.
    expect(drawn.chat.me.client.state.bots.map((each) => each.id)).toContain("clawtrate-main-bot");
    expect(has(drawn, "bot-clawtrate-main-bot")).toBe(true);
    expect(has(drawn, "main-bot-face")).toBe(false);
  });

  it("F-238: an editable roster keeps Sort and New bot beside Bots", async () => {
    const drawn = await home([], undefined, true);
    const heading = one(drawn, "home-bots").parent!.parent!;
    for (const id of ["home-sort", "new-bot-open"]) {
      const control = one(drawn, id);
      expect(heading.findAll((node) => node === control)).toHaveLength(1);
    }
  });

  it("F-034: Home shows New bot on the engine, whose phone writes", async () => {
    const drawn = await home();
    expect(drawn.chat.me.client.state.connection.canOperate).toBe(true);
    expect(has(drawn, "new-bot-open")).toBe(true);
  });

  it("#5010: Home offers New bot only to a person who may manage bots, as the owner alone may", async () => {
    const owner = await home();
    expect(owner.chat.me.client.state.connection.canManage).toBe(true);
    expect(has(owner, "new-bot-open")).toBe(true);
    const member = await home([], undefined, false, false, (state) => ({
      ...state,
      connection: { ...state.connection, canManage: false },
    }));
    expect(member.chat.me.client.state.connection.canOperate).toBe(true);
    expect(has(member, "new-bot-open")).toBe(false);
  });

  it("#3617: Home offers no New bot where the engine says this person makes none, and with no bots says who can make the first", async () => {
    // A stand-in for what a team's engine tells a Member (`cantMakeBots`), here on a connection
    // that may manage, so only that mark keeps New bot away.
    const makesNone = (state: ClawtrateState) => ({ ...state, cantMakeBots: true as const });
    const marked = await home([], undefined, false, false, makesNone);
    expect(marked.chat.me.client.state.connection.canManage).toBe(true);
    expect(has(marked, "new-bot-open")).toBe(false);
    const empty = await home([], undefined, false, false, (state) => ({
      ...makesNone(state),
      bots: [],
      tasksByBot: {},
    }));
    expect(has(empty, "new-bot-open")).toBe(false);
    expect(textOf(one(empty, "list-note-empty"))).toBe(NO_BOTS_WORDS.title + NO_BOTS_WORDS.who);
  });
});
