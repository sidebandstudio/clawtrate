import {
  noDesktop,
  type BridgeCommand,
  type ClawtrateState,
  type DesktopPane,
} from "@clawtrate/core";
import { initialComputerState, type ComputerPane } from "../../../packages/core/src/computer.ts";
import { initialState } from "../../../packages/core/src/types.ts";
import { selectionAsync } from "expo-haptics";
import { createElement, Fragment, type ComponentProps } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { TaskComputer } from "../src/components/TaskComputer.tsx";
import type DesktopPicture from "../src/components/DesktopPicture.tsx";

const native = vi.hoisted(() => ({
  app: {
    currentState: "active",
    addEventListener: (_event: string, changed: (state: string) => void) => {
      native.listeners.add(changed);
      return { remove: () => native.listeners.delete(changed) };
    },
  },
  listeners: new Set<(state: string) => void>(),
}));
const runtime = vi.hoisted(() => ({ value: {} }));
vi.mock("../src/runtime.ts", () => ({ useRuntime: () => runtime.value }));
vi.mock("../src/components/DesktopPicture.tsx", async () => {
  const { createElement } = await import("react");
  return { default: (props: object) => createElement("DesktopPicture", props) };
});
vi.mock("../src/components/Access.tsx", () => ({ Access: "Access" }));
vi.mock("../src/components/ui.tsx", () => ({ Button: "Button", Dot: "Dot", Txt: "Txt" }));
vi.mock("../src/components/icons.tsx", () => ({ KeyboardIcon: "KeyboardIcon" }));
vi.mock("../src/theme/index.ts", () => ({
  useTheme: () => ({ c: {}, scheme: "dark" }),
  FONTS: {},
  S: {},
  TOUCH: {},
  stacked: () => false,
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
}));
vi.mock("react-native", () => ({
  AppState: native.app,
  Animated: {
    Value: class {
      setValue() {}
      interpolate() {
        return 0;
      }
    },
    View: "Animated.View",
  },
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => true,
  },
  Keyboard: { dismiss: () => {} },
  Pressable: "Pressable",
  StyleSheet: { absoluteFill: {} },
  TextInput: "TextInput",
  useWindowDimensions: () => ({ fontScale: 1 }),
  View: "View",
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stamp = { gatewayId: "gateway-test", target: 1 };
const taskKey = "agent:pip:trip";
const viewer = "viewer-1";
const onExpanded = () => {};
const children: ComponentProps<typeof TaskComputer>["children"] = (row, signIn) =>
  createElement(Fragment, null, row, signIn);
const renders: ReactTestRenderer[] = [];

afterEach(async () => {
  await act(() => renders.splice(0).forEach((drawn) => drawn.unmount()));
  native.app.currentState = "active";
  vi.useRealTimers();
});

async function mount(desktop: DesktopPane) {
  let state: ClawtrateState;
  const send = vi.fn(async (_command: BridgeCommand) => {});
  runtime.value = {
    send,
    client: { store: { get: () => state } },
    session: { computerViewer: () => viewer },
    redact: (text: string) => text,
  };
  let drawn: ReactTestRenderer;
  const update = async (pane: DesktopPane) => {
    state = {
      ...initialState,
      connection: {
        ...initialState.connection,
        ...stamp,
        gatewayName: "Studio",
        status: "connected",
        connectedAt: 1,
      },
      discovery: { ...initialState.discovery, tasksRead: { ...stamp, connectedAt: 1 } },
      computer: {
        ...initialComputerState,
        desktop: true,
        panes: { [viewer]: { key: taskKey, desktop: pane } as ComputerPane },
      },
    };
    const props = { state, opened: stamp, taskKey, onExpanded, children };
    await act(async () => {
      const tree = createElement(TaskComputer, props);
      if (drawn) drawn.update(tree);
      else {
        drawn = create(tree, {
          createNodeMock: () => ({
            blur: () => {},
            measureLayout: (_parent: unknown, measure: (...box: number[]) => void) =>
              measure(250, 50, 80, 50),
          }),
        });
        renders.push(drawn);
      }
    });
    const stage = drawn!.root.find(
      (node) =>
        String(node.type) === "View" &&
        node.props.collapsable === false &&
        node.props.style.flex === 1,
    );
    await act(async () =>
      stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 375, height: 667 } } }),
    );
  };
  await update(desktop);
  const picture = () =>
    drawn!.root.findAll((node) => String(node.type) === "DesktopPicture")[0]?.props as
      | ComponentProps<typeof DesktopPicture>
      | undefined;
  return {
    send,
    update,
    picture,
    unmount: async () => {
      await act(() => drawn.unmount());
      renders.splice(renders.indexOf(drawn), 1);
    },
    item: (id: string) => drawn!.root.findByProps({ testID: id }),
    shown: (id: string) => drawn!.root.findAllByProps({ testID: id }).length > 0,
  };
}

