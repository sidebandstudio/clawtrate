import {
  applyCronEvent,
  enforceState,
  MAX_NAME_CHARS,
  initialRoutinesState,
  initialState,
  MAX_SHOWN_RUNS,
  parseRoutine,
  parseRun,
  withOlderRuns,
  type Bot,
  type BridgeCommand,
  type ClawtrateState,
  type Routine,
} from "@clawtrate/core";
import "./row-gestures.ts";
import { createElement, type ComponentType } from "react";
import { AccessibilityInfo, Alert } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { NotAvailable } from "@clawtrate/engine-client";
import { createDrafts } from "../src/drafts.ts";
import { deferred, memoryStorage } from "./fixtures/waits.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { back, current, panesFor, type Route, type RoutinesRoute } from "../src/navigation.ts";
import type { WindowShape } from "../src/presentation/panes.ts";
import { Name } from "../src/components/ui.tsx";
import { BotTasks } from "../src/screens/BotTasks.tsx";
import { VerticalBarHost, type BarProps } from "../src/components/VerticalBar.tsx";
import { Routines } from "../src/screens/Routines.tsx";
import { NavBarScreen } from "../src/components/NavBar.tsx";
import type { NativeStackNavigationOptions } from "@react-navigation/native-stack";
import { ThemeContext, themeFor, TOUCH } from "../src/theme/index.ts";
import { startSwipe, swipeHandlers } from "./swipe-back-native.ts";
import { DARK } from "../src/theme/tokens.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";

const sheets = vi.hoisted(
  () => [] as Array<{ options: Record<string, unknown>; choose: (index: number) => void }>,
);
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("../src/host/index.ts", () => ({ APP_VERSION: "0.2.4" }));
vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  Platform: { OS: "ios" },
  StyleSheet: {
    ...(await import("./swipe-back-native.ts")).swipeBackNative().StyleSheet,
    create: (styles: object) => styles,
  },
  codegenNativeComponent: (name: string) => name,
  Alert: { alert: vi.fn() },
  ActionSheetIOS: {
    showActionSheetWithOptions: (
      options: Record<string, unknown>,
      choose: (index: number) => void,
    ) => sheets.push({ options, choose }),
    dismissActionSheet: vi.fn(),
  },
  View: "View",
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    announceForAccessibilityWithOptions: vi.fn(),
    isReduceMotionEnabled: async () => true,
  },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
  Easing: { linear: (value: number) => value, bezier: () => (value: number) => value },
  Modal: "Modal",
  Text: "Text",
  TextInput: "TextInput",
  ScrollView: "ScrollView",
  FlatList: (await import("./flat-list-native.ts")).FlatList,
  Pressable: "Pressable",
  useWindowDimensions: () => ({ fontScale: 3.2 }),
}));
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("../src/components/Top.tsx", () => ({ BackButton: "BackButton", Top: "Top" }));
vi.mock("../src/components/RoutineTime.tsx", () => ({ RoutineTime: "RoutineTime" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/StateMark.tsx", () => ({ StateMark: "StateMark" }));
vi.mock("../src/components/TaskActions.tsx", () => ({ useTaskActions: () => ({}) }));
vi.mock("../src/runtime.ts", () => ({
  useRuntime: () => ({
    send,
    drafts,
    client: { store: { get: () => latest } },
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
    ...(onEngine && { engine: true }),
    ...paired,
  }),
}));

const drafts = createDrafts(memoryStorage());
const NOW = Date.UTC(2026, 10, 29, 12);
const KEY = "agent:main:notes";
const secrets = createSecrets();
const secret = "unlisted-test-device-token";
secrets.learn("connection", JSON.stringify({ token: secret }));
const bot = { id: "main", name: "Notes" } as Bot;
const task = { botId: bot.id, key: KEY };
const job = (id: string, enabled = true, agentId = bot.id) => ({
  id,
  agentId,
  name: id,
  enabled,
  schedule: { kind: "cron", expr: "0 8 * * 1-5", tz: "America/New_York" },
  sessionTarget: "isolated",
  payload: { kind: "agentTurn", message: `Check notes.\n${secret}` },
  state: { nextRunAtMs: NOW + 3_600_000 },
});
const active = parseRoutine(job("Check notes"))!;
const paused = parseRoutine(job("Read agenda", false))!;
const run = (runAtMs: number, extras: Record<string, unknown> = {}) =>
  parseRun({ jobId: active.id, runAtMs, status: "ok", ...extras })!;

function fixture(admin = false): ClawtrateState {
  return {
    ...initialState,
    bots: [bot],
    tasksByBot: { [bot.id]: [task] } as ClawtrateState["tasksByBot"],
    discovery: { ...initialState.discovery, status: "ready" },
    connection: {
      ...initialState.connection,
      status: "connected",
      scopes: admin ? ["operator.admin"] : ["operator.read"],
      canManage: admin,
      target: 5,
      connectedAt: NOW,
      gatewayId: "notes-gateway",
    },
    routines: {
      ...initialRoutinesState,
      status: "loaded",
      listedOn: 3,
      routines: [paused, active],
    },
  };
}

let latest: ClawtrateState;
let onEngine = false;
let paired: object = {};
let view: ReactTestRenderer | undefined;
const send = vi.fn<(command: BridgeCommand) => Promise<unknown>>();
const onTask = vi.fn();
const onRoutine = vi.fn();

afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  sheets.length = 0;
  send.mockReset();
  onEngine = false;
  onTask.mockReset();
  onRoutine.mockReset();
});

async function render(
  state: ClawtrateState,
  id: string | null = active.id,
  back?: { onBack: () => void; covered: boolean },
  owner: Bot | null = bot,
) {
  latest = state;
  const content = createElement(
    ThemeContext.Provider,
    { value: themeFor("dark") },
    createElement(Routines, {
      state,
      bot: owner,
      id,
      now: NOW,
      onRoutine,
      onTask,
      onBack: back?.onBack ?? vi.fn(),
      ...(back ? { backSwipe: { page: id ?? "list" }, covered: back.covered } : {}),
    }),
  );
  await act(async () => {
    if (view) view.update(content);
    else view = create(content);
  });
}

const tree = () => JSON.stringify(view!.toJSON());
// The stand-in host element names aren't intrinsics in React Native's declarations.
const nativeType = (name: string) => name as ReactTestInstance["type"];
// A routine or run row is a native button, or plain lines when it opens nothing.
const isRow = (node: ReactTestInstance) =>
  (node.type === nativeType("Button") || node.type === nativeType("VStack")) &&
  typeof node.props.testID === "string" &&
  modifierOf(node.props, "accessibilityLabel") !== undefined;
const pressable = (id: string) =>
  view!.root.find((node) => node.type === nativeType("Pressable") && node.props.testID === id);
const row = (id: string) => view!.root.find((node) => isRow(node) && node.props.testID === id);
const spoken = (node: ReactTestInstance) => modifierOf(node.props, "accessibilityLabel");
const press = async (node: ReactTestInstance) =>
  act(async () => node.props.onPress({ nativeEvent: {} }));
const routineRows = () =>
  view!.root.findAll((node) => isRow(node) && node.props.testID.startsWith("routine-"));
const switchNode = () => view!.root.findByType(nativeType("Toggle"));
const labels = (text: string) =>
  view!.root.findAll((node) => node.type === nativeType("Button") && node.props.label === text);
const EMPTY = { runs: [], nextOffset: null };

it("F-351: Run once now sends one stamped start and waits for the gateway's run on a paused routine", async () => {
  const state = fixture(true);
  const pending = deferred<unknown>();
  send.mockImplementation((command) =>
    command.type === "runRoutineNow" ? pending.promise : Promise.resolve(EMPTY),
  );
  await render(state, paused.id);
  const button = labels("Run once now")[0]!;
  await act(async () => {
    button.props.onPress({ nativeEvent: {} });
    button.props.onPress({ nativeEvent: {} });
  });
  expect(send.mock.calls.filter(([c]) => c.type !== "readRoutineRuns")).toEqual([
    [
      {
        type: "runRoutineNow",
        id: paused.id,
        listedOn: 3,
        stamp: { gatewayId: "notes-gateway", target: 5 },
      },
    ],
  ]);
  expect(modifierOf(labels("Starting…")[0]!.props, "disabled")).toBe(true);
  expect(tree()).not.toContain("Running once.");
  await act(async () => pending.resolve({ status: "started", runId: "manual:notes:1:1" }));
  expect(tree()).toContain("Queued");
  expect(tree()).not.toContain("Running…");
  const showRun = (runningAt: number | null, lastRunAt: number | null) =>
    render(
      {
        ...state,
        routines: { ...state.routines, routines: [{ ...paused, runningAt, lastRunAt }] },
      },
      paused.id,
    );
  await showRun(NOW, null);
  expect(tree()).toContain("Running once. It stays paused.");
  expect(tree()).not.toContain("Queued");
  expect(switchNode().props.isOn).toBe(false);
  send.mockResolvedValueOnce({ status: "already-running" });
  await press(labels("Run once now")[0]!);
  expect(tree()).toContain("Already running");
  await showRun(null, NOW);
  expect(tree()).not.toContain("Running once.");
  expect(tree()).not.toContain("Queued");
  expect(switchNode().props.isOn).toBe(false);
});

it("#6426: Run now says a routine is already running or that the engine didn't confirm it, and an earlier press's note never clears a later one's", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  let answer: unknown = { status: "already-running" };
  send.mockImplementation((command) =>
    Promise.resolve(command.type === "runRoutineNow" ? answer : EMPTY),
  );
  await render(fixture(true));
  await press(labels("Run now")[0]!);
  expect(tree()).toContain("Already running");
  await act(async () => void vi.advanceTimersByTime(3_000));
  answer = { status: "unknown", error: "The engine didn't confirm it." };
  await press(labels("Run now")[0]!);
  await act(async () => void vi.advanceTimersByTime(2_000));
  expect(tree()).toContain("Not confirmed. The engine didn't confirm it.");
  expect(send.mock.calls.filter(([command]) => command.type === "runRoutineNow")).toHaveLength(2);
});

it("#1691: a run the engine holds in its turn, with no running time, says it runs once and stays paused", async () => {
  const state = fixture(true);
  send.mockResolvedValue(EMPTY);
  await render(
    {
      ...state,
      routines: {
        ...state.routines,
        routines: [{ ...paused, runningAt: null, lastTurn: "running" }],
      },
    },
    paused.id,
  );
  expect(tree()).toContain("Running once. It stays paused.");
});

