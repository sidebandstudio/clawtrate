// Apps on the iPhone (#6634): the list, an app's page, who can use one, and the places on Home.
// Every name is invented.

import "./row-gestures.ts";
import {
  APP_ICONS,
  createStore,
  initialState,
  type AppSummary,
  type Bot,
  type BridgeCommand,
  type ClawtrateState,
  type PageValues,
} from "@clawtrate/core";
import type { NativeStackNavigationOptions } from "@react-navigation/native-stack";
import { createElement, type ComponentType, type ReactElement } from "react";
import { Alert } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  bot as makeBot,
  engine,
  peer,
  stamp,
  until as reached,
} from "../../../packages/engine-client/test/engine.ts";
import { listDay } from "../../../packages/ui/src/format.ts";
import { useAppActions, type AppActions } from "../src/app-actions.ts";
import { APP_SYMBOLS, appLine, APPS_WORDS as W, keptApps } from "../src/presentation/apps.ts";
import { AppCard } from "../src/components/AppCard.tsx";
import { OpenAppContext } from "../src/file-links.ts";
import { createOpenApps } from "../src/open-apps.ts";
import type { Runtime } from "../src/runtime.ts";
import { said, transcript } from "./fixtures/run-model.ts";
import { deferred, memoryStorage, sleep, until } from "./fixtures/waits.ts";
import { AppHistory } from "../src/screens/AppHistory.tsx";
import { AppAccess } from "../src/screens/AppAccess.tsx";
import { NavBarScreen } from "../src/components/NavBar.tsx";
import { AppPages } from "../src/components/AppPages.tsx";
import { AppPage } from "../src/screens/AppPage.tsx";
import { Apps } from "../src/screens/Apps.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";

const display = vi.hoisted(() => ({ scale: 1 }));
// Making an app looks at its page in this machine's browser, which a busy machine starts slowly.
vi.mock("../../../packages/engine/src/tools/app-check.ts", () => ({
  checkApp: async () => ({ problems: [] }),
}));
vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  Platform: { OS: "ios" },
  StyleSheet: {
    ...(await import("./swipe-back-native.ts")).swipeBackNative().StyleSheet,
    create: (styles: object) => styles,
  },
  codegenNativeComponent: (name: string) => name,
  View: "View",
  Text: "Text",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  Modal: "Modal",
  Alert: { alert: vi.fn(), prompt: vi.fn() },
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => true,
  },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
  useWindowDimensions: () => ({ fontScale: display.scale, width: 390, height: 844 }),
}));
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("../src/components/Top.tsx", () => ({ BackButton: "BackButton", Top: "Top" }));
vi.mock("../src/components/ChatMenuButton.tsx", () => ({ ChatMenuButton: "ChatMenuButton" }));
vi.mock("../src/components/AppFrame.tsx", () => ({
  default: (props: object) => createElement("AppFrame", props),
}));
vi.mock("../src/runtime.ts", () => {
  const runtime = {
    send: (command: BridgeCommand) => send(command),
    client: { store: { get: () => latest } },
    redact: (text: string) => text,
    get openApps() {
      return openApps;
    },
    engine: true,
  };
  return { useRuntime: () => runtime, useClawtrateState: () => latest };
});

const NOW = Date.UTC(2026, 10, 29, 12);
const bot = (id: string, name: string) => ({ id, name }) as Bot;
const otto = bot("otto", "Otto");
const pip = bot("pip", "Pip");
const app = (id: string, extra: Partial<AppSummary> = {}): AppSummary => ({
  id,
  botId: otto.id,
  name: id,
  icon: "dumbbell",
  tint: "blue",
  saved: true,
  taskId: null,
  pinnedAt: null,
  openedAt: null,
  version: 1,
  proposed: null,
  changed: 0,
  updatedAt: NOW - 60_000,
  ...extra,
});
const withApps = (
  apps: AppSummary[],
  connection: Partial<ClawtrateState["connection"]> = {},
): ClawtrateState => ({
  ...initialState,
  bots: [otto, pip],
  apps,
  connection: {
    ...initialState.connection,
    status: "connected",
    engine: true,
    apps: true,
    canOperate: true,
    canManage: true,
    gatewayId: "garden",
    target: 2,
    connectedAt: NOW,
    ...connection,
  },
});

let latest: ClawtrateState;
let view: ReactTestRenderer;
const send = vi.fn<(command: BridgeCommand) => Promise<unknown>>(async () => undefined);
let openApps: Runtime["openApps"];
const actions = {
  pin: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
  answerDesign: vi.fn(),
  deleted: null,
  undo: vi.fn(),
  forget: vi.fn(),
} satisfies AppActions;
afterEach(async () => {
  await act(async () => view?.unmount());
  vi.clearAllMocks();
  send.mockReset();
});

async function draw(state: ClawtrateState, screen: ReactElement) {
  latest = state;
  await act(async () => {
    view = create(createElement(ThemeContext.Provider, { value: themeFor("dark") }, screen));
  });
}
const ofType = (name: string) => (node: ReactTestInstance) => (node.type as unknown) === name;
const byId = (id: string) =>
  view.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const rows = () =>
  view.root.findAll(ofType("Button")).filter((node) => /^app-/.test(node.props.testID ?? ""));
const swipes = () =>
  view.root
    .findAll(ofType("SwipeActions.Actions"))
    .map((side) => [
      side.props.edge,
      ...side.findAll(ofType("Button")).map((each) => each.props.label),
    ]);

