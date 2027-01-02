// Settings' device switches, rendered (F-519, F-562). React Native's components are host
// elements that keep their props, as in React Native's own tests: Switch takes the "switch"
// role and Modal renders nothing while hidden, as React Native's do. The tests find a switch as
// VoiceOver does, by its role and name.

import {
  createStore,
  ENGINE_UNCONFIRMED,
  figureOf,
  gatewayStamp,
  initialState,
  longRestartLine,
  MAX_LIMIT_TEXT_CHARS,
  notBackLine,
  DELETED_BOTS,
  parseLimits,
  QUIET_HOURS_DEFAULT,
  type BridgeCommand,
  type ClawtrateState,
  type ConnectionState,
  type EngineUpdateState,
  type MemoryEntry,
  type AccountsState,
  type Bot,
  type BotBinding,
  type EngineAgent,
  type GatewayAccount,
  type ProviderLimits,
  type UsageReport,
  type UsageHistory,
} from "@clawtrate/core";
import { USAGE_REFUSED } from "../../../packages/ui/src/settings/usage-chart.ts";
import { TURN_LIMIT } from "../../../packages/ui/src/settings/turn-limit.ts";
import {
  EngineRefusal,
  NotAvailable,
  OutcomeUnknownError,
  pairedDevicesHost,
  type EngineClient,
} from "@clawtrate/engine-client";
import {
  asOf,
  LIMITS_ERROR,
  LIMITS_LOADING,
  readWhen,
} from "../../../packages/ui/src/usage/words.ts";
import {
  noteMemoryChanged,
  useMemoryChanges,
} from "../../../packages/ui/src/memory/memory-changes.ts";
import { NavigationStack } from "@expo/ui/swift-ui";
import {
  Children,
  createElement,
  Fragment,
  isValidElement,
  useSyncExternalStore,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  DEVICE_SWITCHES,
  MACHINE_WORDS,
  SETTINGS_WORDS,
  type DeviceSwitch,
} from "../src/presentation/gateway-state.ts";
import { createDrafts } from "../src/drafts.ts";
import { memoryStorage } from "./fixtures/waits.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { PROVIDERS_TITLE, SIGN_IN_ON_COMPUTER, UNCONFIRMED } from "../src/screens/Providers.tsx";
import { Settings } from "../src/screens/Settings.tsx";
import { USAGE_TITLE } from "../src/screens/Usage.tsx";
import { USAGE_PLAN } from "../simulator/usage-plan.ts";
import { PLAN_SECTION } from "../../../packages/ui/src/usage/words.ts";
import { computersWords } from "../../../packages/ui/src/settings/computers-words.ts";
import {
  DEVICE_LINE,
  DEVICE_START,
  FIRST_RUN_WORDS,
} from "../../../packages/ui/src/setup/first-run-words.ts";
import { Bar } from "../src/screens/Usage.tsx";
import { Access } from "../src/components/Access.tsx";
import { NATIVE_ACCENT } from "../src/components/ui.tsx";
import { createSwitchSaves } from "../src/switch-saves.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { themeFor, ThemeContext, useAppearance } from "../src/theme/index.ts";
import { removeLegacyConversationSettings } from "../src/reads-store.ts";
import type { ReadsStore } from "../src/reads.ts";
import { DARK, TOUCH } from "../src/theme/tokens.ts";
import { VerticalBarHost, type BarProps } from "../src/components/VerticalBar.tsx";
import type { Panes, WindowShape } from "../src/presentation/panes.ts";
import type { Permission } from "../src/host/push.ts";
import type { Push, PushChoices, PushKind } from "../src/push.ts";
import { said as message, task, transcript } from "./fixtures/run-model.ts";
import { modifierOf, type Modifier } from "./expo-ui-modifiers.ts";

type AlertChoice = { text: string; style?: string; onPress?: (name?: string) => Promise<void> };
const native = vi.hoisted(() => ({
  alert: vi.fn<(title: string, message: string, choices: AlertChoice[]) => void>(),
  prompt:
    vi.fn<
      (
        title: string,
        message: undefined,
        choices: AlertChoice[],
        type: string,
        name: string,
      ) => void
    >(),
  focus: vi.fn(),
  announce: vi.fn((_words: string, _options?: object) => {}),
  copy: vi.fn(),
  settings: { get: vi.fn(), set: vi.fn() },
  sheet:
    vi.fn<
      (options: { title: string; options: string[] }, choose: (index: number) => void) => void
    >(),
  openURL: vi.fn(async (_url: string) => {}),
  window: { width: 390, height: 844, fontScale: 1 },
  app: {
    currentState: "active",
    addEventListener: vi.fn(() => ({ remove: () => {} })),
  },
}));

vi.mock("react-native", async () => {
  const { createElement } = await import("react");
  return {
    Alert: { alert: native.alert, prompt: native.prompt },
    ActionSheetIOS: { showActionSheetWithOptions: native.sheet, dismissActionSheet: () => {} },
    ActivityIndicator: "ActivityIndicator",
    TextInput: "TextInput",
    View: "View",
    Image: "Image",
    Keyboard: { dismiss: () => {} },
    Settings: native.settings,
    useWindowDimensions: () => native.window,
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    RefreshControl: "RefreshControl",
    ...(await import("./swipe-back-native.ts")).swipeBackNative(),
    AccessibilityInfo: {
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => true,
      sendAccessibilityEvent: native.focus,
      announceForAccessibilityWithOptions: native.announce,
    },
    AppState: native.app,
    Linking: { openURL: native.openURL },
    Switch: ({
      accessibilityRole,
      onValueChange,
      ...props
    }: {
      accessibilityRole?: string;
      onValueChange?: (on: boolean) => void;
    }) =>
      createElement("RCTSwitch", {
        ...props,
        accessibilityRole: accessibilityRole ?? "switch",
        onChange: (event: { nativeEvent: { value: boolean } }) =>
          onValueChange?.(event.nativeEvent.value),
      }),
    Modal: ({
      visible,
      children,
      animationType,
      ...props
    }: {
      visible?: boolean;
      children?: ReactNode;
      animationType?: string;
    }) =>
      visible === false ? null : createElement("Modal", { ...props, animationType }, children),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaListener: "SafeAreaListener",
  SafeAreaView: "SafeAreaView",
}));
vi.mock("react-native-svg", () => ({
  default: "Svg",
  Circle: "Circle",
  Path: "Path",
  SvgAst: "SvgAst",
  parse: (xml: string) => ({ xml }),
}));
// The address screens' parts Settings shows for a plain address and Use another gateway.
vi.mock("../src/screens/Connect.tsx", () => ({
  Cleartext: () => null,
  ForgetComputer: (props: object) => createElement("ForgetComputer", props),
  UseAnotherGateway: ({
    destructive,
    pill,
    ...props
  }: {
    destructive?: boolean;
    pill?: boolean;
    label: string;
    testID: string;
  }) =>
    destructive || pill
      ? createElement("Pressable", {
          ...props,
          accessibilityRole: "button",
          accessibilityLabel: props.label,
        })
      : null,
}));
vi.mock("../src/screens/SelectText.tsx", () => ({ copyAndSay: native.copy }));
vi.mock("../src/host/index.ts", () => ({
  APP_VERSION: "0.1.0",
  DEVICE_NAME: "Clawtrate iPhone",
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

const FLOW: Record<DeviceSwitch["id"], string> = {
  "channel-chats": "F-519",
  "gateway-bot": "F-562",
};

type Shown = { showChannelChats: boolean; showGatewayBot: boolean };
const OFF: Shown = { showChannelChats: false, showGatewayBot: false };

/** Settings over the app's runtime, its switches as core reports them. */
function settings(
  send: (command: BridgeCommand) => Promise<unknown>,
  connection = initialState.connection,
  shape: WindowShape | null = null,
  onClose = () => {},
  store: ReadsStore = { get: () => null, set: () => {} },
  engine = false,
  more: Partial<Runtime> = {},
  extra: Partial<ClawtrateState> = {},
  onOpen: ComponentProps<typeof Settings>["onOpen"] = () => {},
  onAddMachine?: () => void,
  layout?: Panes,
  atOwnMark = false,
) {
  const redact = (text: string) => text;
  const runtime = more.machines
    ? (more as Runtime)
    : ({
        ...(engine && { engine: true }),
        client: { store: { get: () => ({ connection }) } },
        ...more,
        send,
        redact,
        saves: createSwitchSaves(send, redact),
      } as unknown as Runtime);
  function Sheet({ visible, shown }: { visible: boolean; shown: Shown }) {
    const appearance = useAppearance(store);
    return createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        VerticalBarHost.Provider,
        { value: { shape, BarView: NativeBar } },
        createElement(Settings, {
          appearance,
          state: { ...initialState, ...extra, connection, ...shown },
          now: 0,
          visible,
          fullScreen: shape?.hasHinge === true,
          onClose,
          onOpen,
          onAddMachine,
          atOwnMark,
          ...(layout && { layout }),
        }),
      ),
    );
  }
  const sheet = (visible: boolean, shown: Shown) => createElement(Sheet, { visible, shown });
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(sheet(true, OFF), {
      createNodeMock: (node) => (node.props as { testID?: string }).testID ?? null,
    });
  });
  return {
    renderer,
    show: (visible: boolean, shown: Shown = OFF) =>
      act(() => renderer.update(sheet(visible, shown))),
  };
}

const NativeBar = (props: BarProps) => createElement("NativeBar", props);

it("F-622: Settings draws its header controls only when the vertical bar can't hold them", () => {
  const shape: WindowShape = {
    width: 459,
    height: 667,
    hasHinge: true,
    sizeClass: "compact",
    verticalBarEdge: "right",
    nativeBar: true,
    safeArea: { top: 0, bottom: 34, left: 0, right: 82 },
    regions: [],
  };
  for (const [verticalBarEdge, nativeBar, vertical] of [
    ["none", true, false],
    ["left", true, true],
    ["right", true, true],
    ["right", false, false],
  ] as const) {
    const close = vi.fn();
    const { renderer } = settings(
      async () => {},
      initialState.connection,
      {
        ...shape,
        verticalBarEdge,
        nativeBar,
      },
      close,
    );
    const native = renderer.root.findAllByType(NativeBar);
    const content = byRole(renderer, "button", SETTINGS_WORDS.close);
    expect(content).toHaveLength(vertical ? 0 : 1);
    expect(native).toHaveLength(vertical ? 1 : 0);
    const frame = renderer.root.findAll(
      (node) => String(node.type) === "SafeAreaView" && node.props.children,
    )[0]!;
    expect(frame.props.edges.includes("left")).toBe(vertical);
    expect(frame.props.edges.includes("right")).toBe(vertical);
    if (vertical) {
      expect(native[0]?.props.items).toMatchObject([{ id: "settings-close" }]);
      act(() => native[0]?.props.onItemPress({ nativeEvent: { id: "settings-close" } }));
      expect(close).toHaveBeenCalledOnce();
    }
    act(() => renderer.unmount());
  }
});

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}

/** The text VoiceOver can reach: none from a page under the one in front. */
function shownText(node: ReactTestInstance | string): string {
  if (typeof node === "string") return node;
  if (node.props.accessibilityElementsHidden === true) return "";
  return node.children.map(shownText).join("");
}

/** Out of VoiceOver's reach: inside an element hidden from accessibility. */
function hidden(node: ReactTestInstance): boolean {
  for (let at: ReactTestInstance | null = node; at; at = at.parent)
    if (
      at.props.accessibilityElementsHidden === true ||
      at.props.importantForAccessibility === "no-hide-descendants"
    )
      return true;
  return false;
}

const SWIFT_ROLES: Record<string, string> = {
  Toggle: "switch",
  Button: "button",
  NavigationLink: "button",
};

/** A SwiftUI view's accessibility traits, from its modifiers. */
function traits(node: ReactTestInstance): string[] {
  return ((node.props.modifiers ?? []) as Modifier[])
    .filter((each) => each.modifier === "accessibilityAddTraits")
    .flatMap((each) => each.args[0] as string[]);
}

function roleOf(node: ReactTestInstance): string | undefined {
  return (
    (node.props.accessibilityRole as string | undefined) ??
    (traits(node).includes("isHeader") ? "header" : SWIFT_ROLES[node.type as string])
  );
}

function nameOf(node: ReactTestInstance): string {
  return (
    (node.props.accessibilityLabel as string | undefined) ??
    (modifierOf(node.props, "accessibilityLabel") as string | undefined) ??
    (node.props.label as string | undefined) ??
    textOf(node)
  );
}

/** The elements VoiceOver reads with this role and name: its label, or else its text. */
function byRole(renderer: ReactTestRenderer, role: string, name: string): ReactTestInstance[] {
  return renderer.root.findAll(
    (node) =>
      typeof node.type === "string" &&
      roleOf(node) === role &&
      nameOf(node) === name &&
      !hidden(node),
  );
}

function theSwitch(renderer: ReactTestRenderer, name: string): ReactTestInstance {
  const found = byRole(renderer, "switch", name);
  expect(found, `one switch named "${name}"`).toHaveLength(1);
  return found[0]!;
}

/** A system switch as VoiceOver reads it: on or off, and whether it takes a tap. */
const switchState = (node: ReactTestInstance) => ({
  value: node.props.isOn as boolean,
  disabled: modifierOf(node.props, "disabled") === true,
});

async function flip(renderer: ReactTestRenderer, name: string, on: boolean) {
  const control = theSwitch(renderer, name);
  await act(async () => control.props.onIsOnChange(on));
}

function press(renderer: ReactTestRenderer, testID: string) {
  const button = renderer.root.find(
    (node) =>
      typeof node.type === "string" &&
      node.props.testID === testID &&
      typeof node.props.onPress === "function" &&
      !hidden(node),
  );
  act(() => button.props.onPress({ nativeEvent: {} }));
}

function searchSettings(renderer: ReactTestRenderer, query: string) {
  const field = renderer.root.findByProps({ testID: "settings-search" });
  act(() => field.props.onTextChange(query));
}

/** The system's Back on the stack of Settings' own pages: its path, less the page in front. */
function back(renderer: ReactTestRenderer, stack = 0) {
  const shown = renderer.root.findAll((node) => (node.type as string) === "NavigationStack")[
    stack
  ]!;
  act(() => shown.props.onPathChange((shown.props.path as string[]).slice(0, -1)));
}

/** The navigation bar's title over the page in front. */
function titles(renderer: ReactTestRenderer): string[] {
  return renderer.root
    .findAll((node) => (node.type as string) === "Toolbar" && !hidden(node))
    .map((node) => modifierOf(node.props, "navigationTitle") as string);
}

/** The headers of the groups on the page in front. */
function sectionTitles(renderer: ReactTestRenderer): string[] {
  return renderer.root
    .findAll((node) => (node.type as string) === "Section" && !hidden(node))
    .flatMap((node) => (node.props.title ? [node.props.title as string] : []));
}

/** Read out by VoiceOver, as SwiftUI text has no alert role. */
const said = (words: string) => native.announce.mock.calls.some(([spoken]) => spoken === words);

it("F-064: Appearance reads and saves the choice on this iPhone, with Accent selected for an existing install", () => {
  const values = new Map<string, string>();
  const store = {
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => void values.set(key, value),
  };
  const send = vi.fn();
  const open = () => settings(send, initialState.connection, null, undefined, store).renderer;
  let renderer = open();
  press(renderer, "bubbles-open");
  const selected = (name: string) =>
    traits(byRole(renderer, "button", name)[0]!).includes("isSelected");
  const checked = (neutral: boolean) => {
    expect(selected("Accent")).toBe(!neutral);
    expect(selected("Neutral")).toBe(neutral);
  };
  checked(false);
  press(renderer, "bubbles-neutral");
  checked(true);
  act(() => renderer.unmount());
  renderer = open();
  press(renderer, "bubbles-open");
  checked(true);
  press(renderer, "bubbles-accent");
  checked(false);
  act(() => renderer.unmount());
  renderer = open();
  press(renderer, "bubbles-open");
  checked(false);
  expect(send).not.toHaveBeenCalled();
  act(() => renderer.unmount());
});

it("F-064: if the device cannot read or save the choice, Appearance keeps Accent and reports the failed save", () => {
  const unavailable = () => {
    throw new Error("unavailable");
  };
  const { renderer } = settings(vi.fn(), initialState.connection, null, undefined, {
    get: unavailable,
    set: unavailable,
  });
  press(renderer, "bubbles-open");
  press(renderer, "bubbles-neutral");
  expect(traits(byRole(renderer, "button", "Accent")[0]!)).toContain("isSelected");
  expect(textOf(renderer.root)).toContain("This iPhone couldn't save the message color.");
  expect(said("This iPhone couldn't save the message color.")).toBe(true);
  act(() => renderer.unmount());
});

it("#3216: Recent on Home is a switch in Appearance, off by default, kept on this iPhone across a restart", async () => {
  const values = new Map<string, string>();
  const store = {
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => void values.set(key, value),
  };
  const send = vi.fn();
  const open = () => settings(send, initialState.connection, null, undefined, store).renderer;
  let renderer = open();
  expect(theSwitch(renderer, "Recent on Home").props.isOn).toBe(false);
  await flip(renderer, "Recent on Home", true);
  expect(theSwitch(renderer, "Recent on Home").props.isOn).toBe(true);
  act(() => renderer.unmount());
  renderer = open();
  expect(theSwitch(renderer, "Recent on Home").props.isOn).toBe(true);
  await flip(renderer, "Recent on Home", false);
  act(() => renderer.unmount());
  renderer = open();
  expect(theSwitch(renderer, "Recent on Home").props.isOn).toBe(false);
  expect(send).not.toHaveBeenCalled();
  act(() => renderer.unmount());
});

it("#3216: if the device cannot save Recent on Home, the switch stays off and says so", async () => {
  const unavailable = () => {
    throw new Error("unavailable");
  };
  const { renderer } = settings(vi.fn(), initialState.connection, null, undefined, {
    get: unavailable,
    set: unavailable,
  });
  await flip(renderer, "Recent on Home", true);
  expect(theSwitch(renderer, "Recent on Home").props.isOn).toBe(false);
  expect(textOf(renderer.root)).toContain("This iPhone couldn't save this choice.");
  expect(said("This iPhone couldn't save this choice.")).toBe(true);
  act(() => renderer.unmount());
});

it("#3216: Message color opens its page in sample mode too, titled by its name", () => {
  const { renderer } = settings(
    vi.fn(),
    initialState.connection,
    null,
    undefined,
    undefined,
    false,
    {
      sample: { leave: () => {} },
    } as Partial<Runtime>,
  );
  const row = byRole(renderer, "button", "Message color, Accent");
  expect(row).toHaveLength(1);
  press(renderer, "bubbles-open");
  expect(
    renderer.root.findAll((node) => node.props.testID === "messages-settings"),
  ).not.toHaveLength(0);
  expect(titles(renderer)).toEqual(["Message color"]);
  expect(byRole(renderer, "button", "Accent")).toHaveLength(1);
  expect(byRole(renderer, "button", "Neutral")).toHaveLength(1);
  act(() => renderer.unmount());
});

describe("Settings' device switches on iPhone", () => {
  it("F-562: Settings → Home and chats has the switch, found by its role and name, off by default; turning it on asks core to show the gateway's own bot", async () => {
    const send = vi.fn((_command: BridgeCommand) => Promise.resolve());
    const { renderer, show } = settings(send);
    press(renderer, "conversation-open");
    expect(titles(renderer)).toEqual([SETTINGS_WORDS.conversation]);
    expect(switchState(theSwitch(renderer, SETTINGS_WORDS.gatewayBot))).toEqual({
      value: false,
      disabled: false,
    });

    await flip(renderer, SETTINGS_WORDS.gatewayBot, true);
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: "setShowGatewayBot", on: true });
    expect(theSwitch(renderer, SETTINGS_WORDS.gatewayBot).props.isOn).toBe(true);
    // Core reports the choice kept: the switch shows it, and takes the next tap.
    show(true, { ...OFF, showGatewayBot: true });
    expect(switchState(theSwitch(renderer, SETTINGS_WORDS.gatewayBot))).toEqual({
      value: true,
      disabled: false,
    });
    expect(byRole(renderer, "switch", SETTINGS_WORDS.channelChats)[0]!.props.isOn).toBe(false);
  });

  type View = ReturnType<typeof settings>;
  const away = [
    {
      way: "closing Settings and opening it again",
      leave: ({ show }: View) => show(false),
      back: ({ renderer, show }: View) => {
        show(true);
        press(renderer, "conversation-open");
      },
    },
    {
      way: "opening Licenses and going Back",
      leave: ({ renderer }: View) => {
        back(renderer);
        press(renderer, "licenses-open");
      },
      back: ({ renderer }: View) => {
        back(renderer);
        press(renderer, "conversation-open");
      },
    },
  ];
  for (const setting of DEVICE_SWITCHES)
    for (const { way, leave, back } of away)
      it(`${FLOW[setting.id]}: a save of "${setting.label}" still on its way after ${way} is shown, takes no second save, then shows its failure and goes back`, async () => {
        const save = Promise.withResolvers<void>();
        const send = vi.fn((_command: BridgeCommand) => save.promise);
        const view = settings(send);
        const { renderer } = view;
        press(renderer, "conversation-open");
        await flip(renderer, setting.label, true);
        expect(send).toHaveBeenCalledExactlyOnceWith({ type: setting.command, on: true });

        leave(view);
        expect(byRole(renderer, "switch", setting.label)).toHaveLength(0);
        back(view);
        const reopened = theSwitch(renderer, setting.label);
        expect(switchState(reopened)).toEqual({ value: true, disabled: true });
        // A change that reaches the switch sends nothing while the first save is on its way.
        act(() => reopened.props.onIsOnChange(false));
        expect(send).toHaveBeenCalledTimes(1);

        await act(async () => save.reject(new Error("The Keychain could not keep the setting.")));
        expect(switchState(theSwitch(renderer, setting.label))).toEqual({
          value: false,
          disabled: false,
        });
        expect(textOf(renderer.root)).toContain("The Keychain could not keep the setting.");
        expect(said("The Keychain could not keep the setting.")).toBe(true);
      });

  for (const setting of DEVICE_SWITCHES)
    it(`${FLOW[setting.id]}: "${setting.label}" tapped again after its save and before core reports it shows the second choice, not the first save's`, async () => {
      const second = Promise.withResolvers<void>();
      const send = vi
        .fn((_command: BridgeCommand) => second.promise)
        .mockReturnValueOnce(Promise.resolve());
      const { renderer, show } = settings(send);
      press(renderer, "conversation-open");
      await flip(renderer, setting.label, true);
      expect(switchState(theSwitch(renderer, setting.label))).toEqual({
        value: true,
        disabled: false,
      });
      // Both taps fall inside one snapshot batch: core reports the first only after the second.
      await flip(renderer, setting.label, false);
      expect(send).toHaveBeenLastCalledWith({ type: setting.command, on: false });
      show(true, { ...OFF, [setting.stateKey]: true });
      expect(switchState(theSwitch(renderer, setting.label))).toEqual({
        value: false,
        disabled: true,
      });

      await act(async () => second.resolve());
      show(true, OFF);
      expect(switchState(theSwitch(renderer, setting.label))).toEqual({
        value: false,
        disabled: false,
      });
    });
});

/** Two computers, Pip on each unless `first` gives the first one's bots, and its notifications. */
function pairedSettings(
  connected: boolean,
  layout?: Panes,
  {
    push,
    bots,
    atOwnMark,
    withApp = false,
  }: { push?: Push; bots?: Bot[]; atOwnMark?: boolean; withApp?: boolean } = {},
) {
  const machines = createStore<readonly Runtime[]>([]);
  const add = vi.fn();
  const open = vi.fn();
  const session = {
    computer: "Garden Mac",
    named: true,
    host: "garden.example",
    name: "iPhone",
    forget: vi.fn(),
  };
  const row = (generation: number) => {
    const store = createStore<ClawtrateState>({
      ...initialState,
      connection: {
        ...initialState.connection,
        gatewayId: `engine-${generation}`,
        computer: session.computer,
        serverVersion: `1.${generation}.0`,
        canManage: connected,
        status: connected ? "connected" : "disconnected",
        gatewayUrl: "wss://garden.example/ws",
        ...(push && { pushKinds: true }),
        ...(push && generation === 1 && { pushOffUntil: true }),
      },
      bots: (generation === 1 && bots) || [{ id: "pip", name: "Pip" } as Bot],
    });
    const runtime = {
      generation,
      ...(generation === 1 && push && { push }),
      engine: true,
      engineSession: { ...session, withApp: withApp && generation === 2 },
      machines,
      client: {
        store,
        get state() {
          return store.get();
        },
      },
      drafts: createDrafts(memoryStorage(), store),
      send: vi.fn(async () => {}),
      redact: (s: string) => s,
      redactExcerpt: (s: string) => s,
    } as unknown as Runtime;
    return { runtime, store };
  };
  const { runtime: one } = row(1);
  const { runtime: two, store: second } = row(2);
  machines.set([one, two]);
  const { renderer } = settings(
    one.send,
    one.client.state.connection,
    null,
    () => {},
    undefined,
    true,
    one,
    one.client.state,
    open,
    add,
    layout,
    atOwnMark,
  );
  return { renderer, machines, one, two, second, open, add };
}

