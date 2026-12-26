// An approval or an email on an engine with more than one person (#5010), on iPhone: the card offers
// only the answers the engine takes from this phone (`you`) and says who can (`canAnswer`), in the
// desktop's words. With one person the engine sends none of it, or it allows, and the card is as it
// was. Each card is the engine client's own fold of a made-up request; every name is invented.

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
const FROM = "desk@example.com";
const MAIL = {
  from: FROM,
  to: ["ferry@example.com"],
  cc: [],
  bcc: [],
  subject: "Ferry times",
  body: "The ferry leaves at six.",
  digest: "5f".repeat(32),
  state: "waiting" as const,
};
/** What the engine says of people on an open request. */
type People = Pick<AgentRequest, "you" | "canAnswer" | "ownerOnly" | "byOwner">;

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
});

/** The card on a phone of the engine on Studio: its buttons, and the text of a part by its test id. */
async function drawn(people: People, mail = false) {
  const request: AgentRequest = {
    id: "a1",
    turnId: "turn-1",
    taskId: "t1",
    kind: "approval",
    prompt: mail ? `Send this email from ${FROM}?` : "Skill: water",
    action: mail ? { kind: "access", mail: MAIL } : { kind: "tool", tool: "Skill", exact: true },
    options: [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
    status: "open",
    answer: null,
    createdAt: 1,
    ...people,
  };
  return drawnOf(request);
}

/** `drawn`, of a request as the engine sends it. */
async function drawnOf(request: AgentRequest) {
  const connection = {
    ...initialState.connection,
    status: "connected" as const,
    engine: true as const,
    scopes: ["read", "operate", "manage"],
    canApprove: true,
    canManage: true,
    computer: "Studio",
  };
  const state = { ...initialState, connection };
  runtime.mockReturnValue({
    client: { store: { get: () => state, subscribe: () => () => {} } },
    send: async () => {},
    redact: (text: string) => text,
    engine: true,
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
    /** The answers it offers, without Details. */
    buttons: () =>
      view!.root
        .findAll(
          (node) =>
            typeof node.type === "string" &&
            node.props.accessibilityRole === "button" &&
            node.props.testID !== "approval-details",
        )
        .map((node) => node.props.accessibilityLabel as string),
  };
}

const BOTH = { answer: true, decline: true };
const NO_YES = { answer: false, decline: true };
const NEITHER = { answer: false, decline: false };

describe("#5010: a card this iPhone may not decide", () => {
  it("#5010: an approval offers Allow and Don't allow only where the engine takes them and says who can, and with one person as before", async () => {
    const asked: [People, string[], string | undefined][] = [
      [{}, ["Allow once", "Always allow", "Don't allow"], undefined],
      [{ you: BOTH }, ["Allow once", "Always allow", "Don't allow"], undefined],
      [
        { you: NO_YES, canAnswer: [{ owner: true, name: "Ada" }, { name: "Sam" }] },
        ["Don't allow"],
        "Only a Manager or the owner can allow this.",
      ],
      [{ you: NO_YES, canAnswer: [{ name: "Sam" }] }, ["Don't allow"], "Only Sam can allow this."],
      [
        { ownerOnly: true, you: NO_YES, canAnswer: [{ owner: true }] },
        ["Don't allow"],
        "Only the owner can allow this.",
      ],
      [
        { byOwner: true, you: NO_YES },
        ["Don't allow"],
        "Only the owner can allow this. If that's you, use Clawtrate on Studio, or mark this device as yours there.",
      ],
      [{ you: NEITHER, canAnswer: [{ owner: true, name: "Ada" }] }, [], "Only Ada can allow this."],
    ];
    const shown = [];
    for (const [people] of asked) {
      const card = await drawn(people);
      shown.push([people, card.buttons(), card.text("approval-who")]);
    }
    expect(shown).toEqual(asked);
  });

  it("#5010: an email offers Don't send only where the engine takes it and says who can send it, and with one person as before", async () => {
    const before = `Only Clawtrate on Studio, where ${FROM} was connected, can send this email.`;
    const asked: [People, string[], string][] = [
      [{}, ["Don't send"], before],
      // The owner's own phone, and one the engine would take a Send from, which the phone doesn't offer.
      [
        { you: NO_YES, canAnswer: [{ owner: true, name: "Ada", you: true }] },
        ["Don't send"],
        before,
      ],
      [{ you: BOTH }, ["Don't send"], before],
      [
        { you: NEITHER, canAnswer: [{ owner: true, name: "Ada" }] },
        [],
        "Only Ada can send this email.",
      ],
      [{ you: NO_YES }, ["Don't send"], before],
    ];
    const shown = [];
    for (const [people] of asked) {
      const card = await drawn(people, true);
      shown.push([people, card.buttons(), card.text("mail-line")]);
    }
    expect(shown).toEqual(asked);
  });
});

describe("#3617: an email from someone else's account on iPhone", () => {
  const asked = "Robin was asked about an email.";

  it.each([
    ["sending", "Sending…", asked],
    ["sent", "Sent", asked],
    ["not-sent", "Not sent", asked],
    ["unconfirmed", "Not confirmed", `${asked} Gmail didn't say whether it went.`],
  ] as const)(
    "#3617: one that is %s says how it ended and who was asked, with nothing to press",
    async (mailState, title, line) => {
      const card = await drawnOf({
        id: "a1",
        turnId: "turn-1",
        taskId: "t1",
        kind: "approval",
        prompt: asked,
        options: [{ id: "decline", label: "Don't send" }],
        status: "answered",
        answer: { optionId: "allow_once" },
        createdAt: 1,
        mailState,
      });
      expect([card.text("mail-title"), card.text("mail-line")]).toEqual([title, line]);
      expect(card.buttons()).toEqual([]);
    },
  );
});
