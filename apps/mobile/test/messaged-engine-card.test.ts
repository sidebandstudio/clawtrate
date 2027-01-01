// The sender's "Messaged <bot>" card on iPhone on the engine (#2473): an engine `message_bot` call,
// through the engine client's own fold, as the phone's card says it and draws it. It claims Sent
// and no reply; opened, it shows one quiet line, "The conversation is in <bot>'s task.", and
// "Open in <bot>" to the task the call started, with no empty bubble; VoiceOver hears
// "Messaged <bot>. Sent."; and Raw names the engine's tool and its started task as "Recipient
// task". The gateway's card keeps its words (messaged.test.ts). Every name and text is invented.

import { initialState, selectMessageCards, type Step } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoredEvent, Task } from "../../../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../../../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../../../packages/engine-client/src/fold/transcript.ts";
import { viewKeys, writeView } from "../../../packages/ui/src/actions/view-state.ts";
import { callRaw, NOT_LISTED_LINE } from "../../../packages/ui/src/cards/model.ts";
import { stepRawState } from "../../../packages/ui/src/cards/raw-reads.ts";
import { MessagedCard } from "../src/components/MessagedCard.tsx";
import type { FileOpening } from "../src/components/MessageFiles.tsx";
import { messagedView, type MessagedEnv } from "../src/presentation/messaged.ts";
import type * as MobileRuntime from "../src/runtime.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

const { runtime } = vi.hoisted(() => ({ runtime: vi.fn() }));
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Keyboard: { dismiss: () => {}, addListener: () => ({ remove: () => {} }) },
    StyleSheet: { absoluteFill: {} },
    PanResponder: { create: (panHandlers: object) => ({ panHandlers }) },
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: forwardRef<unknown, object>((props, ref) =>
      createElement("Pressable", { ...props, ref }),
    ),
    Image: "Image",
    Modal: "Modal",
    TextInput: "TextInput",
    Linking: { openURL: async () => {} },
    findNodeHandle: () => null,
    useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1, scale: 3 }),
    ActionSheetIOS: { showActionSheetWithOptions: () => {}, dismissActionSheet: () => {} },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: () => {},
      setAccessibilityFocus: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/host/index.ts", () => ({}));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/runtime.ts", async (load) => ({
  ...(await load<typeof MobileRuntime>()),
  useRuntime: runtime,
}));
const TASK: Task = {
  id: "t1",
  botId: "ada",
  title: "Build server",
  status: "idle",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "person",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: 1,
  updatedAt: 1,
  lastSequence: 0,
};
const BOTS = [
  { id: "ada", name: "Ada" },
  { id: "marlow", name: "Marlow" },
];
const TASKS = { ada: [{ key: "t1" }], marlow: [{ key: "m2" }] };
type Bot = MessagedEnv["bots"][number];
const bot = (id: string, name: string) => ({ id, name, avatar: null }) as unknown as Bot;
const ENV: MessagedEnv = {
  bots: [bot("ada", "Ada"), bot("marlow", "Marlow")],
  bot: bot("ada", "Ada"),
  transcripts: {},
  lost: false,
  listed: (botId, key) => botId === "marlow" && key === "m2",
  approvals: [],
  questions: [],
  redact: (text) => text,
  excerpt: (text) => text,
};

let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: "t1",
  kind,
  occurredAt: sequence,
  payload,
});

/**
 * Ada's task in which its agent's `message_bot` started Marlow's task m2, as the fold reads it,
 * with `more` of the call.
 */
function engineCard(more: Record<string, unknown> = {}) {
  sequence = 0;
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: "t1",
    sequence: 0,
    task: TASK,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const record = applyEvents(empty, [
    event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Ask Marlow",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("item.changed", {
      turnId: "u1",
      itemId: "i1",
      kind: "tool_call",
      status: "completed",
      title: "clawtrate: message_bot",
      detail: "Started a task of Marlow's.",
      startedTaskId: "m2",
      ...more,
    }),
  ]);
  const transcript = transcriptOf("t1", record, 5, undefined, BOTS, TASKS);
  const run = transcript.runs[0]!;
  const step = run.steps[0]!;
  const card = selectMessageCards(transcript, {}).botMessages[0]!;
  return { card, step, run };
}

