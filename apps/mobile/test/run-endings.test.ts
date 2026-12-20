// How a run ended, on iPhone (#55, #56; conversation.md, sections 7.7, 16 and 17): the failed
// turn's card, "Couldn't finish", the run line and Stop's note. The rows are the chat's own (`chatRows`,
// `withOutgoing`) over a real engine in this process (fixtures/engine-chat.ts) whose agent plays the
// test's script, or over plain runs; the presses are the real chat's, drawn over the engine's
// client and session. The streaming reply stays on core's in-memory gateway: the engine's scripted
// agent sends each message whole, so nothing can hold a reply mid-stream yet. Every name and text
// is invented.

import {
  AttachmentStore,
  createBridgeSession,
  emptyActivity,
  newRun,
  type BridgeCommand,
  type ClawtrateClient,
  type ClawtrateState,
  type Run,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  agentEvent,
  grantingGateway,
  KEY,
  openTask,
} from "../../../packages/core/test/client-harness.ts";
import {
  memoryStorage,
  until,
  type FakeGateway,
} from "../../../packages/core/test/fake-gateway.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import { ChevronIcon } from "../src/components/icons.tsx";
import type { MessageEnv } from "../src/components/MessageActions.tsx";
import { RunActivity } from "../src/components/RunActivity.tsx";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts } from "../src/drafts.ts";
import { createSecrets } from "../src/host/secrets.ts";
import {
  endingRows,
  stopNotices,
  type EndingRow,
  type RunLineRow,
} from "../src/presentation/endings.ts";
import { withOutgoing } from "../src/presentation/outbox.ts";
import { createQuestionDrafts } from "../src/question-drafts.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { chatRows } from "../src/transcript.ts";
import {
  engineChat,
  paced,
  PAUSE,
  type EngineChat,
  type ScriptStep,
} from "./fixtures/engine-chat.ts";
import { sleep } from "./fixtures/waits.ts";

type Sheet = {
  options: { title?: string; options: string[]; cancelButtonIndex?: number };
  choose: (index: number) => void;
};
const native = vi.hoisted(() => ({
  sheets: [] as Sheet[],
  announced: [] as string[],
  copied: [] as string[],
  focused: [] as number[],
}));

vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Keyboard: {
      dismiss: () => {},
      addListener: () => ({ remove: () => {} }),
      metrics: () => undefined,
    },
    StyleSheet: { absoluteFill: {} },
    PanResponder: { create: (panHandlers: object) => ({ panHandlers }) },
    Text: "Text",
    ScrollView: "ScrollView",
    Pressable: forwardRef<unknown, object>((props, ref) =>
      createElement("Pressable", { ...props, ref }),
    ),
    Image: "Image",
    Modal: "Modal",
    TextInput: forwardRef<unknown, object>((props, ref) =>
      createElement("TextInput", { ...props, ref }),
    ),
    Linking: { openURL: async () => {} },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
    ActionSheetIOS: {
      showActionSheetWithOptions: (options: Sheet["options"], choose: Sheet["choose"]) =>
        native.sheets.push({ options, choose }),
      dismissActionSheet: () => {},
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    findNodeHandle: (node: { focusId?: number } | null) => node?.focusId ?? null,
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: (words: string) => native.announced.push(words),
      sendAccessibilityEvent: () => {},
      setAccessibilityFocus: (node: number) => native.focused.push(node),
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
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
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/SentFiles.tsx", () => ({ SentFiles: "SentFiles" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Strip.tsx", async (load) => ({
  ...(await load<typeof StripModule>()),
  StatusStrip: "StatusStrip",
}));
vi.mock("../src/gateway-read.ts", async (load) => ({
  ...(await load<typeof GatewayReadModule>()),
  useGatewayRead: () => {},
}));
vi.mock("../src/host/index.ts", () => ({
  createIosHost: () => {
    throw new Error("the unit tests start no iOS host");
  },
}));

/** A credential this device holds, and core doesn't know. */
const SECRET = "host-secret-4b8e1d07a9c3";
const ASK = "How much room is left on the disks?";
const REASON = "The model provider is overloaded.";
const PARTIAL = "The first disk has 40 GB free, and the second";
const BOT = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const TASK = {
  key: KEY,
  botId: "otto",
  sessionId: null,
  title: "Disk space",
  preview: null,
  updatedAt: null,
  status: "idle" as const,
  unread: false,
  effort: "high",
};
const LINK = { connected: true, closed: false };

beforeEach(() => {
  native.sheets = [];
  native.announced = [];
  native.copied = [];
  native.focused = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});
afterEach(() => vi.unstubAllGlobals());

// The rows ----------------------------------------------------------------------------------

