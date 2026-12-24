// A draft a bot asks to save in Gmail (#5153), on iPhone: the whole draft on the card, from the
// engine's own request as the engine client folds it, the words that say a yes saves it and sends
// nothing, and the yes and the no. The desktop's card is in packages/ui/test/save-draft-card.test.ts.
// Every address is at example.com.

import { initialState, type BridgeCommand, type ClawtrateState } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approvalCard } from "../../../packages/engine-client/src/fold/cards.ts";
import type { AgentRequest, DraftSave } from "../../../packages/engine/src/wire/frames.ts";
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
      announceForAccessibilityWithOptions: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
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
const DRAFT: DraftSave = {
  from: "desk@example.com",
  to: ["ferry@example.com", "harbour.office@example.com"],
  cc: ["dock@example.com"],
  subject: "Berths for Monday",
  body: "Hello,\n\nThe quay is free from nine.\n\nOtto",
};
const request = (change: Partial<AgentRequest> = {}): AgentRequest => ({
  id: "r1",
  turnId: "u1",
  taskId: "t1",
  kind: "approval",
  prompt: `Save gmail draft: ${DRAFT.from}`,
  options: [
    { id: "allow_once", label: "Allow" },
    { id: "decline", label: "Decline" },
  ],
  status: "open",
  answer: null,
  createdAt: 1,
  action: { kind: "access", draft: DRAFT },
  ...change,
});

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
});

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

/**
 * The card of `asked`, with `change`, on a phone that may answer it and change settings, and what its
 * presses send.
 */
async function drawn(asked: AgentRequest, change: Partial<ReturnType<typeof approvalCard>> = {}) {
  const sent: BridgeCommand[] = [];
  const now = { ...OPENED, connectedAt: 5 };
  const state = {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...now,
      status: "connected",
      canOperate: true,
      canApprove: true,
      canManage: true,
      engine: true,
    },
    discovery: { ...initialState.discovery, tasksRead: now },
  } as ClawtrateState;
  runtime.mockReturnValue({
    client: { store: { get: () => state, subscribe: () => () => {} } },
    send: async (command: BridgeCommand) => void sent.push(command),
    redact: (text: string) => text,
    engine: true,
  });
  await act(async () => {
    view = create(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(ApprovalCard, {
          card: { ...approvalCard(asked, "otto"), ...change },
          bot: { id: "otto", name: "Otto" } as Parameters<typeof ApprovalCard>[0]["bot"],
          taskKey: "t1",
          opened: OPENED,
          enabled: true,
          connection: state.connection,
        }),
      ),
    );
  });
  const all = () => view!.root.findAll((node) => typeof node.type === "string");
  const byId = (id: string) => all().filter((node) => node.props.testID === id);
  return {
    sent,
    byId,
    text: () => view!.root.findAll((node) => String(node.type) === "Text").map(textOf),
    buttons: () =>
      all()
        .filter((node) => node.props.accessibilityRole === "button")
        .map((node) => node.props.accessibilityLabel as string),
    press: (id: string) => act(async () => byId(id)[0]!.props.onPress({ nativeEvent: {} })),
  };
}

describe("#5191: a Gmail draft to approve on iPhone", () => {
  it("#5191: the waiting card shows each field of the draft whole and says it isn't sent", async () => {
    const card = await drawn(request());
    expect(textOf(card.byId("approval-title")[0]!)).toBe("Save this draft?");
    expect(textOf(card.byId("approval-reason")[0]!)).toBe(
      "Otto asks to save it to the Gmail drafts of desk@example.com. It isn't sent.",
    );
    const text = card.text();
    for (const [label, value] of [
      ["From", DRAFT.from],
      ["To", DRAFT.to.join(", ")],
      ["Cc", DRAFT.cc.join(", ")],
    ])
      expect(text).toEqual(expect.arrayContaining([label, value]));
    expect(text).toEqual(expect.arrayContaining([DRAFT.subject, DRAFT.body]));
    expect(text).not.toContain("Bcc");
  });

  it("#5191: Save draft allows it once, and Don't save declines it", async () => {
    const card = await drawn(request());
    expect(card.buttons()).toEqual(["Save draft", "Don't save"]);
    await card.press("approval-approve");
    await card.press("approval-deny");
    expect(card.sent).toMatchObject([
      { type: "resolveApproval", approvalId: "u1:r1", decision: "allow-once" },
      { type: "resolveApproval", approvalId: "u1:r1", decision: "deny" },
    ]);
  });

  it("#5191: a draft waiting to be saved offers no Always allow, even when the engine offers it", async () => {
    const card = await drawn(request(), {
      allowedDecisions: ["allow-once", "allow-always", "deny"],
    });
    expect(card.buttons()).toEqual(["Save draft", "Don't save"]);
  });

  it("#5191: once answered, the draft can still be read inside the card, with nothing to press", async () => {
    const card = await drawn(
      request({ status: "answered", answer: { optionId: "allow_once" }, answeredAt: 2 }),
    );
    expect(card.byId("approval-folded")).toHaveLength(1);
    expect(card.buttons()).toEqual([]);
    expect(card.text()).toEqual(expect.arrayContaining([DRAFT.from, DRAFT.subject, DRAFT.body]));
  });
});
