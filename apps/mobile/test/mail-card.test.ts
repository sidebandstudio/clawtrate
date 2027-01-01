// An email a bot asks to send (#4108), on iPhone: the card the engine client folds from a task record
// as the engine serves it to a paired phone. The phone is never the person who connected the
// account, so it offers no Send. Declining sends nothing, so while the email waits it offers Don't
// send. What the engine does with each answer is in packages/engine/test/google-send.test.ts.
// Every name and address is invented.

import { initialState, type BridgeCommand, type ClawtrateState } from "@clawtrate/core";
import { OutcomeUnknownError } from "@clawtrate/engine-client";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MailSend } from "../../../packages/engine/src/wire/frames.ts";
import { fromSnapshot } from "../../../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../../../packages/engine-client/src/fold/transcript.ts";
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

const KEY = "t1";
const OPENED = { gatewayId: "engine-1", target: 1 };
const FROM = "desk@example.com";
const MAIL: MailSend = {
  from: FROM,
  to: ["ferry@example.com"],
  cc: [],
  bcc: [],
  subject: "Ferry times",
  body: "The ferry leaves at six.",
  digest: "5f".repeat(32),
  state: "waiting",
};
const BOT = { id: "wren", name: "Wren" } as Parameters<typeof ApprovalCard>[0]["bot"];

/** The phone's state, on an engine on `computer`, with one email card as `status` and `state` say. */
function stateWith(status: string, state: MailSend["state"], computer?: string): ClawtrateState {
  const record = fromSnapshot({
    t: "task.snapshot",
    taskId: KEY,
    sequence: 3,
    task: { id: KEY, botId: "wren" },
    messages: [],
    turns: [
      {
        id: "turn-1",
        taskId: KEY,
        messageId: "m1",
        status: "running",
        canSteer: false,
        stopRequested: false,
        createdAt: 10,
        startedAt: 11,
        endedAt: null,
        failureKind: null,
        failureMessage: null,
        resetsAt: null,
        stopReason: null,
        handed: true,
      },
    ],
    items: [],
    requests: [
      {
        id: "mail-1",
        taskId: KEY,
        turnId: "turn-1",
        kind: "approval",
        prompt: `Send this email from ${FROM}?`,
        options: [
          { id: "send", label: "Send" },
          { id: "decline", label: "Don't send" },
        ],
        status,
        answer: null,
        createdAt: 12,
        action: { kind: "access", mail: { ...MAIL, state } },
      },
    ],
    earlier: false,
  } as unknown as Parameters<typeof fromSnapshot>[0]);
  const now = { ...OPENED, connectedAt: 5 };
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...now,
      status: "connected",
      scopes: ["read", "operate", "manage"],
      canOperate: true,
      canApprove: true,
      engine: true,
      ...(computer === undefined ? {} : { computer }),
    },
    discovery: { ...initialState.discovery, tasksRead: now },
    transcripts: { [KEY]: transcriptOf(KEY, record, 1) },
  };
}

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
});

/** The card drawn on the phone, its words, and what its presses send. */
async function drawn(
  status: string,
  state: MailSend["state"],
  computer?: string,
  refused?: string | Error,
  noDeviceMark = false,
) {
  const held = stateWith(status, state, computer);
  if (noDeviceMark) held.connection.noDeviceMark = true;
  const card = held.transcripts[KEY]!.approvals[0]!;
  const sent: BridgeCommand[] = [];
  runtime.mockReturnValue({
    client: { store: { get: () => held, subscribe: () => () => {} } },
    send: async (command: BridgeCommand) => {
      sent.push(command);
      if (refused !== undefined) throw refused instanceof Error ? refused : new Error(refused);
    },
    redact: (text: string) => text,
    engine: true,
  });
  const element = (shown: typeof card) =>
    createElement(
      ThemeContext.Provider,
      { value: themeFor("dark") },
      createElement(ApprovalCard, {
        card: shown,
        bot: BOT,
        taskKey: KEY,
        opened: OPENED,
        enabled: true,
        connection: held.connection,
      }),
    );
  await act(async () => {
    view = create(element(card));
  });
  /** The same card, as the engine's record has it next. */
  const becomes = (nextStatus: string, nextState: MailSend["state"]) =>
    act(async () =>
      view!.update(
        element(stateWith(nextStatus, nextState, computer).transcripts[KEY]!.approvals[0]!),
      ),
    );
  const alerts = () =>
    view!.root.findAll(
      (node) => typeof node.type === "string" && node.props.accessibilityRole === "alert",
    );
  const byId = (id: string) =>
    view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
  const text = (id: string) => {
    const [node] = byId(id);
    return node === undefined ? undefined : [node.props.children].flat().join("");
  };
  const press = (id: string) => act(async () => byId(id)[0]!.props.onPress({ nativeEvent: {} }));
  const labels = () =>
    view!.root
      .findAll((node) => typeof node.type === "string" && node.props.accessibilityRole === "button")
      .map((node) => node.props.accessibilityLabel as string);
  return { sent, press, byId, text, labels, becomes, alerts };
}