/** The chat's rows as the screen puts them together, before its scrubbing (`Chat.tsx`). */
function shown(t: Transcript, writes = true, bots: ClawtrateState["bots"] = []) {
  return withOutgoing(
    chatRows(TASK, t, "Otto", 0, LINK, undefined, { writes, bots }),
    t,
    true,
    "Otto",
    writes,
    false,
    bots,
  );
}
const kinds = (t: Transcript) => shown(t).map((row) => row.kind);
const rowOf = <K extends EndingRow["kind"]>(t: Transcript, kind: K) =>
  shown(t).find((row): row is Extract<EndingRow, { kind: K }> => row.kind === kind);

/** A frame of a run's `agent` stream, and the time the gateway sent it, when it matters. */
type Frame = [string, Record<string, unknown>, number?];
const frames = (gateway: FakeGateway, runId: string, list: Frame[], seq = 1) =>
  list.forEach(([stream, data, ts], i) =>
    gateway.emit("agent", {
      ...agentEvent(runId, seq + i, stream, data),
      ...(ts === undefined ? {} : { ts }),
    }),
  );
const start: Frame[] = [["lifecycle", { phase: "start", startedAt: 1_000 }]];
/** A command that fails, as the gateway reports a tool's error. */
const failedCall = (id: string): Frame[] => [
  ["tool", { toolCallId: id, name: "exec", phase: "start", args: { command: "df -h" } }],
  ["tool", { toolCallId: id, name: "exec", phase: "result", isError: true, result: "not found" }],
];
const said = (text: string): Frame[] => [["assistant", { text, delta: text, itemId: "s:1" }]];
/** The run fails, settled, at `at`: the gateway's time of its lifecycle error. */
const failedAt = (at: number, error = REASON): Frame[] => [
  ["lifecycle", { phase: "error", error, executionSettled: true }, at],
];

const person = (id: string, seq: number, text: string, key?: string) => ({
  role: "user",
  content: text,
  __openclaw: { id, seq, ...(key ? { idempotencyKey: key } : {}) },
});
const reply = (id: string, seq: number, runId: string, content: unknown[], stop = "stop") => ({
  role: "assistant",
  content,
  stopReason: stop,
  __openclaw: { id, seq, runId },
});
const words = (text: string) => ({ type: "text", text });

/** A task whose history holds these rows when it opens. */
async function opened(history: unknown[] = []) {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = () => ({ messages: history, hasMore: false });
  const task = await openTask({ gateway });
  return { ...task, gateway };
}

/** This device's message, run under its own key, as the gateway names a run of a message. */
async function sentOwn(client: ClawtrateClient, gateway: FakeGateway, t: () => Transcript) {
  gateway.handlers["chat.send"] = (params) => ({
    runId: (params as { idempotencyKey: string }).idempotencyKey,
    status: "started",
  });
  const id = client.sendMessage(KEY, ASK);
  await until(() => t().outbox[0]?.status === "sent");
  return id;
}

/** A message of this device's, whose run did a command that failed, began a reply, and failed. */
async function failedOwn(reason = REASON, first: Frame[] = [], failoverReason?: string) {
  const task = await opened();
  const id = await sentOwn(task.client, task.gateway, task.transcript);
  frames(task.gateway, id, [
    ...start,
    ...first,
    ...failedCall("c1"),
    ...said(PARTIAL),
    ...(failoverReason ? [] : failedAt(13_000, reason)),
  ]);
  task.gateway.emit("chat", {
    runId: id,
    sessionKey: KEY,
    seq: 9,
    state: "error",
    errorMessage: reason,
    ...(failoverReason ? { errorDetail: { failoverReason } } : {}),
  });
  await until(() => task.transcript().runs[0]?.state === "failed");
  return { ...task, id };
}

const blank = (extra: Partial<Transcript> = {}): Transcript => ({
  ...emptyActivity,
  linkedRuns: {},
  interSession: [],
  mcpTools: {},
  sessionKey: KEY,
  status: "ready",
  items: [],
  error: null,
  hasMore: false,
  live: null,
  loadedAt: 1,
  ...extra,
});
const ended = (state: Run["state"], extra: Partial<Run> = {}): Run => ({
  ...newRun("run-s", { state, origin: "local", bound: true }, 1),
  outcomeKnown: true,
  ...extra,
});
const noteOf = (run: Run, bots: ClawtrateState["bots"] = []) =>
  endingRows(run, blank({ runs: [run] }), "Otto", true, bots).find((row) => row.kind === "ending")
    ?.text ?? null;

