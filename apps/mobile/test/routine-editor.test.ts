import {
  createStore,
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
import { AccessibilityInfo } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDrafts, MAX_DRAFTS, type Drafts } from "../src/drafts.ts";
import { deferred, memoryStorage } from "./fixtures/waits.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { RoutineTime } from "../src/components/RoutineTime.tsx";
import { Routines } from "../src/screens/Routines.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { NATIVE_ACCENT } from "../src/components/ui.tsx";
import { VerticalBarHost } from "../src/components/VerticalBar.tsx";
import type { WindowShape } from "../src/presentation/panes.ts";

const keyboard = vi.hoisted(() => ({
  listeners: new Map<string, Set<() => void>>(),
  frame: undefined as { screenY: number } | undefined,
}));
const keyboardEvent = (event: string) =>
  act(async () => keyboard.listeners.get(event)?.forEach((update) => update()));
const screen = vi.hoisted(() => ({ fontScale: 1 }));
/** The system's action sheets shown, each with what it offers and how to choose. */
const sheets = vi.hoisted(
  () => [] as Array<{ options: Record<string, unknown>; choose: (index: number) => void }>,
);
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("../src/host/index.ts", () => ({ APP_VERSION: "0.2.4" }));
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
    sendAccessibilityEvent: vi.fn(),
  },
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => {} }),
  },
  Keyboard: {
    addListener: (event: string, listener: () => void) => {
      const listeners = keyboard.listeners.get(event) ?? new Set<() => void>();
      keyboard.listeners.set(event, listeners.add(listener));
      return { remove: () => listeners.delete(listener) };
    },
    dismiss: vi.fn(),
    metrics: () => keyboard.frame,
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
  useWindowDimensions: () => ({ fontScale: screen.fontScale, width: 390, height: 844 }),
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
  default: { View: "View" },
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
    drafts,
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

let storage: ReturnType<typeof memoryStorage>;
let drafts: Drafts;
beforeEach(() => {
  storage = memoryStorage();
  drafts = createDrafts(storage);
});

async function restart() {
  await act(async () => view?.unmount());
  view = undefined;
  await drafts.saveBeforePairing();
  drafts = createDrafts(storage);
  await drafts.ready;
}

let latest: ClawtrateState;
let view: ReactTestRenderer | undefined;
const send = vi.fn<(command: BridgeCommand) => Promise<unknown>>();
const onBack = vi.fn();
const onDeleted = vi.fn();
const onDeleteFailed = vi.fn();
const onRoutine = vi.fn();
const onTask = vi.fn();

afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  sheets.length = 0;
  vi.unstubAllGlobals();
  send.mockReset();
  onBack.mockReset();
  onDeleted.mockReset();
  onDeleteFailed.mockReset();
  onRoutine.mockReset();
  onTask.mockReset();
});