it("#1691: an active routine shows Starting only on the button and still announces it", async () => {
  onEngine = true;
  const pending = deferred<unknown>();
  send.mockImplementation((command) =>
    command.type === "runRoutineNow" ? pending.promise : Promise.resolve(EMPTY),
  );
  await render(fixture(true));
  vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions).mockClear();
  await press(labels("Run now")[0]!);
  expect(labels("Starting…")).toHaveLength(1);
  expect(
    view!.root.findAllByType(nativeType("Text")).map((node) => node.props.children),
  ).not.toContain("Starting…");
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledWith("Starting…", {
    queue: true,
  });
  await act(async () => pending.resolve({ status: "refused", error: "Busy." }));
  expect(tree()).toContain("Couldn't start a run: Busy.");
});

it("#1691: confirming a lost start after reconnect refreshes history without saying Queued again", async () => {
  onEngine = true;
  const state = fixture(true);
  send.mockResolvedValue(EMPTY);
  await render(state);
  send.mockResolvedValueOnce({ status: "unknown", error: "Reply lost." });
  await press(labels("Run now")[0]!);
  send.mockResolvedValue({ runs: [{ ...run(NOW), turn: "done" }], nextOffset: null });
  await render({
    ...state,
    connection: { ...state.connection, connectedAt: NOW + 1 },
    routines: {
      ...state.routines,
      listedOn: 4,
      routines: [{ ...active, lastRunAt: NOW, lastStatus: "ok" }],
    },
  });
  send.mockClear();
  send.mockResolvedValueOnce({ status: "started", runId: null, retried: true });
  await press(labels("Run now")[0]!);
  expect(tree()).not.toContain("Queued");
  expect(tree()).toContain("Done");
  expect(send).toHaveBeenLastCalledWith({ type: "readRoutineRuns", id: active.id, offset: 0 });
});

it("F-351: a queue reply arriving after a fast run leaves the confirmed result visible", async () => {
  const state = fixture(true);
  const pending = deferred<unknown>();
  send.mockImplementation((command) =>
    command.type === "runRoutineNow" ? pending.promise : Promise.resolve(EMPTY),
  );
  await render(state);
  await press(labels("Run now")[0]!);
  send.mockResolvedValue({ runs: [run(NOW)], nextOffset: null });
  await render({
    ...state,
    routines: { ...state.routines, routines: [{ ...active, lastRunAt: NOW, lastStatus: "ok" }] },
  });
  await act(async () => pending.resolve({ status: "started", runId: null }));
  expect(tree()).toContain("Succeeded");
  expect(tree()).not.toContain("Queued");
  expect(labels("Run now")).toHaveLength(1);
});

it("F-351: Run now offers another try after a refusal and keeps an unconfirmed start distinct", async () => {
  const state = fixture(true);
  send.mockResolvedValue(EMPTY);
  await render(state);
  for (const [result, note] of [
    [{ status: "refused", error: secret }, `Couldn't start a run: ${REDACTED}`],
    [{ status: "not-sent", reason: "admin" }, "Couldn't start a run: nothing was sent."],
    [{ status: "unknown", error: secret }, `Not confirmed. ${REDACTED}`],
  ] as const) {
    send.mockResolvedValueOnce(result);
    await press(labels("Run now")[0]!);
    expect(tree()).toContain(note);
    expect(tree()).not.toContain(secret);
    expect(tree()).not.toContain("Running…");
  }
  const pending = deferred<unknown>();
  send.mockReturnValueOnce(pending.promise);
  await press(labels("Run now")[0]!);
  await render({ ...state, connection: { ...state.connection, status: "disconnected" } });
  await act(async () => pending.reject(new Error("Reply lost.")));
  expect(tree()).toContain("Not confirmed. Reply lost.");
  expect(labels("Run now")).toHaveLength(0);
});

it("F-351: a read-only, stale or moved routine cannot start and a late answer stays on its own connection", async () => {
  const state = fixture(true);
  send.mockResolvedValue(EMPTY);
  await render(fixture(false));
  expect(labels("Run now")).toHaveLength(0);
  expect(tree()).toContain("Run history");
  await render(state);
  const start = labels("Run now")[0]!.props.onPress;
  send.mockClear();
  for (const patch of [
    { canManage: false },
    { gatewayId: "other" },
    { target: 6 },
    { connectedAt: NOW + 1 },
    { status: "disconnected" as const },
  ]) {
    latest = { ...state, connection: { ...state.connection, ...patch } };
    await act(async () => start({ nativeEvent: {} }));
  }
  for (const patch of [
    { listedOn: 4 },
    { routines: [] },
    { routines: [{ ...active, botId: "other" }] },
  ]) {
    latest = { ...state, routines: { ...state.routines, ...patch } };
    await act(async () => start({ nativeEvent: {} }));
  }
  expect(send).not.toHaveBeenCalled();
  const capped = { ...state.routines, routines: [], omitted: 1, revision: 4 };
  send.mockResolvedValueOnce({ routines: [active], omitted: 0 });
  await render({ ...state, routines: capped });
  latest = { ...state, routines: { ...capped, revision: 5 } };
  await press(labels("Run now")[0]!);
  expect(send.mock.calls.some(([c]) => c.type === "runRoutineNow")).toBe(false);
  await render(state);
  const pending = deferred<unknown>();
  send.mockReturnValueOnce(pending.promise);
  await press(labels("Run now")[0]!);
  await render({ ...state, connection: { ...state.connection, gatewayId: "other" } });
  await act(async () => pending.resolve({ status: "refused", error: "From earlier." }));
  expect(tree()).not.toContain("From earlier.");
  expect(labels("Run now")).toHaveLength(1);
});

it("#3617: someone else's routine is read with why and no Run now, while its pause, Edit routine and Delete stay", async () => {
  const state = fixture(true);
  send.mockResolvedValue(EMPTY);
  const theirs: Routine = { ...active, cantReword: true, whose: { name: "Sam" } };
  await render({ ...state, routines: { ...state.routines, routines: [paused, theirs] } });
  expect(labels("Run now")).toHaveLength(0);
  expect(labels("Edit routine")).toHaveLength(1);
  expect(labels("Delete")).toHaveLength(1);
  expect(switchNode()).toBeDefined();
  expect(tree()).toContain("Only Sam can change what this routine says or run it now.");
});

it("F-252: a read-only bot task list offers Routines at touch size", async () => {
  const onRoutines = vi.fn();
  const state = { ...fixture(), tasksByBot: {} };
  await act(async () => {
    view = create(
      createElement(BotTasks, {
        state,
        bot,
        seen: {},
        now: NOW,
        onBack: vi.fn(),
        onProfile: () => {},
        onOpenTask: vi.fn(),
        onRoutines,
      }),
    );
  });
  const entry = pressable("bot-routines");
  expect(entry.props.accessibilityLabel).toBe("Routines");
  expect(entry.props.style({ pressed: false }).at(-1)).toMatchObject({ minHeight: TOUCH.taskRow });
  await press(entry);
  expect(onRoutines).toHaveBeenCalledOnce();
});

it("F-242: tapping the bot header opens its profile at the largest text size", async () => {
  const onProfile = vi.fn();
  await act(async () => {
    view = create(
      createElement(BotTasks, {
        state: { ...fixture(), tasksByBot: {} },
        bot,
        seen: {},
        now: NOW,
        onBack: vi.fn(),
        onOpenTask: vi.fn(),
        onProfile,
      }),
    );
  });
  const header = pressable("bot-name");
  expect(header.props.accessibilityRole).toBe("button");
  expect(header.props.accessibilityLabel).toBe("Notes");
  expect(header.props.accessibilityHint).toBe("Opens profile");
  expect(header.props.style({ pressed: false }).minHeight).toBe(TOUCH.taskRow);
  // The name wraps, at its spaces only.
  expect(header.findByType(Name).props.numberOfLines).toBeUndefined();
  await press(header);
  expect(onProfile).toHaveBeenCalledOnce();
});

it("F-252: lists only this bot's routines in schedule order and reads each wrapping row once", async () => {
  const state = fixture();
  state.routines.routines.push(parseRoutine(job("Other bot", true, "elsewhere"))!);
  state.routines.routines.push(
    parseRoutine({ ...job("Earlier check"), state: { nextRunAtMs: NOW } })!,
  );
  await render(state, null);
  expect(routineRows().map((node) => node.props.testID)).toEqual([
    "routine-Earlier check",
    "routine-Check notes",
    "routine-Read agenda",
  ]);
  const running = row("routine-Check notes");
  expect(running.type).toBe(nativeType("Button"));
  expect(spoken(running)).toMatch(/^Check notes, Weekdays at 8:00 AM, New York, Next run, /);
  expect(spoken(row("routine-Read agenda"))).toContain("Paused");
  const cell = view!.root.findAll((node) => node.type === nativeType("SwipeActions"))[1]!;
  expect(modifierOf(cell.props, "listRowBackground")).toBe(DARK["bg-bubble"]);
  // Every line wraps whole at the person's text size: none is cut to a line count.
  const lines = running.findAllByType(nativeType("Text"));
  expect(lines.map((node) => node.props.children)).toEqual([
    "Check notes",
    "Weekdays at 8:00 AM, New York",
    expect.stringMatching(/^Next /),
  ]);
  expect(lines.every((node) => modifierOf(node.props, "lineLimit") === undefined)).toBe(true);
  expect(tree()).not.toMatch(/Animated|LayoutAnimation/);
  await press(row("routine-Check notes"));
  expect(onRoutine).toHaveBeenCalledExactlyOnceWith(active.id);
});

it("F-252: scrubs a cut credential in the routine row, spoken label and detail title", async () => {
  const cut = secret.slice(0, -3);
  const prefix = "a".repeat(MAX_NAME_CHARS - 2 - cut.length);
  const state = fixture();
  state.routines.routines = [{ ...active, name: prefix + secret }];
  const bounded = enforceState(state);
  expect(bounded.routines.routines[0]?.name).toBe(prefix + cut);
  send.mockResolvedValue(EMPTY);
  await render(bounded, null);
  expect(spoken(row(`routine-${active.id}`))).toContain(prefix + REDACTED);
  expect(tree()).toContain(prefix + REDACTED);
  expect(tree()).not.toContain(cut);
  await render(bounded);
  expect(tree()).toContain(prefix + REDACTED);
  expect(tree()).not.toContain(cut);
});