describe("Paired devices", () => {
  const phone = { id: "phone", name: "Phone", createdAt: 1, lastSeenAt: 2, connected: true };
  const laptop = { ...phone, id: "laptop", name: "Laptop", connected: false };

  async function openDevices(rows: unknown = [phone, laptop], manage = true) {
    const { renderer, one, two, second } = pairedSettings(true);
    native.announce.mockClear();
    native.alert.mockClear();
    native.prompt.mockClear();
    onTestFinished(() => {
      act(() => renderer.unmount());
      native.window.fontScale = 1;
    });
    const read = vi.fn(async (): Promise<unknown> => rows);
    const call = vi.fn(async (): Promise<unknown> => null);
    const connect = (change: Partial<ConnectionState>) =>
      act(() =>
        second.update((state) => ({ ...state, connection: { ...state.connection, ...change } })),
      );
    connect({ canManage: manage });
    for (const runtime of [one, two]) {
      const client = Object.assign(runtime.client, { read, call }) as unknown as EngineClient;
      runtime.pairedDevices = pairedDevicesHost(() => ({ client, self: phone.id }));
    }
    const tap = (label: string) =>
      byRole(renderer, "button", label)[0]!.props.onPress({ nativeEvent: {} });
    const confirm = () =>
      native.alert.mock.calls.at(-1)![2].find((button) => button.style === "destructive")!
        .onPress!();
    const save = (name: string) =>
      native.prompt.mock.calls.at(-1)![2].find((button) => button.text === "Save")!.onPress!(name);
    press(renderer, "gateway-details-open");
    expect(read).not.toHaveBeenCalled();
    press(renderer, "machine-open-2");
    await act(async () => {});
    expect(sectionTitles(renderer)).toContain("Paired devices");
    return {
      renderer,
      read,
      call,
      connect,
      tap,
      confirm,
      save,
      text: () => shownText(renderer.root),
    };
  }

  it("#8238: the phone identifies itself, names the team member and tells equal names apart even at the same second", async () => {
    native.window.fontScale = 3.1;
    const { renderer, text, tap, call } = await openDevices([
      {
        ...phone,
        id: "other",
        connected: false,
        person: { name: "Member" },
        by: { name: "Inviter" },
      },
      phone,
    ]);
    expect(text()).toContain("This device");
    expect(text()).toContain("Member");
    expect(text()).not.toContain("Inviter");
    expect(text()).toContain("Last seen");
    expect(text()).toContain("ID ending ther");
    expect(text()).toContain("ID ending hone");
    const remove = renderer.root.findAll(
      (node) => String(node.type) === "Button" && nameOf(node).startsWith("Remove Phone"),
    );
    expect(remove).toHaveLength(1);
    expect(nameOf(remove[0]!)).toContain("ID ending ther");
    const label = remove[0]!.find((node) => String(node.type) === "Text");
    expect(modifierOf(label.props, "frame")).toMatchObject({ minHeight: 44, maxWidth: Infinity });
    expect(String(remove[0]!.parent!.type)).toBe("VStack");
    tap(nameOf(remove[0]!));
    expect(native.alert.mock.calls[0]![1]).toContain("ID ending ther");
    expect(call).not.toHaveBeenCalled();
  });

  it("#8238: a protected device explains the restriction and only mayRemove allows removal", async () => {
    const { renderer, text, tap, confirm, call } = await openDevices([
      { ...phone, cantChange: true, mayRemove: true },
      { ...laptop, cantChange: true },
      { ...laptop, id: "other", name: "Tablet", cantChange: true, mayRemove: true },
    ]);
    for (const label of [
      "Rename Phone",
      "Remove Phone",
      "Rename Laptop",
      "Remove Laptop",
      "Rename Tablet",
    ])
      expect(byRole(renderer, "button", label)).toEqual([]);
    expect(text()).toContain("permission to rename or remove this device");
    expect(text()).toContain("permission to rename this device");
    tap("Remove Tablet");
    await act(confirm);
    expect(call).toHaveBeenCalledExactlyOnceWith("device.revoke", { deviceId: "other" });
  });

  it("#8238: Rename checks the name, sends a trimmed change and reads back the engine's list", async () => {
    const { renderer, tap, save, call, read, text } = await openDevices();
    tap("Rename Phone");
    expect(native.prompt.mock.calls[0]![4]).toBe("Phone");
    await act(() => save(" Phone "));
    tap("Rename Phone");
    await act(() => save("a".repeat(61)));
    expect(text()).toContain("That name can't be used.");
    expect(call).not.toHaveBeenCalled();
    read.mockResolvedValueOnce([{ ...phone, name: "New phone" }, laptop]);
    tap("Rename Phone");
    await act(() => save(" New phone "));
    expect(call).toHaveBeenCalledExactlyOnceWith("device.rename", {
      deviceId: "phone",
      name: "New phone",
    });
    expect(text()).toContain("Renamed to New phone");
    expect(byRole(renderer, "button", "Rename New phone")).toHaveLength(1);
    expect(textOf(renderer.root.findByProps({ testID: "gateway-device" }))).toBe("New phone");
  });

  it("#8238: this iPhone keeps its confirmed new name when the list can't be read after it", async () => {
    const { renderer, tap, save, read, text } = await openDevices();
    read.mockRejectedValueOnce(new Error("lost"));
    tap("Rename Phone");
    await act(() => save("New phone"));
    expect(text()).toContain("couldn't read the paired devices");
    expect(textOf(renderer.root.findByProps({ testID: "gateway-device" }))).toBe("New phone");
  });

  it("#8238: Remove asks first, waits for confirmation from the engine, then refreshes and announces", async () => {
    const { renderer, tap, confirm, call, read, text } = await openDevices();
    const answer = Promise.withResolvers<void>();
    call.mockReturnValueOnce(answer.promise);
    tap("Remove Laptop");
    expect(native.alert.mock.calls[0]).toMatchObject([
      "Remove Laptop?",
      `Laptop will no longer open the bots on ${titles(renderer)[0]}. To use it again, pair it with a new code.`,
      [{ style: "cancel" }, { text: "Remove", style: "destructive" }],
    ]);
    expect(call).not.toHaveBeenCalled();
    act(() => {
      void confirm();
    });
    expect(call).toHaveBeenCalledExactlyOnceWith("device.revoke", { deviceId: "laptop" });
    expect(said("Removed Laptop")).toBe(false);
    read.mockResolvedValueOnce([phone]);
    await act(async () => answer.resolve());
    expect(said("Removed Laptop")).toBe(true);
    expect(text()).not.toContain("Last seen");
  });

  it("#8238: no manage grant reads nothing, and a refused list has no retry", async () => {
    const { renderer, read, connect, text } = await openDevices([], false);
    expect(read).not.toHaveBeenCalled();
    expect(text()).toContain("doesn't have permission to view");
    read.mockRejectedValueOnce(new EngineRefusal("not allowed"));
    connect({ canManage: true });
    await act(async () => {});
    expect(text()).toContain("doesn't have permission to view");
    expect(byRole(renderer, "button", "Try again")).toEqual([]);
    connect({ canManage: false, onlyReads: true });
    await act(async () => {});
    expect(text()).toContain("isn't marked as yours");
  });

  it("#8238: an unreadable list can be retried and a refused change never says Removed", async () => {
    const { renderer, tap, confirm, read, call, text } = await openDevices(null);
    expect(text()).toContain("couldn't read the paired devices");
    read.mockResolvedValue([phone, laptop]);
    await act(() => tap("Try again"));
    read.mockResolvedValueOnce([phone, { ...laptop, cantChange: true }]);
    call.mockRejectedValueOnce(new EngineRefusal("not allowed"));
    tap("Remove Laptop");
    await act(confirm);
    expect(text()).toContain("Nothing changed.");
    expect(byRole(renderer, "button", "Remove Laptop")).toEqual([]);
    expect(said("Removed Laptop")).toBe(false);
  });

  it("#8238: an old confirmation sends nothing after a new list, a reconnect or loss of permission", async () => {
    const { tap, confirm, save, call, connect, text } = await openDevices();
    tap("Remove Laptop");
    tap("Rename Phone");
    await act(() => save("New phone"));
    await act(confirm);
    expect(text()).toContain("Nothing was sent.");
    tap("Remove Laptop");
    connect({ hello: 2 });
    await act(confirm);
    expect(text()).toContain("Nothing was sent.");
    tap("Remove Laptop");
    connect({ canManage: false });
    await act(confirm);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("#8238: switching computers discards an open confirmation and a late answer, even with identical device ids", async () => {
    const { renderer, tap, confirm, call, read, text } = await openDevices();
    const answer = Promise.withResolvers<void>();
    call.mockReturnValueOnce(answer.promise);
    tap("Rename Phone");
    const save = native.prompt.mock.calls[0]![2][1]!.onPress!;
    tap("Remove Laptop");
    act(() => {
      void confirm();
    });
    back(renderer);
    press(renderer, "machine-open-1");
    await act(async () => {});
    await act(() => save("Other phone"));
    await act(async () => answer.resolve());
    expect(call).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(text()).not.toContain("Removed Laptop");
    expect(said("Removed Laptop")).toBe(false);
  });

  it("#8238: a late list cannot replace another computer's devices or make its buttons stale", async () => {
    const { renderer, read, tap, confirm, call, text } = await openDevices(null);
    const late = Promise.withResolvers<unknown>();
    read.mockReturnValueOnce(late.promise).mockResolvedValue([phone, laptop]);
    act(() => {
      void tap("Try again");
    });
    back(renderer);
    press(renderer, "machine-open-1");
    await act(async () => late.resolve([{ ...phone, name: "Old phone" }]));
    expect(text()).not.toContain("Old phone");
    tap("Remove Laptop");
    await act(confirm);
    expect(call).toHaveBeenCalledExactlyOnceWith("device.revoke", { deviceId: "laptop" });
  });

  it("#8238: losing the connection after sending leaves the removal unknown across reconnect", async () => {
    const { tap, confirm, call, connect, read, text } = await openDevices();
    const answer = Promise.withResolvers<void>();
    call.mockReturnValueOnce(answer.promise);
    tap("Remove Laptop");
    act(() => {
      void confirm();
    });
    connect({ status: "disconnected" });
    await act(async () => answer.reject(new OutcomeUnknownError()));
    expect(text()).toContain("couldn't confirm whether Laptop was removed");
    read.mockResolvedValueOnce([phone]);
    connect({ status: "connected", hello: 2 });
    await act(async () => {});
    expect(text()).toContain("couldn't confirm whether Laptop was removed");
    expect(text()).not.toContain("Nothing changed.");
    expect(said("Removed Laptop")).toBe(false);
    expect(call).toHaveBeenCalledTimes(1);
  });
});

it("#3617: opened from a chat's Mark as yours, Settings shows this computer's page, and Back goes to Computers", () => {
  const { renderer } = pairedSettings(true, undefined, { atOwnMark: true });
  expect(titles(renderer)).toEqual(["Garden Mac 1"]);
  back(renderer);
  expect(titles(renderer)).toEqual(["Computers"]);
  act(() => renderer.unmount());
});

it("#3721: Machines reconnects only the chosen computer and can add another pairing", () => {
  const { renderer, one, two, add } = pairedSettings(false);
  press(renderer, "gateway-details-open");
  press(renderer, "machine-open-2");
  expect(titles(renderer)).toEqual(["Garden Mac 2"]);
  expect(shownText(renderer.root)).toContain("Reconnect to check for updates.");
  press(renderer, "reconnect");
  expect(two.send).toHaveBeenCalledWith(expect.objectContaining({ type: "retry" }));
  expect(one.send).not.toHaveBeenCalled();
  back(renderer);
  press(renderer, "add-machine");
  expect(add).toHaveBeenCalledOnce();
  act(() => renderer.unmount());
});

it("#4280: the page of a Mac's engine that runs while Clawtrate is open says so in full under its title, and the two engines' Forget questions differ", () => {
  const { renderer } = pairedSettings(true, undefined, { withApp: true });
  press(renderer, "gateway-details-open");
  const page = (generation: number) => {
    press(renderer, `machine-open-${generation}`);
    const line = renderer.root.findAllByProps({ testID: "machine-full-name" });
    const { computer } = renderer.root.findByType("ForgetComputer" as never).props;
    const shown = [
      titles(renderer),
      line.slice(0, 1).map(textOf),
      MACHINE_WORDS.forgetTitle(computer),
    ];
    back(renderer);
    return shown;
  };
  const open = "Garden Mac, while Clawtrate is open";
  expect(page(1)).toEqual([["Garden Mac"], [], "Forget Garden Mac?"]);
  expect(page(2)).toEqual([[open], [open], "Forget Garden Mac (while Clawtrate is open)?"]);
  act(() => renderer.unmount());
});

describe("#6407: the engine that the Clawtrate app on a Mac runs", () => {
  const byApp = "The Clawtrate app on Garden Mac updates it.";
  const check = { type: "checkEngineUpdate" };
  const shown = (renderer: ReactTestRenderer, id: string) =>
    renderer.root
      .findAll((node) => typeof node.type === "string" && node.props.testID === id && !hidden(node))
      .map(textOf);
  const refused = { engineUpdate: { phase: "failed", reason: "not-packaged" } } as const;

  it("says that the app there updates it, with nothing to press, and is never asked for an update", () => {
    const { renderer, one, two, second } = pairedSettings(true, undefined, { withApp: true });
    press(renderer, "gateway-details-open");
    press(renderer, "machine-open-2");
    const says = () => {
      expect(shown(renderer, "engine-update-row-line")).toEqual([byApp]);
      expect(shown(renderer, "engine-update-open")).toEqual([]);
      expect(shown(renderer, "engine-check")).toEqual([]);
      expect(shownText(renderer.root)).not.toContain("Couldn't check for updates");
    };
    says();
    // Also over what a check answered before the phone knew that the app runs it.
    act(() => second.update((state) => ({ ...state, ...refused })));
    says();
    expect(two.send).not.toHaveBeenCalled();
    // The Mac's other engine, which runs in the background, is still asked.
    expect(one.send).toHaveBeenCalledExactlyOnceWith(check);
    act(() => renderer.unmount());
  });

  it("names the computer by its number beside another Mac of that name", () => {
    const { renderer, one, two, machines } = pairedSettings(true, undefined, { withApp: true });
    Object.assign(one.engineSession!, { withApp: true });
    act(() => machines.set([one, two]));
    press(renderer, "gateway-details-open");
    press(renderer, "machine-open-2");
    expect(shown(renderer, "engine-update-row-line")).toEqual([
      "The Clawtrate app on Garden Mac 2 updates it.",
    ]);
    act(() => renderer.unmount());
  });

  it("while it is away, also after a fresh start of the iPhone app, its page has the same row, and promises no check once it is back", () => {
    const { renderer, second } = pairedSettings(false, undefined, { withApp: true });
    // The iPhone doesn't keep the version between launches.
    act(() =>
      second.update((state) => ({
        ...state,
        connection: { ...state.connection, serverVersion: null },
      })),
    );
    press(renderer, "gateway-details-open");
    press(renderer, "machine-open-2");
    expect(shown(renderer, "engine-update-row-line")).toEqual([byApp]);
    expect(shownText(renderer.root)).toContain("Software update");
    expect(shown(renderer, "engine-update-access")).toEqual([]);
    back(renderer);
    press(renderer, "machine-open-1");
    expect(shown(renderer, "engine-update-row-line")).toEqual([]);
    expect(shown(renderer, "engine-update-access")).toEqual(["Reconnect to check for updates."]);
    act(() => renderer.unmount());
  });

  it("says so to a person without permission to update, and to one who can't run the computer that only its owner updates", () => {
    const { renderer, second } = pairedSettings(true, undefined, { withApp: true });
    const may = (change: Partial<ConnectionState>) =>
      act(() =>
        second.update((state) => ({ ...state, connection: { ...state.connection, ...change } })),
      );
    may({ canManage: false });
    press(renderer, "gateway-details-open");
    press(renderer, "machine-open-2");
    expect(shown(renderer, "engine-update-row-line")).toEqual([byApp]);
    expect(shown(renderer, "engine-update-access")).toEqual([]);
    may({ cantRunComputer: true });
    expect(shown(renderer, "engine-update-row-line")).toEqual([]);
    expect(shown(renderer, "engine-update-access")).toEqual([
      "Only the owner can install updates.",
    ]);
    act(() => renderer.unmount());
  });

  it("is asked once as soon as it says that the app no longer runs it", () => {
    const { renderer, one, two, machines } = pairedSettings(true, undefined, { withApp: true });
    press(renderer, "gateway-details-open");
    press(renderer, "machine-open-2");
    expect(two.send).not.toHaveBeenCalled();
    Object.assign(two.engineSession!, { withApp: false });
    act(() => machines.set([one, two]));
    expect(two.send).toHaveBeenCalledExactlyOnceWith(check);
    expect(shown(renderer, "engine-update-row-line")).toEqual([]);
    act(() => renderer.unmount());
  });

  it("one that runs in the background, or is too old to say, is asked and keeps today's words", () => {
    const { renderer, two, second } = pairedSettings(true);
    press(renderer, "gateway-details-open");
    press(renderer, "machine-open-2");
    expect(two.send).toHaveBeenCalledExactlyOnceWith(check);
    act(() => second.update((state) => ({ ...state, ...refused })));
    expect(shown(renderer, "engine-update-row-line")).toEqual([
      "Couldn't check for updates on Garden Mac 2.",
    ]);
    press(renderer, "engine-update-open");
    expect(shown(renderer, "engine-update-line")).toEqual([
      "Clawtrate on Garden Mac 2 wasn't installed from a release, so update it the way it was installed.",
    ]);
    act(() => renderer.unmount());
  });
});

it("#5753: Computers says Add computer, the Mac's word, to pair another", () => {
  const { renderer } = pairedSettings(false);
  press(renderer, "gateway-details-open");
  expect(byRole(renderer, "button", computersWords.add).map((node) => node.props.testID)).toEqual([
    "add-machine",
  ]);
  act(() => renderer.unmount());
});

it("#113: a second computer's detail and picker use its own update, even with matching names", () => {
  const { renderer, one, two, second, machines } = pairedSettings(true);
  const picker = () => renderer.root.findByProps({ testID: "settings-computer" });
  expect(picker().props.selection).toBe(1);
  expect(one.send).toHaveBeenCalledExactlyOnceWith({ type: "checkEngineUpdate" });
  expect(two.send).not.toHaveBeenCalled();
  press(renderer, "gateway-details-open");
  expect(
    byRole(renderer, "button", "Garden Mac 2, Clawtrate 1.2.0 · On your Wi-Fi, Connected"),
  ).toHaveLength(1);
  press(renderer, "machine-open-2");
  expect(two.send).toHaveBeenCalledExactlyOnceWith({ type: "checkEngineUpdate" });
  act(() =>
    second.update((state) => ({
      ...state,
      engineUpdate: { phase: "available", current: "1.2.0", newest: "1.3.0" },
    })),
  );
  press(renderer, "engine-update-open");
  expect(shownText(renderer.root)).toContain("Clawtrate 1.3.0 is available for Garden Mac 2");
  press(renderer, "engine-update-close");
  back(renderer);
  back(renderer);
  expect(picker().props.selection).toBe(1);
  searchSettings(renderer, "garden mac 2 update");
  press(renderer, "machine-open-2");
  expect(titles(renderer)).toEqual(["Garden Mac 2"]);
  back(renderer);
  expect(titles(renderer)).toEqual(["Settings"]);
  searchSettings(renderer, "");
  act(() => picker().props.onSelectionChange(2));
  expect(byRole(renderer, "button", "Update Clawtrate on Garden Mac 2, 1.3.0")).toHaveLength(1);
  press(renderer, "engine-update-open");
  press(renderer, "engine-update-start");
  expect(two.send).toHaveBeenCalledTimes(2);
  expect(two.send).toHaveBeenLastCalledWith({ type: "updateEngine" });
  act(() => machines.set([one]));
  expect(renderer.root.findAllByProps({ testID: "engine-update-sheet" })).toHaveLength(0);
  expect(renderer.root.findAllByProps({ testID: "settings-computer" })).toHaveLength(0);
  expect(one.send).toHaveBeenCalledTimes(1);
  act(() => renderer.unmount());
});

it("#113: searching by bot and setting opens the profile on the selected computer", () => {
  const { renderer, open, two } = pairedSettings(true);
  const picker = renderer.root.findByProps({ testID: "settings-computer" });
  act(() => picker.props.onSelectionChange(2));
  searchSettings(renderer, "  MODEL  pip ");
  expect(shownText(renderer.root)).not.toContain("Message color");
  press(renderer, "settings-bot-pip");
  expect(open).toHaveBeenCalledExactlyOnceWith(two, {
    name: "profile",
    page: "overview",
    botId: "pip",
    fromHome: true,
    ...gatewayStamp(two.client.state.connection),
  });
  act(() => renderer.unmount());
});

it("#113: search narrows to a working setting, reports no matches, and resets when Settings closes", async () => {
  const save = vi.fn();
  const { renderer, show } = settings(vi.fn(), initialState.connection, null, () => {}, {
    get: () => null,
    set: save,
  });
  searchSettings(renderer, "home Recent");
  expect(shownText(renderer.root)).not.toContain("Message color");
  await flip(renderer, "Recent on Home", true);
  expect(save).toHaveBeenCalledWith("clawtrate.homeRecent", "on");
  searchSettings(renderer, "discord");
  expect(theSwitch(renderer, SETTINGS_WORDS.channelChats)).toBeDefined();
  searchSettings(renderer, "nothing like this");
  expect(shownText(renderer.root)).toContain("No matching settings");
  show(false);
  show(true);
  expect(byRole(renderer, "button", "Message color, Accent")).toHaveLength(1);
  expect(switchState(theSwitch(renderer, "Recent on Home")).value).toBe(true);
  act(() => renderer.unmount());
});

it("F-664: iPhone Settings on the engine keeps its first-level rows, and Machines leads to the machine's connection state, details, actual access and Forget (Simulator: the engine's F-002 join and F-003 F-009 Machines checks)", async () => {
  const session = {
    computer: "Garden Mac",
    named: true,
    host: "garden.example:4410",
    name: "Pip's iPhone",
  };
  const { renderer } = settings(
    vi.fn(),
    {
      ...initialState.connection,
      status: "connected",
      computer: "Garden Mac",
      gatewayUrl: "wss://garden.example:4410/ws",
      deviceId: "phone-device-identifier",
      scopes: ["read", "operate", "manage"],
      serverVersion: "0.4.0",
    },
    null,
    () => {},
    undefined,
    true,
    { engineSession: { ...session, forget: vi.fn() } },
  );
  const visible = (id: string) =>
    renderer.root.findAll(
      (node) => typeof node.type === "string" && node.props.testID === id && !hidden(node),
    );
  const rows = () =>
    renderer.root
      .findAll(
        (node) => typeof node.type === "string" && roleOf(node) === "button" && !hidden(node),
      )
      .map((node) => node.props.testID);
  const facts = {
    "gateway-address": "garden.example:4410",
    "gateway-device": "Pip's iPhone",
    "gateway-device-id": "phone-de",
    "engine-access": "Everything",
    "gateway-version": "Clawtrate 0.4.0",
  };
  expect(rows()).toEqual([
    "usage-open",
    "providers-open",
    "gateway-details-open",
    "turn-limit-open",
    "bubbles-open",
    "privacy-open",
    "licenses-open",
    "settings-close",
  ]);
  expect(byRole(renderer, "button", "Computers, Garden Mac · Connected")).toHaveLength(1);
  expect(visible("settings-gateway-actions")).toEqual([]);
  expect(visible("settings-version").map(textOf)).toEqual(["0.1.0"]);
  for (const id of Object.keys(facts)) expect(visible(id)).toEqual([]);
  press(renderer, "gateway-details-open");
  expect(titles(renderer)).toEqual(["Computers"]);
  press(renderer, "machine-open");
  expect(titles(renderer)).toEqual(["Garden Mac"]);
  for (const [id, value] of Object.entries(facts)) expect(visible(id).map(textOf)).toEqual([value]);
  expect(rows()).not.toContain("gateways-open");
  expect(rows()).not.toContain("disconnect");
  expect(visible("granted-scopes")).toEqual([]);
  expect(byRole(renderer, "button", "Copy device ID")).toHaveLength(1);
  expect(textOf(visible("gateway-details")[0]!)).not.toContain("phone-device-identifier");
  await act(async () => press(renderer, "gateway-device-copy"));
  expect(native.copy).toHaveBeenCalledWith("phone-device-identifier", "Copied device ID");
  // Forget asks first (ForgetComputer; its confirm is in engine-join-screens.test.ts).
  expect(renderer.root.findByType("ForgetComputer" as never).props).toEqual(
    expect.objectContaining({ computer: "Garden Mac", destructive: true }),
  );
  back(renderer);
  expect(titles(renderer)).toEqual(["Computers"]);
  back(renderer);
  expect(titles(renderer)).toEqual([SETTINGS_WORDS.title]);
  expect(visible("gateway-details")).toEqual([]);
  await act(async () => renderer.unmount());
});

it("F-664: on the engine, a machine's page binds Reconnect to the displayed disconnected connection", () => {
  const send = vi.fn(async () => {});
  const connection = {
    ...initialState.connection,
    status: "disconnected" as const,
    target: 21,
    gatewayId: "first",
    computer: "Garden Mac",
    gatewayUrl: "wss://garden.example:4410/ws",
    scopes: ["read"],
  };
  const { renderer } = settings(send, connection, null, () => {}, undefined, true);
  expect(byRole(renderer, "button", "Computers, Garden Mac · Can't reach right now")).toHaveLength(
    1,
  );
  press(renderer, "gateway-details-open");
  press(renderer, "machine-open");
  press(renderer, "reconnect");
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: "retry",
    stamp: gatewayStamp(connection),
  });
  act(() => renderer.unmount());
});

// F-020's Simulator check waits for this state after tapping Disconnect (#1949).
it("F-020: after Disconnect, the Settings top level says Disconnected in the gateway row", () => {
  const { renderer } = settings(vi.fn(), {
    ...initialState.connection,
    status: "disconnected",
    gatewayUrl: "wss://gateway.example:9443/route",
  });
  const shown = renderer.root.findAll(
    (node) =>
      typeof node.type === "string" &&
      node.props.testID === "settings-gateway-state" &&
      !hidden(node),
  );
  expect(shown.map(textOf)).toEqual(["Disconnected"]);
  act(() => renderer.unmount());
});

/**
 * Each state a computer's or a gateway's row can be in: its words, its dot, and whether Reconnect
 * is offered. Between tries the app is still trying by itself, so it is grey (rule 13).
 */
const LINK_STATES = [
  [{ status: "reconnecting", retryAt: 6_000 }, "Offline, trying again", DARK["text-faint"], true],
  [{ status: "connecting", retryAt: null }, "Connecting", DARK["text-faint"], false],
  [
    {
      status: "error",
      retryAt: null,
      error: { code: "UNREACHABLE", message: "Connection refused.", hint: null },
    },
    "Offline",
    DARK.danger,
    true,
  ],
  [{ status: "pairing", retryAt: null }, "Pairing pending", DARK.warn, false],
  [{ status: "disconnected", retryAt: null }, "Disconnected", DARK["text-faint"], true],
] as const;

/** The words in front with this test ID, and the colour of the dot drawn beside them. */
function stateShown(renderer: ReactTestRenderer, id: string) {
  const words = renderer.root.find(
    (node) => typeof node.type === "string" && node.props.testID === id && !hidden(node),
  );
  let row = words.parent;
  while (row && String(row.type) !== "HStack") row = row.parent;
  const dot = row!.find(
    (node) => String(node.type) === "Image" && node.props.systemName === "circle.fill",
  );
  return { words: textOf(words), color: dot.props.color as string };
}

it("#1435: on a gateway, Settings' gateway row and its State say what the app does while it tries again by itself, grey, with Reconnect while it is offline", () => {
  for (const [change, words, color, reconnect] of LINK_STATES) {
    const { renderer } = settings(vi.fn(), {
      ...initialState.connection,
      gatewayUrl: "wss://gateway.example:9443/route",
      ...change,
    });
    expect(stateShown(renderer, "settings-gateway-state"), change.status).toEqual({ words, color });
    expect(byRole(renderer, "button", `gateway.example, ${words}`), change.status).toHaveLength(1);
    press(renderer, "gateway-details-open");
    expect(stateShown(renderer, "gateway-state-text"), change.status).toEqual({ words, color });
    expect(byRole(renderer, "button", "Reconnect"), change.status).toHaveLength(reconnect ? 1 : 0);
    act(() => renderer.unmount());
  }
});

it("#1435: on the engine, the computer's page says what the app does while it tries again by itself, grey, with Reconnect while it is offline", () => {
  for (const [change, words, color, reconnect] of LINK_STATES) {
    const { renderer } = settings(
      vi.fn(async () => {}),
      {
        ...initialState.connection,
        gatewayId: "first",
        computer: "Garden Mac",
        gatewayUrl: "wss://garden.example:4410/ws",
        ...change,
      },
      null,
      () => {},
      undefined,
      true,
    );
    press(renderer, "gateway-details-open");
    press(renderer, "machine-open");
    expect(titles(renderer)).toEqual(["Garden Mac"]);
    expect(stateShown(renderer, "gateway-state-text"), change.status).toEqual({ words, color });
    expect(byRole(renderer, "button", "Reconnect"), change.status).toHaveLength(reconnect ? 1 : 0);
    act(() => renderer.unmount());
  }
});

it("#1435: with two computers, each one's row in Settings says what the app does while it tries again by itself, grey, and so does its page, with Reconnect while it is offline", () => {
  for (const [change, words, color, reconnect] of LINK_STATES) {
    const { renderer, second } = pairedSettings(true);
    act(() =>
      second.update((state) => ({ ...state, connection: { ...state.connection, ...change } })),
    );
    press(renderer, "gateway-details-open");
    const [row] = byRole(
      renderer,
      "button",
      `Garden Mac 2, Clawtrate 1.2.0 · On your Wi-Fi, ${words}`,
    );
    expect(row, change.status).toBeDefined();
    const dot = row!.find(
      (node) => String(node.type) === "Image" && node.props.systemName === "circle.fill",
    );
    expect(dot.props.color, change.status).toBe(color);
    press(renderer, "machine-open-2");
    expect(stateShown(renderer, "gateway-state-text"), change.status).toEqual({ words, color });
    expect(byRole(renderer, "button", "Reconnect"), change.status).toHaveLength(reconnect ? 1 : 0);
    act(() => renderer.unmount());
  }
});

it("F-664: iPhone clears the two former conversation preferences without touching other settings", () => {
  native.settings.get.mockImplementation((key) =>
    key === "clawtrate.thinking" ? "hide" : key === "clawtrate.commands" ? "show" : "kept",
  );
  native.settings.set.mockClear();
  removeLegacyConversationSettings();
  expect(native.settings.set).toHaveBeenCalledExactlyOnceWith({
    "clawtrate.thinking": null,
    "clawtrate.commands": null,
  });
  native.settings.get.mockReset();
  native.settings.set.mockClear();
});

describe("Settings' access on iPhone", () => {
  /** The host elements, as drawn, with this id. */
  const drawn = (renderer: ReactTestRenderer, testID: string) =>
    renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === testID);
  const connected = {
    ...initialState.connection,
    status: "connected" as const,
    gatewayUrl: "wss://gateway.example",
    paired: true,
  };

  it("on a connection that reads, says so and asks for nothing", () => {
    const send = vi.fn((_command: BridgeCommand) => Promise.resolve());
    const { renderer } = settings(send, {
      ...connected,
      scopes: ["operator.read"],
      gatewayRequestedScopes: ["operator.read"],
    });
    press(renderer, "gateway-details-open");
    const [line] = drawn(renderer, "settings-access");
    expect(line!.props.accessibilityLabel).toBe("Read-only");
    expect(send).not.toHaveBeenCalled();
  });

  it("on a connection that writes, shows no access line and nothing to ask", () => {
    const writes = ["operator.read", "operator.write", "operator.approvals", "operator.questions"];
    const { renderer } = settings(() => Promise.resolve(), {
      ...connected,
      scopes: writes,
      gatewayRequestedScopes: writes,
      canOperate: true,
    });
    press(renderer, "gateway-details-open");
    expect(drawn(renderer, "settings-access")).toEqual([]);
  });
});

/** The figures the usage list and Pip's detail get on a read-only connection. */
function readUsage(command: BridgeCommand): unknown {
  if (command.type === "readUsageHistory") return null;
  if (command.type === "readUsageLimits")
    return parseLimits({
      updatedAt: 1000,
      providers: [
        {
          provider: "example",
          displayName: "Example provider",
          windows: [
            { label: "Weekly", usedPercent: 79.7, resetAt: new Date(2026, 10, 20, 12).getTime() },
          ],
        },
      ],
    });
  if (command.type !== "readUsage") throw new Error("unexpected command");
  const figure = figureOf({
    totals: command.botId
      ? { totalTokens: 200, input: 120, output: 80, cacheRead: 0, missingCostEntries: 1 }
      : { totalTokens: 1000, totalCost: 2 },
    cacheStatus: { status: command.period === "today" ? "refreshing" : "fresh" },
  });
  return {
    botId: command.botId,
    period: command.period,
    range: { startDate: "2026-11-01", endDate: "2026-11-29", timeZone: command.timeZone },
    figure,
    bots: command.botId
      ? null
      : [
          {
            botId: "pip",
            figure: { ...figure, tokens: { ...figure.tokens, total: 200 } },
            error: null,
          },
          { botId: "other", figure, error: null },
          { botId: "unavailable", figure: null, error: "missing" },
        ],
    tasks: null,
    tasksOmitted: 0,
    tasksCapped: false,
    detailCounting: false,
    detailError: null,
    sources: command.botId
      ? { people: 120, bots: 80, routines: 0, unattributed: 0, partial: false }
      : null,
  } satisfies UsageReport;
}

const USAGE_NOW = Date.UTC(2026, 10, 29, 12);
const READ_AT = USAGE_NOW - 5 * 60_000;

async function usageSettings(
  handle = async (command: BridgeCommand) => readUsage(command),
  token = "fixture-secret",
  onClose = () => {},
  engine = false,
) {
  const send = vi.fn(handle);
  let state: ClawtrateState = {
    ...initialState,
    discovery: { ...initialState.discovery, status: "ready" },
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayId: "fixture",
      target: 1,
      connectedAt: 1,
      gatewayUrl: "wss://gateway.example.test:3333/ws",
    },
  };
  let shape: WindowShape | null = null;
  let layout: Panes = { kind: "stack" };
  let visible = true;
  let now = USAGE_NOW;
  const secrets = createSecrets();
  secrets.learn("connection", JSON.stringify({ token }));
  const runtime = {
    send,
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
    client: { store: { get: () => state, subscribe: () => () => {} } },
    drafts: createDrafts(memoryStorage()),
    saves: createSwitchSaves(send, secrets.redact),
    ...(engine && { engine: true }),
  } as unknown as Runtime;
  const tree = () =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(
          VerticalBarHost.Provider,
          { value: { shape, BarView: NativeBar } },
          createElement(Settings, {
            appearance: {
              bubbles: "accent",
              chooseBubbles: () => {},
              recent: false,
              chooseRecent: () => {},
            },
            state,
            now,
            layout,
            visible,
            fullScreen: shape?.hasHinge === true,
            onClose,
            onOpen: () => {},
          }),
        ),
      ),
    );
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree(), {
      createNodeMock: (element) => (element.props as { testID?: string }).testID ?? null,
    });
  });
  /** The one element with this id that VoiceOver can reach. */
  const byId = (id: string) => {
    const shown = renderer.root.findAll(
      (node) => typeof node.type === "string" && node.props.testID === id && !hidden(node),
    );
    if (shown.length !== 1) throw new Error(`${shown.length} shown with id ${id}`);
    return shown[0]!;
  };
  const button = async (id: string) => {
    await act(async () => byId(id).props.onPress({ nativeEvent: {} }));
  };
  return {
    renderer,
    send,
    byId,
    button,
    /** The system's Back on the stack Usage is on: Settings' own, or its pane's on the open Duo. */
    back: async () => {
      const stacks = renderer.root.findAll((node) => (node.type as string) === "NavigationStack");
      const shown = stacks.at(-1)!;
      await act(async () => shown.props.onPathChange((shown.props.path as string[]).slice(0, -1)));
    },
    text: () => shownText(renderer.root),
    async render(next: {
      layout?: Panes;
      shape?: WindowShape;
      visible?: boolean;
      now?: number;
      turnLimitMinutes?: number;
      bots?: ClawtrateState["bots"];
      tasksByBot?: ClawtrateState["tasksByBot"];
      connection?: Partial<ClawtrateState["connection"]>;
      engineAgents?: EngineAgent[];
      accounts?: ClawtrateState["accounts"];
      usage?: ClawtrateState["usage"];
      engineUpdate?: EngineUpdateState | undefined;
    }) {
      if (next.layout) layout = next.layout;
      if (next.shape) shape = next.shape;
      visible = next.visible ?? visible;
      now = next.now ?? now;
      state = {
        ...state,
        ...(next.turnLimitMinutes && { turnLimitMinutes: next.turnLimitMinutes }),
        bots: next.bots ?? state.bots,
        tasksByBot: next.tasksByBot ?? state.tasksByBot,
        connection: { ...state.connection, ...next.connection },
        ...(next.engineAgents && { engineAgents: next.engineAgents }),
        ...(next.accounts && { accounts: next.accounts }),
        ...(next.usage && { usage: next.usage }),
        ...("engineUpdate" in next && { engineUpdate: next.engineUpdate }),
      } as ClawtrateState;
      await act(async () => renderer.update(tree()));
    },
    dispose: () => act(() => renderer.unmount()),
  };
}

/** The open Duo's inner display, with or without the vertical bar along its right edge. */
const openDuo = (bar: "horizontal" | "vertical") => ({
  layout: {
    kind: "split",
    list: { x: 0, width: 330 },
    chat: { x: 330, width: 520 },
    atFold: false,
  } satisfies Panes,
  shape: {
    width: 850,
    height: 600,
    hasHinge: true,
    sizeClass: "regular",
    verticalBarEdge: bar === "vertical" ? "right" : "none",
    nativeBar: true,
    safeArea: { top: 0, bottom: 34, left: 0, right: 82 },
    regions: [],
  } satisfies WindowShape,
});

const twoPlans = {
  ...initialState.accounts,
  status: "ready" as const,
  accounts: (["codex", "claude"] as const).map((agent): GatewayAccount => ({
    id: `${agent}:${agent}`,
    provider: agent,
    label: null,
    type: null,
    status: "ok",
    expiresAt: null,
    kind: "subscription",
    made: null,
    keptBy: null,
    logoutSupported: false,
  })),
};

/** A page as Settings' stack holds it: iOS slides a page in and out drawn as it is then (#3220). */
function onStack(renderer: ReactTestRenderer, value: string) {
  const stack = renderer.root.findByType(NavigationStack);
  const page = Children.toArray(stack.props.children as ReactNode).find(
    (child): child is ReactElement<{ value: string; children: ReactNode }> =>
      isValidElement<{ value: string }>(child) && child.props.value === value,
  );
  let drawn!: ReactTestRenderer;
  act(() => {
    drawn = create(createElement(Fragment, null, page?.props.children));
  });
  return drawn;
}

it("#3220: a Settings page slides in with its title and Close, and slides out with what it showed", () => {
  const { renderer } = settings(vi.fn(async () => ({})));
  const licenses = () => onStack(renderer, "licenses").root;
  expect(titles(onStack(renderer, "licenses"))).toEqual(["Licenses"]);
  expect(licenses().findAllByProps({ testID: "settings-close" })).toHaveLength(1);
  expect(licenses().findAllByProps({ testID: "licenses" })).toHaveLength(0);

  press(renderer, "licenses-open");
  const opened = renderer.root.findByProps({ testID: "licenses" });
  back(renderer);
  expect(licenses().findAllByProps({ testID: "licenses" })).toHaveLength(1);

  press(renderer, "licenses-open");
  expect(renderer.root.findByProps({ testID: "licenses" })).not.toBe(opened);
  back(renderer);
  // Once another page opens, the one popped before it waits again, as it did before its push.
  press(renderer, "conversation-open");
  expect(licenses().findAllByProps({ testID: "licenses" })).toHaveLength(0);
  expect(licenses().findAllByProps({ testID: "settings-close" })).toHaveLength(1);
  act(() => renderer.unmount());
});

const stackPaths = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAll((node) => (node.type as string) === "NavigationStack")
    .map((node) => node.props.path as string[]);

const barItems = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAllByType(NativeBar)
    .flatMap((bar) => bar.props.items.map((item: BarProps["items"][number]) => item.id));

const pressBarItem = (renderer: ReactTestRenderer, id: string) =>
  act(async () => renderer.root.findByType(NativeBar).props.onItemPress({ nativeEvent: { id } }));

it.each(["horizontal", "vertical"] as const)(
  "#4632: on the open iPhone Duo with the %s bar, Settings keeps its list beside the page chosen in it, with no Back over that page and one Close",
  async (bar) => {
    const close = vi.fn();
    const screen = await usageSettings(undefined, undefined, close, true);
    const { byId, button, renderer } = screen;
    try {
      await screen.render({ ...openDuo(bar), accounts: twoPlans });
      expect(stackPaths(renderer)).toEqual([[]]);
      await button("usage-open");
      // The list opens the plan beside it: a push on the list's own stack had no page, and iOS drew it
      // blank with a Back of its own (#4632).
      expect(stackPaths(renderer)).toEqual([[], []]);
      expect(titles(renderer)).toEqual([SETTINGS_WORDS.title, PLAN_SECTION]);
      expect(hidden(byId("providers-open"))).toBe(false);
      expect(hidden(byId("usage-screen"))).toBe(false);
      expect(
        byId("usage-open").findAll((node) => node.props.systemName === "chevron.forward"),
      ).toHaveLength(1);
      if (bar === "vertical") expect(barItems(renderer)).toEqual(["settings-close"]);

      await button("usage-open-claude:claude");
      expect(stackPaths(renderer)).toEqual([[], []]);
      expect(titles(renderer)).toEqual([SETTINGS_WORDS.title, PLAN_SECTION]);

      // Another row's page takes the plan's place, beside the same list.
      await button("providers-open");
      expect(titles(renderer)).toEqual([SETTINGS_WORDS.title, PROVIDERS_TITLE]);
      expect(() => byId("usage-screen")).toThrow();
      await button("gateway-details-open");
      await button("machine-open");
      // A page under the chosen one has its pane's own Back, and the bar holds only Close.
      expect(stackPaths(renderer)).toEqual([[], ["gateway"]]);
      expect(byId("gateway-details")).toBeDefined();
      if (bar === "vertical") expect(barItems(renderer)).toEqual(["settings-close"]);
      back(renderer, 1);
      expect(titles(renderer)).toEqual([SETTINGS_WORDS.title, "Computers"]);
      expect(hidden(byId("machine-open"))).toBe(false);

      if (bar === "vertical") await pressBarItem(renderer, "settings-close");
      else await button("settings-close");
      expect(close).toHaveBeenCalledOnce();
      expect(() => byId("gateway-details")).toThrow();
    } finally {
      screen.dispose();
    }
  },
);