async function render(
  state: ClawtrateState,
  id: string | null = null,
  shape?: WindowShape,
  bot: Bot | null = alder,
  now = NOW,
) {
  latest = state;
  const content = createElement(
    VerticalBarHost.Provider,
    { value: { shape: shape ?? null, BarView: () => null } },
    createElement(
      ThemeContext.Provider,
      { value: themeFor("dark") },
      createElement(Routines, {
        state,
        bot,
        id,
        now,
        onBack,
        onDeleted,
        onDeleteFailed,
        onRoutine,
        onTask,
      }),
    ),
  );
  await act(async () => {
    if (view) view.update(content);
    else
      view = create(content, {
        createNodeMock: ({ type, props }) =>
          type === "Pressable" ? { testID: (props as { testID?: string }).testID } : null,
      });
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
// Typing puts the words in the system field, then tells the editor.
const typeText = async (testID: string, value: string) =>
  act(async () => {
    const field = byId(testID);
    field.props.text.set(value);
    field.props.onTextChange(value);
  });
// The system's time picker gives back a moment in this device's zone, as the phone does.
const pickTime = async (hour: number, minute: number) =>
  act(async () => byId("routine-time").props.onDateChange(new Date(2000, 0, 1, hour, minute)));
const pickerTime = () => {
  const at = byId("routine-time").props.selection as Date;
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
};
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

it("#8230: New routine brings back the chosen bot’s draft after restart only on its pairing, until Discard", async () => {
  const state = fixture();
  state.connection.pairingId = "first";
  await render(state);
  await press("new-routine");
  await typeText("routine-name", "Evening check");
  await pick("routine-bot-picker", pip.id);
  await typeText("routine-instruction", "Check the garden notes.");
  await pick("routine-when", "weekly");
  await pick("routine-day", 4);
  await pickTime(18, 25);
  await act(async () => stack().props.onPathChange(["zones"]));
  await pick("routine-tz", "Europe/Paris");
  await expand("routine-more");
  await pick("routine-target", "other");

  for (const [bot, connection] of [
    [alder, state.connection],
    [pip, { ...state.connection, gatewayId: "other" }],
    [pip, { ...state.connection, pairingId: "second" }],
  ] as const) {
    await restart();
    await render({ ...state, connection }, null, undefined, bot);
    await press("new-routine");
    expect(fieldText("routine-name")).toBe("");
  }

  await restart();
  await render(state, null, undefined, pip);
  await press("new-routine");
  expect(fieldText("routine-name")).toBe("Evening check");
  expect(fieldText("routine-instruction")).toBe("Check the garden notes.");
  expect(byId("routine-when").props.selection).toBe("weekly");
  expect(byId("routine-day").props.selection).toBe(4);
  expect(pickerTime()).toBe("18:25");
  expect(textOf(byId("routine-tz-picker"))).toContain("Europe/Paris");
  await expand("routine-more");
  expect(byId("routine-target").props.selection).toBe("other");
  expect(textOf(byId("routine-editor-draft"))).toContain("draft");
  await press("routine-editor-cancel");
  await act(async () => sheets[0]!.choose(0));
  await restart();
  await render(state, null, undefined, pip);
  await press("new-routine");
  expect(fieldText("routine-name")).toBe("");
  expect(send).not.toHaveBeenCalled();
});

it("#8230: opening New routine while the Keychain is locked restores the draft once the read succeeds", async () => {
  await render(fixture());
  await press("new-routine");
  await typeText("routine-name", "Evening check");
  await typeText("routine-instruction", "Check the garden notes.");
  let locked = true;
  const get = storage.get;
  storage.get = (key) => (locked ? Promise.reject(new Error("locked")) : get(key));
  await restart();
  await render(fixture());
  await press("new-routine");
  locked = false;
  await act(async () => drafts.reload());
  expect(fieldText("routine-name")).toBe("Evening check");
  expect(fieldText("routine-instruction")).toBe("Check the garden notes.");
  await restart();
  await render(fixture());
  await press("new-routine");
  expect(fieldText("routine-name")).toBe("Evening check");
});

it("#8230: repeated draft read failures keep the form closed to edits and saves until Try again succeeds", async () => {
  await render(fixture());
  await press("new-routine");
  await typeText("routine-name", "Evening check");
  await typeText("routine-instruction", "Check the garden notes.");
  await pickTime(19, 45);
  const get = storage.get;
  let locked = true;
  storage.get = (key) => (locked ? Promise.reject(new Error("locked")) : get(key));
  await restart();
  const write = vi.spyOn(drafts, "setRoutine");
  await render(fixture());
  await press("new-routine");
  for (let i = 0; i < 2; i++) {
    expect(textOf(byId("routine-editor"))).toContain("Couldn't read saved drafts");
    expect(allById("routine-name")).toHaveLength(0);
    expect(allById("routine-editor-save")).toHaveLength(0);
    expect(byId("routine-editor-retry").props.label).toBe("Try again");
    await press("routine-editor-retry");
  }
  expect(write).not.toHaveBeenCalled();
  locked = false;
  await press("routine-editor-retry");
  expect(fieldText("routine-name")).toBe("Evening check");
  expect(pickerTime()).toBe("19:45");
  await typeText("routine-name", "Garden");
  expect(off("routine-editor-save")).toBe(false);
  await restart();
  await render(fixture());
  await press("new-routine");
  expect(fieldText("routine-name")).toBe("Garden");
  expect(fieldText("routine-instruction")).toBe("Check the garden notes.");
});

it("#8230: an interrupted edit that still reads unchanged can be saved again with the original guard", async () => {
  const routine = { ...initialRoutine, change: "first" };
  const state = fixture({ routines: [routine] });
  state.connection.routineGuards = true;
  const pending = deferred<unknown>();
  send.mockImplementation(async (command) => {
    if (command.type === "updateRoutine") return pending.promise;
    if (command.type === "checkRoutineUpdate") return { status: "unchanged" };
    return EMPTY_RUNS;
  });
  await render(state, routine.id);
  await press("routine-edit");
  await typeText("routine-name", "Garden notes");
  await press("routine-editor-save");
  await restart();
  await render(state, routine.id);
  await press("routine-edit");
  await press("routine-editor-check");
  await press("routine-editor-save-again");
  const updates = send.mock.calls.filter(([command]) => command.type === "updateRoutine");
  expect(updates).toHaveLength(2);
  expect(updates[1]).toEqual(updates[0]);
  expect(updates[1]![0]).toMatchObject({
    expected: { change: "first" },
    edit: { name: "Garden notes" },
  });
  await act(async () => pending.resolve({ status: "saved", routine }));
  await restart();
  await render(state, routine.id);
  await press("routine-edit");
  expect(fieldText("routine-name")).toBe(routine.name);
});

it("#8230: a delayed success after Save as a new routine clears the pending creation", async () => {
  const routine = { ...initialRoutine, canRecreate: true };
  const pending = deferred<unknown>();
  send.mockImplementation(async (command) => {
    if (command.type === "createRoutine") return pending.promise;
    if (command.type === "readRoutine") return null;
    return EMPTY_RUNS;
  });
  await render(fixture({ routines: [routine] }), routine.id);
  await press("routine-edit");
  await typeText("routine-name", "Garden notes");
  await render(fixture({ routines: [] }), routine.id);
  await press("routine-editor-recreate");
  expect(title()).toBe("New routine");
  await act(async () => pending.resolve({ status: "saved", routine: { ...routine, id: "new" } }));
  await restart();
  await render(fixture());
  await press("new-routine");
  expect(fieldText("routine-name")).toBe("");
  expect(allById("routine-editor-unknown")).toHaveLength(0);
});

it("#8230: a restored edit keeps its version guard, files and Your version until saved", async () => {
  const files = [{ id: "notes", name: "notes.txt", type: "text/plain", size: 10 }];
  const first = { ...initialRoutine, files, change: "c1" };
  const second = { ...first, change: "c2" };
  const state = fixture({ routines: [second] });
  state.connection.routineGuards = true;
  send.mockImplementation(async (command) =>
    command.type === "updateRoutine" ? { status: "saved", routine: second } : EMPTY_RUNS,
  );
  await render(fixture({ routines: [first] }), first.id);
  await press("routine-edit");
  await typeText("routine-instruction", "Check the notes.");
  await restart();
  await render(state, first.id);
  await press("routine-edit");
  expect(fieldText("routine-instruction")).toBe("Check the notes.");
  expect(allById("routine-editor-save")).toHaveLength(0);
  await press("routine-editor-show-theirs");
  await restart();
  await render(state, first.id);
  await press("routine-edit");
  await expand("routine-your-version");
  await press("routine-use-mine");
  await press("routine-editor-save");
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "updateRoutine",
      expected: expect.objectContaining({ change: "c2" }),
      edit: expect.objectContaining({ text: "Check the notes.", files }),
    }),
  );
  await restart();
  await render(state, first.id);
  await press("routine-edit");
  expect(allById("routine-editor-draft")).toHaveLength(0);
  expect(fieldText("routine-instruction")).toBe(first.text);
});

it("#8230: a create without an answer comes back for Check now with the same key and clears on confirmation", async () => {
  send.mockImplementation(async (command) => {
    if (command.type === "createRoutine") return { status: "unknown", error: "No answer." };
    if (command.type === "checkRoutineCreate")
      return { status: "matches", routine: initialRoutine };
    return EMPTY_RUNS;
  });
  await render(fixture());
  await press("new-routine");
  await typeText("routine-name", initialRoutine.name);
  await typeText("routine-instruction", initialRoutine.text);
  await press("routine-editor-save");
  const create = send.mock.calls[0]![0];
  if (create.type !== "createRoutine") throw new Error("Expected a create");
  await restart();
  await render(fixture());
  await press("new-routine");
  expect(fieldText("routine-name")).toBe(initialRoutine.name);
  expect(allById("routine-editor-save")).toHaveLength(0);
  expect(send).toHaveBeenCalledTimes(1);
  await press("routine-editor-check");
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ type: "checkRoutineCreate", key: create.key }),
  );
  await restart();
  await render(fixture());
  await press("new-routine");
  expect(fieldText("routine-name")).toBe("");
});

