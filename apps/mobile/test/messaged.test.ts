// Messages between bots on iPhone (#58): the sender's Messaged card and the recipient's "Message
// from" card. Their words and states, apart from how they are drawn (presentation/messaged.ts,
// over runs written as core keeps them), where "Open in <bot>" goes and what Back does then
// (src/navigation.ts); then the real chat drawn from core's state (fixtures/plain-state.ts), the
// history written as core keeps it. React Native's
// components are host elements that keep their props; the system's sheet is a list of the sheets
// asked for, and the clipboard a list of what was put on it. Every name and text is invented.

import {
  AttachmentStore,
  emptyActivity,
  MAX_INTER_SESSION_CHARS,
  type Bot,
  type BridgeCommand,
  type ClawtrateState,
  type ExchangePlace,
  type ExchangeRead,
  type InterSessionMessage,
  type LinkedRun,
  type Run,
  type Step,
  type Task,
  type TaskActivity,
  type TranscriptBlock,
  type TranscriptItem,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connected, plainClient, type PlainClient } from "./fixtures/plain-state.ts";
import { run, said, stepText, toolStep, transcript } from "./fixtures/run-model.ts";
import { memoryStorage, sleep, until } from "./fixtures/waits.ts";
import { CUT_WORDS } from "../../../packages/ui/src/message-words.ts";
import { callRaw, NOT_LISTED_LINE } from "../../../packages/ui/src/cards/model.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import type { OpenTarget } from "../src/components/MessagedCard.tsx";
import type * as StripModule from "../src/components/Strip.tsx";
import { createDrafts } from "../src/drafts.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";

import { rawShown } from "../src/presentation/action-details.ts";
import {
  createSameView,
  isMessagedStep,
  messagedCards,
  messagedKey,
  messagedView,
  rawToCopy,
  receivedView,
  type MessagedEnv,
  routineView,
} from "../src/presentation/messaged.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { DARK, LIGHT } from "../src/theme/tokens.ts";
import { chatRows } from "../src/transcript.ts";

type Sheet = {
  options: { title?: string; options: string[]; cancelButtonIndex?: number };
  choose: (index: number) => void;
};
const native = vi.hoisted(() => ({
  window: { width: 390, height: 844, fontScale: 1, scale: 3 },
  announced: [] as string[],
  sheets: [] as Sheet[],
  copied: [] as string[],
  preview: vi.fn(async () => "closed"),
  file: vi.fn(),
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    Modal: "Modal",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    Keyboard: { addListener: () => ({ remove: () => {} }), metrics: () => undefined },
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => native.window,
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => {},
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibility: (words: string) => native.announced.push(words),
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
      sendAccessibilityEvent: () => {},
      setAccessibilityFocus: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
    findNodeHandle: () => null,
  };
});
vi.mock("expo-clipboard", () => ({
  setStringAsync: async (text: string) => {
    native.copied.push(text);
    return true;
  },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  SafeAreaView: "SafeAreaView",
}));
vi.mock("@legendapp/list/keyboard", async () =>
  (await import("./legend-list-native.ts")).legendListKeyboard(),
);
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

/** A credential the gateway echoes back: never shown, spoken nor copied. */
const SECRET = "device-token-5d1e8a3c";
const redact = (text: string) => text.replaceAll(SECRET, REDACTED);
/** Every character percent-encoded, as an address can carry it. */
const encoded = (text: string) =>
  [...text].map((ch) => `%${ch.charCodeAt(0).toString(16).padStart(2, "0")}`).join("");
/** An address that carries the credential percent-encoded. */
const ADDRESS = `https://example.com/plan?t=${encoded(SECRET)}`;
const AT = 1_800_000_000_000;
const bot = (id: string, name: string): Bot => ({
  id,
  name,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
});
const OTTO = bot("otto", "Otto");
const MARLOW = bot("marlow", "Marlow");
const PIP = bot("pip", "Pip");
const BOTS = [OTTO, MARLOW, PIP];
const MARLOW_KEY = "agent:marlow:route";
const PIP_KEY = "agent:pip:main";
const task = (botId: string, key: string, title: string): Task => ({
  key,
  botId,
  sessionId: null,
  title,
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: false,
});
const MESSAGE = `Could you look over the plan?\nMy token is ${SECRET}`;
const REPLY = `Looks sound. Keep ${SECRET} out of it.`;

// The sender's run, as core keeps it --------------------------------------------------------

/**
 * A run of the sender's that sent one message with `sessions_send`, and the call's result with
 * its details, if it returned.
 */
function sent(details: Record<string, unknown> | null, args: object = {}): TaskActivity {
  const called = { sessionKey: MARLOW_KEY, message: MESSAGE, ...args };
  const failed = details?.status === "error";
  const answer = details && JSON.stringify(details);
  const step = toolStep("c1", "sessions_send", {
    title: "Sessions Send",
    startedAt: AT + 1,
    argsText: stepText(JSON.stringify(called, null, 2)),
    args: called,
    raw: {
      source: "live",
      runId: "run-s",
      call: { phase: "start", name: "sessions_send", toolCallId: "c1", args: called },
      result: details && {
        phase: "result",
        name: "sessions_send",
        toolCallId: "c1",
        isError: failed,
        result: { content: [{ type: "text", text: answer }], details },
      },
    },
    ...(answer && {
      status: failed ? "failed" : "done",
      endedAt: AT + 2,
      result: stepText(answer),
      error: failed ? answer : null,
      details,
    }),
  });
  return { ...emptyActivity, runs: [run("run-s", { startedAt: AT, steps: [step] })] };
}
const linked = (state: LinkedRun["state"], hasAnswer = false): Record<string, LinkedRun> => ({
  "run-r": {
    id: "run-r",
    sessionKey: MARLOW_KEY,
    state,
    outcomeKnown: true,
    hasAnswer,
    startedAt: AT,
    endedAt: null,
  },
});
const select = (
  activity: TaskActivity,
  linkedRuns: Record<string, LinkedRun> = {},
  previous?: ReturnType<typeof messagedCards>,
) =>
  messagedCards(
    { runs: activity.runs, approvals: activity.approvals, linkedRuns, interSession: [] },
    previous,
  );
const ENV: MessagedEnv = {
  bots: BOTS,
  bot: OTTO,
  transcripts: {},
  lost: false,
  listed: () => true,
  approvals: [],
  questions: [],
  redact,
  excerpt: redact,
};
/** The sender's card for the one message, as its view says it. */
function viewOf(activity: TaskActivity, linkedRuns = {}, env: Partial<MessagedEnv> = {}) {
  const card = select(activity, linkedRuns).botMessages[0]!;
  const run = activity.runs[0]!;
  return messagedView(card, run.steps[0], run, { ...ENV, ...env });
}

beforeEach(() => {
  native.window = { width: 390, height: 844, fontScale: 1, scale: 3 };
  native.announced = [];
  native.sheets = [];
  native.copied = [];
  scroll.scrollTo.mockClear();
  scroll.scrollToEnd.mockClear();
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
});
afterEach(() => vi.unstubAllGlobals());