describe("the engine's Messaged card, as the phone says it (#2473)", () => {
  it("F-119 F-121: Sent, claiming no reply; opened, one line says the conversation is in Marlow's task, with Open in Marlow to the task the call started", () => {
    const { card, step, run } = engineCard();
    expect(step.messaged).toEqual({ botId: "marlow", taskId: "m2" });
    const view = messagedView(card, step, run, ENV);
    expect(view).toMatchObject({
      verb: "Messaged",
      who: { name: "Marlow" },
      first: "",
      state: { word: "Sent" },
      only: "The conversation is in Marlow's task.",
      open: { label: "Open in Marlow", botId: "marlow", key: "m2" },
      message: null,
    });
    expect(JSON.stringify(view)).not.toContain("No reply yet");
  });

  it("is spoken as Messaged Marlow. Sent., with no empty preview between", () => {
    const { card, step, run } = engineCard();
    expect(messagedView(card, step, run, ENV).spoken).toBe("Messaged Marlow. Sent.");
  });

  it("#6331: a run of Marlow's that finished with nothing said reads Finished, and says it finished without a reply", () => {
    for (const status of ["completed", "failed"]) {
      const more = { asked: "Check these.", engineTool: "message_bot", messagedBotId: "marlow" };
      const { card, step, run } = engineCard({ ...more, status, targetEnd: "no-reply" });
      const view = messagedView(card, step, run, ENV);
      expect(view).toMatchObject({
        state: { word: "Finished" },
        spoken: "Messaged Marlow: Check these. Finished.",
        back: { kind: "note", text: "Marlow's run finished without a reply.", error: null },
        open: { label: "Open in Marlow", botId: "marlow", key: "m2" },
      });
      expect(view.only).toBeUndefined();
    }
  });

  it("F-440: Raw names the engine's own tool and its started task as the recipient task; a gateway's record keeps the recipient session", () => {
    const { card, step, run } = engineCard();
    const view = messagedView(card, step, run, ENV);
    if (view.raw.kind !== "call") throw new Error("a call's Raw");
    expect(view.raw.ids).toContainEqual({ label: "Recipient task", value: "m2" });
    const content = callRaw(
      stepRawState(step, new Map(), () => {}),
      view.raw,
      view.raw.ids,
      view.raw.error,
      view.raw.running,
      view.raw.truncated,
    );
    expect(content).toMatchObject({ state: "loaded", tool: "clawtrate: message_bot" });
    // The same card from a step with no engine mark: the gateway's word.
    const gateway: Step = { ...step };
    delete gateway.messaged;
    const fallback = messagedView(card, gateway, run, ENV);
    if (fallback.raw.kind !== "call") throw new Error("a call's Raw");
    expect(fallback.raw.ids).toContainEqual({ label: "Recipient session", value: "m2" });
    expect(fallback.only).toBeUndefined();
  });
});

let drawn: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => drawn?.unmount());
  drawn = undefined;
});

/** The card for `view`, drawn open on the engine: each element by its test id, and all its words. */
async function drawnOpen(
  view: ReturnType<typeof messagedView>,
  stepId: string,
  files?: FileOpening,
) {
  const state = {
    ...initialState,
    connection: { ...initialState.connection, engine: true as const, computer: "Garden Mac" },
  };
  const store = { subscribe: () => () => {}, get: () => state };
  runtime.mockReturnValue({ client: { store }, redact: (text: string) => text, engine: true });
  writeView("t1", viewKeys.call(stepId), true);
  await act(async () => {
    drawn = create(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(MessagedCard, {
          view,
          viewKey: viewKeys.call(stepId),
          taskKey: "t1",
          cards: null,
          held: null,
          column: { above: false, below: false },
          files,
          onDisclosureChange: () => {},
          onOpen: () => {},
        }),
      ),
    );
  });
  const words = (node: { children: unknown[] }): string =>
    node.children
      .map((each) => (typeof each === "string" ? each : words(each as { children: unknown[] })))
      .join("");
  const byId = (id: string) =>
    drawn!.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
  return { byId, words, all: words(drawn!.root as unknown as { children: unknown[] }) };
}