describe("#55: how a run ended, in the chat's rows", () => {
  it("F-299 F-419: Stop's note says what the desktop's says: stopped here, stopped from another device, a finish that beat Stop, and what stopped with it", () => {
    const here = { stopRequestedAt: 5, reportedStartAt: 0, endedAt: 12_000 };
    expect(noteOf(ended("stopped", here))).toBe(
      "Stopped after 12s. Completed actions are not undone.",
    );
    expect(noteOf(ended("stopped", { ...here, stopRequestedAt: null }))).toBe(
      "Stopped after 12s, with no local Stop confirmed. Completed actions are not undone.",
    );
    // F-755: on the engine, one the engine stopped as it restarted, once, in plain words.
    expect(noteOf(ended("stopped", { ...here, stopRequestedAt: null, restarted: true }))).toBe(
      "Otto stopped when Clawtrate restarted.",
    );
    expect(noteOf(ended("completed", { finishedBeforeStop: true }))).toBe(
      "Finished before Stop took effect. The turn completed normally.",
    );
    expect(noteOf(ended("stopped", { stopRequestedAt: 5, outcomeKnown: false }))).toBe(
      "Stop requested. The gateway has not confirmed that the turn stopped.",
    );
    const also = ended("stopped", {
      ...here,
      stoppedWith: {
        helpers: 1,
        bots: ["agent:marlow:main"],
        refused: [],
        unanswered: [],
        uncertain: ["agent:pip:main"],
        followUps: [],
        omitted: 0,
        recipientsAsked: true,
      },
    });
    expect(noteOf(also, [{ ...BOT, id: "marlow", name: "Marlow" }])).toBe(
      [
        "Stopped after 12s. Completed actions are not undone.",
        "Stopped with it: 1 helper run and Marlow's run for this message.",
        "The message to pip may or may not have been delivered.",
      ].join("\n"),
    );
    // A completed run has no note.
    expect(noteOf(ended("completed"))).toBeNull();
  });

  it("#3774: a run stopped on timeouts says how many steps in a row got no answer", () => {
    expect(noteOf(ended("stopped", { stoppedForTimeouts: 3 }))).toBe(
      "Stopped: 3 steps in a row got no answer. The computer Otto works on may not be responding. Completed actions are not undone.",
    );
  });

  // On the engine the ended run is folded anew at each update, so its rows are made again as
  // the next reply streams: this holds only of core's own client, on a gateway.
  it("keeps an ended run's rows while the next run's reply streams, so the chat draws them once", async () => {
    const { client, gateway, transcript } = await failedOwn();
    try {
      const first = transcript().runs[0]!;
      const before = endingRows(first, transcript(), "Otto", true);
      frames(gateway, "run-next", [...start, ...said("A new")]);
      await until(() => transcript().runs.some((run) => run.text === "A new"));
      frames(
        gateway,
        "run-next",
        [["assistant", { text: "A new answer", delta: " answer", itemId: "s:1" }]],
        3,
      );
      await until(() => transcript().runs.some((run) => run.text === "A new answer"));
      expect(endingRows(first, transcript(), "Otto", true)).toBe(before);
    } finally {
      client.stop();
    }
  });

  it("F-103: a Stop the gateway refused is a notice until it is dismissed", () => {
    const refused = ended("running", { stopError: "The gateway is busy." });
    const t = blank({ runs: [refused] });
    const notice = {
      id: "run-s:The gateway is busy.",
      title: "Couldn't stop Otto.",
      reason: "The gateway is busy.",
      stop: "run-s",
    };
    // Try again while it is the run Stop stops here; then only Dismiss.
    expect(stopNotices(t, "Otto", new Map(), "run-s")).toEqual([{ ...notice, again: true }]);
    expect(stopNotices(t, "Otto", new Map(), null)).toEqual([notice]);
    expect(stopNotices(t, "Otto", new Map([["run-s", "The gateway is busy."]]), null)).toEqual([]);
    // Another refusal of the same run is said, though an earlier one was dismissed.
    expect(stopNotices(t, "Otto", new Map([["run-s", "Try later."]]), null)).toEqual([notice]);
  });
});

// The presses -------------------------------------------------------------------------------

type Drawn = { renderer: ReactTestRenderer; commands: BridgeCommand[] };

const createNodeMock = (element: ReactElement) =>
  element.type === "ScrollView"
    ? { scrollTo: () => {}, scrollToEnd: () => {}, measureInWindow: () => {} }
    : element.type === "TextInput"
      ? { focus: () => {} }
      : (element.props as { testID?: string }).testID === "turn-error-line"
        ? { focusId: 1 }
        : (element.props as { testID?: string }).testID === "turn-error-dismiss"
          ? { focusId: 2 }
          : null;

/** The real chat over the client, its state as `shape` gives it. */
async function draw(
  client: ClawtrateClient,
  shape: (state: ClawtrateState) => ClawtrateState = (state) => state,
  liveTask = false,
  task: Task = TASK,
): Promise<Drawn> {
  const store = new AttachmentStore({ newId: () => "held-file" });
  const session = createBridgeSession(client, { attachments: store });
  const commands: BridgeCommand[] = [];
  const secrets = createSecrets();
  secrets.learn("connection", JSON.stringify({ token: SECRET }));
  const runtime = {
    client,
    send: (command: BridgeCommand) => {
      commands.push(command);
      return session.apply(command);
    },
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts: createDrafts(memoryStorage(), client.store),
    questions: createQuestionDrafts(client.store),
    attached: createAttached(store, { read: async () => "", remove: () => {} } as never),
  } as unknown as Runtime;
  function Live() {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Chat, {
      state: shape(live),
      bot: BOT,
      task: (liveTask && live.tasksByBot.otto?.find((row) => row.key === TASK.key)) || task,
      now: 0,
      onBack: () => {},
      onRead: () => {},
    });
  }
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(ThemeContext.Provider, { value: themeFor("light") }, createElement(Live)),
      ),
      { createNodeMock },
    );
  });
  return { renderer, commands };
}