describe("a message between bots, as its card says it on iPhone (#58)", () => {
  it("F-119 F-439: a sessions_send whose payload came with the task is its card; one whose payload didn't stays its action's line", () => {
    const step = sent({ status: "ok", reply: "Yes." }).runs[0]!.steps[0]!;
    expect(step.raw).not.toBeNull();
    expect(isMessagedStep(step)).toBe(true);
    expect(isMessagedStep({ ...step, raw: null })).toBe(false);
    expect(isMessagedStep({ ...step, toolName: "read" } as Step)).toBe(false);
  });

  it("#5781 #5802: a card reads Raw of its own run's call, and keeps its open state by its run and call", () => {
    expect(viewOf(sent({ status: "ok", reply: "Yes." })).raw).toMatchObject({
      kind: "call",
      stepId: "tool:c1",
      runId: "run-s",
    });
    const key = (runId: string) => messagedKey({ kind: "messaged", callId: "c1", runId });
    expect(key("run-s")).not.toBe(key("run-t"));
  });

  it("F-122: folded, the card says Messaged, the recipient, the message's first line and the state, starting at Call started; its name is the line in full; every word scrubbed", () => {
    const started = viewOf(sent(null));
    expect(started).toMatchObject({
      verb: "Messaged",
      who: { id: "marlow", name: "Marlow" },
      first: "Could you look over the plan?",
      state: { word: "Call started", mark: "sending" },
      spoken: "Messaged Marlow: Could you look over the plan? Call started.",
    });
    const replied = viewOf(
      sent({ status: "ok", runId: "run-r", sessionKey: MARLOW_KEY, reply: REPLY }),
    );
    expect(replied.state).toEqual({ mark: "check", word: "Replied", tone: "accent" });
    expect(replied.spoken).toBe("Messaged Marlow: Could you look over the plan? Replied.");
    expect(JSON.stringify(replied)).not.toContain(SECRET);
    expect(replied.message).toBe(`Could you look over the plan?\nMy token is ${REDACTED}`);
  });

  it("F-122 F-434 F-469: the state is the one section 10's table gives for what the recipient's run did", () => {
    const accepted = sent({ status: "accepted", runId: "run-r", sessionKey: MARLOW_KEY });
    const word = (runs: Record<string, LinkedRun>) => viewOf(accepted, runs).state?.word;
    expect(word({})).toBe("Sent");
    expect(word(linked("running"))).toBe("Working");
    expect(word(linked("waiting"))).toBe("Recipient waiting");
    expect(word(linked("completed", true))).toBe("Finished");
    expect(word(linked("stopped"))).toBe("Recipient stopped");
    expect(word(linked("failed"))).toBe("Recipient failed");
    const waited = sent({ status: "ok", runId: "run-r", sessionKey: MARLOW_KEY });
    expect(viewOf(waited, linked("completed")).state?.word).toBe("No reply yet");
    expect(viewOf(sent({ status: "forbidden", error: "Not allowed" })).state?.word).toBe(
      "Blocked by policy",
    );
  });

  it("F-435: a state never moves back, and a card that didn't change is the same object, so it alone isn't drawn again", () => {
    const accepted = sent({ status: "accepted", runId: "run-r", sessionKey: MARLOW_KEY });
    const working = select(accepted, linked("running"));
    expect(working.botMessages[0]!.state).toBe("working");
    // The recipient's run is no longer seen: from the facts alone the card would read Sent.
    expect(select(accepted, {}).botMessages[0]!.state).toBe("sent");
    const kept = select(accepted, {}, working);
    expect(kept.botMessages[0]!.state).toBe("working");
    expect(kept.botMessages[0]).toBe(working.botMessages[0]);
    // A terminal state never changes.
    const stopped = select(accepted, linked("stopped"), working);
    expect(select(accepted, linked("running"), stopped).botMessages[0]!.state).toBe(
      "recipient-stopped",
    );
  });

  it("F-123 F-438: open, what was sent with when it was asked for, then the reply with its time, or the recipient's live status where this phone holds its task", () => {
    const replied = viewOf(
      sent({ status: "ok", runId: "run-r", sessionKey: MARLOW_KEY, reply: REPLY }),
    );
    expect(replied.sent).toMatchObject({ who: { name: "Otto" }, verb: "sent" });
    expect(replied.sent.text).toBe(`Could you look over the plan?\nMy token is ${REDACTED}`);
    expect(replied.sent.at).not.toBe("");
    expect(replied.back).toMatchObject({
      kind: "reply",
      who: { name: "Marlow" },
      text: `Looks sound. Keep ${REDACTED} out of it.`,
    });
    // Before the call returned nothing says it went: the bot only asked to send it.
    expect(viewOf(sent(null)).sent.verb).toBe("asked to send");
    const accepted = sent({ status: "accepted", runId: "run-r", sessionKey: MARLOW_KEY });
    const live = {
      [MARLOW_KEY]: {
        runs: [
          {
            id: "run-r",
            steps: [{ status: "running", title: "Reading the house log" }],
          } as unknown as Run,
        ],
      },
    };
    expect(viewOf(accepted, linked("running"), { transcripts: live }).back).toMatchObject({
      kind: "live",
      who: { name: "Marlow" },
      phrase: "Reading the house log",
    });
    expect(viewOf(accepted, linked("running")).back).toMatchObject({ phrase: "Working" });
    // While the connection is lost, live work is what was last seen.
    const lost = viewOf(accepted, linked("running"), { transcripts: live, lost: true });
    expect(lost.state?.word).toBe("Last seen working");
    // Said as it is shown: VoiceOver's name and the sheet's title read from it.
    expect(lost.spoken).toBe("Messaged Marlow: Could you look over the plan? Last seen working.");
    expect(lost.back).toMatchObject({ phrase: "Last seen reading the house log" });
    // A recipient's failure, in the desktop's words, and its reason scrubbed.
    const failed = viewOf(sent({ status: "error", error: `Bad ${SECRET}` }));
    expect(failed.back).toMatchObject({
      kind: "note",
      text: "The call failed.",
      error: `Bad ${REDACTED}`,
    });
  });

  it("F-124: Open in goes to the task the send's result named, for a task this phone lists; else the card says what the desktop's says; a recipient named only in the arguments has none", () => {
    const named = sent({ status: "ok", runId: "run-r", sessionKey: MARLOW_KEY, reply: "Yes." });
    expect(viewOf(named).open).toEqual({
      label: "Open in Marlow",
      spoken: "Open this message in Marlow's task",
      botId: "marlow",
      key: MARLOW_KEY,
      runId: "run-r",
    });
    expect(viewOf(named, {}, { listed: () => false }).open).toEqual({ line: NOT_LISTED_LINE });
    // Its task may still be on its way.
    expect(viewOf(named, {}, { listed: () => null }).open).toBeNull();
    expect(NOT_LISTED_LINE).toBe(
      "This task is not in the task list here, so it can't be opened from this card.",
    );
    expect(viewOf(sent(null)).open).toBeNull();
  });

  it("F-427: a card naming only a known bot opens its main conversation", () => {
    const key = "agent:marlow:main";
    const env = {
      listed: () => false,
      mainKey: (id: string) => (id === "marlow" ? key : null),
    };
    const named = sent(
      { status: "ok", runId: "unnamed-run" },
      { agentId: "marlow", sessionKey: null },
    );
    expect(viewOf(named, {}, env).open).toEqual({
      label: "Open in Marlow",
      spoken: "Open this message in Marlow's conversation",
      botId: "marlow",
      key,
      runId: null,
    });
    expect(
      viewOf(sent({ status: "ok" }, { agentId: "missing", sessionKey: null }), {}, env).open,
    ).toBeNull();
    expect(
      viewOf(
        sent({ status: "ok" }, { agentId: "marlow", label: "A task", sessionKey: null }),
        {},
        env,
      ).open,
    ).toBeNull();
  });

  it("F-125 F-437 F-469: a message that started a run here is its Message from card with that run's state; one that started none is a line", () => {
    const message: InterSessionMessage = {
      itemId: "i1:0",
      text: `Please check the route\nand ${SECRET}`,
      sourceSessionKey: "agent:otto:plans",
      sourceTool: "sessions_send",
      senderLabel: null,
      senderAgentId: null,
      timestamp: AT,
    };
    const run = (state: Run["state"]) =>
      ({ id: "run-x", state, outcomeKnown: true, error: null, pendingCards: [] }) as unknown as Run;
    const env = { ...ENV, bot: MARLOW };
    const working = receivedView(message, run("running"), env);
    expect(working).toMatchObject({
      verb: "Message from",
      who: { id: "otto", name: "Otto" },
      first: "Please check the route",
      state: { word: "Working" },
      spoken: "Message from Otto: Please check the route Working.",
      back: null,
      open: { label: "Open in Otto", botId: "otto", key: "agent:otto:plans", runId: null },
    });
    expect(JSON.stringify(working)).not.toContain(SECRET);
    // Queued behind a turn still running: it hasn't started, so no note says how it ended.
    expect(receivedView(message, run("queued"), env)).toMatchObject({
      state: { word: "Queued" },
      spoken: "Message from Otto: Please check the route Queued.",
      back: null,
    });
    expect(receivedView(message, run("completed"), env).back).toMatchObject({
      name: "Marlow",
      text: "This run has finished.",
    });
    expect(receivedView(message, run("stopped"), env).state?.word).toBe("Stopped");
    // Waiting on a question of that run: the note says it is below.
    const question = { id: "q1", runId: "run-x", status: "pending" } as never;
    expect(receivedView(message, run("waiting"), { ...env, questions: [question] })).toMatchObject({
      state: { word: "Waiting for you" },
      back: { text: "Marlow asked you a question below." },
    });
    const line = receivedView(message, undefined, env);
    expect(line).toMatchObject({ verb: "Message from", state: null, first: "", open: null });
    expect(line.spoken).toBe("Message from Otto");
  });

  it("#3617: the card of a message whose run waits for someone else says whom, in its state and its note; one that waits for you reads as before", () => {
    const message: InterSessionMessage = {
      itemId: "i1:0",
      text: "Please check the route",
      sourceSessionKey: "agent:otto:plans",
      sourceTool: "sessions_send",
      senderLabel: null,
      senderAgentId: null,
      timestamp: AT,
    };
    const waiting = run("run-x", {
      state: "waiting",
      pendingCards: [{ kind: "question", id: "q1", since: AT }],
    });
    const asked = (you: object, canAnswer?: object[]) => ({
      ...ENV,
      bot: MARLOW,
      questions: [{ id: "q1", runId: "run-x", status: "pending", you, canAnswer } as never],
    });
    const robins = asked({ answer: false, decline: false, team: true }, [{ name: "Robin" }]);
    expect(receivedView(message, waiting, robins)).toMatchObject({
      state: { word: "Waiting for Robin" },
      spoken: "Message from Otto: Please check the route Waiting for Robin.",
      back: { text: "Marlow is waiting for Robin." },
    });
    const yours = asked({ answer: true, decline: true, team: true });
    expect(receivedView(message, waiting, yours)).toMatchObject({
      state: { word: "Waiting for you" },
      spoken: "Message from Otto: Please check the route Waiting for you.",
      back: { text: "Marlow asked you a question below." },
    });
  });

  it("F-440: Copy raw copies Raw as it shows, under its labels, scrubbed: the call, its arguments, its result and its ids", () => {
    const activity = sent({ status: "ok", runId: "run-r", sessionKey: MARLOW_KEY, reply: REPLY });
    const step = activity.runs[0]!.steps[0]!;
    const view = viewOf(activity);
    if (view.raw.kind !== "call") throw new Error("a call's Raw");
    const content = callRaw(
      { state: "available", raw: JSON.parse(redact(JSON.stringify(step.raw))), load: () => {} },
      view.raw,
      view.raw.ids,
      view.raw.error,
      view.raw.running,
      view.raw.truncated,
    );
    const text = rawToCopy(rawShown(content, redact))!;
    expect(text).toContain("Tool: sessions_send");
    expect(text).toContain("Arguments\n{");
    expect(text).toContain("Could you look over the plan?");
    expect(text).toContain(`Recipient session: ${MARLOW_KEY}`);
    expect(text).toContain("Tool call: c1");
    expect(text).not.toContain(SECRET);
    expect(rawToCopy({ state: "loading", text: "Loading" })).toBeNull();
  });

  it("a view that says the same as the last is the same object; one that says something else isn't", () => {
    const frame = createSameView();
    const activity = sent({ status: "ok", reply: "Yes." });
    const first = viewOf(activity);
    const again = viewOf(activity);
    expect(again).not.toBe(first);
    let same = frame();
    expect(same("row", first)).toBe(first);
    expect(same("other row", first)).toBe(first);
    same = frame();
    expect(same("row", again)).toBe(first);
    const other = viewOf(sent({ status: "ok", reply: "No." }));
    expect(same("row", other)).toBe(other);
  });

  it("a card's view is let go once a draw no longer has its row, as its drawn row is", () => {
    const frame = createSameView();
    const activity = sent({ status: "ok", reply: "Yes." });
    const first = viewOf(activity);
    let same = frame();
    same("row", first);
    same("gone", first);
    // A draw without "gone": the next that has it again keeps nothing of it.
    same = frame();
    same("row", first);
    same = frame();
    const again = viewOf(activity);
    expect(same("gone", again)).toBe(again);
    expect(same("row", again)).toBe(first);
  });

  it("every text is scrubbed whole as an action's is before its first line, speech and copy are read from it, an address that carries a credential percent-encoded included; a text core cut loses a piece of one at its edge", () => {
    const secrets = createSecrets();
    secrets.learn("connection", JSON.stringify({ token: SECRET }));
    const env = { redact: secrets.redact, excerpt: secrets.excerpt };
    const view = viewOf(
      sent(
        { status: "ok", runId: "run-r", sessionKey: MARLOW_KEY, reply: `See ${ADDRESS}` },
        {
          message: `Read ${ADDRESS} first\nthen the rest`,
        },
      ),
      {},
      env,
    );
    expect(view.first).toBe(`Read ${REDACTED} first`);
    expect(view.spoken).toBe(`Messaged Marlow: Read ${REDACTED} first Replied.`);
    expect(view.message).toBe(`Read ${REDACTED} first\nthen the rest`);
    expect(view.back).toMatchObject({ text: `See ${REDACTED}` });
    expect(JSON.stringify(view)).not.toContain(encoded(SECRET));
    // A message core cut to its bound, ending in the credential's start.
    const message: InterSessionMessage = {
      itemId: "i1:0",
      text: `Please check the route with ${SECRET.slice(0, 12)}`,
      sourceSessionKey: "agent:otto:plans",
      sourceTool: "sessions_send",
      senderLabel: null,
      senderAgentId: null,
      timestamp: AT,
      cut: ["text"],
    };
    const run = {
      id: "run-x",
      state: "running",
      outcomeKnown: true,
      error: null,
    } as unknown as Run;
    const received = receivedView(message, run, { ...ENV, ...env, bot: MARLOW });
    expect(received.message).toBe(`Please check the route with ${REDACTED}`);
    expect(received.spoken).not.toContain(SECRET.slice(0, 12));
    // Offline, said as it is shown.
    expect(receivedView(message, run, { ...ENV, ...env, lost: true }).spoken).toMatch(
      /Last seen working\.$/,
    );
  });

  it("#4853: a credential written with marks inside it is scrubbed from the folded line and what VoiceOver says, for a message sent, one received and a routine's", () => {
    const run = {
      id: "run-x",
      state: "completed",
      outcomeKnown: true,
      error: null,
    } as unknown as Run;
    for (const marked of [SECRET.replaceAll("-", "\\-"), `dev**ice**${SECRET.slice(6)}`]) {
      const text = `Use ${marked} today`;
      const message: InterSessionMessage = {
        ...{ itemId: "i1:0", text, sourceSessionKey: "agent:otto:plans", timestamp: AT },
        ...{ sourceTool: "sessions_send", senderLabel: null, senderAgentId: null },
      };
      const blocks = [{ kind: "text", text }];
      const routine = {
        id: "r1",
        role: "user",
        blocks,
        timestamp: AT,
      } as unknown as TranscriptItem;
      for (const view of [
        viewOf(sent({ status: "ok", runId: "run-r", sessionKey: MARLOW_KEY }, { message: text })),
        receivedView(message, run, { ...ENV, bot: MARLOW }),
        routineView(routine, run, { ...ENV, bot: MARLOW }),
      ]) {
        expect(view.first).toBe(`Use ${REDACTED} today`);
        expect(view.spoken).toContain(`Use ${REDACTED} today`);
        expect(view.spoken).not.toContain(SECRET);
      }
    }
  });
});

