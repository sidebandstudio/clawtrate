// Home's arrangement on iPhone on the engine (#2379 item 58), rendered over a real engine in this
// process (fixtures/engine-chat.ts) whose bots Otto and Pip have a task each. The engine keeps no
// arrangement: this iPhone keeps Hide, Unhide, the order and sections, per engine ID, and says so
// ("This device only"), in the sheets and in VoiceOver's actions. A swipe shows Hide alone. A bot
// is never pinned on the engine: no Pin or Unpin in the sheet, the swipe or VoiceOver. Hidden bots
// stay reachable when every bot is hidden; the arrangement holds over a reload and stays with its
// engine when another has a bot of the same ID; and nothing of it is asked of the engine.
// Every name is invented.

import { rowGesture, swipeRow } from "./row-gestures.ts";
import { impactAsync, selectionAsync } from "expo-haptics";
import { createElement, type ComponentProps } from "react";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { waitForScreen as settle } from "./fixtures/render.ts";
import { heldMenu, type HeldMenuShown } from "./fixtures/held-menu.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bot, stamp } from "../../../packages/engine-client/test/engine.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { createArrangements, type Arrangements } from "../src/arrangements.ts";
import { BOT_ACTION_WORDS as W } from "../src/presentation/bot-actions.ts";
import { SWIPE_ACTION_WIDTH } from "../src/presentation/swipe.ts";
import { Home } from "../src/screens/Home.tsx";
import { drawOver, engineChat, type EngineChat } from "./fixtures/engine-chat.ts";
import { sleep } from "./fixtures/waits.ts";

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
      addEventListener: () => ({ remove: () => {} }),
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
  native.moves = [];
  native.scrolls = [];
});

/** Where this iPhone keeps its arrangements, in memory; a reload reads it again. */
function settings() {
  const data = new Map<string, string>();
  return {
    get: (key: string) => data.get(key) ?? null,
    set: (k: string, v: string) => void data.set(k, v),
  };
}
type Store = ReturnType<typeof settings>;

/** An engine with Otto and Pip, a task each. */
async function engineWithBots() {
  const chat = await engineChat([]);
  const pip = await bot(chat.me, "Pip", "Plans the week.");
  await chat.session.apply({ type: "newTask", botId: pip, label: "Plan" });
  await settle(() => (chat.me.client.state.tasksByBot[pip]?.length ?? 0) > 0);
  return chat;
}

type Drawn = { renderer: ReactTestRenderer; chat: EngineChat; arrangements: Arrangements };