describe("#8257: About you on iPhone", () => {
  const fact: MemoryEntry = {
    scope: "personal",
    id: "tea",
    entryId: "first",
    revision: "listed",
    file: "USER.md",
    text: "Likes tea.",
    source: { by: "bot", botId: "pip", taskId: "plan", turnId: null },
    updatedAt: 1,
  };
  const source = "Likes **tea**.";
  const cut = { undo: "as-it-was", text: "- Likes **tea**.\n" };

  async function profile(
    answer: (command: BridgeCommand) => unknown,
    canManage = true,
    layout?: Panes,
  ) {
    const { renderer, one, two, second, open: onOpen } = pairedSettings(true, layout);
    onTestFinished(() => {
      act(() => renderer.unmount());
    });
    const send = vi.fn(async (command: BridgeCommand) => answer(command));
    two.send = send as Runtime["send"];
    second.update((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, canManage, connectedAt: 2 },
    }));
    const choose = (id: number) =>
      renderer.root.findByProps({ testID: "settings-computer" }).props.onSelectionChange(id);
    await act(async () => choose(2));
    const button = (name: string) => byRole(renderer, "button", name)[0]!;
    const tap = async (name: string, twice = false) => {
      const node = button(name);
      await act(async () => {
        node.props.onPress({ nativeEvent: {} });
        if (twice) node.props.onPress({ nativeEvent: {} });
      });
    };
    const field = () => renderer.root.findByProps({ testID: "memory-text" });
    const type = (text: string) =>
      act(() => {
        field().props.text.set(text);
        field().props.onTextChange(text);
      });
    return {
      renderer,
      one,
      two,
      second,
      send,
      button,
      tap,
      type,
      choose,
      field,
      onOpen,
      open: async () => act(async () => press(renderer, "about-you-open")),
      words: () => shownText(renderer.root),
      stamp: gatewayStamp(second.get().connection),
    };
  }

  it("#8257: search finds only a profile the engine will list and a reader sees who saved each fact without edit controls", async () => {
    for (const error of [new NotAvailable(), new Error("This profile isn't yours.")]) {
      const page = await profile(() => {
        throw error;
      }, false);
      searchSettings(page.renderer, "About you");
      expect(page.send).toHaveBeenCalledWith({ type: "listProfileItems" });
      expect(page.words()).toContain("No matching settings");
    }
    const page = await profile(() => ({ items: [fact], unread: [] }), false);
    searchSettings(page.renderer, "profile memory");
    expect(page.button("About you, What your bots remember across chats., 1 fact")).toBeDefined();
    await page.open();
    expect(titles(page.renderer)).toEqual(["About you"]);
    expect(page.words()).toContain("Shared with every bot that uses your profile.");
    expect(page.words()).toContain("Likes tea.Pip · ");
    expect(page.words()).not.toContain("Pip remembers");
    expect(page.renderer.root.findAllByProps({ testID: "memory-add-personal" })).toHaveLength(0);
    expect(page.button("Edit")).toBeUndefined();
    expect(page.button("Forget")).toBeUndefined();
  });

  it("#8257: About you opens the saved exchange on the selected computer, even with read access alone", async () => {
    const chat = task({ key: "plan", botId: "pip", title: "Tea plans" });
    const saved = { ...fact, source: { ...fact.source, turnId: "tea" } };
    const page = await profile(() => ({ items: [saved], unread: [] }), false);
    page.two.work = {
      follow: vi.fn(),
      unfollow: vi.fn(),
      loadEarlier: vi.fn(),
      bot: vi.fn(),
      record: vi.fn(),
      onShell: vi.fn(() => () => {}),
    };
    const release = vi.fn();
    page.two.handOver = vi.fn(() => release);
    const reply = message("assistant", "answer", "Saved.", { runId: "tea" });
    act(() =>
      page.second.update((state) => ({
        ...state,
        tasksByBot: { pip: [chat] },
        transcripts: { plan: transcript("plan", [reply]) },
      })),
    );
    await page.open();
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    await page.tap("Open chat Tea plans");
    expect(page.send).toHaveBeenCalledWith({ type: "openSession", key: "plan" });
    expect(page.two.handOver).toHaveBeenCalledWith("plan");
    expect(release).not.toHaveBeenCalled();
    vi.runOnlyPendingTimers();
    expect(release).toHaveBeenCalledOnce();
    expect(page.onOpen).toHaveBeenCalledWith(
      page.two,
      expect.objectContaining({
        name: "task",
        botId: "pip",
        key: "plan",
        at: { key: "plan", messageId: "answer", said: "Showing where Pip saved this." },
      }),
    );
  });

  it("#8257: an unread profile gives no count or Add, and a large fact explains why it has no Forget", async () => {
    const page = await profile(() => ({
      items: [],
      unread: [{ scope: "personal", file: "USER.md", reason: "The file is unavailable." }],
    }));
    expect(page.button("About you, What your bots remember across chats.")).toBeDefined();
    await page.open();
    expect(page.words()).toContain("Couldn't read this. The file is unavailable.");
    expect(page.words()).not.toContain("Nothing saved yet.");
    expect(page.button("Add fact")).toBeUndefined();
    page.send.mockResolvedValueOnce({ items: [{ ...fact, tooLarge: true }], unread: [] });
    await page.tap("Try again");
    expect(page.words()).toContain("This note is too large to forget here.");
    expect(page.button("Edit")).toBeDefined();
    expect(page.button("Forget")).toBeUndefined();
  });

  it("#8257: the empty profile takes one verbatim addition for two presses and keeps the field after a refusal or missing answer", async () => {
    const text = "  Tea\nwith milk. ";
    const save = Promise.withResolvers<void>();
    let added = false;
    const page = await profile((command) => {
      if (command.type === "listProfileItems") return { items: added ? [fact] : [], unread: [] };
      if (command.type === "addProfileItem") return save.promise;
    });
    await page.open();
    expect(page.words()).toContain("Nothing saved yet.");
    await page.tap("Add fact");
    expect(nameOf(page.field())).toBe("Memory text");
    page.type(text);
    await page.tap("Save memory", true);
    expect(page.send.mock.calls.filter(([c]) => c.type === "addProfileItem")).toEqual([
      [{ type: "addProfileItem", text, typed: true, stamp: page.stamp }],
    ]);
    await act(async () => save.reject(new OutcomeUnknownError()));
    expect(page.field().props.text.value).toBe(text);
    expect(page.words()).toContain(new OutcomeUnknownError().message);
    page.send.mockRejectedValueOnce(new Error("Couldn't save."));
    await page.tap("Save memory");
    expect(page.words()).toContain("Couldn't save.");
    expect(page.field().props.text.value).toBe(text);
    added = true;
    page.send.mockResolvedValueOnce(undefined);
    await page.tap("Save memory");
    expect(page.words()).toContain(fact.text);
    expect(page.renderer.root.findAllByProps({ testID: "memory-text" })).toHaveLength(0);
  });

  it("#8257: edits start from the source and keep the draft beside the current list if the fact changed or went away", async () => {
    for (const next of [[{ ...fact, text: "Likes coffee.", revision: "later" }], []]) {
      let items = [fact];
      const page = await profile((command) => {
        if (command.type === "listProfileItems") return { items, unread: [] };
        if (command.type === "readMemoryItemSource")
          return { text: source, revision: fact.revision };
        if (command.type === "editMemoryItemSource") {
          items = next;
          throw new Error("This file changed since it was read.");
        }
      });
      await page.open();
      await page.tap("Edit", true);
      const listed = {
        botId: null,
        id: fact.id,
        entryId: fact.entryId,
        revision: fact.revision,
        stamp: page.stamp,
      };
      expect(page.send.mock.calls.filter(([c]) => c.type === "readMemoryItemSource")).toEqual([
        [{ type: "readMemoryItemSource", ...listed }],
      ]);
      expect(page.field().props.text.value).toBe(source);
      page.type("Prefers mint.");
      await page.tap("Save memory");
      expect(page.send).toHaveBeenCalledWith({
        type: "editMemoryItemSource",
        ...listed,
        text: "Prefers mint.",
      });
      expect(page.words()).toContain(next.length ? "Likes coffee." : "Nothing saved yet.");
      expect(page.words()).toContain(
        "This changed while you were editing. Your text is kept here.",
      );
      expect(page.field().props.text.value).toBe("Prefers mint.");
      expect(modifierOf(page.button("Save memory").props, "disabled")).toBe(true);
    }
  });

  it("#8482: the open About you follows a fact another device adds, and the words being typed stay in place", async () => {
    let items = [fact];
    const page = await profile((command) => {
      if (command.type === "listProfileItems") return { items, unread: [] };
      if (command.type === "readMemoryItemSource") return { text: source, revision: fact.revision };
    });
    await page.open();
    await page.tap("Edit");
    page.type("Prefers mint.");
    const field = page.field();
    items = [fact, { ...fact, id: "jazz", entryId: "jazz", text: "Likes jazz." }];
    await act(async () =>
      page.second.update((state) => ({
        ...state,
        connection: { ...state.connection, profileRev: 1 },
      })),
    );
    expect(page.words()).toContain("Likes jazz.");
    expect(page.field()).toBe(field);
    expect(field.props.text.value).toBe("Prefers mint.");
  });

  it("#8257: Forget and Undo use the listed revision and the engine's exact removal receipt on the open Duo", async () => {
    let items = [fact];
    const page = await profile(
      (command) => {
        if (command.type === "listProfileItems") return { items, unread: [] };
        if (command.type === "removeMemoryItem") {
          items = [];
          return cut;
        }
        if (command.type === "putMemoryItemBack") items = [fact];
      },
      true,
      openDuo("horizontal").layout,
    );
    await page.open();
    expect(titles(page.renderer)).toEqual(["Settings", "About you"]);
    expect(said("About you")).toBe(true);
    await page.tap("Forget", true);
    expect(page.send.mock.calls.filter(([c]) => c.type === "removeMemoryItem")).toEqual([
      [
        {
          type: "removeMemoryItem",
          botId: null,
          id: fact.id,
          revision: fact.revision,
          entryId: fact.entryId,
          stamp: page.stamp,
        },
      ],
    ]);
    expect(page.words()).toContain("Forgot “Likes tea.”");
    await page.tap("Undo", true);
    expect(page.send.mock.calls.filter(([c]) => c.type === "putMemoryItemBack")).toEqual([
      [{ type: "putMemoryItemBack", botId: null, ...cut, stamp: page.stamp }],
    ]);
    expect(page.words()).toContain("Likes tea.Pip · ");
  });

  it("#8257: a save in About you refreshes other memory readers and a change there refreshes the open profile", async () => {
    let items = [fact];
    const page = await profile((command) => {
      if (command.type === "listProfileItems") return { items, unread: [] };
      if (command.type === "readMemoryItemSource") return { text: source, revision: fact.revision };
      if (command.type === "editMemoryItemSource")
        items = [{ ...fact, revision: "saved", text: command.text }];
    });
    function Reader() {
      return String(useMemoryChanges(page.two));
    }
    let other!: ReactTestRenderer;
    await act(async () => {
      other = create(createElement(Reader));
    });
    onTestFinished(() => {
      act(() => other.unmount());
    });
    await page.open();
    await page.tap("Edit");
    page.type("Likes mint.");
    await page.tap("Save memory");
    expect(other.toJSON()).toBe("1");
    expect(page.words()).toContain("Likes mint.");
    items = [fact];
    await act(async () => noteMemoryChanged(page.two));
    expect(page.words()).toContain(fact.text);
    expect(page.words()).not.toContain("Likes mint.");
  });

  it("#8257: folding the Duo keeps a pending save and the words when it fails, with room for large text", async () => {
    const save = Promise.withResolvers<void>();
    const screen = await usageSettings(
      async (command) => {
        if (command.type === "listProfileItems") return { items: [], unread: [] };
        if (command.type === "addProfileItem") return save.promise;
      },
      undefined,
      undefined,
      true,
    );
    onTestFinished(() => {
      native.window.fontScale = 1;
      screen.dispose();
    });
    native.window.fontScale = 2;
    await screen.render({ ...openDuo("vertical"), connection: { engine: true, canManage: true } });
    await screen.button("about-you-open");
    const list = screen.byId("memory-list");
    expect(modifierOf(list.props, "background")).toBe(themeFor("dark").c.bg);
    expect(modifierOf(list.props, "ignoreSafeArea")).toMatchObject({ edges: "horizontal" });
    await screen.button("memory-add-personal");
    act(() => screen.byId("memory-text").props.onTextChange("Keep these words."));
    expect(String(screen.byId("memory-save").parent?.type)).toBe("VStack");
    await screen.button("memory-save");
    await screen.render({
      layout: { kind: "stack" },
      shape: { ...openDuo("vertical").shape, width: 390, sizeClass: "compact" },
    });
    expect(modifierOf(screen.byId("memory-save").props, "disabled")).toBe(true);
    await act(async () => save.reject(new Error("Couldn't save.")));
    expect(screen.byId("memory-text").props.text.value).toBe("Keep these words.");
    expect(screen.text()).toContain("Couldn't save.");
  });

  it("#8257: a fact with hidden words in its source never opens the unredacted text for editing", async () => {
    const secrets = createSecrets();
    const token = "private-fixture-token";
    secrets.learn("connection", JSON.stringify({ token }));
    const page = await profile((command) =>
      command.type === "readMemoryItemSource"
        ? { text: `Plan with ${token}`, revision: fact.revision }
        : { items: [{ ...fact, text: `Plan with ${token}` }], unread: [] },
    );
    page.two.redact = secrets.redact;
    await page.open();
    expect(page.words()).toContain(REDACTED);
    await page.tap("Edit");
    expect(page.renderer.root.findAllByProps({ testID: "memory-text" })).toHaveLength(0);
    expect(page.words()).toContain("This note contains hidden text");
    expect(page.words()).not.toContain(token);
  });

  it("#8257: Undo after the same computer reconnects sends the original receipt", async () => {
    let items = [fact];
    const page = await profile((command) => {
      if (command.type === "listProfileItems") return { items, unread: [] };
      if (command.type === "removeMemoryItem") {
        items = [];
        return cut;
      }
    });
    await page.open();
    await page.tap("Forget");
    await act(async () =>
      page.second.update((state) => ({
        ...state,
        connection: { ...state.connection, connectedAt: 3 },
      })),
    );
    await page.tap("Undo");
    expect(page.send).toHaveBeenCalledWith({
      type: "putMemoryItemBack",
      botId: null,
      ...cut,
      stamp: page.stamp,
    });
  });

  it("#8257: losing the connection and getting it back leaves the field, and its cursor, where they are", async () => {
    const page = await profile((command) =>
      command.type === "readMemoryItemSource"
        ? { text: source, revision: fact.revision }
        : { items: [fact], unread: [] },
    );
    await page.open();
    for (const open of ["Edit", "Add fact"]) {
      await page.tap(open);
      page.type("Keep these words.");
      const field = page.field().props.text;
      for (const connection of [
        { status: "connecting" as const },
        { status: "connected" as const, connectedAt: open === "Edit" ? 3 : 4 },
      ]) {
        await act(async () =>
          page.second.update((state) => ({
            ...state,
            connection: { ...state.connection, ...connection },
          })),
        );
        expect(page.field().props.text).toBe(field);
      }
      expect(field.value).toBe("Keep these words.");
      await page.tap("Cancel");
    }
  });

  it("#8257: a save refused after Back keeps the draft on that computer until Cancel", async () => {
    const save = Promise.withResolvers<void>();
    const page = await profile((command) =>
      command.type === "addProfileItem" ? save.promise : { items: [], unread: [] },
    );
    await page.open();
    await page.tap("Add fact");
    page.type("Keep these words.");
    await page.tap("Save memory");
    back(page.renderer);
    await act(async () => save.reject(new Error("Couldn't save.")));
    await page.open();
    expect(page.field().props.text.value).toBe("Keep these words.");
    expect(page.words()).toContain("Couldn't save.");
    await page.tap("Cancel");
    await act(async () => back(page.renderer));
    await page.open();
    expect(page.button("Add fact")).toBeDefined();
  });

  it("#8257: a late source cannot open an editor after Back or a switch to another computer", async () => {
    for (const split of [false, true]) {
      const read = Promise.withResolvers<unknown>();
      const page = await profile(
        (command) =>
          command.type === "readMemoryItemSource" ? read.promise : { items: [fact], unread: [] },
        true,
        split ? openDuo("horizontal").layout : undefined,
      );
      await page.open();
      await page.tap("Edit");
      if (split) await act(async () => page.choose(1));
      else back(page.renderer);
      await act(async () => read.resolve({ text: source, revision: fact.revision }));
      expect(titles(page.renderer)).toEqual(["Settings"]);
      expect(page.renderer.root.findAllByProps({ testID: "memory-text" })).toHaveLength(0);
      expect(page.one.send).toHaveBeenCalledExactlyOnceWith({ type: "checkEngineUpdate" });
    }
  });
});

it("#4632: folding the open iPhone Duo mid-way moves the chosen page and the one under it onto Settings' stack, VoiceOver reaching only the front one, and opening it again puts them back beside the list", async () => {
  const screen = await usageSettings(undefined, undefined, () => {}, true);
  const { byId, button, renderer } = screen;
  const folded: WindowShape = {
    ...openDuo("vertical").shape,
    width: 390,
    height: 844,
    sizeClass: "compact",
  };
  try {
    await screen.render(openDuo("vertical"));
    await button("gateway-details-open");
    await button("machine-open");
    await screen.render({ layout: { kind: "stack" }, shape: folded });
    expect(stackPaths(renderer)).toEqual([["gateways", "gateway"]]);
    expect(hidden(byId("gateway-details"))).toBe(false);
    expect(() => byId("machine-open")).toThrow();
    expect(barItems(renderer)).toEqual(["settings-close"]);
    back(renderer);
    expect(titles(renderer)).toEqual(["Computers"]);
    expect(hidden(byId("machine-open"))).toBe(false);

    await button("machine-open");
    await screen.render(openDuo("vertical"));
    expect(stackPaths(renderer)).toEqual([[], ["gateway"]]);
    expect(hidden(byId("settings"))).toBe(false);
    expect(hidden(byId("gateway-details"))).toBe(false);
    expect(barItems(renderer)).toEqual(["settings-close"]);
  } finally {
    screen.dispose();
  }
});

it("#4632: folding or opening the iPhone Duo mid-rename keeps the subscription's sheet and the name typed in it", async () => {
  const send = vi.fn();
  const screen = await usageSettings(
    async (command) => (
      send(command),
      command.type === "setAccountLabel" ? undefined : readUsage(command)
    ),
    undefined,
    () => {},
    true,
  );
  const { renderer } = screen;
  const field = () => renderer.root.findByProps({ testID: "provider-rename-field" });
  const folded: WindowShape = { ...openDuo("vertical").shape, width: 390, sizeClass: "compact" };
  try {
    await screen.render({
      ...openDuo("vertical"),
      connection: { canManage: true },
      accounts: {
        ...twoPlans,
        accounts: [
          twoPlans.accounts[1]!,
          { ...twoPlans.accounts[1]!, id: "claude:work", label: "Work" },
        ],
      },
    });
    await screen.button("providers-open");
    press(renderer, "provider-rename-claude:work");
    expect(field().props.selectTextOnFocus).toBe(true);
    act(() => field().props.onChangeText("Stud"));
    await screen.render({ layout: { kind: "stack" }, shape: folded });
    expect(stackPaths(renderer)).toEqual([["providers"]]);
    expect(field().props.value).toBe("Stud");
    // Drawn again, the field goes on from the half-typed name instead of selecting it.
    expect(field().props.selectTextOnFocus).toBe(false);
    act(() => field().props.onChangeText("Studio"));
    await screen.render(openDuo("vertical"));
    expect(stackPaths(renderer)).toEqual([[], []]);
    expect(field().props.value).toBe("Studio");
    await act(async () =>
      renderer.root.findByProps({ testID: "provider-rename-done" }).props.onPress({}),
    );
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "setAccountLabel",
        profileId: "claude:work",
        label: "Studio",
        was: "Work",
      }),
    );
    expect(renderer.root.findAll((node) => node.props.testID === "provider-rename-field")).toEqual(
      [],
    );
  } finally {
    screen.dispose();
  }
});

it("#8274: folding keeps a subscription rename busy and a late save leaves the next rename alone", async () => {
  let save = Promise.withResolvers<void>();
  const screen = await usageSettings(
    async (command) => (command.type === "setAccountLabel" ? save.promise : undefined),
    undefined,
    () => {},
    true,
  );
  const { renderer } = screen;
  const field = () => renderer.root.findByProps({ testID: "provider-rename-field" });
  const duo = openDuo("vertical");
  try {
    await screen.render({
      ...duo,
      connection: { canManage: true },
      accounts: {
        ...twoPlans,
        accounts: [
          twoPlans.accounts[1]!,
          { ...twoPlans.accounts[1]!, id: "claude:work", label: "Work" },
        ],
      },
    });
    await screen.button("providers-open");
    press(renderer, "provider-rename-claude:work");
    act(() => field().props.onChangeText("Studio"));
    await screen.button("provider-rename-done");
    await screen.render({
      layout: { kind: "stack" },
      shape: { ...duo.shape, width: 390, sizeClass: "compact" },
    });
    expect(field().props.editable).toBe(false);
    await act(async () => save.reject(new Error(UNCONFIRMED)));
    expect(field().props.editable).toBe(true);
    expect(field().props.value).toBe("Studio");
    expect(screen.text()).toContain(UNCONFIRMED);

    save = Promise.withResolvers<void>();
    await screen.button("provider-rename-done");
    await screen.render({ visible: false });
    await screen.render({ visible: true });
    await screen.button("providers-open");
    press(renderer, "provider-rename-claude:work");
    act(() => field().props.onChangeText("Garden"));
    await act(async () => save.resolve());
    expect(field().props.value).toBe("Garden");
  } finally {
    screen.dispose();
  }
});

it("#4632: beside a computer's page on the open iPhone Duo, Settings is for that computer, and choosing another closes the page", () => {
  const { renderer, two } = pairedSettings(true, openDuo("horizontal").layout);
  const picker = () => renderer.root.findByProps({ testID: "settings-computer" });
  press(renderer, "gateway-details-open");
  press(renderer, "machine-open-2");
  expect(titles(renderer)).toEqual(["Settings", "Garden Mac 2"]);
  expect(picker().props.selection).toBe(2);
  expect(two.send).toHaveBeenCalledWith({ type: "checkEngineUpdate" });
  act(() => picker().props.onSelectionChange(1));
  expect(picker().props.selection).toBe(1);
  expect(titles(renderer)).toEqual(["Settings", "Computers"]);
  act(() => renderer.unmount());
});

it("#4743: on the open iPhone Duo, the row whose page is open beside Settings' list reads as selected, and VoiceOver says the page as it opens", async () => {
  const screen = await usageSettings(undefined, undefined, () => {}, true);
  const { byId, button } = screen;
  const selected = (id: string) => traits(byId(id)).includes("isSelected");
  try {
    await screen.render({ ...openDuo("vertical"), accounts: twoPlans });
    expect(selected("providers-open")).toBe(false);
    native.announce.mockClear();
    await button("providers-open");
    expect(selected("providers-open")).toBe(true);
    expect(selected("usage-open")).toBe(false);
    expect(native.announce).toHaveBeenLastCalledWith(PROVIDERS_TITLE, { queue: true });
    await button("usage-open");
    expect(selected("usage-open")).toBe(true);
    expect(selected("providers-open")).toBe(false);
    expect(native.announce).toHaveBeenLastCalledWith(PLAN_SECTION, { queue: true });
  } finally {
    screen.dispose();
  }
});

it("#4743: on the open iPhone Duo, a page with nothing for the computer chosen in Settings for closes its pane instead of leaving it blank", () => {
  const push = {
    device: createStore<boolean | number>(true),
    waiting: createStore(false),
    permission: createStore<Permission | null>("granted"),
    choices: createStore<PushChoices>({ offKinds: [], off: [], quiet: QUIET_HOURS_DEFAULT }),
    showWords: null,
  } as unknown as Push;
  const { renderer } = pairedSettings(true, openDuo("horizontal").layout, { push });
  press(renderer, "notifications");
  expect(titles(renderer)).toEqual(["Settings", "Notifications"]);
  act(() => renderer.root.findByProps({ testID: "settings-computer" }).props.onSelectionChange(2));
  expect(stackPaths(renderer)).toEqual([[]]);
  expect(titles(renderer)).toEqual(["Settings"]);
  act(() => renderer.unmount());
});

it("#4743: on the open iPhone Duo, Bot settings beside Settings' list closes when Settings for moves to a computer without bots", () => {
  const bots = ["pip", "fern"].map((id) => ({ id, name: id }) as Bot);
  const { renderer, second } = pairedSettings(true, openDuo("horizontal").layout, { bots });
  act(() => second.update((state) => ({ ...state, bots: [] })));
  press(renderer, "settings-bots");
  expect(titles(renderer)).toEqual(["Settings", "Bot settings"]);
  act(() => renderer.root.findByProps({ testID: "settings-computer" }).props.onSelectionChange(2));
  expect(stackPaths(renderer)).toEqual([[]]);
  expect(titles(renderer)).toEqual(["Settings"]);
  act(() => renderer.unmount());
});

it("#4743: on the open iPhone Duo, VoiceOver says a computer's name as its page opens from Settings' search", () => {
  const { renderer } = pairedSettings(true, openDuo("horizontal").layout);
  searchSettings(renderer, "garden mac 2");
  native.announce.mockClear();
  press(renderer, "machine-open-2");
  expect(titles(renderer)).toEqual(["Settings", "Garden Mac 2"]);
  expect(native.announce).toHaveBeenLastCalledWith("Garden Mac 2", { queue: true });
  act(() => renderer.unmount());
});

it("#4743: on the folded iPhone Duo, a page opened from Settings has one Back, its stack's own, and the vertical bar holds only Close", async () => {
  const screen = await usageSettings(undefined, undefined, () => {}, true);
  const { button, renderer } = screen;
  const folded: WindowShape = {
    ...openDuo("vertical").shape,
    width: 390,
    height: 844,
    sizeClass: "compact",
  };
  try {
    await screen.render({ layout: { kind: "stack" }, shape: folded, accounts: twoPlans });
    for (const [row, title] of [
      ["providers-open", PROVIDERS_TITLE],
      ["usage-open", PLAN_SECTION],
    ] as const) {
      await button(row);
      expect(titles(renderer)).toEqual([title]);
      expect(barItems(renderer)).toEqual(["settings-close"]);
      await screen.back();
    }
    expect(titles(renderer)).toEqual([SETTINGS_WORDS.title]);
  } finally {
    screen.dispose();
  }
});

it("#4743: on the open iPhone Duo in dark mode, Your plan and Subscriptions take the app's background under the bar over them", async () => {
  const screen = await usageSettings(undefined, undefined, () => {}, true);
  const { button, renderer } = screen;
  const page = () =>
    renderer.root.findAll((node) => (node.type as string) === "Toolbar" && !hidden(node)).at(-1)!;
  try {
    await screen.render({ ...openDuo("vertical"), accounts: twoPlans });
    for (const [row, title] of [
      ["usage-open", PLAN_SECTION],
      ["providers-open", PROVIDERS_TITLE],
    ] as const) {
      await button(row);
      expect(modifierOf(page().props, "navigationTitle")).toBe(title);
      expect(modifierOf(page().props, "background")).toBe(themeFor("dark").c.bg);
    }
  } finally {
    screen.dispose();
  }
});

describe("Usage in iPhone Settings", () => {
  it("#3451: a limit is the system's capacity gauge and a bot's share its progress bar, in the accent until 80%, then amber", async () => {
    const drawn = async (props: ComponentProps<typeof Bar>) => {
      let view!: ReactTestRenderer;
      await act(async () => {
        view = create(
          createElement(
            ThemeContext.Provider,
            { value: themeFor("dark") },
            createElement(Bar, props),
          ),
        );
      });
      const host = view.root.findByType("Host" as never);
      const [bar] = host.children as ReactTestInstance[];
      return {
        host: host.props,
        type: bar!.type,
        value: bar!.props.value,
        style: modifierOf(
          bar!.props,
          bar!.type === ("Gauge" as never) ? "gaugeStyle" : "progressViewStyle",
        ),
        tint: modifierOf(bar!.props, "tint"),
        hidden: modifierOf(bar!.props, "accessibilityHidden"),
      };
    };
    expect(await drawn({ width: 42, limit: true })).toEqual({
      host: expect.objectContaining({ colorScheme: "dark", matchContents: { vertical: true } }),
      type: "Gauge",
      value: 0.42,
      style: "linearCapacity",
      tint: DARK["accent-line"],
      hidden: true,
    });
    expect(await drawn({ width: 100, limit: true, warning: true })).toMatchObject({
      type: "Gauge",
      value: 1,
      tint: DARK.warn,
    });
    expect(await drawn({ width: 20 })).toMatchObject({
      type: "ProgressView",
      value: 0.2,
      style: "linear",
      tint: DARK["accent-line"],
      hidden: true,
    });
  });

  it("F-618: Back inside Settings shows the Usage figures under it again without reading them", async () => {
    const screen = await usageSettings();
    try {
      await screen.button("usage-open");
      await screen.button("usage-bot-pip");
      const calls = screen.send.mock.calls.length;
      const under = screen.renderer.root.findAll(
        (node) => typeof node.type === "string" && node.props.testID === "usage-all-total",
      )[0]!;
      expect(textOf(under)).toContain("Every bot: 1,000 tokens");
      expect(hidden(under)).toBe(true);
      await screen.back();
      expect(textOf(screen.byId("usage-all-total"))).toContain("Every bot: 1,000 tokens");
      expect(screen.send).toHaveBeenCalledTimes(calls);
      await screen.back();
      expect(() => screen.byId("usage-screen")).toThrow();
      expect(screen.byId("settings")).toBeDefined();
      expect(screen.renderer.root.findByType("Modal" as never).props.allowSwipeDismissal).toBe(
        true,
      );
    } finally {
      await screen.dispose();
    }
  });

  it("F-131 F-232 F-233 F-235 F-237: shows accessible limits and bot bars, bot facts, and rereads on selection or pull", async () => {
    const screen = await usageSettings();
    const { renderer, send, text, byId, button } = screen;
    try {
      expect(send).not.toHaveBeenCalled();
      expect(renderer.root.findByType("Modal" as never).props.animationType).toBe("fade");
      await button("usage-open");
      expect(send.mock.calls.map(([call]) => call.type)).toEqual(["readUsageLimits", "readUsage"]);
      expect(send.mock.calls[1]?.[0]).toMatchObject({ botId: null, period: "week", detail: false });
      const limit = renderer.root.find((node) =>
        node.props.accessibilityLabel?.startsWith("Example provider's weekly limit"),
      );
      expect(limit.props.accessible).toBe(true);
      // A window that resets within a day says the time.
      expect(limit.props.accessibilityLabel).toMatch(
        /^Example provider's weekly limit: 80% used, as of .+, resets Nov 20\.$/,
      );
      const bar = (inRow: ReactTestInstance) =>
        inRow.find((node) => ["Gauge", "ProgressView"].includes(node.type as string));
      const limitBar = bar(limit);
      expect(limitBar.type).toBe("Gauge");
      expect(limitBar.props.value).toBeCloseTo(0.797);
      expect(modifierOf(limitBar.props, "tint")).toBe(DARK.warn);
      expect(modifierOf(limitBar.props, "accessibilityHidden")).toBe(true);
      const limitFigures = limit.children[1] as ReactTestInstance;
      expect(limitFigures.props.style.flexWrap).toBe("wrap");
      expect(
        limitFigures
          .findAllByType("Text" as never)
          .every(
            (node) =>
              node.props.numberOfLines === undefined &&
              node.props.maxFontSizeMultiplier === undefined,
          ),
      ).toBe(true);
      const pip = byId("usage-bot-pip");
      expect(pip.props.accessibilityLabel).toBe(
        "pip, 200 tokens, at a time the gateway didn't give.",
      );
      expect(pip.props.style({ pressed: false }).minHeight).toBeGreaterThanOrEqual(TOUCH.taskRow);
      expect(bar(pip).props.value).toBeCloseTo(0.2);
      expect(modifierOf(bar(pip).props, "accessibilityHidden")).toBe(true);
      expect(byId("usage-bot-unavailable").props.accessibilityLabel).toBe(
        "unavailable, Unavailable.",
      );
      expect(textOf(byId("usage-all-total"))).toContain("Every bot: 1,000 tokens");

      expect(byId("usage-period-today").props.style.minHeight).toBeGreaterThanOrEqual(
        TOUCH.taskRow,
      );
      await button("usage-period-today");
      expect(send.mock.calls[2]?.[0]).toMatchObject({ botId: null, period: "today" });
      expect(textOf(byId("usage-counting"))).toContain("still being counted");
      await button("usage-bot-pip");
      expect(send.mock.calls[3]?.[0]).toMatchObject({
        botId: "pip",
        period: "today",
        detail: true,
      });
      expect(textOf(byId("usage-input"))).toBe("120 tokens");
      expect(textOf(byId("usage-output"))).toBe("80 tokens");
      expect(textOf(byId("usage-cacheRead"))).toBe("0 tokens");
      expect(textOf(byId("usage-cacheWrite"))).toBe("Unavailable");
      expect(textOf(byId("usage-cost"))).toBe("Unavailable");
      expect(textOf(byId("usage-breakdown"))).toMatch(/^Breakdown unavailable/);
      expect(textOf(byId("usage-source-bots"))).toBe("80 tokens");
      expect(text()).toContain("Messages from other bots");
      await act(async () => byId("usage-screen").props.refreshControl.props.onRefresh());
      expect(send.mock.calls[4]?.[0]).toMatchObject({
        botId: "pip",
        period: "today",
        detail: true,
      });
      await screen.back();
      expect(send).toHaveBeenCalledTimes(5);
      expect(textOf(byId("usage-counting"))).toContain("still being counted");
      await screen.back();
      expect(() => byId("usage-screen")).toThrow();
      await button("usage-open");
      expect(send.mock.calls.at(-1)?.[0]).toMatchObject({ botId: null, period: "week" });
    } finally {
      screen.dispose();
    }
  });

  it("F-237: an absent source still has a row marked unavailable", async () => {
    const screen = await usageSettings(async (command) => {
      const value = readUsage(command);
      return command.type === "readUsage" && command.botId
        ? { ...(value as UsageReport), sources: null, detailError: "Unavailable." }
        : value;
    });
    try {
      await screen.button("usage-open");
      await screen.button("usage-bot-pip");
      expect(screen.text()).toContain("Messages from other bots");
      expect(textOf(screen.byId("usage-source-bots"))).toBe("Unavailable");
    } finally {
      await screen.dispose();
    }
  });

  it("F-232: a fully priced bot report names the time of its figures", async () => {
    const asOf = Date.UTC(2026, 10, 29, 12);
    const screen = await usageSettings(async (command) => {
      const value = readUsage(command) as UsageReport;
      return command.type === "readUsage" && command.botId
        ? { ...value, figure: { ...value.figure, asOf, cost: { status: "estimate", usd: 0 } } }
        : value;
    });
    try {
      await screen.button("usage-open");
      await screen.button("usage-bot-pip");
      expect(textOf(screen.byId("usage-cost"))).toBe("About $0.00");
      expect(textOf(screen.byId("usage-as-of"))).toMatch(/^as of .+/);
    } finally {
      await screen.dispose();
    }
  });

  it("F-235: keeps limits across period changes and Back, and refreshes on pull", async () => {
    const screen = await usageSettings();
    const limits = () => screen.send.mock.calls.filter(([call]) => call.type === "readUsageLimits");
    try {
      await screen.button("usage-open");
      await screen.button("usage-period-today");
      await screen.button("usage-bot-pip");
      await screen.back();
      expect(limits()).toHaveLength(1);
      await act(async () => screen.byId("usage-screen").props.refreshControl.props.onRefresh());
      expect(limits()).toHaveLength(2);
    } finally {
      await screen.dispose();
    }
  });

  it("F-237: periods expose checked radio state, kept under a bot's page and on Back", async () => {
    const screen = await usageSettings();
    try {
      await screen.button("usage-open");
      await screen.button("usage-period-today");
      expect(screen.byId("usage-period-today").props).toMatchObject({
        accessibilityRole: "radio",
        accessibilityState: { checked: true },
      });
      expect(screen.byId("usage-period-week").props.accessibilityState).toEqual({ checked: false });
      await screen.button("usage-bot-pip");
      await screen.back();
      expect(screen.byId("usage-period-today").props.accessibilityState).toEqual({ checked: true });
    } finally {
      await screen.dispose();
    }
  });

  it("shows a scrubbed failure with Try again and says when an older gateway reports no usage", async () => {
    let older = false;
    const screen = await usageSettings(async (command) => {
      if (command.type === "readUsageLimits") return parseLimits({ providers: [] });
      throw new Error(
        older
          ? "unknown method: usage.cost"
          : "Timed out on wss://gateway.example.test:3333/ws using fixture-secret.",
      );
    });
    try {
      await screen.button("usage-open");
      expect(screen.text()).toContain("No limits reported.");
      expect(screen.text()).toContain("Couldn't load usage: Timed out on the gateway using •••.");
      expect(textOf(screen.byId("usage-screen"))).not.toContain("gateway.example.test");
      older = true;
      await screen.button("usage-retry");
      expect(screen.text()).toContain("This gateway doesn't report usage.");
    } finally {
      screen.dispose();
    }
  });

  it("F-235: scrubs a credential fragment at the provider error limit", async () => {
    const token = "synthetic-test-credential-0123456789";
    const prefix = "Provider returned an error. ".padEnd(MAX_LIMIT_TEXT_CHARS - 12, ".");
    const limits = parseLimits({
      providers: [{ provider: "example", displayName: "Example provider", error: prefix + token }],
    });
    expect(limits.providers[0]?.error).toBe(prefix + token.slice(0, 12));
    const screen = await usageSettings(
      async (command) => (command.type === "readUsageLimits" ? limits : readUsage(command)),
      token,
    );
    try {
      await screen.button("usage-open");
      const shown = textOf(screen.byId("usage-screen"));
      expect(shown).not.toContain(token.slice(0, 12));
      expect(shown).toContain(prefix + REDACTED);
    } finally {
      screen.dispose();
    }
  });

  it("rereads Today when the local date or time zone changes", async () => {
    const original = new Intl.DateTimeFormat().resolvedOptions();
    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
    zone.mockReturnValue({ ...original, timeZone: "UTC" });
    const screen = await usageSettings();
    const reports = () =>
      screen.send.mock.calls
        .map(([call]) => call)
        .filter((call) => call.type === "readUsage")
        .filter((call) => call.period === "today");
    try {
      await screen.render({ now: Date.UTC(2026, 10, 29, 23, 59) });
      await screen.button("usage-open");
      await screen.button("usage-period-today");
      expect(reports()).toHaveLength(1);
      await screen.render({ now: Date.UTC(2026, 10, 30, 0, 1) });
      expect(reports()).toHaveLength(2);
      zone.mockReturnValue({ ...original, timeZone: "Europe/Berlin" });
      await screen.render({});
      expect(reports()).toHaveLength(3);
      expect(reports().at(-1)?.timeZone).toBe("Europe/Berlin");
    } finally {
      screen.dispose();
      zone.mockRestore();
    }
  });

  it("F-237: rereads the overview when the roster arrives", async () => {
    let rosterArrived = false;
    const screen = await usageSettings(async (command) => {
      const result = readUsage(command);
      return command.type === "readUsage" && !rosterArrived
        ? { ...(result as UsageReport), bots: [] }
        : result;
    });
    try {
      await screen.button("usage-open");
      expect(() => screen.byId("usage-bot-pip")).toThrow();
      rosterArrived = true;
      await screen.render({
        bots: [
          {
            id: "pip",
            name: "Example bot",
            emoji: null,
            avatarUrl: null,
            theme: null,
            model: null,
            isDefault: false,
          },
        ],
      });
      expect(screen.send.mock.calls.filter(([call]) => call.type === "readUsage")).toHaveLength(2);
      expect(textOf(screen.byId("usage-bot-pip"))).toContain("Example bot");
    } finally {
      screen.dispose();
    }
  });

  it("drops an answer on a gateway change and keeps the selected page across the Duo's panes", async () => {
    const wait = Promise.withResolvers<unknown>();
    const screen = await usageSettings(async (command) => {
      if (command.type === "readUsage" && command.botId) return wait.promise;
      return readUsage(command);
    });
    try {
      const folded = {
        width: 390,
        height: 844,
        hasHinge: true,
        sizeClass: "compact",
        verticalBarEdge: "right",
        nativeBar: true,
        safeArea: { top: 0, bottom: 34, left: 0, right: 82 },
        regions: [],
      } as const satisfies WindowShape;
      await screen.render({ shape: { ...folded, regions: [] } });
      await screen.button("usage-open");
      await screen.button("usage-bot-pip");
      await screen.render({
        shape: {
          ...folded,
          width: 775,
          sizeClass: "regular",
          verticalBarEdge: "none",
          safeArea: { ...folded.safeArea, right: 0 },
          regions: [],
        },
        layout: {
          kind: "split",
          atFold: true,
          list: { x: 0, width: 375 },
          chat: { x: 400, width: 375 },
        },
      });
      expect(screen.byId("usage-screen")).toBeDefined();
      expect(screen.byId("settings")).toBeDefined();
      const side = screen.renderer.root
        .findAll((node) => node.type === ("SafeAreaView" as never))
        .find((node) => Array.isArray(node.props.style) && node.props.style[1]?.left === 400);
      expect(side?.props.style[1].width).toBe(375);
      // Usage moves to its own pane, where the overview and the bot's page read again.
      expect(screen.send).toHaveBeenCalledTimes(6);
      await screen.render({
        connection: { gatewayId: "other-gateway", target: 2, connectedAt: 2 },
        bots: [{ id: "pip", name: "Replacement bot" } as ClawtrateState["bots"][number]],
      });
      expect(shownText(screen.byId("settings"))).toContain("Replacement bot");
      expect(shownText(screen.byId("usage-screen"))).not.toContain("Replacement bot");
      expect(shownText(screen.byId("usage-screen"))).toContain("pip");
      await act(async () => wait.resolve(readUsage(screen.send.mock.calls[2]![0])));
      expect(screen.text()).not.toContain("120 tokens");
      expect(screen.text()).toContain("The connection to the gateway changed.");
      expect(screen.send).toHaveBeenCalledTimes(6);
      await screen.render({ visible: false });
      expect(() => screen.byId("usage-screen")).toThrow();
    } finally {
      screen.dispose();
    }
  });

  it("Back before a bot's report leaves the overview as it was, and the late report reads nothing more", async () => {
    const wait = Promise.withResolvers<unknown>();
    const screen = await usageSettings(async (command) => {
      if (command.type === "readUsage" && command.botId) return wait.promise;
      return readUsage(command);
    });
    try {
      await screen.button("usage-open");
      await screen.button("usage-bot-pip");
      expect(screen.text()).toContain("Loading pip's usage");
      await screen.back();
      expect(screen.text()).toContain("Every bot:");
      expect(screen.send).toHaveBeenCalledTimes(3);
      await act(async () => wait.resolve(readUsage(screen.send.mock.calls[2]![0])));
      expect(screen.send).toHaveBeenCalledTimes(3);
      expect(screen.text()).toContain("Every bot:");
    } finally {
      screen.dispose();
    }
  });

  it("makes no request in the background", async () => {
    native.app.currentState = "background";
    const screen = await usageSettings();
    try {
      await screen.button("usage-open");
      expect(screen.send).not.toHaveBeenCalled();
    } finally {
      screen.dispose();
      native.app.currentState = "active";
    }
  });
});