// The chat, drawn --------------------------------------------------------------------------

/** A task's history as core keeps it: its rows, its finished turns and its messages from bots. */
type Earlier = {
  items: TranscriptItem[];
  runs: Run[];
  interSession?: InterSessionMessage[];
};
/** A call in a bot's message, with its result. */
const call = (callId: string, name: string, args: object, result: string): TranscriptBlock => ({
  kind: "tool-call",
  callId,
  name,
  argumentsText: JSON.stringify(args, null, 2),
  result: { isError: false, text: result },
});
/** The step of a call in run-0, as its history row gave it, its result returned at `at`. */
const ran = (
  callId: string,
  name: string,
  title: string,
  args: Record<string, unknown>,
  result: string,
  at: number,
  details: Record<string, unknown> | null = null,
) =>
  toolStep(callId, name, {
    title,
    status: "done",
    startedAt: AT + 2000,
    endedAt: at,
    argsText: stepText(JSON.stringify(args, null, 2)),
    args,
    result: stepText(result),
    details,
    rowTimes: true,
    raw: {
      source: "history",
      runId: "run-0",
      call: { type: "toolCall", id: callId, name, arguments: args },
      result: {
        role: "toolResult",
        toolCallId: callId,
        toolName: name,
        content: [{ type: "text", text: result }],
        ...(details && { details }),
        isError: false,
        timestamp: at,
      },
    },
  });
/** A finished turn of `id`, which began at `anchor`. */
const finished = (id: string, anchor: string, fields: Partial<Run> = {}) =>
  run(id, { state: "completed", origin: "history", anchorItemId: anchor, ...fields });
/** Otto's words in a message of their own. */
const words = (text: string, messageId: string, more: object = {}): TranscriptBlock => ({
  kind: "text",
  text,
  messageId,
  ...more,
});
const ASKED_MARLOW = (message: string) => ({ agentId: "marlow", message, timeoutSeconds: 180 });
const MARLOW_ANSWER = JSON.stringify({
  status: "ok",
  runId: "run-r",
  sessionKey: MARLOW_KEY,
  reply: REPLY,
});
const ASKED_PIP = { agentId: "pip", message: "Draw the route.", timeoutSeconds: 0 };
const PIP_ANSWER = JSON.stringify({ status: "accepted", runId: "run-p", sessionKey: PIP_KEY });
/**
 * Otto reads the plan, asks Marlow with `message` and waits for the reply, and hands Pip a part
 * without waiting.
 */
function sentHistory(message = MESSAGE): Earlier {
  return {
    items: [
      said("user", "u1:0", "Get the plan checked", { timestamp: AT, messageId: "u1" }),
      said(
        "assistant",
        "a1:1",
        [
          call("c1", "read", { path: "plan.md" }, "the plan"),
          call("c2", "sessions_send", ASKED_MARLOW(message), MARLOW_ANSWER),
          call("c3", "sessions_send", ASKED_PIP, PIP_ANSWER),
          words("Marlow replied.", "a2"),
        ],
        { timestamp: AT + 2000, runId: "run-0", messageId: "a2" },
      ),
    ],
    runs: [
      finished("run-0", "u1:0", {
        startedAt: AT + 2000,
        endedAt: AT + 6000,
        textComplete: true,
        outcomeKnown: false,
        steps: [
          ran("c1", "read", "Read", { path: "plan.md" }, "the plan", AT + 3000),
          ran(
            "c2",
            "sessions_send",
            "Sessions Send",
            ASKED_MARLOW(message),
            MARLOW_ANSWER,
            AT + 4000,
            {
              sessionKey: MARLOW_KEY,
            },
          ),
          ran("c3", "sessions_send", "Sessions Send", ASKED_PIP, PIP_ANSWER, AT + 5000, {
            sessionKey: PIP_KEY,
          }),
        ],
      }),
    ],
  };
}
const SENT = sentHistory();
/** A message that came from another bot's task with `sessions_send`. */
const from = (
  itemId: string,
  text: string,
  source: string,
  senderLabel: string,
  timestamp: number,
): InterSessionMessage => ({
  itemId,
  text,
  sourceSessionKey: source,
  sourceTool: "sessions_send",
  senderLabel,
  senderAgentId: null,
  timestamp,
});
/**
 * In Marlow's task: Otto's message, which started a run, and one from Pip that started none,
 * with `otto` and `pip` their words.
 */
