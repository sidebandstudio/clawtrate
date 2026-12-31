// A bot's row on Home on iPhone (#53), rendered: Home, or the list iPhone Duo shows beside a chat,
// over a real engine in this process (fixtures/engine-chat.ts) whose bots Otto and Pip have a task
// each. React Native's components are host elements that keep their props, as in
// held-tasks.test.ts; the system's sheet is a list of what was asked of it, and a hold is the
// press-in and the long press iOS reports for it. A bot's job beside its name, the sheet's New
// task, Profile and Copy link, Duo's bar, and folding a bot's tasks beside a chat are here. Home's
// rows, New bot and the hidden section on the engine are in engine-held-bots.test.ts. The engine
// keeps no pins and no arrangement of its own, so Pin, Hide, Move and swipes are not here. Every
// name and text is invented.

import "./row-gestures.ts";
import {
  taskLinkMarkdown,
  type BridgeCommand,
  type ClawtrateState,
  type ConnectionState,
  type Task,
} from "@clawtrate/core";
import { EngineRefusal, OutcomeUnknownError } from "@clawtrate/engine-client";
import { createElement } from "react";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { waitForScreen as settle } from "./fixtures/render.ts";
import { heldMenu, type HeldMenuShown } from "./fixtures/held-menu.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bot, stamp } from "../../../packages/engine-client/test/engine.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { shownStamp } from "../../../packages/ui/src/stamp.ts";
import { createArrangements } from "../src/arrangements.ts";
import { FOLDED_KEY, UNFOLDED_KEY } from "../src/folded.ts";
import type { NativeStackNavigationOptions } from "@react-navigation/native-stack";
import { ConversationList } from "../src/screens/ConversationList.tsx";
import { NavBarScreen } from "../src/components/NavBar.tsx";
import { ScreenFrame } from "../src/components/ScreenFrame.tsx";
import { plainBot } from "./fixtures/plain-state.ts";
import { task } from "./fixtures/run-model.ts";
import * as taskActions from "../src/components/TaskActions.tsx";
import { homeWork } from "../src/lists.ts";
import { LIGHT } from "../src/theme/tokens.ts";
import { Dot } from "../src/components/ui.tsx";
import { LIST_WORDS, TASK_WORDS } from "../src/presentation/summary.ts";
import { stripFor } from "../src/presentation/strip.ts";
import { Home } from "../src/screens/Home.tsx";
import { VerticalBarHost, type BarProps } from "../src/components/VerticalBar.tsx";
import type { WindowShape } from "../src/presentation/panes.ts";
import { S } from "../src/theme/index.ts";
import { drawOver, engineChat, type EngineChat } from "./fixtures/engine-chat.ts";
import { sleep } from "./fixtures/waits.ts";
import { run, transcript } from "./fixtures/run-model.ts";
import { SETTLE_MS } from "../src/engine.ts";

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
  /** The phone's settings. */
  settings: new Map<string, unknown>(),
  /** Times a change was asked to animate the layout. */
  layoutAnimations: 0,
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
      timing: (value: Value, config: { toValue: number }) => ({
        start: () => void (value.value = config.toValue),
      }),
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
    Easing: { out: (easing: unknown) => easing, quad: (t: number) => t },
    LayoutAnimation: {
      Presets: { easeInEaseOut: {} },
      configureNext: () => void (native.layoutAnimations += 1),
    },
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
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.copied = [];
  native.sheets = [];
  native.dismissed = 0;
  native.reduceMotion = false;
  native.moves = [];
  native.scrolls = [];
  native.settings = new Map();
  native.layoutAnimations = 0;
});

/** A key and value store, as the phone's settings are. */
function settings() {
  const data = new Map<string, string>();
  return {
    get: (key: string) => data.get(key) ?? null,
    set: (k: string, v: string) => void data.set(k, v),
  };
}

type Phone = {
  chat: EngineChat;
  otto: string;
  pip: string;
  /** Otto's Disk space task. */
  disk: string;
  /** Pip's Plan task. */
  plan: string;
  /** Otto's errands, in the order made, each by its key. */
  errands: string[];
  /** Where the screens read on this connection. */
  gatewayId: string;
};

/**
 * Otto with his Disk space task and Pip with her Plan on an engine; `errands` more of Otto's tasks
 * after Disk space, and `ottoJob` the line beside Otto's name.
 */
async function phone(options: { errands?: number; ottoJob?: string } = {}): Promise<Phone> {
  const chat = await engineChat([], { label: "Disk space" });
  const pip = await bot(chat.me, "Pip", "Plans the week.");
  const { key: plan } = await chat.session.apply({ type: "newTask", botId: pip, label: "Plan" });
  const errands: string[] = [];
  for (let n = 0; n < (options.errands ?? 0); n += 1) {
    const made = await chat.session.apply({
      type: "newTask",
      botId: chat.botId,
      label: `Errand ${n + 1}`,
    });
    errands.push(made.key);
  }
  if (options.ottoJob !== undefined)
    await chat.session.apply({
      type: "setBotLabel",
      botId: chat.botId,
      label: options.ottoJob,
      seen: null,
      stamp: stamp(chat.me.client),
    });
  const listed = (botId: string) => chat.me.client.state.tasksByBot[botId] ?? [];
  await settle(
    () =>
      listed(pip).some((task) => task.key === plan) &&
      errands.every((key) => listed(chat.botId).some((task) => task.key === key)) &&
      (options.ottoJob === undefined || chat.bot().theme !== null),
  );
  return {
    chat,
    otto: chat.botId,
    pip,
    disk: chat.key,
    plan,
    errands,
    gatewayId: chat.me.client.state.connection.gatewayId!,
  };
}

type Drawn = {
  renderer: ReactTestRenderer;
  commands: BridgeCommand[];
  /** The bots whose new task's chat a held bot's New task opened. */
  newTasks: string[];
  profiles: string[];
  /** The bots whose Duplicate sheet the menu opened. */
  copying: string[];
  /** The chats opened from under a bot on Home. */
  chats: Array<{ botId: string; key: string }>;
  /** Home's Settings and Search, each time it was pressed. */
  pressed: string[];
};