it("#8230: deleting a routine forgets only its edit and removing the computer forgets the rest", async () => {
  const other = { ...initialRoutine, id: "other" };
  const state = fixture({ routines: [initialRoutine, other] });
  send.mockImplementation(async (command) =>
    command.type === "removeRoutine" ? { status: "removed" } : EMPTY_RUNS,
  );
  for (const item of state.routines.routines) {
    await render(state, item.id);
    await press("routine-edit");
    await typeText("routine-name", item.id);
    await restart();
  }
  await render(state, other.id);
  await press("routine-delete");
  await press("routine-delete-confirm");
  await restart();
  await render(state, other.id);
  await press("routine-edit");
  expect(fieldText("routine-name")).toBe(other.name);
  await restart();
  await render(state, initialRoutine.id);
  await press("routine-edit");
  expect(fieldText("routine-name")).toBe(initialRoutine.id);
  await drafts.forgetGateway(state.connection.gatewayId!);
  await restart();
  await render(state, initialRoutine.id);
  await press("routine-edit");
  expect(fieldText("routine-name")).toBe(initialRoutine.name);
});

it("#8230: only the newest routine drafts survive restart and a partial list cannot delete them", async () => {
  const state = fixture();
  send.mockResolvedValue(EMPTY_RUNS);
  await render(state, initialRoutine.id);
  await press("routine-edit");
  await typeText("routine-name", "Garden notes");
  const place = {
    gatewayId: state.connection.gatewayId,
    pairingId: state.connection.pairingId,
    botId: alder.id,
    id: initialRoutine.id,
  };
  const form = drafts.routine(place)!;
  for (let i = 0; i < MAX_DRAFTS; i++) drafts.setRoutine({ ...place, id: String(i) }, form);
  await restart();
  expect(drafts.routine(place)).toBeUndefined();
  const newest = { ...place, id: String(MAX_DRAFTS - 1) };
  const list = { ...state.routines, listedOn: state.connection.hello, omitted: 1 };
  const client = createStore({ ...state, routines: list });
  drafts = createDrafts(storage, client);
  await drafts.ready;
  expect(drafts.routine(newest)?.draft.name).toBe("Garden notes");
  client.set({ ...state, routines: { ...list, omitted: 0 } });
  await restart();
  expect(drafts.routine(newest)).toBeUndefined();
});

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

it("#8312: Routines for all bots makes one for the default bot, or for the bot chosen in the form", async () => {
  const created = makeRoutine({ id: "r-new", agentId: pip.id });
  send.mockImplementation(async ({ type }) =>
    type === "createRoutine" ? { status: "saved", routine: created } : EMPTY_RUNS,
  );
  await render({ ...fixture({ routines: [] }), bots: [] }, null, undefined, null);
  expect([...allById("new-routine"), ...allById("new-routine-empty")]).toHaveLength(0);
  const state = { ...fixture({ routines: [] }), bots: [pip, alder], showGatewayBot: true };
  await render(state, null, undefined, null);
  expect(allById("new-routine-empty")).toHaveLength(1);
  await press("new-routine");
  expect(byId("routine-bot-picker").props.selection).toBe(alder.id);
  await pick("routine-bot-picker", pip.id);
  await typeText("routine-name", "Evening check");
  await typeText("routine-instruction", "Check the garden notes.");
  await press("routine-editor-save");
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "createRoutine",
      input: expect.objectContaining({ botId: pip.id }),
    }),
  );
  // It opens in the list it was made from, not in that bot's own.
  expect(onRoutine).toHaveBeenCalledWith(created.id);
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

it("#8449: editing an interval keeps the next half hour the engine scheduled", async () => {
  const now = new Date(2027, 2, 13, 9, 24).getTime();
  const routine = makeRoutine({
    schedule: { kind: "every", everyMs: 30 * 60_000 },
    state: { nextRunAtMs: now + 6 * 60_000 },
  });
  send.mockResolvedValue(EMPTY_RUNS);
  await render(fixture({ routines: [routine] }), routine.id, undefined, alder, now);
  await press("routine-edit");
  expect(textOf(byId("routine-preview"))).toMatch(/Next: Sat Mar 13, 9:30\sAM/u);
});

it("#9444: editing a paused routine promises no run, as saving leaves it paused", async () => {
  const routine = makeRoutine({ enabled: false, state: {} });
  send.mockResolvedValue(EMPTY_RUNS);
  await render(fixture({ routines: [routine] }), routine.id);
  await press("routine-edit");
  expect(textOf(byId("routine-preview"))).toBe("Paused. It won't run until resumed.");
});

it("#9444: a form left open past its time names the next run still to come", async () => {
  const opened = Date.parse("2026-11-16T12:50Z");
  const routine = makeRoutine({ state: { nextRunAtMs: opened + 10 * 60_000 } });
  const state = fixture({ routines: [routine] });
  send.mockResolvedValue(EMPTY_RUNS);
  await render(state, routine.id, undefined, alder, opened);
  await press("routine-edit");
  expect(textOf(byId("routine-preview"))).toMatch(/Next: Mon Nov 16, 8:00\sAM/u);
  await render(state, routine.id, undefined, alder, opened + 75 * 60_000);
  expect(textOf(byId("routine-preview"))).toMatch(/Next: Tue Nov 17, 8:00\sAM/u);
});

