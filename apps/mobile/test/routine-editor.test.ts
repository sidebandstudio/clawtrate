import {
  initialRoutinesState,
  initialState,
  parseRoutine,
  type Bot,
  type BridgeCommand,
  type ClawtrateState,
  type Routine,
} from "@clawtrate/core";
import { selectionAsync } from "expo-haptics";
import { createElement, type ReactElement } from "react";
import {
  act,
  create,
  type ReactTestInstance,
  type ReactTestRenderer,
  type TestRendererOptions,
} from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { Keyboard } from "react-native";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { Routines } from "../src/screens/Routines.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    announceForAccessibilityWithOptions: vi.fn(),
    isReduceMotionEnabled: async () => true,
  },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  Keyboard: {
    addListener: () => ({ remove: () => {} }),
    dismiss: vi.fn(),
    metrics: () => undefined,
  },
  Easing: { linear: (value: number) => value, bezier: () => (value: number) => value },
  Modal: "Modal",
  Text: "Text",
  TextInput: "TextInput",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  Switch: "Switch",
  useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
}));
vi.mock("expo-haptics", () => ({ selectionAsync: vi.fn(async () => {}) }));
vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: "GestureDetector",
  useTapGesture: (tap: object) => tap,
  usePanGesture: (pan: object) => pan,
  useCompetingGestures: (pan: object, tap: object) => ({ pan, tap }),
}));
vi.mock("react-native-reanimated", async (load) => ({
  ...(await load<object>()),
  default: { View: "View", createAnimatedComponent: (component: unknown) => component },
  useAnimatedProps: (read: () => { text: string }) => ({
    get text() {
      return read().text;
    },
  }),
  clamp: (value: number, min: number, max: number) => Math.max(min, Math.min(value, max)),
}));
vi.mock("../src/components/RoutineHarbour.tsx", () => ({ RoutineHarbour: "RoutineHarbour" }));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/Top.tsx", () => ({ BackButton: "BackButton", Top: "Top" }));
vi.mock("../src/runtime.ts", () => ({
  useRuntime: () => ({
    send,
    client: { store: { get: () => latest } },
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
    engine: true,
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 10, 29, 12);
const secrets = createSecrets();
const secret = "unlisted-routine-editor-token";
secrets.learn("connection", JSON.stringify({ token: secret }));

const alder = { id: "alder", name: "Alder", isDefault: true } as Bot;
const pip = { id: "pip", name: "Pip" } as Bot;

const makeRoutine = (over: Record<string, unknown> = {}): Routine =>
  parseRoutine({
    id: "r-morning",
    agentId: alder.id,
    name: "Morning notes",
    enabled: true,
    schedule: { kind: "cron", expr: "0 8 * * 1-5", tz: "America/New_York" },
    sessionTarget: "isolated",
    payload: { kind: "agentTurn", message: "Summarise yesterday's notes." },
    state: { nextRunAtMs: NOW + 3_600_000 },
    ...over,
  })!;

const initialRoutine = makeRoutine();

function fixture(options: { admin?: boolean; routines?: Routine[] } = {}): ClawtrateState {
  const { admin = true, routines = [initialRoutine] } = options;
  return {
    ...initialState,
    bots: [alder, pip],
    discovery: { ...initialState.discovery, status: "ready" },
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      computer: "this Mac",
      scopes: admin ? ["operator.admin"] : ["operator.read"],
      canAdmin: admin,
      target: 7,
      connectedAt: NOW,
      gatewayId: "engine-alder",
    },
    routines: {
      ...initialRoutinesState,
      status: "loaded",
      listedOn: 4,
      routines,
    },
  };
}

let latest: ClawtrateState;
let view: ReactTestRenderer | undefined;
const send = vi.fn<(command: BridgeCommand) => Promise<unknown>>();
const onBack = vi.fn();
const onRoutine = vi.fn();
const onTask = vi.fn();

afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
  send.mockReset();
  onBack.mockReset();
  onRoutine.mockReset();
  onTask.mockReset();
});

async function render(
  state: ClawtrateState,
  id: string | null = null,
  options?: TestRendererOptions,
) {
  latest = state;
  const content = createElement(
    ThemeContext.Provider,
    { value: themeFor("dark") },
    createElement(Routines, {
      state,
      bot: alder,
      id,
      now: NOW,
      onBack,
      onRoutine,
      onTask,
    }),
  );
  await act(async () => {
    if (view) view.update(content);
    else view = create(content, options);
  });
}

const nativeType = (name: string) => name as ReactTestInstance["type"];
const tree = () => JSON.stringify(view!.toJSON());
const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const byId = (testID: string) =>
  view!.root.find((node) => typeof node.type === "string" && node.props.testID === testID);
const allById = (testID: string) =>
  view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === testID);