/** Home over `chat`'s engine, with this iPhone's arrangements read from `store`. */
async function home(
  chat: EngineChat,
  store: Store = settings(),
  options?: Partial<ComponentProps<typeof Home>>,
): Promise<Drawn> {
  const arrangements = createArrangements(store);
  const renderer = await drawOver(
    chat,
    (state) =>
      createElement(Home, {
        state,
        seen: {},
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
        ...options,
      }),
    { runtime: chat.runtime({ arrangements, redactExcerpt: (text: string) => text } as never) },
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
const button = (drawn: Drawn, label: string) =>
  drawn.renderer.root.find(
    (node) => (node.type as unknown) === "Pressable" && node.props.accessibilityLabel === label,
  );
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
/** The bots Home shows as tiles and as rows. */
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
/** The engine's ID, which this iPhone keeps its arrangement under. */
const engineId = (chat: EngineChat) => chat.me.client.state.connection.gatewayId!;
/** What this iPhone keeps for the engine, read again from its store. */
const kept = (drawn: Drawn) => drawn.arrangements.get(engineId(drawn.chat));
/** Touch and hold a bot's row: the system's context menu it opened. */
async function hold(drawn: Drawn, id: string): Promise<HeldMenuShown> {
  const menu = heldMenu(one(drawn, id));
  expect(menu).toBeDefined();
  return menu!;
}
const choose = (shown: HeldMenuShown | Sheet, words: string) =>
  "titles" in shown
    ? shown.choose(words)
    : act(async () => {
        const index = shown.options.options.indexOf(words);
        expect(index, words).toBeGreaterThanOrEqual(0);
        shown.choose(index);
      });
/** The rows a menu says are kept on this iPhone alone. */
const deviceOnly = (menu: HeldMenuShown) =>
  menu.menu.rows.filter((row) => row.subtitle === W.deviceOnly).map((row) => row.title);
/** Nothing of the arrangement asked of the engine: no command and no frame. */
function askedNothing(drawn: Drawn) {
  expect(drawn.chat.commands.filter((command) => command.type === "changeSidebar")).toEqual([]);
  const frames = drawn.chat.me.sockets
    .flatMap((socket) => socket.sent)
    .map((frame) => String(frame.kind ?? ""))
    .filter((kind) => /sidebar|prefs|arrange/i.test(kind));
  expect(frames).toEqual([]);
}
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

describe("Home's arrangement on the engine, kept on this iPhone", () => {
  it("a bot's sheet offers Hide, Move and its section, said as this device's only, and never Pin", async () => {
    const drawn = await home(await engineWithBots());
    const sheet = await hold(drawn, "bot-otto");
    expect(sheet.titles).toEqual([
      "New task",
      "Profile",
      "Move to…",
      "Move down",
      "Copy link",
      "Duplicate…",
      "Share…",
      "Hide from sidebar",
    ]);
    expect(deviceOnly(sheet)).toEqual(["Move to…", "Move down", "Hide from sidebar"]);
    // VoiceOver has the same choices, each saying where it is kept.
    expect(one(drawn, "bot-otto").props.accessibilityActions).toEqual([
      { name: "new", label: "New task" },
      { name: "profile", label: "Profile" },
      { name: "section", label: "Move to…, this device only" },
      { name: "move-down", label: "Move down, this device only" },
      { name: "copy", label: "Copy link" },
      { name: "duplicate", label: "Duplicate…" },
      { name: "share", label: "Share…" },
      { name: "hide", label: "Hide from sidebar, this device only" },
    ]);
    askedNothing(drawn);
  });

  it("a Pin action VoiceOver is not offered does nothing, and nothing is kept", async () => {
    const drawn = await home(await engineWithBots());
    const row = one(drawn, "bot-otto");
    await act(async () => row.props.onAccessibilityAction({ nativeEvent: { actionName: "pin" } }));
    await act(() => sleep(50));
    expect(where(drawn)).toEqual({ pinned: [], rows: ["otto", "pip"] });
    expect(kept(drawn)?.pins ?? []).toEqual([]);
    askedNothing(drawn);
  });

  it("#9134: at large text the swipe opens past half the widened action", async ({
    onTestFinished,
  }) => {
    native.window.fontScale = 3.571;
    onTestFinished(() => void (native.window.fontScale = 1));
    const drawn = await home(await engineWithBots());
    await swipeRow(drawn.renderer, "bot-otto", -300);
    const width = one(drawn, "swipe-hide-otto").props.style.width;
    expect(width).toBeGreaterThan(SWIPE_ACTION_WIDTH);
    await swipeRow(drawn.renderer, "bot-otto", 300);
    await swipeRow(drawn.renderer, "bot-otto", -width / 2);
    expect(has(drawn, "swipe-hide-otto")).toBe(false);
    await swipeRow(drawn.renderer, "bot-otto", -width / 2 - 1);
    expect(has(drawn, "swipe-hide-otto")).toBe(true);
  });

  it("#3287: a swipe gives one light impact as it passes the point where it opens, or as a flick opens it", async () => {
    const drawn = await home(await engineWithBots());
    vi.mocked(impactAsync).mockClear();
    const swipe = (dx: number, canceled = false) =>
      swipeRow(drawn.renderer, "bot-otto", dx, canceled);
    const halfway = -SWIPE_ACTION_WIDTH / 2;
    // A finger on Otto's row that has gone past the slop; `to` moves it, `lift` lets go.
    const finger = async () => {
      const gesture = rowGesture(drawn.renderer, "bot-otto");
      const at = (dx: number) => ({
        handlerTag: 1,
        allTouches: [{ absoluteX: 300 + dx, absoluteY: 100 }],
      });
      await act(async () => {
        gesture.onTouchesDown(at(0));
        gesture.onTouchesMove(at(-20));
        gesture.onActivate();
      });
      return {
        to: (dx: number) => gesture.onUpdate({ absoluteX: 300 + dx }),
        lift: (dx: number, velocityX = 0) =>
          act(async () =>
            gesture.onDeactivate({ absoluteX: 300 + dx, velocityX, canceled: false }),
          ),
      };
    };
    await swipe(halfway);
    await swipe(-30, true);
    expect(has(drawn, "swipe-hide-otto")).toBe(false);
    expect(impactAsync).not.toHaveBeenCalled();

    const held = await finger();
    held.to(halfway);
    expect(impactAsync).not.toHaveBeenCalled();
    held.to(halfway - 1);
    expect(impactAsync).toHaveBeenCalledExactlyOnceWith("light");
    held.to(-SWIPE_ACTION_WIDTH);
    await held.lift(-SWIPE_ACTION_WIDTH);
    expect(has(drawn, "swipe-hide-otto")).toBe(true);
    await swipe(-60);
    await swipe(60);
    expect(has(drawn, "swipe-hide-otto")).toBe(false);
    expect(impactAsync).toHaveBeenCalledTimes(1);

    // A flick opens the row short of the point: its one impact comes as it lets go.
    const flicked = await finger();
    flicked.to(-20);
    expect(impactAsync).toHaveBeenCalledTimes(1);
    await flicked.lift(-20, -1000);
    expect(has(drawn, "swipe-hide-otto")).toBe(true);
    expect(impactAsync).toHaveBeenCalledTimes(2);
  });

  it("a swipe shows Hide alone, which hides the bot here", async () => {
    const drawn = await home(await engineWithBots());
    await swipeRow(drawn.renderer, "bot-otto");
    expect(has(drawn, "swipe-pin-otto")).toBe(false);
    expect(has(drawn, "swipe-unpin-otto")).toBe(false);
    expect(textOf(one(drawn, "swipe-hide-otto"))).toBe("Hide");
    await press(one(drawn, "swipe-hide-otto"));
    await settle(() => kept(drawn)?.hidden.includes("otto") === true);
    expect(where(drawn)).toEqual({ pinned: [], rows: ["pip"] });
    askedNothing(drawn);
  });

  it("#1810: a tap on the status bar that scrolls Home to the top closes an open swipe, as a drag does", async () => {
    const drawn = await home(await engineWithBots());
    for (const scroll of ["onScrollBeginDrag", "onScrollToTop"]) {
      await swipeRow(drawn.renderer, "bot-otto");
      expect(has(drawn, "swipe-hide-otto"), scroll).toBe(true);
      await act(async () => one(drawn, "home").props[scroll]());
      expect(has(drawn, "swipe-hide-otto"), scroll).toBe(false);
    }
  });

  it("F-027 F-399: Hide moves the bot into a Hidden bots section at the foot, folded, where it keeps its row; Unhide brings it back", async () => {
    const drawn = await home(await engineWithBots());
    await choose(await hold(drawn, "bot-otto"), "Hide from sidebar");
    expect(native.announced).toContain("Otto is hidden. Hidden bots keep working.");
    await settle(() => kept(drawn)?.hidden.includes("otto") === true);
    expect(where(drawn)).toEqual({ pinned: [], rows: ["pip"] });
    const toggle = one(drawn, "hidden-toggle");
    expect(toggle.props.accessibilityLabel).toBe("Hidden bots, 1");
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });
    await press(toggle);
    expect(where(drawn)).toEqual({ pinned: [], rows: ["pip", "otto"] });
    const sheet = await hold(drawn, "bot-otto");
    expect(sheet.titles).toEqual([
      "New task",
      "Profile",
      "Copy link",
      "Duplicate…",
      "Share…",
      "Unhide",
    ]);
    expect(deviceOnly(sheet)).toEqual(["Unhide"]);
    await press(one(drawn, "unhide-otto"));
    await settle(() => !has(drawn, "hidden-toggle"));
    expect(where(drawn)).toEqual({ pinned: [], rows: ["otto", "pip"] });
    expect(kept(drawn)).toMatchObject({ hidden: [] });
    askedNothing(drawn);
  });

  it("#8896: folded, Hidden bots says that a bot in it has something to read, and unfolded the bot's row does", async () => {
    const chat = await engineWithBots();
    const drawn = await home(chat);
    await choose(await hold(drawn, "bot-otto"), "Hide from sidebar");
    await settle(() => has(drawn, "hidden-toggle"));
    const { client } = chat.me;
    const dots = () =>
      one(drawn, "hidden-toggle").findAll(
        (node) => (node.type as unknown) === "View" && node.props.style?.width === 8,
      ).length;
    expect(dots()).toBe(0);
    const { key } = client.state.tasksByBot["otto"]![0]!;
    const mark = { type: "markTask", key, unread: true, opened: false } as const;
    await act(() => chat.session.apply({ ...mark, stamp: stamp(client) }));
    await settle(() => client.state.tasksByBot["otto"]![0]!.unread);
    expect(one(drawn, "hidden-toggle").props.accessibilityLabel).toBe("Hidden bots, 1, unread");
    expect(dots()).toBe(1);
    await press(one(drawn, "hidden-toggle"));
    expect(one(drawn, "hidden-toggle").props.accessibilityLabel).toBe("Hidden bots, 1");
    expect(dots()).toBe(0);
    expect(one(drawn, "bot-otto").props.accessibilityLabel).toContain("unread");
  });

  it("F-027: with every bot hidden, Show hidden bots opens them, and Unhide brings one back", async () => {
    const chat = await engineWithBots();
    const store = settings();
    const before = createArrangements(store);
    for (const id of ["otto", "pip"])
      before.change(engineId(chat), { op: "hide", botId: id, hidden: true });
    const drawn = await home(chat, store);
    expect(where(drawn)).toEqual({ pinned: [], rows: [] });
    expect(textOf(one(drawn, "hidden-toggle"))).toBe("Show hidden bots2");
    await press(one(drawn, "hidden-toggle"));
    expect(textOf(one(drawn, "hidden-toggle"))).toBe("Hidden bots2");
    expect(where(drawn).rows).toEqual(["otto", "pip"]);
    await choose(await hold(drawn, "bot-otto"), "Unhide");
    await settle(() => kept(drawn)?.hidden.includes("otto") === false);
    expect(kept(drawn)?.hidden).toEqual(["pip"]);
    expect(where(drawn).rows[0]).toBe("otto");
    askedNothing(drawn);
  });

  it("F-016: Move to… keeps a new section on this iPhone for this engine", async () => {
    const drawn = await home(await engineWithBots());
    await choose(await hold(drawn, "bot-otto"), "Move to…");
    expect(textOf(drawn.renderer.root)).toContain(W.deviceOnly);
    await act(async () => one(drawn, "section-name").props.onChangeText("Planning"));
    await press(button(drawn, "Create section"));
    await settle(() => (kept(drawn)?.sections.length ?? 0) === 1);
    expect(kept(drawn)?.sections).toEqual([{ name: "Planning", bots: ["otto"] }]);
    askedNothing(drawn);
  });

  it("#3287: dragging a bot gives an impact on lift and drop and one tick per slot change", async () => {
    const drawn = await home(await engineWithBots());
    await editOrder(drawn);
    for (const [index, id] of ["otto", "pip"].entries()) {
      const row = one(drawn, `order-handle-${id}`).parent!.parent!;
      row.props.onLayout({ nativeEvent: { layout: { y: index * 60, height: 60 } } });
    }
    vi.mocked(impactAsync).mockClear();
    vi.mocked(selectionAsync).mockClear();
    const pan = rowGesture(drawn.renderer, "order-handle-otto");
    pan.onBegin({ absoluteY: 100 });
    expect(impactAsync).toHaveBeenCalledExactlyOnceWith("medium");
    pan.onUpdate({ absoluteY: 130 });
    expect(selectionAsync).not.toHaveBeenCalled();
    pan.onUpdate({ absoluteY: 131 });
    pan.onUpdate({ absoluteY: 145 });
    expect(selectionAsync).toHaveBeenCalledTimes(1);
    pan.onUpdate({ absoluteY: 110 });
    expect(selectionAsync).toHaveBeenCalledTimes(2);
    pan.onUpdate({ absoluteY: 150 });
    await act(async () => pan.onFinalize({ absoluteY: 155, canceled: false }));
    expect(selectionAsync).toHaveBeenCalledTimes(3);
    expect(impactAsync).toHaveBeenCalledTimes(2);
    expect(impactAsync).toHaveBeenLastCalledWith("light");
    expect(one(drawn, "order-handle-otto").props.accessibilityValue.text).toBe("2 of 2");
  });

  /** Edit order open over Otto, Pip and Fern, each row laid out 60 points tall. */
  async function editThree() {
    const chat = await engineWithBots();
    await bot(chat.me, "Fern", "Waters the plants.");
    const drawn = await home(chat);
    await settle(() => where(drawn).rows.length === 3);
    expect(where(drawn).rows).toEqual(["fern", "otto", "pip"]);
    await editOrder(drawn);
    for (const [index, id] of draft(drawn).entries()) {
      const row = one(drawn, `order-handle-${id}`).parent!.parent!;
      row.props.onLayout({ nativeEvent: { layout: { y: index * 60, height: 60 } } });
    }
    return drawn;
  }
  /** The editor's bots, top to bottom. */
  const draft = (drawn: Drawn) =>
    drawn.renderer.root
      .findAll(
        (node) =>
          typeof node.type === "string" && /^order-handle-/.test(String(node.props.testID ?? "")),
      )
      .map((node) => (node.props.testID as string).slice("order-handle-".length));
  /** A finger on a bot's handle that moves `dy` points and lets go there. */
  const dragBy = (drawn: Drawn, id: string, dy: number) => {
    const pan = rowGesture(drawn.renderer, `order-handle-${id}`);
    pan.onBegin({ absoluteY: 300 });
    pan.onUpdate({ absoluteY: 300 + dy });
    pan.onFinalize({ absoluteY: 300 + dy, canceled: false });
  };

  it("#1753: Edit order moves no bot past either end: Move up on the first and Move down on the last do nothing, and a drag past the top or the foot stops there", async () => {
    const drawn = await editThree();
    await adjust(drawn, "fern", "decrement");
    await adjust(drawn, "pip", "increment");
    expect(draft(drawn)).toEqual(["fern", "otto", "pip"]);
    await act(async () => dragBy(drawn, "fern", -600));
    await act(async () => dragBy(drawn, "pip", 600));
    expect(draft(drawn)).toEqual(["fern", "otto", "pip"]);
    await act(async () => dragBy(drawn, "fern", 600));
    expect(draft(drawn)).toEqual(["otto", "pip", "fern"]);
    expect(one(drawn, "order-handle-fern").props.accessibilityValue.text).toBe("3 of 3");
    await press(one(drawn, "order-done"));
    await settle(() => where(drawn).rows.join() === "otto,pip,fern");
  });

  it("#1753: a drop that comes before the editor draws the last one moves the bot dragged, never the one now in its old place", async () => {
    const drawn = await editThree();
    // Both drops reach the list before it draws again: the second's row still says Fern is first.
    await act(async () => {
      dragBy(drawn, "fern", 120);
      dragBy(drawn, "fern", 120);
    });
    expect(draft(drawn)).toEqual(["otto", "pip", "fern"]);
    await press(one(drawn, "order-done"));
    await settle(() => where(drawn).rows.join() === "otto,pip,fern");
  });

  it("#1753: a bot that shows in a group while Edit order is open stops Done, which says Home changed and keeps nothing", async () => {
    const drawn = await editThree();
    await act(async () => dragBy(drawn, "fern", 600));
    // Made elsewhere meanwhile; by name it falls between Fern and Otto.
    await bot(drawn.chat.me, "Mint", "Grows the herbs.");
    await settle(() => drawn.chat.me.client.state.bots.length === 4);
    await press(one(drawn, "order-done"));
    await settle(() => native.announced.includes(`Couldn't save the order. ${W.changed}`));
    expect(where(drawn).rows).toEqual(["fern", "mint", "otto", "pip"]);
    expect(kept(drawn)).toBeNull();
    askedNothing(drawn);
  });

  it("F-417: Edit order says this device only, and Done keeps the order over a reload", async () => {
    const chat = await engineWithBots();
    const store = settings();
    const drawn = await home(chat, store);
    expect((await editOrder(drawn)).options.message).toBe(W.deviceOnly);
    await adjust(drawn, "otto", "increment");
    await press(one(drawn, "order-done"));
    await settle(() => where(drawn).rows.join() === "pip,otto");
    // The app launched again: the arrangement read again from this iPhone's store.
    const reloaded = await home(chat, store);
    expect(where(reloaded).rows).toEqual(["pip", "otto"]);
    askedNothing(drawn);
  });

  it("holds a hidden bot over a reload, and keeps it to its engine when another has a bot of the same ID", async () => {
    const store = settings();
    const first = await engineWithBots();
    const drawn = await home(first, store);
    await choose(await hold(drawn, "bot-otto"), "Hide from sidebar");
    await settle(() => kept(drawn)?.hidden.includes("otto") === true);
    // A reload: the same engine, the arrangement read again.
    const reloaded = await home(first, store);
    expect(where(reloaded).rows).toEqual(["pip"]);
    // Another engine, whose Otto has the same ID: nothing of the first engine's applies.
    const second = await engineWithBots();
    expect(engineId(second)).not.toBe(engineId(first));
    const there = await home(second, store);
    expect(where(there).rows).toEqual(["otto", "pip"]);
    expect(createArrangements(store).get(engineId(second))).toBeNull();
    askedNothing(drawn);
    askedNothing(there);
  });
});