it("#8449: the engine runs a daily 2:30 routine at 3:30 on the Sunday the clocks go forward", async () => {
  const now = Date.parse("2027-03-13T17:00Z");
  const routine = makeRoutine({
    schedule: { kind: "cron", expr: "30 2 * * *", tz: "America/New_York" },
    state: { nextRunAtMs: Date.parse("2027-03-14T07:30Z") },
  });
  send.mockResolvedValue(EMPTY_RUNS);
  await render(fixture({ routines: [routine] }), routine.id, undefined, alder, now);
  await press("routine-edit");
  expect(textOf(byId("routine-preview"))).toMatch(/Next: Sun Mar 14, 3:30\sAM/u);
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

it("#7172: Save again keeps the unanswered create's key until the entry changes", async () => {
  const keys: string[] = [];
  send.mockImplementation(async (command) => {
    if (command.type === "createRoutine") {
      keys.push(command.key);
      return keys.length === 1
        ? { status: "unknown", error: "No answer." }
        : { status: "not-sent", reason: "offline" };
    }
    if (command.type === "checkRoutineCreate") return { status: "missing" };
    return EMPTY_RUNS;
  });

  await render(fixture());
  await press("new-routine");
  await typeText("routine-name", "Garden");
  await typeText("routine-instruction", "Check the garden notes.");
  await press("routine-editor-save");
  await press("routine-editor-check");
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ type: "checkRoutineCreate", key: keys[0], reuseKey: true }),
  );
  await press("routine-editor-save-again");
  await press("routine-editor-save");
  expect(keys).toEqual([keys[0], keys[0], keys[0]]);
  await pick("routine-bot-picker", pip.id);
  await press("routine-editor-save");
  expect(keys).toHaveLength(4);
  expect(keys[3]).not.toBe(keys[0]);
  await typeText("routine-instruction", "Check the greenhouse too.");
  await press("routine-editor-save");
  expect(keys).toHaveLength(5);
  expect(keys[4]).not.toBe(keys[3]);
});

it("#9317: the time is locked with the other fields until an unanswered save is settled", async () => {
  send.mockImplementation(async (command) =>
    command.type === "createRoutine" ? { status: "unknown", error: "No answer." } : EMPTY_RUNS,
  );
  await render(fixture());
  await press("new-routine");
  await typeText("routine-name", "Garden");
  await typeText("routine-instruction", "Check the garden notes.");
  const editable = () => view!.root.findByType(RoutineTime).props.editable;
  expect(editable()).toBe(true);
  await press("routine-editor-save");
  expect(editable()).toBe(false);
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
  await pickTime(9, 30);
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
  expect(pickerTime()).toBe("09:30");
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

it("#6427: what the person typed stays under Your version through two changes made elsewhere, with what they typed on the version shown", async () => {
  const at = (minute: number, change: string) => ({
    ...makeRoutine({
      schedule: { kind: "cron", expr: `${minute} 8 * * *`, tz: "America/New_York" },
    }),
    change,
  });
  const [first, second, third] = [at(25, "c1"), at(30, "c2"), at(47, "c3")];
  send.mockImplementation(async (command) =>
    command.type === "updateRoutine" ? { status: "conflict", current: second } : EMPTY_RUNS,
  );
  await render(fixture({ admin: true, routines: [first] }), first.id);
  await press("routine-edit");
  await pickTime(8, 40);
  await press("routine-editor-save");
  await render(fixture({ admin: true, routines: [second] }), first.id);
  await press("routine-editor-show-theirs");
  expect(pickerTime()).toBe("08:30");
  await typeText("routine-name", "Morning notes, mine");

  // Changed again elsewhere, and shown again.
  await render(fixture({ admin: true, routines: [third] }), first.id);
  await press("routine-editor-show-theirs");
  expect(pickerTime()).toBe("08:47");
  expect(fieldText("routine-name")).toBe("Morning notes");
  await expand("routine-your-version");
  expect(textOf(byId("routine-your-version"))).toContain("Morning notes, mine");
  expect(textOf(byId("routine-your-version"))).toContain("8:40");
  await press("routine-use-mine");
  expect(pickerTime()).toBe("08:40");
  expect(fieldText("routine-name")).toBe("Morning notes, mine");
});

it("#8240: Delete goes at once, forgets the draft and offers Undo for the receipt, not the edit", async () => {
  const item = { ...initialRoutine, change: "edit" };
  const state = fixture({ routines: [item] });
  state.connection.routineRestore = state.connection.routineGuards = true;
  send.mockResolvedValue(EMPTY_RUNS);
  await render(state, item.id);
  await press("routine-edit");
  await typeText("routine-name", "Unsent");
  await restart();
  await render(state, item.id);
  const reply = deferred<unknown>();
  send.mockReturnValueOnce(reply.promise);
  const start = Date.now();
  const remove = byId("routine-delete").props.onPress;
  await act(async () => {
    remove({ nativeEvent: {} });
    remove({ nativeEvent: {} });
  });
  expect(allById("routine-delete-sheet")).toHaveLength(0);
  expect(send.mock.calls.filter(([c]) => c.type === "removeRoutine")).toEqual([
    [
      {
        type: "removeRoutine",
        id: item.id,
        ifChange: "edit",
        listedOn: 4,
        stamp: { gatewayId: "engine-alder", target: 7 },
      },
    ],
  ]);
  await act(async () => reply.resolve({ status: "removed", restorable: true, change: "delete" }));
  expect(onDeleted).toHaveBeenCalledExactlyOnceWith({
    id: item.id,
    change: "delete",
    bot: alder.name,
    name: item.name,
    stamp: { gatewayId: "engine-alder", target: 7 },
    until: expect.any(Number),
  });
  expect(onDeleted.mock.calls[0]![0].until).toBeGreaterThanOrEqual(start + 3_600_000);
  expect(onBack).toHaveBeenCalledTimes(1);
  await restart();
  await render(state, item.id);
  await press("routine-edit");
  expect(fieldText("routine-name")).toBe(item.name);
});

it("#8240: an unanswered Delete survives reconnect and Check now stays on the same computer", async () => {
  const routine = { ...initialRoutine, change: "original" };
  const state = fixture({ routines: [routine] });
  state.connection.routineRestore = state.connection.routineGuards = true;
  send.mockResolvedValue(EMPTY_RUNS);
  await render(state, routine.id);
  const reply = deferred<unknown>();
  send.mockReturnValueOnce(reply.promise);
  await press("routine-delete");
  await render(
    { ...state, connection: { ...state.connection, status: "disconnected", canManage: false } },
    routine.id,
  );
  await act(async () => reply.reject(new Error("No reply.")));
  expect(textOf(byId("routine-delete-check"))).toContain("didn't answer");
  const back = {
    ...state,
    connection: { ...state.connection, connectedAt: NOW + 1, hello: 5 },
    routines: { ...state.routines, listedOn: 5 },
  };
  await render(back, routine.id);
  const check = byId("routine-delete-check-button").props.onPress;
  send.mockResolvedValueOnce({ ...routine, change: "updated", name: "Updated" });
  await press("routine-delete-check-button");
  expect(send).toHaveBeenLastCalledWith({
    type: "readRoutine",
    id: routine.id,
    stamp: { gatewayId: "engine-alder", target: 7 },
  });
  expect(textOf(byId("routine-delete-title"))).toContain(routine.name);
  send.mockResolvedValueOnce({ status: "unknown" });
  await press("routine-delete-confirm");
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "removeRoutine",
      id: routine.id,
      ifChange: routine.change,
      listedOn: 5,
    }),
  );
  await render({ ...back, connection: { ...back.connection, target: 8 } }, routine.id);
  expect(allById("routine-delete-sheet")).toHaveLength(0);
  const calls = send.mock.calls.length;
  await act(async () => check({ nativeEvent: {} }));
  expect(send).toHaveBeenCalledTimes(calls);
});