const press = async (testID: string) =>
  act(async () => {
    const node = view!.root.find(
      (each) =>
        (each.type === nativeType("Pressable") || each.type === nativeType("Button")) &&
        each.props.testID === testID,
    );
    await node.props.onPress({ nativeEvent: {} });
  });
const typeText = async (testID: string, value: string) =>
  act(async () => {
    const node = view!.root.find(
      (each) => each.type === nativeType("TextInput") && each.props.testID === testID,
    );
    node.props.onChangeText(value);
  });

const EMPTY_RUNS = { runs: [], nextOffset: null };

it("F-189 F-195: creates a routine on iPhone with plain-language schedule and enforces the 5-minute floor", async () => {
  const created = makeRoutine({
    id: "r-created",
    agentId: pip.id,
    name: "Evening check",
    schedule: { kind: "every", everyMs: 15 * 60_000 },
    payload: { kind: "agentTurn", message: "Check the garden notes." },
  });
  send.mockImplementation(async (command) => {
    if (command.type === "createRoutine") return { status: "saved", routine: created };
    return EMPTY_RUNS;
  });

  // Read-only connection offers no New routine button.
  await render(fixture({ admin: false, routines: [] }), null);
  expect(allById("new-routine")).toHaveLength(0);
  expect(allById("new-routine-empty")).toHaveLength(0);

  // Admin connection offers New routine in the header and empty pane.
  await render(fixture({ admin: true, routines: [] }), null);
  expect(allById("new-routine")).toHaveLength(1);
  expect(allById("new-routine-empty")).toHaveLength(1);

  await press("new-routine");
  expect(byId("routine-editor-title").props.children).toBe("New routine");
  expect(byId("routine-editor-body").props.keyboardDismissMode).toBe("on-drag");

  // Pick another bot.
  await press("routine-bot-picker");
  await press(`routine-bot-${pip.id}`);

  // Fill name, instruction, and an interval under the 5-minute floor.
  await typeText("routine-name", "Evening check");
  await typeText("routine-instruction", "Check the garden notes.");
  await press("routine-when-every");
  expect(allById("routine-time-scale")).toHaveLength(0);
  await typeText("routine-count", "3");
  await press("routine-editor-save");

  expect(tree()).toContain("Routines run at least 5 minutes apart.");
  expect(send).not.toHaveBeenCalled();

  // Fix to 15 minutes and save.
  await typeText("routine-count", "15");
  expect(textOf(byId("routine-preview"))).toMatch(
    /^Runs every 15 minutes\. Next: .+, then .+:\d{2}.*, .+:\d{2}.*\.$/u,
  );
  // Selected unit stands out with the inverse fill; unselected stays on the quiet bubble fill.
  const dark = themeFor("dark").c;
  const minutesStyle = byId("routine-unit-minutes").props.style({ pressed: false });
  const hoursStyle = byId("routine-unit-hours").props.style({ pressed: false });
  expect(minutesStyle.backgroundColor).toBe(dark["bg-inverse"]);
  expect(hoursStyle.backgroundColor).toBe(dark["bg-bubble"]);

  // Tapping the sheet title outside any field puts the keyboard away.
  const dismiss = vi.mocked(Keyboard.dismiss);
  dismiss.mockClear();
  let titlePress = byId("routine-editor-title").parent;
  while (titlePress && titlePress.type !== nativeType("Pressable")) titlePress = titlePress.parent;
  expect(titlePress).not.toBeNull();
  await act(async () => {
    titlePress!.props.onPress({ nativeEvent: {} });
  });
  expect(dismiss).toHaveBeenCalledTimes(1);

  await press("routine-editor-save");

  const calls = send.mock.calls.filter(([c]) => c.type === "createRoutine");
  expect(calls).toHaveLength(1);
  expect(calls[0]![0]).toMatchObject({
    type: "createRoutine",
    input: {
      botId: pip.id,
      name: "Evening check",
      text: "Check the garden notes.",
      schedule: { kind: "every", everyMs: 15 * 60_000 },
      target: "isolated",
    },
    stamp: { gatewayId: "engine-alder", target: 7 },
  });
  expect(allById("routine-editor")).toHaveLength(0);
  expect(onRoutine).toHaveBeenCalledWith(created.id, pip.id);
});

