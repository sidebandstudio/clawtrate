// Home on iPhone on the engine (#53), rendered: Home over a real engine in this process
// (fixtures/engine-chat.ts) whose bots Otto and Pip have a task each, Otto's answered. Recent shows
// the task preview and Bots shows the time; no bot is lifted as the Main Bot, whatever its ID; New bot shows on a
// connection that writes; and with every bot hidden on this phone, Home says Show hidden bots.
// Hiding, moving and swiping on the engine, kept on this phone and with no bot pin, are in
// engine-home-arrangement.test.ts. Every name and text is invented.

import type { ClawtrateState } from "@clawtrate/core";
import { createElement } from "react";
import { act, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bot } from "../../../packages/engine-client/test/engine.ts";
import type * as StripModule from "../src/components/Strip.tsx";
import { createArrangements, type Arrangements } from "../src/arrangements.ts";
import { homeWork } from "../src/lists.ts";
import { Home } from "../src/screens/Home.tsx";
import { FONTS, S, themeFor } from "../src/theme/index.ts";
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
  splash: vi.fn(),
  motion: new Set<(reduce: boolean) => void>(),
  tracking: false,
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
      timing: () => ({ start: native.splash }),
      attachNativeEvent: () => {
        native.tracking = true;
        return { detach: () => (native.tracking = false) };
      },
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

beforeEach(() => {
  native.announced = [];
  native.copied = [];
  native.sheets = [];
  native.dismissed = 0;
  native.reduceMotion = false;
  native.splash.mockClear();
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
      return createElement(Home, {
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
  while (row && row.type !== "View") row = row.parent;
  return row!.findAll((node) => node.props.testID === id).length > 0;
}
/** Waits, a turn of React at a time so each update is drawn, until `check` passes. */
async function settle(check: () => boolean) {
  for (let left = 400; !check(); left -= 1) {
    if (left <= 0) throw new Error("condition not met in time");
    await act(() => sleep(10));
  }
}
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
describe("Home on the engine", () => {
  it("F-707: one pull retries once, releases even on failure and lets you pull again", async () => {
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
    expect(native.splash).toHaveBeenCalledTimes(1);
    await act(async () => retry.reject(new Error("Offline")));
    expect(control().refreshing).toBe(false);
    await act(async () => control().onRefresh());
    expect(drawn.chat.commands).toEqual([{ type: "retry" }, { type: "retry" }]);
    expect(control().refreshing).toBe(false);
    expect(native.splash).toHaveBeenCalledTimes(2);
  });

  it("F-553 F-707: Reduce Motion stops the wave without losing the open chat", async () => {
    const drawn = await home([], undefined, false, true);
    expect(native.tracking).toBe(true);
    await act(async () => native.motion.forEach((change) => change(true)));
    expect(native.tracking).toBe(false);
    await act(async () => one(drawn, "home").props.refreshControl.props.onRefresh());
    expect(drawn.chat.commands).toEqual([{ type: "retry" }]);
    expect(native.splash).not.toHaveBeenCalled();
    expect(one(drawn, `recent-${drawn.chat.key}`).props.accessibilityState.selected).toBe(true);
    await act(async () => native.motion.forEach((change) => change(false)));
    expect(native.tracking).toBe(true);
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
    idle.renderer.unmount();

    const busy = await home([], undefined, false, false, (state) => {
      const [otto, pip] = ["otto", "pip"].map((id) => state.tasksByBot[id] ?? []);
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
    expect(drawn.chat.me.client.state.connection.canWrite).toBe(true);
    expect(has(drawn, "new-bot-open")).toBe(true);
  });

  it("F-027: with every bot hidden on this phone, Home shows Show hidden bots", async () => {
    const drawn = await home(["otto", "pip"]);
    expect(where(drawn)).toEqual({ pinned: [], rows: [] });
    const toggle = one(drawn, "hidden-toggle");
    expect(textOf(toggle)).toBe("Show hidden bots2");
    await press(toggle);
    expect(textOf(one(drawn, "hidden-toggle"))).toBe("Hidden bots2");
    expect(where(drawn).rows).toEqual(["otto", "pip"]);
  });
});