it("#6634: Home opens Apps, Routines and the pinned apps alone", async () => {
  const chat = await engineWithBots();
  const onAll = vi.fn();
  const onOpen = vi.fn();
  const onRoutines = vi.fn();
  const saved = {
    name: "Workouts",
    botId: "otto",
    icon: "dumbbell",
    tint: "blue",
    saved: true,
    taskId: null,
    openedAt: null,
    version: 1,
    proposed: null,
    changed: 0,
    updatedAt: 1,
  } as const;
  const state = {
    ...chat.me.client.state,
    apps: [
      { ...saved, id: "sets", pinnedAt: 1 },
      { ...saved, id: "book", pinnedAt: null },
    ],
  };
  const drawn = await home(chat, settings(), {
    state,
    apps: { onAll, onOpen },
    onRoutines,
    work: {
      needs: [],
      recent: [],
      all: [],
      allTasks: false,
      open: vi.fn(),
      start: vi.fn(),
      toggle: vi.fn(),
    },
  });
  await press(one(drawn, "home-apps"));
  await press(one(drawn, "home-routines"));
  await press(one(drawn, "home-app-sets"));
  expect(onAll).toHaveBeenCalledOnce();
  expect(onRoutines).toHaveBeenCalledOnce();
  expect(onOpen).toHaveBeenCalledWith("sets");
  expect(has(drawn, "home-app-book")).toBe(false);
});