describe("Limits on iPhone", () => {
  const end = USAGE_NOW + 86_400_000;
  const week = {
    from: end - 7 * 86_400_000,
    resetsAt: end,
    used: 1200,
    partly: 1,
    unreported: 0,
    countedFrom: null,
    reports: true,
  };
  const saved = { tokens: 2000, pause: true, held: true };
  const fern = (weekLimit: Bot["weekLimit"] = null) =>
    ({ id: "fern", name: "Fern", weekLimit }) as Bot;
  const open = async (
    options: {
      bot?: Bot;
      minutes?: number;
      connection?: Partial<ConnectionState>;
      read?: () => unknown;
      write?: () => unknown;
    } = {},
  ) => {
    const screen = await usageSettings(
      async (command) => {
        switch (command.type) {
          case "readUsageLimits":
            return readUsage(command);
          case "readBotWeek":
            return options.read ? options.read() : week;
          case "setBotWeekLimit":
          case "setTurnLimit":
            return options.write?.();
          case "readUsageHistory":
            return null;
          case "checkEngineUpdate":
          case "dismissEngineUpdate":
            return;
          default:
            throw new Error(command.type);
        }
      },
      undefined,
      undefined,
      true,
    );
    onTestFinished(() => {
      screen.dispose();
    });
    await screen.render({
      bots: [options.bot ?? fern()],
      ...(options.minutes && { turnLimitMinutes: options.minutes }),
      connection: { engine: true, computer: "Orchard", canManage: true, ...options.connection },
    });
    const writes = () =>
      screen.send.mock.calls
        .map(([c]) => c)
        .filter((c) => c.type === "setBotWeekLimit" || c.type === "setTurnLimit");
    const type = (id: string, value: string) =>
      act(() => screen.byId(id).props.onChangeText(value));
    const weekly = async () => {
      await screen.button("usage-open");
      await screen.button("usage-bot-fern");
    };
    return { ...screen, writes, type, weekly };
  };

  it("#8203: German limits reject commas used as decimal points and superscripts, and accept local grouping", async () => {
    const german = new Intl.NumberFormat("de-DE");
    // Intl exposes format as a getter, though TypeScript declares it as a method.
    const prototype: { format: unknown } = Intl.NumberFormat.prototype;
    const format = vi.spyOn(prototype, "format", "get").mockReturnValue(german.format);
    onTestFinished(() => {
      format.mockRestore();
    });
    const screen = await open({ minutes: 50 });
    await screen.button("turn-limit-open");
    screen.type("turn-minutes", "0,100");
    await screen.button("turn-save");
    expect(screen.text()).toContain("Use a whole number of minutes from 1 to 1440.");
    await screen.back();
    await screen.weekly();
    await screen.button("week-limit-open");
    for (const value of ["1,250", "1000¹", "1 250", "1.25"]) {
      screen.type("week-tokens", value);
      await screen.button("week-save");
      expect(screen.text()).toContain("Use a whole number from");
    }
    expect(screen.writes()).toEqual([]);
    screen.type("week-tokens", "1.250");
    await screen.button("week-save");
    expect(screen.writes()[0]).toMatchObject({ limit: { tokens: 1250 } });
  });

  it("#8489: a time limit an older computer can't take offers Update there, only to who may update it", async () => {
    const screen = await open();
    await screen.button("turn-limit-open");
    expect(screen.text()).toContain("Update Clawtrate on Orchard to change this limit.");
    expect(screen.byId("engine-update-here").props.accessibilityLabel).toBe(
      "Update Clawtrate on Orchard",
    );
    screen.send.mockClear();
    await screen.button("engine-update-here");
    expect(screen.byId("engine-update-title").props.children).toBe(
      "Checking for updates on Orchard…",
    );
    expect(screen.send.mock.calls).toEqual([[{ type: "checkEngineUpdate" }]]);
    await screen.button("engine-update-close");
    expect(() => screen.byId("engine-update-sheet")).toThrow();
    expect(screen.text()).toContain("Update Clawtrate on Orchard to change this limit.");
    await screen.render({ connection: { cantRunComputer: true } });
    expect(() => screen.byId("engine-update-here")).toThrow();
    await screen.render({ connection: { cantRunComputer: undefined as never } });
    await screen.back();
    await screen.render({
      bots: [{ id: "fern", name: "Fern" } as Bot],
    });
    await screen.weekly();
    expect(screen.text()).toContain("to change this limit.");
    await screen.button("engine-update-here");
    expect(screen.byId("engine-update-sheet")).toBeDefined();
  });

  it("#8746: a weekly limit an older computer can't take still says which limit it is", async () => {
    const screen = await open();
    await screen.render({ bots: [{ id: "fern", name: "Fern" } as Bot] });
    await screen.weekly();
    expect(screen.text()).toMatch(
      /Weekly limit\s*Update Clawtrate on Orchard to change this limit\./,
    );
  });

  it("#8875: Cancel on an update that waits for a bot looks again, so the open sheet offers it again", async () => {
    const screen = await open();
    const title = () => screen.byId("engine-update-title").props.children;
    const checks = () =>
      screen.send.mock.calls.filter(([c]) => c.type === "checkEngineUpdate").length;
    await screen.button("turn-limit-open");
    screen.send.mockClear();
    await screen.button("engine-update-here");
    await screen.render({ engineUpdate: { phase: "checking" } });
    await screen.render({ engineUpdate: { phase: "waiting" } });
    expect(checks()).toBe(1);
    await screen.button("engine-update-cancel");
    expect(screen.send).toHaveBeenLastCalledWith({ type: "dismissEngineUpdate" });
    await screen.render({ engineUpdate: undefined });
    expect(title()).toBe("Checking for updates on Orchard…");
    expect(checks()).toBe(2);
    await screen.render({
      engineUpdate: { phase: "available", current: "1.0.0", newest: "1.2.0" },
    });
    expect(title()).toBe("Clawtrate 1.2.0 is available for Orchard");
    expect(checks()).toBe(2);
  });

  it("#8203: a finished run leaves the same weekly field focused and blocks Save until the new count arrives", async () => {
    const next = Promise.withResolvers<typeof week>();
    const screen = await open({
      read: vi.fn().mockResolvedValueOnce(week).mockReturnValueOnce(next.promise),
    });
    await screen.weekly();
    await screen.button("week-limit-open");
    screen.type("week-tokens", "1500");
    const field = screen.byId("week-tokens");
    await screen.render({ bots: [{ ...fern(), usedAt: USAGE_NOW }] });
    expect(screen.byId("week-tokens")).toBe(field);
    expect(field.props.editable).toBe(true);
    expect(screen.byId("week-save").props.disabled).toBe(true);
    await screen.button("week-save");
    expect(screen.writes()).toEqual([]);
    screen.type("week-tokens", "1501");
    await act(async () => next.resolve({ ...week, used: 1600 }));
    expect(screen.byId("week-tokens")).toBe(field);
    expect(field.props.value).toBe("1501");
    expect(screen.text()).toContain("New work will pause immediately.");
    await screen.button("week-save");
    expect(screen.writes()[0]).toMatchObject({ limit: { tokens: 1501 } });
  });

  it("#8203: removal, Undo and a retry identify the bot that was on screen", async () => {
    const screen = await open({
      bot: { ...fern(saved), createdAt: 41 },
      write: vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error("Storage full.")),
    });
    await screen.weekly();
    await screen.button("week-limit-open");
    await screen.button("week-remove");
    await screen.render({ bots: [{ ...fern(), createdAt: 41 }] });
    await screen.button("week-undo");
    expect(screen.text()).toContain("Storage full.");
    await screen.button("week-undo");
    expect(screen.writes()).toMatchObject([
      { createdAt: 41, limit: null },
      { createdAt: 41, limit: { tokens: 2000 } },
      { createdAt: 41, limit: { tokens: 2000 } },
    ]);
  });

  it("#8203: a later time limit retires the saved confirmation", async () => {
    const screen = await open({ minutes: 50 });
    await screen.button("turn-limit-open");
    screen.type("turn-minutes", "12");
    await screen.button("turn-save");
    await screen.render({ turnLimitMinutes: 12 });
    expect(screen.text()).toContain("Replies stop after 12 minutes");
    await screen.render({ turnLimitMinutes: 20 });
    expect(screen.text()).not.toContain("Replies stop after 12 minutes");
  });

  it("#8203: a later weekly limit retires the confirmation and Undo even if the old value returns", async () => {
    const screen = await open();
    await screen.weekly();
    await screen.button("week-limit-open");
    screen.type("week-tokens", "2000");
    await screen.button("week-save");
    await screen.render({ bots: [fern(saved)] });
    expect(screen.text()).toContain("Weekly limit saved");
    expect(screen.byId("week-undo")).toBeDefined();
    await screen.render({ bots: [fern({ ...saved, pause: false })] });
    await screen.render({ bots: [fern(saved)] });
    expect(screen.text()).not.toContain("Weekly limit saved");
    expect(() => screen.byId("week-undo")).toThrow();
  });

  it("#8203: Usage lists even an idle bot and previews its weekly pause, warning and partial count in dark mode at large type", async () => {
    const screen = await open();
    const scale = native.window.fontScale;
    native.window.fontScale = 3;
    onTestFinished(() => {
      native.window.fontScale = scale;
    });
    searchSettings(screen.renderer, "weekly limit");
    await screen.weekly();
    expect(screen.text()).toContain("At least 1,200 tokens");
    await screen.button("week-limit-open");
    expect(screen.byId("week-tokens").props).toMatchObject({
      keyboardType: "number-pad",
      accessibilityLabel: "Tokens a week",
      style: expect.objectContaining({ color: DARK.text }),
    });
    expect(screen.byId("week-pause").props.accessibilityState.checked).toBe(true);
    expect(screen.byId("week-every").props.accessibilityState.checked).toBe(true);
    for (const invalid of ["999", "1,00", "1.5", "1000000000001", "1000¹"]) {
      screen.type("week-tokens", invalid);
      await screen.button("week-save");
      expect(screen.text()).toContain("Use a whole number from 1,000 to 1,000,000,000,000.");
    }
    expect(screen.writes()).toEqual([]);
    screen.type("week-tokens", "١٠٠٠");
    expect(screen.text()).toContain("New work will pause immediately.");
    expect(screen.text()).toContain(
      "Runs that have already started, or are waiting, still finish.",
    );
    await screen.button("week-warn");
    expect(screen.text()).toContain("Fern has already used this many this week.");
    await screen.button("week-once");
    await screen.button("week-save");
    expect(screen.writes()).toEqual([
      {
        type: "setBotWeekLimit",
        botId: "fern",
        stamp: { gatewayId: "fixture", target: 1 },
        limit: { tokens: 1000, pause: false, once: true },
        until: end,
      },
    ]);
    expect(screen.text()).toContain("Limited for this week");
  });

  it("#8203: editing a weekly limit warns before replacing it and preserves the typed number on a failed or repeated press", async () => {
    const reply = Promise.withResolvers<void>();
    const screen = await open({
      bot: fern(saved),
      write: vi.fn().mockReturnValueOnce(reply.promise),
    });
    await screen.weekly();
    await screen.button("week-limit-open");
    const localMillion = (1_000_000).toLocaleString();
    screen.type("week-tokens", localMillion);
    await screen.button("week-once");
    expect(screen.text()).toContain("This replaces its weekly limit.");
    const save = screen.byId("week-save");
    act(() => {
      save.props.onPress({ nativeEvent: {} });
      save.props.onPress({ nativeEvent: {} });
    });
    expect(screen.writes()).toHaveLength(1);
    await act(async () => reply.reject(new Error("Storage full.")));
    expect(screen.text()).toContain("Storage full.");
    expect(screen.byId("week-tokens").props.value).toBe(localMillion);
    await screen.button("week-save");
    expect(screen.writes()).toHaveLength(2);
    expect(screen.writes()[1]).toMatchObject({
      limit: { tokens: 1000000, pause: true, once: true },
    });
  });

  it("#8203: a changed end date blocks removal until reviewed and Undo restores only the original week", async () => {
    const screen = await open({ bot: fern({ ...saved, until: end + 1 }) });
    await screen.weekly();
    await screen.button("week-limit-open");
    await screen.render({ bots: [fern({ ...saved, until: end })] });
    await screen.button("week-remove");
    expect(screen.text()).toContain("Its limit was changed since.");
    expect(screen.writes()).toEqual([]);
    await screen.button("week-remove");
    expect(screen.writes()[0]).toMatchObject({ limit: null });
    await screen.render({ bots: [fern()] });
    expect(screen.text()).toContain("Fern's limit removed");
    await screen.button("week-undo");
    expect(screen.writes()[1]).toMatchObject({
      limit: { tokens: 2000, once: true, pause: true },
      until: end,
    });
  });

  it("#8203: an expired one-week limit opens as unset by the engine’s clock", async () => {
    const screen = await open({
      bot: fern({ ...saved, until: end }),
      read: () => ({ ...week, from: end, resetsAt: end + 7 * 86_400_000 }),
    });
    await screen.weekly();
    expect(screen.text()).toContain("No weekly limit");
    await screen.button("week-limit-open");
    expect(screen.byId("week-tokens").props.value).toBe("");
    expect(() => screen.byId("week-remove")).toThrow();
  });

  it("#8203: the engine's new week clears a one-week pause and Undo even when the recorded limit stays", async () => {
    let current = week;
    const screen = await open({ read: () => current });
    await screen.weekly();
    await screen.button("week-limit-open");
    screen.type("week-tokens", "1000");
    await screen.button("week-once");
    await screen.button("week-save");
    await screen.render({ bots: [fern({ ...saved, tokens: 1000, until: end })], now: end });
    expect(screen.text()).toContain("New work paused");
    expect(screen.byId("week-undo")).toBeDefined();
    current = { ...week, from: end, resetsAt: end + 7 * 86_400_000 };
    await screen.render({ now: end + 1 });
    expect(screen.text()).toContain("No weekly limit");
    expect(screen.text()).not.toContain("New work paused");
    expect(() => screen.byId("week-undo")).toThrow();
  });

  it("#8203: a one-week draft asks for a fresh choice as soon as the engine's week ends", async () => {
    let current = week;
    const screen = await open({ read: () => current });
    await screen.weekly();
    await screen.button("week-limit-open");
    screen.type("week-tokens", "1500");
    await screen.button("week-once");
    current = { ...week, from: end, resetsAt: end + 7 * 86_400_000 };
    await screen.render({ now: end });
    expect(screen.text()).toContain("That limit was for one week only, and that week is over.");
    expect(screen.text()).not.toContain("Ends ");
    expect(screen.byId("week-once").props.accessibilityState.checked).toBe(false);
    expect(screen.byId("week-save").props.disabled).toBe(true);
    await screen.button("week-once");
    expect(screen.text()).not.toContain("that week is over");
    expect(screen.byId("week-save").props.disabled).toBe(false);
    await screen.button("week-save");
    expect(screen.writes()).toMatchObject([
      { limit: { tokens: 1500, once: true }, until: current.resetsAt },
    ]);
  });

  it("#8203: while the new week can't be read, a one-week pause isn't claimed and an ended draft stays ended", async () => {
    let read: () => unknown = () => week;
    const screen = await open({ read: () => read() });
    await screen.weekly();
    await screen.button("week-limit-open");
    screen.type("week-tokens", "1000");
    await screen.button("week-once");
    await screen.button("week-save");
    await screen.render({ bots: [fern({ ...saved, tokens: 1000, until: end })] });
    expect(screen.text()).toContain("New work paused");
    read = () => {
      throw new Error("offline");
    };
    await screen.render({ now: end + 1 });
    expect(screen.byId("week-retry")).toBeDefined();
    expect(screen.text()).not.toContain("New work paused");
    read = () => week;
    await screen.button("week-retry");
    expect(screen.text()).toContain("New work paused");

    await screen.button("week-limit-open");
    read = () => ({ ...week, from: end, resetsAt: end + 7 * 86_400_000 });
    await screen.render({ now: end + 2 });
    expect(screen.text()).toContain("that week is over");
    read = () => {
      throw new Error("offline");
    };
    await screen.render({ bots: [{ ...fern({ ...saved, tokens: 1000, until: end }), usedAt: 1 }] });
    expect(screen.byId("week-retry")).toBeDefined();
    expect(screen.text()).toContain("that week is over");
    expect(screen.byId("week-once").props.accessibilityState.checked).toBe(false);
  });

  it("#8203: Undo cannot restore a one-week limit after the engine starts the next week", async () => {
    let current = week;
    const screen = await open({ bot: fern({ ...saved, until: end }), read: () => current });
    await screen.weekly();
    await screen.button("week-limit-open");
    await screen.button("week-remove");
    current = { ...week, from: end, resetsAt: end + 7 * 86_400_000 };
    await screen.render({ bots: [fern()], now: end });
    await screen.button("week-undo");
    expect(screen.text()).toContain("That limit was for one week only, and that week is over.");
    expect(screen.writes()).toHaveLength(1);
  });

  it("#8203: managers can save every week but only an owner can change how long a reply runs", async () => {
    const screen = await open({
      minutes: 1,
      connection: { cantSetTurnLimit: true, cantRunComputer: true },
    });
    await screen.button("turn-limit-open");
    expect(screen.text()).toContain("1 minute");
    expect(screen.text()).toContain("Only the owner can change this.");
    await screen.back();
    await screen.weekly();
    await screen.button("week-limit-open");
    screen.type("week-tokens", "1,000,000,000,000");
    await screen.button("week-save");
    expect(screen.writes()).toEqual([
      {
        type: "setBotWeekLimit",
        botId: "fern",
        stamp: { gatewayId: "fixture", target: 1 },
        limit: { tokens: 1_000_000_000_000, pause: true, once: false },
      },
    ]);
    await screen.render({ bots: [fern(saved)] });
    expect(() => screen.byId("week-undo")).toThrow();
    expect(screen.writes()).toHaveLength(1);
  });

  it("#8203: the same bot id used again gets a fresh read and no earlier save or announcement", async () => {
    const pending = Promise.withResolvers<void>();
    const screen = await open({ bot: { ...fern(), createdAt: 42 }, write: () => pending.promise });
    await screen.weekly();
    await screen.button("week-limit-open");
    screen.type("week-tokens", "1000");
    await screen.button("week-save");
    expect(screen.writes()[0]).toMatchObject({ createdAt: 42 });
    await screen.render({ bots: [{ ...fern(saved), createdAt: 43, botSequence: 2 }] });
    expect(() => screen.byId("week-tokens")).toThrow();
    await screen.button("usage-bot-fern");
    await screen.button("week-limit-open");
    native.announce.mockClear();
    await act(async () => pending.resolve());
    expect(native.announce).not.toHaveBeenCalled();
    expect(screen.byId("week-tokens").props.value).toBe("2000");
    expect(() => screen.byId("week-undo")).toThrow();
  });

  // The number pad has digits and delete, no comma.
  it.each([
    ["a 0 added at the end", (shown: string) => `${shown}0`, 50_000_000],
    ["its last 0 deleted", (shown: string) => shown.slice(0, -1), 500_000],
    ["a 1 put in front", (shown: string) => `1${shown}`, 15_000_000],
  ])("#9408: a weekly limit with %s saves that number", async (_, change, tokens) => {
    const screen = await open({ bot: fern({ tokens: 5_000_000, pause: true, held: true }) });
    await screen.weekly();
    await screen.button("week-limit-open");
    screen.type("week-tokens", change(screen.byId("week-tokens").props.value as string));
    await screen.button("week-save");
    expect(screen.writes()[0]).toMatchObject({ limit: { tokens } });
  });

  it("#8203: a failed read retries without making up a count and an unmarked phone loses the controls and counts", async () => {
    const screen = await open({
      minutes: 50,
      bot: fern(saved),
      read: vi.fn().mockRejectedValueOnce(new Error("Try later.")).mockResolvedValue(week),
    });
    await screen.weekly();
    expect(screen.text()).toContain("Try later.");
    expect(screen.text()).not.toContain("Current week");
    await screen.button("week-retry");
    expect(screen.text()).toContain("Current week");
    await screen.render({ connection: { onlyReads: true, canManage: false } });
    expect(screen.text()).toContain("This device isn't marked as yours");
    expect(screen.text()).not.toContain("Current week");
    expect(() => screen.byId("week-limit-open")).toThrow();
    await screen.back();
    await screen.back();
    await screen.button("turn-limit-open");
    expect(screen.text()).toContain("This device isn't marked as yours");
    expect(() => screen.byId("turn-minutes")).toThrow();
  });

  it("#8203: a program that reports no tokens permits only removal of a saved limit", async () => {
    const screen = await open({
      bot: fern({ ...saved, held: false }),
      read: () => ({ ...week, reports: false }),
    });
    await screen.weekly();
    expect(screen.text()).toContain("doesn't say how many tokens");
    expect(() => screen.byId("week-limit-open")).toThrow();
    await screen.button("week-remove");
    expect(screen.writes()[0]).toMatchObject({ limit: null });
    expect(() => screen.byId("week-undo")).toThrow();
  });

  it("#8203: members see both limits and why, without reading another person's usage", async () => {
    const screen = await open({
      bot: fern(saved),
      minutes: 23,
      connection: {
        canOperate: true,
        canManage: false,
        cantSetTurnLimit: true,
        cantRunComputer: true,
      },
    });
    await screen.button("turn-limit-open");
    expect(screen.text()).toContain("Only the owner can change this.");
    expect(screen.text()).toContain("23 minutes");
    expect(() => screen.byId("turn-minutes")).toThrow();
    await screen.back();
    await screen.weekly();
    expect(screen.text()).toContain("2,000 tokens");
    expect(screen.text()).toContain("Only an Owner or a Manager");
    expect(screen.text()).not.toContain("Usage is no longer available.");
    expect(() => screen.byId("week-limit-open")).toThrow();
    // Settings also reads what bots know about the person, which the engine keeps to them.
    const asked = screen.send.mock.calls.map(([c]) => c.type);
    expect(asked.filter((type) => type !== "listProfileItems")).toEqual(["readUsageLimits"]);
  });

  it("#8203: older engines and disconnected computers explain why neither limit can be edited", async () => {
    const screen = await open({ bot: { id: "fern", name: "Fern" } as Bot });
    await screen.button("turn-limit-open");
    expect(screen.text()).toContain("Update Clawtrate on Orchard");
    expect(() => screen.byId("turn-minutes")).toThrow();
    await screen.back();
    await screen.weekly();
    expect(screen.text()).toContain("Update Clawtrate on Orchard");
    await screen.render({
      bots: [fern(saved)],
      turnLimitMinutes: 10,
      connection: { status: "disconnected" },
    });
    expect(screen.text()).toContain("Reconnect");
    expect(() => screen.byId("week-limit-open")).toThrow();
    await screen.back();
    await screen.back();
    await screen.button("turn-limit-open");
    expect(screen.text()).toContain("Reconnect");
    expect(() => screen.byId("turn-minutes")).toThrow();
    expect(screen.writes()).toEqual([]);
  });

  it("#8203: a run's time limit takes whole minutes, warns about running replies and checks the latest saved value before retrying", async () => {
    const reply = Promise.withResolvers<void>();
    const screen = await open({ minutes: 50, write: vi.fn().mockReturnValueOnce(reply.promise) });
    await screen.button("turn-limit-open");
    expect(screen.text()).toContain("a lower limit can stop it at once");
    expect(screen.byId("turn-minutes").props).toMatchObject({
      keyboardType: "number-pad",
      accessibilityLabel: "Stop a reply that runs longer than minutes",
    });
    for (const invalid of ["0", "1.5", "1441", "1e2"]) {
      screen.type("turn-minutes", invalid);
      await screen.button("turn-save");
      expect(screen.text()).toContain("Use a whole number of minutes from 1 to 1440.");
    }
    screen.type("turn-minutes", "۱۴۴۰");
    await screen.render({ turnLimitMinutes: 20 });
    await screen.button("turn-save");
    expect(screen.text()).toContain("20 minutes");
    expect(screen.text()).toContain("changed");
    expect(screen.writes()).toEqual([]);
    const save = screen.byId("turn-save");
    act(() => {
      save.props.onPress({ nativeEvent: {} });
      save.props.onPress({ nativeEvent: {} });
    });
    expect(screen.writes()).toEqual([{ type: "setTurnLimit", minutes: 1440 }]);
    await act(async () => reply.reject(new Error("Could not write.")));
    expect(screen.text()).toContain("Could not write.");
    expect(screen.byId("turn-minutes").props.value).toBe("۱۴۴۰");
    await screen.button("turn-cancel");
    expect(screen.byId("turn-minutes").props.value).toBe("20");
    screen.type("turn-minutes", "1");
    await screen.button("turn-save");
    expect(screen.writes()[1]).toEqual({ type: "setTurnLimit", minutes: 1 });
  });

  it("#8203: leaving a bot or reopening Settings drops late replies and announcements", async () => {
    const reply = Promise.withResolvers<void>();
    const screen = await open({ minutes: 10, write: () => reply.promise });
    await screen.weekly();
    await screen.button("week-limit-open");
    screen.type("week-tokens", "1000");
    await screen.button("week-save");
    await screen.back();
    await screen.back();
    await screen.button("turn-limit-open");
    screen.type("turn-minutes", "1");
    await screen.button("turn-save");
    await screen.back();
    native.announce.mockClear();
    await act(async () => reply.reject(new Error("Late answer.")));
    expect(native.announce).not.toHaveBeenCalled();
    await screen.button("turn-limit-open");
    expect(screen.text()).not.toContain("Late answer.");
    expect(screen.byId("turn-minutes").props.value).toBe("10");
  });

  it("#8203: the computer chosen on Duo owns the run limit and a slow failure stays off another computer", async () => {
    const { renderer, one, two, second } = pairedSettings(true, openDuo("horizontal").layout);
    onTestFinished(() => {
      act(() => renderer.unmount());
    });
    act(() => second.update((state) => ({ ...state, turnLimitMinutes: 25 })));
    const select = (id: number) =>
      act(() =>
        renderer.root.findByProps({ testID: "settings-computer" }).props.onSelectionChange(id),
      );
    select(2);
    press(renderer, "turn-limit-open");
    expect(shownText(renderer.root)).toContain("Garden Mac 2");
    const reply = Promise.withResolvers<void>();
    vi.mocked(two.send).mockReturnValueOnce(reply.promise);
    act(() => renderer.root.findByProps({ testID: "turn-minutes" }).props.onChangeText("12"));
    press(renderer, "turn-save");
    expect(two.send).toHaveBeenCalledWith({ type: "setTurnLimit", minutes: 12 });
    expect(one.send).not.toHaveBeenCalledWith({ type: "setTurnLimit", minutes: 12 });
    select(1);
    await act(async () => reply.reject(new Error("Other computer.")));
    expect(shownText(renderer.root)).not.toContain("Other computer.");
  });

  it("#4280: the run limit's page says which of a Mac's two engines it is for", () => {
    const { renderer, second } = pairedSettings(true, openDuo("horizontal").layout, {
      withApp: true,
    });
    act(() => second.update((state) => ({ ...state, turnLimitMinutes: 25 })));
    act(() =>
      renderer.root.findByProps({ testID: "settings-computer" }).props.onSelectionChange(2),
    );
    press(renderer, "turn-limit-open");
    expect(shownText(renderer.root)).toContain(
      TURN_LIMIT.note("Garden Mac (while Clawtrate is open)"),
    );
    act(() => renderer.unmount());
  });
});