it.each([
  ["Couldn't delete it. No longer allowed.", { status: "refused", error: "No longer allowed." }],
  ["This Mac didn't answer. This routine may have been deleted.", { status: "unknown" }],
  [
    "This routine changed. Check it before deleting it.",
    { status: "conflict", current: { ...initialRoutine, change: "new" } },
  ],
])(
  "#8954: deleted at once, a sheet that opens to say “%s” says it once it is up, after its focus, and again for the same answer",
  async (words, result) => {
    const said = vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
    const focus = vi.mocked(AccessibilityInfo.sendAccessibilityEvent);
    const state = fixture();
    state.connection.routineRestore = state.connection.routineGuards = true;
    send.mockResolvedValue(EMPTY_RUNS);
    await render(state, initialRoutine.id);
    said.mockClear();
    focus.mockClear();
    send.mockResolvedValueOnce(result);
    await press("routine-delete");
    expect(said).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
    await act(async () => view!.root.findByType(nativeType("Modal")).props.onShow());
    expect(said.mock.calls).toEqual([[words, { queue: true }]]);
    if (result.status === "conflict")
      expect(focus.mock.invocationCallOrder[0]).toBeLessThan(said.mock.invocationCallOrder[0]!);
    if (result.status === "unknown") return;
    const again = deferred<unknown>();
    send.mockReturnValueOnce(again.promise);
    await press("routine-delete-confirm");
    await act(async () => again.resolve(result));
    expect(said.mock.calls.map(([each]) => each)).toEqual([words, words]);
  },
);

it("#8240: Delete again checks the original guard before asking about changed instructions", async () => {
  const routine = { ...initialRoutine, change: "original" };
  const current = { ...routine, change: "updated", text: "Read next week's notes." };
  const state = fixture({ routines: [routine] });
  state.connection.routineRestore = state.connection.routineGuards = true;
  send.mockResolvedValue(EMPTY_RUNS);
  await render(state, routine.id);
  send.mockResolvedValueOnce({ status: "unknown" });
  await press("routine-delete");
  send.mockResolvedValueOnce(current);
  await press("routine-delete-check-button");
  send.mockImplementationOnce(async (command) =>
    command.type === "removeRoutine" && command.ifChange === current.change
      ? { status: "removed" }
      : { status: "conflict", current },
  );
  await press("routine-delete-confirm");
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "removeRoutine", ifChange: routine.change }),
  );
  expect(textOf(byId("routine-delete-changed"))).toContain("This routine changed.");
  send.mockResolvedValueOnce({ status: "removed" });
  await press("routine-delete-confirm");
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "removeRoutine", ifChange: current.change }),
  );
});

it.each([
  [{ status: "refused", error: "No longer allowed." }, "Couldn't delete it. No longer allowed."],
  [{ status: "unknown" }, "This Mac didn't answer. This routine may have been deleted."],
] as const)(
  "#8240: after Back a late %j gets a line outside the routine page",
  async (result, line) => {
    const state = fixture();
    state.connection.routineRestore = true;
    send.mockResolvedValue(EMPTY_RUNS);
    await render(state, initialRoutine.id);
    const reply = deferred<unknown>();
    send.mockReturnValueOnce(reply.promise);
    await press("routine-delete");
    await act(async () => view!.unmount());
    view = undefined;
    await act(async () => reply.resolve(result));
    expect(onDeleteFailed).toHaveBeenCalledExactlyOnceWith(
      { gatewayId: "engine-alder", target: 7 },
      initialRoutine.name,
      line,
    );
    expect(onDeleted).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
  },
);

it("#8240: a refusal after losing permission is shown without offering a second Delete", async () => {
  const state = fixture();
  state.connection.routineRestore = true;
  send.mockResolvedValue(EMPTY_RUNS);
  await render(state, initialRoutine.id);
  const reply = deferred<unknown>();
  send.mockReturnValueOnce(reply.promise);
  await press("routine-delete");
  await render(
    { ...state, connection: { ...state.connection, canManage: false } },
    initialRoutine.id,
  );
  await act(async () => reply.resolve({ status: "refused", error: "No longer allowed." }));
  expect(textOf(byId("routine-delete-error"))).toContain("No longer allowed.");
  expect(allById("routine-delete-confirm")).toHaveLength(0);
  await press("routine-delete-cancel");
  expect(allById("routine-delete-sheet")).toHaveLength(0);
});

it("#8240: two different rows can delete together, and one success leaves the other's question open", async () => {
  const other = { ...initialRoutine, id: "other", name: "Other" };
  const state = fixture({ routines: [initialRoutine, other] });
  state.connection.routineRestore = true;
  await render(state);
  const first = deferred<unknown>();
  const second = deferred<unknown>();
  send.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const buttons = view!.root
    .findAllByType(nativeType("ContextMenu.Items"))
    .map((menu) => menu.findByProps({ label: "Delete" }).props.onPress);
  await act(async () => {
    buttons[0]({ nativeEvent: {} });
    buttons[0]({ nativeEvent: {} });
    buttons[1]({ nativeEvent: {} });
  });
  expect(send.mock.calls.map(([c]) => c.type === "removeRoutine" && c.id).sort()).toEqual(
    [other.id, initialRoutine.id].sort(),
  );
  await act(async () => first.resolve({ status: "unknown" }));
  await act(async () => second.resolve({ status: "removed", restorable: true, change: "removed" }));
  expect(onDeleted).toHaveBeenCalledTimes(1);
  expect(textOf(byId("routine-delete-check"))).toContain("didn't answer");
});