it("#3293: sliding previews a time, cancel restores the exact minute and VoiceOver adjusts it by a quarter hour", async () => {
  send.mockImplementation(async (command) =>
    command.type === "updateRoutine" ? { status: "saved", routine: initialRoutine } : EMPTY_RUNS,
  );
  await render(fixture(), initialRoutine.id);
  await press("routine-edit");
  await typeText("routine-time", "8:17");
  await act(async () => byId("routine-time").props.onBlur());
  const scale = () => byId("routine-time-scale").props;
  const time = () => byId("routine-time").props.value;
  const adjust = (actionName: string) =>
    act(async () => scale().onAccessibilityAction({ nativeEvent: { actionName } }));
  await act(async () => scale().onLayout({ nativeEvent: { layout: { width: 352 } } }));
  expect(scale().accessibilityValue.text).toBe("08:17");
  expect(time()).toBe("08:17");
  const { pan, tap } = view!.root.findByType(nativeType("GestureDetector")).props.gesture;
  vi.mocked(selectionAsync).mockClear();
  const preview = textOf(byId("routine-preview"));
  await act(async () => pan.onActivate({ x: 176 }));
  expect(byId("routine-time").props.animatedProps.text).toBe("12:00");
  expect(time()).toBe("08:17");
  expect(textOf(byId("routine-preview"))).toBe(preview);
  await act(async () => pan.onUpdate({ x: 177 }));
  expect(selectionAsync).toHaveBeenCalledTimes(1);
  for (let step = 0; step < 96; step++) {
    pan.onUpdate({ x: 16 + (320 * step) / 96 });
    const minutes = step * 15;
    const expected = new Date(minutes * 60_000).toISOString().slice(11, 16);
    expect(byId("routine-time").props.animatedProps.text).toBe(expected);
  }
  await act(async () => pan.onDeactivate({ canceled: true }));
  expect(byId("routine-time").props.animatedProps.text).toBe("08:17");
  await adjust("increment");
  expect(time()).toBe("08:30");
  await typeText("routine-time", "08:17");
  await adjust("decrement");
  expect(time()).toBe("08:15");
  await act(async () => tap.onActivate({ x: 0 }));
  await adjust("decrement");
  expect(time()).toBe("00:00");
  await act(async () => {
    pan.onActivate({ x: 155 });
    pan.onDeactivate({ x: 400, canceled: false });
  });
  expect(time()).toBe("23:45");
  await typeText("routine-time", "23:59");
  await adjust("increment");
  expect(time()).toBe("23:59");
  await adjust("decrement");
  expect(time()).toBe("23:45");
  expect(textOf(byId("routine-preview"))).not.toBe(preview);
  await press("routine-editor-save");
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "updateRoutine",
      edit: expect.objectContaining({
        schedule: expect.objectContaining({ expr: "45 23 * * 1-5", tz: "America/New_York" }),
      }),
    }),
  );
});

it("F-189: edits an existing routine from its detail screen and sends original and edited fields", async () => {
  const updated = makeRoutine({
    name: "Morning summary",
    payload: { kind: "agentTurn", message: "List three priorities." },
    schedule: { kind: "every", everyMs: 3_600_000 },
  });
  send.mockImplementation(async (command) => {
    if (command.type === "updateRoutine") return { status: "saved", routine: updated };
    return EMPTY_RUNS;
  });

  await render(fixture({ admin: true }), initialRoutine.id);
  expect(allById("routine-edit")).toHaveLength(1);
  await press("routine-edit");

  expect(byId("routine-editor-title").props.children).toBe("Edit routine");
  expect(byId("routine-name").props.value).toBe("Morning notes");
  expect(byId("routine-instruction").props.value).toBe("Summarise yesterday's notes.");

  await typeText("routine-name", "Morning summary");
  await typeText("routine-instruction", "List three priorities.");
  await press("routine-when-every");
  await typeText("routine-count", "1");
  await press("routine-unit-hours");
  await press("routine-editor-save");

  const calls = send.mock.calls.filter(([c]) => c.type === "updateRoutine");
  expect(calls).toHaveLength(1);
  expect(calls[0]![0]).toMatchObject({
    type: "updateRoutine",
    id: initialRoutine.id,
    original: {
      name: "Morning notes",
      text: "Summarise yesterday's notes.",
    },
    edit: {
      name: "Morning summary",
      text: "List three priorities.",
      schedule: { kind: "every", everyMs: 3_600_000 },
    },
    stamp: { gatewayId: "engine-alder", target: 7 },
  });
  expect(allById("routine-editor")).toHaveLength(0);
});