function receivedHistory(otto = "Please check the route", pip = "Here is the map."): Earlier {
  /** As core keeps a message from another task: whole in its row, cut in its card's text. */
  const kept = (message: InterSessionMessage) =>
    message.text.length > MAX_INTER_SESSION_CHARS
      ? { ...message, text: message.text.slice(0, MAX_INTER_SESSION_CHARS - 2), cut: ["text"] }
      : message;
  return {
    items: [
      said("user", "i1:0", otto, { timestamp: AT, messageId: "i1", idempotencyKey: "run-x:user" }),
      said("assistant", "a1:1", [words("The route is fine.", "a1")], {
        timestamp: AT + 1000,
        runId: "run-x",
        messageId: "a1",
      }),
      said("assistant", "p1:2", [words(pip, "p1")], {
        timestamp: AT + 2000,
        runless: true,
        messageId: "p1",
      }),
    ],
    runs: [
      finished("run-x", "i1:0", {
        startedAt: AT + 1000,
        endedAt: AT + 1000,
        textComplete: true,
        anchorKeyed: true,
        answeredInHistory: true,
      }),
    ],
    interSession: [
      kept(from("i1:0", otto, "agent:otto:plans", "Otto", AT)),
      kept(from("p1:2", pip, PIP_KEY, "Pip", AT + 2000)),
    ],
  };
}
const RECEIVED = receivedHistory();

let tasks = 0;
async function chatOn(history: Earlier, botId = "otto") {
  const key = `agent:${botId}:task-${(tasks += 1)}`;
  const client = plainClient(
    connected({
      transcripts: {
        [key]: transcript(key, history.items, {
          runs: history.runs,
          interSession: history.interSession ?? [],
        }),
      },
    }),
  );
  return { client, task: task(botId, key, "Plans") };
}

const scroll = { scrollTo: vi.fn(), scrollToEnd: vi.fn(), cancelScroll: vi.fn() };
const createNodeMock = (element: ReactElement) => (element.type === "ScrollView" ? scroll : null);

type Screen = {
  listed?: Task[];
  dark?: boolean;
  onTasks?: () => void;
  backLabel?: string;
  covered?: boolean;
  arrive?: { runId: string } | null;
  at?: { messageId: string; said: string; query: string } | null;
};
type Drawn = {
  renderer: ReactTestRenderer;
  opens: OpenTarget[];
  reads: number;
  update: (screen: Screen) => Promise<void>;
};

/** The chat of a task, drawn from the client's state as it changes, with Otto, Marlow and Pip. */
async function draw(
  client: PlainClient,
  shown: Task,
  me: Bot,
  screen: Screen = {},
  read?: (command: ReadExchange) => Promise<ExchangeRead>,
): Promise<Drawn> {
  const runtime = {
    client,
    engine: client.state.connection.engine,
    previews: { open: native.preview },
    send: async (command: BridgeCommand) => {
      if (command.type === "readExchange") return read?.(command);
      if (command.type === "readChatFile") {
        native.file(command);
        return {
          status: "content",
          mimeType: "text/plain",
          bytes: 2,
          transfer: { id: null, chunks: 1, data: "T0s=" },
        };
      }
      if (command.type === "readHistoryItem")
        return (
          client.state.transcripts[command.key]?.items.find((item) => item.id === command.itemId) ??
          null
        );
    },
    redact,
    redactExcerpt: redact,
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
      read: async () => "",
      remove: () => {},
    }),
  } as unknown as Runtime;
  const drawn: Drawn = { renderer: null!, opens: [], reads: 0, update: async () => {} };
  const shape = (state: ClawtrateState, listed: Task[]): ClawtrateState => {
    const tasksByBot: Record<string, Task[]> = { [shown.botId]: [shown] };
    for (const each of listed) tasksByBot[each.botId] = [...(tasksByBot[each.botId] ?? []), each];
    return { ...state, bots: BOTS, tasksByBot };
  };
  function Live({
    listed = [],
    covered = false,
    arrive = null,
    at = null,
    onTasks,
    backLabel,
  }: Screen) {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Chat, {
      state: shape(live, listed),
      bot: me,
      task: shown,
      now: AT,
      onBack: () => {},
      onRead: () => void (drawn.reads += 1),
      onOpenTask: (target: OpenTarget) => void drawn.opens.push(target),
      covered,
      arrive,
      at,
      onTasks,
      ...(backLabel ? { backLabel } : {}),
    });
  }
  const tree = (each: Screen) =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        ThemeContext.Provider,
        { value: themeFor(each.dark ? "dark" : "light") },
        createElement(Live, each),
      ),
    );
  await act(async () => {
    drawn.renderer = create(tree(screen), { createNodeMock });
  });
  drawn.update = (next) => act(async () => drawn.renderer.update(tree(next)));
  if (!shown.isMain)
    for (const line of all(drawn, "run-line"))
      if (line.props.accessibilityState?.expanded === false) await press(line);
  return drawn;
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const all = (drawn: Drawn, id: string, within: ReactTestInstance = drawn.renderer.root) =>
  within.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (drawn: Drawn, id: string, within?: ReactTestInstance) => {
  const found = all(drawn, id, within);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const settle = (check: () => boolean) => act(() => until(check));
/** The line of the card VoiceOver reads starting with these words. */
const card = (drawn: Drawn, words: string) => {
  const found = all(drawn, "messaged-toggle").filter((node) =>
    (node.props.accessibilityLabel as string).startsWith(words),
  );
  expect(found, words).toHaveLength(1);
  return found[0]!;
};
const shell = (line: ReactTestInstance) => line.parent!;
const isOpen = (line: ReactTestInstance) =>
  (line.props.accessibilityState as { expanded: boolean }).expanded;
async function hold(line: ReactTestInstance) {
  await act(async () => {
    line.props.onPressIn({ nativeEvent: {} });
    line.props.onLongPress({ nativeEvent: {} });
  });
}
async function choose(label: string) {
  const last = native.sheets.at(-1)!;
  const index = last.options.options.indexOf(label);
  expect(index, label).toBeGreaterThanOrEqual(0);
  await act(async () => last.choose(index));
}
function shownWords(drawn: Drawn): string {
  const labels = drawn.renderer.root
    .findAll((node) => typeof node.props.accessibilityLabel === "string")
    .map((node) => node.props.accessibilityLabel as string);
  return [textOf(drawn.renderer.root), ...labels].join("\n");
}
const styleOf = (node: ReactTestInstance): Record<string, unknown> => {
  const style = node.props.style as unknown;
  const drawn =
    typeof style === "function" ? (style as (s: object) => unknown)({ pressed: false }) : style;
  return Object.assign({}, ...([drawn] as unknown[]).flat(4).filter(Boolean)) as Record<
    string,
    unknown
  >;
};
async function scrolled(drawn: Drawn, y: number, content: number) {
  await act(async () => {
    const view = one(drawn, "transcript");
    view.props.onLayout({ nativeEvent: { layout: { width: 390, height: 700 } } });
    view.props.onContentSizeChange(390, content);
    view.props.onScroll({
      nativeEvent: {
        contentOffset: { y },
        contentSize: { height: content },
        layoutMeasurement: { height: 700 },
      },
    });
  });
}
async function grows(drawn: Drawn, content: number) {
  await act(async () => {
    one(drawn, "transcript").props.onContentSizeChange(390, content);
    await sleep(5);
  });
}
const MARLOW_TASK = task("marlow", MARLOW_KEY, "Route");

type ReadExchange = Extract<BridgeCommand, { type: "readExchange" }>;
const place = { at: AT, n: 4 };
const page = (
  ids: string,
  earlier: ExchangePlace | null = null,
): Extract<ExchangeRead, { status: "page" }> => ({
  status: "page",
  asked: 2,
  earlier,
  messages: [...ids].map((id, i) => ({
    id,
    text: id,
    botId: i % 2 ? "marlow" : "otto",
    at: AT + i,
    taskKey: MARLOW_KEY,
    files: [],
  })),
});

async function exchangeChat(read: (command: ReadExchange) => Promise<ExchangeRead>, me = OTTO) {
  const history = sentHistory();
  history.runs[0]!.steps[1]!.messaged = {
    taskId: MARLOW_KEY,
    botId: "marlow",
    asked: "Check the plan.",
  };
  const { client, task } = await chatOn(history);
  client.store.update((state) => ({
    ...state,
    connection: { ...state.connection, engine: true, computer: "Garden Mac" },
  }));
  const drawn = await draw(client, task, me, { dark: true }, read);
  const toggle = () => press(card(drawn, "Messaged Marlow"));
  const open = () => press(one(drawn, "open-exchange"));
  const screen = () => one(drawn, "exchange");
  const back = () => press(one(drawn, "back", screen()));
  const messages = () =>
    screen()
      .findAll((node) => String(node.type) === "Markdown")
      .map((node) => node.props.text);
  const signal = () =>
    act(async () =>
      client.run(task.key, "run-0", (run) => ({
        ...run,
        steps: [
          ...run.steps,
          toolStep(`next-${run.steps.length}`, "sessions_send", { messaged: { botId: "marlow" } }),
        ],
      })),
    );
  return { client, task, drawn, toggle, open, screen, back, messages, signal };
}

it("#8489: an exchange an older computer can't list offers Update there beside its line, only to who may update it", async () => {
  let answer: ExchangeRead = { status: "unsupported" };
  const { client, drawn, toggle, open, screen, signal } = await exchangeChat(async () => answer);
  const may = (canManage: boolean) =>
    act(async () =>
      client.store.update((state) => ({
        ...state,
        connection: { ...state.connection, canManage },
      })),
    );
  await may(false);
  await toggle();
  await settle(() => shownWords(drawn).includes("Update Clawtrate on Garden Mac"));
  expect(all(drawn, "engine-update-here")).toHaveLength(0);
  await may(true);
  await press(card(drawn, "Messaged Marlow"));
  await press(card(drawn, "Messaged Marlow"));
  await settle(() => all(drawn, "engine-update-here").length === 1);
  await press(one(drawn, "engine-update-here"));
  expect(all(drawn, "engine-update-sheet")).toHaveLength(1);
  await press(one(drawn, "engine-update-close"));
  expect(all(drawn, "engine-update-sheet")).toHaveLength(0);
  answer = page("ab");
  await signal();
  await settle(() => all(drawn, "open-exchange").length === 1);
  await open();
  answer = { status: "unsupported" };
  await signal();
  await settle(() => all(drawn, "engine-update-here", screen()).length === 1);
});

it("#8197: selectable exchange text, writer labels, notes and file names hide encoded credentials", async () => {
  const hidden = encoded(SECRET);
  const answer = page("ab");
  answer.messages[0]!.text = "Run `" + hidden + "`";
  answer.messages[1]!.text = "Start " + hidden;
  answer.messages[1]!.cut = true;
  answer.messages[1]!.files = [
    { artifactId: "plan", name: hidden + ".txt", mimeType: "text/plain", sizeBytes: 2 },
  ];
  const { client, drawn, toggle, open, screen, messages } = await exchangeChat(
    async () => answer,
    bot("otto", "Otto " + hidden),
  );
  await toggle();
  await open();
  expect(messages()).toEqual([`Run ${REDACTED}`, `Start ${REDACTED}`]);
  expect(all(drawn, "exchange-writer")[0]!.props.accessibilityLabel).toContain(`Otto ${REDACTED}`);
  expect(one(drawn, "bot-file-info").props.accessibilityLabel).not.toContain(hidden);
  await act(async () =>
    client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, status: "reconnecting", computer: "Garden " + hidden },
    })),
  );
  expect(textOf(screen())).toContain(`Not connected to Garden ${REDACTED}`);
  expect(textOf(screen())).not.toContain(hidden);
});

