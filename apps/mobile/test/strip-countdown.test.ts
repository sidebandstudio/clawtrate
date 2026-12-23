import { initialState, type ClawtrateState } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { StatusStrip } from "../src/components/Strip.tsx";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";

vi.mock("react-native", () => ({
  View: "View",
  Text: "Text",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  Settings: { get: () => undefined, set: () => {} },
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  AccessibilityInfo: {
    announceForAccessibility: () => {},
    announceForAccessibilityWithOptions: () => {},
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => true,
  },
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

const runtime = { send: async () => {}, redact: (text: string) => text } as unknown as Runtime;

const strip = (connection: Partial<ClawtrateState["connection"]>) =>
  createElement(
    RuntimeContext.Provider,
    { value: runtime },
    createElement(StatusStrip, {
      state: { ...initialState, connection: { ...initialState.connection, ...connection } },
      taskKey: null,
    }),
  );

let rendered: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => rendered?.unmount());
  rendered = undefined;
  vi.useRealTimers();
});

it("#5020: a countdown that starts long after the chat opened counts from now", async () => {
  vi.useFakeTimers();
  await act(async () => {
    rendered = create(strip({ status: "connected", gatewayName: "studio" }));
  });
  vi.advanceTimersByTime(20_000);
  await act(async () =>
    rendered!.update(
      strip({ status: "reconnecting", gatewayName: "studio", retryAt: Date.now() + 1_000 }),
    ),
  );
  expect(rendered!.root.findByProps({ testID: "status-strip-text" }).props.accessibilityLabel).toBe(
    "Reconnecting to studio in 1s · showing saved messages",
  );
});