it("F-252: shows loading, retries the list's scrubbed error, and names an empty answer", async () => {
  const state = fixture();
  const routines = { ...state.routines, routines: [] };
  await render({ ...state, routines: { ...routines, status: "loading" } }, null);
  expect(tree()).toContain("Loading routines…");
  expect(tree()).not.toContain("No routines yet");
  await render({ ...state, routines: { ...routines, status: "error", error: secret } }, null);
  expect(tree()).toContain(`Couldn't load routines. ${REDACTED}`);
  send.mockResolvedValue(undefined);
  await press(labels("Try again")[0]!);
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: "refreshRoutines" });
  await render({ ...state, routines }, null);
  expect(tree()).toContain("No routines yet");
  expect(tree()).toContain(
    "A routine runs one of your bots on a schedule: a morning summary, a weekly check.",
  );
});

it("F-252: reads the bot's own capped list and says how many of its routines are omitted", async () => {
  const pending = deferred<unknown>();
  send
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ routines: [active], omitted: 2 });
  const state = fixture();
  state.routines = { ...state.routines, routines: [], omitted: 17 };
  await render(state, null);
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: "readBotRoutines", botId: bot.id });
  expect(tree()).toContain("The gateway has 17 more routines than Clawtrate keeps.");
  expect(tree()).not.toContain("No routines yet");
  await act(async () => pending.reject(new Error("Read failed.")));
  expect(tree()).toContain("Couldn't load this bot's routines. Read failed.");
  await press(labels("Try again")[0]!);
  expect(tree()).toContain("The gateway has 2 more routines than Clawtrate keeps.");
  expect(routineRows()).toHaveLength(1);
});

it("F-618: previews the real routine list without reading it and goes Back once", async () => {
  const state = fixture();
  state.routines = { ...state.routines, omitted: 2 };
  send.mockImplementation(async (command) =>
    command.type === "readBotRoutines" ? { routines: [active, paused], omitted: 0 } : EMPTY,
  );
  const onBack = vi.fn();
  await render(state, active.id, { onBack, covered: false });
  const front = swipeHandlers(view!.root)[0]!;
  expect(send).toHaveBeenCalledTimes(2);
  const short = await startSwipe(front);
  expect(tree()).toContain("Read agenda");
  expect(send).toHaveBeenCalledTimes(2);
  await short.release(40);
  expect(onBack).not.toHaveBeenCalled();
  const long = await startSwipe(front);
  await long.release(250);
  expect(onBack).toHaveBeenCalledOnce();

  await render(
    {
      ...state,
      routines: { ...state.routines, revision: state.routines.revision + 1 },
    },
    active.id,
    { onBack, covered: true },
  );
  expect(send).toHaveBeenCalledTimes(2);
  expect(swipeHandlers(view!.root)).toHaveLength(0);
});

it("F-252: shows the scrubbed instruction, schedule and next run, and links only listed run tasks", async () => {
  const failed = run(NOW - 1000, { status: "error", error: secret, sessionKey: KEY });
  const older = run(NOW - 2000, { sessionKey: "agent:main:unlisted" });
  send.mockResolvedValue({ runs: [failed, older], nextOffset: null });
  await render(fixture());
  expect(tree()).toContain("Schedule");
  expect(tree()).toContain("Weekdays at 8:00 AM, New York");
  expect(tree()).toContain("Next run");
  expect(tree()).toContain("Nov 29");
  expect(view!.root.findAllByType(nativeType("LabeledContent")).map(spoken)).toEqual([
    "Schedule, Weekdays at 8:00 AM, New York",
    expect.stringMatching(/^Next run, .*Nov 29/),
  ]);
  expect(tree()).toContain(`Check notes.\\n${REDACTED}`);
  expect(tree()).not.toContain(secret);
  const [listed, unlisted] = routineRows();
  expect(listed!.type).toBe(nativeType("Button"));
  expect(spoken(listed!)).toContain(`Failed: ${REDACTED}`);
  expect(unlisted!.type).toBe(nativeType("VStack"));
  expect(unlisted!.props.onPress).toBeUndefined();
  expect(spoken(unlisted!)).toContain("Succeeded");
  expect(view!.root.findAllByType(nativeType("Toggle"))).toHaveLength(0);
  await press(listed!);
  // Off the engine a run has no turn to open the chat at.
  expect(onTask).toHaveBeenCalledExactlyOnceWith(task, undefined);
  latest = { ...latest, tasksByBot: {} };
  await press(listed!);
  expect(onTask).toHaveBeenCalledTimes(1);
});

it("F-252: folds the routines pane without changing its route, and Back from a run task returns to history", () => {
  const list: RoutinesRoute = {
    name: "routines",
    botId: bot.id,
    target: 5,
    gatewayId: "notes-gateway",
    id: null,
  };
  const detail = { ...list, id: active.id };
  const chat: Route = { name: "task", ...task, from: "routines", routine: detail };
  expect(panesFor(list, false)).toEqual({ list: null, chat: "routines" });
  expect(panesFor(detail, true)).toEqual({ list: "bot", chat: "routines" });
  expect(back(chat)).toBe(detail);
  expect(back(detail)).toEqual(list);
  expect(back(list)).toEqual({ name: "bot", botId: bot.id });
  const state = fixture();
  expect(current(chat, state)).toBe(chat);
  const replacement = { ...state, connection: { ...state.connection, gatewayId: "replacement" } };
  expect(current(detail, replacement)).toEqual(back(list));
  state.connection.target++;
  expect(current(detail, state)).toEqual(back(list));
});

it("F-252: pages history newest first, does not repeat a run, and loads no more at the bound", async () => {
  const newest = run(NOW);
  const old = run(NOW - 60_000);
  send
    .mockResolvedValueOnce({ runs: [newest], nextOffset: 20 })
    .mockRejectedValueOnce(new Error("Older page failed."))
    .mockResolvedValueOnce({ runs: [newest, old], nextOffset: null });
  await render(fixture());
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: "readRoutineRuns",
    id: active.id,
    offset: 0,
  });
  await press(labels("Load older runs")[0]!);
  expect(tree()).toContain("Couldn't load older runs. Older page failed.");
  expect(routineRows()).toHaveLength(1);
  await press(labels("Try again")[0]!);
  expect(send.mock.calls.slice(1)).toEqual(
    Array(2).fill([{ type: "readRoutineRuns", id: active.id, offset: 20 }]),
  );
  expect(routineRows().map((node) => node.props.testID)).toEqual([
    `routine-run-${active.id}:at:${NOW}`,
    `routine-run-${active.id}:at:${NOW - 60_000}`,
  ]);
  expect(labels("Load older runs")).toHaveLength(0);
  const full = withOlderRuns(
    {
      runs: Array.from({ length: MAX_SHOWN_RUNS - 1 }, (_, i) => run(NOW - i)),
      nextOffset: MAX_SHOWN_RUNS - 1,
    },
    { runs: [run(1000), run(999)], nextOffset: MAX_SHOWN_RUNS + 1 },
  );
  expect(full.runs).toHaveLength(MAX_SHOWN_RUNS);
  expect(full.nextOffset).toBeNull();
});

it("F-252: retries a failed first page and scrubs a credential cut at the end of the instruction", async () => {
  const state = fixture();
  state.routines.routines = [
    { ...active, text: `Check notes. ${secret.slice(0, -3)}`, textCut: true },
  ];
  send.mockRejectedValueOnce(new Error(secret)).mockResolvedValueOnce(EMPTY);
  await render(state);
  expect(tree()).toContain(`Couldn't load runs. ${REDACTED}`);
  expect(tree()).toContain(`Check notes. ${REDACTED}`);
  await press(labels("Try again")[0]!);
  expect(send.mock.calls).toEqual(
    Array(2).fill([{ type: "readRoutineRuns", id: active.id, offset: 0 }]),
  );
  expect(tree()).toContain("No runs yet.");
});

it("F-252: a cron update reaches the open detail and a run finish replaces stale history", async () => {
  const pending = deferred<unknown>();
  send
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ runs: [run(NOW)], nextOffset: null });
  const state = fixture();
  await render(state);
  state.routines = {
    ...state.routines,
    routines: applyCronEvent(state.routines.routines, {
      jobId: active.id,
      action: "updated",
      job: job(active.id, false),
    }),
  };
  await render(state);
  expect(tree()).toContain("None while paused");
  expect(send).toHaveBeenCalledTimes(1);
  state.routines = {
    ...state.routines,
    routines: applyCronEvent(state.routines.routines, {
      jobId: active.id,
      action: "finished",
      runAtMs: NOW,
      status: "ok",
    }),
  };
  await render(state);
  expect(send).toHaveBeenCalledTimes(2);
  expect(tree()).toContain("Succeeded");
  await act(async () => pending.resolve(EMPTY));
  expect(tree()).toContain("Succeeded");
});

it("F-252: labels a zone-less cron's next run in your time", async () => {
  const state = fixture();
  state.routines.routines = [
    parseRoutine({ ...job(active.id), schedule: { kind: "cron", expr: "0 8 * * 1-5" } })!,
  ];
  send.mockResolvedValue(EMPTY);
  await render(state);
  expect(tree()).toContain("Your time. The schedule itself runs in the gateway's time zone.");
});

it("F-252: two runs at the repeated local hour include different offsets", async () => {
  const resolved = new Intl.DateTimeFormat().resolvedOptions();
  const zone = vi
    .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
    .mockReturnValue({ ...resolved, timeZone: "America/New_York" });
  try {
    send.mockResolvedValue({
      runs: [run(Date.UTC(2026, 10, 1, 6, 30)), run(Date.UTC(2026, 10, 1, 5, 30))],
      nextOffset: null,
    });
    await render(fixture());
    expect(routineRows().map(spoken)).toEqual([
      expect.stringContaining("1:30 AM GMT-5"),
      expect.stringContaining("1:30 AM GMT-4"),
    ]);
  } finally {
    zone.mockRestore();
  }
});

it("F-252: reconnect waits for the new routine list before reading history", async () => {
  const state = fixture();
  send.mockResolvedValue(EMPTY);
  await render(state);
  const reconnected = { ...state, connection: { ...state.connection, connectedAt: NOW + 1 } };
  await render(reconnected);
  expect(send).toHaveBeenCalledTimes(1);
  await render({ ...reconnected, routines: { ...state.routines, listedOn: 4 } });
  expect(send).toHaveBeenCalledTimes(2);
});

it("F-252: a capped list keeps its last confirmed rows while a cron change refreshes it", async () => {
  const state = fixture();
  state.routines = { ...state.routines, omitted: 2, routines: [] };
  const pending = deferred<unknown>();
  send
    .mockResolvedValueOnce({ routines: [active], omitted: 0 })
    .mockReturnValueOnce(pending.promise);
  await render(state, null);
  await render({ ...state, routines: { ...state.routines, revision: 1 } }, null);
  expect(send).toHaveBeenCalledTimes(2);
  expect(routineRows().map((row) => row.props.testID)).toEqual(["routine-Check notes"]);
  await act(async () => pending.resolve({ routines: [paused], omitted: 0 }));
  expect(routineRows().map((row) => row.props.testID)).toEqual(["routine-Read agenda"]);
});