describe("iPhone Settings on the engine", () => {
  const own = (agent: string, status = "ok"): GatewayAccount => ({
    id: `${agent}:${agent}`,
    provider: agent,
    label: null,
    type: null,
    status,
    expiresAt: null,
    kind: "subscription",
    made: null,
    keptBy: null,
    logoutSupported: false,
  });
  const tailnet = ["garden", "example", "ts", "net"].join(".");
  const connected = {
    ...initialState.connection,
    status: "connected" as const,
    gatewayName: "Studio",
    gatewayUrl: "ws://127.0.0.1:4100/ws",
    scopes: ["read", "operate"],
  };
  const rows = (renderer: ReactTestRenderer) =>
    renderer.root
      .findAll(
        (node) => typeof node.type === "string" && roleOf(node) === "button" && !hidden(node),
      )
      .map((node) => node.props.testID);

  it("#3706: has no Home and chats page, and opens on the plans with Subscriptions; a gateway still has them", () => {
    const store = { get: () => null, set: () => {} };
    const gateway = settings(vi.fn(), connected).renderer;
    expect(rows(gateway)).toContain("conversation-open");
    expect(sectionTitles(gateway)).toContain("Chats");
    const engine = settings(vi.fn(), connected, null, () => {}, store, true).renderer;
    expect(rows(engine)).not.toContain("conversation-open");
    expect(rows(engine)).toContain("usage-open");
    expect(sectionTitles(engine)).not.toContain("Chats");
    expect(sectionTitles(engine)).not.toContain("Tools");
    expect(rows(engine)).toContain("providers-open");
    expect(rows(engine).indexOf("usage-open")).toBeLessThan(rows(engine).indexOf("providers-open"));
  });

  it("#3706: a row a plan on top of Settings, by its one name, with its share, its reset as a time, or plain words", () => {
    const account = (id: string, title: string): GatewayAccount => ({
      id,
      provider: id.split(":")[0]!,
      label: null,
      type: null,
      status: "ok",
      expiresAt: null,
      kind: "subscription",
      made: null,
      keptBy: null,
      logoutSupported: false,
      title,
    });
    // An hour after the epoch, as the sheet's clock is 0.
    const resetAt = 3_600_000;
    const extra = {
      accounts: {
        ...initialState.accounts,
        status: "ready" as const,
        accounts: [
          account("codex:codex", "Your ChatGPT plan"),
          account("claude:claude", "Your Claude plan"),
        ],
      },
      usage: {
        ...initialState.usage!,
        limits: {
          status: "ok" as const,
          updatedAt: null,
          refreshing: false,
          providers: [
            {
              provider: "codex",
              displayName: "Codex",
              account: "codex:codex",
              error: null,
              windows: [{ label: "5-hour", usedPercent: 42, resetAt }],
            },
          ],
        },
      },
    };
    const { renderer } = settings(vi.fn(), connected, null, () => {}, undefined, true, {}, extra);
    const label = (id: string) =>
      modifierOf(
        renderer.root.find((node) => typeof node.type === "string" && node.props.testID === id)
          .props,
        "accessibilityLabel",
      ) as string;
    expect(label("usage-open")).toBe(
      `Your ChatGPT plan, 42% used · resets ${new Date(resetAt).toDateString() === new Date(0).toDateString() ? "today" : "tomorrow"} at ${new Date(resetAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`,
    );
    expect(label("usage-open-claude:claude")).toBe(
      "Your Claude plan, Claude hasn't shared this plan's limits yet.",
    );
    expect(rows(renderer).slice(0, 3)).toEqual([
      "usage-open",
      "usage-open-claude:claude",
      "providers-open",
    ]);
  });

  it("Machines: the row names the machine and its state, its page how it's reached with no Add, and the machine's page Forget it", () => {
    const session = { computer: tailnet, named: false, host: "", name: "", forget: vi.fn() };
    const open = (connection: Partial<ConnectionState>) =>
      settings(vi.fn(), { ...connected, ...connection }, null, () => {}, undefined, true, {
        engineSession: session,
      }).renderer;
    const named = (renderer: ReactTestRenderer, id: string) =>
      textOf(renderer.root.findByProps({ testID: id }));
    const renderer = open({ gatewayUrl: `wss://${tailnet}/ws`, computer: "Garden Mac" });
    expect(rows(renderer)).not.toContain("disconnect");
    expect(byRole(renderer, "button", "Computers, Garden Mac · Connected")).toHaveLength(1);
    press(renderer, "gateway-details-open");
    expect(titles(renderer)).toEqual(["Computers"]);
    expect(byRole(renderer, "button", "Garden Mac, Over Tailscale")).toHaveLength(1);
    expect(shownText(renderer.root)).not.toMatch(/gateway|Add a machine/i);
    press(renderer, "machine-open");
    expect(titles(renderer)).toEqual(["Garden Mac"]);
    expect(named(renderer, "machine-reach")).toBe("Over Tailscale");
    expect(rows(renderer)).not.toContain("gateways-open");
    expect(renderer.root.findByType("ForgetComputer" as never).props).toEqual(
      expect.objectContaining({ computer: "Garden Mac", destructive: true }),
    );
    back(renderer);
    expect(titles(renderer)).toEqual(["Computers"]);
    back(renderer);
    expect(titles(renderer)).toEqual([SETTINGS_WORDS.title]);
    // Before the engine says its name, its code's; on the same Wi-Fi, and not reached.
    const away = open({
      status: "reconnecting",
      error: { code: "UNREACHABLE", message: "No answer.", hint: null },
    });
    const name = tailnet;
    expect(byRole(away, "button", `Computers, ${name} · Can't reach right now`)).toHaveLength(1);
    press(away, "gateway-details-open");
    press(away, "machine-open");
    expect(named(away, "machine-reach")).toBe("On your Wi-Fi");
    expect(named(away, "gateway-problem")).toContain(`Can't reach ${name}`);
  });

  function accessLine(
    connection: typeof initialState.connection,
    need?: "write" | "answer" | "admin",
  ) {
    const runtime = {
      engine: true,
      send: vi.fn(() => Promise.resolve()),
      redact: (text: string) => text,
    };
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        createElement(
          RuntimeContext.Provider,
          { value: runtime as unknown as Runtime },
          createElement(Access, {
            connection,
            testID: "read-only",
            ...(need && { need }),
            briefReadOnly: true,
          }),
        ),
      );
    });
    return renderer;
  }
  const engineReads = { ...connected, scopes: ["read"] };

  it("says only that a read-only phone is added again from the computer, from its scopes, and asks for nothing", () => {
    const renderer = accessLine(engineReads);
    expect(textOf(renderer.root)).toBe(
      "Read-only. To send from this phone, add it again from Clawtrate on your computer.",
    );
    expect(renderer.root.findAll((node) => node.props.testID === "read-only-ask")).toEqual([]);
    expect(accessLine(connected).toJSON()).toBeNull();
    expect(accessLine({ ...engineReads, status: "reconnecting" }).toJSON()).toBeNull();
    expect(accessLine(engineReads, "admin").toJSON()).toBeNull();
  });

  const bots = [
    { id: "pip", name: "Pip", createdAt: 10, botSequence: 1 },
    { id: "otto", name: "Otto" },
  ] as Bot[];
  const usage = (range: UsageHistory["range"], count = 42): UsageHistory => {
    const starts = Array.from({ length: 5 }, (_, i) => USAGE_NOW + (i - 4) * 86_400_000);
    const row = {
      bucket: 3,
      botId: "pip",
      account: "codex:codex",
      agent: "codex",
      model: null,
      runs: 1,
      counted: 1,
      partly: 0,
      unreported: 0,
      tokens: { read: count, written: 0, reread: 0 },
    };
    const zero = { ...row, tokens: { read: 0, written: 0, reread: 0 } };
    return {
      range,
      starts,
      countedFrom: starts[1]!,
      rows: [
        row,
        { ...zero, bucket: 1, counted: 0, unreported: 1 },
        { ...zero, bucket: 2 },
        { ...row, botId: "otto", tokens: { read: 5, written: 0, reread: 0 } },
      ],
    };
  };
  async function trends(read: (range: UsageHistory["range"]) => Promise<UsageHistory | null>) {
    const screen = await usageSettings(
      async (command) =>
        command.type === "readUsageHistory" ? read(command.range) : readUsage(command),
      undefined,
      undefined,
      true,
    );
    onTestFinished(() => {
      screen.dispose();
    });
    await screen.render({
      connection: { engine: true, computer: "Garden Mac", scopes: ["read", "operate", "manage"] },
      bots,
      accounts: { ...initialState.accounts, accounts: [own("codex")] },
    });
    await screen.button("usage-open");
    return screen;
  }

  it("#8279: one By bot list opens each bot's trend and weekly limit, with idle bots last", async () => {
    const screen = await trends(async (range) => usage(range));
    await screen.render({
      bots: [
        { ...bots[0]!, id: "early", name: "Early", weekLimit: null },
        { ...bots[0]!, id: "late", name: "Late", weekLimit: null, createdAt: USAGE_NOW },
        { ...bots[0]!, weekLimit: { tokens: 2000, pause: true, held: true } },
        bots[1]!,
      ],
    });
    const row = (id: string) => screen.byId(`usage-bot-${id}`);
    expect(row("pip").props.accessibilityLabel).toMatch(/^Pip, Up to 2K tokens .*42$/);
    expect(textOf(row("pip"))).toContain("Up to 2K tokens");
    expect(row("early").props.accessibilityLabel).toBe("Early, No weekly limit, Not counted yet");
    expect(row("late").props.accessibilityLabel).toBe("Late, No weekly limit, 0");
    expect(screen.text()).toMatch(
      /Limits.*By bot · Total tokens.*Pip.*Otto.*Early.*Late.*Recorded runs/,
    );
    await screen.button("usage-bot-pip");
    expect(textOf(screen.byId("usage-history-total"))).toBe("42");
    expect(screen.text()).toContain("2,000 tokens");
    expect(() => row("pip")).toThrow();
    await screen.back();
    await screen.back();
    for (const words of ["usage over time", "weekly limit", "history"]) {
      searchSettings(screen.renderer, words);
      expect(screen.byId("usage-open")).toBeDefined();
    }
  });

  it("#8279: deleted bots open their history without weekly controls or a missing bot warning", async () => {
    const screen = await trends(async (range) => {
      if (range === "7d") throw new Error(USAGE_REFUSED);
      const data = usage(range);
      return { ...data, rows: data.rows.map((row) => ({ ...row, botId: null })) };
    });
    await screen.button(`usage-bot-${DELETED_BOTS}`);
    expect(textOf(screen.byId("usage-history-total"))).toBe("47");
    expect(screen.text()).not.toMatch(/no longer available|weekly limit/i);
    expect(() => screen.byId("week-limit-open")).toThrow();
    await act(async () => screen.byId("usage-range").props.onSelectionChange("7d"));
    expect(screen.text().match(/no longer available/g)).toHaveLength(1);
  });

  it("#8279: the chart and VoiceOver distinguish missing hours or days from zero, by provider and by bot", async () => {
    const screen = await trends(async (range) => usage(range));
    const chart = () => screen.byId("usage-chart").props;
    expect(screen.send).toHaveBeenCalledWith({
      type: "readUsageHistory",
      range: "30d",
      timeZone: expect.any(String),
      stamp: { gatewayId: "fixture", target: 1 },
    });
    expect(chart().accessibilityRole).toBe("adjustable");
    expect(chart().accessibilityValue.text).toContain("Codex 47");
    await act(async () => screen.byId("usage-grouping").props.onSelectionChange("bot"));
    expect(chart().accessibilityValue.text).toContain("Pip 42, Otto 5");
    for (const expected of ["Pip 0", "Pip not reported", "not counted yet"]) {
      await act(async () =>
        chart().onAccessibilityAction({ nativeEvent: { actionName: "decrement" } }),
      );
      expect(chart().accessibilityValue.text).toContain(expected);
    }
    await act(async () => chart().onLayout({ nativeEvent: { layout: { width: 230 } } }));
    await act(async () => chart().onPress({ nativeEvent: { locationX: 230 } }));
    expect(chart().accessibilityValue.text).toContain("Pip 42, Otto 5");
    expect(screen.byId("usage-bot-pip").props.accessibilityLabel).toBe("Pip, 42");
    await screen.button("usage-bot-pip");
    expect(chart().accessibilityValue.text).toContain("Codex 42");
    expect(() => screen.byId("usage-grouping")).toThrow();
    onTestFinished(() => void (native.window.fontScale = 1));
    native.window.fontScale = 3.1;
    await screen.render(openDuo("vertical"));
    expect(modifierOf(screen.byId("usage-range").props, "pickerStyle")).toBe("menu");
    expect(chart().accessibilityValue.text).toContain("Codex 42");
    await screen.back();
    expect(chart().accessibilityValue.text).toContain("Pip 42, Otto 5");
  });

  it("#8279: an older engine and a refused role leave the plans and recorded runs alone", async () => {
    for (const read of [
      async () => null,
      async () => {
        throw new Error(USAGE_REFUSED);
      },
    ]) {
      const screen = await trends(read);
      expect(screen.byId("usage-runs-toggle")).toBeDefined();
      expect(screen.byId("usage-plan-codex:codex")).toBeDefined();
      expect(() => screen.byId("usage-range")).toThrow();
      expect(screen.text()).not.toMatch(/Try again|Only a Manager|Reading what/);
    }
  });

  it("#8279: the last range stays while a read is out, a failure offers Try again, and the current bot alone gets its figures", async () => {
    const wait = Promise.withResolvers<UsageHistory>();
    let calls = 0;
    const screen = await trends(async (range) => {
      if (range === "30d") return usage(range);
      return ++calls === 1 ? wait.promise : usage(range, 88);
    });
    const total = () => textOf(screen.byId("usage-history-total"));
    await act(async () => screen.byId("usage-range").props.onSelectionChange("7d"));
    expect(total()).toBe("47");
    expect(screen.text()).toContain("Showing 30d");
    await screen.button("usage-bot-pip");
    expect(total()).toBe("42");
    await screen.back();
    await screen.button("usage-bot-otto");
    await act(async () => wait.reject(new Error("read failed")));
    expect(screen.text()).toContain("Couldn't read what your bots used from Garden Mac.");
    expect(total).toThrow();
    expect(() => screen.byId("usage-chart")).toThrow();
    await screen.button("usage-history-retry");
    expect(total()).toBe("5");
    await screen.back();
    expect(total()).toBe("93");
    await screen.button("usage-bot-pip");
    expect(total()).toBe("88");
  });

  it("#8279: a replacement bot with the same id gets a new reading and leaves the old detail", async () => {
    const wait = Promise.withResolvers<UsageHistory>();
    let calls = 0;
    const screen = await trends(async (range) => (++calls === 1 ? usage(range) : wait.promise));
    await screen.button("usage-bot-pip");
    expect(textOf(screen.byId("usage-history-total"))).toBe("42");
    const replacement = { ...bots[0]!, name: "Cedar", botSequence: 2 };
    await screen.render({ bots: [replacement, bots[1]!] });
    expect(() => screen.byId("usage-history-total")).toThrow();
    expect(shownText(screen.byId("usage-screen"))).not.toContain("Pip");
    await act(async () => wait.resolve(usage("30d", 8)));
    expect(screen.byId("usage-bot-pip").props.accessibilityLabel).toBe("Cedar, 8");
    await screen.button("usage-bot-pip");
    await screen.render({ bots: [{ ...replacement, name: "Oak" }, bots[1]!] });
    expect(shownText(screen.byId("usage-screen"))).toContain("Oak");
    expect(calls).toBe(2);
    await screen.render({ bots: [{ ...replacement, createdAt: 11 }, bots[1]!] });
    expect(calls).toBe(3);
    expect(screen.byId("usage-grouping")).toBeDefined();
  });

  it("#8279: finished runs refresh the open trend at most once a minute", async () => {
    vi.useFakeTimers({ now: USAGE_NOW });
    onTestFinished(() => void vi.useRealTimers());
    let calls = 0;
    const screen = await trends(async (range) => {
      if (++calls === 3) throw new Error("Read failed");
      return usage(range, calls);
    });
    await screen.button("usage-bot-pip");
    const task = {
      key: "garden",
      botId: "pip",
      sessionId: null,
      title: "Garden",
      preview: null,
      updatedAt: null,
      unread: false,
    };
    const finish = async () => {
      await screen.render({ tasksByBot: { pip: [{ ...task, status: "running" }] } });
      await screen.render({ tasksByBot: { pip: [{ ...task, status: "idle" }] } });
    };
    await finish();
    await finish();
    await act(async () => void vi.advanceTimersByTime(59_999));
    expect(calls).toBe(1);
    await act(async () => void vi.advanceTimersByTime(1));
    expect(textOf(screen.byId("usage-history-total"))).toBe("2");
    await act(async () => void vi.advanceTimersByTime(120_000));
    expect(calls).toBe(2);
    await finish();
    await act(async () => void vi.advanceTimersByTime(0));
    expect(calls).toBe(3);
    expect(textOf(screen.byId("usage-history-total"))).toBe("2");
    expect(screen.byId("usage-history-retry")).toBeDefined();
    await finish();
    await act(async () => void vi.advanceTimersByTime(59_999));
    expect(calls).toBe(3);
    await act(async () => void vi.advanceTimersByTime(1));
    expect(textOf(screen.byId("usage-history-total"))).toBe("4");
  });

  it("#8279: Usage opened before identification reads history on the first computer to answer that target only", async () => {
    const screen = await usageSettings(
      async (command) =>
        command.type === "readUsageHistory" ? usage(command.range) : readUsage(command),
      undefined,
      undefined,
      true,
    );
    onTestFinished(() => {
      screen.dispose();
    });
    await screen.render({
      connection: { engine: true, gatewayId: null, status: "connecting" },
      bots,
    });
    await screen.button("usage-open");
    expect(screen.send).not.toHaveBeenCalled();
    await screen.render({ connection: { gatewayId: "first", status: "connected" } });
    expect(textOf(screen.byId("usage-history-total"))).toBe("47");
    await screen.render({ connection: { gatewayId: "second" } });
    expect(screen.send.mock.calls.filter(([c]) => c.type === "readUsageHistory")).toHaveLength(1);
    expect(() => screen.byId("usage-history-total")).toThrow();
  });

  it("#8279: a refusal after opening a bot's trend explains why the figures went away", async () => {
    const screen = await trends(async (range) => {
      if (range === "7d") throw new Error(USAGE_REFUSED);
      return usage(range);
    });
    await screen.button("usage-bot-pip");
    await act(async () => screen.byId("usage-range").props.onSelectionChange("7d"));
    expect(screen.text()).toContain("Usage is no longer available.");
    expect(() => screen.byId("usage-history-total")).toThrow();
    expect(screen.text()).not.toContain("Try again");
  });

  it("#8279: reconnecting reads again and a late answer from another computer is discarded", async () => {
    const wait = Promise.withResolvers<UsageHistory>();
    let calls = 0;
    const screen = await trends(async (range) => (++calls === 2 ? wait.promise : usage(range)));
    expect(textOf(screen.byId("usage-history-total"))).toBe("47");
    await screen.render({ connection: { connectedAt: 2 } });
    expect(calls).toBe(2);
    expect(() => screen.byId("usage-history-total")).toThrow();
    await screen.render({ connection: { gatewayId: "second", target: 2, connectedAt: 3 } });
    await act(async () => wait.resolve(usage("30d", 97)));
    expect(screen.text()).not.toContain("102");
    expect(() => screen.byId("usage-history-total")).toThrow();
    await screen.render({ visible: false });
    await screen.render({ visible: true });
    await screen.button("usage-open");
    expect(textOf(screen.byId("usage-history-total"))).toBe("47");
  });

  it("Usage keeps the gateway's period and counts off the engine", async () => {
    const engine = await usageSettings(undefined, undefined, undefined, true);
    try {
      await engine.button("usage-open");
      expect(engine.send.mock.calls.map(([call]) => call.type)).toEqual(["readUsageLimits"]);
      expect(byRole(engine.renderer, "header", "Limits")).toHaveLength(1);
      expect(engine.text()).toContain("Example provider");
      expect(() => engine.byId("usage-period-week")).toThrow();
      expect(() => engine.byId("usage-all-total")).toThrow();
    } finally {
      engine.dispose();
    }
    const gateway = await usageSettings();
    try {
      await gateway.button("usage-open");
      expect(gateway.send.mock.calls.map(([call]) => call.type)).toEqual([
        "readUsageLimits",
        "readUsage",
      ]);
      expect(gateway.byId("usage-period-week")).toBeDefined();
      expect(gateway.byId("usage-all-total")).toBeDefined();
    } finally {
      gateway.dispose();
    }
  });

  it("Usage says in one grey line that limits the engine refuses aren't available yet, with no Try again; a gateway's failure keeps its words and Try again", async () => {
    const refused = async (command: BridgeCommand) => {
      if (command.type === "readUsageLimits") throw new NotAvailable();
      return readUsage(command);
    };
    const engine = await usageSettings(refused, undefined, undefined, true);
    try {
      await engine.button("usage-open");
      expect(textOf(engine.byId("usage-limits-not-yet"))).toBe("Limits aren't available yet.");
      expect(byRole(engine.renderer, "header", "Limits")).toHaveLength(1);
      expect(() => engine.byId("usage-limits-retry")).toThrow();
      expect(engine.text()).not.toContain("Try again");
      expect(engine.text()).not.toContain(LIMITS_ERROR);
    } finally {
      engine.dispose();
    }
    const failed = async (command: BridgeCommand) => {
      if (command.type === "readUsageLimits") throw new Error("Not connected to the engine.");
      return readUsage(command);
    };
    for (const onEngine of [true, false]) {
      const shown = await usageSettings(failed, undefined, undefined, onEngine);
      try {
        await shown.button("usage-open");
        expect(shown.text()).toContain(LIMITS_ERROR);
        await shown.button("usage-limits-details");
        expect(textOf(shown.byId("usage-limits-message"))).toBe("Not connected to the engine.");
        expect(shown.byId("usage-limits-retry").props.accessibilityLabel).toBe("Try again");
        expect(() => shown.byId("usage-limits-not-yet")).toThrow();
        expect(byRole(shown.renderer, "header", "Limits")).toHaveLength(1);
      } finally {
        shown.dispose();
      }
    }
  });

  it("#1985: a failed limits read is one sentence in the app's words, the gateway's text behind Details, and Try again a grey pill", async () => {
    const said =
      "Error: The server could not start the request within 30 seconds. Please try again.";
    const failed = async (command: BridgeCommand) => {
      if (command.type === "readUsageLimits") throw new Error(said);
      return readUsage(command);
    };
    const shown = await usageSettings(failed);
    try {
      await shown.button("usage-open");
      expect(shown.text()).toContain(LIMITS_ERROR);
      expect(shown.text()).not.toContain("30 seconds");
      await shown.button("usage-limits-details");
      expect(textOf(shown.byId("usage-limits-message"))).toBe(said);
      const [face] = shown.byId("usage-limits-retry").props.style({ pressed: false });
      expect(face.backgroundColor).toBe(DARK["button-fill"]);
      await shown.button("usage-limits-details");
      expect(() => shown.byId("usage-limits-message")).toThrow();
    } finally {
      shown.dispose();
    }
  });

  it("Usage shows both subscriptions an agent has, with windows and without", async () => {
    const twice = async (command: BridgeCommand) =>
      command.type === "readUsageLimits"
        ? parseLimits({
            updatedAt: 1000,
            providers: [
              {
                provider: "codex",
                displayName: "Codex",
                windows: [{ label: "5-hour", usedPercent: 40, resetAt: null }],
              },
              {
                provider: "codex",
                displayName: "Work",
                windows: [{ label: "5-hour", usedPercent: 10, resetAt: null }],
              },
              { provider: "codex", displayName: "Spare", windows: [] },
              { provider: "codex", displayName: "Spare", windows: [] },
            ],
          })
        : readUsage(command);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const engine = await usageSettings(twice, undefined, undefined, true);
    try {
      await engine.button("usage-open");
      expect(engine.text()).toContain("Codex · 5-hour40% used");
      expect(engine.text()).toContain("Work · 5-hour10% used");
      expect(engine.text().match(/Spare/g)).toHaveLength(2);
      // Rows that shared a key would be dropped or mixed up as the list changes.
      const keys = errors.mock.calls.filter(([said]) => String(said).includes("the same key"));
      expect(keys).toEqual([]);
    } finally {
      engine.dispose();
      errors.mockRestore();
    }
  });

  it("Usage says in one grey line which subscriptions report no limits", async () => {
    const silent =
      (names: string[], windows = false) =>
      async (command: BridgeCommand) =>
        command.type === "readUsageLimits"
          ? parseLimits({
              updatedAt: 1000,
              providers: [
                ...(windows
                  ? [
                      {
                        provider: "codex",
                        displayName: "Codex",
                        windows: [{ label: "5-hour", usedPercent: 40, resetAt: null }],
                      },
                    ]
                  : []),
                ...names.map((displayName) => ({ provider: "claude", displayName, windows: [] })),
              ],
            })
          : readUsage(command);
    for (const [names, windows, line] of [
      [["Claude Code"], false, `No limits reported for Claude Code, ${asOf(1000)}.`],
      [["Claude Code", "Work"], true, "No limits reported for Claude Code and Work."],
      [
        ["Claude Code", "Work", "Spare"],
        false,
        `No limits reported for Claude Code, Work and Spare, ${asOf(1000)}.`,
      ],
    ] as const) {
      const engine = await usageSettings(silent([...names], windows), undefined, undefined, true);
      try {
        await engine.button("usage-open");
        const id = windows ? "usage-limits-silent" : "usage-limits-none";
        expect(textOf(engine.byId(id))).toBe(line);
        expect(engine.text()).not.toContain("no limits reported");
        expect(engine.text()).not.toContain("No limits reported.");
      } finally {
        engine.dispose();
      }
    }
  });

  it("#3064 #3706: on the engine, Usage names each plan, says plainly where one has no limits, and names only the installed agents that never report them", async () => {
    const read = async (command: BridgeCommand) =>
      command.type === "readUsageLimits"
        ? parseLimits({
            updatedAt: READ_AT,
            providers: [
              {
                provider: "codex",
                displayName: "Codex",
                windows: [{ label: "5-hour", usedPercent: 40, resetAt: null }],
              },
              { provider: "claude", displayName: "Claude Code", windows: [] },
              { provider: "opencode", displayName: "OpenCode", windows: [] },
              { provider: "kiro", displayName: "Kiro", windows: [] },
            ],
          })
        : readUsage(command);
    // The engine names the subscription each entry is of.
    const engineRead = async (command: BridgeCommand) => {
      const answer = await read(command);
      return command.type === "readUsageLimits"
        ? {
            ...(answer as ProviderLimits),
            providers: (answer as ProviderLimits).providers.map((each) => ({
              ...each,
              account: `${each.provider}:${each.provider}`,
            })),
          }
        : answer;
    };
    const agent = (agent: string, state: EngineAgent["state"]) => ({ agent, state }) as EngineAgent;
    for (const [agents, line] of [
      [[], null],
      [
        [agent("opencode", "not-signed-in"), agent("kiro", "not-found")],
        "OpenCode doesn't report its limits.",
      ],
      [
        [agent("opencode", "ready"), agent("kiro", "unknown")],
        "OpenCode and Kiro don't report their limits.",
      ],
    ] as const) {
      const screen = await usageSettings(engineRead, undefined, undefined, true);
      try {
        await screen.render({
          connection: { engine: true, computer: "Garden Mac" },
          engineAgents: [...agents],
          accounts: { ...initialState.accounts, accounts: [own("codex"), own("claude")] },
        });
        await screen.button("usage-open");
        expect(textOf(screen.byId("usage-plan-codex:codex"))).toBe(
          `Your ChatGPT plan40% usedRead ${readWhen(READ_AT, USAGE_NOW)}`,
        );
        expect(textOf(screen.byId("usage-plan-claude:claude"))).toBe(
          "Your Claude planClaude hasn't shared this plan's limits yet.",
        );
        const never = screen.renderer.root.findAll(
          (node) => typeof node.type === "string" && node.props.testID === "usage-limits-never",
        );
        expect(never.map(textOf)).toEqual(line === null ? [] : [line]);
      } finally {
        screen.dispose();
      }
    }
  });
  it("#1479: the Simulator matches the spoken plan with both times even across midnight", async () => {
    const readAt = new Date(2026, 10, 26, 23, 55).getTime();
    const screen = await usageSettings(
      async (command) =>
        command.type === "readUsageLimits"
          ? ({
              status: "ok",
              updatedAt: readAt,
              refreshing: false,
              providers: [
                {
                  provider: "codex",
                  account: "codex:codex",
                  displayName: "Codex",
                  error: null,
                  windows: [
                    { label: "5h", usedPercent: 42, resetAt: readAt + 3 * 3_600_000 },
                    { label: "168h", usedPercent: 18, resetAt: readAt + 4 * 86_400_000 },
                  ],
                },
              ],
            } satisfies ProviderLimits)
          : readUsage(command),
      undefined,
      undefined,
      true,
    );
    try {
      await screen.render({
        now: readAt,
        connection: { engine: true },
        accounts: { ...initialState.accounts, accounts: [own("codex")] },
      });
      await screen.button("usage-open");
      // Maestro matches the entire accessibility label.
      const pattern = new RegExp(`^(?:${USAGE_PLAN})$`);
      for (const now of [readAt, readAt + 10 * 60_000]) {
        await screen.render({ now });
        const label = screen.byId("usage-plan-codex:codex").props.accessibilityLabel;
        expect(label).toContain(`Read ${readWhen(readAt, now)}.`);
        expect(label).toMatch(pattern);
        expect(label.replace(/resets .*?, /, "")).not.toMatch(pattern);
        expect(label.replace(/ Read .+$/, "")).not.toMatch(pattern);
        expect(label.replace("weekly", "seven_day")).not.toMatch(pattern);
      }
    } finally {
      screen.dispose();
    }
  });

  it("#3220: on the engine, Usage slides in with the plans the state holds, not Reading…, while its read is out", async () => {
    const limits = {
      status: "ok",
      updatedAt: READ_AT,
      refreshing: false,
      providers: [
        {
          provider: "codex",
          account: "codex:codex",
          displayName: "Codex",
          error: null,
          windows: [{ label: "5h", usedPercent: 42, resetAt: USAGE_NOW + 3_600_000 }],
        },
      ],
    } satisfies ProviderLimits;
    const screen = await usageSettings(
      async (command) =>
        command.type === "readUsageLimits" ? new Promise(() => {}) : readUsage(command),
      undefined,
      undefined,
      true,
    );
    try {
      await screen.render({
        connection: { engine: true },
        accounts: { ...initialState.accounts, accounts: [own("codex")] },
        usage: { ...initialState.usage!, limits },
      });
      screen.send.mockClear();
      await screen.button("usage-open");
      expect(screen.send.mock.calls.map(([call]) => call.type).sort()).toEqual([
        "readUsageHistory",
        "readUsageLimits",
      ]);
      expect(screen.text()).not.toContain(LIMITS_LOADING);
      expect(textOf(screen.byId("usage-plan-codex:codex"))).toMatch(/^Your ChatGPT plan42% used/);
    } finally {
      screen.dispose();
    }
  });

  it("#3220: once on screen, Settings makes a plan's bar on a page of its own out of sight, so the first plan page after launch slides in drawn", async () => {
    const screen = await usageSettings(undefined, undefined, undefined, true);
    const gauges = () => screen.renderer.root.findAll((node) => node.type === ("Gauge" as never));
    try {
      // Settings' opening doesn't wait for it.
      expect(gauges()).toEqual([]);
      const stack = screen.renderer.root.findAllByType("NavigationStack" as never)[0]!;
      await act(async () => (modifierOf(stack.props, "onAppear") as () => void)());
      expect(gauges()).toHaveLength(1);
      const made = gauges()[0]!;
      expect(modifierOf(made.props, "gaugeStyle")).toBe("linearCapacity");
      let box = made.parent;
      while (box && box.props.style?.opacity !== 0) box = box.parent;
      expect(box?.props).toMatchObject({
        pointerEvents: "none",
        style: expect.objectContaining({ position: "absolute", opacity: 0 }),
      });
      expect(box!.findAllByType("RNHostView" as never)).toHaveLength(1);
      expect(hidden(made)).toBe(true);
      expect(() => screen.byId("usage-screen")).toThrow();
    } finally {
      screen.dispose();
    }
  });

  it("#3783: on the engine, Usage says when each limit was read, plainly with no number when it is stale or signed out, and counts the runs apart", async () => {
    const stale = USAGE_NOW - 7 * 3_600_000;
    const plan = (provider: string, usedPercent: number, readAt: number) => ({
      provider,
      displayName: provider,
      account: `${provider}:${provider}`,
      error: null,
      windows: [{ label: "5-hour", usedPercent, resetAt: null, readAt }],
    });
    const counts = vi.fn(async () => ({
      since: 0,
      rows: [
        { botId: "pip", routineId: null, source: "person" as const, runs: 3 },
        { botId: "otto", routineId: null, source: "routine" as const, runs: 5 },
        { botId: "pip", routineId: null, source: "bot" as const, runs: 1 },
      ],
    }));
    const screen = await usageSettings(
      async (command) =>
        command.type === "readUsageLimits"
          ? ({
              status: "ok",
              updatedAt: READ_AT,
              refreshing: false,
              providers: [
                plan("codex", 40, READ_AT),
                plan("claude", 70, stale),
                plan("gemini", 10, READ_AT),
              ],
            } satisfies ProviderLimits)
          : command.type === "readWorkCounts"
            ? counts()
            : readUsage(command),
      undefined,
      undefined,
      true,
    );
    try {
      await screen.render({
        connection: { engine: true, computer: "Garden Mac" },
        bots: [
          { id: "pip", name: "Pip" },
          { id: "otto", name: "Otto" },
        ] as ClawtrateState["bots"],
        accounts: {
          ...initialState.accounts,
          accounts: [
            own("codex"),
            own("claude"),
            own("gemini", "expired"),
            {
              ...own("gemini", "not-found"),
              id: "gemini:work",
              label: "Work",
              launcherRefused: true,
            },
          ],
        },
      });
      await screen.button("usage-open");
      expect(textOf(screen.byId("usage-plan-codex:codex"))).toBe(
        `Your ChatGPT plan40% usedRead ${readWhen(READ_AT, USAGE_NOW)}`,
      );
      expect(textOf(screen.byId("usage-plan-claude:claude"))).toBe(
        `Your Claude planLast read ${readWhen(stale, USAGE_NOW)}, too long ago to go by. It's read again when a bot next runs on this plan.`,
      );
      expect(textOf(screen.byId("usage-plan-gemini:gemini"))).not.toMatch(/%/u);
      expect(textOf(screen.byId("usage-plan-gemini:gemini"))).toMatch(
        /Signed out of .+, so its limits can't be read\.$/u,
      );
      // #5684: a launcher of its program is there, and can't be started.
      expect(textOf(screen.byId("usage-plan-gemini:work"))).toMatch(
        /Clawtrate can't start .+ on Garden Mac, so its limits can't be read\.$/u,
      );
      // The runs are read only once the person opens them, and are never a share of a plan.
      expect(counts).not.toHaveBeenCalled();
      expect(screen.text()).not.toContain("Counted from this computer's own record.");
      await screen.button("usage-runs-toggle");
      expect(counts).toHaveBeenCalledTimes(1);
      expect(screen.byId("usage-runs-toggle").props.accessibilityLabel).toBe(
        "Recorded runs, 9 runs in the last 7 days",
      );
      expect(textOf(screen.byId("usage-run-otto"))).toBe("5");
      expect(textOf(screen.byId("usage-run-pip"))).toBe("4");
      await screen.button("usage-runs-by-source");
      expect(textOf(screen.byId("usage-run-routine"))).toBe("5");
      expect(textOf(screen.byId("usage-runs-note"))).toBe(
        "Counted from this computer's own record. A count says how much work ran, never how much of a plan a bot used.",
      );
      expect(textOf(screen.byId("usage-plan-codex:codex"))).not.toContain("9");
    } finally {
      screen.dispose();
    }
  });
});