it("#8155: Home opens the first team chat once, then returns to that chat by its key", async () => {
  const chat = await engineWithBots();
  const { me, botId } = chat;
  const onOpenChat = vi.fn();
  const shown: Partial<ComponentProps<typeof Home>> = {
    onOpenChat,
    work: {
      needs: [],
      recent: [],
      all: [],
      allTasks: false,
      open: vi.fn(),
      start: vi.fn(),
      toggle: vi.fn(),
    },
  };
  const drawn = await home(chat, settings(), shown);
  expect(textOf(drawn.renderer.root)).not.toContain("Bot teams");
  let id = "";
  await act(async () => {
    const { teamId } = await me.apply({
      type: "createBotTeam",
      stamp: stamp(me.client),
      team: {
        name: "Studio",
        leadBotId: botId,
        route: "open",
        members: me.client.state.bots.map(({ id }) => ({ botId: id, role: "" })),
        goal: "",
        example: "",
      },
    });
    id = "team:" + teamId;
  });
  await settle(() => has(drawn, id));
  expect(textOf(drawn.renderer.root)).toContain("Bot teams");
  expect(one(drawn, id).props.accessibilityLabel).toContain("Studio, Otto, Pip");
  const name = (on: Drawn) =>
    one(on, id).find((node) => String(node.type) === "Text" && textOf(node) === "Studio");
  expect(name(drawn).props.numberOfLines).toBe(1);
  await press(one(drawn, id));
  await settle(() => onOpenChat.mock.calls.length === 1);
  const key = me.client.state.botTeams![0]!.chatKey;
  expect(key).toBeTruthy();
  await press(one(drawn, id));
  expect(onOpenChat).toHaveBeenNthCalledWith(2, expect.objectContaining({ key, botId }));
  expect(chat.commands.filter((each) => each.type === "openBotTeamChat")).toHaveLength(1);
  // #8957: whole at the largest text sizes, one word longer than its line too: only `Name` cuts it.
  native.window = { ...native.window, fontScale: 3.12 };
  const large = await home(chat, settings(), shown);
  native.window = { ...native.window, fontScale: 1 };
  expect(name(large).props.numberOfLines).toBeUndefined();
});