function removedFromCappedList(state: ClawtrateState): ClawtrateState {
  return {
    ...state,
    routines: {
      ...state.routines,
      revision: state.routines.revision + 1,
      removed: { id: active.id, ranOnce: false, runAt: null },
    },
  };
}

it("F-252: a removed routine stays out of a capped list while refresh is pending or failed", async () => {
  const state = fixture();
  state.routines = { ...state.routines, omitted: 2, routines: [] };
  const pending = deferred<unknown>();
  send
    .mockResolvedValueOnce({ routines: [active, paused], omitted: 0 })
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ routines: [active, paused], omitted: 0 });
  const shown = () => routineRows().map((row) => row.props.testID);
  await render(state, null);
  expect(shown()).toContain("routine-Check notes");

  await render(removedFromCappedList(state), null);
  expect(tree()).toContain("Loading routines…");
  expect.soft(shown(), "pending").toEqual(["routine-Read agenda"]);
  await act(async () => pending.reject(new Error("Read failed.")));
  expect(tree()).toContain("Couldn't load this bot's routines.");
  expect.soft(shown(), "failed").toEqual(["routine-Read agenda"]);

  await press(labels("Try again")[0]!);
  expect(shown()).toContain("routine-Check notes");
});

it("F-252: a removed routine's open detail keeps its schedule and deletion notice through a pending or failed refresh", async () => {
  const state = fixture(true);
  state.routines = { ...state.routines, omitted: 2, routines: [] };
  const pending = deferred<unknown>();
  send
    .mockResolvedValueOnce({ routines: [active], omitted: 0 })
    .mockResolvedValueOnce(EMPTY)
    .mockReturnValueOnce(pending.promise);
  await render(state);
  expect(switchNode()).toBeDefined();

  await render(removedFromCappedList(state));
  expect(send).toHaveBeenLastCalledWith({ type: "readBotRoutines", botId: bot.id });
  expect.soft(tree(), "pending").toContain("This routine was deleted.");
  expect(tree()).toContain("Weekdays at 8:00 AM, New York");
  await act(async () => pending.reject(new Error("Read failed.")));
  expect(tree()).toContain("Couldn't load this bot's routines.");
  expect.soft(tree(), "failed").toContain("This routine was deleted.");
  expect(tree()).toContain("Weekdays at 8:00 AM, New York");
  expect(view!.root.findAllByType(nativeType("Toggle"))).toHaveLength(0);
  expect(send.mock.calls.filter(([command]) => command.type === "readRoutineRuns")).toHaveLength(1);
});

it("F-252: the live running row stays visible while history loads and after a read failure", async () => {
  const pending = deferred<unknown>();
  send.mockReturnValueOnce(pending.promise);
  const state = fixture();
  state.routines.routines = [{ ...active, runningAt: NOW }];
  await render(state);
  expect(tree()).toContain("Loading runs…");
  expect(tree()).toContain("Running…");
  await act(async () => pending.reject(new Error("Read failed.")));
  expect(tree()).toContain("Couldn't load runs. Read failed.");
  expect(tree()).toContain("Running…");
});

it("F-252: a one-shot's confirmed removal keeps its outcome and last confirmed history", async () => {
  const pending = deferred<unknown>();
  send
    .mockResolvedValueOnce({ runs: [run(NOW - 60_000, { status: "skipped" })], nextOffset: 20 })
    .mockReturnValueOnce(pending.promise);
  const state = fixture(true);
  const once = parseRoutine({
    ...job(active.id),
    schedule: { kind: "at", at: new Date(NOW).toISOString() },
    deleteAfterRun: true,
  })!;
  state.routines.routines = [once];
  await render(state);
  expect(tree()).toContain("Skipped");
  await render({
    ...state,
    routines: { ...state.routines, routines: [{ ...once, runningAt: NOW }] },
  });
  expect(tree()).toContain("Loading runs…");
  const removed = {
    ...state.routines,
    routines: [],
    removed: { id: once.id, ranOnce: true, runAt: NOW },
  };
  await render({ ...state, routines: removed });
  expect(tree()).toContain("This routine ran once, and the gateway removed it.");
  expect(tree()).toContain("Its run succeeded");
  expect(tree()).toContain("Skipped");
  expect(labels("Load older runs")).toHaveLength(0);
  expect(view!.root.findAllByType(nativeType("Toggle"))).toHaveLength(0);
  await act(async () => pending.resolve(EMPTY));
  await render({
    ...state,
    routines: { ...removed, removed: { id: "another", ranOnce: false, runAt: null } },
  });
  expect(tree()).toContain("Its run succeeded");
  expect(tree()).toContain("Skipped");
  expect(send).toHaveBeenCalledTimes(2);
});

it("F-252: Active sends a stamped pause, flips immediately, and a refusal puts it back with the gateway's words", async () => {
  const pending = deferred<unknown>();
  send.mockResolvedValueOnce(EMPTY).mockReturnValueOnce(pending.promise);
  const state = fixture(true);
  await render(state);
  expect(switchNode().props).toMatchObject({ label: "Active", isOn: true });
  await act(async () => switchNode().props.onIsOnChange(false));
  expect(switchNode().props.isOn).toBe(false);
  expect(modifierOf(switchNode().props, "disabled")).toBe(true);
  expect(send).toHaveBeenLastCalledWith({
    type: "setRoutineEnabled",
    id: active.id,
    enabled: false,
    listedOn: 3,
    stamp: { gatewayId: "notes-gateway", target: 5 },
  });
  await act(async () =>
    pending.resolve({ status: "refused", error: `The scheduler refused ${secret}.` }),
  );
  expect(switchNode().props.isOn).toBe(true);
  expect(tree()).toContain(`Couldn't pause: The scheduler refused ${REDACTED}.`);
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledWith(
    `Couldn't pause: The scheduler refused ${REDACTED}.`,
    { queue: true },
  );
  expect(send).toHaveBeenCalledTimes(2);
});

it("F-252: a switch's answer from before a reconnect is neither shown nor read out", async () => {
  const pending = deferred<unknown>();
  send.mockResolvedValueOnce(EMPTY).mockReturnValueOnce(pending.promise);
  const state = fixture(true);
  await render(state);
  await act(async () => switchNode().props.onIsOnChange(false));
  expect(switchNode().props.isOn).toBe(false);
  send.mockResolvedValue(EMPTY);
  await render({
    ...state,
    connection: { ...state.connection, connectedAt: NOW + 1 },
    routines: { ...state.routines, listedOn: 4 },
  });
  // The fresh value shows, but the unanswered pause still holds the switch.
  expect(switchNode().props.isOn).toBe(true);
  expect(modifierOf(switchNode().props, "disabled")).toBe(true);
  vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions).mockClear();
  await act(async () => pending.resolve({ status: "refused", error: "The scheduler refused." }));
  expect(switchNode().props.isOn).toBe(true);
  expect(modifierOf(switchNode().props, "disabled")).toBe(false);
  expect(tree()).not.toContain("Couldn't pause");
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).not.toHaveBeenCalled();
});

it("F-252: a switch's refusal that lands while a run's chat covers the page is read out on return", async () => {
  const pending = deferred<unknown>();
  send.mockResolvedValueOnce(EMPTY).mockReturnValueOnce(pending.promise);
  const state = fixture(true);
  const onBack = vi.fn();
  await render(state, active.id, { onBack, covered: false });
  await act(async () => switchNode().props.onIsOnChange(false));
  await render(state, active.id, { onBack, covered: true });
  vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions).mockClear();
  await act(async () => pending.resolve({ status: "refused", error: "The scheduler refused." }));
  expect(tree()).toContain("Couldn't pause: The scheduler refused.");
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).not.toHaveBeenCalled();
  await render(state, active.id, { onBack, covered: false });
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledWith(
    "Couldn't pause: The scheduler refused.",
    { queue: true },
  );
});

it("F-351: a start still waiting on the connection before a reconnect doesn't hold Run now", async () => {
  const state = fixture(true);
  const first = deferred<unknown>();
  send.mockImplementation((command) =>
    command.type === "runRoutineNow" ? new Promise(() => {}) : Promise.resolve(EMPTY),
  );
  send.mockImplementationOnce(() => Promise.resolve(EMPTY));
  send.mockImplementationOnce(() => first.promise);
  await render(state);
  await act(async () => labels("Run now")[0]!.props.onPress({ nativeEvent: {} }));
  await render({
    ...state,
    connection: { ...state.connection, connectedAt: NOW + 1 },
    routines: { ...state.routines, listedOn: 4 },
  });
  await act(async () => labels("Run now")[0]!.props.onPress({ nativeEvent: {} }));
  expect(send.mock.calls.filter(([c]) => c.type === "runRoutineNow")).toHaveLength(2);
  // The first start's late answer leaves the second one's Starting… alone.
  await act(async () => first.resolve({ status: "already-running" }));
  expect(labels("Starting…")).toHaveLength(1);
});

it("F-252: Active resumes through core and reads again after an unconfirmed answer", async () => {
  const state = fixture(true);
  send
    .mockResolvedValueOnce(EMPTY)
    .mockResolvedValueOnce({ status: "unknown", error: "The gateway didn't answer in time." })
    .mockResolvedValueOnce(undefined);
  await render(state, paused.id);
  await act(async () => switchNode().props.onIsOnChange(true));
  expect(send.mock.calls.slice(1)).toEqual([
    [
      {
        type: "setRoutineEnabled",
        id: paused.id,
        enabled: true,
        listedOn: 3,
        stamp: { gatewayId: "notes-gateway", target: 5 },
      },
    ],
    [{ type: "refreshRoutines" }],
  ]);
  expect(tree()).toContain("Not confirmed. The gateway didn't answer in time.");
  expect(switchNode().props.isOn).toBe(false);
});

it("F-252: a stale switch sends nothing after the grant, gateway, target or list changes", async () => {
  send.mockResolvedValue(EMPTY);
  const state = fixture(true);
  await render(state);
  const flip = switchNode().props.onIsOnChange;
  for (const patch of [
    { canManage: false },
    { gatewayId: "other" },
    { target: 6 },
    { connectedAt: NOW + 1 },
  ]) {
    latest = { ...state, connection: { ...state.connection, ...patch } };
    await act(async () => flip(false));
  }
  latest = { ...state, routines: { ...state.routines, listedOn: 4 } };
  await act(async () => flip(false));
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: "readRoutineRuns",
    id: active.id,
    offset: 0,
  });
  await render({ ...state, connection: { ...state.connection, gatewayId: null } });
  expect(view!.root.findAllByType(nativeType("Toggle"))).toHaveLength(0);
});