it("F-189: a refused save explains why, scrubs secrets, and keeps everything typed", async () => {
  send.mockImplementation(async (command) => {
    if (command.type === "createRoutine")
      return { status: "refused", error: `Scheduler refused ${secret}` };
    return EMPTY_RUNS;
  });

  await render(fixture({ admin: true }), null);
  await press("new-routine");
  await typeText("routine-name", "Keep this name");
  await typeText("routine-instruction", "Keep this instruction too.");
  await press("routine-when-daily");
  await typeText("routine-time", "09:30");
  await press("routine-editor-save");

  expect(allById("routine-editor")).toHaveLength(1);
  expect(allById("routine-editor-refused")).toHaveLength(1);
  const refused = textOf(byId("routine-editor-refused"));
  expect(refused).toContain("This Mac didn't save this.");
  expect(refused).toContain(`Scheduler refused ${REDACTED}`);
  expect(tree()).not.toContain(secret);
  // Everything typed stays in the form.
  expect(byId("routine-name").props.value).toBe("Keep this name");
  expect(byId("routine-instruction").props.value).toBe("Keep this instruction too.");
  expect(byId("routine-time").props.value).toBe("09:30");
});

it("F-189: keeps a locked schedule untouched while editing name and instruction, and surfaces a conflict", async () => {
  const locked = makeRoutine({
    id: "r-monthly",
    name: "Monthly check",
    schedule: { kind: "cron", expr: "0 9 1 * *", tz: "America/New_York" },
  });
  const remote = makeRoutine({
    id: "r-monthly",
    name: "Monthly check (remote)",
    schedule: { kind: "cron", expr: "0 9 1 * *", tz: "America/New_York" },
    payload: { kind: "agentTurn", message: "Remote instruction." },
  });
  send.mockImplementation(async (command) => {
    if (command.type === "updateRoutine") return { status: "conflict", current: remote };
    return EMPTY_RUNS;
  });

  await render(fixture({ admin: true, routines: [locked] }), locked.id);
  await press("routine-edit");
  expect(allById("routine-locked")).toHaveLength(1);
  expect(allById("routine-time-scale")).toHaveLength(0);
  expect(textOf(byId("routine-locked"))).toContain(
    "This schedule can't be changed in this editor.",
  );

  await typeText("routine-name", "Monthly audit");
  await press("routine-editor-save");

  expect(allById("routine-editor-changed")).toHaveLength(1);
  expect(textOf(byId("routine-editor-changed"))).toContain(
    "This routine was changed elsewhere while you were editing.",
  );

  await press("routine-editor-show-theirs");
  expect(byId("routine-name").props.value).toBe("Monthly check (remote)");
  await press("routine-your-version");
  await press("routine-use-mine");
  expect(byId("routine-name").props.value).toBe("Monthly audit");
});

it("F-352: deleting a routine asks first, cancels cleanly, and deletes on confirmation", async () => {
  send.mockImplementation(async (command) => {
    if (command.type === "removeRoutine") return { status: "removed" };
    return EMPTY_RUNS;
  });

  await render(fixture({ admin: true }), initialRoutine.id);
  await press("routine-delete");

  expect(allById("routine-delete-sheet")).toHaveLength(1);
  expect(tree()).toContain("Delete ");
  expect(tree()).toContain("Morning notes");
  expect(tree()).toContain("It won't run again, and Clawtrate can't show its runs afterwards.");

  // Cancel sends nothing and closes the sheet.
  await press("routine-delete-cancel");
  expect(allById("routine-delete-sheet")).toHaveLength(0);
  expect(send.mock.calls.filter(([c]) => c.type === "removeRoutine")).toHaveLength(0);

  // Confirming Delete sends removeRoutine and goes back to the list.
  await press("routine-delete");
  await press("routine-delete-confirm");

  expect(send.mock.calls.filter(([c]) => c.type === "removeRoutine")).toEqual([
    [
      {
        type: "removeRoutine",
        id: initialRoutine.id,
        listedOn: 4,
        stamp: { gatewayId: "engine-alder", target: 7 },
      },
    ],
  ]);
  expect(allById("routine-delete-sheet")).toHaveLength(0);
  expect(onBack).toHaveBeenCalledTimes(1);
});

