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
import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "./fixtures/waits.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { Routines } from "../src/screens/Routines.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { NATIVE_ACCENT } from "../src/components/ui.tsx";
import { VerticalBarHost } from "../src/components/VerticalBar.tsx";
import type { WindowShape } from "../src/presentation/panes.ts";

const keyboard = vi.hoisted(() => ({ hidden: new Set<() => void>() }));
/** The system's action sheets shown, each with what it offers and how to choose. */
const sheets = vi.hoisted(
  () => [] as Array<{ options: Record<string, unknown>; choose: (index: number) => void }>,
);
vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  ActionSheetIOS: {
    showActionSheetWithOptions: (
      options: Record<string, unknown>,
      choose: (index: number) => void,
    ) => sheets.push({ options, choose }),
    dismissActionSheet: () => {},
  },
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    announceForAccessibilityWithOptions: vi.fn(),
    isReduceMotionEnabled: async () => true,
  },
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => {} }),
  },
  Keyboard: {
    addListener: (event: string, listener: () => void) => {
      if (event === "keyboardDidHide") keyboard.hidden.add(listener);
      return { remove: () => keyboard.hidden.delete(listener) };
    },
    dismiss: vi.fn(),
    metrics: () => undefined,
  },
  Easing: {
    linear: (value: number) => value,
    bezier: () => (value: number) => value,
  },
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
  GestureHandlerRootView: "GestureHandlerRootView",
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
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaListener: "SafeAreaListener",
  SafeAreaView: "SafeAreaView",
}));
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({
  default: "Svg",
  Circle: "Circle",
  Path: "Path",
}));
vi.mock("../src/components/Top.tsx", () => ({
  BackButton: "BackButton",
  Top: "Top",
}));
vi.mock("../src/runtime.ts", () => ({
  useRuntime: () => ({
    send,
    client: { store: { get: () => latest } },
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
    engine: true,
  }),
}));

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
      canManage: admin,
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
  sheets.length = 0;
  vi.unstubAllGlobals();
  send.mockReset();
  onBack.mockReset();
  onRoutine.mockReset();
  onTask.mockReset();
});