/**
 * Home, drawn from the engine's state; with `list`, the list iPhone Duo shows beside an open chat
 * instead, `selectedKey` its open task; `unnamed`, drawn while the connection has yet to say which
 * it is; `hidden`, the bots this phone hides.
 */
async function draw(
  made: Phone,
  options: {
    shape?: WindowShape | null;
    list?: boolean;
    selectedKey?: string | null;
    unnamed?: boolean;
    hidden?: string[];
    /** Home on a screen with the system's navigation bar, which takes what Home sets in it. */
    bar?: (options: NativeStackNavigationOptions) => void;
    /** Home's work-first rows: All tasks with `allTasks`; New task and the toggle call these. */
    work?: { allTasks: boolean; start: (botId: string) => void; toggle: () => void };
    connection?: Partial<ConnectionState>;
    /** The bots that work on another computer. */
    away?: string[];
    /** The sample bots' Home, which shows no connection. */
    sample?: boolean;
  } = {},
): Promise<Drawn> {
  const arrangements = createArrangements(settings());
  for (const botId of options.hidden ?? [])
    arrangements.change(made.gatewayId, { op: "hide", botId, hidden: true });
  const runtime = made.chat.runtime({
    arrangements,
    redactExcerpt: (text: string) => text,
    ...(options.sample && { sample: { leave: () => {}, readsStore: settings() } }),
  } as never);
  const newTasks: string[] = [];
  const profiles: string[] = [];
  const copying: string[] = [];
  const chats: Drawn["chats"] = [];
  const pressed: string[] = [];
  const renderer = await drawOver(
    made.chat,
    (live) => {
      const state = options.unnamed
        ? { ...live, connection: { ...live.connection, gatewayId: null } }
        : options.connection
          ? { ...live, connection: { ...live.connection, ...options.connection } }
          : options.away
            ? {
                ...live,
                workMachines: [
                  {
                    id: "machine-1",
                    name: "Air",
                    connected: true,
                    lastSeenAt: 0,
                    canDuplicate: true as const,
                  },
                ],
                bots: live.bots.map((bot) =>
                  options.away!.includes(bot.id)
                    ? { ...bot, worksOn: "machine-1", createdAt: 0, botSequence: 1 }
                    : bot,
                ),
              }
            : live;
      const screen = options.list
        ? createElement(ConversationList, {
            state,
            seen: {},
            now: Date.now(),
            kept: null,
            selectedKey: options.selectedKey ?? null,
            onOpen: () => {},
            onSearch: () => {},
            onNewTask: (botId: string) => void newTasks.push(botId),
            onProfile: (botId: string) => void profiles.push(botId),
          })
        : createElement(Home, {
            state,
            seen: {},
            now: Date.now(),
            kept: null,
            selectedKey: options.selectedKey ?? null,
            onOpenBot: () => {},
            onDuplicate: (bot) => void copying.push(bot.id),
            onOpenChat: (target: { botId: string; key: string }) => void chats.push(target),
            onNewBot: () => {},
            onProfile: (botId: string) => void profiles.push(botId),
            onNewTask: (botId: string) => void newTasks.push(botId),
            onSettings: () => void pressed.push("settings"),
            onSearch: () => void pressed.push("search"),
            ...(options.work && {
              work: { ...homeWork(state, {}, new Map()), ...options.work, open: () => {} },
            }),
          });
      const framed = createElement(
        VerticalBarHost.Provider,
        { value: { shape: options.shape ?? null, BarView: NativeBar } },
        screen,
      );
      return options.bar
        ? createElement(
            NavBarScreen.Provider,
            { value: { setOptions: options.bar, holdBack: () => {} } },
            framed,
          )
        : framed;
    },
    {
      runtime,
      createNodeMock: (element) =>
        ["conversation-list", "home"].includes((element.props as { testID?: string }).testID ?? "")
          ? {
              scrollToIndex: (to: (typeof native.scrolls)[number]) => native.scrolls.push(to),
              getNativeScrollRef: () => null,
            }
          : null,
    },
  );
  return { renderer, commands: made.chat.commands, newTasks, profiles, copying, chats, pressed };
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
/** The first of Otto's tasks the list shows, under his own row. */
const firstShown = (drawn: Drawn, made: Phone) =>
  [made.disk, ...made.errands].find((key) => has(drawn, `pane-task-${key}`))!;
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
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));

/** Touch and hold a bot's row or tile: the system's context menu it opened, if any. */
const hold = async (drawn: Drawn, id: string) => heldMenu(one(drawn, id));
const choose = (shown: HeldMenuShown | Sheet, words: string) =>
  "titles" in shown
    ? shown.choose(words)
    : act(async () => {
        const index = shown.options.options.indexOf(words);
        expect(index, words).toBeGreaterThanOrEqual(0);
        shown.choose(index);
      });

it("#8286: Home draws 40 bots with 1,500 tasks and only the bot being renamed redraws its actions", async () => {
  const made = await phone();
  const bots = Array.from({ length: 40 }, (_, i) => plainBot(`bot${i}`, `Bot ${i}`));
  const tasksByBot = Object.fromEntries(
    bots.map(({ id }, index) => [
      id,
      Array.from({ length: index < 20 ? 38 : 37 }, (_, i) =>
        task({ botId: id, key: `${id}-${i}`, sessionId: `s-${id}-${i}`, updatedAt: 100 - i }),
      ),
    ]),
  );
  made.chat.me.client.store.update((state) => ({ ...state, bots, tasksByBot }));
  const drawn = await draw(made, { work: { allTasks: false, start: () => {}, toggle: () => {} } });
  const other = one(drawn, "recent-bot1-0").props.onPress;
  const actions = vi.spyOn(taskActions, "useHostedTaskActions");
  try {
    await heldMenu(one(drawn, "recent-bot0-0"))!.choose("Rename");
    expect(one(drawn, "rename-field").props.value).toBe("bot0-0");
    expect(actions.mock.calls.map(([{ bot }]) => bot.id)).toEqual(["bot0"]);
    expect(one(drawn, "recent-bot1-0").props.onPress).toBe(other);
  } finally {
    actions.mockRestore();
  }
});

