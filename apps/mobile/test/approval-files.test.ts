// The card a bot asks with before it sends another bot files (#4325), on iPhone: it lists each file by
// name and size over Allow, from the engine's own request as the engine client folds it.

import { initialState, type BridgeCommand, type ClawtrateState } from "@clawtrate/core";
import { createElement } from "react";
import { AccessibilityInfo } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approvalCard } from "../../../packages/engine-client/src/fold/cards.ts";
import type { AgentRequest } from "../../../packages/engine/src/wire/frames.ts";
import { ApprovalCard } from "../src/components/ApprovalCard.tsx";
import type * as MobileRuntime from "../src/runtime.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

const { runtime } = vi.hoisted(() => ({ runtime: vi.fn() }));
vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Text: "Text",
    Pressable: forwardRef<unknown, object>((props, ref) =>
      createElement("Pressable", { ...props, ref }),
    ),
    useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1, scale: 3 }),
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("expo-haptics", () => ({
  notificationAsync: async () => {},
  NotificationFeedbackType: { Success: "success", Warning: "warning" },
}));
vi.mock("../src/host/index.ts", () => ({}));
// Only the question card, whose frame these cards share, draws Markdown.
vi.mock("../src/components/Markdown.tsx", () => ({}));
vi.mock("../src/runtime.ts", async (load) => ({
  ...(await load<typeof MobileRuntime>()),
  useRuntime: runtime,
}));

const OPENED = { gatewayId: "engine-1", target: 1 };
const request: AgentRequest = {
  id: "r1",
  turnId: "u1",
  taskId: "t1",
  kind: "approval",
  prompt: "Message Fern with 3 files: Check these.",
  options: [
    { id: "accept", label: "Allow" },
    { id: "decline", label: "Decline" },
  ],
  status: "open",
  answer: null,
  createdAt: 1,
  files: [
    { name: "report.pdf", size: 2_411_724 },
    { name: "budget.xlsx", size: 48_640 },
    { name: "notes.txt", size: 12 },
  ],
};

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
});

const CONNECTED = { ...OPENED, connectedAt: 5 };
const state = {
  ...initialState,
  connection: {
    ...initialState.connection,
    ...CONNECTED,
    status: "connected",
    canOperate: true,
    canApprove: true,
    engine: true,
  },
  discovery: { ...initialState.discovery, tasksRead: CONNECTED },
} as ClawtrateState;

/** The card, with the parts drawn for it. */
async function draw(send: (command: BridgeCommand) => Promise<void>) {
  runtime.mockReturnValue({
    client: { store: { get: () => state, subscribe: () => () => {} } },
    send,
    redact: (text: string) => text,
    engine: true,
  });
  await act(async () => {
    view = create(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(ApprovalCard, {
          card: approvalCard(request, "nova"),
          bot: { id: "nova", name: "Nova" } as Parameters<typeof ApprovalCard>[0]["bot"],
          taskKey: "t1",
          opened: OPENED,
          enabled: true,
          connection: state.connection,
        }),
      ),
    );
  });
  return view!.root.findAll((node) => typeof node.type === "string");
}

it("#8954: VoiceOver hears why an answer to an approval didn't go", async () => {
  const said = vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
  said.mockClear();
  const drawn = await draw(async () => {
    throw new Error("The connection closed.");
  });
  expect(said).not.toHaveBeenCalled();
  const allow = drawn.find((node) => node.props.testID === "approval-approve")!;
  await act(async () => allow.props.onPress({ nativeEvent: {} }));
  expect(said.mock.calls).toEqual([["The connection closed.", { queue: true }]]);
});

describe("#4325: a card that asks to send files, on iPhone", () => {
  it("#4325: it lists every file by name and size above Allow, and Allow answers it", async () => {
    const sent: BridgeCommand[] = [];
    const drawn = await draw(async (command) => void sent.push(command));
    const at = (id: string) => drawn.findIndex((node) => node.props.testID === id);
    expect(
      drawn
        .filter((node) => node.props.testID === "file-name")
        .map((node) => node.props.accessibilityLabel as string),
    ).toEqual(["report.pdf, 2.3 MB", "budget.xlsx, 48 KB", "notes.txt, 12 B"]);
    expect(at("file-names")).toBeLessThan(at("approval-approve"));
    await act(async () => drawn[at("approval-approve")]!.props.onPress({ nativeEvent: {} }));
    expect(sent).toMatchObject([{ type: "resolveApproval", decision: "allow-once" }]);
  });
});