it("#8240: a changed routine asks again, and an unanswered delete can be checked without inventing an Undo", async () => {
  const state = fixture();
  state.connection.routineRestore = state.connection.routineGuards = true;
  send.mockResolvedValue(EMPTY_RUNS);
  await render(state, initialRoutine.id);
  send.mockResolvedValueOnce({
    status: "conflict",
    current: { ...initialRoutine, change: "new", name: "Updated" },
  });
  await press("routine-delete");
  expect(textOf(byId("routine-delete-changed"))).toContain("This routine changed.");
  expect(textOf(byId("routine-delete-title"))).toContain("Updated");
  expect(textOf(byId("routine-delete-body"))).not.toContain("can't show");
  send.mockResolvedValueOnce({ status: "unknown", error: "No reply." });
  await press("routine-delete-confirm");
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "removeRoutine", ifChange: "new" }),
  );
  send.mockResolvedValueOnce(null);
  await press("routine-delete-check-button");
  expect(onBack).toHaveBeenCalledTimes(1);
  expect(onDeleted).not.toHaveBeenCalled();
});

it("#8240: an older engine asks first and a deletion without a receipt has no Undo", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  await render(fixture(), initialRoutine.id);
  await press("routine-delete");
  expect(allById("routine-delete-sheet")).toHaveLength(1);
  send.mockResolvedValueOnce({ status: "removed" });
  await press("routine-delete-confirm");
  expect(onDeleted).not.toHaveBeenCalled();
  const state = fixture();
  state.connection.routineRestore = true;
  await render(state, initialRoutine.id);
  send.mockResolvedValueOnce({ status: "removed", restorable: true });
  await press("routine-delete");
  expect(onBack).toHaveBeenCalledTimes(2);
  expect(onDeleted).not.toHaveBeenCalled();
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

it("#6427: Delete is held to the version the sheet showed, and one changed since is asked about again with its new name", async () => {
  vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions).mockClear();
  vi.mocked(AccessibilityInfo.sendAccessibilityEvent).mockClear();
  const shown = { ...initialRoutine, change: "change-1" };
  const renamed = { ...shown, name: "Evening notes", change: "change-2" };
  send.mockImplementation(async (command) => {
    if (command.type !== "removeRoutine") return EMPTY_RUNS;
    return command.ifChange === shown.change
      ? { status: "conflict", current: renamed }
      : { status: "removed" };
  });
  const state = fixture({ admin: true, routines: [shown] });
  await render({ ...state, connection: { ...state.connection, routineGuards: true } }, shown.id);
  await press("routine-delete");
  expect(AccessibilityInfo.sendAccessibilityEvent).not.toHaveBeenCalled();
  await act(async () => view!.root.findByType(nativeType("Modal")).props.onShow());
  await press("routine-delete-confirm");

  // Kept, and nothing says it was deleted: the sheet asks again about the routine as it is now.
  expect(allById("routine-delete-sheet")).toHaveLength(1);
  expect(textOf(byId("routine-delete-changed"))).toBe(
    "This routine changed. Check it before deleting it.",
  );
  expect(textOf(allById("routine-delete-title")[0]!)).toBe("Delete Evening notes?");
  expect(vi.mocked(AccessibilityInfo.sendAccessibilityEvent).mock.calls).toEqual([
    [{ testID: "routine-delete-cancel" }, "focus"],
  ]);
  expect(onBack).not.toHaveBeenCalled();
  // #8954: VoiceOver, moved to Cancel, hears why.
  expect(vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions).mock.calls).toEqual([
    ["This routine changed. Check it before deleting it.", { queue: true }],
  ]);

  // Only a new press deletes it, held to the version it asked about.
  await press("routine-delete-confirm");
  const removes = send.mock.calls.flatMap(([c]) => (c.type === "removeRoutine" ? [c] : []));
  expect(removes.map((each) => each.ifChange)).toEqual(["change-1", "change-2"]);
  expect(allById("routine-delete-sheet")).toHaveLength(0);
  expect(AccessibilityInfo.announceForAccessibilityWithOptions).toHaveBeenCalledWith(
    "Deleted Evening notes",
    { queue: true },
  );
  expect(onBack).toHaveBeenCalledTimes(1);
});