function textOf(node: ReactTestInstance | string): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
const all = (drawn: Drawn, id: string) =>
  drawn.renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const one = (drawn: Drawn, id: string) => {
  const found = all(drawn, id);
  expect(found, id).toHaveLength(1);
  return found[0]!;
};
/** A press, with the event React Native hands it. */
const press = (node: ReactTestInstance) => act(async () => node.props.onPress({ nativeEvent: {} }));
const of = (drawn: Drawn, kind: BridgeCommand["type"]) =>
  drawn.commands.filter((command) => command.type === kind);

describe("the iPhone streaming reply", () => {
  it.each(["final", "aborted", "error"] as const)(
    "F-095 F-433: the same marked bubble grows until the gateway sends %s",
    async (ending) => {
      const old = "Yesterday's disk report.";
      const prompt = person("u-3", 3, ASK, "run-1");
      const history = [person("u-1", 1, ASK), reply("a-2", 2, "old", [words(old)]), prompt];
      const { client, gateway, transcript } = await opened(history);
      const drawn = await draw(client);
      const bubbles = () => all(drawn, "turn-bot");
      const marker = () => all(drawn, "streaming-reply");
      const emit = (seq: number, state: string, text?: string, sessionKey = KEY) =>
        act(async () =>
          gateway.emit("chat", {
            runId: "run-1",
            sessionKey,
            seq,
            state,
            ...(text ? { message: { role: "assistant", content: [words(text)] } } : {}),
          }),
        );
      try {
        await act(async () => frames(gateway, "run-1", start));
        await emit(1, "delta", PARTIAL, "agent:otto:another-task");
        expect(bubbles().map(textOf)).toEqual([old]);
        expect(marker()).toHaveLength(0);
        const first = "The first disk";
        await emit(2, "delta", first);
        expect(bubbles().map(textOf)).toEqual([old, first]);
        const bubble = bubbles()[1]!;
        expect(marker()).toHaveLength(1);
        expect(bubble.findByProps({ testID: "streaming-reply" }).props.accessibilityState).toEqual({
          busy: true,
        });
        const caret = bubble.findByProps({ testID: "streaming-caret" }).props.style;
        expect(Object.assign({}, ...caret)).toMatchObject({
          width: 2,
          backgroundColor: themeFor("light").c["accent-line"],
        });
        expect(textOf(one(drawn, "running-text"))).toBe("Writing");
        await emit(3, "delta", PARTIAL);
        expect(bubbles()[1]).toBe(bubble);
        expect(textOf(bubble)).toBe(PARTIAL);
        expect(marker()).toHaveLength(1);
        if (ending === "aborted") {
          await press(one(drawn, "stop"));
          expect(marker()).toHaveLength(1);
        }
        const text = ending === "final" ? PARTIAL + " has 12 GB." : PARTIAL;
        // Once the run ends, the reply is history's: the client reads it 150 ms after the end, and
        // on a busy machine that read can come before the checks below (#3309). So history holds
        // the reply's row from the end on; one without it would take the bubble away.
        gateway.handlers["chat.history"] = () => ({
          messages: [
            ...history,
            reply("a-4", 4, "run-1", [words(text)], ending === "final" ? "stop" : ending),
          ],
        });
        await emit(4, ending, ending === "final" ? text : undefined);
        expect(bubbles().map(textOf)).toEqual([old, text]);
        expect(marker()).toHaveLength(0);
        // A stop's note says it was cut off, so only a failure's reply is captioned (#2430).
        expect(all(drawn, "incomplete").map(textOf)).toEqual(
          ending === "error" ? ["Couldn't finish"] : [],
        );
        expect(all(drawn, "stop-note")).toHaveLength(ending === "aborted" ? 1 : 0);
        await act(async () => {
          gateway.emit("session.message", { sessionKey: KEY });
          await until(() => transcript().items.some((item) => item.id.startsWith("a-4:")));
        });
        expect(bubbles().map(textOf)).toEqual([old, text]);
        expect(marker()).toHaveLength(0);
        // A stop's note says it was cut off, so only a failure's reply is captioned (#2430).
        expect(all(drawn, "incomplete").map(textOf)).toEqual(
          ending === "error" ? ["Couldn't finish"] : [],
        );
        expect(all(drawn, "stop-note")).toHaveLength(ending === "aborted" ? 1 : 0);
      } finally {
        await act(async () => drawn.renderer.unmount());
        client.stop();
      }
    },
  );
});