it("F-252: Active rejects a moved routine and an outdated capped bot read", async () => {
  const state = fixture(true);
  send
    .mockResolvedValue(EMPTY)
    .mockResolvedValueOnce(EMPTY)
    .mockResolvedValueOnce({ routines: [active], omitted: 0 });
  await render(state);
  latest = {
    ...state,
    routines: { ...state.routines, routines: [{ ...active, botId: "elsewhere" }] },
  };
  await act(async () => switchNode().props.onIsOnChange(false));
  expect(send).toHaveBeenCalledTimes(1);
  expect(switchNode().props.isOn).toBe(true);

  const capped = { ...state.routines, routines: [], omitted: 1, revision: 4 };
  await render({ ...state, routines: capped });
  expect(send).toHaveBeenNthCalledWith(2, { type: "readBotRoutines", botId: bot.id });
  latest = { ...state, routines: { ...capped, revision: 5 } };
  await act(async () => switchNode().props.onIsOnChange(false));
  expect(send).toHaveBeenCalledTimes(3);
  expect(switchNode().props.isOn).toBe(true);

  send
    .mockResolvedValueOnce({ routines: [active], omitted: 0 })
    .mockResolvedValueOnce(EMPTY)
    .mockResolvedValueOnce({ status: "refused", error: "No." });
  await render(latest);
  await act(async () => switchNode().props.onIsOnChange(false));
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "setRoutineEnabled", id: active.id }),
  );
});

it("F-252: a long routine name wraps whole at its own size, while the Routines title fits one line", async () => {
  const name =
    "Every weekday at 9, read the support inbox and draft replies for anything marked urgent";
  expect(name.length).toBeLessThanOrEqual(MAX_NAME_CHARS);
  const state = fixture();
  state.routines.routines = [{ ...active, name }];
  send.mockResolvedValue(EMPTY);
  const title = () =>
    view!.root.find(
      (node) =>
        (node.type === nativeType("Text") || node.type === nativeType("View")) &&
        node.props.testID === "routines-title",
    );
  const size = (node: ReactTestInstance) =>
    [node.props.style].flat(2).reduce((at, style) => style?.fontSize ?? at, undefined);

  await render(state);
  // The name is one header that wraps at its spaces, each word at the name's own size.
  expect(title().props).toMatchObject({ accessibilityRole: "header", accessibilityLabel: name });
  const words = title().findAllByType(nativeType("Text"));
  expect(words.map((word) => word.props.children).join(" ")).toBe(name);
  for (const word of words) {
    expect(word.props.adjustsFontSizeToFit).toBeUndefined();
    expect(size(word)).toBe(TOUCH.bodyText);
  }

  await render(state, null);
  expect(title().props.children).toBe("Routines");
  expect(title().props.numberOfLines).toBe(1);
  expect(title().props.adjustsFontSizeToFit).toBe(true);
});

it("#9018: away from its computer, Routines doesn't say it is loading them", async () => {
  const state = fixture();
  await render(
    {
      ...state,
      connection: { ...state.connection, status: "reconnecting", connectedAt: null },
      routines: initialRoutinesState,
    },
    null,
  );
  expect(tree()).toContain("Routines show here once this iPhone connects.");
  expect(tree()).not.toContain("Loading routines");
});

it("on the engine, Routines and a routine's run history say in one quiet line they aren't available yet", async () => {
  onEngine = true;
  send.mockRejectedValue(new NotAvailable());
  const never = { ...fixture(), routines: initialRoutinesState };
  await render(never, null);
  expect(send).toHaveBeenCalledWith({ type: "refreshRoutines" });
  expect(tree()).toContain("Routines aren't available yet.");
  expect(tree()).not.toContain("Loading routines");
  expect(tree()).not.toContain("Try again");
  // A read refused the same way, where the page would offer to try again.
  await act(async () => view?.unmount());
  view = undefined;
  await render(fixture(), active.id);
  expect(tree()).toContain("Run history isn't available yet.");
  expect(tree()).not.toContain("Couldn't load runs.");
  expect(tree()).not.toContain("Try again");
});

it("on the engine, a run that sent its message says it started, in no tone of its own", async () => {
  onEngine = true;
  send.mockResolvedValue({ runs: [run(NOW)], nextOffset: null });
  await render(fixture(), active.id);
  expect(tree()).toContain("Started");
  expect(tree()).not.toContain("Succeeded");
});

it("#5956: on the engine, a run opens its chat at that run, by the turn it started", async () => {
  onEngine = true;
  const older = { ...run(NOW - 60_000), sessionKey: KEY, turn: "done" as const, turnId: "turn-1" };
  send.mockResolvedValue({
    runs: [{ ...run(NOW), sessionKey: KEY, turn: "done" }, older],
    nextOffset: null,
  });
  await render(fixture(), active.id);
  await press(routineRows()[1]!);
  expect(onTask).toHaveBeenCalledExactlyOnceWith(task, "turn-1");
});

it("#5956: on the engine, a run waiting for an answer says Waiting for you, not Running", async () => {
  onEngine = true;
  const waiting = { ...run(NOW), sessionKey: KEY, turn: "running" as const, waiting: true };
  send.mockResolvedValue({ runs: [waiting], nextOffset: null });
  await render(fixture(), active.id);
  expect(spoken(routineRows()[0]!)).toContain("Waiting for you");
  expect(tree()).not.toContain("Running");
});

const runReads = () =>
  send.mock.calls.filter(([command]) => command.type === "readRoutineRuns").length;
/** The fixture with the run's task at `status`. */
const withTask = (status: "queued" | "running" | "done") => {
  const state = fixture();
  state.tasksByBot = { [bot.id]: [{ ...task, status }] } as ClawtrateState["tasksByBot"];
  return state;
};
const runIn = (turn: "running" | "done") => ({
  runs: [{ ...run(NOW), sessionKey: KEY, turn }],
  nextOffset: null,
});

it("#8448: open run history shows when the run starts and stops waiting for you", async () => {
  onEngine = true;
  const state = fixture();
  const running = { ...active, lastRunAt: NOW, lastTurn: "running" as const };
  for (const waiting of [false, true, false]) {
    const routine = waiting ? { ...running, waitingSessionKey: KEY } : running;
    send.mockResolvedValueOnce({
      runs: [{ ...runIn("running").runs[0], waiting }],
      nextOffset: null,
    });
    await render({ ...state, routines: { ...state.routines, routines: [routine] } });
    expect(spoken(routineRows()[0]!)).toContain(waiting ? "Waiting for you" : "Running");
  }
});

it("#8448: a wait and its answer refresh only the first page and keep older runs visible", async () => {
  onEngine = true;
  const state = fixture();
  const running = { ...active, lastRunAt: NOW, lastTurn: "running" as const };
  const show = (routine: Routine) =>
    render({ ...state, routines: { ...state.routines, routines: [routine] } });
  const first = { ...runIn("running"), nextOffset: 1 };
  send
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ runs: [run(NOW - 60_000)], nextOffset: null });
  await show(running);
  await press(labels("Load older runs")[0]!);
  const older = spoken(routineRows()[1]!);
  for (const waiting of [true, false]) {
    const again = deferred<unknown>();
    send.mockReturnValueOnce(again.promise);
    await show(waiting ? { ...running, waitingSessionKey: KEY } : running);
    expect(routineRows()).toHaveLength(2);
    await act(async () => again.resolve({ ...first, runs: [{ ...first.runs[0], waiting }] }));
    expect(spoken(routineRows()[0]!)).toContain(waiting ? "Waiting for you" : "Running");
    expect(spoken(routineRows()[1]!)).toBe(older);
    expect(labels("Load older runs")).toHaveLength(0);
  }
  expect(
    send.mock.calls.map(([command]) => command.type === "readRoutineRuns" && command.offset),
  ).toEqual([0, 1, 0, 0]);
});

/** The runs as `runIn("running")`, until a loop's sixth read, which never answers: counted, not timed out. */
const stillRunning = () =>
  runReads() > 5 ? new Promise<never>(() => {}) : Promise.resolve(runIn("running"));

it("on the engine, a run's row reads again once its task has finished, showing its last history meanwhile", async () => {
  onEngine = true;
  const again = deferred<unknown>();
  send.mockResolvedValueOnce(runIn("running")).mockReturnValueOnce(again.promise);
  await render(withTask("running"));
  await render(withTask("running"));
  expect(runReads()).toBe(1);
  expect(tree()).toContain("Running");
  // The run's turn ends: no new run, the routine reads as before, its task is done.
  await render(withTask("done"));
  expect(runReads()).toBe(2);
  expect(tree()).toContain("Running");
  expect(tree()).not.toContain("Loading runs");
  await act(async () => again.resolve(runIn("done")));
  expect(tree()).toContain("Done");
  expect(tree()).not.toContain("Running");
  await render(withTask("done"));
  expect(runReads()).toBe(2);
});

it("on the engine, older runs loaded stay below the first page read again once a run's task has finished", async () => {
  onEngine = true;
  const old = run(NOW - 60_000);
  send
    .mockResolvedValueOnce({ ...runIn("running"), nextOffset: 1 })
    .mockResolvedValueOnce({ runs: [old], nextOffset: null })
    .mockResolvedValueOnce({ ...runIn("done"), nextOffset: 1 });
  await render(withTask("running"));
  await press(labels("Load older runs")[0]!);
  const shown = [
    `routine-run-${active.id}:at:${NOW}`,
    `routine-run-${active.id}:at:${NOW - 60_000}`,
  ];
  expect(routineRows().map((node) => node.props.testID)).toEqual(shown);
  await render(withTask("done"));
  await act(async () => {});
  expect(runReads()).toBe(3);
  expect(tree()).toContain("Done");
  expect(routineRows().map((node) => node.props.testID)).toEqual(shown);
  expect(labels("Load older runs")).toHaveLength(0);
});

it("on the engine, a queued task under a running run reads nothing again", async () => {
  onEngine = true;
  send.mockImplementation(stillRunning);
  await render(withTask("queued"));
  await render(withTask("queued"));
  expect(runReads()).toBe(1);
});

it("on the engine, a run still running after its read again is read no more", async () => {
  onEngine = true;
  send.mockImplementation(stillRunning);
  await render(withTask("done"));
  for (let each = 0; each < 3; each += 1) await render(withTask("done"));
  expect(runReads()).toBe(2);
  expect(tree()).toContain("Running");
});

it("on a gateway, a run's task that has finished reads nothing again", async () => {
  send.mockResolvedValue(runIn("running"));
  await render(withTask("done"));
  await render(withTask("done"));
  expect(runReads()).toBe(1);
});