describe("Providers in iPhone Settings on the engine", () => {
  const connected = {
    ...initialState.connection,
    gatewayId: "garden",
    status: "connected" as const,
    computer: "Garden Mac",
    canManage: true,
    scopes: ["read", "operate", "admin"],
  };
  const account = (id: string, more: Partial<GatewayAccount>): GatewayAccount => ({
    id,
    provider: id.split(":")[0]!,
    label: null,
    type: "oauth",
    status: "ok",
    expiresAt: null,
    kind: "subscription",
    made: null,
    keptBy: null,
    logoutSupported: false,
    ...more,
  });
  const bound = (botId: string, on: string) =>
    ({ botId, account: on, provider: on.split(":")[0]! }) as BotBinding;
  const bot = (id: string, name: string) => ({ id, name }) as Bot;
  // Otto on Claude Code's own (Max), Pip on an added Claude Code "Work", and Codex's own signed out.
  const accounts: AccountsState = {
    ...initialState.accounts,
    status: "ready",
    accounts: [
      account("claude:claude", { plan: "max", startsHere: true }),
      account("claude:work", { label: "Work", nameMax: 40, ownSignIn: "ready" }),
      account("codex:codex", { status: "missing" }),
    ],
    bindings: [bound("otto", "claude:claude"), bound("pip", "claude:work")],
  };
  const extra = { accounts, bots: [bot("otto", "Otto"), bot("pip", "Pip")] };
  const open = (send = vi.fn(async (_command: BridgeCommand): Promise<unknown> => undefined)) => {
    const opened = vi.fn();
    const closed = vi.fn();
    const { renderer } = settings(
      send,
      connected,
      null,
      closed,
      undefined,
      true,
      // The record a refused rename reads the name from.
      { client: { store: { get: () => ({ ...initialState, ...extra }) } } } as Partial<Runtime>,
      extra,
      opened,
    );
    return { renderer, send, opened, closed };
  };
  const line = (renderer: ReactTestRenderer, id: string) =>
    renderer.root.find(
      (node) => typeof node.type === "string" && node.props.testID === `provider-${id}`,
    ).props.accessibilityLabel as string;

  const updatingOn = { ...connected, gatewayId: "fixture", target: 1 };
  const old = {
    agent: "claude",
    state: "ready",
    canUpdate: true,
    programNeeds: "runs",
    updateCommand: "update claude-code",
  } as EngineAgent;

  it("#8258: Subscriptions keeps one update across two plans, leaving the page and reopening on Duo, with a copyable command after failure", async () => {
    const end = Promise.withResolvers<unknown>();
    const screen = await usageSettings(
      async (command) => (command.type === "updateAgent" ? end.promise : undefined),
      undefined,
      undefined,
      true,
    );
    onTestFinished(() => {
      native.window.fontScale = 1;
      native.app.currentState = "active";
      screen.dispose();
    });
    await screen.render({ accounts, connection: updatingOn, engineAgents: [old] });
    await screen.button("providers-open");
    const update = screen.byId("update-claude").props.onPress;
    native.app.currentState = "background";
    await screen.button("update-claude");
    expect(screen.send.mock.calls.flat().some((each) => each.type === "updateAgent")).toBe(false);
    native.app.currentState = "active";
    await screen.button("update-claude");
    await screen.back();
    await act(async () => update({ nativeEvent: {} }));
    native.window.fontScale = 3.12;
    await screen.render(openDuo("horizontal"));
    await screen.button("providers-open");
    expect(screen.text()).toContain("Updating Claude Code…");
    expect(
      screen.send.mock.calls.flat().filter((each) => each.type === "updateAgent"),
    ).toHaveLength(1);
    await act(async () => end.resolve({ result: "failed", reason: "installer-failed" }));
    expect(screen.text()).toContain("Claude Code didn't update.");
    expect(textOf(screen.byId("update-claude"))).toBe("Try again");
    await screen.button("update-other-ways-claude");
    const copy = screen.byId("update-copy-claude");
    expect(copy.props.style({ pressed: false })).toContainEqual(
      expect.objectContaining({ alignSelf: "stretch" }),
    );
    await screen.button("update-copy-claude");
    expect(native.copy).toHaveBeenCalledWith(old.updateCommand, "Copied command");
    await screen.button("update-check-claude");
    expect(screen.send).toHaveBeenCalledWith({ type: "refreshAccounts", fresh: true });
  });

  it("#8258: switching computers during an update keeps its answer and its presses on the computer chosen in Settings", async () => {
    const { renderer, one, two, second } = pairedSettings(true, openDuo("horizontal").layout);
    onTestFinished(() => void act(() => renderer.unmount()));
    const choose = (id: number) =>
      act(() =>
        renderer.root.findByProps({ testID: "settings-computer" }).props.onSelectionChange(id),
      );
    const end = Promise.withResolvers<{ result: "failed"; reason: "installer-failed" }>();
    act(() => second.update((state) => ({ ...state, accounts, engineAgents: [old] })));
    choose(2);
    press(renderer, "providers-open");
    vi.mocked(two.send).mockImplementationOnce(() => end.promise);
    press(renderer, "update-claude");
    choose(1);
    native.announce.mockClear();
    await act(async () => end.resolve({ result: "failed", reason: "installer-failed" }));
    expect(one.send).not.toHaveBeenCalledWith({ type: "updateAgent", agent: "claude" });
    expect(two.send).toHaveBeenCalledWith({ type: "updateAgent", agent: "claude" });
    expect(said("Claude Code didn't update.")).toBe(false);
    expect(shownText(renderer.root)).not.toContain("Claude Code didn't update.");
    choose(2);
    expect(shownText(renderer.root)).toContain("Claude Code didn't update.");
  });

  it("#8258: an unconfirmed update follows the computer through reconnect and a refusal leaves Try again and the command", async () => {
    const end = Promise.withResolvers<unknown>();
    let first = true;
    const screen = await usageSettings(
      async (command) => {
        if (command.type !== "updateAgent") return;
        if (!first) throw new Error("Refused.");
        first = false;
        return end.promise;
      },
      undefined,
      undefined,
      true,
    );
    onTestFinished(() => void screen.dispose());
    await screen.render({ accounts, connection: updatingOn, engineAgents: [old] });
    await screen.button("providers-open");
    await screen.button("update-claude");
    await screen.render({ connection: { status: "disconnected" } });
    await act(async () => end.reject(Object.assign(new Error(), { name: "OutcomeUnknownError" })));
    await screen.render({
      connection: { status: "connected", connectedAt: 2 },
      engineAgents: [{ ...old, updating: true }],
    });
    expect(screen.text()).toContain("Updating Claude Code…");
    expect(screen.text()).not.toContain(ENGINE_UNCONFIRMED);
    await screen.render({ engineAgents: [old] });
    expect(screen.text()).toContain(ENGINE_UNCONFIRMED);
    await screen.button("update-other-ways-claude");
    expect(screen.byId("update-copy-claude").props.accessibilityLabel).toContain(old.updateCommand);
    await screen.button("update-claude");
    expect(screen.text()).toContain("Claude Code didn't update.");
    expect(textOf(screen.byId("update-claude"))).toBe("Try again");
    expect(screen.byId("update-copy-claude").props.accessibilityLabel).toContain(old.updateCommand);
  });

  it("#8258: Subscriptions follows another device's update and shows only the engine's manual routes where it can't update", async () => {
    const screen = await usageSettings(undefined, undefined, undefined, true);
    onTestFinished(() => void screen.dispose());
    await screen.render({
      accounts,
      connection: updatingOn,
      engineAgents: [{ ...old, updateWaits: true }],
    });
    await screen.button("providers-open");
    expect(screen.text()).toContain("Claude Code updates once the bots finish.");
    await screen.render({ engineAgents: [{ ...old, updating: true }] });
    expect(screen.text()).toContain("Updating Claude Code…");
    expect(() => screen.byId("update-claude")).toThrow();
    const { canUpdate: _canUpdate, ...manual } = old;
    await screen.render({ engineAgents: [manual] });
    expect(() => screen.byId("update-claude")).toThrow();
    await screen.button("update-other-ways-claude");
    expect(screen.byId("update-copy-claude").props.accessibilityLabel).toContain(old.updateCommand);
    await screen.render({ engineAgents: [{ ...manual, updateTo: "3.1" }] });
    expect(screen.text()).toContain("Update it to version 3.1");
    expect(() => screen.byId("update-copy-claude")).toThrow();
    await screen.render({ engineAgents: [{ ...old, updateBroke: true }] });
    expect(screen.text()).toContain("Claude Code didn't update, and now it doesn't start.");
  });

  it("#8714: an agent too old on iPhone leads with Update, then Try again, and its command stands only under Other ways, closed", async () => {
    const screen = await usageSettings(
      async (command) =>
        command.type === "updateAgent"
          ? { result: "failed", reason: "installer-failed" }
          : undefined,
      undefined,
      undefined,
      true,
    );
    onTestFinished(() => void screen.dispose());
    await screen.render({ accounts, connection: updatingOn, engineAgents: [old] });
    await screen.button("providers-open");
    expect(textOf(screen.byId("update-claude"))).toBe("Update");
    expect(() => screen.byId("update-other-ways-claude")).toThrow();
    await screen.button("update-claude");
    expect(textOf(screen.byId("update-claude"))).toBe("Try again");
    const { canUpdate: _canUpdate, ...manual } = old;
    for (const row of [old, manual]) {
      await screen.render({ engineAgents: [row] });
      expect(screen.byId("update-other-ways-claude").props.accessibilityState).toEqual({
        expanded: false,
      });
      expect(textOf(screen.byId("update-check-claude"))).toBe("Check again");
      expect(() => screen.byId("update-copy-claude")).toThrow();
      expect(screen.text()).not.toContain(FIRST_RUN_WORDS.updateByHand);
    }
    await screen.button("update-other-ways-claude");
    expect(screen.text()).toContain(FIRST_RUN_WORDS.updateByHand);
    expect(screen.byId("update-copy-claude").props.accessibilityLabel).toContain(old.updateCommand);
  });

  it("F-476 F-477: lists each agent's subscriptions with their state and the bots on each, and a bot opens", () => {
    const gateway = settings(vi.fn(), connected, null, () => {}, undefined, false, {}, extra);
    expect(gateway.renderer.root.findAll((node) => node.props.testID === "providers-open")).toEqual(
      [],
    );
    const { renderer, send, opened, closed } = open();
    press(renderer, "providers-open");
    expect(send).toHaveBeenCalledWith({ type: "refreshAccounts", named: true });
    expect(byRole(renderer, "header", "Claude Code")).toHaveLength(1);
    expect(byRole(renderer, "header", "Codex")).toHaveLength(1);
    expect(line(renderer, "claude:claude")).toBe(
      "Your Claude plan\u00a0·\u00a0Max, Claude Code · 1 bot · New bots start here, Signed in",
    );
    expect(line(renderer, "claude:work")).toBe(
      "Your Claude plan\u00a0·\u00a0Work, Claude Code · 1 bot, Signed in",
    );
    expect(line(renderer, "codex:codex")).toBe("Your ChatGPT plan, Signed out.");
    expect(textOf(renderer.root.findByProps({ testID: "providers-sign-in" }))).toBe(
      "To sign in, open Subscriptions in Clawtrate on your computer.",
    );
    // An agent's own takes no name; an added one does.
    expect(
      renderer.root.findAll((node) => node.props.testID === "provider-rename-claude:claude"),
    ).toEqual([]);
    expect(byRole(renderer, "button", "Otto")).toHaveLength(1);
    press(renderer, "provider-bot-pip");
    expect(closed).toHaveBeenCalled();
    expect(opened).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ send }),
      expect.objectContaining({ name: "task", botId: "pip", main: true }),
    );
  });

  it("#8714: a signed-out agent that signs in only in its own terminal says so on iPhone, with the engine's command to copy under Other ways, closed", () => {
    const signedOut = {
      ...extra,
      accounts: {
        ...accounts,
        accounts: [
          account("claude:claude", { plan: "max" }),
          account("opencode:opencode", { status: "missing" }),
        ],
        bindings: [],
      },
      engineAgents: [
        { agent: "opencode", state: "not-signed-in", signInCommand: "opencode auth login" },
        // Signed in: its command is not shown.
        { agent: "kiro", state: "ready", signInCommand: "kiro-cli login" },
      ] as EngineAgent[],
    };
    const { renderer } = settings(
      vi.fn(async () => undefined),
      connected,
      null,
      () => {},
      undefined,
      true,
      {},
      signedOut,
    );
    press(renderer, "providers-open");
    const block = () => textOf(renderer.root.findByProps({ testID: "providers-sign-in-opencode" }));
    expect(block()).toBe("OpenCode isn't signed in on Garden Mac.Other ways");
    press(renderer, "providers-other-ways-opencode");
    expect(block()).toBe(
      "OpenCode isn't signed in on Garden Mac.Other waysTo sign in to OpenCode, run this on Garden Mac.opencode auth loginCopy",
    );
    expect(byRole(renderer, "button", "Copy opencode auth login")).toHaveLength(1);
    expect(renderer.root.findAll((node) => node.props.testID === "providers-sign-in")).toEqual([]);
    expect(renderer.root.findAll((node) => node.props.testID === "providers-sign-in-kiro")).toEqual(
      [],
    );
  });

  it("#6986: a signed-out pi on iPhone's Subscriptions says to type /login in pi, over its command to copy", () => {
    const { renderer } = settings(
      vi.fn(async () => undefined),
      connected,
      null,
      () => {},
      undefined,
      true,
      {},
      {
        ...extra,
        accounts: {
          ...accounts,
          accounts: [account("pi:pi", { status: "missing" })],
          bindings: [],
        },
        engineAgents: [
          { agent: "pi", state: "not-signed-in", signInCommand: "pi" },
        ] as EngineAgent[],
      },
    );
    press(renderer, "providers-open");
    press(renderer, "providers-other-ways-pi");
    expect(textOf(renderer.root.findByProps({ testID: "providers-sign-in-pi" }))).toBe(
      "pi isn't signed in on Garden Mac.Other waysTo sign in to pi, run this on Garden Mac, type /login and choose a provider.piCopy",
    );
    expect(byRole(renderer, "button", "Copy pi")).toHaveLength(1);
  });

  it("#8657: Windows' long sign-in line wraps in full above Copy at the iPhone's largest text, and Copy takes it as one line", () => {
    const command = 'cmd /c "set NoDefaultCurrentDirectoryInExePath=1& opencode auth login"';
    onTestFinished(() => void (native.window.fontScale = 1));
    native.window.fontScale = 3.1;
    const { renderer } = settings(
      vi.fn(async () => undefined),
      connected,
      null,
      () => {},
      undefined,
      true,
      {},
      {
        ...extra,
        accounts: {
          ...accounts,
          accounts: [account("opencode:opencode", { status: "missing" })],
          bindings: [],
        },
        engineAgents: [
          { agent: "opencode", state: "not-signed-in", signInCommand: command },
        ] as EngineAgent[],
      },
    );
    press(renderer, "providers-open");
    press(renderer, "providers-other-ways-opencode");
    const drawn = renderer.root.find(
      (node) => typeof node.type === "string" && node.props.children === command,
    );
    for (const cut of ["numberOfLines", "ellipsizeMode", "maxFontSizeMultiplier"])
      expect(drawn.props[cut], cut).toBeUndefined();
    expect(drawn.parent!.parent!.props.style).toMatchObject({
      flexDirection: "column",
      alignItems: "stretch",
    });
    press(renderer, "providers-copy-opencode");
    expect(native.copy).toHaveBeenLastCalledWith(command, expect.anything());
  });

  describe("OpenCode's free models", () => {
    const FREE_LINE =
      "The companies behind these models may use your chats to improve them. Don't send anything private.";
    const offered = {
      ...extra,
      accounts: {
        ...accounts,
        accounts: [
          account("claude:claude", {}),
          account("opencode:opencode", { status: "unknown", freeModels: "offered" }),
        ],
        bindings: [],
      },
    };
    const opened = (connection = connected) => {
      const send = vi.fn(async (_command: BridgeCommand): Promise<unknown> => undefined);
      const { renderer } = settings(send, connection, null, () => {}, undefined, true, {}, offered);
      press(renderer, "providers-open");
      const free = (id: string) =>
        renderer.root.findAll((node) => node.props.testID === `provider-free-models-${id}`);
      return { renderer, send, free };
    };

    it("#5740: OpenCode's row in Providers says what its free models may do with chats above Use free models, and only that press chooses them", () => {
      const { renderer, send, free } = opened();
      // The line comes first, then the one button.
      expect(textOf(free("opencode:opencode")[0]!)).toBe(`${FREE_LINE}Use free models`);
      expect(free("claude:claude")).toEqual([]);
      expect(send.mock.calls.map(([command]) => command.type)).not.toContain("useFreeModels");
      press(renderer, "provider-free-models-opencode:opencode-use");
      expect(send).toHaveBeenLastCalledWith({ type: "useFreeModels" });
    });

    it("#5740: in Providers only the owner can choose OpenCode's free models; anyone else reads why", () => {
      const { renderer, free } = opened({ ...connected, cantRunComputer: true });
      expect(textOf(free("opencode:opencode")[0]!)).toBe("Not set up. Only the owner can do this.");
      expect(byRole(renderer, "button", "Use free models")).toEqual([]);
    });
  });

  it("#8262: Subscriptions tells a manager who can sign in to Kiro and offers no Sign in button", () => {
    const { renderer } = settings(
      vi.fn(async () => {}),
      { ...connected, cantRunComputer: true },
      null,
      () => {},
      undefined,
      true,
      {},
      {
        accounts: {
          ...accounts,
          accounts: [account("kiro:kiro", { status: "missing" })],
          bindings: [],
        },
        engineAgents: [
          {
            agent: "kiro",
            state: "not-signed-in",
            signsInBy: "code",
            signInCommand: "kiro-cli login",
          } as EngineAgent,
        ],
      },
    );
    press(renderer, "providers-open");
    expect(textOf(renderer.root.findByProps({ testID: "providers-sign-in-kiro" }))).toBe(
      "Only the owner can do this.",
    );
    expect(byRole(renderer, "button", FIRST_RUN_WORDS.signIn)).toEqual([]);
  });

  it("#5615: a signed-out agent the engine signs in by a code has Sign in in place of its command, which asks how, sends the account chosen and shows the code; an engine from before keeps the command", async () => {
    const kiro = {
      agent: "kiro",
      state: "not-signed-in",
      canInstall: false,
      canSignIn: false,
      signsInBy: "code",
      signInAccounts: ["google", "github", "builder-id"],
      signInCommand: "kiro-cli login",
    } as EngineAgent;
    const signedOut = (row: EngineAgent) => ({
      ...extra,
      accounts: {
        ...accounts,
        accounts: [account("kiro:kiro", { status: "missing" })],
        bindings: [],
      },
      engineAgents: [row],
    });
    const page = "https://device.example.invalid/kiro";
    const send = vi.fn(async (command: BridgeCommand): Promise<unknown> =>
      command.type === "signInAgent"
        ? {
            result: "started",
            id: "s-k",
            way: "device",
            url: page,
            code: "KIRO-2468",
            expiresAt: Date.now() + 600_000,
          }
        : undefined,
    );
    const sent = (type: BridgeCommand["type"]) =>
      send.mock.calls.map(([command]) => command).filter((command) => command.type === type);
    native.sheet.mockReset();
    native.openURL.mockClear();
    const { renderer } = settings(
      send,
      connected,
      null,
      () => {},
      undefined,
      true,
      {},
      signedOut(kiro),
    );
    press(renderer, "providers-open");
    const block = () => renderer.root.findByProps({ testID: "providers-sign-in-kiro" });
    expect(textOf(block())).toBe(`${DEVICE_START.kiro}${FIRST_RUN_WORDS.signIn}`);
    expect(renderer.root.findAll((node) => node.props.testID === "providers-copy-kiro")).toEqual(
      [],
    );
    expect(renderer.root.findAll((node) => node.props.testID === "providers-sign-in")).toEqual([]);

    press(renderer, "providers-sign-in-start-kiro");
    expect(native.sheet).toHaveBeenCalledOnce();
    const [asked, choose] = native.sheet.mock.calls[0]!;
    expect(asked).toMatchObject({
      title: "How do you sign in to Kiro?",
      options: ["Google", "GitHub", "AWS Builder ID", "Cancel"],
    });
    expect(sent("signInAgent")).toEqual([]);
    await act(async () => choose(asked.options.indexOf("Google")));
    expect(sent("signInAgent")).toEqual([
      { type: "signInAgent", agent: "kiro", away: true, account: "google" },
    ]);
    expect(textOf(block())).toBe(
      `${DEVICE_LINE.kiro}KIRO-2468${FIRST_RUN_WORDS.openThePage}${FIRST_RUN_WORDS.cancel}${FIRST_RUN_WORDS.waitingForEntry}`,
    );
    expect(textOf(renderer.root.findByProps({ testID: "providers-sign-in-code-kiro" }))).toBe(
      "KIRO-2468",
    );
    press(renderer, "providers-sign-in-open-kiro");
    expect(native.openURL).toHaveBeenCalledExactlyOnceWith(page);
    // Leaving the page leaves no sign-in waiting for a code that can't come.
    act(() => renderer.unmount());
    expect(sent("stopAgentSignIn")).toEqual([
      { type: "stopAgentSignIn", agent: "kiro", away: true },
    ]);

    const { signsInBy: _by, signInAccounts: _accounts, ...before } = kiro;
    const old = settings(
      vi.fn(async () => undefined),
      connected,
      null,
      () => {},
      undefined,
      true,
      {},
      signedOut(before),
    );
    press(old.renderer, "providers-open");
    expect(textOf(old.renderer.root.findByProps({ testID: "providers-sign-in-kiro" }))).toBe(
      "Kiro isn't signed in on Garden Mac.Other ways",
    );
    expect(
      old.renderer.root.findAll((node) => node.props.testID === "providers-sign-in-start-kiro"),
    ).toEqual([]);
  });

  it("#5929: switching sign-ins on iPhone stops the displaced one and leaving stops the second", async () => {
    const agents = ["kiro", "copilot"] as const;
    const starts = agents.map(() => Promise.withResolvers<unknown>());
    const send = vi.fn(async (command: BridgeCommand) => {
      if (command.type === "signInAgent") return starts[command.agent === "kiro" ? 0 : 1]!.promise;
    });
    const { renderer } = settings(
      send,
      { ...connected, clientId: "phone" },
      null,
      () => {},
      undefined,
      true,
      {},
      {
        accounts: {
          ...accounts,
          accounts: agents.map((agent) => account(`${agent}:${agent}`, { status: "missing" })),
          bindings: [],
        },
        engineAgents: agents.map(
          (agent) => ({ agent, signsInBy: "code", signInCommand: "login" }) as EngineAgent,
        ),
      },
    );
    press(renderer, "providers-open");
    for (const agent of agents) press(renderer, `providers-sign-in-start-${agent}`);
    await act(async () => native.alert.mock.lastCall![2][1]!.onPress!());
    const answer = {
      result: "started",
      way: "device",
      url: "https://example.invalid",
      expiresAt: Date.now() + 60_000,
    };
    await act(async () => starts[1]!.resolve({ ...answer, code: "SECOND" }));
    await act(async () => starts[0]!.resolve({ ...answer, code: "FIRST" }));
    expect(textOf(renderer.root.findByProps({ testID: "providers-sign-in-code-copilot" }))).toBe(
      "SECOND",
    );
    act(() => renderer.unmount());
    const calls = send.mock.calls
      .map(([command]) => command)
      .filter((command) => command.type === "signInAgent" || command.type === "stopAgentSignIn");
    expect(calls.map((command) => command.type)).toEqual([
      "signInAgent",
      "stopAgentSignIn",
      "signInAgent",
      "stopAgentSignIn",
    ]);
    for (const index of [0, 2]) {
      expect(calls[index]!.ref).toEqual(expect.any(String));
      expect(calls[index + 1]).toEqual({ ...calls[index], type: "stopAgentSignIn" });
    }
  });

  it("#5615: on iPhone, Cancel beside Kiro's code in Subscriptions stops its sign-in, and Sign in comes back once the engine has stopped it", async () => {
    const stopped = Promise.withResolvers<undefined>();
    const send = vi.fn(async (command: BridgeCommand): Promise<unknown> =>
      command.type === "signInAgent"
        ? {
            result: "started",
            id: "s-k",
            way: "device",
            url: "https://device.example.invalid/kiro",
            code: "KIRO-2468",
            expiresAt: Date.now() + 600_000,
          }
        : command.type === "stopAgentSignIn"
          ? stopped.promise
          : undefined,
    );
    const sent = (type: BridgeCommand["type"]) =>
      send.mock.calls.map(([command]) => command).filter((command) => command.type === type);
    native.sheet.mockReset();
    const { renderer } = settings(
      send,
      connected,
      null,
      () => {},
      undefined,
      true,
      {},
      {
        ...extra,
        accounts: {
          ...accounts,
          accounts: [account("kiro:kiro", { status: "missing" })],
          bindings: [],
        },
        engineAgents: [
          {
            agent: "kiro",
            state: "not-signed-in",
            canInstall: false,
            canSignIn: false,
            signsInBy: "code",
            signInAccounts: ["google", "github", "builder-id"],
            signInCommand: "kiro-cli login",
          },
        ] as EngineAgent[],
      },
    );
    press(renderer, "providers-open");
    const signInButton = () =>
      renderer.root.find(
        (node) =>
          typeof node.type === "string" && node.props.testID === "providers-sign-in-start-kiro",
      );
    const code = () =>
      renderer.root.findAll((node) => node.props.testID === "providers-sign-in-code-kiro");
    press(renderer, "providers-sign-in-start-kiro");
    const [asked, choose] = native.sheet.mock.calls[0]!;
    await act(async () => choose(asked.options.indexOf("GitHub")));
    expect(code()).not.toEqual([]);
    expect(byRole(renderer, "button", FIRST_RUN_WORDS.cancel)).toHaveLength(1);

    press(renderer, "providers-sign-in-cancel-kiro");
    expect(sent("stopAgentSignIn")).toEqual([
      { type: "stopAgentSignIn", agent: "kiro", away: true },
    ]);
    expect(code()).toEqual([]);
    // Another starts only once that one is stopped.
    expect(signInButton().props.accessibilityState).toMatchObject({ disabled: true, busy: true });
    await act(async () => stopped.resolve(undefined));
    expect(textOf(renderer.root.findByProps({ testID: "providers-sign-in-kiro" }))).toBe(
      `${DEVICE_START.kiro}${FIRST_RUN_WORDS.signIn}`,
    );
    expect(signInButton().props.accessibilityState).toMatchObject({ disabled: false, busy: false });

    press(renderer, "providers-sign-in-start-kiro");
    expect(native.sheet).toHaveBeenCalledTimes(2);
    // Stopped already: leaving stops nothing more.
    act(() => renderer.unmount());
    expect(sent("stopAgentSignIn")).toHaveLength(1);
  });

  it("#4924: at the largest text size, a Providers sign-in command sits whole above a Copy as wide as it", () => {
    const signedOut = {
      ...extra,
      accounts: {
        ...accounts,
        accounts: [account("opencode:opencode", { status: "missing" })],
        bindings: [],
      },
      engineAgents: [
        { agent: "opencode", state: "not-signed-in", signInCommand: "opencode auth login" },
      ] as EngineAgent[],
    };
    const flat = (style: unknown): Record<string, unknown> =>
      Object.assign({}, ...[style].flat(9).filter(Boolean));
    onTestFinished(() => void (native.window.fontScale = 1));
    const drawn = (fontScale: number) => {
      native.window.fontScale = fontScale;
      const { renderer } = settings(
        vi.fn(async () => undefined),
        connected,
        null,
        () => {},
        undefined,
        true,
        {},
        signedOut,
      );
      press(renderer, "providers-open");
      press(renderer, "providers-other-ways-opencode");
      const command = renderer.root.find(
        (node) => (node.type as unknown) === "Text" && textOf(node) === "opencode auth login",
      );
      const copy = renderer.root.find(
        (node) =>
          (node.type as unknown) === "Pressable" && node.props.testID === "providers-copy-opencode",
      );
      const box = command.parent!.parent!;
      expect(box.findAll((node) => node === command || node === copy)).toEqual([command, copy]);
      expect(command.props.selectable).toBe(true);
      return {
        box: flat(box.props.style),
        command: flat(command.props.style),
        copy: flat(copy.props.style({ pressed: false })),
      };
    };
    const large = drawn(3.12);
    expect(large.box).toMatchObject({ flexDirection: "column", alignItems: "stretch" });
    expect(large.command.flex).toBeUndefined();
    expect(large.copy.alignSelf).toBe("stretch");
    const usual = drawn(1);
    expect(usual.box).toMatchObject({ flexDirection: "row", alignItems: "center" });
    expect(usual.command.flex).toBe(1);
    expect(usual.copy.alignSelf).toBe("flex-start");
  });

  it("#3064: a signed-out named subscription keeps the computer referral, since the command signs in another folder", () => {
    const named = {
      ...extra,
      accounts: {
        ...accounts,
        accounts: [
          account("claude:claude", {}),
          account("claude:work", { label: "Work", ownSignIn: "not-signed-in" }),
        ],
        bindings: [],
      },
      engineAgents: [
        { agent: "claude", state: "ready", signInCommand: "claude auth login" },
      ] as EngineAgent[],
    };
    const { renderer } = settings(
      vi.fn(async () => undefined),
      connected,
      null,
      () => {},
      undefined,
      true,
      {},
      named,
    );
    press(renderer, "providers-open");
    expect(textOf(renderer.root.findByProps({ testID: "providers-sign-in" }))).toBe(
      SIGN_IN_ON_COMPUTER,
    );
    expect(
      renderer.root.findAll((node) => node.props.testID === "providers-sign-in-claude"),
    ).toEqual([]);
  });

  const signedOutHere = {
    ...extra,
    accounts: {
      ...accounts,
      accounts: [
        account("claude:claude", {}),
        account("claude:work", { label: "Work", ownSignIn: "not-signed-in" }),
        account("codex:codex", { status: "missing" }),
      ],
      bindings: [],
    },
    engineAgents: [
      { agent: "claude", state: "ready", canSignIn: true, signInCommand: "claude auth login" },
      { agent: "codex", state: "not-signed-in", canSignIn: true, signInCommand: "codex login" },
    ] as EngineAgent[],
  };
  const host = (renderer: ReactTestRenderer, id: string) =>
    renderer.root.find((node) => typeof node.type === "string" && node.props.testID === id);
  const drawnIds = (renderer: ReactTestRenderer) =>
    renderer.root
      .findAll((node) => typeof node.type === "string" && !!node.props.testID && !hidden(node))
      .map((node) => node.props.testID as string);

  it("#8489: a signed-out subscription signs in on its own card from the phone, by paste or by code, and no other is signed in", async () => {
    native.openURL.mockClear();
    const page = "https://sign-in.example.invalid/start";
    const send = vi.fn(async (command: BridgeCommand): Promise<unknown> =>
      command.type === "signInAgent"
        ? {
            result: "started",
            id: "s-1",
            url: page,
            expiresAt: Date.now() + 600_000,
            ...(command.agent === "codex"
              ? { way: "device", code: "CODE-1357" }
              : { way: "paste" }),
          }
        : undefined,
    );
    const { renderer } = settings(
      send,
      connected,
      null,
      () => {},
      undefined,
      true,
      {},
      signedOutHere,
    );
    press(renderer, "providers-open");
    expect(drawnIds(renderer)).not.toContain("providers-sign-in");
    expect(drawnIds(renderer)).not.toContain("providers-sign-in-claude");
    expect(
      nameOf(host(renderer, "providers-sign-in-start-claude:work")).replaceAll("\u00a0", " "),
    ).toBe("Sign in, Your Claude plan · Work on Garden Mac");
    const field = () =>
      renderer.root.find(
        (node) => (node.type as unknown) === "TextInput" && node.props.testID === "setup-paste",
      );
    press(renderer, "providers-sign-in-start-claude:work");
    await act(async () => {});
    expect(native.openURL).toHaveBeenCalledExactlyOnceWith(page);
    act(() => field().props.onChangeText(" pasted "));
    press(renderer, "setup-send");
    await act(async () => {});
    const sent = send.mock.calls.map(([command]) => command);
    expect(sent).toContainEqual({
      type: "signInAgent",
      agent: "claude",
      profileId: "claude:work",
      away: true,
    });
    expect(sent).toContainEqual({
      type: "sendAgentSignInCode",
      agent: "claude",
      profileId: "claude:work",
      code: "pasted",
    });
    press(renderer, "providers-sign-in-start-codex");
    await act(async () => native.alert.mock.lastCall![2][1]!.onPress!());
    expect(textOf(renderer.root.findByProps({ testID: "providers-sign-in-code-codex" }))).toBe(
      "CODE-1357",
    );
    // Codex has no Cancel beside its code on the Mac either.
    expect(drawnIds(renderer)).not.toContain("providers-sign-in-cancel-codex");
    act(() => renderer.unmount());
  });

  it("#8745: starting another sign-in asks before the page or code shown is dropped, and Keep signing in keeps it", async () => {
    const started = (agent: string) => ({
      ...{ result: "started", id: agent, url: "https://sign-in.example.invalid/start" },
      ...{ expiresAt: Date.now() + 600_000, way: "device", code: `CODE-${agent}` },
    });
    const send = vi.fn(async (command: BridgeCommand): Promise<unknown> =>
      command.type === "signInAgent" ? started(command.agent) : undefined,
    );
    const { renderer } = settings(
      send,
      connected,
      null,
      () => {},
      undefined,
      true,
      {},
      signedOutHere,
    );
    press(renderer, "providers-open");
    native.alert.mockClear();
    press(renderer, "providers-sign-in-start-codex");
    await act(async () => {});
    expect(native.alert).not.toHaveBeenCalled();
    const code = "providers-sign-in-code-codex";
    expect(drawnIds(renderer)).toContain(code);
    send.mockClear();

    press(renderer, "providers-sign-in-start-claude:work");
    await act(async () => {});
    const [title, line, choices] = native.alert.mock.lastCall!;
    expect([title, line, choices.map(({ text }) => text)]).toEqual([
      "Stop signing in to Codex?",
      "Its code stops working, and the other sign-in starts.",
      ["Keep signing in", "Stop and start the other"],
    ]);
    expect(choices[0]!.onPress).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(drawnIds(renderer)).toContain(code);

    await act(async () => choices[1]!.onPress!());
    expect(send.mock.calls.map(([command]) => command)).toEqual([
      expect.objectContaining({ type: "stopAgentSignIn", agent: "codex" }),
      expect.objectContaining({ type: "signInAgent", agent: "claude" }),
    ]);
    expect(drawnIds(renderer)).not.toContain(code);
    act(() => renderer.unmount());
  });

  it("#8745: starting another sign-in asks while the first one's page is still on its way, and not once it was cancelled", async () => {
    const page = Promise.withResolvers<unknown>();
    const stopped = Promise.withResolvers<void>();
    const send = vi.fn((command: BridgeCommand): Promise<unknown> => {
      if (command.type === "signInAgent" && command.agent === "codex") return page.promise;
      if (command.type === "stopAgentSignIn") return stopped.promise;
      return new Promise(() => {});
    });
    const { renderer } = settings(
      send,
      connected,
      null,
      () => {},
      undefined,
      true,
      {},
      {
        ...signedOutHere,
        engineAgents: signedOutHere.engineAgents.map((row) =>
          row.agent === "codex" ? { ...row, signsInBy: "device" } : row,
        ) as EngineAgent[],
      },
    );
    press(renderer, "providers-open");
    native.alert.mockClear();
    press(renderer, "providers-sign-in-start-codex");
    press(renderer, "providers-sign-in-start-claude:work");
    expect(native.alert).toHaveBeenCalledOnce();
    expect(send.mock.calls.map(([command]) => command.type)).not.toContain("stopAgentSignIn");
    await act(async () =>
      page.resolve({
        ...{ result: "started", id: "s-1", url: "https://sign-in.example.invalid/start" },
        ...{ expiresAt: Date.now() + 600_000, way: "device", code: "CODE-1357" },
      }),
    );
    expect(drawnIds(renderer)).toContain("providers-sign-in-code-codex");

    native.alert.mockClear();
    press(renderer, "providers-sign-in-cancel-codex");
    press(renderer, "providers-sign-in-start-claude:work");
    expect(native.alert).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it("#8489: only who may sign an agent in there is offered it, and a program that is gone keeps the computer's line", () => {
    const open = (connection: ConnectionState, engineAgents = signedOutHere.engineAgents) => {
      const { renderer } = settings(
        async () => {},
        connection,
        null,
        () => {},
        undefined,
        true,
        {},
        {
          ...signedOutHere,
          engineAgents,
        },
      );
      press(renderer, "providers-open");
      const ids = drawnIds(renderer);
      const text = textOf(renderer.root);
      act(() => renderer.unmount());
      return { ids, text };
    };
    const member = open({ ...connected, cantRunComputer: true });
    expect(member.ids).not.toContain("providers-sign-in-start-codex");
    expect(member.text).toContain("Only the owner can do this.");
    const gone = open(
      connected,
      signedOutHere.engineAgents.map((row) =>
        row.agent === "codex" ? { ...row, state: "not-found" } : row,
      ),
    );
    expect(gone.ids).not.toContain("providers-sign-in-start-codex");
    expect(gone.text).toContain(SIGN_IN_ON_COMPUTER);
  });

  it("#8274: Done sends the last subscription name typed before redraw and keeps it on refusal", async () => {
    const { renderer, send } = open(
      vi.fn(async (command: BridgeCommand) => {
        if (command.type === "setAccountLabel") throw new Error("That name is taken.");
      }),
    );
    press(renderer, "providers-open");
    press(renderer, "provider-rename-claude:work");
    const field = () => renderer.root.findByProps({ testID: "provider-rename-field" }).props;
    act(() => field().onChangeText("Studio"));
    const draft = "Studio work ";
    await act(async () => {
      field().onChangeText(draft);
      field().onSubmitEditing({ nativeEvent: { text: draft } });
    });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ type: "setAccountLabel", label: "Studio work" }),
    );
    expect(field().value).toBe(draft);
  });

  it("F-476: renames an added subscription over the name it showed, and keeps a refusal's words", async () => {
    let refuse = true;
    const send = vi.fn(async (command: BridgeCommand): Promise<unknown> => {
      if (command.type === "setAccountLabel" && refuse) throw new Error("That name is taken.");
      return undefined;
    });
    const { renderer } = open(send);
    press(renderer, "providers-open");
    press(renderer, "provider-rename-claude:work");
    const field = () => renderer.root.findByProps({ testID: "provider-rename-field" });
    expect(field().props.value).toBe("Work");
    act(() => field().props.onChangeText("  "));
    expect(textOf(renderer.root.findByProps({ testID: "provider-rename-error" }))).toBe(
      "Give it a name.",
    );
    expect(renderer.root.findByProps({ testID: "provider-rename-done" }).props.disabled).toBe(true);
    act(() => field().props.onChangeText("Studio"));
    // A ScrollView above the sheet that doesn't keep taps takes the first one to put the keyboard
    // away, so Done would need two.
    for (let at = field().parent; at; at = at.parent)
      if ((at.type as string) === "ScrollView")
        expect(at.props.keyboardShouldPersistTaps, at.props.testID).toBe("handled");
    const done = () =>
      act(async () =>
        renderer.root.findByProps({ testID: "provider-rename-done" }).props.onPress({}),
      );
    await done();
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "setAccountLabel",
        profileId: "claude:work",
        label: "Studio",
        was: "Work",
      }),
    );
    expect(textOf(renderer.root.findByProps({ testID: "provider-rename-error" }))).toBe(
      "That name is taken.",
    );
    refuse = false;
    await done();
    expect(renderer.root.findAll((node) => node.props.testID === "provider-rename-field")).toEqual(
      [],
    );
  });

  it("#3617: names an added subscription only for a person who runs the engine's computer, and lists it for everyone", () => {
    const renames = (renderer: ReactTestRenderer) =>
      renderer.root.findAll(
        (node) =>
          typeof node.type === "string" && node.props.testID === "provider-rename-claude:work",
      );
    for (const [kept, rows] of [
      [{ cantRunComputer: true }, 0],
      [{ onlyReads: true }, 0],
      [{}, 1],
    ] as const) {
      const { renderer } = settings(
        vi.fn(async () => undefined),
        { ...connected, ...kept },
        null,
        () => {},
        undefined,
        true,
        {},
        extra,
      );
      press(renderer, "providers-open");
      expect(line(renderer, "claude:work")).toBe(
        "Your Claude plan\u00a0·\u00a0Work, Claude Code · 1 bot, Signed in",
      );
      expect(renames(renderer)).toHaveLength(rows);
      act(() => renderer.unmount());
    }
  });

  it("F-678: on the folded Duo, renaming a subscription puts Cancel and Done on the top row's edges and the title, whole, on its own row under them", () => {
    const shape: WindowShape = {
      width: 466,
      height: 678,
      hasHinge: true,
      sizeClass: "compact",
      verticalBarEdge: "right",
      nativeBar: true,
      safeArea: { left: 8, right: 84, top: 0, bottom: 8 },
      regions: [],
    };
    const runtime = {
      client: { store: { get: () => ({ ...initialState, ...extra }) } },
    } as Partial<Runtime>;
    const { renderer } = settings(
      vi.fn(async () => undefined),
      connected,
      shape,
      () => {},
      undefined,
      true,
      runtime,
      extra,
    );
    press(renderer, "providers-open");
    press(renderer, "provider-rename-claude:work");
    const host = (id: string) =>
      renderer.root.find((node) => typeof node.type === "string" && node.props.testID === id);
    const above = (node: ReactTestInstance, test: (at: ReactTestInstance) => boolean) => {
      let at = node.parent;
      while (at && !test(at)) at = at.parent;
      return at!;
    };
    const sheet = above(host("provider-rename-field"), (at) => String(at.type) === "SafeAreaView");
    const [title] = sheet.findAll(
      (node) => String(node.type) === "Text" && node.props.accessibilityRole === "header",
    );
    const row = above(host("provider-rename-done"), (at) =>
      [at.props.style].flat().some((each) => each?.flexDirection === "row"),
    );
    expect(row.findAll((node) => node === host("provider-rename-cancel"))).toHaveLength(1);
    expect(row.findAll((node) => node === title)).toEqual([]);
    expect(textOf(title!)).toBe(textOf(host("provider-rename-title")));
    expect(title!.props.numberOfLines).toBeUndefined();
  });

  it("F-476: while a rename waits, Done says Saving… and takes no tap, nothing else changes, and an answer with no reason says the name isn't confirmed", async () => {
    let fail!: (error: Error) => void;
    const send = vi.fn(async (command: BridgeCommand): Promise<unknown> =>
      command.type === "setAccountLabel"
        ? new Promise((_, reject) => {
            fail = reject;
          })
        : undefined,
    );
    const { renderer } = open(send);
    press(renderer, "providers-open");
    press(renderer, "provider-rename-claude:work");
    const host = (id: string) =>
      renderer.root.find((node) => typeof node.type === "string" && node.props.testID === id);
    act(() => host("provider-rename-field").props.onChangeText("Studio"));
    expect(textOf(host("provider-rename-done"))).toBe("Done");
    await act(async () => host("provider-rename-done").props.onPress({}));
    expect(textOf(host("provider-rename-done"))).toBe("Saving…");
    expect(host("provider-rename-done").props.accessibilityState).toEqual({
      disabled: true,
      busy: true,
    });
    expect(host("provider-rename-cancel").props.disabled).toBe(true);
    expect(host("provider-rename-field").props.editable).toBe(false);
    await act(async () => host("provider-rename-done").props.onPress({}));
    expect(send.mock.calls.filter(([command]) => command.type === "setAccountLabel")).toHaveLength(
      1,
    );
    await act(async () => fail(new Error("")));
    expect(textOf(host("provider-rename-error"))).toBe(UNCONFIRMED);
    expect(textOf(host("provider-rename-done"))).toBe("Done");
    expect(host("provider-rename-done").props.accessibilityState).toEqual({
      disabled: false,
      busy: false,
    });
    expect(host("provider-rename-field").props.value).toBe("Studio");
  });
});