describe("the iPhone run line", () => {
  const RUN = "run-plain";
  const finished: RunLineRow = {
    kind: "run-line",
    id: `run-line:${RUN}`,
    runId: RUN,
    head: "Worked · 1 action",
    failed: null,
    problems: "",
    text: "Worked · 1 action",
    model: null,
  };
  type SheetChoice = Parameters<MessageEnv["sheet"]>[1][number];
  async function drawLine(hasDetails: boolean, row = finished) {
    const toggled: boolean[] = [];
    const sheets: { title: string; choices: SheetChoice[] }[] = [];
    const held = {
      scrolls: () => 0,
      sheet: (title: string, choices: SheetChoice[]) => sheets.push({ title, choices }),
    } as unknown as MessageEnv;
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        createElement(
          ThemeContext.Provider,
          { value: themeFor("dark") },
          createElement(RunActivity, {
            id: RUN,
            taskKey: KEY,
            line: null,
            finished: row,
            text: row.text,
            hasDetails,
            bot: BOT,
            open: false,
            // Off screen it doesn't move, so a press only toggles.
            onScreen: false,
            onToggle: (_key, _id, open) => toggled.push(open),
            held,
          }),
        ),
        { createNodeMock },
      );
    });
    const line = renderer.root.find(
      (node) => typeof node.type === "string" && node.props.testID === "run-line",
    );
    return { renderer, line, toggled, sheets };
  }

  it("F-090: with nothing to unfold it is its words alone, with no chevron, and touch and hold still copies its id", async () => {
    const { renderer, line, sheets } = await drawLine(false);
    expect(renderer.root.findAllByType(ChevronIcon)).toHaveLength(0);
    expect(line.props.onPress).toBeUndefined();
    expect(line.props.accessibilityRole).toBe("text");
    expect(line.props.accessibilityState).toBeUndefined();
    expect(line.props.accessibilityValue).toBeUndefined();
    await act(async () => {
      line.props.onPressIn({ nativeEvent: {} });
      line.props.onLongPress({ nativeEvent: {} });
    });
    expect(sheets.map(({ title, choices }) => [title, choices.map(({ label }) => label)])).toEqual([
      [RUN, ["Copy run id"]],
    ]);
    await act(async () => sheets[0]!.choices[0]!.act());
    await act(async () =>
      line.props.onAccessibilityAction({ nativeEvent: { actionName: "copy" } }),
    );
    expect(native.copied).toEqual([RUN, RUN]);
  });

  it("F-090: a failed count is drawn in the line's own colour, as its other counts are", async () => {
    const { renderer } = await drawLine(false, {
      ...finished,
      head: "Worked · 6 actions",
      failed: "1 failed",
      text: "Worked · 6 actions · 1 failed",
    });
    const words = renderer.root.find(
      (node) => typeof node.type === "string" && node.props.testID === "run-line-text",
    );
    expect(words.findAll((node) => typeof node.type === "string").length).toBe(1);
    expect(words.props.children).toContain(" · 1 failed");
    expect(Object.assign({}, ...[words.props.style].flat(4)).color).toBe(
      themeFor("dark").c["text-muted"],
    );
  });

  it("F-090: with something to unfold it keeps its chevron and opens", async () => {
    const { renderer, line, toggled } = await drawLine(true);
    expect(renderer.root.findAllByType(ChevronIcon)).toHaveLength(1);
    expect(line.props.accessibilityRole).toBe("button");
    expect(line.props.accessibilityState).toEqual({ expanded: false });
    await act(async () => line.props.onPress({ nativeEvent: {} }));
    expect(toggled).toEqual([true]);
  });
});

it("F-045: a confirmed change sits between the preceding message and the next turn", () => {
  const items: Transcript["items"] = [
    {
      id: "before",
      role: "user",
      timestamp: 1,
      model: null,
      blocks: [{ kind: "text", text: "Before" }],
    },
    {
      id: "next",
      role: "user",
      timestamp: 3,
      model: null,
      blocks: [{ kind: "text", text: "Next" }],
    },
  ];
  const rows = chatRows(TASK, blank({ items }), BOT.name, 5, LINK, undefined, {
    modelChanges: [
      {
        id: 1,
        target: TASK,
        stamp: { target: 1, gatewayId: "gateway" },
        at: 2,
        patch: { model: "scripted/dev-2" },
        previousEffort: null,
      },
    ],
  });
  expect(
    rows.flatMap((row) => (row.kind === "user" || row.kind === "note" ? [row.text] : [])),
  ).toEqual(["Before", "Model changed to scripted/dev-2", "Next"]);
});

// On the engine ---------------------------------------------------------------------------------