describe("#4108: an email to approve on iPhone", () => {
  it("#9081: a phone with no way to mark it still offers only Don't send", async () => {
    const { text, labels } = await drawn("open", "waiting", "Studio", undefined, true);
    expect(text("mail-line")).toBe(
      `Only the person who connected ${FROM} can send this email. No device can be marked as yours on Studio yet.`,
    );
    expect(labels()).toEqual(["Don't send"]);
  });

  it("#4108: while the email waits, the phone offers Don't send alone, which declines it and names no email", async () => {
    const { sent, press, text, labels } = await drawn("open", "waiting", "Studio");
    expect(text("mail-title")).toBe("Waiting for approval");
    expect(text("mail-line")).toBe(
      `Clawtrate on Studio, where ${FROM} was connected, can send this email.`,
    );
    expect(labels()).toEqual(["Don't send"]);
    await press("mail-decline");
    expect(sent).toEqual([
      {
        type: "resolveApproval",
        key: KEY,
        approvalId: expect.any(String),
        decision: "deny",
        expiresInDays: null,
        shownDigest: null,
      },
    ]);
  });

  it("#4108: with the computer's name unknown, the phone says this bot's computer", async () => {
    const { text } = await drawn("open", "waiting");
    expect(text("mail-line")).toBe(
      `Clawtrate on this bot's computer, where ${FROM} was connected, can send this email.`,
    );
  });

  it("#4108: a press whose answer was lost says so only while the email still waits", async () => {
    const { press, text, alerts, becomes } = await drawn(
      "open",
      "waiting",
      "Studio",
      "The connection closed.",
    );
    await press("mail-decline");
    expect(alerts()).toHaveLength(1);
    await becomes("answered", "declined");
    expect(text("mail-line")).toBe("It was declined.");
    expect(alerts()).toEqual([]);
  });

  it("#4177: a Don't send whose answer was lost says it may not have gone through, as on the desktop", async () => {
    const { press, alerts } = await drawn("open", "waiting", "Studio", new OutcomeUnknownError());
    await press("mail-decline");
    expect(alerts().map((node) => [node.props.children].flat().join(""))).toEqual([
      "This may not have gone through.",
    ]);
  });

  it("#4348: a card the engine's restart closed unanswered reads Not sent, with nothing to press", async () => {
    // As the engine serves it once it starts again: the turn not taken up yet, the request closed,
    // its email still as it was when nobody answered it.
    const { text, labels } = await drawn("closed", "waiting", "Studio");
    expect(text("mail-title")).toBe("Not sent");
    expect(text("mail-line")).toBe("The request ended before anyone approved it.");
    expect(labels()).toEqual([]);
  });

  it("#4108: once the email no longer waits, the phone offers nothing", async () => {
    for (const [status, state] of [
      ["answered", "sending"],
      ["answered", "declined"],
      ["dismissed", "waiting"],
    ] as const) {
      const { byId, labels } = await drawn(status, state, "Studio");
      expect(byId("mail-decline")).toEqual([]);
      expect(labels()).toEqual([]);
      await act(async () => view?.unmount());
      view = undefined;
    }
  });
});