describe("Computer use on Home", () => {
  async function home() {
    const made = await phone();
    const { chat, otto, pip, disk } = made;
    const { store } = chat.me.client;
    const original = store.get();
    const show = async (
      key: string | null,
      more: Partial<Task> = {},
      change: Partial<ConnectionState> = {},
      view = false,
    ) => {
      const connection = {
        ...original.connection,
        computer: "Studio",
        scopes: ["read", "operate", "manage"],
        ...change,
      };
      const active = (id: string) =>
        transcript(id, [], {
          loadedAt: connection.connectedAt,
          runs: key === id ? [run("shown")] : [],
        });
      const tasks = (id: string) =>
        original.tasksByBot[id]!.map((task) =>
          task.key === key ? { ...task, usesMac: true as const, ...more } : task,
        );
      await act(async () => {
        store.set({
          ...original,
          connection,
          discovery: { ...original.discovery, tasksRead: shownStamp(connection) },
          bots: original.bots.map((bot) => (view ? { ...bot, macLevel: "view" } : bot)),
          tasksByBot: { [otto]: tasks(otto), [pip]: tasks(pip) },
          transcripts: { [disk]: active(disk), [made.plan]: active(made.plan) },
        });
      });
    };
    await show(disk);
    const drawn = await draw(made);
    const stop = () => one(drawn, "stop-mac");
    const row = () => one(drawn, "mac-session");
    const calls = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    vi.spyOn(chat.session, "apply").mockImplementation((async (command: BridgeCommand) => {
      if (command.type === "stopRun" || command.type === "stopBotTeam") await calls();
    }) as typeof chat.session.apply);
    return { ...made, drawn, show, stop, row, calls, store };
  }

  it("#8250: Home names the Mac, bot and chat through each wait and opens that chat in one press", async () => {
    native.window = { ...native.window, width: 1024, fontScale: 2 };
    const { drawn, row, stop, show, disk, pip, plan } = await home();
    expect(row().props.accessibilityLabel).toBe("Otto may use Studio, Disk space");
    expect(stop().props.accessibilityLabel).toBe("Stop Otto, Studio, Disk space");
    expect(textOf(stop())).toBe("Stop run");
    await show(disk, { macNeeds: "recording" });
    expect(textOf(row())).toContain("Otto is waiting for Screen Recording on Studio");
    await show(disk, { macNeeds: "accessibility", sawMac: true });
    expect(textOf(row())).toContain("Otto is waiting for Accessibility on Studio");
    await show(disk, { sawMac: true, personAtMac: true });
    expect(row().props.accessibilityLabel).toBe(
      "Otto is using Studio, Disk space · Waiting while someone uses Studio",
    );
    await show(plan, {}, {}, true);
    expect(textOf(row())).toContain("Pip may see Studio");
    await show(plan, { sawMac: true }, {}, true);
    expect(row().props.accessibilityLabel).toBe("Pip is viewing Studio, Plan");
    await press(row());
    expect(drawn.chats).toEqual([{ botId: pip, key: plan }]);
    expect(drawn.commands).toEqual([]);
  });

  it("#8250: a double press stops the shown run once without opening or closing its chat", async () => {
    const { drawn, calls, disk, show, stop } = await home();
    const answer = Promise.withResolvers<void>();
    calls.mockReturnValueOnce(answer.promise);
    const button = stop();
    await act(async () => {
      button.props.onPress({ nativeEvent: {} });
      button.props.onPress({ nativeEvent: {} });
    });
    expect(stop().props.accessibilityState.busy).toBe(true);
    expect(calls).toHaveBeenCalledTimes(1);
    await act(async () => answer.resolve());
    expect(drawn.commands).toEqual([{ type: "stopRun", key: disk, runId: "shown" }]);
    expect(native.announced).toEqual([]);
    expect(has(drawn, "mac-session")).toBe(true);
    await show(null);
    expect(has(drawn, "mac-session")).toBe(false);
  });

  it("#8250: a late press and refusal stay with the bot that had the Mac", async () => {
    const { drawn, calls, show, plan, disk, stop, row } = await home();
    const old = stop().props.onPress;
    const answer = Promise.withResolvers<void>();
    calls.mockReturnValueOnce(answer.promise);
    await press(stop());
    await show(plan);
    await act(async () => {
      old({ nativeEvent: {} });
      answer.reject(new EngineRefusal("Over."));
    });
    expect(drawn.commands.filter((each) => each.type === "stopRun")).toEqual([
      { type: "stopRun", key: disk, runId: "shown" },
    ]);
    expect(native.announced).toEqual([]);
    expect(textOf(row())).toContain("Pip may use Studio");
    expect(stop().props.disabled).toBe(false);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  const unknown = "Otto may still be working. Clawtrate couldn't confirm that it stopped.";

  it("#8250: a Stop unanswered on a live connection offers Try again for the same run", async () => {
    const { drawn, calls, stop } = await home();
    const late = Promise.withResolvers<void>();
    calls.mockReturnValueOnce(late.promise);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await press(stop());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SETTLE_MS);
      });
      expect(textOf(stop())).toBe("Try again");
      expect(stop().props.accessibilityLabel).toMatch(/^Try again, Stop Otto, /);
      expect(native.announced).toEqual([unknown]);
      expect(stop().props.disabled).toBe(false);
      await press(stop());
      await act(async () => late.reject(new EngineRefusal("Too late.")));
      expect(textOf(stop())).toBe("Stop run");
      expect(calls).toHaveBeenCalledTimes(2);
      expect(textOf(drawn.renderer.root)).not.toContain("Too late.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("#8250: a refusal and a lost answer are visible and spoken, and Stop can be tried again", async () => {
    const { drawn, calls, stop } = await home();
    calls
      .mockRejectedValueOnce(new EngineRefusal("That turn does not exist."))
      .mockRejectedValueOnce(new OutcomeUnknownError());
    for (const line of ["Couldn't stop Otto. That turn does not exist.", unknown]) {
      await press(stop());
      expect(textOf(drawn.renderer.root)).toContain(line);
      expect(native.announced.at(-1)).toBe(line);
      expect(stop().props.disabled).toBe(false);
    }
    await press(stop());
    expect(calls).toHaveBeenCalledTimes(3);
    expect(textOf(drawn.renderer.root)).not.toContain("Couldn't");
    expect(native.announced).toHaveLength(2);
  });

  it("#8250: Home still says when the connection drops before Stop is confirmed", async () => {
    const { drawn, calls, show, disk, stop } = await home();
    const answer = Promise.withResolvers<void>();
    calls.mockReturnValueOnce(answer.promise);
    await press(stop());
    await show(disk, {}, { status: "reconnecting" });
    expect(has(drawn, "mac-session")).toBe(false);
    await act(async () => answer.reject(new OutcomeUnknownError()));
    expect(textOf(one(drawn, "task-notice-text"))).toBe(unknown);
    expect(native.announced).toEqual([unknown]);
    await show(disk, {}, { hello: 2, connectedAt: 123 });
    expect(stop().props.disabled).toBe(false);
  });

  it("#8250: Home says a refusal after reconnecting only for the same run still using the Mac", async () => {
    const { drawn, calls, show, disk, stop, store } = await home();
    const refused = Promise.withResolvers<void>();
    calls.mockReturnValueOnce(refused.promise);
    await press(stop());
    await show(disk, {}, { status: "reconnecting" });
    await show(disk, {}, { hello: 2, connectedAt: 123 });
    await act(async () => refused.reject(new EngineRefusal("Still working.")));
    const line = "Couldn't stop Otto. Still working.";
    expect(textOf(one(drawn, "task-notice-text"))).toBe(line);
    expect(native.announced).toEqual([line]);
    expect(stop().props.disabled).toBe(false);

    const late = Promise.withResolvers<void>();
    calls.mockReturnValueOnce(late.promise);
    await press(stop());
    await show(disk, {}, { status: "reconnecting" });
    await show(disk, {}, { hello: 3, connectedAt: 456 });
    await act(async () => {
      store.update((state) => ({
        ...state,
        transcripts: { [disk]: transcript(disk, [], { runs: [run("later")], loadedAt: 456 }) },
      }));
      late.reject(new OutcomeUnknownError());
    });
    expect(native.announced).toEqual([line]);
  });

  it("#8250: a Stop the engine took needs no retry when only the updated list was lost", async () => {
    const { calls, stop } = await home();
    calls.mockRejectedValueOnce(new OutcomeUnknownError(undefined, []));
    await press(stop());
    expect(native.announced).toEqual([]);
    expect(textOf(stop())).toBe("Stop run");
  });

  it("#8250: old presses and replies stay off another computer and a new connection with the same chat key", async () => {
    const { drawn, calls, store, show, disk, stop, row } = await home();
    const old = stop().props.onPress;
    const open = row().props.onPress;
    const answer = Promise.withResolvers<void>();
    calls.mockReturnValueOnce(answer.promise);
    await press(stop());
    await show(disk, {}, { gatewayId: "second", computer: "Office" });
    await act(async () => {
      old({ nativeEvent: {} });
      open({ nativeEvent: {} });
      answer.reject(new OutcomeUnknownError());
    });
    expect(row().props.accessibilityLabel).toContain("Office");
    expect(native.announced).toEqual([]);
    expect(drawn.chats).toEqual([]);
    const before = stop().props.onPress;
    const connection = { ...store.get().connection, connectedAt: 123, hello: 2 };
    await act(async () => store.update((state) => ({ ...state, connection })));
    expect(has(drawn, "mac-session")).toBe(false);
    await show(disk, {}, connection);
    await act(async () => before({ nativeEvent: {} }));
    expect(stop().props.disabled).toBe(false);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it("#8250: a Member or an unmarked device can stop a run the engine shows, as in the chat", async () => {
    const { drawn, show, disk, stop, calls } = await home();
    for (const connection of [
      { scopes: ["read", "operate"], canManage: false, cantRunComputer: true },
      { onlyReads: true },
    ] satisfies Partial<ConnectionState>[]) {
      await show(disk, { cantWrite: true }, connection);
      await press(stop());
    }
    expect(calls).toHaveBeenCalledTimes(2);
    expect(drawn.commands.filter((each) => each.type === "stopRun")).toHaveLength(2);
  });

  it("#8250: with read scope alone the chat still opens but even an earlier Stop cannot run", async () => {
    const { drawn, show, disk, stop, row } = await home();
    const old = stop().props.onPress;
    await show(disk, {}, { scopes: ["read"], canOperate: false, canManage: false });
    expect(has(drawn, "stop-mac")).toBe(false);
    await act(async () => old({ nativeEvent: {} }));
    await press(row());
    expect(drawn.chats).toHaveLength(1);
    expect(drawn.commands).toEqual([]);
  });

  it("#8250: a late Stop for an ended run leaves the next run in that chat alone", async () => {
    const { drawn, disk, store, stop } = await home();
    const old = stop().props.onPress;
    const change = async (runs: ReturnType<typeof run>[]) => {
      await act(async () =>
        store.update((state) => ({
          ...state,
          transcripts: {
            [disk]: transcript(disk, [], { runs, loadedAt: state.connection.connectedAt }),
          },
        })),
      );
    };
    await change([run("shown", { state: "completed" })]);
    expect(has(drawn, "stop-mac")).toBe(false);
    await change([run("later")]);
    await act(async () => old({ nativeEvent: {} }));
    expect(drawn.commands).toEqual([]);
    await press(stop());
    expect(drawn.commands).toEqual([{ type: "stopRun", key: disk, runId: "later" }]);
  });

  it("#8250: Home stops only the Mac holder's run in a team chat", async () => {
    const { show, drawn, disk, otto, pip, stop } = await home();
    await show(disk, {
      teamChat: { teamId: "garden", route: "open", botIds: [otto, pip], atWork: true },
    });
    await press(stop());
    expect(drawn.commands).toContainEqual({ type: "stopRun", key: disk, runId: "shown" });
    expect(drawn.commands.some((each) => each.type === "stopBotTeam")).toBe(false);
  });

  it("#8250: an older engine with no computer use has no session row or Stop", async () => {
    const { drawn, show } = await home();
    expect(has(drawn, "mac-session")).toBe(true);
    await show(null, {}, { gatewayId: "older", computer: "Office" });
    expect(has(drawn, "mac-session")).toBe(false);
    expect(has(drawn, "stop-mac")).toBe(false);
    expect(has(drawn, "bot-otto")).toBe(true);
  });
});

describe("a bot's job beside its name (F-017)", () => {
  it("F-017: a bot's job shows beside its name on Home only when it fits whole", async () => {
    const drawn = await draw(await phone({ ottoJob: "Nightly\nbackups" }));
    const line = one(drawn, "bot-otto").find(
      (node) => String(node.type) === "View" && typeof node.props.onLayout === "function",
    );
    const layout = (width: number) => ({ nativeEvent: { layout: { width } } });
    const resize = async (width: number) => {
      await act(async () => line.props.onLayout(layout(width)));
      const measured = line.findAll(
        (node) => String(node.type) === "Text" && typeof node.props.onLayout === "function",
      );
      const widths = [36, 34, 40];
      expect(measured).toHaveLength(widths.length);
      await act(async () => measured.forEach((node, i) => node.props.onLayout(layout(widths[i]!))));
      expect(one(drawn, "bot-name-otto").children).toEqual(["Otto"]);
      expect(one(drawn, "bot-time-otto").props.style[1]).toContainEqual({ marginLeft: "auto" });
    };
    // The name, time and whole job need 142 points including both gaps and the pill's padding.
    await resize(141);
    expect(all(drawn, "bot-label-otto")).toHaveLength(0);
    await resize(142);
    const label = one(drawn, "bot-label-otto");
    expect(label.children).toEqual(["Nightly backups"]);
    let pill = label;
    while (String(pill.type) !== "View") pill = pill.parent!;
    expect(pill.props.style[1]).toMatchObject({ width: 56 });
  });

  it("F-017: at a large text size a bot's job wraps whole in a rounded box under its name", async () => {
    const job = "Keeps the media box tidy and backed up";
    native.window = { ...native.window, fontScale: 2 };
    const drawn = await draw(await phone({ ottoJob: job }));
    const label = one(drawn, "bot-label-otto");
    expect(label.children).toEqual([job]);
    expect(label.props.numberOfLines).toBeUndefined();
    let box = label;
    while (String(box.type) !== "View") box = box.parent!;
    expect(box.props.style).toMatchObject({ borderRadius: S["radius-sm"] });
  });
});

it("Home draws a row's creature cropped, not on the centre line", async () => {
  const drawn = await draw(await phone());
  const face = one(drawn, "bot-otto").find((node) => (node.type as unknown) === "Avatar").props;
  expect(face.centred).toBeFalsy();
});

describe("holding a bot on Home", () => {
  it("F-670: Home's sheet copies the bot's main task's link and sends nothing", async () => {
    const made = await phone();
    const drawn = await draw(made);
    const main = made.chat.me.client.state.tasksByBot[made.otto]!.find((task) => task.isMain)!;
    const sheet = (await hold(drawn, "bot-otto"))!;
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
    expect(one(drawn, "bot-otto").props.accessibilityActions).toContainEqual({
      name: "copy",
      label: "Copy link",
    });
    await choose(sheet, "Copy link");
    await settle(() => native.copied.length === 1);
    expect(native.copied).toEqual([taskLinkMarkdown(main, made.gatewayId)]);
    expect(native.announced).toContain("Copied link");
    expect(drawn.commands).toEqual([]);
  });

  it("#6247: a bot on another computer is duplicated, as one that works here is", async () => {
    const drawn = await draw(await phone(), { away: ["otto"] });
    const row = (held: HeldMenuShown) => held.menu.rows.find((each) => each.title === "Duplicate…");
    for (const id of ["otto", "pip"]) {
      const held = (await hold(drawn, `bot-${id}`))!;
      expect(row(held)).not.toHaveProperty("disabled");
      expect(row(held)).not.toHaveProperty("subtitle");
      await choose(held, "Duplicate…");
    }
    expect(drawn.copying).toEqual(["otto", "pip"]);
  });

  it("F-034 F-622: on iPhone Duo's vertical bar, New bot is a bar item on the engine, whose phone writes", async () => {
    const barIds = (drawn: Drawn) =>
      drawn.renderer.root
        .findAllByType(NativeBar)
        .flatMap((bar) => (bar.props as BarProps).items.map((item) => item.id));
    const onBar = await draw(await phone(), { shape: DUO_FOLDED });
    expect(barIds(onBar)).toContain("new-bot-open");
    expect(has(onBar, "new-bot-open")).toBe(false);
  });

  it("F-014: New task in the sheet opens the bot's new task", async () => {
    const drawn = await draw(await phone());
    await choose((await hold(drawn, "bot-pip"))!, "New task");
    expect(drawn.newTasks).toEqual(["pip"]);
  });

  it("F-242: Profile in the sheet opens the selected bot without writing", async () => {
    const drawn = await draw(await phone());
    await choose((await hold(drawn, "bot-pip"))!, "Profile");
    expect(drawn.profiles).toEqual(["pip"]);
    expect(drawn.commands).toEqual([]);
  });
});

describe("a bot's tasks in the list beside a chat", () => {
  it("F-667: beside a chat, Show fewer folds a bot's tasks and goes back to its row when that row is scrolled away", async () => {
    const made = await phone({ errands: 4 });
    const drawn = await draw(made, { list: true });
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
    seen([otto, made.disk]);
    await press(more());
    expect(native.scrolls).toEqual([]);

    // Scrolled down to Show fewer, past Otto's row: it comes back to the top.
    await press(more());
    seen([made.errands[3]!, "more:otto"]);
    await press(more());
    expect(native.scrolls).toEqual([{ index: ottoAt, viewPosition: 0 }]);
    expect(textOf(more())).toContain("Show all 5");
  });
});

describe("folding a bot's tasks in the list beside a chat (F-695)", () => {
  it("F-695: a bot's chevron folds and unfolds its tasks, turns, says whether they show, and this phone keeps it for the engine", async () => {
    const made = await phone({ errands: 4 });
    const drawn = await draw(made, { list: true });
    const fold = (on = drawn) => one(on, "pane-fold-otto");
    const turned = (on = drawn) =>
      fold(on).findByType("View" as never).props.style.transform[0].rotate as string;
    expect(fold().props.accessibilityLabel).toBe("Otto's tasks");
    expect(fold().props.accessibilityState).toEqual({ expanded: true });
    expect(turned()).toBe("90deg");
    const shown = firstShown(drawn, made);
    expect(shown).toBeDefined();

    await press(fold());
    expect(fold().props.accessibilityState).toEqual({ expanded: false });
    expect(turned()).toBe("0deg");
    expect(has(drawn, `pane-task-${shown}`)).toBe(false);
    expect(has(drawn, "pane-more-otto")).toBe(false);
    // Pip's tasks stay as they were.
    expect(has(drawn, `pane-task-${made.plan}`)).toBe(true);
    expect(JSON.parse(native.settings.get(FOLDED_KEY) as string)).toEqual({
      [made.gatewayId]: ["otto"],
    });

    // Drawn again, as after a relaunch: still folded, until unfolded.
    const again = await draw(made, { list: true });
    expect(fold(again).props.accessibilityState).toEqual({ expanded: false });
    expect(has(again, `pane-task-${shown}`)).toBe(false);
    await press(fold(again));
    expect(fold(again).props.accessibilityState).toEqual({ expanded: true });
    expect(has(again, `pane-task-${shown}`)).toBe(true);
    expect(has(again, "pane-more-otto")).toBe(true);
    expect(JSON.parse(native.settings.get(FOLDED_KEY) as string)).toEqual({});
  });

  it("F-695: the open task stays in view while its bot is folded", async () => {
    const made = await phone({ errands: 4 });
    const open = made.errands[0]!;
    const drawn = await draw(made, { list: true, selectedKey: open });
    await press(one(drawn, "pane-fold-otto"));
    expect(has(drawn, `pane-task-${open}`)).toBe(true);
    for (const other of [made.disk, ...made.errands.slice(1)])
      expect(has(drawn, `pane-task-${other}`), other).toBe(false);
    expect(has(drawn, "pane-more-otto")).toBe(false);
  });

  it("F-695: until the connection says which it is, no bot offers a chevron, so no fold is kept under none", async () => {
    const made = await phone({ errands: 4 });
    const drawn = await draw(made, { list: true, unnamed: true });
    expect(has(drawn, "pane-fold-otto")).toBe(false);
    expect(firstShown(drawn, made)).toBeDefined();
  });

  it("F-695: Show all on a bot with more tasks than a store holds listeners draws every one", async () => {
    const made = await phone({ errands: 40 });
    const drawn = await draw(made, { list: true });
    await press(one(drawn, "pane-more-otto"));
    for (const key of made.errands) expect(has(drawn, `pane-task-${key}`), key).toBe(true);
  });
});

describe("a bot's chats under it on Home", () => {
  /** The chat rows Home shows under its bots, in order, each by its key. */
  const chatKeys = (drawn: Drawn) =>
    drawn.renderer.root
      .findAll(
        (node) =>
          typeof node.type === "string" &&
          typeof node.props.testID === "string" &&
          node.props.testID.startsWith("home-chat-") &&
          !node.props.testID.startsWith("home-chat-pin-"),
      )
      .map((node) => (node.props.testID as string).slice("home-chat-".length));

  it("#8955: a bot's chevron says it is collapsed while closed, as React Native on iOS says only expanded", async () => {
    const made = await phone({ errands: 4 });
    const drawn = await draw(made);
    const toggle = () => one(drawn, `chats-toggle-${made.otto}`);
    expect(toggle().props.accessibilityValue).toEqual({ text: "collapsed" });
    await press(toggle());
    expect(toggle().props.accessibilityState).toEqual({ expanded: true });
    expect(toggle().props.accessibilityValue).toBeUndefined();
  });

  it("F-793: a bot's chevron shows its chats under its row without leaving Home, and this phone keeps it", async () => {
    const made = await phone({ errands: 4 });
    const drawn = await draw(made);
    const toggle = (on = drawn) => one(on, `chats-toggle-${made.otto}`);
    expect(toggle().props.accessibilityRole).toBe("button");
    expect(toggle().props.accessibilityLabel).toBe("Otto's chats");
    expect(toggle().props.accessibilityState).toEqual({ expanded: false });
    expect(has(drawn, `chats-toggle-${made.pip}`)).toBe(true);
    expect(chatKeys(drawn)).toEqual([]);

    await press(toggle());
    expect(toggle().props.accessibilityState).toEqual({ expanded: true });
    expect(native.layoutAnimations).toBe(1);
    const shown = chatKeys(drawn);
    // Main and three more; Pip's stay folded.
    expect(shown).toHaveLength(4);
    expect(textOf(one(drawn, `home-chat-${shown[0]}`))).toContain("Main");
    expect(shown).not.toContain(made.plan);
    expect(JSON.parse(native.settings.get(UNFOLDED_KEY) as string)).toEqual({
      [made.gatewayId]: [made.otto],
    });

    await press(one(drawn, `home-chat-${shown[1]}`));
    expect(drawn.chats).toEqual([{ botId: made.otto, key: shown[1] }]);

    // Drawn again, as after a relaunch: still unfolded, until folded.
    const again = await draw(made);
    expect(toggle(again).props.accessibilityState).toEqual({ expanded: true });
    expect(chatKeys(again)).toEqual(shown);
    await press(toggle(again));
    expect(chatKeys(again)).toEqual([]);
    expect(JSON.parse(native.settings.get(UNFOLDED_KEY) as string)).toEqual({});
  });

  it("F-794: Show N more lists every chat, then Show less; the open chat stays among the four and is marked", async () => {
    const made = await phone({ errands: 4 });
    const open = made.errands[0]!;
    const drawn = await draw(made, { selectedKey: open });
    await press(one(drawn, `chats-toggle-${made.otto}`));
    expect(chatKeys(drawn)).toHaveLength(4);
    expect(chatKeys(drawn)).toContain(open);
    expect(one(drawn, `home-chat-${open}`).props.accessibilityState).toEqual({ selected: true });
    // The open chat's row opens nothing: it is open already.
    await press(one(drawn, `home-chat-${open}`));
    expect(drawn.chats).toEqual([]);

    const more = () => one(drawn, `home-chats-more-${made.otto}`);
    const seen = (ids: string[]) =>
      act(() =>
        one(drawn, "home").props.onViewableItemsChanged({
          viewableItems: ids.map((id) => ({ item: { id } })),
          changed: [],
        }),
      );
    const entries = one(drawn, "home").props.data as { id: string }[];
    const ottoAt = entries.findIndex(
      ({ id }) => id.endsWith(`:${made.otto}`) && !id.startsWith("chats"),
    );
    expect(textOf(more())).toBe("Show 2 more");
    expect(more().props.accessibilityState).toEqual({ expanded: false });
    await press(more());
    expect(chatKeys(drawn)).toHaveLength(6);
    expect(textOf(more())).toBe("Show less");
    // Otto's row is in view: the list stays where it is.
    await seen([entries[ottoAt]!.id]);
    await press(more());
    expect(chatKeys(drawn)).toHaveLength(4);
    expect(native.scrolls).toEqual([]);
    // Scrolled down to Show less, past Otto's row: it goes back to the row first.
    await press(more());
    await seen([`chats:${made.errands[3]}`]);
    await press(more());
    expect(native.scrolls).toEqual([{ index: ottoAt, viewPosition: 0 }]);
  });

  it("F-794: Show less under a hidden bot whose row is out of view goes back to the row too", async () => {
    const made = await phone({ errands: 4 });
    const drawn = await draw(made, { hidden: [made.otto] });
    await press(one(drawn, "hidden-toggle"));
    await press(one(drawn, `chats-toggle-${made.otto}`));
    const more = () => one(drawn, `home-chats-more-${made.otto}`);
    await press(more());
    expect(textOf(more())).toBe("Show less");
    const entries = one(drawn, "home").props.data as { id: string }[];
    const ottoAt = entries.findIndex(({ id }) => id === `hidden:${made.otto}`);
    expect(ottoAt).toBeGreaterThan(0);
    await act(() =>
      one(drawn, "home").props.onViewableItemsChanged({
        viewableItems: [{ item: { id: `chats:${made.errands[3]}` } }],
        changed: [],
      }),
    );
    await press(more());
    expect(native.scrolls).toEqual([{ index: ottoAt, viewPosition: 0 }]);
  });

  it("#3602: an unfolded bot's chats have their settle circles, the Main none, and a tap settles one", async () => {
    const made = await phone({ errands: 1 });
    const drawn = await draw(made);
    await press(one(drawn, `chats-toggle-${made.otto}`));
    const errand = made.errands[0]!;
    const circle = one(drawn, `home-settle-${errand}`);
    expect(circle.props.accessibilityLabel).toBe("Settle Errand 1");
    expect(has(drawn, `home-settle-${chatKeys(drawn)[0]}`)).toBe(false);
    await press(circle);
    await settle(() => !chatKeys(drawn).includes(errand));
    expect(made.chat.sent("task.archive")).toEqual([{ taskId: errand, stop: false }]);
  });

  it("F-793: with Reduce Motion on, unfolding asks for no animation", async () => {
    native.reduceMotion = true;
    const made = await phone();
    const drawn = await draw(made);
    await settle(() => true);
    await act(() => sleep(20));
    await press(one(drawn, `chats-toggle-${made.otto}`));
    expect(chatKeys(drawn).length).toBeGreaterThan(0);
    expect(native.layoutAnimations).toBe(0);
  });

  it("F-793: until the connection says which it is, no bot offers a chevron", async () => {
    const made = await phone();
    const drawn = await draw(made, { unnamed: true });
    expect(has(drawn, `chats-toggle-${made.otto}`)).toBe(false);
  });
});

describe("#3475: Home's top in the system's navigation bar", () => {
  type Item = {
    label: string;
    icon: { name: string };
    accessibilityLabel?: string;
    badge?: { value: string; style: { backgroundColor: string } };
    onPress: () => void;
  };
  /**
   * Home drawn under the bar, on `made` or an engine of its own: what it last set there, and its
   * items on each side.
   */
  const inBar = async (options: Parameters<typeof draw>[1] = {}, made?: Phone) => {
    const bar = vi.fn<(options: NativeStackNavigationOptions) => void>();
    const work = { allTasks: false, start: vi.fn(), toggle: vi.fn(), ...options.work };
    const drawn = await draw(made ?? (await phone()), { ...options, work, bar });
    const set = () => bar.mock.lastCall![0];
    const side = (which: "unstable_headerLeftItems" | "unstable_headerRightItems") =>
      (set()[which]?.({}) ?? []) as unknown as Item[];
    return {
      drawn,
      work,
      set,
      left: () => side("unstable_headerLeftItems"),
      right: () => side("unstable_headerRightItems"),
    };
  };
  const words = (items: Item[]) => items.map(({ label, icon }) => [label, icon.name]);

  it("#3475: Home's bar has Settings on the left and Search and New task on the right, and no title shown", async () => {
    const { drawn, set, left, right } = await inBar();
    expect(set()).toMatchObject({ title: "Home", headerLargeTitleEnabled: false });
    expect(typeof set().headerTitle).toBe("function");
    expect(words(left())).toEqual([["Settings", "slider.horizontal.3"]]);
    expect(words(right())).toEqual([
      ["Search", "magnifyingglass"],
      ["New task", "square.and.pencil"],
    ]);
    // The round buttons give way to the bar's; Sort and New bot stay beside the Bots heading.
    for (const id of ["settings-button", "search-button", "home-new-task"])
      expect(has(drawn, id), id).toBe(false);
    expect(has(drawn, "new-bot-open")).toBe(true);
  });

  it("#3475: Settings in the bar shows the connection as its badge and says it to VoiceOver", async () => {
    const connected = await inBar();
    const [settings] = connected.left();
    expect(settings!.accessibilityLabel).toMatch(/^Settings, Connected to .+$/);
    expect(settings!.badge!.style.backgroundColor).toBe(LIGHT["accent-line"]);
    const connecting = await inBar({ connection: { status: "connecting", retryAt: null } });
    const [waiting] = connecting.left();
    expect(waiting!.accessibilityLabel).toMatch(/^Settings, Connecting to .+$/);
    expect(waiting!.badge!.style.backgroundColor).toBe(LIGHT["text-faint"]);
  });

  it("#1435: Settings' dot, in the bar and on the round button, is the strip's colour and says its state: grey while the app tries again by itself, red once it has stopped, amber only when the person must act", async () => {
    const made = await phone();
    const refused = { code: "UNREACHABLE", message: "Connection refused.", hint: null };
    // The strip's dot for each of its tones (Strip.tsx).
    const stripDot = { danger: LIGHT.danger, off: LIGHT["text-faint"] };
    for (const [connection, color, heard] of [
      [{ status: "connected" }, LIGHT["accent-line"], "Connected to"],
      [{ status: "connecting", retryAt: null }, LIGHT["text-faint"], "Connecting to"],
      [
        { status: "reconnecting", retryAt: Date.now() + 6_000 },
        LIGHT["text-faint"],
        "Connecting to",
      ],
      [{ status: "error", retryAt: null, error: refused }, LIGHT.danger, "Can't reach"],
      // Pairing waits for the person, and the strip says nothing of it.
      [{ status: "pairing", retryAt: null }, LIGHT.warn, "Connecting to"],
    ] as const) {
      const { drawn, left } = await inBar({ connection }, made);
      const { state } = drawn.renderer.root.findByType("StatusStrip" as never).props as {
        state: ClawtrateState;
      };
      const strip = stripFor(state, "none", null);
      if (strip) expect(stripDot[strip.tone], connection.status).toBe(color);
      else expect(["connected", "pairing"]).toContain(connection.status);
      const [settings] = left();
      expect(settings!.badge!.style.backgroundColor, connection.status).toBe(color);
      expect(settings!.accessibilityLabel).toMatch(new RegExp(`^Settings, ${heard} .+$`));
      const round = await draw(made, { connection });
      const button = one(round, "settings-button");
      expect(button.props.accessibilityValue.text).toMatch(new RegExp(`^${heard} .+$`));
      const dot = round.renderer.root.find((node) =>
        String(node.props.testID).startsWith("connection-dot-"),
      );
      const shown = dot.findByType(Dot).children[0] as ReactTestInstance;
      expect(shown.props.style.backgroundColor, connection.status).toBe(color);
    }
  });

  it("#3475: New task, Search and Settings in the bar press through to Home's own actions", async () => {
    const { drawn, work, left, right } = await inBar();
    await act(async () => [...left(), ...right()].forEach((item) => item.onPress()));
    expect(drawn.pressed).toEqual(["settings", "search"]);
    expect(work.start).toHaveBeenCalledOnce();
  });

  it("#3475: All tasks leaves the bar's left to the system's Back to Home, with New task on the right", async () => {
    const { set, right } = await inBar({
      work: { allTasks: true, start: vi.fn(), toggle: vi.fn() },
    });
    expect(set()).toMatchObject({ title: "All tasks" });
    expect(set().unstable_headerLeftItems).toBeUndefined();
    expect(words(right())).toEqual([["New task", "square.and.pencil"]]);
  });

  it("#3475: on the folded Duo, where iOS draws the bar's items in the vertical bar, Home keeps clear of it and draws no bar of its own", async () => {
    const { drawn, left } = await inBar({ shape: DUO_FOLDED });
    expect(words(left())).toEqual([["Settings", "slider.horizontal.3"]]);
    expect(drawn.renderer.root.findAllByType(NativeBar)).toEqual([]);
    expect(drawn.renderer.root.findByType(ScreenFrame).props).toMatchObject({
      rail: true,
      top: false,
    });
  });

  it("#3475: with no system bar, as beside the chat on the open Duo, Home's vertical bar keeps Settings, Search and New task", async () => {
    const drawn = await draw(await phone(), {
      shape: DUO_FOLDED,
      work: { allTasks: false, start: vi.fn(), toggle: vi.fn() },
    });
    expect(
      drawn.renderer.root
        .findAllByType(NativeBar)
        .flatMap((bar) => (bar.props as BarProps).items.map((item) => item.id)),
    ).toEqual(expect.arrayContaining(["settings-button", "search-button", "home-new-task"]));
  });

  it("#1435: on the open Duo, the vertical bar's Settings shows the system bar's connection dot and says the same, and the sample bots show none", async () => {
    const made = await phone();
    const work = { allTasks: false, start: vi.fn(), toggle: vi.fn() };
    const vertical = async (options: Parameters<typeof draw>[1]) =>
      (await draw(made, { ...options, shape: DUO_FOLDED, work })).renderer.root
        .findAllByType(NativeBar)
        .flatMap((bar) => (bar.props as BarProps).items)
        .find((item) => item.id === "settings-button")!;
    for (const connection of [
      { status: "connected" },
      { status: "connecting", retryAt: null },
      { status: "reconnecting", retryAt: 1 },
      { status: "disconnected" },
    ] as const) {
      const [system] = (await inBar({ connection }, made)).left();
      const item = await vertical({ connection });
      expect(item.badge, connection.status).toBe(system!.badge!.style.backgroundColor);
      expect([item.label, item.value].join(", ")).toBe(system!.accessibilityLabel);
    }
    const [sampleSystem] = (await inBar({ sample: true }, made)).left();
    expect(sampleSystem!.badge).toBeUndefined();
    expect(await vertical({ sample: true })).not.toHaveProperty("badge");
  });
});

/** Only the newest tasks came, on a connection that then broke or didn't. */
const partly = (made: Phone, status: ClawtrateState["connection"]["status"]) =>
  act(async () =>
    made.chat.me.client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, status },
      discovery: { ...state.discovery, status: "loading", partial: true, tasksRead: null },
    })),
  );

it("#8767: with only the newest tasks here, Home says that the others load while connected, and offline that these are the most recent", async () => {
  const made = await phone();
  const drawn = await draw(made);
  const says = (words: string) =>
    drawn.renderer.root.findAll((node) => String(node.type) === "Text" && textOf(node) === words)
      .length;
  await partly(made, "connected");
  expect([says(TASK_WORDS.loading), says(LIST_WORDS.partial)]).toEqual([1, 0]);
  await partly(made, "reconnecting");
  expect([says(TASK_WORDS.loading), says(LIST_WORDS.partial)]).toEqual([0, 1]);
});