it("on a gateway, a failed read of the runs keeps its words and Try again", async () => {
  send.mockRejectedValue(new Error("Read failed."));
  await render(fixture(), active.id);
  expect(tree()).toContain("Couldn't load runs. Read failed.");
  expect(labels("Try again")).not.toHaveLength(0);
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledWith(
    "Couldn't load runs. Read failed.",
    { queue: true },
  );
});

it("#3369: All bots names each owner, sorts by next run and lets a row pause its routine", async () => {
  const state = fixture(true);
  const other = { ...bot, id: "garden", name: "Fern" };
  state.bots.push(other);
  const soon = {
    ...active,
    botId: other.id,
    id: "water",
    name: "Water plants",
    nextRunAt: NOW + 1000,
  };
  state.routines.routines.push(soon);
  await render(state, null, undefined, null);
  expect(routineRows().map(spoken)).toEqual([
    expect.stringMatching(/^Fern, Water plants,/),
    expect.stringMatching(/^Notes, Check notes,/),
    expect.stringMatching(/^Notes, Read agenda, Paused,/),
  ]);
  await press(row("routine-water"));
  expect(onRoutine).toHaveBeenCalledWith("water");
  send.mockResolvedValue({ status: "saved" });
  await act(async () =>
    view!.root.findByProps({ testID: "routine-active-water" }).props.onIsOnChange(false),
  );
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ type: "setRoutineEnabled", id: "water", enabled: false }),
  );
});

it("#8929: with several computers, All bots says whose routines it lists", async () => {
  const shows = (text: string) =>
    view!.root.findAll(({ props }) => props.children === text).length > 0;
  await render(fixture(true), null, undefined, null);
  expect(shows("All bots")).toBe(true);
  const machine = (computer: string) => ({
    ...{ engineSession: { named: true, computer }, redact: (text: string) => text },
    client: { state: { connection: {} }, store: { get: () => latest } },
  });
  const here = machine("Garden Mac");
  onTestFinished(() => void (paired = {}));
  paired = { ...here, machines: { get: () => [here, machine("Forge")] } };
  await render(fixture(true), null, undefined, null);
  expect(shows("All bots · Garden Mac")).toBe(true);
  // One bot is on one computer, which its own page names.
  await render(fixture(true), null);
  expect(shows("Notes")).toBe(true);
});

it("#3369: a scoped All bots list keeps the engine rows and explains omissions without reading one bot", async () => {
  const state = fixture();
  state.routines.omitted = 2;
  await render(state, null, undefined, null);
  expect(routineRows()).toHaveLength(2);
  expect(tree()).toContain(
    "2 more routines than Clawtrate keeps. Choose a bot to see all of its routines.",
  );
  expect(send).not.toHaveBeenCalled();
});

/** Noon UTC, a one-time routine due at 9:00 that day, and its bot Otto, whose folder is missing. */
function folderGone(missing = true) {
  const state = fixture();
  const due = Date.UTC(2026, 10, 29, 9);
  const schedule = {
    kind: "at" as const,
    at: new Date(due).toISOString(),
    expr: null,
    tz: "UTC",
    everyMs: null,
    name: null,
  };
  const once: Routine = { ...active, schedule, nextRunAt: due };
  state.bots = [{ ...bot, name: "Otto", ...(missing && { missingFolder: "/Volumes/Work/otto" }) }];
  state.tasksByBot = { [bot.id]: [{ ...task, isMain: true }] } as ClawtrateState["tasksByBot"];
  state.routines.routines = [once];
  return { state, once };
}
const WAITS = "Was due today at 9:00 AM. It runs once Otto's folder is back.";
/** What the screen says, with plain spaces where the time has a narrow one. */
const said = () => tree().replaceAll("\u202f", " ");

it("#5038: a one-time routine due while its bot's folder is missing says since when it waits, on its row and its page, and opens the bot's chat", async () => {
  const { state, once } = folderGone();
  send.mockResolvedValue(EMPTY);
  await render(state, null, undefined, null);
  expect(said()).toContain(WAITS);
  expect(said()).not.toContain("Next today");
  expect(spoken(row(`routine-${once.id}`))).toMatch(
    /^Otto, Check notes, .+, Was due today at 9:00\sAM\. It runs once Otto's folder is back\.$/u,
  );
  const [open] = labels("Open chat");
  expect(modifierOf(open!.props, "accessibilityLabel")).toBe("Open chat, Otto");
  await press(open!);
  expect(onTask).toHaveBeenLastCalledWith({ botId: bot.id, key: KEY });

  await render(state, once.id);
  expect(said()).toContain(WAITS);
  expect(said()).not.toContain("Next run");
  expect(said()).toContain("No runs yet.");
  expect(labels("Open chat")).toHaveLength(1);
  onTask.mockReset();
  await press(labels("Open chat")[0]!);
  expect(onTask).toHaveBeenCalledWith({ botId: bot.id, key: KEY });

  // One due days ago says its date.
  state.routines.routines = [{ ...once, nextRunAt: Date.UTC(2026, 10, 3, 9) }];
  await render(state, null);
  expect(said()).toContain("Was due Nov 3 at 9:00 AM.");
});

it("#5038: the line is gone once the routine ran, its time was moved, or it was paused or deleted", async () => {
  const { state, once } = folderGone();
  send.mockResolvedValue(EMPTY);
  const ran = { enabled: false, nextRunAt: null, lastRunAt: NOW, lastStatus: "ok" as const };
  const moved = { nextRunAt: Date.UTC(2026, 10, 30, 9) };
  for (const change of [ran, moved, { enabled: false }]) {
    const shown = {
      ...state,
      routines: { ...state.routines, routines: [{ ...once, ...change }] },
    };
    for (const id of [null, once.id]) {
      await render(shown, id);
      expect(said()).toContain("Check notes");
      expect(said()).not.toMatch(/Was due|Open chat/u);
    }
  }
  await render(state, once.id);
  expect(said()).toContain(WAITS);
  await render({
    ...state,
    routines: {
      ...state.routines,
      routines: [],
      removed: { id: once.id, ranOnce: false, runAt: null },
    },
  });
  expect(said()).toContain("This routine was deleted.");
  expect(said()).not.toMatch(/Was due|Open chat/u);
});

it("#5038: a repeating routine, and one whose bot has its folder, are as they were", async () => {
  send.mockResolvedValue(EMPTY);
  for (const id of [null, active.id]) {
    const [missing, present] = [true, false].map((each) => {
      const { state } = folderGone(each);
      state.routines.routines = [active];
      return state;
    });
    await render(present!, id);
    const before = tree();
    await render(missing!, id);
    expect(tree()).toBe(before);
    const { state } = folderGone(false);
    await render(state, id);
    expect(said()).not.toMatch(/Was due|Open chat/u);
  }
  await render(folderGone(false).state, active.id);
  expect(said()).toContain("Next run");
});

/** The page on a pushed screen: what it sets in the system's navigation bar. */
function inNavBar(page: ReturnType<typeof createElement>) {
  const setOptions = vi.fn<(options: NativeStackNavigationOptions) => void>();
  const element = createElement(
    ThemeContext.Provider,
    { value: themeFor("light") },
    createElement(NavBarScreen.Provider, { value: { setOptions, holdBack: vi.fn() } }, page),
  );
  const bar = () => setOptions.mock.lastCall![0];
  type Action = {
    label: string;
    icon: { name: string };
    disabled?: boolean;
    destructive?: boolean;
    onPress: () => void;
  };
  const items = () =>
    (bar().unstable_headerRightItems?.({}) ?? []) as (Action & {
      type: string;
      menu?: { items: Action[] };
    })[];
  return { element, bar, items };
}

it("#3418: in the system's navigation bar a bot's tasks are titled Tasks, with New task and Routines as its buttons", async () => {
  const onNewTask = vi.fn();
  const onRoutines = vi.fn();
  const onBack = vi.fn();
  const { element, bar, items } = inNavBar(
    createElement(BotTasks, {
      state: { ...fixture(), tasksByBot: {} },
      bot,
      seen: {},
      now: NOW,
      onBack,
      onProfile: () => {},
      onOpenTask: vi.fn(),
      onNewTask,
      onRoutines,
    }),
  );
  await act(async () => {
    view = create(element);
  });
  expect(bar()).toMatchObject({ title: "Tasks", headerLargeTitleEnabled: true });
  expect(items().map(({ label, icon }) => [label, icon.name])).toEqual([
    ["New task", "square.and.pencil"],
    ["Routines", "clock"],
  ]);
  // The page's own Back and buttons give way to the bar's.
  expect(view!.root.findAll((node) => node.type === nativeType("BackButton"))).toEqual([]);
  expect(
    view!.root.findAll((node) =>
      ["new-task-button", "bot-routines"].includes(node.props.testID as string),
    ),
  ).toEqual([]);
  await act(async () => items().forEach((item) => item.onPress()));
  expect(onNewTask).toHaveBeenCalledOnce();
  expect(onRoutines).toHaveBeenCalledOnce();
  expect(onBack).not.toHaveBeenCalled();
});

it("#3418: in the system's navigation bar Routines has a large title and New routine, and a routine is titled with its name, with Run now and a menu of Edit and Delete", async () => {
  const state = fixture(true);
  latest = state;
  send.mockResolvedValue(EMPTY);
  const page = (id: string | null) =>
    inNavBar(
      createElement(Routines, { state, bot, id, now: NOW, onRoutine, onTask, onBack: vi.fn() }),
    );
  const list = page(null);
  await act(async () => {
    view = create(list.element);
  });
  expect(list.bar()).toMatchObject({ title: "Routines", headerLargeTitleEnabled: true });
  expect(list.items().map(({ label, icon }) => [label, icon.name])).toEqual([
    ["New routine", "plus"],
  ]);
  expect(view!.root.findAll((node) => node.props.testID === "new-routine")).toEqual([]);
  expect(view!.root.findAll((node) => node.type === nativeType("BackButton"))).toEqual([]);
  expect(view!.root.findAll((node) => node.props.testID === "routines-title")).toEqual([]);
  // The bot the routines belong to stays as the page's first line.
  expect(tree()).toContain("Notes");

  const detail = page(active.id);
  await act(async () => view!.update(detail.element));
  expect(detail.bar()).toMatchObject({ title: "Check notes", headerLargeTitleEnabled: false });
  expect(detail.items().map(({ type, label, icon }) => [type, label, icon.name])).toEqual([
    ["button", "Run now", "play"],
    ["menu", "More", "ellipsis.circle"],
  ]);
  const menu = detail.items()[1]!.menu!.items;
  expect(menu.map(({ label, icon, destructive }) => [label, icon.name, destructive])).toEqual([
    ["Edit", "pencil", false],
    ["Delete", "trash", true],
  ]);
  // The page's own Run now and menu give way to the bar's.
  expect(view!.root.findAllByProps({ testID: "routine-run-now" })).toHaveLength(0);
  expect(view!.root.findAllByProps({ testID: "routine-more" })).toHaveLength(0);
  const pending = deferred<unknown>();
  send.mockImplementation((command) =>
    command.type === "runRoutineNow" ? pending.promise : Promise.resolve(EMPTY),
  );
  await act(async () => detail.items()[0]!.onPress());
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "runRoutineNow" }));
  expect(detail.items()[0]).toMatchObject({ label: "Starting…", disabled: true });
  await act(async () => detail.items()[1]!.menu!.items[0]!.onPress());
  expect(tree()).toContain("routine-editor");
});