it("#6427: on an engine that doesn't know guards, Delete sends none and deletes as before", async () => {
  send.mockImplementation(async (command) =>
    command.type === "removeRoutine" ? { status: "removed" } : EMPTY_RUNS,
  );
  const shown = { ...initialRoutine, change: "change-1" };
  await render(fixture({ admin: true, routines: [shown] }), shown.id);
  await press("routine-delete");
  await press("routine-delete-confirm");
  expect(send.mock.calls.filter(([c]) => c.type === "removeRoutine")).toEqual([
    [
      {
        type: "removeRoutine",
        id: shown.id,
        listedOn: 4,
        stamp: { gatewayId: "engine-alder", target: 7 },
      },
    ],
  ]);
  expect(onBack).toHaveBeenCalledTimes(1);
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

it("#8285: the instruction fits whole lines above the keyboard and expands on blur without losing the draft", async () => {
  await render(fixture({ routines: [] }));
  await press("new-routine");
  const field = () => byId("routine-instruction").props;
  const text = "Water the garden.\n".repeat(12);
  const padding = () => modifierOf(byId("routine-editor").props, "padding");
  const move = (screenY: number) => {
    keyboard.frame = { screenY };
    return keyboardEvent("keyboardWillChangeFrame");
  };
  const measure = (y: number, height: number) => {
    const sample = view!.root
      .findByType(nativeType("Background.Content"))
      .findByType(nativeType("Text"));
    const layout = modifierOf(sample.props, "onGeometryChange") as (frame: {
      y: number;
      height: number;
    }) => void;
    layout({ y, height });
  };
  await act(async () => {
    keyboard.frame = { screenY: 498 };
    const form = modifierOf(byId("routine-editor").props, "onGeometryChange") as (frame: {
      y: number;
      height: number;
    }) => void;
    form({ y: 132, height: 400 });
    measure(402, 262);
    field().onFocusChange(true);
  });
  await typeText("routine-instruction", text);
  expect(padding()).toEqual({ bottom: 34 });
  expect(modifierOf(field(), "lineLimit")).toEqual({ min: 4, max: 4 });
  await move(812);
  expect(padding()).toEqual({ bottom: 34 });
  await keyboardEvent("keyboardDidChangeFrame");
  expect(padding()).toEqual({ bottom: 0 });
  expect(modifierOf(field(), "lineLimit")).toEqual({ min: 12, max: 12 });
  await act(async () => measure(615, 745));
  expect(modifierOf(field(), "lineLimit")).toEqual({ min: 3, max: 3 });
  await act(async () => measure(790, 745));
  expect(modifierOf(field(), "lineLimit")).toEqual({ min: 1, max: 1 });
  await move(498);
  expect(padding()).toEqual({ bottom: 0 });
  await keyboardEvent("keyboardDidChangeFrame");
  expect(padding()).toEqual({ bottom: 34 });
  await act(async () => field().onFocusChange(false));
  keyboard.frame = undefined;
  await keyboardEvent("keyboardDidHide");
  expect(padding()).toEqual({ bottom: 0 });
  expect(modifierOf(field(), "lineLimit")).toEqual({ min: 3, max: 12 });
  expect(fieldText("routine-instruction")).toBe(text);
  keyboard.frame = { screenY: 498 };
  await keyboardEvent("keyboardDidShow");
  expect(padding()).toEqual({ bottom: 34 });
  keyboard.frame = undefined;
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
  expect(byId("routine-time").props.title).toBe("At");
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
  expect(pickerTime()).toBe("08:00");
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
        reuseKey: true,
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

it("#6387: the system's time picker shows a routine's time and saves the one picked as the same HH:MM", async () => {
  send.mockImplementation(async (command) =>
    command.type === "updateRoutine" ? { status: "saved", routine: initialRoutine } : EMPTY_RUNS,
  );
  await render(fixture(), initialRoutine.id);
  await press("routine-edit");
  const picker = () => byId("routine-time");
  // The phone's own picker, in its 12- or 24-hour clock, its label kept for VoiceOver.
  expect(picker().type).toBe(nativeType("DatePicker"));
  expect(picker().props.displayedComponents).toEqual(["hourAndMinute"]);
  expect(picker().props.modifiers).toContainEqual({ modifier: "labelsHidden", args: [] });
  expect(tree()).not.toContain("24-hour");
  expect(pickerTime()).toBe("08:00");
  await pickTime(7, 5);
  expect(pickerTime()).toBe("07:05");
  expect(byId("routine-time-scale").props.accessibilityValue.text).toBe("07:05");
  await press("routine-editor-save");
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "updateRoutine",
      edit: expect.objectContaining({
        schedule: expect.objectContaining({ expr: "5 7 * * 1-5", tz: "America/New_York" }),
      }),
    }),
  );
});

it("#6387: the time scale's labels follow the phone's 12- or 24-hour clock", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  const options = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
  const clock = (hour12: boolean) =>
    options.mockImplementation(function (this: Intl.DateTimeFormat) {
      return { ...real.call(this), hour12 };
    });
  const open = async (fontScale: number) => {
    if (view) await act(async () => view!.unmount());
    view = undefined;
    screen.fontScale = fontScale;
    await render(fixture(), initialRoutine.id);
    await press("routine-edit");
    await act(async () =>
      byId("routine-time-scale").props.onLayout({ nativeEvent: { layout: { width: 352 } } }),
    );
  };
  const labels = () =>
    byId("routine-time-scale")
      .findAll((node) => node.type === nativeType("Text"))
      .map(textOf);
  try {
    clock(true);
    await open(1);
    expect(labels()).toEqual(["12 AM", "6 AM", "Noon", "6 PM", "12 AM"]);
    await open(3.1);
    expect(labels()).toEqual(["12 AM", "Noon", "12 AM"]);
    clock(false);
    await open(3.1);
    expect(labels()).toEqual(["00", "06", "12", "18", "24"]);
    await open(1);
    expect(labels()).toEqual(["00", "06", "12", "18", "24"]);
  } finally {
    options.mockRestore();
    screen.fontScale = 1;
  }
});