it("#8197: slow newest and catch-up reads finish through bursts of changes with one follow-up", async () => {
  const first = Promise.withResolvers<ExchangeRead>();
  const middle = Promise.withResolvers<ExchangeRead>();
  const newest = vi
    .fn<() => Promise<ExchangeRead>>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(page("ef", place))
    .mockResolvedValue(page("fg", place));
  const { toggle, open, signal, messages } = await exchangeChat(async ({ startedKey, before }) =>
    startedKey ? page("ab") : before ? middle.promise : newest(),
  );
  await toggle();
  await open();
  for (let i = 0; i < 5; i++) await signal();
  await act(async () => first.resolve(page("ab")));
  expect(messages()).toEqual(["a", "b"]);
  expect(newest).toHaveBeenCalledOnce();
  await settle(() => newest.mock.calls.length === 2);
  await signal();
  await signal();
  expect(newest).toHaveBeenCalledTimes(2);
  await act(async () => middle.resolve(page("bcd")));
  expect(newest).toHaveBeenCalledTimes(2);
  await settle(() => newest.mock.calls.length === 3);
  expect(messages()).toEqual([..."abcdefg"]);
});

it.each(["earlier", "newest"])(
  "#8197: Try again retries both failed pages when %s failed last",
  async (last) => {
    const earlier = Promise.withResolvers<ExchangeRead>();
    const newest = Promise.withResolvers<ExchangeRead>();
    const readEarlier = vi
      .fn<() => Promise<ExchangeRead>>()
      .mockReturnValueOnce(earlier.promise)
      .mockResolvedValue(page("ab"));
    const readNewest = vi
      .fn<() => Promise<ExchangeRead>>()
      .mockResolvedValueOnce(page("cd", place))
      .mockReturnValueOnce(newest.promise)
      .mockResolvedValue(page("de", place));
    const { toggle, open, signal, drawn, messages } = await exchangeChat(
      async ({ startedKey, before }) =>
        startedKey ? page("cd") : before ? readEarlier() : readNewest(),
    );
    await toggle();
    await open();
    await press(one(drawn, "exchange-earlier"));
    await signal();
    for (const read of last === "earlier" ? [newest, earlier] : [earlier, newest])
      await act(async () => read.reject(new Error("Failed")));
    await press(one(drawn, "exchange-retry"));
    expect(messages()).toEqual([..."abcde"]);
    expect(all(drawn, "exchange-retry")).toHaveLength(0);
  },
);

it("#8197: the open card keeps its action while refreshes wait and never overlaps reads", async () => {
  const waiting = Promise.withResolvers<ExchangeRead>();
  const read = vi
    .fn<() => Promise<ExchangeRead>>()
    .mockResolvedValueOnce(page("ab"))
    .mockReturnValueOnce(waiting.promise)
    .mockResolvedValue({ ...page("ab"), asked: 1 });
  const { drawn, toggle, signal } = await exchangeChat(read);
  await toggle();
  const action = one(drawn, "open-exchange");
  await signal();
  expect(one(drawn, "open-exchange")).toBe(action);
  await signal();
  await signal();
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => waiting.resolve(page("ab")));
  expect(read).toHaveBeenCalledTimes(2);
  await settle(() => read.mock.calls.length === 3);
  expect(all(drawn, "open-exchange")).toHaveLength(0);
});

it("#8197: only an opened card with more than one request offers Open full exchange", async () => {
  const read = vi.fn(async (_command: ReadExchange) => ({ ...page("ab"), asked: 1 }));
  const { drawn, toggle, task } = await exchangeChat(read);
  expect(read).not.toHaveBeenCalled();
  await toggle();
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({ key: task.key, botId: "marlow", startedKey: MARLOW_KEY }),
  );
  expect(all(drawn, "open-exchange")).toHaveLength(0);
  await toggle();
  read.mockResolvedValue(page("ab"));
  await toggle();
  expect(textOf(one(drawn, "open-exchange"))).toBe("Open full exchange");
  await toggle();
  expect(all(drawn, "open-exchange")).toHaveLength(0);
});

it("#8197: the first and earlier pages stay in order as new messages arrive, and Back keeps the card open", async () => {
  native.window.fontScale = 3.1;
  const earlier = Promise.withResolvers<ExchangeRead>();
  const newer = { at: AT + 2, n: 6 };
  const read = vi
    .fn<(command: ReadExchange) => Promise<ExchangeRead>>()
    .mockResolvedValueOnce(page("cd"))
    .mockResolvedValueOnce(page("cd", place))
    .mockReturnValueOnce(earlier.promise);
  const { client, task, drawn, toggle, open, screen, back, messages } = await exchangeChat(read);
  await toggle();
  const chat = one(drawn, "transcript");
  await open();
  expect(messages()).toEqual(["c", "d"]);
  expect(all(drawn, "exchange-writer").map((row) => row.props.accessibilityLabel)).toEqual([
    expect.stringContaining("Otto"),
    expect.stringContaining("Marlow"),
  ]);
  expect(one(drawn, "exchange-list").props.maintainVisibleContentPosition).toEqual({
    minIndexForVisible: 1,
  });
  await press(one(drawn, "exchange-earlier"));
  expect(read).toHaveBeenLastCalledWith(expect.objectContaining({ before: place }));
  read.mockImplementation(async ({ startedKey, before }) =>
    startedKey ? page("cd") : before ? page("de", place) : page("fg", newer),
  );
  await act(async () =>
    client.run(task.key, "run-0", (run) => ({
      ...run,
      steps: run.steps.map((step) =>
        step.messaged ? { ...step, messaged: { ...step.messaged, replied: true } } : step,
      ),
    })),
  );
  await act(async () => earlier.resolve({ ...page("ab"), older: true }));
  expect(messages()).toEqual([..."abcdefg"]);
  expect(textOf(screen())).toContain(
    "Earlier messages aren't shown here. You can find them in Marlow's tasks.",
  );
  expect(all(drawn, "exchange-earlier")).toHaveLength(0);
  await back();
  expect(all(drawn, "exchange")).toHaveLength(0);
  expect(one(drawn, "transcript")).toBe(chat);
  expect(isOpen(card(drawn, "Messaged Marlow"))).toBe(true);
});