const connecting = {
  status: "connecting",
  n: 0,
  asks: null,
  refused: false,
  control: false,
} as const;
const live = { ...connecting, status: "live", n: 1 } as const;
const accountSignIn = { ...connecting, status: "sign-in", asks: "account" } as const;
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

it("F-660: the row explains setup before enabling screen viewing", async () => {
  const view = await mount({ ...connecting, status: "off" });
  expect(view.item("phone-computer-state").props.children).toBe("Not set up");
  expect(view.item("phone-computer-line").props.children).toBe(
    "Press to show this computer's screen here.",
  );
  expect(view.send).not.toHaveBeenCalledWith({ type: "desktopSetUp" });
  await act(() => view.item("phone-computer-open").props.onPress({ nativeEvent: {} }));
  expect(view.send).toHaveBeenLastCalledWith({ type: "desktopSetUp" });
  await view.update({ ...connecting, status: "setting-up" });
  expect(view.item("phone-computer-state").props.children).toBe("Setting up");
});

it("F-660: the computer card names the admin access it needs", async () => {
  const view = await mount({ ...connecting, status: "needs-admin" });
  expect(view.item("phone-computer-state").props.children).toBe("Admin access needed");
  expect(view.item("phone-computer-access").props).toMatchObject({ need: "admin", compact: true });
  expect(view.shown("phone-computer-thumbnail")).toBe(false);
});

it("F-660: the account card explains the login and labels both fields", async () => {
  const view = await mount(accountSignIn);
  expect(view.item("phone-computer-state").props.children).toBe("Needs its login");
  expect(view.shown("phone-computer-line")).toBe(false);
  expect(view.item("phone-computer-sign-in-why").props.children).toBe(
    "Studio asks for a login before it shares its screen.",
  );
  expect(view.item("phone-computer-name-label").props.children).toBe("Account name on Studio");
  expect(view.item("phone-computer-name").props).toMatchObject({
    accessibilityLabel: "Account name on Studio",
    placeholder: "the short name you log in with",
  });
  expect(view.item("phone-computer-password-label").props.children).toBe("Password");
  expect(view.item("phone-computer-password").props.accessibilityLabel).toBe("Password");
  await view.update({ ...accountSignIn, refused: true });
  expect(view.item("phone-computer-refused").props.children).toBe(
    "That account name or password didn't work.",
  );
});

it("F-660: the password card explains what password to use and names only the password in a refusal", async () => {
  const pane = { ...accountSignIn, asks: "password" } as const;
  const view = await mount(pane);
  expect(view.item("phone-computer-sign-in-why").props.children).toBe(
    "Studio asks for its screen-sharing password before it shares its screen.",
  );
  expect(view.shown("phone-computer-name")).toBe(false);
  expect(view.item("phone-computer-password-label").props.children).toBe("Password");
  await view.update({ ...pane, refused: true });
  expect(view.item("phone-computer-refused").props.children).toBe("That password wasn't accepted.");
});

it("F-660: Not now leaves the login closed until the row is pressed", async () => {
  let view = await mount(accountSignIn);
  view.send.mockClear();
  expect(view.item("phone-computer-not-now").props.label).toBe("Not now");
  await act(() => view.item("phone-computer-not-now").props.onPress({ nativeEvent: {} }));
  await view.update({ ...accountSignIn });
  expect(view.item("phone-computer-state").props.children).toBe("Not signed in");
  expect(view.shown("phone-computer-password")).toBe(false);
  expect(view.send).not.toHaveBeenCalled();

  // Opening a task file removes the computer row until Task Details opens again.
  await view.unmount();
  view = await mount(accountSignIn);
  view.send.mockClear();
  expect(view.item("phone-computer-state").props.children).toBe("Not signed in");
  expect(view.shown("phone-computer-password")).toBe(false);
  await act(() => view.item("phone-computer-open").props.onPress({ nativeEvent: {} }));
  expect(view.item("phone-computer-state").props.children).toBe("Needs its login");
  expect(view.shown("phone-computer-password")).toBe(true);
  expect(view.send).not.toHaveBeenCalled();
});