// A turn on a real engine in this process (fixtures/engine-chat.ts), its agent playing the test's
// script: a command that fails, the start of a reply, and a failure; or work, words and a stop.
// The engine's clock stands still in a test, so a run's line names no time.

/** A turn that ran a command that failed, began a reply, and failed with `reason`. */
const failing = (reason = REASON): ScriptStep[] => [
  { type: "work", id: "c1", kind: "command", title: "df -h", status: "failed" },
  { type: "say", pieces: [PARTIAL] },
  { type: "end", outcome: "failed", failure: { kind: "other", message: reason } },
];
const work = (id: string): ScriptStep => ({
  type: "work",
  id,
  kind: "command",
  title: `cat ${id}.md`,
  status: "completed",
});

type OnEngine = {
  chat: EngineChat;
  t: () => Transcript;
  /** Your message, sent from this phone. */
  send: (text?: string) => Promise<unknown>;
};

/** A task on an engine whose agent plays `turns`, paced by `pace` when given. */
async function onEngine(
  turns: ScriptStep[][],
  pace?: ReturnType<typeof paced>,
  agent: { ran?: { model?: string } } = {},
): Promise<OnEngine> {
  const chat = await engineChat(turns, {
    agent: { ...agent, ...(pace ? { clock: pace.clock } : {}) } as never,
  });
  return {
    chat,
    t: () => chat.me.client.state.transcripts[chat.key]!,
    send: (text = ASK) =>
      chat.session.apply({
        type: "sendMessage",
        key: chat.key,
        text,
        mode: "auto",
        attachmentIds: [],
      }),
  };
}
/** Your message's turn on the engine failed, as `failing` plays it. */
async function failedOnEngine(reason = REASON) {
  const made = await onEngine([failing(reason)]);
  await made.send();
  await until(() => made.t().runs[0]?.state === "failed");
  return made;
}

/** The real chat over the engine's client; `refuse` stands in for the runtime's answer. */
async function drawEngine(
  made: OnEngine,
  options: {
    refuse?: (command: BridgeCommand) => Error | null;
    task?: Partial<Task>;
  } = {},
): Promise<Drawn> {
  const { chat } = made;
  const commands: BridgeCommand[] = [];
  const secrets = createSecrets();
  secrets.learn("connection", JSON.stringify({ token: SECRET }));
  const runtime = chat.runtime({
    send: (command: BridgeCommand) => {
      commands.push(command);
      const refused = options.refuse?.(command);
      return refused ? Promise.reject(refused) : chat.session.apply(command);
    },
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
  } as never);
  const client = chat.me.client;
  function Live() {
    const live = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(Chat, {
      state: live,
      bot: chat.bot(),
      task: {
        ...live.tasksByBot[chat.botId]!.find((row) => row.key === chat.key)!,
        ...options.task,
      },
      now: 0,
      onBack: () => {},
      onRead: () => {},
    });
  }
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(ThemeContext.Provider, { value: themeFor("light") }, createElement(Live)),
      ),
      { createNodeMock },
    );
  });
  onTestFinished(async () => {
    await act(async () => renderer.unmount());
  });
  return { renderer, commands };
}