describe("the list of apps", () => {
  const list = (state: ClawtrateState, more: Partial<Parameters<typeof Apps>[0]> = {}) =>
    draw(
      state,
      createElement(Apps, {
        state,
        now: NOW,
        actions,
        onBack: () => {},
        onOpen: () => {},
        onDeleted: () => {},
        onNew: () => {},
        ...more,
      }),
    );

  it("#8327: a delayed Rename keeps the icon and colour saved on another device", async () => {
    const input = { name: "Lifts", icon: "dumbbell", tint: "green", html: "<p>Lifts</p>" };
    const { address } = await engine([
      [
        { type: "tool", id: "make", tool: "make_app", input },
        { type: "say", pieces: ["Done."] },
      ],
    ]);
    const other = await peer(address);
    const botId = await makeBot(other);
    await other.apply({ type: "createTask", botId, text: "Lifts", label: null });
    const phone = await peer(address);
    const shown = await reached(phone.client, ({ apps }) => apps?.[0]);
    let menu!: AppActions;
    function Menu() {
      menu = useAppActions(() => {});
      return null;
    }
    await draw(phone.client.state, createElement(Menu));
    menu.rename(shown);
    const buttons = vi.mocked(Alert.prompt).mock.calls[0]![2];
    if (!Array.isArray(buttons)) throw new Error("Expected the Rename buttons");
    send.mockImplementationOnce((command) => phone.apply(command));
    const command = phone.client.command;
    phone.client.command = async (...args) => {
      await other.apply({
        type: "renameApp",
        appId: shown.id,
        icon: "flame",
        tint: "pink",
        stamp: stamp(other.client),
      });
      return command(...args);
    };
    buttons.find((button) => button.text === W.save)!.onPress!("Training");
    await send.mock.results[0]!.value;
    expect(phone.client.state.apps?.[0]).toMatchObject({
      name: "Training",
      icon: "flame",
      tint: "pink",
    });
  });

  it("#7033: Recently deleted opens even when no apps remain", async () => {
    const onDeleted = vi.fn();
    await list(withApps([]), { onDeleted });
    act(() => byId("apps-recently-deleted")[0]!.props.onPress({ nativeEvent: {} }));
    expect(onDeleted).toHaveBeenCalledOnce();
  });

  it("#6634: lists what was saved, the pinned first, each said with its bot and when it changed", async () => {
    const onOpen = vi.fn();
    await list(
      withApps([
        app("Old", { updatedAt: NOW - 3_600_000 }),
        app("Draft", { saved: false }),
        app("New"),
        app("Reading", { botId: pip.id, pinnedAt: 5, proposed: 2 }),
      ]),
      { onOpen },
    );
    expect(rows().map((row) => modifierOf(row.props, "accessibilityLabel"))).toEqual([
      `Reading, Pip · ${W.newDesign}`,
      expect.stringMatching(/^New, Otto · /),
      expect.stringMatching(/^Old, Otto · /),
    ]);
    act(() => rows()[0]!.props.onPress({ nativeEvent: {} }));
    expect(onOpen).toHaveBeenCalledWith("Reading");
  });

  it("#6634: only the app open beside the list is selected", async () => {
    await list(withApps([app("Sets", { pinnedAt: 1 }), app("Books")]), {
      pane: "list",
      openId: "Books",
    });
    expect(rows().map((row) => modifierOf(row.props, "accessibilityAddTraits"))).toEqual([
      undefined,
      ["isSelected"],
    ]);
  });

  it("#6634: a row pins on one side, and deletes and renames on the other", async () => {
    const kept = app("Workouts");
    await list(withApps([kept]));
    expect(swipes()).toEqual([
      ["leading", W.pin],
      ["trailing", W.delete, W.rename],
    ]);
    act(() =>
      view.root
        .findAll(ofType("Button"))
        .find((b) => b.props.label === W.delete)!
        .props.onPress({ nativeEvent: {} }),
    );
    expect(actions.remove).toHaveBeenCalledWith(kept);
  });

  it("#6634: a phone that may only read has neither, one that may not manage only pins", async () => {
    await list(withApps([app("Workouts")], { canManage: false }));
    expect(swipes()).toEqual([["leading", W.pin]]);
    await act(async () => view.unmount());
    await list(withApps([app("Workouts")], { canManage: false, canOperate: false }));
    expect(swipes()).toEqual([]);
  });

  it("#6634: says what an app is for while there is none, and offers Undo after a delete", async () => {
    await list(withApps([]));
    expect(byId("apps-empty")[0]!.props.description).toBe(W.empty);
    await act(async () => view.unmount());
    await list(withApps([]), { actions: { ...actions, deleted: app("Workouts") } });
    expect(byId("apps-empty")).toEqual([]);
    act(() => byId("app-undo")[0]!.props.onPress({ nativeEvent: {} }));
    expect(actions.undo).toHaveBeenCalledOnce();
  });
});