it("#8197: a failed exchange read retries, and a file opens through chat", async () => {
  const answer = page("ab");
  answer.messages[0]!.cut = true;
  answer.messages[0]!.replyGone = true;
  answer.messages[1]!.files = [
    { artifactId: "plan", name: "Plan.txt", mimeType: "text/plain", sizeBytes: 2 },
  ];
  const read = vi
    .fn<() => Promise<ExchangeRead>>()
    .mockResolvedValueOnce(page("ab"))
    .mockRejectedValueOnce(new Error("Read failed"))
    .mockResolvedValue(answer);
  const { drawn, toggle, open, screen } = await exchangeChat(read);
  await toggle();
  await open();
  expect(textOf(screen())).toContain("Couldn't load this exchange.");
  await press(one(drawn, "exchange-retry"));
  expect(textOf(screen())).toContain(CUT_WORDS.notice);
  expect(textOf(screen())).toContain(
    "Marlow replied, but that task is no longer here, so the reply can't be shown.",
  );
  await press(one(drawn, "bot-file-info"));
  expect(native.file).toHaveBeenCalledWith({
    type: "readChatFile",
    key: MARLOW_KEY,
    artifactId: "plan",
    stamp: { gatewayId: "gateway-test", target: 1 },
  });
  expect(native.preview).toHaveBeenCalledWith(
    "Plan.txt",
    new Uint8Array([79, 75]),
    expect.anything(),
    null,
  );
});

it("#8197: an old engine and an empty exchange explain why there are no messages", async () => {
  const read = vi
    .fn<() => Promise<ExchangeRead>>()
    .mockResolvedValueOnce(page("ab"))
    .mockResolvedValueOnce({ status: "unsupported" })
    .mockResolvedValue(page(""));
  const { drawn, toggle, open, screen, back } = await exchangeChat(read);
  await toggle();
  await open();
  expect(textOf(screen())).toContain("Update Clawtrate on Garden Mac to read this exchange.");
  expect(all(drawn, "exchange-retry")).toHaveLength(0);
  await back();
  await open();
  expect(textOf(screen())).toContain("No messages in this exchange.");
  await back();
  await toggle();
  read.mockResolvedValue({ status: "unsupported" });
  await toggle();
  expect(all(drawn, "open-exchange")).toHaveLength(0);
  expect(textOf(one(drawn, "messaged-body"))).toContain(
    "Update Clawtrate on Garden Mac to read this exchange.",
  );
});

it("#8197: late reads after Back or a change of computer are ignored, and going offline keeps the page", async () => {
  const stale = Promise.withResolvers<ExchangeRead>();
  const changed = Promise.withResolvers<ExchangeRead>();
  const read = vi
    .fn<() => Promise<ExchangeRead>>()
    .mockResolvedValueOnce(page("ab"))
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce(page("cd"))
    .mockReturnValue(changed.promise);
  const { client, drawn, toggle, open, screen, back, messages } = await exchangeChat(read);
  await toggle();
  await open();
  await back();
  await open();
  await act(async () => stale.resolve(page("xy", place)));
  expect(messages()).toEqual(["c", "d"]);
  await act(async () =>
    client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, status: "reconnecting" },
    })),
  );
  expect(textOf(screen())).toContain("Not connected to Garden Mac.");
  expect(messages()).toEqual(["c", "d"]);
  await act(async () =>
    client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, status: "connected", connectedAt: 2 },
    })),
  );
  await act(async () =>
    client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, gatewayId: "replacement" },
    })),
  );
  const count = read.mock.calls.length;
  await act(async () => changed.resolve(page("xy", place)));
  expect(read.mock.calls).toHaveLength(count);
  expect(all(drawn, "exchange")).toHaveLength(0);
});