describe("how a run ended on the engine, in the chat's rows (#55)", () => {
  it("F-102 F-090 F-092 F-433: a failed turn keeps its reply, marked Couldn't finish, then ends in its card in the desktop's words, then its run line with the failed count", async () => {
    const { t } = await failedOnEngine();
    expect(kinds(t()).filter((kind) => kind !== "stamp")).toEqual([
      "user",
      "bot",
      "note",
      "turn-error",
      "run-line",
    ]);
    expect(shown(t()).find((row) => row.kind === "note")).toMatchObject({
      text: "Couldn't finish",
    });
    expect(rowOf(t(), "turn-error")).toMatchObject({
      runId: t().runs[0]!.id,
      title: "Otto couldn't finish this turn",
      reason: REASON,
      tryAgain: "offered",
    });
    expect(rowOf(t(), "run-line")).toMatchObject({
      head: "Couldn't finish · 1 action",
      failed: "1 failed",
      text: "Couldn't finish · 1 action · 1 failed",
    });
  });

  it("F-433: a reply a stop cut off ends in its stop's note alone, with no Couldn't finish over it (#2430); a complete one has no note", async () => {
    const pace = paced();
    const made = await onEngine([[{ type: "say", pieces: [PARTIAL] }, PAUSE]], pace);
    await made.send();
    await until(() => made.t().runs[0]?.text === PARTIAL);
    await made.chat.session.apply({
      type: "stopRun",
      key: made.chat.key,
      runId: made.t().runs[0]!.id,
    });
    await until(() => made.t().runs[0]?.state === "stopped");
    const rows = shown(made.t()).filter((row) => row.kind !== "stamp");
    expect(rows.map((row) => row.kind)).toEqual(["user", "bot", "ending"]);
    expect(rows[2]).toMatchObject({ text: "Stopped after 0s. Completed actions are not undone." });

    const done = await onEngine([[{ type: "say", pieces: [PARTIAL] }]]);
    await done.send();
    await until(() => done.t().runs[0]?.state === "completed");
    expect(kinds(done.t())).not.toContain("note");
    expect(kinds(done.t())).not.toContain("ending");
  });

  it("F-090: the run line follows its reply at the foot; none while it runs, none with no action", async () => {
    const pace = paced();
    const made = await onEngine(
      [[work("c1"), work("c2"), PAUSE, { type: "say", pieces: ["Both disks have room."] }]],
      pace,
    );
    await made.send();
    await until(() => made.t().runs[0]?.steps.length === 2);
    // While it runs: no line.
    expect(kinds(made.t())).not.toContain("run-line");
    await pace.next();
    await until(() => made.t().runs[0]?.state === "completed");
    // Its reply at the foot, then the line.
    expect(kinds(made.t()).slice(-2)).toEqual(["bot", "run-line"]);
    expect(rowOf(made.t(), "run-line")?.text).toBe("Worked · 2 actions");

    // A run with no action has no line.
    const plain = await onEngine([[{ type: "say", pieces: ["Yes."] }]]);
    await plain.send();
    await until(() => plain.t().runs[0]?.state === "completed");
    expect(kinds(plain.t())).not.toContain("run-line");
  });

  it("F-090: a stopped action run ends with the stop note and one line counting its calls", async () => {
    const pace = paced();
    const made = await onEngine([[work("c1"), work("c2"), PAUSE]], pace);
    await made.send();
    await until(() => made.t().runs[0]?.steps.length === 2);
    await made.chat.session.apply({
      type: "stopRun",
      key: made.chat.key,
      runId: made.t().runs[0]!.id,
    });
    await until(() => made.t().runs[0]?.state === "stopped");
    expect(kinds(made.t()).slice(-2)).toEqual(["ending", "run-line"]);
    expect(rowOf(made.t(), "run-line")?.text).toBe("Stopped · 2 actions");
  });
});

