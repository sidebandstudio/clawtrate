// A request to open a web page or to search the web, on iPhone (#4904): the card names the site and
// shows the address, whole in Details, and keeps it once answered. The card is the engine client's
// own fold of a made-up request.
import { initialState } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRequest } from "../../../packages/engine/src/wire/frames.ts";
import { approvalCard } from "../../../packages/engine-client/src/fold/cards.ts";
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

const BOT = { id: "wren", name: "Wren" } as Parameters<typeof ApprovalCard>[0]["bot"];

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
});

/** The card for a request of `tool`, and the text of a part of it by its test id. */
async function drawn(tool: string, prompt: string, answered = false) {
  const request: AgentRequest = {
    id: "a1",
    turnId: "turn-1",
    taskId: "t1",
    kind: "approval",
    prompt,
    action: { kind: "tool", tool, exact: true },
    options: [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
    status: answered ? "answered" : "open",
    answer: answered ? { optionId: "allow_once" } : null,
    createdAt: 1,
  };
  const connection = {
    ...initialState.connection,
    status: "connected" as const,
    engine: true as const,
    canApprove: true,
    canManage: true,
  };
  runtime.mockReturnValue({
    client: { store: { get: () => ({ ...initialState, connection }) } },
    send: async () => {},
    redact: (text: string) => text,
  });
  await act(async () => {
    view = create(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(ApprovalCard, {
          card: approvalCard(request, "wren"),
          bot: BOT,
          taskKey: "t1",
          opened: { gatewayId: "engine-1", target: 1 },
          enabled: true,
          connection,
        }),
      ),
    );
  });
  const named = (id: string) =>
    view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
  return {
    text: (id: string) => named(id).map((node) => [node.props.children].flat().join(""))[0],
    label: (id: string) => named(id)[0]?.props.accessibilityLabel,
    details: () =>
      act(async () => named("approval-details")[0]!.props.onPress({ nativeEvent: {} })),
  };
}

describe("#4904: a web request on iPhone", () => {
  const LONG = `https://example.com/${"a".repeat(400)}/end`;
  const CUT = /^https:\/\/example\.com\/a+…a+\/end$/u;

  it("#4904: the card names the site and shows the address, a long one whole in Details", async () => {
    const card = await drawn("WebFetch", `WebFetch: ${LONG}`);
    expect(card.text("approval-title")).toBe("Open example.com");
    expect(card.text("approval-asked")).toMatch(CUT);
    expect(card.text("approval-call")).toBeUndefined();
    await card.details();
    expect(card.text("approval-call")).toBe(LONG);
  });

  it("#4904: beside one site's name, Always allow says it allows any", async () => {
    const page = await drawn("WebFetch", "WebFetch: https://example.com");
    expect(page.label("approval-always")).toBe("Always allow any site");
    const search = await drawn("WebSearch", "WebSearch: tall beans");
    expect(search.label("approval-always")).toBe("Always allow");
  });

  it("#4904: once answered it keeps the address", async () => {
    expect((await drawn("WebFetch", `WebFetch: ${LONG}`, true)).text("approval-call")).toMatch(CUT);
  });

  it("#4904: a search shows its words, and any other tool's call stays behind Details", async () => {
    const search = await drawn("WebSearch", "WebSearch: tall beans");
    expect(search.text("approval-title")).toBe("Search the web");
    expect(search.text("approval-asked")).toBe("tall beans");
    const skill = await drawn("Skill", "Skill: water");
    expect(skill.text("approval-asked")).toBeUndefined();
    await skill.details();
    expect(skill.text("approval-call")).toBe("Skill: water");
  });
});
