// A bot on View only that asks to control its Mac (#4657), on iPhone: the card the engine client
// folds from a task record as the engine serves it, waiting and settled, in the Mac app's words with
// the name of the bot's own computer, and its row on Home. What the engine does with each answer is
// in packages/engine/test/mac-level.test.ts. Every name is invented.

import {
  initialState,
  type BridgeCommand,
  type ClawtrateState,
  type ConnectionState,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { macControlRequest } from "../../../packages/engine/src/bots/mac-level.ts";
import { type AgentRequest, SETTING_CARD } from "../../../packages/engine/src/wire/frames.ts";
import { fromSnapshot } from "../../../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../../../packages/engine-client/src/fold/transcript.ts";
import { ApprovalCard } from "../src/components/ApprovalCard.tsx";
import { homeWork } from "../src/lists.ts";
import type * as MobileRuntime from "../src/runtime.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { chatRows } from "../src/transcript.ts";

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
const BOT = { id: "wren", name: "Wren" } as Parameters<typeof ApprovalCard>[0]["bot"];
const { requestId, ...ASKED } = macControlRequest("turn-1", "control-1", "Wren");
const TITLE = "Let Wren control Studio?";
const LINE = "Wren could click and type on it, not only look. It asks before it uses Studio again.";

/** The phone's state with the card as `more` says, on an engine whose Mac it may use. */
function stateWith(more: object = {}, connection: Partial<ConnectionState> = {}): ClawtrateState {
  const waits = !("status" in more) || more.status === "open";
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
        status: waits ? "running" : "finished",
        canSteer: false,
        stopRequested: false,
        createdAt: 10,
        startedAt: 11,
        endedAt: waits ? null : 20,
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
        ...ASKED,
        id: requestId,
        taskId: KEY,
        answer: null,
        createdAt: 12,
        ...more,
      } as AgentRequest,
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
      canManage: true,
      engine: true,
      macComputer: true,
      computer: "Studio",
      ...connection,
    },
    discovery: { ...initialState.discovery, status: "ready", tasksRead: now },
    bots: [BOT],
    tasksByBot: {
      wren: [
        { key: KEY, botId: "wren", title: "Garden", status: "waiting", waitingFor: "approval" },
      ] as Task[],
    },
    transcripts: { [KEY]: transcriptOf(KEY, record, 1) },
  };
}

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
});

/** The card drawn on the phone, its words and buttons, and what its presses send. */
async function drawn(held: ClawtrateState) {
  const sent: BridgeCommand[] = [];
  runtime.mockReturnValue({
    client: { store: { get: () => held, subscribe: () => () => {} } },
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
          card: held.transcripts[KEY]!.approvals[0]!,
          bot: BOT,
          taskKey: KEY,
          opened: OPENED,
          enabled: true,
          connection: held.connection,
        }),
      ),
    );
  });
  const all = (test: (props: Record<string, unknown>) => boolean) =>
    view!.root.findAll((node) => typeof node.type === "string" && test(node.props));
  return {
    sent,
    words: () =>
      view!.root
        .findAll((node) => (node.type as unknown) === "Text")
        .map((node) => [node.props.children].flat().join("")),
    buttons: () =>
      all((props) => props.accessibilityRole === "button").map(
        (node) => node.props.accessibilityLabel as string,
      ),
    press: (id: string) =>
      act(async () => all((props) => props.testID === id)[0]!.props.onPress({ nativeEvent: {} })),
  };
}