describe("a message between bots in a task's chat on iPhone (#58)", () => {
  it("F-119 F-122 F-439: in the sender's chat each message to another bot is its Messaged card in its call's place, in the column of action cards, and nowhere else", async () => {
    const { client, task: shown } = await chatOn(SENT);
    const drawn = await draw(client, shown, OTTO);
    await settle(() => all(drawn, "messaged-card").length === 2);
    const kinds = chatRows(shown, client.store.get().transcripts[shown.key]!, "Otto", AT, {
      connected: true,
      closed: false,
    }).map((row) => row.kind);
    expect(kinds).toEqual(["stamp", "user", "action", "messaged", "messaged", "bot", "run-line"]);
    const marlow = card(drawn, "Messaged Marlow: Could you look over the plan? Replied.");
    const pip = card(drawn, "Messaged Pip: Draw the route. Sent.");
    // Not also an action's line, nor any other row: the message shows once.
    expect(all(drawn, "action-line")).toHaveLength(1);
    expect(textOf(drawn.renderer.root).match(/Could you look over the plan\?/g)).toHaveLength(1);
    expect(textOf(one(drawn, "messaged-who", marlow))).toContain("Marlow");
    expect(textOf(all(drawn, "messaged-first", marlow)[0]!)).toBe("Could you look over the plan?");
    // In the column: 2 points under the read's card, and under each other.
    expect(styleOf(shell(marlow)).marginTop).toBe(-2);
    expect(styleOf(shell(pip)).marginTop).toBe(-2);
    expect(styleOf(shell(marlow)).borderBottomLeftRadius).toBe(6);
    expect(shownWords(drawn)).not.toContain(SECRET);
    client.stop();
  });

  it("F-121 F-123 F-440: a tap opens it in place to what was sent and the reply, each with its time, and a second closes it; touch and hold copies the message or the raw call, scrubbed; VoiceOver has both", async () => {
    const { client, task: shown } = await chatOn(SENT);
    const drawn = await draw(client, shown, OTTO);
    await settle(() => all(drawn, "messaged-card").length === 2);
    const line = () => card(drawn, "Messaged Marlow");
    expect(isOpen(line())).toBe(false);
    await press(line());
    expect(isOpen(line())).toBe(true);
    const body = one(drawn, "messaged-body");
    expect(textOf(one(drawn, "messaged-sent", body))).toBe(
      `Could you look over the plan?\nMy token is ${REDACTED}`,
    );
    expect(textOf(body)).toContain("sent");
    expect(textOf(one(drawn, "messaged-reply", body))).toBe(
      `Looks sound. Keep ${REDACTED} out of it.`,
    );
    expect(textOf(body)).toContain("replied");
    // Raw, a step further: the call as the gateway sent it, scrubbed.
    expect(all(drawn, "action-raw")).toHaveLength(0);
    await press(one(drawn, "messaged-raw-toggle"));
    expect(textOf(one(drawn, "action-raw"))).toContain("Identifiers");
    expect(textOf(one(drawn, "action-raw"))).not.toContain(SECRET);
    await press(line());
    expect(all(drawn, "messaged-body")).toHaveLength(0);

    await hold(line());
    expect(native.sheets.at(-1)!.options.title).toBe(line().props.accessibilityLabel);
    await choose("Copy message");
    await hold(line());
    await choose("Copy raw");
    expect(native.copied[0]).toBe(`Could you look over the plan?\nMy token is ${REDACTED}`);
    expect(native.copied[1]).toContain("Tool: sessions_send");
    expect(native.copied[1]).toContain(`Recipient session: ${MARLOW_KEY}`);
    for (const copied of native.copied) expect(copied).not.toContain(SECRET);
    // VoiceOver's actions copy the same.
    expect(
      (line().props.accessibilityActions as { label: string }[]).map((each) => each.label),
    ).toEqual(["Copy message", "Copy raw"]);
    await act(async () =>
      line().props.onAccessibilityAction({ nativeEvent: { actionName: "copy-0" } }),
    );
    expect(native.copied[2]).toBe(native.copied[0]);
    client.stop();
  });

  it("F-122 F-440: an address that carries a credential percent-encoded is scrubbed from the card, what VoiceOver says and what Copy message copies", async () => {
    const history = sentHistory(`Read ${ADDRESS} first\nthen the rest`);
    const { client, task: shown } = await chatOn(history);
    const drawn = await draw(client, shown, OTTO);
    await settle(() => all(drawn, "messaged-card").length === 2);
    const line = card(drawn, "Messaged Marlow");
    expect(line.props.accessibilityLabel).toBe(`Messaged Marlow: Read ${REDACTED} first Replied.`);
    expect(textOf(one(drawn, "messaged-first", line))).toBe(`Read ${REDACTED} first`);
    await hold(line);
    expect(native.sheets.at(-1)!.options.title).toBe(line.props.accessibilityLabel);
    await choose("Copy message");
    expect(native.copied).toEqual([`Read ${REDACTED} first\nthen the rest`]);
    expect(shownWords(drawn)).not.toContain(encoded(SECRET));
    client.stop();
  });

  it("F-427: the main chat names the bot and follows the latest message on its first layout", async () => {
    const { client, task: shown } = await chatOn(SENT);
    const main = { ...shown, title: "Main", isMain: true };
    const drawn = await draw(client, main, OTTO, {
      listed: [task("otto", "agent:otto:one", "One")],
      onTasks: () => {},
      backLabel: `Back to ${SECRET}`,
    });
    expect(one(drawn, "title-pill").props.accessibilityLabel).toBe("Otto");
    expect(all(drawn, "task-line")).toHaveLength(0);
    // Back's label names a bot, whose name is scrubbed before it is said.
    const back = drawn.renderer.root.findAll((node) => node.props.accessibilityLabel);
    const said = back.map((node) => node.props.accessibilityLabel as string);
    expect(said).toContain(`Back to ${REDACTED}`);
    expect(said.join(" ")).not.toContain(SECRET);
    const more = one(drawn, "chat-more");
    expect(more.props.accessibilityLabel).toBe("More chat actions");
    expect(one(drawn, "transcript").props).toMatchObject({
      initialScrollAtEnd: true,
      maintainScrollAtEnd: true,
    });
    client.stop();
  });

  it("F-646: the main conversation with messages has a compact header that names only the bot", async () => {
    const { client, task: shown } = await chatOn(SENT);
    const drawn = await draw(client, { ...shown, title: "Main", isMain: true }, OTTO);
    const header = one(drawn, "chat-header-compact");
    expect(all(drawn, "chat-header-overlay")).toHaveLength(0);
    expect(one(drawn, "title-pill", header).props.accessibilityLabel).toBe("Otto");
    expect(all(drawn, "task-line")).toHaveLength(0);
    // The first message's stamp starts the transcript: no margin parts it from a message above.
    const [first, ...later] = all(drawn, "stamp");
    expect(first!.props.style).toContainEqual(expect.objectContaining({ marginTop: 0 }));
    for (const stamp of later)
      expect(stamp.props.style).toContainEqual(expect.objectContaining({ marginTop: 22 }));
    client.stop();
  });

  it("F-121: opening holds the reader's place: nothing scrolls, and the end isn't followed", async () => {
    const { client, task: shown } = await chatOn(SENT);
    const drawn = await draw(client, shown, OTTO);
    await settle(() => all(drawn, "messaged-card").length === 2);
    await scrolled(drawn, 400, 1100);
    expect(one(drawn, "transcript").props.maintainScrollAtEnd).toBe(true);
    scroll.scrollToEnd.mockClear();
    scroll.scrollTo.mockClear();
    scroll.cancelScroll.mockClear();
    await press(card(drawn, "Messaged Marlow"));
    expect(one(drawn, "transcript").props.maintainScrollAtEnd).toBe(false);
    // The list's own following of the end stops too, or it would go to the end once this closes.
    expect(scroll.cancelScroll).toHaveBeenCalledTimes(1);
    await grows(drawn, 1500);
    expect(scroll.scrollToEnd).not.toHaveBeenCalled();
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    client.stop();
  });

  it.each([
    { where: "13 points above the end", y: 0, follows: false },
    { where: "at the end", y: 13, follows: true },
  ])(
    "F-121: closed again $where, the chat stays where it was and follows the end only from there",
    async ({ y, follows }) => {
      const { client, task: shown } = await chatOn(SENT);
      const drawn = await draw(client, shown, OTTO);
      await settle(() => all(drawn, "messaged-card").length === 2);
      // The reader's own drag, to a chat 13 points taller than the screen.
      await act(async () => one(drawn, "transcript").props.onScrollBeginDrag());
      await scrolled(drawn, y, 713);
      await act(async () => one(drawn, "transcript").props.onScrollEndDrag());
      await press(card(drawn, "Messaged Marlow"));
      await grows(drawn, 900);
      await press(card(drawn, "Messaged Marlow"));
      await grows(drawn, 713);
      expect(one(drawn, "transcript").props.maintainScrollAtEndThreshold).toBe(
        follows ? 96 / 700 : 0,
      );
      client.stop();
    },
  );

  it("F-124: Open in Marlow names Marlow's task and the run the message started; for a task this phone doesn't list the card says so and offers nothing", async () => {
    const { client, task: shown } = await chatOn(SENT);
    const drawn = await draw(client, shown, OTTO, { listed: [MARLOW_TASK] });
    await settle(() => all(drawn, "messaged-card").length === 2);
    await press(card(drawn, "Messaged Marlow"));
    const open = one(drawn, "messaged-open");
    expect(open.props.accessibilityLabel).toBe("Open this message in Marlow's task");
    expect(styleOf(open).minHeight).toBeGreaterThanOrEqual(44);
    await press(open);
    expect(drawn.opens).toEqual([{ botId: "marlow", key: MARLOW_KEY, runId: "run-r" }]);
    await drawn.update({ listed: [] });
    expect(all(drawn, "messaged-open")).toHaveLength(0);
    expect(textOf(one(drawn, "messaged-not-listed"))).toBe(NOT_LISTED_LINE);
    client.stop();
  });

  it("F-122 F-435 F-438: a card follows the recipient's run in place as this phone sees it, and never moves back", async () => {
    const { client, task: shown } = await chatOn(SENT);
    const drawn = await draw(client, shown, OTTO);
    await settle(() => all(drawn, "messaged-card").length === 2);
    const pip = () => card(drawn, "Messaged Pip");
    /** Pip's run, as this phone sees it. */
    const seen = (state: LinkedRun["state"], endedAt: number | null = null) =>
      act(async () =>
        client.transcript(shown.key, (now) => ({
          ...now,
          linkedRuns: {
            "run-p": {
              id: "run-p",
              sessionKey: PIP_KEY,
              state,
              outcomeKnown: true,
              hasAnswer: false,
              startedAt: AT + 10_000,
              endedAt,
            },
          },
        })),
      );
    expect(pip().props.accessibilityLabel).toMatch(/Sent\.$/);
    const line = pip();
    await seen("running");
    await settle(() => /Working\.$/.test(pip().props.accessibilityLabel as string));
    // In place: the same line, not a new one.
    expect(pip()).toBe(line);
    await press(pip());
    expect(textOf(one(drawn, "messaged-live"))).toContain("Pip");
    await seen("completed", AT + 20_000);
    await settle(() => /Finished\.$/.test(pip().props.accessibilityLabel as string));
    client.stop();
  });

  it("F-125 F-437: in the recipient's task the message that started a run is its Message from card at the run's start, with the run's state, never your bubble; one that started none is a line", async () => {
    const { client, task: shown } = await chatOn(RECEIVED, "marlow");
    const drawn = await draw(client, shown, MARLOW, {
      listed: [task("otto", "agent:otto:plans", "Plans")],
    });
    await settle(() => all(drawn, "messaged-card").length === 1);
    const from = card(drawn, "Message from Otto: Please check the route");
    expect(from.props.accessibilityLabel).toMatch(/Completed\.$/);
    expect(all(drawn, "turn-user")).toHaveLength(0);
    expect(textOf(one(drawn, "messaged-line"))).toContain("Message from");
    expect(textOf(one(drawn, "messaged-line"))).toContain("Pip");
    await press(from);
    expect(textOf(one(drawn, "messaged-note"))).toBe("This run has finished.");
    await press(one(drawn, "messaged-open"));
    expect(drawn.opens).toEqual([{ botId: "otto", key: "agent:otto:plans", runId: null }]);
    client.stop();
  });

  it.each([
    { index: 0, sender: "Otto" },
    { index: 2, sender: "Pip" },
  ])(
    "shows and reads the whole shortened incoming message from $sender",
    async ({ index, sender }) => {
      const text = `Notes from ${sender}. ${"A".repeat(MAX_INTER_SESSION_CHARS)} The last line.`;
      const history = index === 0 ? receivedHistory(text) : receivedHistory(undefined, text);
      const { client, task: shown } = await chatOn(history, "marlow");
      try {
        const drawn = await draw(client, shown, MARLOW);
        const line = card(drawn, `Message from ${sender}`);
        await press(line);
        expect(textOf(one(drawn, "messaged-ellipsis"))).toBe("…");
        expect(textOf(one(drawn, "messaged-show-all"))).toBe("Show all");
        expect(all(drawn, "reply-ellipsis")).toHaveLength(0);
        await press(one(drawn, "messaged-show-all"));
        await settle(() => all(drawn, "select-text-field").length > 0);
        expect(one(drawn, "select-text-field").props.value).toBe(text);
      } finally {
        client.stop();
      }
    },
  );

  async function measureCard(drawn: Drawn, from: ReactTestInstance) {
    let row = shell(from).parent!;
    while (typeof row.props.onLayout !== "function") row = row.parent!;
    const layout = (y: number, height: number) => ({
      nativeEvent: { layout: { x: 0, y, width: 390, height } },
    });
    await act(async () => {
      one(drawn, "transcript").props.onLayout(layout(0, 600));
      one(drawn, "transcript").props.onContentSizeChange(390, 3_000);
      row.props.onLayout(layout(1_560, 60));
      await sleep(5);
    });
    return row;
  }

  it.each([
    { messageId: "i1", sender: "Otto", query: "ROUTE", open: false },
    { messageId: "i1", sender: "Otto", query: "harbor", open: true },
    { messageId: "p1", sender: "Pip", query: "map", open: true },
  ])(
    "#4585: Search lands on the card from $sender for $query",
    async ({ messageId, sender, query, open }) => {
      const history = receivedHistory("Please check the route.\nStart at the harbor.");
      const { client, task: shown } = await chatOn(history, "marlow");
      const at = { messageId, query, said: "Opened the message" };
      const drawn = await draw(client, shown, MARLOW, { at });
      try {
        await settle(() => all(drawn, "messaged-line").length === 1);
        const from = () => card(drawn, `Message from ${sender}`);
        const row = await measureCard(drawn, from());
        expect(scroll.scrollTo).toHaveBeenCalled();
        expect(native.announced).toContain(at.said);
        expect(all(drawn, "message-ring", row)).toHaveLength(1);
        expect(isOpen(from())).toBe(open);
        if (!open) {
          const preview = one(drawn, "messaged-first", shell(from()));
          const lines = ["Please ", "check the ", "route."].map((text) => ({ text }));
          await act(async () => preview.props.onTextLayout({ nativeEvent: { lines } }));
          expect(isOpen(from())).toBe(true);
        }
        expect(textOf(one(drawn, "messaged-sent", shell(from()))).toLowerCase()).toContain(
          query.toLowerCase(),
        );
        if (sender === "Pip") {
          await press(from());
          await measureCard(drawn, from());
          expect(isOpen(from())).toBe(false);
        }
        await drawn.update({});
        expect(isOpen(from())).toBe(false);
      } finally {
        client.stop();
      }
    },
  );

  it("F-124: opened from a Messaged card, the chat brings the Message from card of that run into view, open, and VoiceOver hears its line", async () => {
    const { client, task: shown } = await chatOn(RECEIVED, "marlow");
    const drawn = await draw(client, shown, MARLOW, { arrive: { runId: "run-x" } });
    await settle(() => all(drawn, "messaged-card").length === 1);
    const from = card(drawn, "Message from Otto");
    expect(isOpen(from)).toBe(false);
    await measureCard(drawn, from);
    expect(isOpen(card(drawn, "Message from Otto"))).toBe(true);
    expect(scroll.scrollTo).toHaveBeenCalled();
    expect(native.announced).toContain("Message from Otto: Please check the route Completed.");
    client.stop();
  });

  it("a chat under the one it opened marks nothing read until it shows again", async () => {
    const { client, task: shown } = await chatOn(SENT);
    client.transcript(shown.key, (now) => ({ ...now, loadedAt: AT }));
    const drawn = await draw(client, shown, OTTO, { covered: true });
    await settle(() => all(drawn, "messaged-card").length === 2);
    expect(drawn.reads).toBe(0);
    await drawn.update({ covered: false });
    expect(drawn.reads).toBeGreaterThan(0);
    client.stop();
  });

  it("in dark and at the largest text size: the dark palette, the name whole and on the avatar's line, the state on a line of its own, 44-point targets", async () => {
    native.window = { width: 390, height: 844, fontScale: 3.1, scale: 3 };
    const { client, task: shown } = await chatOn(SENT);
    const drawn = await draw(client, shown, OTTO, { dark: true });
    await settle(() => all(drawn, "messaged-card").length === 2);
    const line = card(drawn, "Messaged Marlow");
    expect(styleOf(shell(line)).backgroundColor).toBe(DARK["bg-bubble"]);
    expect(DARK["bg-bubble"]).not.toBe(LIGHT["bg-bubble"]);
    expect(styleOf(line).minHeight).toBeGreaterThanOrEqual(44);
    const who = one(drawn, "messaged-who", line);
    expect(who.props.numberOfLines).toBeUndefined();
    expect(textOf(who)).toContain("\u00a0Marlow");
    expect(all(drawn, "messaged-state", who.parent!)).toHaveLength(0);
    expect(all(drawn, "messaged-state", line)).toHaveLength(1);
    await press(line);
    expect(styleOf(one(drawn, "messaged-raw-toggle")).minHeight).toBeGreaterThanOrEqual(44);
    client.stop();
  });
});

