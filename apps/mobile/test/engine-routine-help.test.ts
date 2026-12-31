// Get help on a routine's failed run on iPhone (#1649), over a real engine in this process
// (fixtures/engine-chat.ts) whose agent fails the routine's turn: the run's row in Run history
// offers Get help, which opens the same sheet as a failed run in a chat, about the routine's bot,
// as the Mac's does. Every name and text is invented.

import "./row-gestures.ts";
import type { BridgeCommand } from "@clawtrate/core";
import { createElement, useState } from "react";
import { act, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { stamp, until } from "../../../packages/engine-client/test/engine.ts";
import { DeleteNotice, type DeletedRoutine } from "../src/components/DeleteNotice.tsx";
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

const HOURLY = { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null };

/** A routine on an engine whose agent fails its one run, started by hand and ended failed. */
async function failedRoutine() {
  const chat = await engineChat([
    [{ type: "end", outcome: "failed", failure: { kind: "other", message: "It ran out." } }],
  ]);
  const client = chat.me.client;
  await until(client, (state) => state.routines.status === "loaded");
  const made = await chat.session.apply({
    type: "createRoutine",
    input: {
      botId: chat.botId,
      name: "Morning check",
      text: "Look at the garden beds.",
      schedule: HOURLY,
      target: "isolated",
      delivery: "none",
    },
    key: "draft-1",
    stamp: stamp(client),
  } as BridgeCommand);
  if ((made as { status: string }).status !== "saved") throw new Error("not saved");
  const id = (made as { routine: { id: string } }).routine.id;
  await chat.session.apply({
    type: "runRoutineNow",
    id,
    listedOn: client.state.routines.listedOn,
    stamp: stamp(client),
  });
  await until(
    client,
    (state) => state.routines.routines.find((each) => each.id === id)?.lastStatus === "error",
  );
  return { chat, id };
}

const all = (renderer: ReactTestRenderer, id: string | ((testID: string) => boolean)) =>
  renderer.root.findAll(
    (node) =>
      typeof node.type === "string" &&
      typeof node.props.testID === "string" &&
      (typeof id === "string" ? node.props.testID === id : id(node.props.testID)),
  );

it("#8240: deleting a routine and pressing Undo on iPhone brings back the same routine with its run", async () => {
  const { chat, id } = await failedRoutine();
  const runtime = chat.runtime({ redactExcerpt: (text) => text });
  const runs = () => chat.session.apply({ type: "readRoutineRuns", id, offset: 0 });
  const before = await runs();
  expect(before.runs).toHaveLength(1);
  const drawn = await drawOver(
    chat,
    (state) => {
      const [deleted, setDeleted] = useState<DeletedRoutine | null>(null);
      return deleted
        ? createElement(DeleteNotice, {
            deleted,
            work: chat.me.client,
            screen: "search",
            covered: false,
            onOpen: () => {},
            onDismiss: () => setDeleted(null),
          })
        : createElement(Routines, {
            state,
            bot: chat.bot(),
            id,
            now: Date.now(),
            onBack: () => {},
            onRoutine: () => {},
            onTask: () => {},
            onDeleted: setDeleted,
          });
    },
    { runtime },
  );
  await act(async () => all(drawn, "routine-delete")[0]!.props.onPress({ nativeEvent: {} }));
  await waitForScreen(() => all(drawn, "task-notice-restore").length === 1);
  expect(await chat.session.apply({ type: "readRoutine", id })).toBeNull();
  await act(async () => all(drawn, "task-notice-restore")[0]!.props.onPress({ nativeEvent: {} }));
  await waitForScreen(() => chat.me.client.state.routines.routines.some((row) => row.id === id));
  expect(await runs()).toEqual(before);
});

describe("#1649: Get help on a routine's failed run, on iPhone", () => {
  it("#1649: a routine's failed run offers Get help, which checks the routine's bot on the engine and checks again", async () => {
    const { chat, id } = await failedRoutine();
    const runtime = chat.runtime({ redactExcerpt: (text: string) => text });
    const drawn = await drawOver(
      chat,
      (state) =>
        createElement(Routines, {
          state,
          bot: chat.bot(),
          id,
          now: Date.now(),
          onBack: () => {},
          onRoutine: () => {},
          onTask: () => {},
        }),
      { runtime },
    );
    const helpRow = () => all(drawn, (testID) => testID.startsWith("routine-run-help-"));
    await waitForScreen(() => helpRow().length === 1);
    const [button] = helpRow();
    expect(button!.props.label).toBe("Get help");
    expect(all(drawn, "help-sheet")).toHaveLength(0);

    await act(async () => button!.props.onPress({ nativeEvent: {} }));
    expect(chat.commands.filter((each) => each.type === "helpCheck")).toEqual([
      { type: "helpCheck", subject: { botId: chat.botId, routine: id } },
    ]);
    await waitForScreen(
      () => all(drawn, "help-sheet").length === 1 && all(drawn, "help-status").length === 0,
    );
    // About the bot, with no run to ask about: the engine, its program, subscription and folder,
    // and the free space on its computer.
    expect(chat.me.client.state.help!.checks.map((each) => each.id)).toEqual([
      "engine",
      "program",
      "subscription",
      "folder",
      "space",
    ]);
    expect(all(drawn, "help-engine")).toHaveLength(1);
    expect(all(drawn, "help-attempt")).toHaveLength(0);

    await act(async () => all(drawn, "help-check")[0]!.props.onPress({ nativeEvent: {} }));
    expect(chat.commands.filter((each) => each.type === "helpCheck").at(-1)).toEqual({
      type: "helpCheck",
    });
    await waitForScreen(() => chat.me.client.state.help?.status === "ready");
    expect(chat.me.client.state.help!.subject).toEqual({ botId: chat.botId, routine: id });

    await act(async () => all(drawn, "help-close")[0]!.props.onPress({ nativeEvent: {} }));
    expect(all(drawn, "help-sheet")).toHaveLength(0);
    expect(chat.me.client.state.help).toBeNull();
  });
});