describe("an app's page", () => {
  const screen = (state: ClawtrateState) =>
    createElement(AppPages, {
      apps: state.apps,
      children: createElement(AppPage, {
        state,
        app: state.apps![0]!,
        actions,
        covered: false,
        onBack: () => {},
        backLabel: W.back,
        onEdit: () => {},
        onAccess: () => {},
        onHistory: () => {},
      }),
    });
  const page = (state: ClawtrateState) => draw(state, screen(state));
  const menu = () =>
    view.root
      .findAll(ofType("ChatMenuButton"))
      .flatMap((button) => button.props.menu.rows.map((row: { title: string }) => row.title));

  it("#8301: Pin in an open app menu cannot unpin the app after it changes", async () => {
    await page(withApps([app("Sets")]));
    const button = () => view.root.find(ofType("ChatMenuButton"));
    const { offer, rows } = button().props.menu;
    const state = withApps([app("Sets", { pinnedAt: 1 })]);
    await act(async () =>
      view.update(createElement(ThemeContext.Provider, { value: themeFor("dark") }, screen(state))),
    );
    expect(menu()[0]).toBe(W.unpin);
    button().props.onChoose({ nativeEvent: { offer, id: rows[0].id } });
    expect(actions.pin).not.toHaveBeenCalled();
    button().props.onChoose({ nativeEvent: { offer, id: button().props.menu.rows[0].id } });
    expect(actions.pin).toHaveBeenCalledExactlyOnceWith(state.apps![0]);
  });

  it("#8301: the native header cannot turn a Pin press by position into Unpin", async () => {
    const { ScreenStackHeaderConfig } = await vi.importActual<{
      ScreenStackHeaderConfig: ComponentType<{ headerRightBarButtonItems: unknown[] }>;
    }>("react-native-screens/src/components/ScreenStackHeaderConfig.tsx");
    const setOptions = vi.fn<(options: NativeStackNavigationOptions) => void>();
    const bar = { setOptions, holdBack: vi.fn() };
    let header: ReactTestRenderer;
    onTestFinished(async () => {
      await act(async () => header?.unmount());
    });
    const show = async (pinnedAt: number | null) => {
      latest = withApps([app("Sets", { pinnedAt })]);
      const page = createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(NavBarScreen.Provider, { value: bar }, screen(latest)),
      );
      await act(async () => {
        if (header) view.update(page);
        else view = create(page);
      });
      const items = setOptions.mock.lastCall![0].unstable_headerRightItems!({});
      const config = createElement(ScreenStackHeaderConfig, { headerRightBarButtonItems: items });
      await act(async () => {
        if (header) header.update(config);
        else header = create(config);
      });
      return header.root.find(ofType("RNSScreenStackHeaderConfig")).props;
    };
    const visible = (props: ReactTestInstance["props"]) =>
      props.headerRightBarButtonItems[1].menu.items.filter(
        (item: { hidden?: boolean }) => !item.hidden,
      );
    const pin = visible(await show(null))[0];
    expect(pin.label).toBe(W.pin);
    const now = await show(1);
    expect(visible(now)[0].label).toBe(W.unpin);
    now.onPressHeaderBarButtonMenuItem({ nativeEvent: { menuId: pin.menuId } });
    expect(actions.pin).not.toHaveBeenCalled();
    now.onPressHeaderBarButtonMenuItem({ nativeEvent: { menuId: visible(now)[0].menuId } });
    expect(actions.pin).toHaveBeenCalledExactlyOnceWith(latest.apps![0]);
  });

  it("#7785: a saved app without its bot still opens and offers both answers to a design", async () => {
    await page(withApps([app("Sets", { botId: "", proposed: 2 })]));
    expect(JSON.stringify(view.toJSON())).toContain("The bot that made this app was deleted.");
    expect(byId("app-edit")).toEqual([]);
    expect(view.root.find(ofType("AppFrame")).props.version).toBe(1);
    expect(menu()).toEqual([W.pin, W.designs, W.activity, W.rename, W.who, W.delete]);
    expect(byId("app-design-use")).toHaveLength(1);
    expect(byId("app-design-discard")).toHaveLength(1);
  });

  it("#7033: using an earlier design leaves the proposal preview even when the proposal still waits", async () => {
    const sets = app("Sets", { version: 2, proposed: 3 });
    await page(withApps([sets]));
    await act(async () => byId("app-design-preview")[0]!.props.onPress({ nativeEvent: {} }));
    expect(byId("app-trial")).toHaveLength(1);
    const state = withApps([{ ...sets, version: 1 }]);
    await act(async () =>
      view.update(createElement(ThemeContext.Provider, { value: themeFor("dark") }, screen(state))),
    );
    expect(byId("app-trial")).toHaveLength(0);
    expect(view.root.find(ofType("AppFrame")).props.version).toBe(1);
    expect(byId("app-design-preview")).toHaveLength(1);
  });

  it("#6634: a disconnected preview still explains the copy and lets you leave it", async () => {
    const apps = [app("Sets", { proposed: 2 })];
    await page(withApps(apps));
    await act(async () => byId("app-design-preview")[0]!.props.onPress({ nativeEvent: {} }));
    const state = withApps(apps, { status: "reconnecting" });
    await act(async () =>
      view.update(createElement(ThemeContext.Provider, { value: themeFor("dark") }, screen(state))),
    );
    expect(JSON.stringify(view.toJSON())).toContain(W.tryingDesign);
    expect(byId("app-design-use")).toHaveLength(0);
    expect(byId("app-design-discard")).toHaveLength(0);
    await act(async () => byId("app-design-preview")[0]!.props.onPress({ nativeEvent: {} }));
    expect(byId("app-trial")).toHaveLength(0);
  });

  it("#6634: its menu and Edit follow what the phone may do", async () => {
    await page(withApps([app("Workouts")]));
    expect(menu()).toEqual([W.pin, "Designs", "What changed", W.rename, W.who, W.delete]);
    expect(byId("app-edit")).toHaveLength(1);
    await act(async () => view.unmount());
    await page(withApps([app("Workouts", { pinnedAt: 1 })], { canManage: false }));
    expect(menu()).toEqual([W.unpin, "Designs", "What changed"]);
    await act(async () => view.unmount());
    await page(withApps([app("Workouts")], { status: "disconnected" }));
    expect(menu()).toEqual(["Designs", "What changed"]);
    expect(byId("app-edit")).toEqual([]);
    expect(view.root.findAll(ofType("AppFrame"))).toHaveLength(1);
  });
});