describe("F-206: Notifications in iPhone Settings", () => {
  const connected = {
    ...initialState.connection,
    status: "connected" as const,
    pushKinds: true,
    pushOffUntil: true,
  };
  /** Settings on an engine, with what iOS last said about notifications. */
  function open(
    said: Permission | null,
    showWords?: Push["showWords"],
    connection = connected,
    offKinds: PushKind[] = [],
  ) {
    const permission = createStore<Permission | null>(said);
    const ask = vi.fn();
    const choices = createStore<PushChoices>({ offKinds, off: [], quiet: QUIET_HOURS_DEFAULT });
    const setKind = vi.fn((kind: PushKind, on: boolean) =>
      choices.set({
        ...choices.get(),
        offKinds: on ? choices.get().offKinds.filter((each) => each !== kind) : [kind],
      }),
    );
    const setQuiet = vi.fn((quiet: PushChoices["quiet"]) =>
      choices.set({ ...choices.get(), quiet }),
    );
    const device = createStore<boolean | number>(true);
    const push = {
      device,
      setDevice: device.set,
      permission,
      ask,
      choices,
      setKind,
      setQuiet,
      showWords: showWords ?? null,
    } as unknown as Push;
    const { renderer } = settings(vi.fn(), connection, null, () => {}, undefined, true, { push });
    return { renderer, permission, ask, setKind, setQuiet };
  }
  const texts = (renderer: ReactTestRenderer) =>
    renderer.root
      .findAll((node) => (node.type as string) === "Text" && !hidden(node))
      .map((node) => textOf(node));

  it("not asked yet: a row that shows the system's dialog when pressed", () => {
    const { renderer, ask } = open("undetermined");
    expect(byRole(renderer, "button", "Turn on notifications")).toHaveLength(1);
    press(renderer, "notifications");
    expect(ask).toHaveBeenCalledOnce();
    expect(texts(renderer)).not.toContain("Notifications are off");
    act(() => renderer.unmount());
  });

  const ids = (renderer: ReactTestRenderer) =>
    renderer.root
      .findAll((node) => typeof node.type === "string" && !!node.props.testID && !hidden(node))
      .map((node) => node.props.testID as string);
  const host = (renderer: ReactTestRenderer, id: string) =>
    renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);

  it("#7632: one older computer rules out a phone pause and a disconnected one is named until it takes the pause", () => {
    const device = createStore<boolean | number>(true);
    const push = {
      device,
      waiting: createStore(false),
      setDevice: device.set,
      permission: createStore<Permission | null>("granted"),
      choices: createStore<PushChoices>({ offKinds: [], off: [], quiet: QUIET_HOURS_DEFAULT }),
      showWords: null,
    } as unknown as Push;
    const { renderer, machines, one, two, second } = pairedSettings(true, undefined, { push });
    const waiting = createStore(false);
    const other = { ...two, push: { ...push, waiting } };
    waiting.subscribe(() => machines.set([one, other]));
    const change = (connection: Partial<ConnectionState>) =>
      act(() => {
        second.update((state) => ({
          ...state,
          connection: { ...state.connection, ...connection },
        }));
        machines.set([one, other]);
      });
    change({ status: "disconnected" });
    press(renderer, "notifications");
    expect(ids(renderer)).toContain("device-notifications-pause");
    change({ status: "connected", pushOffUntil: false });
    const line = () => textOf(host(renderer, "device-notifications-line")[0]!);
    expect(ids(renderer)).not.toContain("device-notifications-pause");
    expect(line()).toBe("Update Clawtrate on Garden Mac 2 to pause alerts.");
    change({ status: "disconnected" });
    expect(ids(renderer)).not.toContain("device-notifications-pause");
    change({ pushOffUntil: true });
    act(() => waiting.set(true));
    press(renderer, "device-notifications-hour");
    expect(line()).toContain("Off until ");
    expect(line()).toContain("Garden Mac 2 will pause alerts when it reconnects.");
    change({ status: "connected", pushOffUntil: true });
    expect(line()).toContain("Garden Mac 2");
    act(() => waiting.set(false));
    expect(line()).not.toContain("Garden Mac 2");
    expect(line()).toContain("Off until ");
    act(() => renderer.unmount());
  });

  it("#8489: Update beside the alerts updates the older computer named there, and says how it ended after that line is gone", async () => {
    const push = {
      device: createStore<boolean | number>(true),
      waiting: createStore(false),
      permission: createStore<Permission | null>("granted"),
      choices: createStore<PushChoices>({ offKinds: [], off: [], quiet: QUIET_HOURS_DEFAULT }),
      showWords: null,
    } as unknown as Push;
    const { renderer, machines, one, two, second } = pairedSettings(true, undefined, { push });
    const change = (next: Partial<ClawtrateState>, connection: Partial<ConnectionState> = {}) =>
      act(() => {
        second.update((state) => ({
          ...state,
          ...next,
          connection: { ...state.connection, ...connection },
        }));
        machines.set([one, two]);
      });
    change({}, { pushOffUntil: false });
    press(renderer, "notifications");
    const button = () => host(renderer, "alerts-update-2")[0]!;
    expect(textOf(button()) || button().props.label).toBe("Update");
    vi.mocked(one.send).mockClear();
    press(renderer, "alerts-update-2");
    expect(two.send).toHaveBeenCalledExactlyOnceWith({ type: "checkEngineUpdate" });
    expect(one.send).not.toHaveBeenCalled();
    change({ engineUpdate: { phase: "available", current: "1.2.0", newest: "2.0.0" } as never });
    press(renderer, "engine-update-start");
    expect(two.send).toHaveBeenLastCalledWith({ type: "updateEngine" });
    change({ engineUpdate: { phase: "restarting" } as never }, { status: "disconnected" });
    expect(host(renderer, "alerts-update-2")).toEqual([]);
    expect(textOf(host(renderer, "engine-update-title")[0]!)).toBe(
      "Garden Mac 2 is restarting Clawtrate…",
    );
    change(
      { engineUpdate: { phase: "updated", to: "2.0.0" } as never },
      { status: "connected", pushOffUntil: true },
    );
    expect(textOf(host(renderer, "engine-update-title")[0]!)).toBe(
      "Clawtrate on Garden Mac 2 updated to 2.0.0.",
    );
    press(renderer, "engine-update-close");
    expect(two.send).toHaveBeenLastCalledWith({ type: "dismissEngineUpdate" });
    expect(host(renderer, "engine-update-sheet")).toEqual([]);
    expect(ids(renderer)).toContain("device-notifications-pause");
    change({}, { pushOffUntil: false, canManage: false });
    expect(host(renderer, "alerts-update-2")).toEqual([]);
    act(() => renderer.unmount());
  });

  it("#4280: alerts and their update say which of a Mac's two engines they mean", () => {
    const where = "Garden Mac (while Clawtrate is open)";
    const device = createStore<boolean | number>(true);
    const push = {
      device,
      setDevice: device.set,
      waiting: createStore(false),
      permission: createStore<Permission | null>("granted"),
      choices: createStore<PushChoices>({ offKinds: [], off: [], quiet: QUIET_HOURS_DEFAULT }),
      showWords: null,
    } as unknown as Push;
    const { renderer, machines, one, two, second } = pairedSettings(true, undefined, {
      push,
      withApp: true,
    });
    const other = { ...two, push: { ...push, waiting: createStore(true) } };
    const change = (connection: Partial<ConnectionState>, next: Partial<ClawtrateState> = {}) =>
      act(() => {
        second.update((state) => ({
          ...state,
          ...next,
          connection: { ...state.connection, ...connection },
        }));
        machines.set([one, other]);
      });
    change({ pushOffUntil: false });
    press(renderer, "notifications");
    const line = () => textOf(host(renderer, "device-notifications-line")[0]!);
    expect(line()).toBe(`Update Clawtrate on ${where} to pause alerts.`);
    const button = host(renderer, "alerts-update-2")[0]!;
    expect(modifierOf(button.props, "accessibilityLabel")).toBe(`Update Clawtrate on ${where}`);
    press(renderer, "alerts-update-2");
    change(
      {},
      { engineUpdate: { phase: "available", current: "1.2.0", newest: "2.0.0" } as never },
    );
    expect(textOf(host(renderer, "engine-update-heading")[0]!)).toBe(
      `Update Clawtrate on ${where}`,
    );
    press(renderer, "engine-update-close");
    change({ pushOffUntil: true, status: "disconnected" });
    press(renderer, "device-notifications-hour");
    expect(line()).toContain(`${where} will pause alerts when it reconnects.`);
    act(() => renderer.unmount());
  });

  it("#6407: Update beside the alerts of an engine that the Clawtrate app on a Mac runs says that the app updates it, and asks for no check", () => {
    const push = {
      device: createStore<boolean | number>(true),
      waiting: createStore(false),
      permission: createStore<Permission | null>("granted"),
      choices: createStore<PushChoices>({ offKinds: [], off: [], quiet: QUIET_HOURS_DEFAULT }),
      showWords: null,
    } as unknown as Push;
    const { renderer, machines, one, two, second } = pairedSettings(true, undefined, {
      push,
      withApp: true,
    });
    act(() => {
      second.update((state) => ({
        ...state,
        connection: { ...state.connection, pushOffUntil: false },
      }));
      machines.set([one, two]);
    });
    press(renderer, "notifications");
    press(renderer, "alerts-update-2");
    const said = ["heading", "title", "line"].map((part) =>
      textOf(host(renderer, `engine-update-${part}`)[0]!),
    );
    expect(said).toEqual([
      "Software update",
      "The Clawtrate app on Garden Mac updates it.",
      "Update the app there.",
    ]);
    expect(two.send).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it("#7632: a morning choice opened between minutes changes day at 4 AM and keeps the day it names", () => {
    vi.useFakeTimers({ now: new Date(2026, 0, 1, 3, 59, 43) });
    onTestFinished(() => void vi.useRealTimers());
    const { renderer } = open("granted");
    press(renderer, "notifications");
    const morning = () => host(renderer, "device-notifications-morning")[0]!;
    const before = morning().props.onPress;
    expect(textOf(morning())).toContain("Until this morning");
    act(() => void vi.advanceTimersByTime(17_000));
    expect(textOf(morning())).toContain("Until tomorrow morning");
    const line = () => textOf(host(renderer, "device-notifications-line")[0]!);
    act(() => before());
    expect(line()).toMatch(/^Off until (?!tomorrow)/);
    press(renderer, "device-notifications-morning");
    expect(line()).toMatch(/^Off until tomorrow/);
    act(() => renderer.unmount());
  });

  it("#7632: Settings offers only the switch on an older engine and updates an open row at expiry", () => {
    const older = open("granted", undefined, { ...connected, pushOffUntil: false }).renderer;
    press(older, "notifications");
    expect(ids(older)).toContain("device-notifications");
    expect(ids(older)).not.toContain("device-notifications-pause");
    act(() => older.unmount());

    vi.useFakeTimers({ now: new Date(2026, 0, 1, 23, 30) });
    onTestFinished(() => void vi.useRealTimers());
    const { renderer } = open("granted");
    press(renderer, "notifications");
    const row = "device-notifications";
    const toggle = () => host(renderer, row)[0]!.props.isOn;
    const line = () => textOf(host(renderer, row + "-line")[0]!);
    press(renderer, row + "-hour");
    expect(toggle()).toBe(false);
    expect(line()).toMatch(/^Off until tomorrow, /);
    act(() => void vi.advanceTimersByTime(1_800_000));
    expect(line()).not.toContain("tomorrow");
    act(() => void vi.advanceTimersByTime(1_800_000));
    expect(toggle()).toBe(true);
    expect(ids(renderer)).not.toContain(row + "-on");
    press(renderer, row + "-morning");
    expect(line()).toMatch(/^Off until /);
    press(renderer, row + "-until");
    const at = new Date();
    at.setHours(14, 25);
    act(() => host(renderer, row + "-time")[0]!.props.onDateChange(at));
    expect(line()).toContain("25");
    press(renderer, row + "-on");
    expect(toggle()).toBe(true);
    expect(ids(renderer)).not.toContain(row + "-time");
    act(() => renderer.unmount());
  });

  it("allowed: says they are on after Appearance, in a row that opens their page", () => {
    const { renderer } = open("granted");
    expect(nameOf(host(renderer, "notifications")[0]!)).toBe("Notifications, On");
    expect(byRole(renderer, "button", "Open iPhone Settings")).toEqual([]);
    expect(ids(renderer).indexOf("notifications")).toBeGreaterThan(
      ids(renderer).indexOf("recent-on-home"),
    );
    expect(host(renderer, "notifications-settings")).toEqual([]);
    press(renderer, "notifications");
    expect(host(renderer, "notifications-settings")).toHaveLength(1);
    act(() => renderer.unmount());
  });

  it("#113: search edits a notification kind directly and respects the engine's access", async () => {
    const { renderer, setKind } = open("granted");
    searchSettings(renderer, "approvals");
    expect(ids(renderer)).not.toContain("notifications-failed");
    await flip(renderer, "Approval required", false);
    expect(setKind).toHaveBeenCalledExactlyOnceWith("approval", false);
    press(renderer, "settings-search-clear");
    press(renderer, "notifications");
    expect(switchState(theSwitch(renderer, "Approval required")).value).toBe(false);
    act(() => renderer.unmount());
    const older = open("granted", undefined, { ...connected, pushKinds: false });
    searchSettings(older.renderer, "approval");
    expect(switchState(theSwitch(older.renderer, "Approval required")).disabled).toBe(true);
    act(() => older.renderer.unmount());
  });

  it("#113: search finds Quiet hours by its name or Until, and turns it on in place with From and Until", async () => {
    const { renderer, setQuiet } = open("granted");
    for (const query of ["quiet", "Quiet hours", "until"]) {
      searchSettings(renderer, query);
      expect(host(renderer, "quiet-hours"), query).toHaveLength(1);
    }
    searchSettings(renderer, "quiet hours");
    expect(host(renderer, "notifications-approval")).toEqual([]);
    await flip(renderer, "Quiet hours", true);
    expect(setQuiet).toHaveBeenLastCalledWith({ ...QUIET_HOURS_DEFAULT, on: true });
    expect(
      ["from", "to"].map((which) => host(renderer, `quiet-hours-${which}`)[0]!.props.title),
    ).toEqual(["From", "Until"]);
    act(() => renderer.unmount());
  });

  it("#113: a search for another setting shows no Quiet hours, and before iOS allows notifications a search for it offers Turn on notifications", () => {
    const { renderer } = open("granted");
    searchSettings(renderer, "approvals");
    expect(host(renderer, "notifications-approval")).toHaveLength(1);
    expect(host(renderer, "quiet-hours")).toEqual([]);
    act(() => renderer.unmount());

    const asking = open("undetermined").renderer;
    searchSettings(asking, "quiet hours");
    expect(byRole(asking, "button", "Turn on notifications")).toHaveLength(1);
    expect(host(asking, "quiet-hours")).toEqual([]);
    act(() => asking.unmount());
  });

  it("F-789: their page has a switch for each kind, all on, in the engine's order, and a switch sends the change", () => {
    const { renderer, setKind } = open("granted");
    press(renderer, "notifications");
    const kinds = ["finished", "question", "approval", "failed", "routine"];
    const switches = kinds.map((kind) => host(renderer, `notifications-${kind}`)[0]!);
    expect(switches.map(nameOf)).toEqual([
      "Task completed",
      "Bot asks a question",
      "Approval required",
      "Task failed",
      "Scheduled routines",
    ]);
    expect(switches.map((each) => each.props.isOn)).toEqual([true, true, true, true, true]);
    expect(texts(renderer)).toContain("When a routine's run ends with a reply.");
    expect(host(renderer, "notifications-words")).toEqual([]);
    act(() => switches[0]!.props.onIsOnChange(false));
    expect(setKind).toHaveBeenCalledExactlyOnceWith("finished", false);
    expect(host(renderer, "notifications-finished")[0]!.props.isOn).toBe(false);
    act(() => renderer.unmount());
  });

  it("F-789: on an engine that can't take kinds, their switches keep the saved values but can't change, with one grey line", () => {
    const older = { ...connected, pushKinds: false };
    const { renderer } = open("granted", undefined, older, ["failed"]);
    press(renderer, "notifications");
    const kinds = ["finished", "question", "approval", "failed", "routine"];
    const switches = kinds.map((kind) => host(renderer, `notifications-${kind}`)[0]!);
    expect(switches.map((each) => each.props.isOn)).toEqual([true, true, true, false, true]);
    expect(switches.every((each) => switchState(each).disabled)).toBe(true);
    expect(textOf(host(renderer, "notifications-kinds-not-yet")[0]!)).toBe(
      "Choosing by kind isn't available yet.",
    );
    act(() => renderer.unmount());

    const newer = open("granted", undefined, connected, ["failed"]).renderer;
    press(newer, "notifications");
    expect(switchState(host(newer, "notifications-failed")[0]!).disabled).toBe(false);
    expect(host(newer, "notifications-kinds-not-yet")).toEqual([]);
    act(() => newer.unmount());
  });

  it("F-203 F-368: their page has the phone's own quiet hours, off with one line, and From and Until in the system's time picker once on", () => {
    const { renderer, setQuiet } = open("granted");
    press(renderer, "notifications");
    const quiet = () => host(renderer, "quiet-hours")[0]!;
    const time = (which: string) => host(renderer, `quiet-hours-${which}`)[0];
    expect(nameOf(quiet())).toBe("Quiet hours");
    expect(quiet().props.isOn).toBe(false);
    expect(textOf(host(renderer, "quiet-hours-line")[0]!)).toBe(
      "Pauses notifications during these hours. What needs you waits in Clawtrate.",
    );
    expect([time("from"), time("to")]).toEqual([undefined, undefined]);

    act(() => quiet().props.onIsOnChange(true));
    const night = { hour: 22, minute: 0 };
    expect(setQuiet).toHaveBeenLastCalledWith({
      on: true,
      from: night,
      to: { hour: 8, minute: 0 },
    });
    expect([time("from")!.props.title, time("to")!.props.title]).toEqual(["From", "Until"]);
    expect(time("from")!.props.displayedComponents).toEqual(["hourAndMinute"]);
    const shown = (which: string) => {
      const at = time(which)!.props.selection as Date;
      return [at.getHours(), at.getMinutes()];
    };
    expect([shown("from"), shown("to")]).toEqual([
      [22, 0],
      [8, 0],
    ]);
    act(() => time("to")!.props.onDateChange(new Date(2026, 11, 24, 6, 45)));
    expect(setQuiet).toHaveBeenLastCalledWith({
      on: true,
      from: night,
      to: { hour: 6, minute: 45 },
    });
    expect(shown("to")).toEqual([6, 45]);
    act(() => renderer.unmount());

    // An engine that can't take the phone's choices shows them but can't change them.
    const older = open("granted", undefined, { ...connected, pushKinds: false }).renderer;
    press(older, "notifications");
    expect(switchState(host(older, "quiet-hours")[0]!).disabled).toBe(true);
    act(() => older.unmount());
  });

  it("off in iOS: says so first, then Open iPhone Settings opens Clawtrate's notification page", () => {
    const { renderer } = open("denied");
    expect(texts(renderer)).toContain("Notifications are off");
    expect(ids(renderer).indexOf("notifications-open-settings")).toBeGreaterThan(
      ids(renderer).indexOf("notifications-off"),
    );
    native.openURL.mockClear();
    press(renderer, "notifications-open-settings");
    expect(native.openURL).toHaveBeenCalledExactlyOnceWith("app-settings:notifications");
    expect(byRole(renderer, "button", "Turn on notifications")).toEqual([]);
    act(() => renderer.unmount());
  });

  it("#7457: the switch names the Lock Screen and Live Activities in a widget build", () => {
    const { renderer } = open("granted", { on: createStore(false), set: vi.fn(), widgets: true });
    press(renderer, "notifications");
    expect(texts(renderer)).toContain(
      "Turn on for notification previews, Lock Screen widgets, names in Live Activities and widget updates while the app is closed.",
    );
    act(() => renderer.unmount());
  });

  it("#7457: if the phone cannot hide widget words, the switch stays on and says so", async () => {
    const on = createStore(true);
    const set = vi.fn(on.set).mockImplementationOnce(() => {
      throw new Error("unavailable");
    });
    const { renderer } = open("granted", { on, set, widgets: true });
    press(renderer, "notifications");
    await flip(renderer, "Show what bots say", false);
    expect(theSwitch(renderer, "Show what bots say").props.isOn).toBe(true);
    expect(texts(renderer)).toContain("This iPhone couldn't save this choice.");
    expect(said("This iPhone couldn't save this choice.")).toBe(true);
    await flip(renderer, "Show what bots say", false);
    expect(theSwitch(renderer, "Show what bots say").props.isOn).toBe(false);
    expect(texts(renderer)).not.toContain("This iPhone couldn't save this choice.");
    act(() => renderer.unmount());
  });

  it("F-724: Show what bots say comes first on the Notifications page in a build with briefs, off until turned on, with one grey line", () => {
    const words = (renderer: ReactTestRenderer) => host(renderer, "notifications-words");
    // A build without briefs offers no switch.
    const without = open("granted").renderer;
    press(without, "notifications");
    expect(words(without)).toEqual([]);
    act(() => without.unmount());

    const on = createStore(false);
    const set = vi.fn((value: boolean) => on.set(value));
    const { renderer } = open("granted", { on, set });
    expect(words(renderer)).toEqual([]);
    press(renderer, "notifications");
    const shown = texts(renderer);
    expect(
      shown.indexOf(
        "Shows replies, questions and approval requests. Only this phone can read them.",
      ),
    ).toBeLessThan(shown.indexOf("When a routine's run ends with a reply."));
    expect(words(renderer)[0]!.props.isOn).toBe(false);
    expect(nameOf(words(renderer)[0]!)).toBe("Show what bots say");
    expect(texts(renderer)).toContain(
      "Shows replies, questions and approval requests. Only this phone can read them.",
    );
    act(() => words(renderer)[0]!.props.onIsOnChange(true));
    expect(set).toHaveBeenCalledExactlyOnceWith(true);
    expect(words(renderer)[0]!.props.isOn).toBe(true);
    act(() => renderer.unmount());
  });

  it("follows what iOS says when the app comes back, and shows nothing before iOS has said or without notifications", () => {
    // A build that names no sender, and a gateway, have none.
    for (const engine of [true, false]) {
      const none = settings(vi.fn(), connected, null, () => {}, undefined, engine).renderer;
      expect(none.root.findAll((node) => node.props.testID === "notifications")).toEqual([]);
      act(() => none.unmount());
    }
    const { renderer, permission } = open(null);
    expect(texts(renderer).filter((text) => text.startsWith("Notifications"))).toEqual([]);
    act(() => permission.set("denied"));
    expect(texts(renderer)).toContain("Notifications are off");
    act(() => permission.set("granted"));
    expect(texts(renderer)).not.toContain("Notifications are off");
    expect(texts(renderer)).toContain("On");
    act(() => renderer.unmount());
  });
});

describe("F-791: Update engine in iPhone Settings", () => {
  const session = {
    computer: "Garden Mac",
    named: true,
    host: "garden.example:4410",
    name: "Pip's iPhone",
  };
  const managing: ConnectionState = {
    ...initialState.connection,
    status: "connected",
    computer: "Garden Mac",
    scopes: ["read", "operate", "manage"],
    canManage: true,
    serverVersion: "1.0.0",
  };
  const bots = ["Pip", "Otto", "Ada", "Bram"].map((name) => ({ id: name.toLowerCase(), name }));

  /** Settings on an engine whose state the test changes, with what Settings sent. */
  function open(engineUpdate?: EngineUpdateState, connection = managing, onStack = false) {
    const send = vi.fn(async (_command: BridgeCommand) => {});
    const shown = createStore<Partial<ClawtrateState>>({
      connection,
      bots: bots as Bot[],
      ...(engineUpdate && { engineUpdate }),
    });
    const redact = (text: string) => text;
    const runtime = {
      engine: true,
      engineSession: { ...session, forget: vi.fn() },
      send,
      redact,
      saves: createSwitchSaves(send, redact),
    } as unknown as Runtime;
    const store = { get: () => null, set: () => {} };
    function Sheet({ visible }: { visible: boolean }) {
      const appearance = useAppearance(store);
      const extra = useSyncExternalStore(shown.subscribe, shown.get);
      return createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(
          VerticalBarHost.Provider,
          { value: { shape: null, BarView: NativeBar } },
          createElement(Settings, {
            appearance,
            state: { ...initialState, ...OFF, ...extra },
            now: 0,
            visible,
            onStack,
            onClose: () => {},
            onOpen: () => {},
          }),
        ),
      );
    }
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(createElement(Sheet, { visible: true }), {
        createNodeMock: (node) => (node.props as { testID?: string }).testID ?? null,
      });
    });
    const sent = () => send.mock.calls.map(([command]) => command);
    return {
      renderer,
      sent,
      checks: () => sent().filter((command) => command.type === "checkEngineUpdate").length,
      set: (change: Partial<ClawtrateState>) =>
        act(() => shown.update((state) => ({ ...state, ...change }))),
      show: (visible: boolean) => act(() => renderer.update(createElement(Sheet, { visible }))),
    };
  }
  const visible = (renderer: ReactTestRenderer, id: string) =>
    renderer.root.findAll(
      (node) => typeof node.type === "string" && node.props.testID === id && !hidden(node),
    );
  const said = (renderer: ReactTestRenderer, id: string) =>
    visible(renderer, id).map((node) => textOf(node));
  const working = (...names: string[]) => ({
    tasksByBot: Object.fromEntries(
      names.map((name) => [name.toLowerCase(), [{ key: name, status: "running" } as never]]),
    ),
  });
  /** The sheet's buttons, as VoiceOver names them, in order. */
  const buttons = (renderer: ReactTestRenderer) =>
    renderer.root
      .findAll(
        (node) =>
          (node.type as string) === "Pressable" &&
          node.props.accessibilityRole === "button" &&
          typeof node.props.testID === "string" &&
          node.props.testID.startsWith("engine-update-") &&
          node.props.testID !== "engine-update-open" &&
          node.props.testID !== "engine-update-close",
      )
      .map((node) => node.props.accessibilityLabel);
  const available: EngineUpdateState = { phase: "available", current: "1.0.0", newest: "1.2.0" };

  it("asks the engine once each time Settings opens, and not over a check, a wait or an update under way", () => {
    const view = open();
    expect(view.sent()).toEqual([{ type: "checkEngineUpdate" }]);
    view.set({ engineUpdate: { phase: "checking" } });
    view.set({ engineUpdate: available });
    view.set({ connection: { ...managing, status: "reconnecting" } });
    view.set({ connection: managing });
    expect(view.checks()).toBe(1);
    view.show(false);
    view.show(true);
    expect(view.checks()).toBe(2);
    for (const phase of ["checking", "waiting", "updating", "restarting"] as const) {
      const busy = open({ phase });
      expect(busy.checks(), phase).toBe(0);
      act(() => busy.renderer.unmount());
    }
    // Not connected yet: it asks once the engine has let the phone in.
    const late = open(undefined, { ...managing, status: "connecting" });
    expect(late.checks()).toBe(0);
    late.set({ connection: managing });
    expect(late.checks()).toBe(1);
    act(() => view.renderer.unmount());
  });

  it("keeps the update row under the computer while checking, when up to date and after a failed check", () => {
    const view = open(available);
    expect(byRole(view.renderer, "button", "Update Clawtrate on Garden Mac, 1.2.0")).toHaveLength(
      1,
    );
    const rows = view.renderer.root
      .findAll(
        (node) => typeof node.type === "string" && roleOf(node) === "button" && !hidden(node),
      )
      .map((node) => node.props.testID);
    expect(rows.indexOf("engine-update-open")).toBe(rows.indexOf("gateway-details-open") + 1);
    press(view.renderer, "engine-update-open");
    expect(said(view.renderer, "engine-update-installed")).toEqual(["Installed version 1.0.0"]);
    view.set({ engineUpdate: { phase: "checking" } });
    expect(said(view.renderer, "engine-update-row-line")).toEqual([
      "Checking for updates on Garden Mac…",
    ]);
    expect(buttons(view.renderer)).toEqual([]);
    view.set({ engineUpdate: { phase: "current", current: "1.2.0" } });
    expect(said(view.renderer, "engine-update-row-line")).toEqual(["Version 1.2.0 · Up to date"]);
    expect(buttons(view.renderer)).toEqual(["Check again"]);
    press(view.renderer, "engine-update-check");
    expect(view.sent().at(-1)).toEqual({ type: "checkEngineUpdate" });
    view.set({ engineUpdate: { phase: "failed", reason: "not-packaged" } });
    expect(said(view.renderer, "engine-update-title")).toEqual([
      "Couldn't check for updates on Garden Mac.",
    ]);
    expect(buttons(view.renderer)).toEqual([]);
    expect(view.sent()).toEqual([{ type: "checkEngineUpdate" }, { type: "checkEngineUpdate" }]);
    act(() => view.renderer.unmount());
  });

  it("a device without manage explains access on the computer's page and offers no update", () => {
    const view = open(available, {
      ...managing,
      scopes: ["read", "operate"],
      canManage: false,
    });
    expect(view.sent()).toEqual([]);
    expect(visible(view.renderer, "engine-update-open")).toEqual([]);
    press(view.renderer, "gateway-details-open");
    press(view.renderer, "machine-open");
    expect(said(view.renderer, "engine-update-access")).toEqual([
      "This iPhone doesn't have permission to install updates.",
    ]);
    expect(visible(view.renderer, "engine-check")).toEqual([]);
    expect(view.sent()).toEqual([]);
    act(() => view.renderer.unmount());
  });

  const kept = [
    { ...managing, cantRunComputer: true as const },
    { ...managing, onlyReads: true as const },
  ];

  it("#3617: asks the engine as Settings opens only for a person who runs its computer", () => {
    for (const connection of kept) {
      const view = open(undefined, connection);
      view.show(false);
      view.show(true);
      expect(view.checks()).toBe(0);
      act(() => view.renderer.unmount());
    }
    const view = open();
    expect(view.checks()).toBe(1);
    act(() => view.renderer.unmount());
  });

  it("#3617: offers Check for updates only to a person who runs the engine's computer", () => {
    for (const connection of kept) {
      const view = open(undefined, connection);
      press(view.renderer, "gateway-details-open");
      press(view.renderer, "machine-open");
      expect(visible(view.renderer, "engine-check")).toEqual([]);
      act(() => view.renderer.unmount());
    }
    const view = open();
    press(view.renderer, "gateway-details-open");
    press(view.renderer, "machine-open");
    press(view.renderer, "engine-check");
    expect(view.checks()).toBe(2);
    act(() => view.renderer.unmount());
  });

  it("#3617: says only the owner installs updates to a Manager, and that this iPhone may not to one nobody marked", () => {
    for (const [connection, words] of [
      [kept[0]!, "Only the owner can install updates."],
      [kept[1]!, "This iPhone doesn't have permission to install updates."],
    ] as const) {
      const view = open(undefined, connection);
      press(view.renderer, "gateway-details-open");
      press(view.renderer, "machine-open");
      expect(said(view.renderer, "engine-update-access")).toEqual([words]);
      act(() => view.renderer.unmount());
    }
    const view = open();
    press(view.renderer, "gateway-details-open");
    press(view.renderer, "machine-open");
    expect(visible(view.renderer, "engine-update-access")).toEqual([]);
    act(() => view.renderer.unmount());
  });

  type Case = {
    name: string;
    update: EngineUpdateState;
    state?: Partial<ClawtrateState>;
    title: string;
    line?: string;
    otherWays?: true;
    buttons: [string, BridgeCommand][];
  };
  const again: [string, BridgeCommand] = ["Try again", { type: "updateEngine" }];
  const now: [string, BridgeCommand] = ["Update now", { type: "updateEngine", now: true }];
  const cases: Case[] = [
    {
      name: "ready",
      update: available,
      title: "Clawtrate 1.2.0 is available for Garden Mac",
      line: "This usually takes about a minute. With a long chat history it can take longer.",
      buttons: [["Update Clawtrate on Garden Mac", { type: "updateEngine" }]],
    },
    {
      name: "a bot working",
      update: available,
      state: working("Pip"),
      title: "Clawtrate 1.2.0 is available for Garden Mac",
      line: "Pip is working, so updating now stops it.",
      buttons: [now, ["Update when it finishes", { type: "updateEngine" }]],
    },
    {
      name: "two bots working",
      update: available,
      state: working("Pip", "Otto"),
      title: "Clawtrate 1.2.0 is available for Garden Mac",
      line: "Pip and Otto are working, so updating now stops them.",
      buttons: [now, ["Update when they finish", { type: "updateEngine" }]],
    },
    {
      name: "four bots working",
      update: available,
      state: working("Pip", "Otto", "Ada", "Bram"),
      title: "Clawtrate 1.2.0 is available for Garden Mac",
      line: "Pip, Otto and 2 more are working, so updating now stops them.",
      buttons: [now, ["Update when they finish", { type: "updateEngine" }]],
    },
    {
      name: "waiting for a bot",
      update: { phase: "waiting" },
      state: working("Pip"),
      title: "Clawtrate on Garden Mac updates once Pip finishes.",
      buttons: [now, ["Cancel", { type: "dismissEngineUpdate" }]],
    },
    {
      name: "waiting for two bots",
      update: { phase: "waiting" },
      state: working("Pip", "Otto"),
      title: "Clawtrate on Garden Mac updates once Pip and Otto finish.",
      buttons: [now, ["Cancel", { type: "dismissEngineUpdate" }]],
    },
    {
      name: "waiting for bots it doesn't see",
      update: { phase: "waiting" },
      title: "Clawtrate on Garden Mac updates once the bots finish.",
      buttons: [now, ["Cancel", { type: "dismissEngineUpdate" }]],
    },
    {
      name: "updating",
      update: { phase: "updating" },
      title: "Updating Clawtrate on Garden Mac…",
      line: "Downloading and checking the new version.",
      buttons: [],
    },
    {
      name: "updating, the bots finishing first",
      update: { phase: "updating", waitsForBots: true },
      title: "Updating Clawtrate on Garden Mac…",
      line: "Waiting up to 10 minutes for runs to finish. The restart stops any runs still in progress. Update now stops them immediately.",
      buttons: [now],
    },
    {
      name: "updating, the bots finishing first, the connection lost",
      update: { phase: "updating", waitsForBots: true },
      state: { connection: { ...managing, status: "reconnecting" } },
      title: "Updating Clawtrate on Garden Mac…",
      line: "Waiting up to 10 minutes for runs to finish. The restart stops any runs still in progress.",
      buttons: [],
    },
    {
      name: "restarting",
      update: { phase: "restarting" },
      state: { connection: { ...managing, status: "reconnecting" } },
      title: "Garden Mac is restarting Clawtrate…",
      buttons: [],
    },
    {
      name: "restarting, a long one",
      update: { phase: "restarting", long: true },
      state: { connection: { ...managing, status: "reconnecting" } },
      title: "Garden Mac is restarting Clawtrate…",
      line: longRestartLine(),
      buttons: [],
    },
    {
      name: "updated",
      update: { phase: "updated", from: "1.0.0", to: "1.2.0" },
      state: { connection: { ...managing, serverVersion: "1.2.0" } },
      title: "Clawtrate on Garden Mac updated to 1.2.0.",
      buttons: [],
    },
    {
      name: "installed for the next start",
      update: { phase: "updated", from: "1.0.0", to: "1.2.0", atNextStart: true },
      title: "1.2.0 is installed. Clawtrate on Garden Mac starts on it the next time it restarts.",
      buttons: [],
    },
    {
      name: "already on the newest, as another device updated it first",
      update: { phase: "current", current: "1.2.0", asked: true },
      title: "Clawtrate on Garden Mac is on 1.2.0, the newest release.",
      line: "A newer one isn't out yet.",
      buttons: [],
    },
    {
      name: "rolled back",
      update: { phase: "rolled-back", version: "1.0.0" },
      title: "The new version didn't start, so Garden Mac went back to 1.0.0.",
      buttons: [again],
    },
    {
      name: "failed: not packaged",
      update: { phase: "failed", reason: "not-packaged", asked: true },
      title: "Couldn't update Clawtrate on Garden Mac.",
      line: "Clawtrate on Garden Mac wasn't installed from a release, so update it the way it was installed.",
      buttons: [],
    },
    {
      name: "failed: an engine from before updates from the app",
      update: { phase: "failed", reason: "not-available", asked: true },
      title: "Couldn't update Clawtrate on Garden Mac.",
      line: "Clawtrate on Garden Mac is too old to update from the app.",
      otherWays: true,
      buttons: [],
    },
    {
      name: "failed: a computer that can't run the update outside the engine",
      update: { phase: "failed", reason: "not-supported", asked: true },
      title: "Couldn't update Clawtrate on Garden Mac.",
      line: "Garden Mac can't update Clawtrate from the app.",
      otherWays: true,
      buttons: [],
    },
    {
      name: "failed: the Clawtrate app there runs it",
      update: { phase: "failed", reason: "not-packaged", detail: "in-app", asked: true },
      title: "Couldn't update Clawtrate on Garden Mac.",
      line: "Open Clawtrate on Garden Mac: it offers its own updates.",
      buttons: [],
    },
    {
      name: "failed: no update server",
      update: { phase: "failed", reason: "no-feed", asked: true },
      title: "Couldn't update Clawtrate on Garden Mac.",
      line: "Couldn't reach the update server.",
      buttons: [again],
    },
    {
      name: "failed: run as an administrator",
      update: { phase: "failed", reason: "root", asked: true },
      title: "Couldn't update Clawtrate on Garden Mac.",
      line: "Clawtrate runs as an administrator account on Garden Mac, so it can't update itself.",
      buttons: [],
    },
    {
      name: "failed: not back",
      update: { phase: "failed", reason: "not-running", asked: true },
      state: { connection: { ...managing, status: "reconnecting" } },
      title: "Couldn't update Clawtrate on Garden Mac.",
      line: notBackLine("Clawtrate on Garden Mac"),
      buttons: [again],
    },
  ];
  it("#8743: at the largest text sizes the update sheet's title has lines of its own, under Close", () => {
    onTestFinished(() => void (native.window.fontScale = 1));
    for (const [fontScale, direction, title] of [
      [1, "row", { flex: 1 }],
      [3.1, "column-reverse", { alignSelf: "stretch" }],
    ] as const) {
      native.window.fontScale = fontScale;
      const view = open(available);
      press(view.renderer, "engine-update-open");
      let at = view.renderer.root.find(
        (node) => typeof node.type === "string" && node.props.testID === "engine-update-heading",
      );
      expect(Object.assign({}, ...[at.props.style].flat(9))).toMatchObject(title);
      do at = at.parent!;
      while (typeof at.type !== "string");
      expect(Object.assign({}, ...[at.props.style].flat(9)).flexDirection).toBe(direction);
      act(() => view.renderer.unmount());
    }
  });
  for (const each of cases)
    it(`the sheet, ${each.name}: its words and buttons, and what each button sends`, () => {
      // Opened from the offer, then followed to the case's state, as an update the person asked.
      const view = open(available);
      press(view.renderer, "engine-update-open");
      expect(said(view.renderer, "engine-update-heading")).toEqual([
        "Update Clawtrate on Garden Mac",
      ]);
      if (each.update !== available) press(view.renderer, "engine-update-start");
      view.set({ ...each.state, engineUpdate: each.update });
      expect(said(view.renderer, "engine-update-title")).toEqual([each.title]);
      expect(said(view.renderer, "engine-update-line")).toEqual(each.line ? [each.line] : []);
      expect(buttons(view.renderer)).toEqual([
        ...(each.otherWays ? ["Other ways"] : []),
        ...each.buttons.map(([label]) => label),
      ]);
      expect(visible(view.renderer, "engine-update-title")[0]!.props.accessibilityState).toEqual({
        busy: each.update.phase === "updating" || each.update.phase === "restarting",
      });
      // The row says the state too, with the sheet closed.
      if (each.update !== available)
        expect(said(view.renderer, "engine-update-row-line")).toEqual([each.title]);
      for (const [label, command] of each.buttons) {
        const before = view.sent().length;
        act(() => byRole(view.renderer, "button", label)[0]!.props.onPress({ nativeEvent: {} }));
        expect(view.sent().slice(before), label).toEqual([command]);
      }
      act(() => view.renderer.unmount());
    });

  it("#3652: only the active update and its result draw the mechanic, outside VoiceOver", () => {
    const view = open(available);
    press(view.renderer, "engine-update-open");
    const scenes = () =>
      view.renderer.root.findAll(
        (node) => typeof node.type === "string" && node.props.testID?.startsWith("engine-scene-"),
      );
    expect(scenes()).toHaveLength(0);
    press(view.renderer, "engine-update-start");
    view.set({ engineUpdate: { phase: "waiting" } });
    expect(scenes()).toHaveLength(0);
    for (const [update, scene] of [
      [{ phase: "updating" }, "updating"],
      [{ phase: "restarting" }, "restarting"],
      [{ phase: "failed", asked: true, reason: "bad-feed" }, "failed"],
      [{ phase: "rolled-back", version: "1.0.0" }, "failed"],
      [{ phase: "updated", from: "1.0.0", to: "1.2.0" }, "updated"],
    ] as const) {
      view.set({ engineUpdate: update });
      expect(scenes().map((node) => node.props.testID)).toEqual([`engine-scene-${scene}`]);
      expect(scenes()[0]!.props.accessibilityElementsHidden).toBe(true);
    }
    view.set({ engineUpdate: { phase: "updated", from: "1.0.0", to: "1.2.0", atNextStart: true } });
    expect(scenes()).toHaveLength(0);
    act(() => view.renderer.unmount());
  });

  it("#8715: where only the command updates Clawtrate on a computer, it stands under Other ways, closed, and Copy takes it as typed", async () => {
    const command = "~/.local/bin/clawtrate-engine update";
    for (const asked of [true, undefined])
      for (const reason of ["not-supported", "not-available"] as const) {
        const view = open(available);
        press(view.renderer, "engine-update-open");
        view.set({ engineUpdate: { phase: "failed", reason, ...(asked && { asked }) } });
        expect(shownText(view.renderer.root)).not.toContain("clawtrate");
        press(view.renderer, "engine-update-other-ways");
        expect(shownText(view.renderer.root)).toContain("Run this in Terminal on Garden Mac.");
        const shown = visible(view.renderer, "engine-update-copy")[0]!;
        expect(shown.props.accessibilityLabel).toBe(`Copy ${command}`);
        native.copy.mockClear();
        press(view.renderer, "engine-update-copy");
        expect(native.copy).toHaveBeenCalledWith(command, "Copied command");
        act(() => view.renderer.unmount());
      }
  });

  it("#8715: where the Clawtrate app on a computer runs its bots, iPhone says to open it there, and offers no command", () => {
    const view = open(available);
    press(view.renderer, "engine-update-open");
    for (const asked of [true, undefined]) {
      view.set({
        engineUpdate: {
          phase: "failed",
          reason: "not-packaged",
          detail: "in-app",
          ...(asked && { asked }),
        },
      });
      expect(said(view.renderer, "engine-update-line")).toEqual([
        "Open Clawtrate on Garden Mac: it offers its own updates.",
      ]);
      expect(buttons(view.renderer)).toEqual([]);
    }
    act(() => view.renderer.unmount());
  });

  it("keeps an installation failure and retries only a check after a failed check", () => {
    const asked = open({ phase: "failed", reason: "no-feed", asked: true });
    expect(asked.checks()).toBe(0);
    expect(said(asked.renderer, "engine-update-row-line")).toEqual([
      "Couldn't update Clawtrate on Garden Mac.",
    ]);
    act(() => asked.renderer.unmount());
    const checked = open({ phase: "failed", reason: "no-feed" });
    expect(checked.checks()).toBe(1);
    press(checked.renderer, "engine-update-open");
    expect(said(checked.renderer, "engine-update-line")).toEqual([
      "Couldn't reach the update server.",
    ]);
    expect(buttons(checked.renderer)).toEqual(["Check again"]);
    press(checked.renderer, "engine-update-check");
    expect(checked.checks()).toBe(2);
    expect(checked.sent()).not.toContainEqual({ type: "updateEngine" });
    act(() => checked.renderer.unmount());
  });

  it("an end, once seen, is put away when the sheet or Settings closes; an offer or a wait stays", () => {
    const view = open(available);
    press(view.renderer, "engine-update-open");
    press(view.renderer, "engine-update-close");
    expect(view.sent()).not.toContainEqual({ type: "dismissEngineUpdate" });
    press(view.renderer, "engine-update-open");
    press(view.renderer, "engine-update-start");
    view.set({ engineUpdate: { phase: "waiting" } });
    press(view.renderer, "engine-update-close");
    expect(view.sent()).not.toContainEqual({ type: "dismissEngineUpdate" });
    view.set({ engineUpdate: { phase: "updated", from: "1.0.0", to: "1.2.0" } });
    expect(said(view.renderer, "engine-update-row-line")).toEqual([
      "Clawtrate on Garden Mac updated to 1.2.0.",
    ]);
    press(view.renderer, "engine-update-open");
    press(view.renderer, "engine-update-close");
    expect(view.sent().filter((command) => command.type === "dismissEngineUpdate")).toHaveLength(1);
    act(() => view.renderer.unmount());

    // An end shown on the row goes when Settings closes, and the next opening asks again.
    const closed = open({ phase: "updated", from: "1.0.0", to: "1.2.0" });
    expect(closed.checks()).toBe(0);
    expect(said(closed.renderer, "engine-update-row-line")).toEqual([
      "Clawtrate on Garden Mac updated to 1.2.0.",
    ]);
    press(closed.renderer, "settings-close");
    expect(closed.sent()).toContainEqual({ type: "dismissEngineUpdate" });
    act(() => closed.renderer.unmount());
  });

  it("on the stack, a retried end and a Settings taken away put nothing away", () => {
    const view = open({ phase: "rolled-back", version: "1.0.0" }, managing, true);
    press(view.renderer, "engine-update-open");
    press(view.renderer, "engine-update-again");
    view.set({ engineUpdate: { phase: "waiting" } });
    act(() => view.renderer.unmount());
    expect(view.sent()).not.toContainEqual({ type: "dismissEngineUpdate" });
  });
});