it("#3293: sliding previews a time, cancel restores the exact minute and VoiceOver adjusts it by a quarter hour", async () => {
  send.mockImplementation(async (command) =>
    command.type === "updateRoutine" ? { status: "saved", routine: initialRoutine } : EMPTY_RUNS,
  );
  await render(fixture(), initialRoutine.id);
  await press("routine-edit");
  await pickTime(8, 17);
  const scale = () => byId("routine-time-scale").props;
  const time = () => scale().accessibilityValue.text;
  const adjust = (actionName: string) =>
    act(async () => scale().onAccessibilityAction({ nativeEvent: { actionName } }));
  await act(async () => scale().onLayout({ nativeEvent: { layout: { width: 352 } } }));
  expect(time()).toBe("08:17");
  expect(pickerTime()).toBe("08:17");
  const { pan, tap } = view!.root.findByType(nativeType("GestureDetector")).props.gesture;
  vi.mocked(selectionAsync).mockClear();
  const preview = textOf(byId("routine-preview"));
  await act(async () => pan.onActivate({ x: 176 }));
  expect(pickerTime()).toBe("12:00");
  expect(time()).toBe("08:17");
  expect(textOf(byId("routine-preview"))).toBe(preview);
  await act(async () => pan.onUpdate({ x: 177 }));
  expect(selectionAsync).toHaveBeenCalledTimes(1);
  for (let step = 0; step < 96; step++) {
    await act(async () => pan.onUpdate({ x: 16 + (320 * step) / 96 }));
    const minutes = step * 15;
    const expected = new Date(minutes * 60_000).toISOString().slice(11, 16);
    expect(pickerTime()).toBe(expected);
  }
  await act(async () => pan.onDeactivate({ canceled: true }));
  expect(pickerTime()).toBe("08:17");
  await adjust("increment");
  expect(time()).toBe("08:30");
  await pickTime(8, 17);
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
  await pickTime(23, 59);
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

const foldedDuo: WindowShape = {
  width: 382,
  height: 644,
  hasHinge: true,
  sizeClass: "compact",
  verticalBarEdge: "none",
  safeArea: { top: 24, bottom: 20, left: 0, right: 0 },
  regions: [],
};

it("#3473: on the folded Duo only, the sheet gets a new stack when the keyboard hides, on the same page", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  for (const shape of [undefined, foldedDuo]) {
    if (view) await act(async () => view!.unmount());
    view = undefined;
    await render(fixture({ admin: true }), null, shape);
    await press("new-routine");
    await act(async () => stack().props.onPathChange(["zones"]));
    const before = stack();
    await keyboardEvent("keyboardDidHide");
    expect(stack() === before).toBe(shape === undefined);
    expect(stack().props.path).toEqual(["zones"]);
  }
});

it("#8997: Return in a new routine’s Name goes to Instruction, and the folded Duo’s new stack waits until its keyboard hides", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  await render(fixture({ admin: true }), null, foldedDuo);
  await press("new-routine");
  const focus = vi.fn(async () => {});
  byId("routine-instruction").props.ref.current = { focus };
  const before = stack();
  await act(async () => (modifierOf(byId("routine-name").props, "onSubmit") as () => void)());
  expect(focus).toHaveBeenCalledOnce();
  await keyboardEvent("keyboardDidHide");
  expect(stack()).toBe(before);
  await keyboardEvent("keyboardDidShow");
  await keyboardEvent("keyboardDidHide");
  expect(stack()).not.toBe(before);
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

it("#8193: after deletion Cancel, swipe and Close ask before discarding an edit, even when it can't be recreated", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  const routine = { ...initialRoutine, canRecreate: false };
  await render(fixture({ routines: [routine] }), routine.id);
  await press("routine-edit");
  await typeText("routine-name", "Garden notes");
  const state = fixture({ routines: [] });
  state.routines.removed = { id: routine.id, ranOnce: false, runAt: null };
  await render(state, routine.id);
  expect(allById("routine-editor-recreate")).toHaveLength(0);
  expect(sheet().props.allowSwipeDismissal).toBe(false);
  await press("routine-editor-cancel");
  expect(sheets[0]?.options.title).toBe("Discard changes?");
  await act(async () => sheets[0]!.choose(1));
  await act(async () => sheet().props.onRequestClose());
  await act(async () => sheets[1]!.choose(1));
  expect(fieldText("routine-name")).toBe("Garden notes");
  const close = byId("routine-editor-deleted").findByProps({ label: "Close" });
  await act(async () => close.props.onPress({ nativeEvent: {} }));
  expect(sheets[2]?.options.title).toBe("Discard changes?");
  await act(async () => sheets[2]!.choose(0));
  expect(allById("routine-editor")).toHaveLength(0);
});

it("#8193: Save as a new routine shows how many files go with the edits and sends those files", async () => {
  const files = ["one", "two"].map((id) => ({ id, name: id, type: "text/plain", size: 10 }));
  const routine = { ...initialRoutine, canRecreate: true, files };
  send.mockImplementation(async (command) => {
    if (command.type === "readRoutine") return null;
    if (command.type === "createRoutine")
      return { status: "saved", routine: { ...routine, id: "new" } };
    return EMPTY_RUNS;
  });
  await render(fixture({ routines: [routine] }), routine.id);
  await press("routine-edit");
  await typeText("routine-name", "Garden notes");
  await render(fixture({ routines: [] }), routine.id);
  expect(textOf(byId("routine-editor-deleted"))).toContain("The new routine will include 2 files.");
  await press("routine-editor-cancel");
  await act(async () => sheets[0]!.choose(1));
  await press("routine-editor-recreate");
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "createRoutine",
      input: expect.objectContaining({ name: "Garden notes", files }),
    }),
  );
  expect(onRoutine).toHaveBeenCalledWith("new");
});

it("#8191: the editor shows the recorded skip, warns before clearing it and sends the owner's schedule guard", async () => {
  const routine: Routine = {
    ...initialRoutine,
    change: "version",
    skipAt: NOW + 3_600_000,
    nextRunAt: NOW + 90_000_000,
    skipAction: "undo",
  };
  const state = fixture({ routines: [routine] });
  Object.assign(state.connection, { routineGuards: true, routineSkip: true, ownersDevice: true });
  send.mockImplementation(async (command) =>
    command.type === "updateRoutine" ? { status: "saved", routine } : EMPTY_RUNS,
  );
  await render(state, routine.id);
  await press("routine-edit");
  expect(tree()).toMatch(/Next run · Tomorrow at 8:00\sAM/u);
  expect(tree()).toMatch(/Skipping · Today at 8:00\sAM/u);
  await pickTime(9, 30);
  expect(tree()).toContain("Saving this schedule clears the skip.");
  await press("routine-editor-save");
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "updateRoutine",
      clearSkipAt: routine.skipAt,
      expected: expect.objectContaining({ change: "version" }),
    }),
  );
});

it("#8193: after a remote skip and deletion, Cancel protects a rename kept under Your version", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  const routine = { ...initialRoutine, change: "first" };
  const state = fixture({ routines: [routine] });
  state.connection.routineGuards = true;
  await render(state, routine.id);
  await press("routine-edit");
  await typeText("routine-name", "Garden notes");
  state.routines.routines = [
    {
      ...routine,
      change: "second",
      skipAction: "undo",
      skipAt: NOW + 3_600_000,
      nextRunAt: NOW + 90_000_000,
    },
  ];
  await render(state, routine.id);
  await press("routine-editor-show-theirs");
  expect(fieldText("routine-name")).toBe(routine.name);
  state.routines.routines = [];
  state.routines.removed = { id: routine.id, ranOnce: false, runAt: null };
  await render(state, routine.id);
  await press("routine-editor-cancel");
  expect(sheets[0]?.options.title).toBe("Discard changes?");
  await act(async () => sheets[0]!.choose(1));
  await expand("routine-your-version");
  await press("routine-use-mine");
  expect(fieldText("routine-name")).toBe("Garden notes");
});

it("#8193: accepting a remote rename without edits lets a deleted routine close without asking", async () => {
  send.mockResolvedValue(EMPTY_RUNS);
  const state = fixture();
  await render(state, initialRoutine.id);
  await press("routine-edit");
  state.routines.routines = [{ ...initialRoutine, name: "Evening notes" }];
  await render(state, initialRoutine.id);
  await press("routine-editor-show-theirs");
  expect(fieldText("routine-name")).toBe("Evening notes");
  state.routines.routines = [];
  state.routines.removed = { id: initialRoutine.id, ranOnce: false, runAt: null };
  await render(state, initialRoutine.id);
  await press("routine-editor-cancel");
  expect(sheets).toHaveLength(0);
  expect(allById("routine-editor")).toHaveLength(0);
});