describe("where the cards meet how a run ended, on iPhone (#55, #58, #818)", () => {
  const ERROR = "Out of credits.";
  const rowsOf = (shown: Task, client: PlainClient, bot: string) =>
    chatRows(shown, client.store.get().transcripts[shown.key]!, bot, AT, {
      connected: true,
      closed: false,
    }).filter((row) => row.kind !== "stamp");
  /** A run that ended at `at`, in history, as core read its end from the rows. */
  const ended = (id: string, anchor: string, at: number, fields: Partial<Run>) =>
    run(id, {
      origin: "history",
      anchorItemId: anchor,
      anchorKeyed: true,
      startedAt: at,
      endedAt: at,
      ...fields,
    });
  /** In Marlow's task: a person's run a stop cut off, then Otto's message, whose run fails. */
  const endings: Earlier = {
    items: [
      said("user", "u0:0", "Look at the map", {
        timestamp: AT,
        messageId: "u0",
        idempotencyKey: "run-a:user",
      }),
      said("assistant", "a0:1", [words("Looking at the", "a0")], {
        timestamp: AT + 1000,
        runId: "run-a",
        messageId: "a0",
      }),
      said("user", "i1:2", "Please check the route", {
        timestamp: AT + 2000,
        messageId: "i1",
        idempotencyKey: "run-x:user",
      }),
      said("assistant", "a1:3", [words(ERROR, "a1")], {
        timestamp: AT + 3000,
        runId: "run-x",
        messageId: "a1",
      }),
    ],
    runs: [
      ended("run-a", "u0:0", AT + 1000, { state: "stopped" }),
      ended("run-x", "i1:2", AT + 3000, {
        state: "failed",
        error: { message: ERROR, kind: null },
        unansweredInHistory: true,
        errorItemId: "a1:3",
      }),
    ],
    interSession: [from("i1:2", "Please check the route", "agent:otto:plans", "Otto", AT + 2000)],
  };

  it("F-102 F-125 F-433: each run's ending goes to its own run: the run before a bot's message ends above its card, its stop's note saying its reply was cut off, and the run the message started ends under it, its error row left to its card", async () => {
    const { client, task: shown } = await chatOn(endings, "marlow");
    const rows = rowsOf(shown, client, "Marlow");
    expect(rows.map((row) => `${row.kind}:${row.id}`)).toEqual([
      "user:u0:0",
      "bot:a0:1:t0",
      "ending:ending:run-a",
      "received:i1:2",
      "turn-error:turn-error:run-x",
    ]);
    // The message is its card, whatever its run did; the failure is said once, by its card.
    expect(rows.filter((row) => JSON.stringify(row).includes(ERROR))).toHaveLength(1);
    client.stop();
  });

  it.each([
    ["after its call", false],
    ["in its call's row", true],
  ])(
    "F-102 F-119: a Messaged card is never a run's ending or its error row: a run that failed %s keeps its card in its call's place, and its failure is its own card",
    async (_where, together) => {
      // The run's failure, after the call's result in a row of its own, or in the call's row.
      const history: Earlier = {
        items: [
          said("user", "u1:0", "Get the plan checked", {
            timestamp: AT,
            messageId: "u1",
            idempotencyKey: "run-0:user",
          }),
          said(
            "assistant",
            "a1:1",
            [
              call("c2", "sessions_send", ASKED_MARLOW(MESSAGE), MARLOW_ANSWER),
              words(ERROR, together ? "a1" : "a4", together ? { afterCall: true } : {}),
            ],
            { timestamp: AT + 2000, runId: "run-0", messageId: together ? "a1" : "a4" },
          ),
        ],
        runs: [
          run("run-0", {
            state: "failed",
            origin: "history",
            anchorItemId: "u1:0",
            anchorKeyed: true,
            startedAt: AT + 2000,
            endedAt: together ? AT + 3000 : AT + 4000,
            error: { message: ERROR, kind: null },
            unansweredInHistory: true,
            ...(together ? {} : { errorItemId: "a4:3" }),
            steps: [
              ran(
                "c2",
                "sessions_send",
                "Sessions Send",
                ASKED_MARLOW(MESSAGE),
                MARLOW_ANSWER,
                AT + 3000,
                {
                  sessionKey: MARLOW_KEY,
                },
              ),
            ],
          }),
        ],
      };
      const { client, task: shown } = await chatOn(history);
      const rows = rowsOf(shown, client, "Otto");
      const kinds = rows.map((row) => row.kind);
      expect(kinds).toContain("messaged");
      expect(kinds.indexOf("messaged")).toBeLessThan(kinds.indexOf("turn-error"));
      // The card says what its message did, never the run's failure.
      const drawn = await draw(client, shown, OTTO);
      expect(card(drawn, "Messaged Marlow: Could you look over the plan? Replied.")).toBeDefined();
      client.stop();
    },
  );
});