async function render(state: ClawtrateState, id: string | null = null, shape?: WindowShape) {
  latest = state;
  const content = createElement(
    VerticalBarHost.Provider,
    { value: { shape: shape ?? null, BarView: () => null } },
    createElement(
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
    ),
  );
  await act(async () => {
    if (view) view.update(content);
    else view = create(content);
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
// Typing puts the words in the system field, then tells the editor. The time is React Native's.
const typeText = async (testID: string, value: string) =>
  act(async () => {
    const field = byId(testID);
    if (field.props.onChangeText) return field.props.onChangeText(value);
    field.props.text.set(value);
    field.props.onTextChange(value);
  });
const fieldText = (testID: string) => byId(testID).props.text.value;
const pick = async (testID: string, value: unknown) =>
  act(async () => byId(testID).props.onSelectionChange(value));
const expand = async (testID: string) =>
  act(async () => byId(testID).props.onIsExpandedChange(true));
const title = () => modifierOf(byId("routine-editor").props, "navigationTitle");
const off = (testID: string) => modifierOf(byId(testID).props, "disabled");
const sheet = () => view!.root.findByType(nativeType("Modal"));
const stack = () => view!.root.findByType(nativeType("NavigationStack"));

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
  expect(title()).toBe("New routine");

  await pick("routine-bot-picker", pip.id);

  // Fill name, instruction, and an interval under the 5-minute floor.
  await typeText("routine-name", "Evening check");
  await typeText("routine-instruction", "Check the garden notes.");
  await pick("routine-when", "every");
  expect(allById("routine-time")).toHaveLength(0);
  await typeText("routine-count", "3");
  expect(textOf(byId("routine-when-error"))).toBe("Routines run at least 5 minutes apart.");
  expect(off("routine-editor-save")).toBe(true);
  await press("routine-editor-save");
  expect(send).not.toHaveBeenCalled();

  // Fix to 15 minutes and save.
  await typeText("routine-count", "15");
  expect(allById("routine-when-error")).toHaveLength(0);
  expect(textOf(byId("routine-preview"))).toMatch(
    /^Runs every 15 minutes\. Next: .+, then .+:\d{2}.*, .+:\d{2}.*\.$/u,
  );
  expect(byId("routine-unit").props.selection).toBe("minutes");
  expect(off("routine-editor-save")).toBe(false);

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

it("#5956: a weekly routine chooses its day, named in full, with the system's picker, and saves that day", async () => {
  send.mockImplementation(async (command) =>
    command.type === "createRoutine" ? { status: "saved", routine: makeRoutine() } : EMPTY_RUNS,
  );
  await render(fixture({ admin: true, routines: [] }), null);
  await press("new-routine");
  await pick("routine-bot-picker", pip.id);
  await typeText("routine-name", "Weekly review");
  await typeText("routine-instruction", "Review the week.");
  await pick("routine-when", "weekly");
  expect(byId("routine-day").props.label).toBe("Day");
  expect(byId("routine-day").props.selection).toBe(1);
  expect(byId("routine-day-1").props.children).toBe("Monday");
  expect(byId("routine-day-0").props.children).toBe("Sunday");
  await pick("routine-day", 3);
  expect(byId("routine-day").props.selection).toBe(3);
  await press("routine-editor-save");
  const [created] = send.mock.calls.filter(([c]) => c.type === "createRoutine");
  expect(created![0]).toMatchObject({
    input: { schedule: { kind: "cron", expr: expect.stringMatching(/ \* \* 3$/u) } },
  });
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

  expect(title()).toBe("Edit routine");
  expect(fieldText("routine-name")).toBe("Morning notes");
  expect(fieldText("routine-instruction")).toBe("Summarise yesterday's notes.");

  await typeText("routine-name", "Morning summary");
  await typeText("routine-instruction", "List three priorities.");
  await pick("routine-when", "every");
  await typeText("routine-count", "1");
  await pick("routine-unit", "hours");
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

it("#3617: someone else's routine opens with its name and words only read, in the Bot row's grey, and why, while its time can change", async () => {
  const theirs: Routine = { ...initialRoutine, cantReword: true, whose: { name: "Sam" } };
  send.mockResolvedValue(EMPTY_RUNS);
  await render(fixture({ routines: [theirs] }), theirs.id);
  await press("routine-edit");
  for (const field of ["routine-name", "routine-instruction"]) {
    expect(off(field), field).toBe(true);
    expect(modifierOf(byId(field).props, "foregroundStyle"), field).toEqual({
      type: "hierarchical",
      style: "secondary",
    });
  }
  expect(off("routine-when")).toBeFalsy();
  // The page under the sheet says it too.
  expect(allById("routine-theirs").map(textOf)).toEqual([
    "Only Sam can change what this routine says or run it now.",
    "Only Sam can change what this routine says or run it now.",
  ]);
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
  await pick("routine-when", "daily");
  await typeText("routine-time", "09:30");
  await press("routine-editor-save");

  expect(allById("routine-editor")).toHaveLength(1);
  expect(allById("routine-editor-refused")).toHaveLength(1);
  const refused = textOf(byId("routine-editor-refused"));
  expect(refused).toContain("This Mac didn't save this.");
  expect(refused).toContain(`Scheduler refused ${REDACTED}`);
  expect(tree()).not.toContain(secret);
  // Everything typed stays in the form.
  expect(fieldText("routine-name")).toBe("Keep this name");
  expect(fieldText("routine-instruction")).toBe("Keep this instruction too.");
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
  expect(allById("routine-time")).toHaveLength(0);
  expect(tree()).toContain("This schedule can't be changed in this editor.");

  await typeText("routine-name", "Monthly audit");
  await press("routine-editor-save");

  expect(allById("routine-editor-changed")).toHaveLength(1);
  expect(textOf(byId("routine-editor-changed"))).toContain(
    "This routine was changed elsewhere while you were editing.",
  );

  await press("routine-editor-show-theirs");
  expect(fieldText("routine-name")).toBe("Monthly check (remote)");
  await expand("routine-your-version");
  await press("routine-use-mine");
  expect(fieldText("routine-name")).toBe("Monthly audit");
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

it("F-189: offers the Bot as a system choice even with a single bot", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  await render({ ...fixture({ admin: true, routines: [] }), bots: [alder] }, null);
  await press("new-routine");
  const picker = byId("routine-bot-picker");
  expect(picker.type).toBe(nativeType("Picker"));
  expect(picker.props).toMatchObject({ label: "Bot", selection: alder.id });
  expect(allById(`routine-bot-${alder.id}`)).toHaveLength(1);
  expect(modifierOf(byId(`routine-bot-${alder.id}`).props, "tag")).toBe(alder.id);
});

it("#6033: the form tints its pickers with an accent iOS draws in light or dark itself, not the look it opened in", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  await render(fixture({ admin: true }), null);
  await press("new-routine");
  expect(modifierOf(byId("routine-editor").props, "tint")).toEqual({
    dynamic: { light: themeFor("light").c.accent, dark: themeFor("dark").c.accent },
  });
});

it("#3473: New and Edit open as a system sheet with its own bar, titled for what they do, with their fields", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  await render(fixture({ admin: true }), null);
  await press("new-routine");
  expect(sheet().props.presentationStyle).toBe("pageSheet");
  expect(title()).toBe("New routine");
  expect(modifierOf(byId("routine-editor").props, "navigationBarTitleDisplayMode")).toBe("inline");
  const items = view!.root.findAllByType(nativeType("ToolbarItem"));
  expect(
    items.map((item) => [item.props.placement, item.findByType(nativeType("Button")).props.label]),
  ).toEqual([
    ["keyboard", "Done"],
    ["cancellationAction", "Cancel"],
    ["confirmationAction", "Save"],
  ]);
  // The form keeps the app's page colour and tint; Cancel takes the label colour and Save the accent.
  const dark = themeFor("dark").c;
  expect(modifierOf(byId("routine-editor").props, "background")).toBe(dark.bg);
  expect(modifierOf(byId("routine-editor").props, "tint")).toBe(NATIVE_ACCENT);
  expect(modifierOf(stack().props, "tint")).toBe(dark.text);
  expect(modifierOf(byId("routine-editor-save").props, "tint")).toBe(dark.accent);
  expect(byId("routine-name").props.placeholder).toBe("Morning check-in");
  expect(byId("routine-instruction").props.placeholder).toBe("What should Alder do each time?");
  expect(byId("routine-when").props.selection).toBe("weekdays");
  expect(byId("routine-time").props.accessibilityLabel).toBe("At");
  expect(byId("routine-time-scale").props.accessibilityLabel).toBe("Time of day");
  expect(byId("routine-tz-picker").props.value).toBe("zones");
  expect(byId("routine-more").props.label).toBe("More");
  expect(tree()).toContain("It runs first at its next time; creating it doesn't run it.");
  // Untouched, the empty name and instruction ask for nothing yet.
  expect(allById("routine-name-error")).toHaveLength(0);
  expect(allById("routine-instruction-error")).toHaveLength(0);

  await press("routine-editor-cancel");
  await act(async () => view!.unmount());
  view = undefined;
  await render(fixture({ admin: true }), initialRoutine.id);
  await press("routine-edit");
  expect(title()).toBe("Edit routine");
  expect(allById("routine-bot-picker")).toHaveLength(0);
  expect(tree()).toContain("To run it on another bot, make a new routine.");
  expect(fieldText("routine-name")).toBe("Morning notes");
  expect(byId("routine-when").props.selection).toBe("weekdays");
  expect(byId("routine-time").props.value).toBe("08:00");
});

it("#3473: Cancel closes the sheet and sends nothing", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  await render(fixture({ admin: true }), null);
  await press("new-routine");
  await typeText("routine-name", "Never sent");
  await press("routine-editor-cancel");
  await act(async () => sheets[0]!.choose(0));
  expect(allById("routine-editor")).toHaveLength(0);
  expect(view!.root.findAllByType(nativeType("Modal"))).toHaveLength(0);
  expect(send.mock.calls.filter(([c]) => c.type === "createRoutine")).toHaveLength(0);

  // Swiped down, the sheet closes the same way.
  await press("new-routine");
  await act(async () => sheet().props.onRequestClose());
  expect(allById("routine-editor")).toHaveLength(0);
});

it("#3473: Save waits until the routine can be saved, then sends what it sent before", async () => {
  const created = makeRoutine({ id: "r-new", name: "Garden notes" });
  send.mockImplementation(async (command) =>
    command.type === "createRoutine" ? { status: "saved", routine: created } : EMPTY_RUNS,
  );
  await render(fixture({ admin: true }), null);
  await press("new-routine");
  expect(off("routine-editor-save")).toBe(true);
  await typeText("routine-name", "Garden notes");
  expect(off("routine-editor-save")).toBe(true);
  await typeText("routine-instruction", "Check the greenhouse.");
  expect(off("routine-editor-save")).toBe(false);
  // Emptied again, the name says what it needs.
  await typeText("routine-name", "  ");
  expect(textOf(byId("routine-name-error"))).toBe("Give it a name.");
  expect(off("routine-editor-save")).toBe(true);
  await typeText("routine-name", "Garden notes");
  await press("routine-editor-save");
  expect(send.mock.calls.filter(([c]) => c.type === "createRoutine")).toEqual([
    [
      {
        type: "createRoutine",
        input: {
          botId: alder.id,
          name: "Garden notes",
          text: "Check the greenhouse.",
          schedule: expect.objectContaining({
            kind: "cron",
            expr: "0 8 * * 1-5",
            tz: "America/New_York",
          }),
          target: "isolated",
          delivery: "none",
        },
        key: expect.any(String),
        stamp: { gatewayId: "engine-alder", target: 7 },
      },
    ],
  ]);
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

it("#3473: on the folded Duo only, the sheet gets a new stack when the keyboard hides, on the same page", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  const folded: WindowShape = {
    width: 382,
    height: 644,
    hasHinge: true,
    sizeClass: "compact",
    verticalBarEdge: "none",
    safeArea: { top: 24, bottom: 20, left: 0, right: 0 },
    regions: [],
  };
  for (const shape of [undefined, folded]) {
    if (view) await act(async () => view!.unmount());
    view = undefined;
    await render(fixture({ admin: true }), null, shape);
    await press("new-routine");
    await act(async () => stack().props.onPathChange(["zones"]));
    const before = stack();
    await act(async () => keyboard.hidden.forEach((hide) => hide()));
    expect(stack() === before).toBe(shape === undefined);
    expect(stack().props.path).toEqual(["zones"]);
  }
});

it("#3473: a failed save shows its banner, and the sheet can't be closed while saving", async () => {
  const pending = deferred<unknown>();
  send.mockImplementation((command) =>
    command.type === "updateRoutine" ? pending.promise : Promise.resolve(EMPTY_RUNS),
  );
  await render(fixture({ admin: true }), initialRoutine.id);
  await press("routine-edit");
  await typeText("routine-name", "Morning summary");
  await press("routine-editor-save");

  expect(byId("routine-editor-save").props.label).toBe("Saving…");
  expect(off("routine-editor-save")).toBe(true);
  expect(off("routine-editor-cancel")).toBe(true);
  expect(sheet().props.allowSwipeDismissal).toBe(false);
  await press("routine-editor-cancel");
  await act(async () => sheet().props.onRequestClose());
  expect(allById("routine-editor")).toHaveLength(1);
  // Nothing asks while the save is on its way: the sheet stays until its answer is there.
  expect(sheets).toHaveLength(0);

  await act(async () => pending.resolve({ status: "refused", error: "The scheduler is busy." }));
  expect(textOf(byId("routine-editor-refused"))).toBe(
    "This Mac didn't save this. The scheduler is busy.",
  );
  expect(byId("routine-editor-save").props.label).toBe("Save");
  expect(off("routine-editor-cancel")).toBe(false);
  // The change wasn't saved: a swipe asks, as Cancel does.
  expect(sheet().props.allowSwipeDismissal).toBe(false);
  await press("routine-editor-cancel");
  await act(async () => sheets[0]!.choose(0));
  expect(allById("routine-editor")).toHaveLength(0);
});

it("#5864: a changed routine, new or not, asks before Cancel or a swipe throws the change away; Keep editing keeps it and Discard closes, and an unchanged one closes at once", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  await render(fixture({ admin: true }), null);
  await press("new-routine");
  expect(sheet().props.allowSwipeDismissal).toBe(true);
  await press("routine-editor-cancel");
  expect(allById("routine-editor")).toHaveLength(0);
  expect(sheets).toHaveLength(0);

  await press("new-routine");
  await typeText("routine-name", "Garden notes");
  expect(sheet().props.allowSwipeDismissal).toBe(false);
  await press("routine-editor-cancel");
  expect(sheets.map((each) => each.options)).toEqual([
    {
      title: "Discard changes?",
      message: "Your changes to this routine haven't been saved.",
      options: ["Discard", "Keep editing"],
      destructiveButtonIndex: 0,
      cancelButtonIndex: 1,
      userInterfaceStyle: "dark",
    },
  ]);
  await act(async () => sheets[0]!.choose(1));
  expect(fieldText("routine-name")).toBe("Garden notes");
  // A swipe on a sheet that can't be swiped away asks the same.
  await act(async () => sheet().props.onRequestClose());
  expect(sheets).toHaveLength(2);
  await act(async () => sheets[1]!.choose(0));
  expect(allById("routine-editor")).toHaveLength(0);

  await render(fixture({ admin: true }), initialRoutine.id);
  await press("routine-edit");
  await press("routine-editor-cancel");
  expect(allById("routine-editor")).toHaveLength(0);
  expect(sheets).toHaveLength(2);
  await press("routine-edit");
  await typeText("routine-instruction", "Summarise this week's notes.");
  await act(async () => sheet().props.onRequestClose());
  expect(sheets).toHaveLength(3);
  expect(allById("routine-editor")).toHaveLength(1);
  await act(async () => sheets[2]!.choose(0));
  expect(allById("routine-editor")).toHaveLength(0);
  expect(
    send.mock.calls.filter(([c]) => c.type === "createRoutine" || c.type === "updateRoutine"),
  ).toEqual([]);
});