it("F-352: a refused delete shows the scrubbed reason and stays open", async () => {
  send.mockImplementation(async (command) => {
    if (command.type === "removeRoutine")
      return { status: "refused", error: `Denied with ${secret}` };
    return EMPTY_RUNS;
  });

  await render(fixture({ admin: true }), initialRoutine.id);
  await press("routine-delete");
  await press("routine-delete-confirm");

  expect(allById("routine-delete-sheet")).toHaveLength(1);
  expect(allById("routine-delete-error")).toHaveLength(1);
  expect(tree()).toContain("Couldn't delete it.");
  expect(tree()).toContain(`Denied with ${REDACTED}`);
  expect(tree()).not.toContain(secret);
  expect(onBack).not.toHaveBeenCalled();
});

it("F-189: renders the Bot field as a tappable picker even with a single bot", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  await render({ ...fixture({ admin: true, routines: [] }), bots: [alder] }, null);
  await press("new-routine");
  const picker = byId("routine-bot-picker");
  expect(picker.props.accessibilityRole).toBe("button");
  expect(picker.props.accessibilityLabel).toBe("Bot, Alder");
  expect(picker.findAllByType(nativeType("SymbolView"))).toHaveLength(1);
  await press("routine-bot-picker");
  expect(allById(`routine-bot-${alder.id}`)).toHaveLength(1);
});

it("F-195: choosing a When option scrolls its added fields and preview into view above the footer without focusing", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  const frames: Array<() => void> = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
    frames.push(run);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const scrollTo = vi.fn();
  const focus = vi.fn();
  const measure =
    (y: number, height: number) => (cb: (x: number, y: number, w: number, h: number) => void) =>
      cb(0, y, 390, height);
  const body = { measureInWindow: measure(115, 652), scrollTo };
  await render(fixture({ admin: true, routines: [] }), null, {
    createNodeMock: (element: ReactElement) => {
      const testID = (element.props as { testID?: string }).testID;
      if (testID === "routine-editor-body") return body;
      if (testID === "routine-when-fields") return { measureInWindow: measure(768, 78) };
      if (testID === "routine-preview-row") return { measureInWindow: measure(862, 39) };
      if (element.type === "View") return { measureInWindow: measure(436, 465) };
      if (element.type === "TextInput")
        return { focus, isFocused: () => false, measureInWindow: measure(798, 48) };
      return null;
    },
  });
  await press("new-routine");
  // Simulate scrolled form before picking "Every few hours or minutes".
  await act(async () => {
    byId("routine-editor-body").props.onScroll({ nativeEvent: { contentOffset: { y: 200 } } });
  });
  expect(scrollTo).not.toHaveBeenCalled();

  await press("routine-when-every");
  while (frames.length > 0) {
    const next = frames.shift()!;
    await act(async () => next());
  }

  // Body bottom is 767, preview bottom is 901; with 12pt gap, shift is 146 -> y = 346.
  expect(scrollTo).toHaveBeenCalledWith({ y: 346, animated: true });
  expect(focus).not.toHaveBeenCalled();

  // With room for only the controls, leave the preview below them.
  scrollTo.mockClear();
  body.measureInWindow = measure(115, 124);
  await press("routine-when-days");
  while (frames.length > 0) {
    const next = frames.shift()!;
    await act(async () => next());
  }
  expect(scrollTo).toHaveBeenCalledWith({ y: 841, animated: true });
  expect(focus).not.toHaveBeenCalled();

  await typeText("routine-name", "Garden notes");
  await typeText("routine-instruction", "Check the greenhouse.");
  await press("routine-when-every");
  await typeText("routine-count", "2");
  scrollTo.mockClear();
  await press("routine-editor-save");
  expect(textOf(byId("routine-when-error"))).toContain("at least 5 minutes");
  // The error is at the bottom of the group, below the choices on a short display.
  expect(scrollTo).toHaveBeenCalledWith({ y: 874, animated: true });
});