const cellOf = (id: string) =>
  view!.root
    .findAll((node) => node.type === nativeType("SwipeActions"))
    .find((cell) => cell.findAll((node) => node.props.testID === `routine-${id}`).length > 0)!;
const buttonsIn = (nodes: ReactTestInstance[]) =>
  nodes.flatMap((node) => node.findAllByType(nativeType("Button")));
const swipe = (cell: ReactTestInstance, edge: "leading" | "trailing") =>
  buttonsIn(
    cell.findAll(
      (node) => node.type === nativeType("SwipeActions.Actions") && node.props.edge === edge,
    ),
  );
const menu = (cell: ReactTestInstance) =>
  buttonsIn(cell.findAllByType(nativeType("ContextMenu.Items")));
const words = (buttons: ReactTestInstance[]) => buttons.map((button) => button.props.label);

it("#3396: an All bots row pauses and resumes from its swipe and context menu, as its switch does, and offers Delete", async () => {
  const state = fixture(true);
  await render(state, null, undefined, null);
  const cell = () => cellOf(active.id);
  expect(words(swipe(cell(), "leading"))).toEqual(["Pause"]);
  expect(words(swipe(cell(), "trailing"))).toEqual(["Delete"]);
  expect(swipe(cell(), "trailing")[0]!.props.role).toBe("destructive");
  expect(words(menu(cell()))).toEqual(["Pause", "Delete"]);
  expect(words(swipe(cellOf(paused.id), "leading"))).toEqual(["Resume"]);
  const pending = deferred<unknown>();
  send.mockReturnValueOnce(pending.promise);
  await press(swipe(cell(), "leading")[0]!);
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "setRoutineEnabled", id: active.id, enabled: false }),
  );
  // The swipe, the menu and the switch show the one asked state, and wait for its answer.
  expect(words(swipe(cell(), "leading"))).toEqual(["Resume"]);
  expect(modifierOf(menu(cell())[0]!.props, "disabled")).toBe(true);
  expect(view!.root.findByProps({ testID: `routine-active-${active.id}` }).props.isOn).toBe(false);
  await act(async () => pending.resolve({ status: "saved" }));
  await press(menu(cell())[1]!);
  expect(tree()).toContain("routine-delete-sheet");
});

it("#3396: a bot's own list offers only Delete, to an admin, and a read-only list offers no row actions", async () => {
  await render(fixture(true), null);
  expect(words(swipe(cellOf(active.id), "leading"))).toEqual([]);
  expect(words(swipe(cellOf(active.id), "trailing"))).toEqual(["Delete"]);
  expect(words(menu(cellOf(active.id)))).toEqual(["Delete"]);
  await act(async () => view!.unmount());
  view = undefined;
  await render(fixture(false), null, undefined, null);
  expect(view!.root.findAllByType(nativeType("SwipeActions.Actions"))).toHaveLength(0);
  expect(buttonsIn(view!.root.findAllByType(nativeType("ContextMenu.Items")))).toHaveLength(0);
  expect(view!.root.findAllByType(nativeType("Toggle"))).toHaveLength(0);
});

it("#3540: a routine's page tints Run now and the More button, and leaves the menu of Edit and Delete in the system's colours", async () => {
  send.mockResolvedValue(EMPTY);
  await render(fixture(true));
  const more = view!.root.findByProps({ testID: "routine-more" });
  const row = more.parent!;
  expect(row.type).toBe(nativeType("HStack"));
  expect(modifierOf(row.props, "tint")).toBeUndefined();
  expect(modifierOf(more.props, "tint")).toBeUndefined();
  expect(modifierOf(more.props, "accessibilityLabel")).toBe("More");
  expect(more.findByType(nativeType("Image")).props.color).toBe(DARK.accent);
  const runNow = view!.root.find(
    (node) => node.type === nativeType("Button") && node.props.testID === "routine-run-now",
  );
  expect(modifierOf(runNow.props, "tint")).toBe(DARK.accent);
  expect(modifierOf(view!.root.findByProps({ testID: "routine-active" }).props, "tint")).toBe(
    DARK.accent,
  );
});

it("#3540: the routine list leaves its long-press menu in the system's colours and tints its switches", async () => {
  await render(fixture(true), null, undefined, null);
  expect(modifierOf(view!.root.findByType(nativeType("List")).props, "tint")).toBeUndefined();
  const cell = cellOf(active.id);
  expect(menu(cell).map((button) => modifierOf(button.props, "tint"))).toEqual([
    undefined,
    undefined,
  ]);
  const toggle = view!.root.findByProps({ testID: `routine-active-${active.id}` });
  expect(modifierOf(toggle.props, "tint")).toBe(DARK.accent);
  expect(modifierOf(swipe(cell, "leading")[0]!.props, "tint")).toBe(DARK.accent);
});

it("#3396: a routine's page puts Run now and a menu of Edit and Delete in its header, or in the folded Duo's vertical bar", async () => {
  send.mockResolvedValue(EMPTY);
  await render(fixture(true));
  const more = view!.root.find(
    (node) => node.type === nativeType("Menu") && node.props.testID === "routine-more",
  );
  expect(words(more.findAllByType(nativeType("Button")))).toEqual(["Edit", "Delete"]);
  expect(view!.root.findByProps({ testID: "routine-delete" }).props.role).toBe("destructive");
  await press(view!.root.findByProps({ testID: "routine-edit" }));
  expect(tree()).toContain("routine-editor");
  await act(async () => view!.unmount());

  let items: { id: string; title: string; enabled: boolean }[] = [];
  const shape: WindowShape = {
    width: 466,
    height: 900,
    hasHinge: true,
    sizeClass: "compact",
    verticalBarEdge: "left",
    nativeBar: true,
    safeArea: { top: 0, bottom: 0, left: 0, right: 0 },
    regions: [],
  };
  latest = fixture(true);
  await act(async () => {
    view = create(
      createElement(
        VerticalBarHost.Provider,
        {
          value: {
            shape,
            BarView: (props: BarProps) => {
              items = props.items;
              return null;
            },
          },
        },
        createElement(
          ThemeContext.Provider,
          { value: themeFor("dark") },
          createElement(Routines, {
            state: latest,
            bot,
            id: active.id,
            now: NOW,
            onRoutine,
            onTask,
            onBack: vi.fn(),
          }),
        ),
      ),
    );
  });
  expect(items.map(({ id, title }) => [id, title])).toEqual([
    ["back", "Back to routines"],
    ["routine-run-now", "Run now"],
    ["routine-edit", "Edit"],
    ["routine-delete", "Delete"],
  ]);
  expect(view!.root.findAllByProps({ testID: "routine-more" })).toHaveLength(0);
  expect(labels("Run now")).toHaveLength(0);
});

it("#5276: a routine's failed run on its page offers Run now, or Run once now while paused, until the routine has run since; a skipped run doesn't count", async () => {
  onEngine = true;
  const state = fixture(true);
  send.mockImplementation(async (command) =>
    command.type === "readRoutineRuns"
      ? { runs: [run(NOW, { status: "error", error: "It broke." })], nextOffset: null }
      : { status: "started", runId: null },
  );
  const showing = (routine: Partial<Routine>) =>
    render({
      ...state,
      routines: { ...state.routines, routines: [paused, { ...active, ...routine }] },
    });
  const again = () =>
    view!.root
      .findAll(
        (node) =>
          node.type === nativeType("Button") &&
          node.props.testID === `routine-run-again-${active.id}:at:${NOW}`,
      )
      .map((node) => node.props.label);
  await showing({ lastRunAt: NOW, lastStatus: "error" });
  expect(again()).toEqual(["Run now"]);
  await showing({ lastRunAt: NOW + 1, lastStatus: "ok" });
  expect(again()).toEqual([]);
  await showing({ lastRunAt: NOW + 1, lastStatus: "skipped" });
  expect(again()).toEqual(["Run now"]);
  await showing({ lastRunAt: NOW, lastStatus: "error", enabled: false });
  expect(again()).toEqual(["Run once now"]);

  await showing({ lastRunAt: NOW, lastStatus: "error" });
  send.mockClear();
  await press(
    view!.root.find((node) => node.props.testID === `routine-run-again-${active.id}:at:${NOW}`),
  );
  expect(send.mock.calls).toEqual([
    [
      {
        type: "runRoutineNow",
        id: active.id,
        listedOn: 3,
        stamp: { gatewayId: "notes-gateway", target: 5 },
      },
    ],
  ]);
  expect(tree()).toContain("Queued");
});

function skippable() {
  const state = fixture(true);
  state.connection.routineSkip = true;
  state.connection.hello = state.routines.listedOn;
  state.routines.routines = [{ ...active, change: "first", skipAction: "skip" }];
  return state;
}