it("F-660: a silent observer has its own first-frame deadline and can be retried", async () => {
  vi.useFakeTimers();
  const view = await mount(connecting);
  await advance(15_000);
  expect(view.picture()).toBeUndefined();
  expect(view.send).not.toHaveBeenCalledWith({ type: "computerLeave" });

  await view.update({ ...connecting, n: 1 });
  await advance(10_000);
  await view.update({ ...connecting, n: 2 });
  await advance(14_999);
  expect(view.picture()?.n).toBe(2);
  expect(view.send).not.toHaveBeenCalledWith({ type: "computerLeave" });
  await advance(1);
  expect(view.item("phone-computer-state").props.children).toBe("Can't reach it");
  expect(view.send).toHaveBeenCalledWith({ type: "computerLeave" });

  await act(() => view.item("phone-computer-retry").props.onPress({ nativeEvent: {} }));
  expect(view.send).toHaveBeenLastCalledWith({ type: "computerShow", key: taskKey });
  await view.update({ ...live, n: 3 });
  await act(() => view.picture()!.onFrame(3));
  await advance(15_000);
  expect(view.item("phone-computer-state").props.children).toBe("Awake");
});

it.each(["watching", "back", "background"])(
  "F-661: %s stops input as it happens, before the host confirms",
  async (action) => {
    vi.mocked(selectionAsync).mockClear();
    const view = await mount(live);
    await act(() => view.picture()!.onFrame(1));
    await act(() => view.item("phone-computer-open").props.onPress({ nativeEvent: {} }));
    expect(selectionAsync).not.toHaveBeenCalled();
    await view.update({ ...live, n: 2, control: true });
    await act(() => view.picture()!.onFrame(2));
    expect(selectionAsync).toHaveBeenCalledTimes(1);
    const picture = view.picture()!;
    expect(picture.control).toBe(true);
    expect(picture.allowWrite(2)).toBe(true);
    await act(() => {
      if (action === "background") {
        native.app.currentState = "background";
        for (const changed of native.listeners) changed("background");
        expect(view.send).toHaveBeenLastCalledWith({ type: "computerLeave" });
      } else {
        view.item(`phone-computer-${action}`).props.onPress({ nativeEvent: {} });
        expect(view.send).toHaveBeenLastCalledWith({ type: "desktopControl", control: false });
      }
      expect(picture.allowWrite(2)).toBe(false);
    });
    expect(selectionAsync).toHaveBeenCalledTimes(action === "watching" ? 2 : 1);
  },
);

it("on the engine draws the page with no Computer row and asks for no picture; a gateway still draws it", async () => {
  for (const engine of [false, true]) {
    const send = vi.fn(async (_command: BridgeCommand) => {});
    const state: ClawtrateState = {
      ...initialState,
      connection: {
        ...initialState.connection,
        ...stamp,
        gatewayName: "Studio",
        status: "connected",
        connectedAt: 1,
      },
      discovery: { ...initialState.discovery, tasksRead: { ...stamp, connectedAt: 1 } },
      computer: {
        ...initialComputerState,
        desktop: true,
        panes: {
          [viewer]: { key: taskKey, desktop: { ...noDesktop, status: "off" } } as ComputerPane,
        },
      },
    };
    runtime.value = {
      ...(engine && { engine: true }),
      send,
      client: { store: { get: () => state } },
      session: { computerViewer: () => viewer },
      redact: (text: string) => text,
    };
    let drawn!: ReactTestRenderer;
    await act(async () => {
      drawn = create(
        createElement(TaskComputer, {
          state,
          opened: stamp,
          taskKey,
          onExpanded,
          children: (row, signIn) => createElement("Page", null, row, signIn),
        }),
        { createNodeMock: () => ({ measureLayout: () => {} }) },
      );
    });
    renders.push(drawn);
    expect(drawn.root.findAll((node) => String(node.type) === "Page")).toHaveLength(1);
    const rows = drawn.root.findAll((node) => node.props.testID === "phone-computer-row");
    expect(rows.length > 0).toBe(!engine);
    expect(send.mock.calls.some(([command]) => command.type === "computerShow")).toBe(!engine);
  }
});
