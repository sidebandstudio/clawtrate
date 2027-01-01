// What the iPhone says of routines that are over, missed or came over with a bot, on a real engine.
import "./row-gestures.ts";
import type { BridgeCommand, RoutineSchedule } from "@clawtrate/core";
import { createElement } from "react";
import { act, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { stamp, until } from "../../../packages/engine-client/test/engine.ts";
import { Routines } from "../src/screens/Routines.tsx";
import { drawOver, engineChat } from "./fixtures/engine-chat.ts";
import { waitForScreen } from "./fixtures/render.ts";

vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  FlatList: (await import("./flat-list-native.ts")).FlatList,
  View: "View",
  Text: "Text",
  Image: "Image",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  RefreshControl: "RefreshControl",
  Modal: "Modal",
  TextInput: "TextInput",
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
  ActionSheetIOS: { showActionSheetWithOptions: () => {}, dismissActionSheet: () => {} },
  Alert: { alert: () => {} },
  Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
  AccessibilityInfo: {
    announceForAccessibilityWithOptions: () => {},
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => true,
  },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  SafeAreaListener: "SafeAreaListener",
  SafeAreaView: "SafeAreaView",
}));
vi.mock("@legendapp/list/keyboard", async () =>
  (await import("./legend-list-native.ts")).legendListKeyboard(),
);
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("../src/components/Top.tsx", () => ({ BackButton: "BackButton", Top: "Top" }));
vi.mock("../src/components/RoutineTime.tsx", () => ({ RoutineTime: "RoutineTime" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/StateMark.tsx", () => ({ StateMark: "StateMark" }));
vi.mock("../src/host/index.ts", () => ({
  APP_VERSION: "9.9.9",
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NONE = { everyMs: null, expr: null, tz: null, at: null, name: null };

async function made(schedule: RoutineSchedule, turns: Parameters<typeof engineChat>[0] = []) {
  const chat = await engineChat(turns);
  const { client } = chat.me;
  await until(client, (state) => state.routines.status === "loaded");
  const answer = await chat.session.apply({
    type: "createRoutine",
    input: {
      botId: chat.botId,
      name: "Morning check",
      text: "Look at the garden beds.",
      schedule,
      target: "isolated",
      delivery: "none",
    },
    key: "draft-1",
    stamp: stamp(client),
  } as BridgeCommand);
  if ((answer as { status: string }).status !== "saved") throw new Error(JSON.stringify(answer));
  const { id } = (answer as { routine: { id: string } }).routine;
  const row = () => client.state.routines.routines.find((each) => each.id === id)!;
  const enable = (enabled: boolean, pausedReason?: "imported") =>
    chat.session.apply({
      type: "setRoutineEnabled",
      id,
      enabled,
      ...(pausedReason && { pausedReason }),
      listedOn: client.state.routines.listedOn,
      stamp: stamp(client),
    } as BridgeCommand);
  const draw = (page: string | null, now: number) =>
    drawOver(
      chat,
      (state) =>
        createElement(Routines, {
          state,
          bot: null,
          id: page,
          now,
          onBack: () => {},
          onRoutine: () => {},
          onTask: () => {},
        }),
      { runtime: chat.runtime({ redactExcerpt: (text: string) => text }) },
    );
  return { chat, client, id, row, enable, draw };
}

const ids = (drawn: ReactTestRenderer, id: string) =>
  drawn.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const text = (drawn: ReactTestRenderer) => JSON.stringify(drawn.toJSON());

it("#9379: a one-time routine that ran isn't called Paused and has no switch", async () => {
  const start = Date.now();
  const { chat, client, id, row, draw } = await made(
    { ...NONE, kind: "at", at: new Date(start + HOUR).toISOString() } as RoutineSchedule,
    [[{ type: "end", outcome: "finished" }]],
  );
  const clock = chat.clock as unknown as { advance(ms: number): void; now(): number };
  clock.advance(start + HOUR + 1000 - clock.now());
  await until(client, () => row().enabled === false);
  const list = await draw(null, clock.now());
  const tap = ids(list, `routine-active-${id}`);
  const page = await draw(id, clock.now());
  await waitForScreen(() => !text(page).includes("Loading runs"));
  expect(text(list)).not.toContain('"Paused"');
  expect(tap).toHaveLength(0);
  expect(ids(page, "routine-active")).toHaveLength(0);
});

it("#9379: the run history gives the time a missed run was due", async () => {
  const { chat, client, id, row, draw } = await made({
    ...NONE,
    kind: "cron",
    expr: "15 8 * * *",
    tz: "UTC",
  } as RoutineSchedule);
  const clock = chat.clock as unknown as { advance(ms: number): void; now(): number };
  const due = row().nextRunAt!;
  clock.advance(due + 5 * HOUR - clock.now());
  await until(client, () => row().lastSkip === "missed");
  const page = await draw(id, clock.now());
  await waitForScreen(() => text(page).includes("Didn't run"));
  const said = page.root
    .findAll((node) => typeof node.type === "string" && node.props.testID !== undefined)
    .map((node) => JSON.stringify(node.props.modifiers ?? ""))
    .find((modifiers) => modifiers.includes("Didn't run"))!;
  const time = (at: number) =>
    new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(at);
  expect(said).toContain(time(due));
});

it("#9379: a routine that came over says to turn it off there before it is turned on here", async () => {
  const { client, id, row, enable, draw } = await made({
    ...NONE,
    kind: "every",
    everyMs: DAY,
  } as RoutineSchedule);
  await enable(false, "imported");
  await until(client, () => row().pausedReason === "imported");
  const page = await draw(id, Date.now());
  await waitForScreen(() => !text(page).includes("Loading runs"));
  expect(ids(page, "routine-active")).toHaveLength(1);
  expect(text(page)).toContain("once it's off in OpenClaw");
});