describe("#4657: a bot's card for control of its Mac, on iPhone", () => {
  it.each([
    ["Allow", "approval-approve", "allow-once"],
    ["Don't allow", "approval-deny", "deny"],
  ])(
    "#4657: asked, it says on the card that the bot could click and type, and %s sends that answer",
    async (_, id, decision) => {
      const card = await drawn(stateWith());
      expect(card.words()).toEqual(expect.arrayContaining([TITLE, LINE]));
      expect(card.words().join(" ")).not.toContain("Get more access");
      // Nothing of it stands behind Details.
      expect(card.buttons()).toEqual(["Allow", "Don't allow"]);
      await card.press(id);
      expect(card.sent).toMatchObject([
        { type: "resolveApproval", key: KEY, approvalId: expect.any(String), decision },
      ]);
    },
  );

  it.each([
    ["the engine offers its Mac to no phone", { macComputer: false }],
    ["the phone may not change bots", { scopes: ["read", "operate"], canManage: false }],
  ])("#4657: where %s, it can only decline, and reads who may allow it", async (_, connection) => {
    const card = await drawn(stateWith({}, connection as Partial<ConnectionState>));
    expect(card.words()).toEqual(
      expect.arrayContaining([
        TITLE,
        "Only someone who can change Wren's Mac access can allow this.",
      ]),
    );
    expect(card.buttons()).toEqual(["Don't allow"]);
  });

  it.each([
    [
      "given",
      "Allowed",
      "Wren was allowed to control Studio. It still had to ask before its next use.",
      {
        status: "answered",
        answer: { optionId: "give_control" },
        action: { kind: "access", macControl: "given" },
      },
    ],
    [
      "kept",
      "Denied",
      "Wren stayed on View only.",
      { status: "answered", answer: { optionId: "decline" } },
    ],
    [
      "closed because the level changed",
      "Closed",
      "This card changed nothing.",
      { status: "closed" },
    ],
    [
      "allowed, but the level changed first",
      "Closed",
      "This card changed nothing.",
      { status: "answered", answer: { optionId: "give_control" } },
    ],
  ])("#4657: %s, it reads %s and what the record holds", async (_, tag, says, more) => {
    const card = await drawn(stateWith(more));
    expect(card.words()).toEqual([tag, says]);
    expect(card.buttons()).toEqual([]);
  });

  it("#4657: its row on Home names what it asks for too", () => {
    expect(homeWork(stateWith(), {}, new Map()).needs).toMatchObject([
      { badge: "Approval", preview: TITLE },
    ]);
  });
});

describe("#3873: a bot's change of whether it asks before it uses its Mac, on iPhone", () => {
  const REACH = "In all its chats and routines, until you turn it off.";
  const ASKS = {
    id: `${SETTING_CARD}uses-mac:wren:1`,
    prompt: `Let Wren use this Mac without asking?\n${REACH}`,
    options: [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
    action: undefined,
    status: "open",
  };
  const NAMED = `Let Wren use Studio without asking?\n${REACH}`;

  it("#3873: its card and its row on Home name the bot's Mac, never this Mac", async () => {
    const held = stateWith(ASKS);
    const card = await drawn(held);
    expect(card.words()).toContain(NAMED);
    expect(card.words().join(" ")).not.toContain("this Mac");
    expect(card.buttons()).toEqual(["Allow", "Don't allow"]);
    expect(homeWork(held, {}, new Map()).needs).toMatchObject([{ preview: NAMED }]);
  });

  it("#3873: once allowed it is Allowed, not only once", async () => {
    const card = await drawn(
      stateWith({ ...ASKS, status: "answered", answer: { optionId: "allow_once" } }),
    );
    expect(card.words()).toContain("Allowed");
    expect(card.words().join(" ")).not.toContain("Allowed once");
  });

  it("#3873: its line in the chat names the Mac too, and another setting's line is left as it is", () => {
    const said = "Wren may use this Mac without asking.";
    const held = stateWith(ASKS);
    const transcript = held.transcripts[KEY]!;
    const line = (setting: string) => ({
      ...transcript,
      items: [
        {
          id: "line",
          role: "system",
          blocks: [{ kind: "text", text: said }],
          settingChange: { changeId: "c1", setting, undone: false, replaced: false },
        } as unknown as Transcript["items"][number],
      ],
    });
    const rows = (setting: string) =>
      chatRows(
        held.tasksByBot.wren![0]!,
        line(setting),
        "Wren",
        20,
        { connected: true, closed: false },
        undefined,
        { mac: "Studio" },
      ).filter((row) => row.kind === "event");
    expect(rows("uses-mac")).toMatchObject([{ text: "Wren may use Studio without asking." }]);
    expect(rows("new-bots-start")).toMatchObject([{ text: said }]);
  });
});
