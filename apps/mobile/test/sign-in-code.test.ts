// Subscriptions on the iPhone: back from the sign-in page with its code, while the app is still
// reconnecting after the browser was in front.

import { initialState, type ClawtrateState, type EngineAgent } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { Providers } from "../src/screens/Providers.tsx";

const runtime = vi.hoisted(() => vi.fn());
vi.mock("../src/runtime.ts", () => ({ useRuntime: runtime }));
vi.mock("../src/host/index.ts", () => ({}));
vi.mock("../src/screens/SelectText.tsx", () => ({ copyAndSay: async () => {} }));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  AccessibilityInfo: {
    announceForAccessibility: () => {},
    announceForAccessibilityWithOptions: () => {},
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => false,
  },
  ActionSheetIOS: { showActionSheetWithOptions: () => {}, dismissActionSheet: () => {} },
  Alert: { alert: () => {} },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  Linking: { openURL: async () => {} },
  Modal: "Modal",
  Pressable: "Pressable",
  RefreshControl: "RefreshControl",
  ScrollView: "ScrollView",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useColorScheme: () => "light",
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("@expo/ui/swift-ui", () => ({ RNHostView: "RNHostView" }));

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

/** Your Claude plan signed out, its sign-in started, its page open and the code pasted. */
async function codePasted() {
  let state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      gatewayId: "garden",
      target: 1,
      connectedAt: 3,
      engine: true,
      computer: "Garden Mac",
      status: "connected",
      canManage: true,
      canOperate: true,
    },
    accounts: {
      ...initialState.accounts,
      status: "ready",
      accounts: [
        {
          ...{ id: "claude:claude", provider: "claude", label: null, title: "Your Claude plan" },
          ...{ kind: "subscription", made: null, type: null, status: "missing", expiresAt: null },
          ...{ keptBy: null, logoutSupported: false },
        } as never,
      ],
    },
    engineAgents: [
      { agent: "claude", state: "not-signed-in", canSignIn: true } as EngineAgent,
      { agent: "codex", state: "not-signed-in", canSignIn: true } as EngineAgent,
    ],
  };
  const send = vi.fn(async (command: { type: string }): Promise<unknown> =>
    command.type === "signInAgent"
      ? {
          ...{ result: "started", id: "s1", way: "paste", expiresAt: Date.now() + 600_000 },
          url: "https://sign-in.example.invalid/start",
        }
      : undefined,
  );
  runtime.mockReturnValue({
    client: { store: { get: () => state, subscribe: () => () => {} } },
    send,
    redact: (text: string) => text,
    redactExcerpt: (text: string) => text,
    generation: 1,
  });
  const draw = () =>
    createElement(Providers, {
      ...{ state, now: 0, onOpenBot: () => {}, contentStyle: {} },
      ...{ rename: null, onRename: () => {} },
    });
  await act(async () => {
    renderer = create(draw());
  });
  const host = (id: string) =>
    renderer!.root.find((node) => typeof node.type === "string" && node.props.testID === id);
  const connection = (status: "connected" | "reconnecting") =>
    act(async () => {
      state = { ...state, connection: { ...state.connection, status } };
      renderer!.update(draw());
    });
  const press = (id: string) =>
    act(async () => {
      const { disabled, onPress } = host(id).props;
      if (!disabled) onPress({ nativeEvent: {} });
    });
  const codes = () =>
    send.mock.calls.filter(([command]) => command.type === "sendAgentSignInCode").length;
  return { host, connection, press, codes };
}

it("#9421: Sign in beside a pasted code can't be pressed while the app is reconnecting", async () => {
  const { host, connection, press, codes } = await codePasted();
  await press("providers-sign-in-start-claude");
  await connection("reconnecting");
  await act(async () => host("setup-paste").props.onChangeText("code-123"));
  expect(host("setup-send").props.disabled).toBe(true);
  await connection("connected");
  expect(host("setup-send").props.disabled).toBe(false);
  await press("setup-send");
  expect(codes()).toBe(1);
});

it("#9421: the Sign in that starts it can't be pressed then, and the pasted code goes once connected", async () => {
  const { host, connection, press, codes } = await codePasted();
  await connection("reconnecting");
  expect(host("providers-sign-in-start-claude").props.disabled).toBe(true);
  await connection("connected");
  await press("providers-sign-in-start-claude");
  await act(async () => host("setup-paste").props.onChangeText("code-123"));
  await press("setup-send");
  expect(codes()).toBe(1);
});
