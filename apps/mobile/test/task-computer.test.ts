import { type BridgeCommand, type ClawtrateState, type DesktopPane } from "@clawtrate/core";
import { initialComputerState, type ComputerPane } from "../../../packages/core/src/computer.ts";
import { initialState } from "../../../packages/core/src/types.ts";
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
vi.mock("../src/components/ui.tsx", () => ({ Button: "Button", Txt: "Txt" }));
vi.mock("../src/components/icons.tsx", () => ({ KeyboardIcon: "KeyboardIcon" }));
vi.mock("../src/theme/index.ts", () => ({
  useTheme: () => ({ c: {}, scheme: "dark" }),
  FONTS: {},
  S: {},
  TOUCH: {},
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0 }),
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
      ComponentProps<typeof DesktopPicture> | undefined;
  return {
    send,
    update,
    picture,
    item: (id: string) => drawn!.root.findByProps({ testID: id }),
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
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

it("F-655: a silent observer has its own first-frame deadline and can be retried", async () => {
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
  "F-656: %s stops input as it happens, before the host confirms",
  async (action) => {
    const view = await mount(live);
    await act(() => view.picture()!.onFrame(1));
    await act(() => view.item("phone-computer-open").props.onPress({ nativeEvent: {} }));
    await view.update({ ...live, n: 2, control: true });
    await act(() => view.picture()!.onFrame(2));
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
  },
);