describe("the failed turn's card on the engine, pressed (#55)", () => {
  it("F-102: Try again sends the same message again as a new run, once however often it is pressed before the engine answers", async () => {
    const made = await failedOnEngine();
    const drawn = await drawEngine(made);
    const id = made.t().runs[0]!.anchorItemId!;
    made.chat.held.hold();
    await act(async () => {
      const retry = one(drawn, "turn-error-retry");
      retry.props.onPress({ nativeEvent: {} });
      retry.props.onPress({ nativeEvent: {} });
    });
    expect(of(drawn, "sendAgain")).toEqual([
      { type: "sendAgain", key: made.chat.key, messageId: id },
    ]);
    await act(() => made.chat.held.release());
    // The engine runs the message again: a new run, once.
    await act(() => until(() => made.t().runs.length === 2));
    await act(() => sleep(30));
    expect(made.t().runs).toHaveLength(2);
    expect(made.t().runs[1]!.id).not.toBe(made.t().runs[0]!.id);
    expect(made.chat.sent("message.send")).toEqual([
      { taskId: made.chat.key, text: ASK },
      expect.objectContaining({ taskId: made.chat.key, text: ASK }),
    ]);
  });

  it("#3828: iPhone names the busy agent and offers Try again before Details", async () => {
    const made = await onEngine([
      [{ type: "end", outcome: "failed", failure: { kind: "busy", message: "Overloaded" } }],
    ]);
    await made.send();
    await until(() => made.t().runs[0]?.state === "failed");
    const drawn = await drawEngine(made);
    expect(textOf(one(drawn, "turn-error-title"))).toBe("Codex is busy right now");
    const buttons = one(drawn, "turn-error").findAll(
      (node) => typeof node.type === "string" && node.props.accessibilityRole === "button",
    );
    expect(buttons.map(textOf).filter(Boolean)).toEqual(["Try again", "Details"]);
    await press(one(drawn, "turn-error-raw-toggle"));
    expect(textOf(one(drawn, "turn-error-raw"))).toContain("Overloaded");
  });

  it("#3774: Try again is the card's main button, filled as the main one, and Details is beside it; a card that asks for another model first keeps it grey", async () => {
    const { c } = themeFor("light");
    const fill = (drawn: Drawn) =>
      [one(drawn, "turn-error-retry").props.style({ pressed: false })]
        .flat()
        .find((style: { backgroundColor?: string }) => style?.backgroundColor)?.backgroundColor;
    const drawn = await drawEngine(await failedOnEngine());
    expect(fill(drawn)).toBe(c["bg-inverse"]);
    expect(one(drawn, "turn-error-raw-toggle")).toBeDefined();
    const refused = await onEngine([
      [{ type: "end", outcome: "failed", failure: { kind: "model_refused" } }],
    ]);
    await refused.send();
    await until(() => refused.t().runs[0]?.state === "failed");
    expect(refused.t().runs[0]!.error?.kind).toBe("model-refused");
    expect(fill(await drawEngine(refused))).toBe(c["button-fill"]);
  });

  it("F-301: a failed turn on the engine offers no Copy request ID and no Raw payload: the engine reports neither", async () => {
    const made = await failedOnEngine(`${REASON} Key ${SECRET}.`);
    expect(made.t().runs[0]!.requestId ?? null).toBeNull();
    const drawn = await drawEngine(made);
    expect(all(drawn, "turn-error-copy")).toHaveLength(0);
    await press(one(drawn, "turn-error-raw-toggle"));
    expect(all(drawn, "turn-error-payload-toggle")).toHaveLength(0);
    expect(textOf(drawn.renderer.root)).not.toContain(SECRET);
  });

  it("F-102: Dismiss folds the card to its line, which opens it again, VoiceOver going to each", async () => {
    const made = await failedOnEngine();
    const first = await drawEngine(made);
    await press(one(first, "turn-error-raw-toggle"));
    await press(one(first, "turn-error-dismiss"));
    await act(async () => first.renderer.unmount());
    const drawn = await drawEngine(made);
    await act(() => until(() => made.t()?.status === "ready"));
    expect(all(drawn, "turn-error")).toHaveLength(0);
    expect(textOf(one(drawn, "turn-error-line"))).toBe("Otto couldn't finish this turn");
    await press(one(drawn, "turn-error-line"));
    expect(all(drawn, "turn-error")).toHaveLength(1);
    expect(all(drawn, "turn-error-line")).toHaveLength(0);
    expect(all(drawn, "turn-error-raw")).toHaveLength(1);
    expect(native.focused).toEqual([1, 2]);
  });

  it("F-102: VoiceOver hears a turn the chat followed fail once, in its card's words", async () => {
    const pace = paced();
    const made = await onEngine(
      [
        [
          { type: "work", id: "c1", kind: "command", title: "df -h", status: "failed" },
          PAUSE,
          { type: "end", outcome: "failed", failure: { kind: "other", message: REASON } },
        ],
      ],
      pace,
    );
    const drawn = await drawEngine(made);
    await act(async () => {
      await made.send();
      await until(() => made.t().runs[0]?.steps.length === 1);
    });
    await act(async () => {
      await pace.next();
      await until(() => made.t().runs[0]?.state === "failed");
    });
    await act(() => sleep(20));
    const heard = () => native.announced.filter((words) => words.includes("couldn't finish"));
    expect(heard()).toEqual([`Otto couldn't finish this turn. ${REASON}`]);
    await press(one(drawn, "turn-error-dismiss"));
    await press(one(drawn, "turn-error-line"));
    expect(heard()).toHaveLength(1);
  });

  it("F-090: a tap on the run line opens the run's record, only what was reported and no run id", async () => {
    const drawn = await drawEngine(await failedOnEngine(), { task: { effort: "high" } });
    expect(all(drawn, "run-record")).toHaveLength(0);
    await press(one(drawn, "run-line"));
    expect(textOf(one(drawn, "run-record"))).toContain("requested effort high");
    expect(all(drawn, "run-id")).toHaveLength(0);
    expect(all(drawn, "copy-run-id")).toHaveLength(0);
    await press(one(drawn, "run-line"));
    expect(all(drawn, "run-record")).toHaveLength(0);
  });

  it("F-090: with no model and no effort reported, the opened run line has no record", async () => {
    const made = await failedOnEngine();
    // The engine's task names no effort of its own.
    expect(made.chat.task().effort).toBeUndefined();
    const drawn = await drawEngine(made);
    await press(one(drawn, "run-line"));
    expect(all(drawn, "run-record")).toHaveLength(0);
    const shownText = textOf(drawn.renderer.root);
    expect(shownText).not.toContain("not reported");
    expect(shownText).not.toContain(made.t().runs[0]!.id);
  });

  it("F-090: touch and hold on the run line offers Copy run id, under the run's id", async () => {
    const made = await failedOnEngine();
    const id = made.t().runs[0]!.id;
    const drawn = await drawEngine(made);
    const line = one(drawn, "run-line");
    await act(async () => {
      line.props.onPressIn({ nativeEvent: {} });
      line.props.onLongPress({ nativeEvent: {} });
    });
    const sheet = native.sheets.at(-1)!;
    expect(sheet.options.title).toBe(id);
    const choices = sheet.options.options.filter((_, i) => i !== sheet.options.cancelButtonIndex);
    expect(choices).toEqual(["Copy run id"]);
    await act(async () => sheet.choose(sheet.options.options.indexOf("Copy run id")));
    expect(native.copied).toEqual([id]);
    // VoiceOver reaches the same copy as an action on the line.
    await act(async () =>
      line.props.onAccessibilityAction({ nativeEvent: { actionName: "copy" } }),
    );
    expect(native.copied).toEqual([id, id]);
  });
});