describe("app history", () => {
  const stamp = { gatewayId: "garden", target: 2 };
  const sets = app("Sets", { version: 2 });
  const by = { kind: "person", you: true };
  const change = {
    change: 4,
    op: "remove",
    title: "Squat",
    at: NOW,
    by,
    fields: [],
    undoable: true,
  };
  const versions = [
    { n: 3, state: "proposed", note: "Proposal" },
    { n: 2, state: "used", note: "Weekly", madeBy: by, madeAt: NOW, current: true },
    { n: 1, state: "used", note: "", madeBy: by, madeAt: NOW, current: false },
  ];
  const removed = { ...sets, removedAt: NOW, purgedAt: NOW + 86_400_000, recordCount: 1 };
  const reader = withApps([sets], { onlyReads: true, canOperate: true });
  const onClose = vi.fn();
  beforeEach(() => {
    openApps = createOpenApps(
      memoryStorage(),
      { store: createStore(withApps([])) },
      send as Runtime["send"],
    );
  });
  const history = async (
    page: "What changed" | "Designs" | "Recently deleted",
    state = withApps([sets]),
  ) => {
    await draw(
      state,
      createElement(AppHistory, {
        state,
        page,
        appId: page === "Recently deleted" ? null : sets.id,
        onClose,
      }),
    );
  };
  const press = (id: string) => act(async () => byId(id)[0]!.props.onPress({ nativeEvent: {} }));
  const text = () =>
    view.root
      .findAll(ofType("Text"))
      .map((node) => node.children.join(""))
      .join(" ");

  it("#8450: Delete for good counts changes waiting for this page and checks again on press", async () => {
    send.mockResolvedValueOnce([{ ...removed, page: true, recordCount: 0 }]);
    const waiting = vi.spyOn(openApps, "waitingEntries");
    waiting.mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    await history("Recently deleted");
    await press("app-purge-Sets");
    expect(waiting).toHaveBeenCalledWith(sets.id);
    const [, body, buttons] = vi.mocked(Alert.alert).mock.lastCall!;
    expect(body).toContain("everything saved on it");
    expect(body).not.toContain("0 entries");
    expect(body).toContain("1 unsaved change on this device");
    await act(async () => buttons!.find((b) => b.style === "destructive")!.onPress!());
    expect(vi.mocked(Alert.alert).mock.lastCall![1]).toContain("2 unsaved changes on this device");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("#8450: the phone forgets only the purged app’s writes after the engine agrees", async () => {
    const key = "engine.apps.";
    const keychain = memoryStorage({
      [key]: JSON.stringify({ Sets: { writes: waitingPage }, Books: { writes: waitingPage } }),
    });
    const state = withApps([]);
    openApps = createOpenApps(keychain, { store: createStore(state) }, send as Runtime["send"]);
    const purged = deferred<void>();
    send
      .mockResolvedValueOnce([removed])
      .mockRejectedValueOnce(new Error("Refused"))
      .mockResolvedValueOnce([removed])
      .mockReturnValueOnce(purged.promise)
      .mockResolvedValueOnce([]);
    await history("Recently deleted", state);
    const confirm = async () => {
      await press("app-purge-Sets");
      const buttons = vi.mocked(Alert.alert).mock.lastCall![2]!;
      await act(async () => buttons.find((b) => b.style === "destructive")!.onPress!());
    };
    await confirm();
    expect(await openApps.waitingEntries()).toBe(2);
    await confirm();
    expect(await openApps.waitingEntries()).toBe(2);
    await act(async () => purged.resolve());
    expect(await openApps.waitingEntries()).toBe(1);
    expect(JSON.parse(keychain.data.get(key)!)).toEqual({ Books: { writes: waitingPage } });
  });

  const changedTo = async (changed: number) => {
    const state = withApps([{ ...sets, changed }]);
    await act(async () =>
      view.update(
        createElement(
          ThemeContext.Provider,
          { value: themeFor("dark") },
          createElement(AppHistory, { state, page: "What changed", appId: sets.id, onClose }),
        ),
      ),
    );
  };
  const tick = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

  it("#8454: a failed background read stays quiet and later changes still arrive", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const pending = deferred<unknown>();
    send
      .mockResolvedValueOnce({ changes: [change], next: null })
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(new Error("Unavailable"))
      .mockResolvedValueOnce({ changes: [{ ...change, change: 8, title: "Row" }], next: null });
    await history("What changed");
    await changedTo(5);
    await tick();
    await changedTo(6);
    await act(async () => pending.reject(new Error("Unavailable")));
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(text()).toContain("Couldn’t load the latest changes.");
    expect(text()).toContain("Squat");
    await tick();
    await tick();
    expect(send).toHaveBeenCalledTimes(3);
    await changedTo(7);
    await changedTo(8);
    await tick();
    expect(text()).toContain("Row");
    expect(text()).not.toContain("Couldn’t load the latest changes.");
    expect(send).toHaveBeenCalledTimes(4);
  });

  it("#8454: What changed follows a burst of edits and keeps earlier rows while reading", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const earlier = { ...change, change: 3, title: "Press" };
    send
      .mockResolvedValueOnce({ changes: [change], next: 4 })
      .mockResolvedValueOnce({ changes: [earlier], next: null });
    await history("What changed");
    await press("app-earlier");
    const pending = deferred<unknown>();
    send.mockReturnValueOnce(pending.promise);
    for (const changed of [5, 6, 7]) await changedTo(changed);
    await tick();
    expect(send).toHaveBeenCalledTimes(3);
    expect(text()).toContain("Press");
    await act(async () =>
      pending.resolve({
        changes: [{ ...change, change: 7, title: "Row" }, { ...change, undoable: false }, earlier],
        next: null,
      }),
    );
    expect(text()).toContain("Row");
    expect(text()).toContain("Press");
    expect(byId("app-undo-4")).toHaveLength(0);
  });

  it("#8454: Use it accepts only the design still waiting for an answer", async () => {
    let actions: AppActions;
    function Page() {
      actions = useAppActions(onClose);
      return null;
    }
    await draw(withApps([sets]), createElement(Page));
    actions!.answerDesign({ ...sets, proposed: 3 }, true);
    expect(send).toHaveBeenCalledWith({
      type: "useAppVersion",
      appId: sets.id,
      n: 3,
      proposalOnly: true,
      stamp,
    });
  });

  it("#7033: changes group by day across pages, keep their cursor on failure and say why Undo was refused", async () => {
    const restored = { ...change, change: 5, op: "add", restored: true, undoable: false };
    send.mockResolvedValueOnce({ changes: [restored], next: 5 });
    await history("What changed");
    expect(byId("app-history")[0]!.props.edges).not.toContain("bottom");
    expect(text()).toContain("Restored Squat");
    expect(text()).toContain("You · ");
    expect(byId("app-undo-5")).toHaveLength(0);
    send.mockRejectedValueOnce(new Error("Unavailable"));
    await press("app-earlier");
    expect(text()).toContain("Restored Squat");
    expect(byId("app-earlier")[0]!.props.label).toBe(W.tryAgain);
    send.mockResolvedValueOnce({
      changes: [change, { ...change, change: 3, at: NOW - 86_400_000 }],
      next: null,
    });
    await press("app-earlier");
    expect(send).toHaveBeenLastCalledWith({
      type: "readAppActivity",
      appId: sets.id,
      before: 5,
      stamp,
    });
    expect(view.root.findAll(ofType("Section")).map((s) => s.props.title)).toEqual([
      listDay(NOW),
      listDay(NOW - 86_400_000),
    ]);
    expect(byId("app-earlier")).toHaveLength(0);
    send
      .mockRejectedValueOnce(new Error("This entry has changed since then."))
      .mockResolvedValueOnce({ changes: [restored], next: null });
    await press("app-undo-4");
    expect(send).toHaveBeenCalledWith({ type: "undoAppChange", appId: sets.id, change: 4, stamp });
    expect(vi.mocked(Alert.alert).mock.lastCall?.[0]).toBe("This entry has changed since then.");
    expect(byId("app-undo-4")).toHaveLength(1);
    expect(byId("app-undo-3")).toHaveLength(1);
    send.mockRejectedValueOnce(new Error("Already undone")).mockResolvedValueOnce({
      changes: [{ ...change, undoable: false }],
      next: 4,
    });
    await press("app-undo-4");
    expect(byId("app-undo-4")).toHaveLength(0);
    expect(byId("app-earlier")).toHaveLength(1);
  });

  it("#7033: a refusal after closing history stays off the next screen", async () => {
    const pending = deferred<void>();
    send
      .mockResolvedValueOnce({ changes: [change], next: null })
      .mockReturnValueOnce(pending.promise);
    await history("What changed");
    await press("app-undo-4");
    await act(async () => view.unmount());
    await act(async () => pending.reject(new Error("Already undone")));
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it("#7033: Undo reloads the engine's changes even for an operator who cannot manage apps", async () => {
    send
      .mockResolvedValueOnce({ changes: [change], next: null })
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ changes: [], next: null });
    await history("What changed", withApps([sets], { canManage: false }));
    expect(byId("app-undo-4")[0]!.parent!.type).toBe("HStack");
    await press("app-undo-4");
    expect(send).toHaveBeenLastCalledWith({ type: "readAppActivity", appId: sets.id, stamp });
    expect(text()).toContain("No recent changes");
  });

  it("#9131: at large text the design instructions and Use button scroll above the preview", async () => {
    display.scale = 3.571;
    onTestFinished(() => void (display.scale = 1));
    send.mockResolvedValueOnce({ ...sets, versions });
    await history("Designs");
    await press("app-preview-1");
    const scroll = view.root.find(ofType("ScrollView"));
    expect(scroll.props.style.maxHeight).toBe("40%");
    expect(scroll.findAllByProps({ testID: "app-use-design" })).not.toHaveLength(0);
    expect(scroll.findAll(ofType("AppFrame"))).toHaveLength(0);
    expect(view.root.find(ofType("AppFrame")).props.version).toBe(1);
  });

  it("#7033: previews only a used design on a copy and switches to it only on request", async () => {
    send.mockResolvedValueOnce({ ...sets, versions });
    await history("Designs");
    expect(text()).toContain("Weekly");
    expect(text()).toContain("Current");
    expect(text()).not.toContain("Proposal");
    expect(byId("app-preview-2")).toHaveLength(0);
    expect(byId("app-preview-1")[0]!.parent!.type).toBe("HStack");
    await press("app-preview-1");
    await press("app-history-done");
    expect(view.root.findAll(ofType("AppFrame"))).toHaveLength(0);
    await press("app-preview-1");
    expect(view.root.find(ofType("AppFrame")).props).toMatchObject({
      trial: true,
      version: 1,
      appId: sets.id,
    });
    expect(send).toHaveBeenCalledTimes(1);
    await press("app-use-design");
    expect(send).toHaveBeenLastCalledWith({ type: "useAppVersion", appId: sets.id, n: 1, stamp });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("#7033: Restore reloads the list and deleting for good confirms the exact removal", async () => {
    const books = { ...removed, id: "Books", name: "Books" };
    const shared = { ...removed, id: "Meals", name: "Meals", readOnly: true };
    send
      .mockResolvedValueOnce([removed, books, shared])
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([books]);
    await history("Recently deleted");
    expect(text()).toContain("Goes for good on " + listDay(removed.purgedAt));
    expect(text()).toContain("Meals");
    expect(byId("app-restore-Meals")).toHaveLength(0);
    expect(byId("app-purge-Meals")).toHaveLength(0);
    const buttonsRow = byId("app-restore-Sets")[0]!.parent!;
    expect(buttonsRow.type).toBe("HStack");
    expect(buttonsRow.findAll(ofType("Button")).map((b) => b.props.label)).toEqual([
      "Restore",
      "Delete for good",
    ]);
    await press("app-restore-Sets");
    expect(send).toHaveBeenCalledWith({
      type: "restoreApp",
      appId: sets.id,
      removedAt: removed.removedAt,
      stamp,
    });
    expect(byId("app-restore-Sets")).toHaveLength(0);
    await press("app-purge-Books");
    expect(send).toHaveBeenCalledTimes(3);
    const [title, body, buttons] = vi.mocked(Alert.alert).mock.lastCall!;
    expect(title).toContain("Books");
    expect(body).toContain("1 entry");
    send.mockResolvedValueOnce(undefined).mockResolvedValueOnce([]);
    await act(async () => buttons!.find((b) => b.style === "destructive")!.onPress!());
    expect(send).toHaveBeenCalledWith({ type: "purgeApp", appId: books.id, removedAt: NOW, stamp });
    expect(text()).toContain("No recently deleted apps");
  });

  it("#7033: a reader has no Undo, Restore, permanent delete or Use, even in preview", async () => {
    send
      .mockResolvedValueOnce({ changes: [change], next: null })
      .mockResolvedValueOnce([removed])
      .mockResolvedValueOnce({ ...sets, versions });
    await history("What changed", reader);
    expect(byId("app-undo-4")).toHaveLength(0);
    await act(async () => view.unmount());
    await history("Recently deleted", reader);
    expect(byId("app-restore-Sets")).toHaveLength(0);
    expect(byId("app-purge-Sets")).toHaveLength(0);
    await act(async () => view.unmount());
    await history("Designs", reader);
    await press("app-preview-1");
    expect(byId("app-use-design")).toHaveLength(0);
  });

  it("#7033: offline history does not read, and a failed load offers another try", async () => {
    await history("Designs", withApps([sets], { status: "reconnecting" }));
    expect(text()).toContain(W.notConnected);
    expect(send).not.toHaveBeenCalled();
    await act(async () => view.unmount());
    send
      .mockRejectedValueOnce(new Error("Unavailable"))
      .mockResolvedValueOnce({ ...sets, versions: [] });
    await history("Designs");
    await press("app-history-retry");
    expect(text()).toContain("No other designs yet");
  });
});

describe("who can use an app", () => {
  const access = async () => {
    let level = "read";
    send.mockImplementation(async (command) => {
      if (command.type === "setAppAccess") level = command.level;
      if (command.type === "readApp")
        return { access: level === "none" ? [] : [{ botId: pip.id, level }] };
    });
    const state = withApps([app("Workouts")]);
    await draw(state, createElement(AppAccess, { state, app: state.apps![0]!, onClose: () => {} }));
  };
  const picker = () => view.root.find(ofType("Picker"));

  it("#6634: access shows no choices until a successful read, including after a retry", async () => {
    const pending = deferred<unknown>();
    send.mockReturnValueOnce(pending.promise);
    await access();
    expect(view.root.findAll(ofType("Picker"))).toHaveLength(0);
    await act(async () => pending.reject(new Error("Could not read")));
    expect(view.root.findAll(ofType("Picker"))).toHaveLength(0);
    await act(async () => byId("app-access-retry")[0]!.props.onPress({ nativeEvent: {} }));
    expect(picker().props.selection).toBe("read");
  });

  it("#6634: an older refusal cannot undo the last access choice", async () => {
    await access();
    const pending = deferred<unknown>();
    send.mockReturnValueOnce(pending.promise);
    await act(async () => {
      picker().props.onSelectionChange("change");
    });
    expect(modifierOf(picker().props, "disabled")).toBe(true);
    await act(async () => {
      picker().props.onSelectionChange("none");
    });
    await act(async () => pending.reject(new Error("Rejected")));
    expect(picker().props.selection).toBe("none");
  });

  it("#6634: its own bot reads and changes it, and the others do what is chosen", async () => {
    await access();
    expect(view.root.find(ofType("LabeledContent")).props.label).toBe("Otto");
    expect(picker().props).toMatchObject({ label: "Pip", selection: "read" });
    await act(async () => picker().props.onSelectionChange("change"));
    expect(send).toHaveBeenNthCalledWith(2, {
      type: "setAppAccess",
      appId: "Workouts",
      botId: pip.id,
      level: "change",
      stamp: { gatewayId: "garden", target: 2 },
    });
    expect(picker().props.selection).toBe("change");
  });

  it("#6634: a choice the engine refuses goes back to what it was, and says so", async () => {
    await access();
    send.mockRejectedValueOnce(new Error("no"));
    await act(async () => picker().props.onSelectionChange("none"));
    expect(picker().props.selection).toBe("read");
    expect(Alert.alert).toHaveBeenCalledOnce();
  });
});

it("#6634: every icon a bot can pick has its own symbol", () => {
  expect(new Set(APP_ICONS.map((icon) => APP_SYMBOLS[icon])).size).toBe(APP_ICONS.length);
});

it("#6634: pinned apps keep the order they were pinned in, whatever changed since", () => {
  const apps = [app("b", { pinnedAt: 2, updatedAt: NOW }), app("a", { pinnedAt: 1 }), app("c")];
  expect(keptApps({ apps }).map(({ id }) => id)).toEqual(["a", "b", "c"]);
  expect(keptApps({})).toEqual([]);
  expect(appLine(app("x", { botId: "gone", proposed: 2 }), [otto], NOW, (text) => text)).toBe(
    W.newDesign,
  );
});

const appEngine = (values?: PageValues) =>
  vi.fn(async ({ type }: BridgeCommand) => {
    if (type === "readApp") return values ? { values } : {};
    if (type === "readAppRecords") return { records: [], next: null, changed: 0 };
    if (type === "readAppChanges") return { records: [], removed: [], changed: 0 };
    return { outcome: "taken" };
  });

it("#7841: coming to the front saves only app entries the Keychain refused", async () => {
  const keychain = memoryStorage();
  const set = vi.spyOn(keychain, "set");
  const state = withApps([app("sets")]);
  const store = createStore(state);
  const open = createOpenApps(keychain, { store }, appEngine() as Runtime["send"]);
  const { session } = await open.hold("sets").opened;
  await sleep(0);
  store.set(withApps(state.apps!, { status: "reconnecting" }));
  set.mockClear().mockRejectedValueOnce(new Error("locked"));
  session
    .open(() => {})
    .receive({
      appWrite: { n: 1, ops: [{ op: "add", collection: "sets", values: { reps: 5 } }] },
    });
  await sleep(0);
  expect(session.state.unsaved).toBe(1);
  expect(keychain.data.get("engine.apps.")).not.toContain("reps");
  await open.reload();
  expect(keychain.data.get("engine.apps.")).toContain("reps");
  await open.reload();
  expect(set).toHaveBeenCalledTimes(2);
});

it("#6634: a chat and its app share a draft and finish an offline entry after both close", async () => {
  const keychain = memoryStorage();
  const state = withApps([app("sets")]);
  const store = createStore(state);
  const client = { store };
  const write = appEngine();
  const open = createOpenApps(keychain, client, write as Runtime["send"]);
  const chat = open.hold("sets");
  const page = open.hold("sets");
  const trial = open.hold("sets", []);
  const shared = await page.opened;
  expect(await chat.opened).toBe(shared);
  shared.keep([["name", "Squ"]]);
  expect((await trial.opened).values()).toEqual([]);
  trial.release();
  const frame = shared.session.open(() => {});
  await until(() => shared.session.state.status === "ready");
  store.set(withApps(state.apps!, { status: "reconnecting" }));
  frame.receive({
    appWrite: { n: 1, ops: [{ op: "add", collection: "sets", values: { reps: 5 } }] },
  });
  expect(shared.session.state.unsaved).toBe(1);
  frame.close();
  page.release();
  chat.release();
  store.set(state);
  await until(() => shared.session.state.status === "closed");
  expect(write.mock.calls.filter(([command]) => command.type === "writeApp")).toHaveLength(1);
  const again = createOpenApps(keychain, client, write as Runtime["send"]);
  const reopened = again.hold("sets");
  expect((await reopened.opened).values()).toEqual([["name", "Squ"]]);
  reopened.release();
  await again.forget();
  expect(await keychain.get("engine.apps.")).toBeNull();
});

it("#8301: an app closed while it loads isn't read again, and opening it again reads it anew", async () => {
  const state = withApps([app("sets")]);
  const store = createStore(state);
  const reads: ReturnType<typeof deferred<object>>[] = [];
  const send = async ({ type }: BridgeCommand) => {
    if (type !== "readApp") return { outcome: "taken" };
    reads.push(deferred<object>());
    return reads.at(-1)!.promise;
  };
  const open = createOpenApps(memoryStorage(), { store }, send as Runtime["send"]);
  const closed = open.hold("sets");
  const failed = closed.opened.catch((error: Error) => error.message);
  await until(() => reads.length === 1);
  closed.release();
  store.set(withApps(state.apps!, { status: "reconnecting" }));
  const page = open.hold("sets");
  reads[0]!.reject(new Error("disconnected"));
  expect(await failed).toBe("The app was closed.");
  store.set(state);
  await sleep(0);
  expect(reads).toHaveLength(2);
  reads[1]!.resolve({ values: [["name", "Squ"]] });
  expect((await page.opened).values()).toEqual([["name", "Squ"]]);
  page.release();
});

it("#7032: the phone sends a page edit without waiting for the Keychain", async () => {
  const keychain = memoryStorage();
  const state = withApps([app("sets")]);
  const store = createStore(state);
  const pending = deferred<void>();
  let sent = false;
  const send = async ({ type }: BridgeCommand) => {
    if (type === "readApp") return { values: [] };
    if (type === "setAppValues") sent = true;
    return { outcome: "taken" };
  };
  const open = createOpenApps(keychain, { store }, send as Runtime["send"]);
  const link = open.hold("sets");
  const { session } = await link.opened;
  await until(() => session.state.status === "ready");
  store.set(withApps(state.apps!, { status: "reconnecting" }));
  const save = vi.spyOn(keychain, "set").mockImplementation(() => pending.promise);
  session.open(() => {}).receive({ kept: [["n", "1"]] });
  await until(() => save.mock.calls.length > 0);
  store.set(state);
  try {
    await until(() => sent);
    expect(save.mock.calls[0]![1]).not.toContain("fresh");
  } finally {
    pending.resolve();
  }
  link.release();
});

function appCard() {
  const open = vi.fn();
  const file = {
    name: "Sets.html",
    app: "sets",
    artifactId: "file",
    sizeBytes: 24,
    mimeType: "application/vnd.clawtrate.page",
  };
  const card = () =>
    createElement(
      OpenAppContext.Provider,
      { value: open },
      createElement(AppCard, { taskKey: "task", file, onScreen: true }),
    );
  return { open, file, card };
}

it("#6634: a live app in a chat can be saved, then opened from that message", async () => {
  const { open, card } = appCard();
  await draw(withApps([app("sets", { saved: false })]), card());
  expect(view.root.findAll(ofType("AppFrame"))[0]!.props).toMatchObject({
    appId: "sets",
    inline: true,
    onScreen: true,
  });
  await act(async () => byId("app-card-save")[0]!.props.onPress({ nativeEvent: {} }));
  expect(send).toHaveBeenCalledWith({
    type: "saveApp",
    appId: "sets",
    stamp: { gatewayId: "garden", target: 2 },
  });
  latest = withApps([app("sets")]);
  await act(async () =>
    view.update(createElement(ThemeContext.Provider, { value: themeFor("dark") }, card())),
  );
  expect(byId("app-card-save")).toHaveLength(0);
  act(() => byId("app-card-open")[0]!.props.onPress({ nativeEvent: {} }));
  expect(open).toHaveBeenCalledWith("sets");
});

it("#8431: at the largest text sizes an app's name has the line and its button goes under it", async () => {
  display.scale = 3.12;
  onTestFinished(() => void (display.scale = 1));
  const { card } = appCard();
  await draw(withApps([app("sets")]), card());
  const head = byId("app-card-head")[0]!;
  expect(head.props.style).toMatchObject({ flexWrap: "wrap" });
  expect(head.findAll(ofType("Text"))[0]!.props.style).toContainEqual(
    expect.objectContaining({ flexBasis: "70%" }),
  );
  // Drawn anew at another size, or iOS keeps the widths of this one.
  display.scale = 1.35;
  await act(async () =>
    view.update(createElement(ThemeContext.Provider, { value: themeFor("dark") }, card())),
  );
  expect(() => head.props).toThrow();
  expect(byId("app-card-head")[0]!.props.style).not.toHaveProperty("flexWrap");
});

it("#6999: a later card opens the same app and says Removed after deletion", async () => {
  const { open, file, card } = appCard();
  const prior = said("assistant", "first", [], { files: [{ ...file, artifactId: "earlier" }] });
  const transcripts = {
    task: transcript("task", [prior, said("assistant", "next", [], { files: [file] })]),
  };
  await draw({ ...withApps([app("sets")]), transcripts }, card());
  act(() => byId("app-card-open")[0]!.props.onPress({ nativeEvent: {} }));
  expect(open).toHaveBeenCalledWith("sets");
  latest = { ...withApps([]), transcripts };
  await act(async () =>
    view.update(createElement(ThemeContext.Provider, { value: themeFor("dark") }, card())),
  );
  expect(byId("app-card-open")).toHaveLength(0);
  expect(JSON.stringify(view.toJSON())).toContain("Removed");
});

it("#6634: only an authoritative list removes a deleted app’s draft from memory and storage", async () => {
  const keychain = memoryStorage();
  const state = withApps([app("sets")]);
  const store = createStore(state);
  const open = createOpenApps(keychain, { store }, (async () => ({
    records: [],
    next: null,
    changed: 0,
  })) as Runtime["send"]);
  const link = open.hold("sets");
  const shared = await link.opened;
  shared.keep([["name", "Squ"]]);
  await until(() => !!keychain.data.get("engine.apps.")?.includes("Squ"));
  store.set(withApps([], { status: "reconnecting" }));
  expect(shared.values()).toEqual([["name", "Squ"]]);
  store.set(withApps([]));
  expect(shared.values()).toEqual([]);
  await until(() => !keychain.data.get("engine.apps.")?.includes("Squ"));
  link.release();
  const follow = vi.spyOn(shared.session, "follow");
  store.set(state);
  expect(follow).not.toHaveBeenCalled();
  const restored = open.hold("sets");
  expect((await restored.opened).values()).toEqual([]);
  restored.release();
});

it("#6634: deleting and reading an app describe entries", () => {
  expect(W.deleteBody(1)).toContain("1 entry");
  expect(W.deleteBody(6)).toContain("6 entries");
  expect(W.notRead).toContain("entries");
});

it("#6634: on launch a removed app loses its draft but keeps the entries waiting for restore", async () => {
  const key = "engine.apps.";
  const keychain = memoryStorage({
    [key]: JSON.stringify({ gone: { drafts: [["name", "stale"]], writes: "waiting" } }),
  });
  const store = createStore(withApps([]));
  createOpenApps(keychain, { store }, send as Runtime["send"]);
  await until(() => !keychain.data.get(key)?.includes("stale"));
  expect(JSON.parse(keychain.data.get(key)!)).toEqual({ gone: { writes: "waiting" } });
});

it("#7832: on launch only listed apps with entries for this computer send them in order", async () => {
  const writes = JSON.stringify(
    ["first", "second"].map((id) => ({
      id,
      change: { ops: [{ op: "add", collection: "sets", id, values: { reps: 5 } }] },
    })),
  );
  const keychain = memoryStorage({
    "engine.apps.here": JSON.stringify({
      sets: { writes },
      gone: { writes },
      draft: { drafts: [["name", "Squ"]] },
    }),
    "engine.apps.there": JSON.stringify({ other: { writes } }),
  });
  const state = withApps([app("sets"), app("draft"), app("other")]);
  const store = createStore(withApps(state.apps!, { status: "reconnecting" }));
  const write = appEngine();
  createOpenApps(keychain, { store }, write as Runtime["send"], "here");
  await sleep(0);
  expect(write).not.toHaveBeenCalled();
  store.set(state);
  await sleep(0);
  const commands = write.mock.calls.map(([command]) => command);
  expect(commands.filter((c) => c.type === "readApp").map((c) => c.appId)).toEqual(["sets"]);
  expect(commands.filter((c) => c.type === "writeApp").map((c) => c.writeId)).toEqual([
    "first",
    "second",
  ]);
  expect(JSON.parse(keychain.data.get("engine.apps.here")!)).toEqual({
    sets: {},
    gone: { writes },
    draft: { drafts: [["name", "Squ"]] },
  });
});

const waitingPage = JSON.stringify([
  { id: "one", change: { before: [], values: [["name", "Pear"]] } },
]);

it("#7832: restoring an app during its first read sends its waiting entry once", async () => {
  const keychain = memoryStorage({
    "engine.apps.": JSON.stringify({ sets: { writes: waitingPage } }),
  });
  const state = withApps([app("sets")]);
  const store = createStore(state);
  const read = deferred<Record<string, never>>();
  const write = appEngine([]).mockReturnValueOnce(read.promise);
  const open = createOpenApps(keychain, { store }, write as Runtime["send"]);
  await sleep(0);
  store.set(withApps([]));
  store.set(state);
  const page = open.hold("sets");
  read.resolve({});
  await page.opened;
  await sleep(0);
  expect(write.mock.calls.filter(([c]) => c.type === "setAppValues")).toHaveLength(1);
  page.release();
});

it("#7832: a failed start waits for a reconnect and a refusal waits for the person", async () => {
  const keychain = memoryStorage({
    "engine.apps.": JSON.stringify({ sets: { writes: waitingPage } }),
  });
  const state = withApps([app("sets")]);
  const store = createStore(state);
  const engine = appEngine([]);
  const write = vi
    .fn(async (command: BridgeCommand) =>
      command.type === "setAppValues"
        ? { outcome: "refused", why: "An entry changed." }
        : engine(command),
    )
    .mockRejectedValueOnce(new Error("Unavailable"));
  const open = createOpenApps(keychain, { store }, write as Runtime["send"]);
  await sleep(0);
  store.set(withApps([app("sets", { version: 2 })]));
  await sleep(0);
  expect(write).toHaveBeenCalledTimes(1);
  store.set(withApps(state.apps!, { status: "reconnecting" }));
  store.set(state);
  await sleep(0);
  expect(write.mock.calls.map(([c]) => c.type)).toEqual([
    "readApp",
    "readApp",
    "readApp",
    "setAppValues",
    "readApp",
  ]);
  write.mockClear();
  store.set(withApps(state.apps!, { status: "reconnecting" }));
  store.set(state);
  await sleep(0);
  expect(write).not.toHaveBeenCalled();
  expect(keychain.data.get("engine.apps.")).toContain("An entry changed.");
  const page = open.hold("sets");
  expect((await page.opened).session.state).toMatchObject({ unsaved: 1, why: "An entry changed." });
  expect(write.mock.calls.filter(([c]) => c.type === "readApp")).toHaveLength(2);
  page.release();
});

it.each(["Keychain", "app"])(
  "#7832: forgetting while reading the %s stops a waiting entry",
  async (step) => {
    const stored = JSON.stringify({
      sets: { writes: waitingPage },
    });
    const read = deferred<string>();
    const appRead = deferred<Record<string, never>>();
    const store = createStore(withApps([app("sets")]));
    const write = appEngine().mockReturnValueOnce(appRead.promise);
    const open = createOpenApps(
      { ...memoryStorage(), get: () => read.promise },
      { store },
      write as Runtime["send"],
    );
    if (step === "app") read.resolve(stored);
    await sleep(0);
    await open.forget();
    read.resolve(stored);
    appRead.resolve({});
    await sleep(0);
    expect(write.mock.calls.map(([c]) => c.type)).toEqual(step === "app" ? ["readApp"] : []);
  },
);