it("#8191: the row skips only the shown run, and the page and VoiceOver give both times until the engine retires Undo", async () => {
  const state = skippable();
  const slot = active.nextRunAt!;
  const pending = deferred<unknown>();
  send.mockImplementation((command) =>
    command.type === "setRoutineSkip" ? pending.promise : Promise.resolve(EMPTY),
  );
  await render(state, null, undefined, null);
  const skip = menu(cellOf(active.id)).find((item) => item.props.label === "Skip next run")!;
  await act(async () => {
    skip.props.onPress({ nativeEvent: {} });
    skip.props.onPress({ nativeEvent: {} });
  });
  const writes = () => send.mock.calls.filter(([c]) => c.type === "setRoutineSkip");
  expect(writes()).toEqual([
    [
      {
        type: "setRoutineSkip",
        id: active.id,
        slot,
        skip: true,
        ifChange: "first",
        listedOn: 3,
        stamp: { gatewayId: "notes-gateway", target: 5 },
      },
    ],
  ]);
  expect(said()).not.toContain("Skipping");
  const skipped: Routine = {
    ...active,
    skipAction: "undo",
    change: "second",
    skipAt: slot,
    nextRunAt: slot + 86_400_000,
  };
  await act(async () => pending.resolve({ status: "saved", routine: skipped }));
  state.routines.routines = [skipped];
  await render(state, null);
  expect(spoken(row("routine-Check notes"))).toMatch(
    /Skipping today at 8:00\sAM(?: \([^)]+ your time\))?, Next run, Tomorrow/u,
  );
  expect(said()).toContain("Skipping today at 8:00 AM");
  expect(words(menu(cellOf(active.id)))).toContain("Undo skip");
  expect(send).toHaveBeenCalledWith({ type: "refreshRoutines" });
  await render(state);
  const skipping = view!.root.find(
    (node) => node.type === nativeType("LabeledContent") && node.props.label === "Skipping",
  );
  expect(spoken(skipping)).toMatch(/Skipping, Today, Sun Nov 29, 8:00\sAM/u);
  expect(skipping.findByType(nativeType("VStack")).props.alignment).toBe("leading");
  expect(said()).toContain("Next run, Tomorrow, Mon Nov 30, 8:00 AM");
  await press(labels("Undo skip")[0]!);
  expect(writes()[1]?.[0]).toMatchObject({ skip: false, slot, ifChange: "second" });
  state.routines.routines = [{ ...skipped, skipAction: "skip" }];
  await render(state);
  expect(said()).toContain("Skipped, Today");
  expect(labels("Undo skip")).toHaveLength(0);
  expect(labels("Skip next run")).toHaveLength(1);
});

it("#8191: only a manager on a current, capable engine can skip an active repeating routine", async () => {
  send.mockResolvedValue(EMPTY);
  const state = skippable();
  await render(state);
  expect(labels("Skip next run")).toHaveLength(1);
  for (const change of [{ canManage: false }, { routineSkip: false }, { hello: 4 }]) {
    await render({ ...state, connection: { ...state.connection, ...change } });
    expect(labels("Skip next run")).toHaveLength(0);
  }
  for (const change of [
    { enabled: false },
    { purpose: "brief" as const },
    { schedule: { ...active.schedule, kind: "at" as const } },
  ]) {
    state.routines.routines = [{ ...active, skipAction: "skip", ...change }];
    await render(state, null);
    expect(labels("Skip next run")).toHaveLength(0);
  }
});

it("#8191: a refused skip refreshes, a changed schedule needs a fresh press, and a late reply cannot replace a running routine", async () => {
  const state = skippable();
  const pending = deferred<unknown>();
  send.mockResolvedValue(EMPTY);
  await render(state);
  send.mockClear();
  send.mockResolvedValueOnce({ status: "refused", error: secret });
  await press(labels("Skip next run")[0]!);
  expect(said()).toContain(`Couldn't skip this run: ${REDACTED}`);
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledWith(
    `Couldn't skip this run: ${REDACTED}`,
    { queue: true },
  );
  expect(send).toHaveBeenLastCalledWith({ type: "refreshRoutines" });
  const changed: Routine = {
    ...active,
    skipAction: "skip",
    change: "second",
    nextRunAt: NOW + 7_200_000,
  };
  send.mockResolvedValueOnce({ status: "conflict", current: changed });
  await press(labels("Skip next run")[0]!);
  state.routines.routines = [changed];
  await render(state);
  expect(said()).toContain("This routine changed on another device. Check the new time first.");
  expect(said()).toContain("9:00 AM");
  send.mockReturnValueOnce(pending.promise);
  await press(labels("Skip next run")[0]!);
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ slot: changed.nextRunAt, ifChange: "second" }),
  );
  state.routines.routines = [{ ...active, runningAt: NOW, nextRunAt: null }];
  await render(state);
  await act(async () => pending.resolve({ status: "unknown", error: "No answer." }));
  expect(said()).toContain("Not confirmed. No answer.");
  expect(said()).toContain("Running…");
  expect(labels("Undo skip")).toHaveLength(0);
});

it("#8191: a More menu left open across a new run can't skip the following one", async () => {
  send.mockResolvedValue(EMPTY);
  latest = skippable();
  const page = () =>
    inNavBar(
      createElement(Routines, {
        state: latest,
        bot,
        id: active.id,
        now: NOW,
        onRoutine,
        onTask,
        onBack: vi.fn(),
      }),
    );
  const first = page();
  await act(async () => {
    view = create(first.element);
  });
  const action = first.items()[1]!.menu!.items.find((item) => item.label === "Skip next run")!;
  latest.routines.routines = [{ ...latest.routines.routines[0]!, nextRunAt: NOW + 7_200_000 }];
  const next = page();
  await act(async () => view!.update(next.element));
  await act(async () => action.onPress());
  expect(send.mock.calls.some(([c]) => c.type === "setRoutineSkip")).toBe(false);
});

async function showRoutineInNavBar() {
  const page = inNavBar(
    createElement(Routines, {
      state: latest,
      bot,
      id: active.id,
      now: NOW,
      onRoutine,
      onTask,
      onBack: vi.fn(),
    }),
  );
  await act(async () => {
    if (view) view.update(page.element);
    else view = create(page.element);
  });
  return page;
}

it("#8191: a native More press by position asks about the exact run and action before sending", async () => {
  const { ScreenStackHeaderConfig } = await vi.importActual<{
    ScreenStackHeaderConfig: ComponentType<{ headerRightBarButtonItems: unknown[] }>;
  }>("react-native-screens/src/components/ScreenStackHeaderConfig.tsx");
  send.mockResolvedValue(EMPTY);
  latest = skippable();
  let header: ReactTestRenderer;
  onTestFinished(async () => {
    await act(async () => header?.unmount());
  });
  const show = async (routine: Routine) => {
    latest.routines.routines = [routine];
    const page = await showRoutineInNavBar();
    const config = createElement(ScreenStackHeaderConfig, {
      headerRightBarButtonItems: page.items(),
    });
    await act(async () => {
      if (header) header.update(config);
      else header = create(config);
    });
    return header.root.findByType(nativeType("RNSScreenStackHeaderConfig")).props;
  };
  const routine = latest.routines.routines[0]!;
  const opened = await show(routine);
  const { menuId } = opened.headerRightBarButtonItems[1].menu.items.find(
    (item: { label: string }) => item.label === "Skip next run",
  );
  const slot = NOW + 7_200_000;
  const advanced = await show({ ...routine, nextRunAt: slot });
  await act(async () => advanced.onPressHeaderBarButtonMenuItem({ nativeEvent: { menuId } }));
  const writes = () => send.mock.calls.filter(([c]) => c.type === "setRoutineSkip");
  expect(writes()).toHaveLength(0);
  expect(sheets[0]?.options.title).toBe("Skip this run?");
  expect(sheets[0]?.options.options).toEqual(["Skip next run", "Cancel"]);
  expect(sheets[0]?.options.message).toMatch(/Sun Nov 29, 9:00\sAM/u);
  const skipped = await show({
    ...routine,
    nextRunAt: slot + 86_400_000,
    skipAt: slot,
    skipAction: "undo",
    change: "second",
  });
  await act(async () => sheets[0]!.choose(0));
  await act(async () => skipped.onPressHeaderBarButtonMenuItem({ nativeEvent: { menuId } }));
  expect(writes()).toHaveLength(0);
  expect(sheets[1]?.options.title).toBe("Undo this skip?");
  expect(sheets[1]?.options.options).toEqual(["Undo skip", "Cancel"]);
  expect(sheets[1]?.options.message).toMatch(/Sun Nov 29, 9:00\sAM/u);
  await act(async () => sheets[1]!.choose(0));
  expect(writes()).toMatchObject([[{ slot, skip: false, ifChange: "second" }]]);
});

it("#8191: the skip question survives a bot list reload and checks the refreshed run at confirmation", async () => {
  latest = skippable();
  const routine = latest.routines.routines[0]!;
  latest.routines = { ...latest.routines, routines: [], omitted: 1 };
  const list = { routines: [routine], omitted: 0 };
  let read: Promise<unknown> = Promise.resolve(list);
  send.mockImplementation(async (command) => {
    if (command.type === "readBotRoutines") return read;
    if (command.type === "setRoutineSkip") return { status: "saved", routine };
    return EMPTY;
  });
  let page = await showRoutineInNavBar();
  const reload = async () => {
    const action = page.items()[1]!.menu!.items.find((item) => item.label === "Skip next run")!;
    await act(async () => action.onPress());
    const pending = deferred<unknown>();
    read = pending.promise;
    latest = {
      ...latest,
      routines: { ...latest.routines, revision: latest.routines.revision + 1 },
    };
    page = await showRoutineInNavBar();
    return pending;
  };
  const writes = () => send.mock.calls.filter(([c]) => c.type === "setRoutineSkip");
  const first = await reload();
  await act(async () => first.resolve(list));
  await act(async () => sheets[0]!.choose(0));
  expect(writes()).toMatchObject([[{ slot: routine.nextRunAt, skip: true, ifChange: "first" }]]);

  const second = await reload();
  await act(async () => sheets[1]!.choose(0));
  expect(Alert.alert).toHaveBeenCalledWith(
    "Nothing was sent",
    expect.stringContaining("try again"),
    undefined,
    { userInterfaceStyle: "light" },
  );
  await act(async () => second.resolve(list));
  const third = await reload();
  await act(async () =>
    third.resolve({ ...list, routines: [{ ...routine, nextRunAt: NOW + 7_200_000 }] }),
  );
  await act(async () => sheets[2]!.choose(0));
  expect(Alert.alert).toHaveBeenCalledOnce();
  expect(writes()).toHaveLength(1);
});

it("#9379: a run that waits for you in a helper's chat opens that chat", async () => {
  onEngine = true;
  const state = fixture();
  const helper = { id: "fern", name: "Fern" } as Bot;
  const asks = { botId: helper.id, key: "agent:fern:question" };
  state.bots = [bot, helper];
  state.tasksByBot = { [bot.id]: [task], fern: [asks] } as unknown as ClawtrateState["tasksByBot"];
  const waiting = {
    ...run(NOW),
    sessionKey: KEY,
    turn: "running" as const,
    turnId: "lead-run",
    waiting: true,
    waitingSessionKey: asks.key,
  };
  send.mockResolvedValue({ runs: [waiting], nextOffset: null });
  await render(state, active.id);
  expect(spoken(routineRows()[0]!)).toContain("Waiting for you");
  await press(routineRows()[0]!);
  expect(onTask.mock.calls[0]![0]).toMatchObject({ key: asks.key });
});