describe("the engine's Messaged card, opened on iPhone (#2473)", () => {
  it("draws the one quiet line and Open in Marlow, with no empty bubble and no line that the record has no text", async () => {
    const { card, step, run } = engineCard();
    const { byId, words, all } = await drawnOpen(messagedView(card, step, run, ENV), card.stepId);
    expect(byId("messaged-body")).toHaveLength(1);
    expect(byId("messaged-note").map(words)).toEqual(["The conversation is in Marlow's task."]);
    expect(byId("messaged-sent")).toHaveLength(0);
    expect(byId("messaged-open")).toHaveLength(1);
    expect(all).not.toContain("This call's record has no message text.");
    expect(all).toContain("Open in Marlow");
  });

  it("#6331: draws that Marlow's run finished without a reply, with Open in Marlow", async () => {
    const { card, step, run } = engineCard({
      ...{ asked: "Check these.", engineTool: "message_bot", messagedBotId: "marlow" },
      targetEnd: "no-reply",
    });
    const { byId, words, all } = await drawnOpen(messagedView(card, step, run, ENV), card.stepId);
    expect(all).toContain("Finished");
    expect(all).toContain("Marlow's run finished without a reply.");
    expect(all).not.toContain("Sent");
    expect(byId("messaged-open").map(words)).toEqual(["Open in Marlow"]);
  });

  it("#4325: lists the files that went with the message, each to open, and only names those that didn't go, with the one that stopped them and why", async () => {
    const file = (name: string) => ({ id: `id-${name}`, name, type: "text/plain", size: 12 });
    const files = [file("notes.txt"), file("plan.txt")];
    const asked = { asked: "Check these.", engineTool: "message_bot" };
    const went = engineCard({ ...asked, askedFiles: files });
    const hiding = { ...ENV, redact: (text: string) => text.replace("notes", "[hidden]") };
    const sent = await drawnOpen(
      messagedView(went.card, went.step, went.run, hiding),
      went.card.stepId,
      { drawnOn: { target: 1, connectedAt: 1, gatewayId: "engine-1" }, canLoad: true },
    );
    expect(sent.byId("bot-file")).toHaveLength(2);
    expect(sent.byId("bot-file-info").every((row) => row.props.disabled !== true)).toBe(true);
    expect(sent.all).toContain("[hidden].txt");
    expect(sent.all).not.toContain("notes.txt");
    await act(async () => drawn?.unmount());

    const stopped = engineCard({
      ...asked,
      status: "failed",
      startedTaskId: undefined,
      engineRefused: true,
      askedBot: "Marlow",
      askedFiles: files.map(({ name }) => ({ name })),
      refusedFiles: { name: "plan.txt", why: "not-there" },
    });
    const refused = await drawnOpen(
      messagedView(stopped.card, stopped.step, stopped.run, ENV),
      stopped.card.stepId,
    );
    expect(refused.byId("bot-file")).toHaveLength(0);
    expect(refused.byId("file-name").map((row) => row.props.accessibilityLabel)).toEqual([
      "notes.txt",
      "plan.txt",
    ]);
    expect(refused.byId("messaged-note").map(refused.words)).toEqual([
      "plan.txt isn't in Ada's folder, so nothing was sent.",
    ]);
  });

  it("says only that the task isn't listed here once this phone no longer lists it: no line that points to it, no Open in, no empty bubble", async () => {
    const { card, step, run } = engineCard();
    const view = messagedView(card, step, run, { ...ENV, listed: () => false });
    const { byId, words, all } = await drawnOpen(view, card.stepId);
    expect(byId("messaged-not-listed").map(words)).toEqual([NOT_LISTED_LINE]);
    expect(byId("messaged-note")).toHaveLength(0);
    expect(all).not.toContain("The conversation is in Marlow's task.");
    expect(byId("messaged-open")).toHaveLength(0);
    expect(byId("messaged-sent")).toHaveLength(0);
    expect(all).not.toContain("This call's record has no message text.");
    // Sent and Raw stay.
    expect(view.state?.word).toBe("Sent");
    expect(byId("messaged-raw-toggle")).toHaveLength(1);
  });

  it("#2318: with no reader for the call's Raw, Raw says it couldn't load what the machine sent", async () => {
    const { card, step, run } = engineCard();
    writeView("t1", `raw:${viewKeys.call(card.stepId)}`, true);
    const { byId, words } = await drawnOpen(messagedView(card, step, run, ENV), card.stepId);
    expect(byId("action-raw").map(words)).toEqual(["Couldn't load what Garden Mac sent."]);
  });
});