describe("#3453: Settings as a system grouped list", () => {
  const connected = {
    ...initialState.connection,
    status: "connected" as const,
    gatewayName: "Studio",
    gatewayUrl: "wss://gateway.example/ws",
    scopes: ["operator.read"],
  };
  /** The groups on the page in front: each one's header, and the ids of the controls in it. */
  const groups = (renderer: ReactTestRenderer) =>
    renderer.root
      .findAll((node) => (node.type as string) === "Section" && !hidden(node))
      .map((section) => ({
        title: (section.props.title as string | undefined) ?? null,
        rows: section
          .findAll(
            (node) =>
              typeof node.type === "string" &&
              !!node.props.testID &&
              (roleOf(node) === "button" || roleOf(node) === "switch"),
          )
          .map((node) => node.props.testID as string),
      }))
      .filter((group) => group.rows.length > 0);
  const granted = (showWords = false) => {
    const on = createStore(false);
    const choices = createStore<PushChoices>({ offKinds: [], off: [], quiet: QUIET_HOURS_DEFAULT });
    return {
      device: createStore<boolean | number>(true),
      permission: createStore<Permission | null>("granted"),
      ask: vi.fn(),
      choices,
      setKind: vi.fn((kind: PushKind, value: boolean) =>
        choices.set({ ...choices.get(), offKinds: value ? [] : [kind] }),
      ),
      showWords: showWords ? { on, set: vi.fn((value: boolean) => on.set(value)) } : null,
    };
  };

  it("#3718: Settings opens the iPhone privacy policy without sending account or machine details", () => {
    const { renderer } = settings(vi.fn(), connected, null, () => {}, undefined, true);
    native.openURL.mockClear();
    expect(byRole(renderer, "button", "Privacy policy")).toHaveLength(1);
    press(renderer, "privacy-open");
    expect(native.openURL).toHaveBeenCalledExactlyOnceWith("https://clawtrate.dev/privacy/#iphone");
    act(() => renderer.unmount());
  });

  it("#3453: Settings is a system grouped list in the app's colours, its groups in order, and a chevron on each row that opens a page", () => {
    const push = granted();
    const { renderer } = settings(vi.fn(), connected, null, () => {}, undefined, false, {
      push: push as unknown as Push,
    });
    const { c } = themeFor(null);
    const form = renderer.root.find((node) => node.props.testID === "settings");
    expect(form.type).toBe("Form");
    expect(modifierOf(form.props, "scrollContentBackground")).toBe("hidden");
    expect(modifierOf(form.props, "background")).toBe(c.bg);
    expect(modifierOf(form.props, "tint")).toBe(NATIVE_ACCENT);
    expect(titles(renderer)).toEqual([SETTINGS_WORDS.title]);
    expect(groups(renderer)).toEqual([
      { title: "Gateway", rows: ["gateway-details-open"] },
      { title: "Tools", rows: ["usage-open"] },
      { title: "Appearance", rows: ["bubbles-open", "recent-on-home"] },
      { title: null, rows: ["notifications"] },
      { title: "Chats", rows: ["conversation-open"] },
      { title: null, rows: ["privacy-open", "licenses-open"] },
    ]);
    const kind = (id: string) =>
      renderer.root.find((node) => typeof node.type === "string" && node.props.testID === id)
        .type as string;
    for (const id of [
      "gateway-details-open",
      "usage-open",
      "bubbles-open",
      "notifications",
      "conversation-open",
      "licenses-open",
    ])
      expect(kind(id), id).toBe("NavigationLink");
    expect(kind("recent-on-home")).toBe("Toggle");
    expect(byRole(renderer, "button", "Message color, Accent")).toHaveLength(1);
    expect(textOf(renderer.root.findByProps({ testID: "settings-version" }))).toBe("0.1.0");
    act(() => renderer.unmount());
  });

  it("#3453: each switch sends its choice once, with the system's tap feel", async () => {
    const { selectionAsync } = await import("expo-haptics");
    const feel = vi.mocked(selectionAsync);
    const values = new Map<string, string>();
    const store = {
      get: (key: string) => values.get(key) ?? null,
      set: (key: string, value: string) => void values.set(key, value),
    };
    const send = vi.fn((_command: BridgeCommand) => Promise.resolve());
    const push = granted(true);
    const { renderer } = settings(send, connected, null, () => {}, store, false, {
      push: push as unknown as Push,
    });
    feel.mockClear();
    await flip(renderer, "Recent on Home", true);
    expect([...values.values()]).toContain("on");
    expect(feel).toHaveBeenCalledTimes(1);

    press(renderer, "notifications");
    await flip(renderer, "Show what bots say", true);
    expect(push.showWords!.set).toHaveBeenCalledExactlyOnceWith(true);
    await flip(renderer, "Task failed", false);
    expect(push.setKind).toHaveBeenCalledExactlyOnceWith("failed", false);
    expect(feel).toHaveBeenCalledTimes(3);
    back(renderer);

    press(renderer, "conversation-open");
    for (const setting of DEVICE_SWITCHES) await flip(renderer, setting.label, true);
    expect(send.mock.calls.map(([command]) => command)).toEqual(
      DEVICE_SWITCHES.map((setting) => ({ type: setting.command, on: true })),
    );
    expect(feel).toHaveBeenCalledTimes(3 + DEVICE_SWITCHES.length);
    act(() => renderer.unmount());
  });

  it("#3453: Settings' Close in the system bar takes the label colour of the app's other bar items in light and dark, and its switches keep the accent", () => {
    for (const scheme of ["light", "dark"]) {
      const theme = themeFor(scheme);
      const send = () => Promise.resolve();
      const redact = (text: string) => text;
      const runtime = {
        send,
        redact,
        saves: createSwitchSaves(send, redact),
      } as unknown as Runtime;
      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(
          createElement(
            RuntimeContext.Provider,
            { value: runtime },
            createElement(
              ThemeContext.Provider,
              { value: theme },
              createElement(Settings, {
                appearance: {
                  bubbles: "accent",
                  chooseBubbles: () => {},
                  recent: false,
                  chooseRecent: () => {},
                },
                state: initialState,
                now: 0,
                visible: true,
                fullScreen: false,
                onClose: () => {},
                onOpen: () => {},
              }),
            ),
          ),
        );
      });
      const tinted = (node: ReactTestInstance) => {
        for (let at: ReactTestInstance | null = node; at; at = at.parent) {
          const value = modifierOf(at.props, "tint");
          if (value !== undefined) return value;
        }
      };
      const close = renderer.root.find(
        (node) => typeof node.type === "string" && node.props.testID === "settings-close",
      );
      const toggle = renderer.root.find(
        (node) => typeof node.type === "string" && node.props.testID === "recent-on-home",
      );
      expect(tinted(close), scheme).toBe(theme.c.text);
      expect(tinted(toggle), scheme).toBe(NATIVE_ACCENT);
      expect(theme.c.text).not.toBe(theme.c.accent);
      act(() => renderer.unmount());
    }
  });

  it("#3453: each row opens its page under a system title with Close, and the system's Back comes back to Settings", () => {
    const pages = (engine: boolean) => {
      const session = {
        computer: "Garden Mac",
        named: true,
        host: "garden.example",
        name: "",
        forget: vi.fn(),
      };
      const { renderer } = settings(
        vi.fn(() => Promise.resolve()),
        { ...connected, computer: "Garden Mac" },
        null,
        () => {},
        undefined,
        engine,
        { push: granted() as unknown as Push, ...(engine && { engineSession: session }) },
      );
      return renderer;
    };
    const opens = (
      renderer: ReactTestRenderer,
      rows: [string, string][],
      path: string[] = [SETTINGS_WORDS.title],
    ) => {
      for (const [id, title] of rows) {
        press(renderer, id);
        expect(titles(renderer), id).toEqual([title]);
        const bar = renderer.root.find(
          (node) => (node.type as string) === "Toolbar" && !hidden(node),
        );
        expect(modifierOf(bar.props, "navigationBarTitleDisplayMode")).toBe("inline");
        expect(byRole(renderer, "button", SETTINGS_WORDS.close)).toHaveLength(1);
        back(renderer);
        expect(titles(renderer), id).toEqual(path);
      }
    };
    const gateway = pages(false);
    opens(gateway, [
      ["gateway-details-open", "Gateway"],
      ["usage-open", USAGE_TITLE],
      ["bubbles-open", "Message color"],
      ["notifications", "Notifications"],
      ["conversation-open", SETTINGS_WORDS.conversation],
      ["licenses-open", "Licenses"],
    ]);
    act(() => gateway.unmount());
    const engine = pages(true);
    opens(engine, [
      ["gateway-details-open", "Computers"],
      ["providers-open", "Subscriptions"],
    ]);
    press(engine, "gateway-details-open");
    opens(engine, [["machine-open", "Garden Mac"]], ["Computers"]);
    act(() => engine.unmount());
  });

  it("#3453: on the iPhone Duo, Settings covers the window inline, and Close stays on the vertical bar", () => {
    const folded: WindowShape = {
      width: 459,
      height: 667,
      hasHinge: true,
      sizeClass: "compact",
      verticalBarEdge: "right",
      nativeBar: true,
      safeArea: { top: 0, bottom: 34, left: 0, right: 82 },
      regions: [],
    };
    const close = vi.fn();
    const { renderer } = settings(vi.fn(), connected, folded, close);
    const bar = () => renderer.root.findByType(NativeBar);
    const items = () => bar().props.items.map((item: { id: string }) => item.id);
    expect(renderer.root.findAllByType("Modal" as never)).toEqual([]);
    expect(byRole(renderer, "button", SETTINGS_WORDS.close)).toEqual([]);
    expect(items()).toEqual(["settings-close"]);
    const stack = renderer.root.findByType("NavigationStack" as never);
    expect(modifierOf(stack.props, "ignoreSafeArea")).toEqual({
      regions: "container",
      edges: "horizontal",
    });
    press(renderer, "bubbles-open");
    expect(titles(renderer)).toEqual(["Message color"]);
    expect(items()).toEqual(["settings-close"]);
    back(renderer);
    expect(titles(renderer)).toEqual([SETTINGS_WORDS.title]);
    expect(items()).toEqual(["settings-close"]);
    act(() => bar().props.onItemPress({ nativeEvent: { id: "settings-close" } }));
    expect(close).toHaveBeenCalledOnce();
    act(() => renderer.unmount());
  });

  it("#3823: beside the vertical bar, folded or open, each of Settings' lists drops the bar's inset its frame already keeps, beside a page it opened too, and on an iPhone keeps the system's", async () => {
    const form = (renderer: ReactTestRenderer, id: string) =>
      renderer.root.find((node) => node.props.testID === id && (node.type as string) === "Form");
    for (const verticalBarEdge of ["left", "right"] as const) {
      const shape: WindowShape = {
        width: 466,
        height: 678,
        hasHinge: true,
        sizeClass: "compact",
        verticalBarEdge,
        nativeBar: true,
        safeArea: {
          top: 24,
          bottom: 34,
          left: verticalBarEdge === "left" ? 84 : 0,
          right: verticalBarEdge === "right" ? 84 : 0,
        },
        regions: [],
      };
      const { renderer } = settings(vi.fn(), connected, shape);
      const clear = { regions: "container", edges: "horizontal" };
      expect(modifierOf(form(renderer, "settings").props, "ignoreSafeArea")).toEqual(clear);
      press(renderer, "bubbles-open");
      expect(modifierOf(form(renderer, "messages-settings").props, "ignoreSafeArea")).toEqual(
        clear,
      );
      act(() => renderer.unmount());
    }
    const { renderer } = settings(vi.fn(), connected);
    expect(modifierOf(form(renderer, "settings").props, "ignoreSafeArea")).toBeUndefined();
    act(() => renderer.unmount());
    const open = await usageSettings(undefined, undefined, () => {}, true);
    try {
      await open.render({
        layout: {
          kind: "split",
          list: { x: 0, width: 360 },
          chat: { x: 360, width: 591 },
          atFold: false,
        },
        shape: {
          width: 951,
          height: 669,
          hasHinge: true,
          sizeClass: "regular",
          verticalBarEdge: "right",
          nativeBar: true,
          safeArea: { top: 24, bottom: 34, left: 0, right: 84 },
          regions: [],
        },
      });
      expect(modifierOf(form(open.renderer, "settings").props, "ignoreSafeArea")).toEqual({
        regions: "container",
        edges: "horizontal",
      });
      // Beside a page by the bar, UIKit still gives the list the bar's inset, which it leaves out
      // for even margins in its pane (#4632).
      await open.button("usage-open");
      expect(modifierOf(form(open.renderer, "settings").props, "ignoreSafeArea")).toEqual({
        regions: "container",
        edges: "horizontal",
      });
    } finally {
      open.dispose();
    }
  });

  it("#3453: on the open iPhone Duo, Settings' first page fills the vertical bar with its one working Close, and a page it opens keeps it the bar's one item", async () => {
    const close = vi.fn();
    const screen = await usageSettings(undefined, undefined, close, true);
    try {
      await screen.render({
        layout: {
          kind: "split",
          list: { x: 0, width: 330 },
          chat: { x: 330, width: 520 },
          atFold: false,
        },
        shape: {
          width: 850,
          height: 600,
          hasHinge: true,
          sizeClass: "regular",
          verticalBarEdge: "right",
          nativeBar: true,
          safeArea: { top: 0, bottom: 34, left: 0, right: 82 },
          regions: [],
        },
      });
      const bars = () => screen.renderer.root.findAllByType(NativeBar);
      const items = () => bars()[0]!.props.items.map((item: { id: string }) => item.id);
      const pressBar = (id: string) =>
        act(async () => bars()[0]!.props.onItemPress({ nativeEvent: { id } }));
      expect(bars()).toHaveLength(1);
      expect(items()).toEqual(["settings-close"]);
      expect(byRole(screen.renderer, "button", SETTINGS_WORDS.close)).toEqual([]);
      // Each time the system's stack appears or resizes, a new bar gives the same items again.
      for (const event of ["onAppear", "onGeometryChange"]) {
        const before = bars()[0];
        const stack = screen.renderer.root.findAllByType("NavigationStack" as never)[0]!;
        await act(async () => (modifierOf(stack.props, event) as () => void)());
        expect(bars()[0]).not.toBe(before);
        expect(items()).toEqual(["settings-close"]);
      }

      // A page opens beside the list, which is its way back, so the bar keeps only Close (#4632).
      await screen.button("bubbles-open");
      expect(titles(screen.renderer)).toEqual([SETTINGS_WORDS.title, "Message color"]);
      expect(items()).toEqual(["settings-close"]);

      await pressBar("settings-close");
      expect(close).toHaveBeenCalledOnce();
    } finally {
      screen.dispose();
    }
  });
});
