// How a run ended, on iPhone (#55, #56; conversation.md, sections 7.7, 16 and 17): the failed
// turn's card, "Couldn't finish", the run line and Stop's note. The rows are the chat's own (`chatRows`,
// `withOutgoing`) over a real engine in this process (fixtures/engine-chat.ts) whose agent plays the
// test's script, or over plain runs; the presses are the real chat's, drawn over the engine's
// client and session. Every name and text is invented.

import {
  AttachmentStore,
  createStore,
  emptyActivity,
  initialState,
  newRun,
  STOPPED_BEFORE_IT_REACHED,
  type BotBinding,
  type BridgeCommand,
  type ClawtrateState,
  type EngineAgent,
  type GatewayAccount,
  type GatewayStamp,
  type Routine,
  type Run,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import {
  createEngineSession,
  OutcomeUnknownError,
  type EngineClient,
} from "@clawtrate/engine-client";
import { createElement, Fragment, useState, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { KEY } from "../../../packages/core/test/client-harness.ts";
import { until } from "../../../packages/core/test/helpers.ts";
import { peer, stamp } from "../../../packages/engine-client/test/engine.ts";
import { HELP_WORDS, OUTCOME_WORDS } from "../../../packages/ui/src/help-prompt.ts";
import { runNoteWords } from "../../../packages/ui/src/routines/refusals.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import { createDrafts } from "../src/drafts.ts";
import { ChevronIcon } from "../src/components/icons.tsx";
import type { MessageEnv } from "../src/components/MessageActions.tsx";
import { RunActivity } from "../src/components/RunActivity.tsx";
import { TurnError } from "../src/components/RunEnd.tsx";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createSecrets } from "../src/host/secrets.ts";
import {
  endingRows,
  stopNotices,
  type EndingRow,
  type RunLineRow,
  type TurnErrorRow,
} from "../src/presentation/endings.ts";
import { withOutgoing } from "../src/presentation/outbox.ts";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { Chat } from "../src/screens/Chat.tsx";
import { TaskInfo } from "../src/screens/TaskInfo.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { chatRows } from "../src/transcript.ts";
import {
  drawOver,
  engineChat,
  paced,
  PAUSE,
  type EngineChat,
  type ScriptStep,
} from "./fixtures/engine-chat.ts";
import { toolStep } from "./fixtures/run-model.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";
import { mount, waitForScreen } from "./fixtures/render.ts";
import { connected, plainClient } from "./fixtures/plain-chat.ts";
import { deferred, memoryStorage, sleep } from "./fixtures/waits.ts";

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
  SafeAreaListener: "SafeAreaListener",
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
        "Also stopped: 1 helper run and Marlow.",
        "The message to pip may or may not have been delivered.",
      ].join("\n"),
    );
    // A completed run has no note.
    expect(noteOf(ended("completed"))).toBeNull();
  });

  it("#4854: no line for a run that read one answer while the bot still waits for another's, then the line once that one ends", () => {
    const answer = { id: "m-june", role: "user" as const, sender: "bot" as const, timestamp: 2 };
    const items = [
      { ...answer, blocks: [{ kind: "text" as const, text: "Hourly." }], model: null },
    ];
    const from = { sourceSessionKey: "june-1", sourceTool: null, senderLabel: "June" };
    const interSession = [
      { ...from, itemId: answer.id, text: "Hourly.", senderAgentId: "june", timestamp: 2 },
    ];
    const read = ended("completed", {
      ...{ id: "run-2", anchorItemId: answer.id, anchorKeyed: true, endReadWhole: true as const },
    });
    const asked = (going: boolean) =>
      ended("completed", {
        id: "run-1",
        steps: ["june-1", "otto-1"].map((taskId) =>
          toolStep(taskId, "message_bot", {
            status: "done",
            messaged: { taskId, ...(going && taskId === "otto-1" && { going: true as const }) },
          }),
        ),
      });
    // Only the other run changes: nothing else this one's rows are kept from does.
    const chat = blank({ items, interSession });
    const said = (going: boolean) =>
      endingRows(read, { ...chat, runs: [asked(going), read] }, "Ada", true)
        .filter((row) => row.kind === "no-reply")
        .map((row) => row.text);
    expect(said(true)).toEqual([]);
    expect(said(false)).toEqual(["Ada finished without replying."]);
    expect(said(true)).toEqual([]);
  });

  it("#3774: a run stopped on timeouts says how many steps in a row got no answer", () => {
    expect(noteOf(ended("stopped", { stoppedForTimeouts: 3 }))).toBe(
      "Stopped: 3 steps in a row got no answer. The computer Otto works on may not be responding. Completed actions are not undone.",
    );
  });

  const REFUSED = "That turn does not exist.";

  it("F-103: a Stop the engine refused is a notice until it is dismissed", () => {
    const t = blank({ runs: [ended("running", { stopError: REFUSED, stopErrorAt: 1_000 })] });
    const notice = {
      id: `run-s:1000:${REFUSED}`,
      title: "Couldn't stop Otto.",
      reason: REFUSED,
      stop: "run-s",
    };
    // Try again while it is the run Stop stops here; then only Dismiss.
    expect(stopNotices(t, "Otto", new Map(), "run-s")).toEqual([{ ...notice, again: true }]);
    expect(stopNotices(t, "Otto", new Map(), null)).toEqual([notice]);
    // Dismiss keeps the notice's id by its run (Composer.tsx).
    expect(stopNotices(t, "Otto", new Map([["run-s", notice.id]]), null)).toEqual([]);
  });

  it("#5625: a dismissed refusal is that one only: the next, in the same words, is said again", () => {
    const at = (stopErrorAt: number) =>
      blank({ runs: [ended("running", { stopError: REFUSED, stopErrorAt })] });
    const [first] = stopNotices(at(1_000), "Otto", new Map(), null);
    const dismissed = new Map([["run-s", first!.id]]);
    expect(stopNotices(at(1_000), "Otto", dismissed, null)).toEqual([]);
    expect(stopNotices(at(2_000), "Otto", dismissed, null)).toEqual([
      { id: `run-s:2000:${REFUSED}`, title: "Couldn't stop Otto.", reason: REFUSED, stop: "run-s" },
    ]);
  });

  it("#5625: a Stop no answer came to says Otto may still be working, in the Mac's words, and is dismissed like any other", () => {
    const unconfirmed = ended("running", {
      ...{ stopError: "The engine didn't confirm it.", stopErrorAt: 1_000 },
      stopUnconfirmed: true,
    });
    const t = blank({ runs: [unconfirmed] });
    const [notice] = stopNotices(t, "Otto", new Map(), "run-s");
    expect(notice).toEqual({
      id: "run-s:1000:The engine didn't confirm it.",
      title: "Otto may still be working.",
      reason: "Clawtrate couldn't confirm that it stopped.",
      stop: "run-s",
      again: true,
    });
    expect(stopNotices(t, "Otto", new Map([["run-s", notice!.id]]), "run-s")).toEqual([]);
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

it("#1383: a change still ahead of the messages holds back none made after it", () => {
  const change = (id: number, at: number, text: string) => ({
    ...{ id, target: TASK, stamp: { target: 1, gatewayId: "gateway" }, at, text },
    ...{ patch: { model: "scripted/dev-2" }, previousEffort: null },
  });
  const item = (id: string, timestamp: number) => ({
    ...{ id, role: "user" as const, timestamp, model: null },
    blocks: [{ kind: "text" as const, text: id }],
  });
  const items = [item("Before", 1), item("Next", 3)];
  const rows = chatRows(TASK, blank({ items }), BOT.name, 5, LINK, undefined, {
    modelChanges: [change(1, 9, "ahead"), change(2, 2, "changed")],
  });
  expect(
    rows.flatMap((row) => (row.kind === "user" || row.kind === "note" ? [row.text] : [])),
  ).toEqual(["Before", "changed", "Next", "ahead"]);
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

/**
 * The real chat over the engine's client; `refuse` stands in for the runtime's answer. `beside`:
 * on the open Duo, with Task info beside the chat at the page the chat asks for, as `App.tsx`
 * holds it.
 */
async function drawEngine(
  made: OnEngine,
  options: {
    refuse?: (command: BridgeCommand) => Error | null;
    task?: Partial<Task>;
    beside?: true;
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
    const [left, setLeft] = useState<{ opened: GatewayStamp; model?: "task" | "bot" } | null>(null);
    const bot = chat.bot();
    const task = {
      ...live.tasksByBot[chat.botId]!.find((row) => row.key === chat.key)!,
      ...options.task,
    };
    return createElement(
      Fragment,
      null,
      createElement(Chat, {
        state: live,
        bot,
        task,
        now: 0,
        onBack: () => {},
        onRead: () => {},
        ...(options.beside && {
          onInfo: (opened: GatewayStamp, _file?: unknown, model?: "task" | "bot") =>
            setLeft({ opened, ...(model && { model }) }),
        }),
      }),
      left &&
        createElement(TaskInfo, {
          state: live,
          opened: left.opened,
          task,
          bot,
          transcript: live.transcripts[task.key],
          left: 0,
          besideChat: true,
          ownScreen: true,
          model: left.model,
          onClose: () => setLeft(null),
          onPreviewChat: undefined,
        }),
    );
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
  it("#4033: a failed run keeps its rows while the next reply streams", async () => {
    const { chat, t, send } = await onEngine([
      failing(),
      [{ type: "say", pieces: ["A new", " answer", "."] }],
    ]);
    await send();
    await until(() => t().runs[0]?.state === "failed");
    chat.held.hold();
    const sent = send("Try something else");
    const rows = () =>
      endingRows(t().runs[0]!, t(), "Otto", true, chat.me.client.state.bots, "Mac");
    await chat.held.releaseUntil(() => t().live?.text === "A new");
    const first = rows();
    expect(first.map((row) => row.kind)).toEqual(["turn-error", "run-line"]);
    await chat.held.releaseUntil(() => t().live?.text === "A new answer");
    expect(rows()).toBe(first);
    await chat.held.release();
    await sent;
  });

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

  it("#1422: a page starting inside a finished run keeps its Worked line before the next message and only the latest line at the foot", async () => {
    const { chat, t, send } = await onEngine([
      [work("c1"), { type: "say", pieces: ["Both disks have room."] }],
      [work("c2"), work("c3"), { type: "say", pieces: ["The first has 40 GB free."] }],
    ]);
    await send();
    await until(() => t().runs[0]?.state === "completed");
    await send("How much on the first?");
    await until(() => t().runs[1]?.state === "completed");

    // Reopen at the first reply, with the message that started its run on the previous page.
    const reader = await peer(chat.address, {
      rewrite(frame) {
        if (frame.t === "follow" && frame.stream === "task") frame.limit = 3;
      },
    });
    await reader.apply({ type: "openSession", key: chat.key });
    await until(() => reader.client.state.transcripts[chat.key]?.status === "ready");
    const page = reader.client.state.transcripts[chat.key]!;
    expect(page.hasMore).toBe(true);
    expect(shown(page).filter((row) => row.kind !== "stamp")).toMatchObject([
      { kind: "bot", text: "Both disks have room." },
      { kind: "run-line", runId: t().runs[0]!.id, text: "Worked · 1 action" },
      { kind: "user", text: "How much on the first?" },
      { kind: "bot", text: "The first has 40 GB free." },
      { kind: "run-line", runId: t().runs[1]!.id, text: "Worked · 2 actions" },
    ]);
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
    expect(buttons.map(textOf).filter(Boolean)).toEqual(["Try again", "Get help", "Details"]);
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

  it("#5645: Jump to latest stays off the card the latest run ended in, under its run line, and comes back once the card is out of view", async () => {
    const drawn = await drawEngine(await failedOnEngine());
    const transcript = one(drawn, "transcript");
    let row = one(drawn, "turn-error").parent!;
    while (typeof row.props.onLayout !== "function") row = row.parent!;
    // As at the largest text size: the card is twice as tall as the chat, and the chat ends in it.
    await act(async () => {
      transcript.props.onLayout({ nativeEvent: { layout: { width: 390, height: 600 } } });
      transcript.props.onContentSizeChange(390, 3_000);
      row.props.onLayout({
        nativeEvent: { layout: { x: 0, y: 1_700, width: 390, height: 1_200 } },
      });
    });
    const at = (y: number) =>
      act(async () =>
        transcript.props.onScroll({
          nativeEvent: {
            contentOffset: { y },
            contentSize: { height: 3_000 },
            layoutMeasurement: { height: 600 },
          },
        }),
      );
    await at(2_000);
    expect(all(drawn, "jump-to-latest")).toHaveLength(0);
    await at(0);
    expect(all(drawn, "jump-to-latest")).toHaveLength(1);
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
    // The chat is open while the turn runs, so it records the effort the turn asked for.
    const pace = paced();
    const made = await onEngine([[PAUSE, ...failing(REASON)]], pace);
    const drawn = await drawEngine(made, { task: { effort: "high" } });
    await act(async () => {
      await made.send();
      await until(() => made.t().runs[0]?.state === "running");
    });
    await act(async () => {
      await pace.next();
      await until(() => made.t().runs[0]?.state === "failed");
    });
    expect(all(drawn, "run-record")).toHaveLength(0);
    await press(one(drawn, "run-line"));
    expect(textOf(one(drawn, "run-record"))).toContain("requested effort high");
    expect(all(drawn, "run-id")).toHaveLength(0);
    expect(all(drawn, "copy-run-id")).toHaveLength(0);
    await press(one(drawn, "run-line"));
    expect(all(drawn, "run-record")).toHaveLength(0);
  });

  it("#5922: a run that ended before the chat saw it, as after the app restarts, shows no effort, not the chat's effort today", async () => {
    const drawn = await drawEngine(await failedOnEngine(), { task: { effort: "high" } });
    await press(one(drawn, "run-line"));
    expect(textOf(drawn.renderer.root)).not.toContain("requested effort");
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

describe("a run stopped before its bot had the message, in the chat on iPhone", () => {
  it("#8692: Send again under its note sends that message once, and then goes", async () => {
    const pace = paced();
    const made = await onEngine([[PAUSE], [{ type: "say", pieces: ["Noted."] }]], pace);
    const { chat, t, send } = made;
    await send();
    await until(() => t().runs[0]?.state === "running");
    const { messageId } = await chat.session.apply({
      type: "sendMessage",
      key: chat.key,
      text: "And the attic?",
      mode: "queue",
      attachmentIds: [],
    });
    const waits = () => t().runs.find((run) => run.anchorItemId === messageId);
    await until(() => waits() !== undefined);
    await chat.session.apply({ type: "stopRun", key: chat.key, runId: waits()!.id });
    await until(() => waits()?.state === "stopped");

    const drawn = await drawEngine(made);
    expect(textOf(one(drawn, "stop-note"))).toBe(STOPPED_BEFORE_IT_REACHED);
    await press(one(drawn, "stop-note-send-again"));
    expect(of(drawn, "sendAgain")).toEqual([{ type: "sendAgain", key: chat.key, messageId }]);
    await act(() => until(() => waits()?.sentAgain === true));
    expect(all(drawn, "stop-note-send-again")).toEqual([]);
    expect(textOf(one(drawn, "stop-note"))).toBe("Stopped before it reached the bot.");
  });
});

describe("#5625: a Stop the engine refused, on iPhone", () => {
  it("#5625: is a notice in the engine's words whose Try again stops that run, and it goes once the run ends by itself", async () => {
    const pace = paced();
    const made = await onEngine(
      [[PAUSE, { type: "say", pieces: ["Both disks have room."] }]],
      pace,
    );
    await made.send();
    await until(() => made.t().runs[0]?.state === "running");
    const drawn = await drawEngine(made);
    const runId = made.t().runs[0]!.id;
    // The engine refuses a Stop of a turn it doesn't have.
    made.chat.held.rewrite = (frame) => {
      if (frame.kind === "turn.stop") (frame.payload as { turnId: string }).turnId = "gone";
    };
    await press(one(drawn, "stop"));
    await act(() => until(() => all(drawn, "stop-notice").length === 1));
    expect(textOf(one(drawn, "stop-notice"))).toContain(
      "Couldn't stop Otto.That turn does not exist.",
    );
    await press(one(drawn, "stop-notice-retry"));
    await act(() => until(() => made.chat.sent("turn.stop").length === 2));
    await act(() => until(() => made.t().runs[0]?.stopError === "That turn does not exist."));
    const stop = { type: "stopRun", key: made.chat.key, runId };
    expect(of(drawn, "stopRun")).toEqual([stop, stop]);
    expect(all(drawn, "stop-notice")).toHaveLength(1);

    await act(() => pace.next());
    await act(() => until(() => made.t().runs[0]?.state === "completed"));
    expect(all(drawn, "stop-notice")).toHaveLength(0);
  });
});

describe("#1649: Get help on a failed run, on iPhone", () => {
  /** The sheet shows the engine's answer: it no longer says Checking…. */
  const checked = (drawn: Drawn) =>
    all(drawn, "help-sheet").length === 1 && all(drawn, "help-status").length === 0;

  it("#8258: the last failed run opens Update in Get help for a program that blocks this bot, then offers the message again", async () => {
    const made = await onEngine([
      [{ type: "end", outcome: "failed", failure: { kind: "other", tooOldToAsk: true } }],
      [{ type: "end", outcome: "finished" }],
    ]);
    await made.send();
    await until(() => made.t().runs[0]?.state === "failed");
    const drawn = await drawEngine(made);
    const { store } = made.chat.me.client;
    const current = { agent: "codex", state: "ready" } as EngineAgent;
    const old = { ...current, programNeeds: "asks", canUpdate: true } as const;
    const show = (program: EngineAgent, permissions: "ask" | "full") =>
      act(async () =>
        store.update((state) => ({
          ...state,
          bots: state.bots.map((bot) => ({ ...bot, permissions })),
          engineAgents: [program],
        })),
      );
    await show(old, "full");
    expect(textOf(one(drawn, "turn-error-help"))).toBe("Get help");
    await show(old, "ask");
    expect(textOf(one(drawn, "turn-error-help"))).toBe("Update");
    await press(one(drawn, "turn-error-help"));
    await act(() => until(() => checked(drawn)));
    expect(textOf(one(drawn, "update-codex"))).toBe("Update");
    expect(of(drawn, "updateAgent")).toEqual([]);
    await show(current, "ask");
    await act(() => until(() => checked(drawn)));
    expect(all(drawn, "update-codex")).toHaveLength(0);
    await press(one(drawn, "help-close"));
    expect(textOf(one(drawn, "turn-error-help"))).toBe("Get help");
    await press(one(drawn, "turn-error-retry"));
    expect(of(drawn, "sendAgain")).toHaveLength(1);
    await act(() => until(() => made.t().runs[1]?.state === "completed"));
  });

  it("#1649: a failed run's Get help opens a sheet of the engine's checks in the Mac's words, and Check again checks the same run", async () => {
    const made = await failedOnEngine();
    const drawn = await drawEngine(made);
    const run = made.t().runs[0]!;
    expect(all(drawn, "help-sheet")).toHaveLength(0);
    await press(one(drawn, "turn-error-help"));
    expect(of(drawn, "helpCheck")).toEqual([
      {
        type: "helpCheck",
        subject: { botId: made.chat.botId, run: { key: made.chat.key, runId: run.id } },
      },
    ]);
    await act(() => until(() => checked(drawn)));
    const sheet = one(drawn, "help-sheet");
    expect(textOf(one(drawn, "help-title"))).toBe("Get help");
    expect(textOf(sheet)).toContain(HELP_WORDS.engineLead);
    // Each check is its line, its reason and where it came from, read by VoiceOver as one.
    const checks = made.chat.me.client.state.help!.checks;
    expect(checks.map((each) => each.id)).toEqual([
      "engine",
      "program",
      "subscription",
      "folder",
      "space",
      "attempt",
    ]);
    for (const check of checks) {
      const row = one(drawn, `help-${check.id}`);
      expect(textOf(row)).toBe(`${check.line}${check.reason}From: ${check.source}`);
      expect(modifierOf(row.props, "accessibilityLabel")).toBe(
        `${OUTCOME_WORDS[check.outcome]}: ${check.line} ${check.reason} From: ${check.source}`,
      );
    }
    expect(textOf(one(drawn, "help-engine"))).toContain(
      "Clawtrate is connected to your bots' engine.",
    );
    expect(textOf(one(drawn, "help-attempt"))).toContain("didn't say why.");
    expect(one(drawn, "help-attempt").find((node) => node.props.systemName).props.systemName).toBe(
      "exclamationmark.triangle.fill",
    );

    await press(one(drawn, "help-check"));
    expect(of(drawn, "helpCheck").at(-1)).toEqual({ type: "helpCheck" });
    await act(() => until(() => checked(drawn)));
    expect(made.chat.me.client.state.help!.subject).toEqual({
      botId: made.chat.botId,
      run: { key: made.chat.key, runId: run.id },
    });

    await press(one(drawn, "help-close"));
    expect(of(drawn, "helpClose")).toHaveLength(1);
    expect(all(drawn, "help-sheet")).toHaveLength(0);
    expect(made.chat.me.client.state.help).toBeNull();
  });

  it("#1649: while the engine checks, the sheet says Checking… and Check again waits", async () => {
    const made = await failedOnEngine();
    const drawn = await drawEngine(made);
    made.chat.held.hold();
    await press(one(drawn, "turn-error-help"));
    expect(textOf(one(drawn, "help-status"))).toBe("Checking…");
    expect(one(drawn, "help-check").props.accessibilityState).toMatchObject({ disabled: true });
    await act(() => made.chat.held.release());
    await act(() => until(() => checked(drawn)));
  });
});

describe("#5230: Change model in Get help on a run whose model was refused, on iPhone", () => {
  /** A run of a chat whose agent wouldn't run its model, with Get help open on its checks. */
  async function helpOn(options: Parameters<typeof drawEngine>[1]) {
    const made = await onEngine([
      [{ type: "end", outcome: "failed", failure: { kind: "model_refused" } }],
    ]);
    await made.send();
    await until(() => made.t().runs[0]?.state === "failed");
    const drawn = await drawEngine(made, options);
    await press(one(drawn, "turn-error-help"));
    await act(() =>
      until(() => all(drawn, "help-sheet").length === 1 && all(drawn, "help-status").length === 0),
    );
    return drawn;
  }

  /** The page Change model leads to, as on the Mac: the bot's, unless the chat has its own. */
  const pages = [
    [{}, "bot-model-page", "task-model-page"],
    [{ modelOverride: "scripted/dev-2" }, "task-model-page", "bot-model-page"],
  ] as const;

  it("#5230: opens the bot's Model page for a chat without a model of its own, and the chat's for one with", async () => {
    for (const [task, page, other] of pages) {
      const drawn = await helpOn({ task });
      const fix = one(drawn, "help-attempt-fix");
      expect(fix.props.label).toBe("Change model");
      expect(all(drawn, page)).toHaveLength(0);
      await press(fix);
      expect(all(drawn, "help-sheet")).toHaveLength(0);
      expect(one(drawn, page)).toBeDefined();
      expect(all(drawn, other)).toHaveLength(0);
    }
  });

  it("#5230: on the open Duo, opens that page beside the chat, the bot's for a chat without a model of its own and the chat's for one with", async () => {
    for (const [task, page, other] of pages) {
      const drawn = await helpOn({ task, beside: true });
      await press(one(drawn, "help-attempt-fix"));
      expect(all(drawn, "help-sheet")).toHaveLength(0);
      // One Task info, beside the chat: not one over it.
      expect(one(drawn, "task-info").props.accessibilityViewIsModal).toBe(false);
      expect(one(drawn, page)).toBeDefined();
      expect(all(drawn, other)).toHaveLength(0);
    }
  });
});

describe("#5276: Run now on a routine's failed run, on iPhone", () => {
  const ROUTINE = {
    id: "backup",
    botId: "otto",
    name: "Nightly backup",
    enabled: true,
    lastStatus: "error",
    lastRunAt: 10,
    runningAt: null,
  } as unknown as Routine;
  const failed = ended("failed", {
    id: "run-r",
    anchorItemId: "m1",
    startedAt: 11,
    endedAt: 12,
    error: { message: REASON, kind: "other" },
  });
  /** The failed run's card, its message the routine's or, `own`, the person's. */
  const cardOf = (own = false, run: Run = failed) =>
    endingRows(
      run,
      blank({
        items: [
          {
            ...{ id: "m1", role: "user", timestamp: 9, model: null },
            blocks: [{ kind: "text", text: ASK }],
            ...(!own && { sender: "check-in" as const, routineId: ROUTINE.id }),
          },
        ],
        runs: [run],
      }),
      "Otto",
      true,
      [],
      "Mac",
    ).find((row): row is TurnErrorRow => row.kind === "turn-error")!;
  const CONNECTION = {
    ...initialState.connection,
    ...{ status: "connected" as const, engine: true as const, computer: "Mac" },
    ...{ canOperate: true, canManage: true, gatewayId: "engine-a", target: 1 },
  };

  /** The card drawn over `held` routines; `answer` stands for the engine's answer to Run now. */
  async function drawCard(
    held: Routine[],
    options: {
      own?: boolean;
      count?: number;
      connection?: Partial<ClawtrateState["connection"]>;
      answer?: () => Promise<unknown>;
    } = {},
  ) {
    const store = createStore<ClawtrateState>({
      ...initialState,
      connection: { ...CONNECTION, ...options.connection },
      routines: { ...initialState.routines, status: "loaded", listedOn: 4, routines: held },
      tasksByBot: { otto: [TASK as Task] },
    });
    const commands: BridgeCommand[] = [];
    const opened: unknown[] = [];
    const runtime = {
      client: { store },
      engine: true,
      redact: (text: string) => text,
      send: (command: BridgeCommand) => {
        commands.push(command);
        return options.answer?.() ?? Promise.resolve({ status: "started", runId: null });
      },
    } as unknown as Runtime;
    const env = {
      ...{ taskKey: KEY, botId: "otto", bot: "Otto", opened: { gatewayId: "engine-a", target: 1 } },
      onOpenTask: (target: unknown) => opened.push(target),
    };
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        createElement(
          RuntimeContext.Provider,
          { value: runtime },
          createElement(
            ThemeContext.Provider,
            { value: themeFor("light") },
            Array.from({ length: options.count ?? 1 }, (_, i) =>
              createElement(TurnError, {
                key: i,
                row: cardOf(options.own),
                env,
                onToggle: () => {},
              }),
            ),
          ),
        ),
        { createNodeMock },
      );
    });
    onTestFinished(async () => {
      await act(async () => renderer.unmount());
    });
    return { drawn: { renderer, commands }, store, opened };
  }
  const label = (drawn: Drawn) => all(drawn, "turn-error-run-now")[0]?.props.accessibilityLabel;
  const notes = (drawn: Drawn) => all(drawn, "turn-error-run-note").map(textOf);

  it("#8286: 40 failed run cards follow a change to their routine together", async () => {
    const { drawn, store } = await drawCard([ROUTINE], { count: 40 });
    expect(all(drawn, "turn-error-run-now")).toHaveLength(40);
    await act(async () =>
      store.update((state) => ({ ...state, routines: { ...state.routines, routines: [] } })),
    );
    expect(all(drawn, "turn-error-run-now")).toHaveLength(0);
  });

  it("#5276: a routine's failed run offers Run now in place of Try again, and Run once now while the routine is paused", async () => {
    expect(cardOf()).toMatchObject({ tryAgain: null, routine: { id: ROUTINE.id, at: 11 } });
    const { drawn } = await drawCard([ROUTINE]);
    expect(label(drawn)).toBe("Run now");
    expect(all(drawn, "turn-error-retry")).toHaveLength(0);
    const paused = await drawCard([{ ...ROUTINE, enabled: false }]);
    expect(label(paused.drawn)).toBe("Run once now");
  });

  it("#5276: no Run now once the routine is gone, for who may not run it, while it runs, or once it has run since; a skipped run since doesn't count", async () => {
    for (const [held, connection] of [
      [[], {}],
      [[ROUTINE], { canManage: false }],
      [[{ ...ROUTINE, cantReword: true }], {}],
      [[{ ...ROUTINE, lastTurn: "running" }], {}],
      [[{ ...ROUTINE, lastRunAt: 20, lastStatus: "ok" }], {}],
    ] as const) {
      const { drawn } = await drawCard([...held] as Routine[], { connection });
      expect(all(drawn, "turn-error-run-now")).toHaveLength(0);
      expect(all(drawn, "turn-error-retry")).toHaveLength(0);
    }
    const skipped = await drawCard([{ ...ROUTINE, lastRunAt: 20, lastStatus: "skipped" }]);
    expect(label(skipped.drawn)).toBe("Run now");
  });

  it("#5276: a newer routine chat keeps Run now off an older failure even after a skip and reset", async () => {
    const { drawn, store } = await drawCard([ROUTINE]);
    const old = one(drawn, "turn-error-run-now").props.onPress;
    const next = {
      ...TASK,
      key: "chat-2",
      routine: { id: ROUTINE.id, name: ROUTINE.name, at: 20 },
    };
    const later = { ...ROUTINE, lastRunAt: 20, lastStatus: "ok" as const };
    const update = (routine: Routine) =>
      act(async () =>
        store.update((state) => ({
          ...state,
          tasksByBot: { otto: [TASK, next] },
          routines: { ...state.routines, routines: [routine] },
        })),
      );
    await update(later);
    expect(label(drawn)).toBeUndefined();
    await update({ ...later, lastRunAt: 30, lastStatus: "skipped", lastSkip: "plan-out" });
    expect(label(drawn)).toBeUndefined();
    await act(async () => old({ nativeEvent: {} }));
    expect(drawn.commands).toEqual([]);
  });

  it("#5276: a failed routine waits for the current plan's reset and rechecks it on press", async () => {
    vi.useFakeTimers({ now: 100, toFake: ["Date", "setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const { drawn, store } = await drawCard([ROUTINE]);
    const old = one(drawn, "turn-error-run-now").props.onPress;
    await act(async () =>
      store.update((state) => ({
        ...state,
        accounts: {
          ...state.accounts,
          accounts: [{ id: "work", out: { skips: true, until: 200 } } as GatewayAccount],
          bindings: [{ botId: BOT.id, account: "work" } as BotBinding],
        },
      })),
    );
    expect(label(drawn)).toBeUndefined();
    await act(async () => old({ nativeEvent: {} }));
    expect(drawn.commands).toEqual([]);
    await act(async () => void vi.advanceTimersByTime(100));
    expect(label(drawn)).toBe("Run now");
    await press(one(drawn, "turn-error-run-now"));
    expect(of(drawn, "runRoutineNow")).toHaveLength(1);
  });

  it("#6093: a message that went again no longer offers Try again", () => {
    expect(cardOf(true, { ...failed, sentAgain: true })).toMatchObject({ tryAgain: null });
  });

  it("#5276: the person's own failed message keeps Try again, and offers no Run now", async () => {
    expect(cardOf(true)).toMatchObject({ tryAgain: "offered", routine: null });
    const { drawn } = await drawCard([ROUTINE], { own: true });
    expect(all(drawn, "turn-error-retry")).toHaveLength(1);
    expect(all(drawn, "turn-error-run-now")).toHaveLength(0);
  });

  it("#5276: Run now sends Routines' start once, says how it went in Routines' words, and opens the chat of the run it started", async () => {
    const answer = deferred<unknown>();
    const { drawn, store, opened } = await drawCard([ROUTINE], { answer: () => answer.promise });
    await act(async () => {
      one(drawn, "turn-error-run-now").props.onPress({ nativeEvent: {} });
      one(drawn, "turn-error-run-now").props.onPress({ nativeEvent: {} });
    });
    expect(drawn.commands).toEqual([
      {
        type: "runRoutineNow",
        id: ROUTINE.id,
        listedOn: 4,
        stamp: { gatewayId: "engine-a", target: 1 },
      },
    ]);
    expect(label(drawn)).toBe("Starting…");
    expect(notes(drawn)).toEqual([runNoteWords({ status: "starting" }, false)]);
    await act(async () => answer.resolve({ status: "started", runId: null }));
    expect(notes(drawn)).toEqual(["Queued"]);
    expect(native.announced).toContain("Queued");
    expect(all(drawn, "turn-error-run-now")).toHaveLength(0);
    expect(all(drawn, "turn-error-open-chat")).toHaveLength(0);
    // The run's chat comes: the routine's new one among its bot's.
    const made = { ...TASK, key: "chat-2", routine: { id: ROUTINE.id, at: 13 } } as Task;
    await act(async () => store.set({ ...store.get(), tasksByBot: { otto: [TASK, made] } }));
    await press(one(drawn, "turn-error-open-chat"));
    expect(opened).toEqual([{ botId: "otto", key: "chat-2" }]);
  });

  it("#5276: a refused Run now says why in Routines' words and is offered again; a run in this same chat offers no Open chat", async () => {
    const refused = await drawCard([ROUTINE], {
      answer: async () => ({ status: "refused", error: "Otto has no subscription." }),
    });
    await press(one(refused.drawn, "turn-error-run-now"));
    expect(notes(refused.drawn)).toEqual(["Couldn't start a run: Otto has no subscription."]);
    expect(label(refused.drawn)).toBe("Run now");

    const here = await drawCard([{ ...ROUTINE, sharedSessionKey: KEY }]);
    await press(one(here.drawn, "turn-error-run-now"));
    expect(notes(here.drawn)).toEqual(["Queued"]);
    expect(all(here.drawn, "turn-error-open-chat")).toHaveLength(0);
  });

  it("#5276: on the engine, a routine's failed run in its chat offers Run now, whose run goes to a chat of its own that Open chat opens", async () => {
    const made = await onEngine([
      [{ type: "end", outcome: "failed", failure: { kind: "other", message: REASON } }],
      [{ type: "say", pieces: ["All backed up."] }],
    ]);
    const { chat } = made;
    const client = chat.me.client;
    await until(() => client.state.routines.status === "loaded");
    const saved = (await chat.session.apply({
      type: "createRoutine",
      input: {
        botId: chat.botId,
        name: "Nightly backup",
        text: "Back up the notes.",
        schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null },
        target: "isolated",
        delivery: "none",
      },
      key: "draft-1",
      stamp: stamp(client),
    } as BridgeCommand)) as { routine: Routine };
    const { id } = saved.routine;
    await chat.session.apply({
      type: "runRoutineNow",
      id,
      listedOn: client.state.routines.listedOn,
      stamp: stamp(client),
    });
    const { runs } = await chat.session.apply({ type: "readRoutineRuns", id, offset: 0 });
    const key = runs[0]!.sessionKey!;
    await chat.session.apply({ type: "openSession", key });
    await until(() => client.state.transcripts[key]?.runs[0]?.state === "failed");
    const opened: unknown[] = [];
    const renderer = await drawOver(
      chat,
      (state) =>
        createElement(Chat, {
          state,
          bot: chat.bot(),
          task: state.tasksByBot[chat.botId]!.find((each) => each.key === key)!,
          now: 0,
          onBack: () => {},
          onRead: () => {},
          onOpenTask: (target) => opened.push(target),
        }),
      { createNodeMock },
    );
    const drawn = { renderer, commands: chat.commands };
    expect(all(drawn, "turn-error-retry")).toHaveLength(0);
    await press(one(drawn, "turn-error-run-now"));
    expect(of(drawn, "runRoutineNow")).toEqual([
      expect.objectContaining({ type: "runRoutineNow", id }),
    ]);
    await waitForScreen(() => all(drawn, "turn-error-open-chat").length === 1);
    await press(one(drawn, "turn-error-open-chat"));
    const next = client.state.tasksByBot[chat.botId]!.find(
      (each) => each.routine?.id === id && each.key !== key,
    )!;
    expect(opened).toEqual([{ botId: chat.botId, key: next.key, runId: null }]);
  });
});

describe("#5276: a routine skipped while its plan was used up on iPhone", () => {
  const dueAt = new Date(2026, 11, 14, 15).getTime();
  const reset = new Date(2026, 11, 14, 16, 20).getTime();
  const routine = {
    id: "backup",
    name: "Nightly backup",
    botId: BOT.id,
    enabled: true,
    lastStatus: "skipped",
    lastSkip: "plan-out",
    lastRunAt: dueAt,
    runningAt: null,
  } as Routine;

  async function skipped(
    now: number,
    answer?: (command: Extract<BridgeCommand, { type: "runRoutineNow" }>) => Promise<unknown>,
  ) {
    vi.useFakeTimers({ now, toFake: ["Date", "setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const line = {
      kind: "routine-plan-out" as const,
      routineId: routine.id,
      name: routine.name,
      dueAt,
      wallAt: null,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      plan: { id: "work", name: "Work", until: reset },
    };
    const item = {
      id: "skip",
      role: "system" as const,
      timestamp: dueAt,
      model: null,
      missedRun: line,
      blocks: [{ kind: "text" as const, text: "Nightly backup didn't run: Work was used up." }],
    };
    const account = {
      id: "claude:work",
      provider: "claude",
      subscription: "work",
      label: "Work",
      out: { until: reset, skips: true },
    } as GatewayAccount;
    const client = plainClient(
      connected(
        {
          bots: [BOT],
          tasksByBot: { otto: [TASK] },
          transcripts: { [KEY]: blank({ items: [item] }) },
          routines: {
            ...initialState.routines,
            status: "loaded",
            listedOn: 1,
            routines: [routine],
          },
          accounts: {
            ...initialState.accounts,
            accounts: [account],
            bindings: [{ botId: BOT.id, account: account.id } as BotBinding],
          },
        },
        { engine: true, canManage: true },
      ),
    );
    const commands: BridgeCommand[] = [];
    const runtime = {
      client,
      engine: true,
      send: async (command: BridgeCommand) => {
        commands.push(command);
        if (answer && command.type === "runRoutineNow") return answer(command);
        return { status: "started", runId: null };
      },
      redact: (text: string) => text,
      readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
      drafts: createDrafts(memoryStorage(), client.store),
      attached: createAttached(new AttachmentStore({ newId: () => "file" }), {
        read: async () => "",
        remove: () => {},
      }),
    } as unknown as Runtime;
    function Live() {
      const state = useSyncExternalStore(client.store.subscribe, client.store.get);
      return createElement(Chat, {
        state,
        bot: BOT,
        task: TASK,
        now,
        onBack: () => {},
        onRead: () => {},
      });
    }
    const renderer = await mount(
      createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(ThemeContext.Provider, { value: themeFor("light") }, createElement(Live)),
      ),
      { createNodeMock },
    );
    return { renderer, commands, client };
  }

  it("#5276: the chat shows the skipped routine's reset and offers Run now only at that time", async () => {
    const drawn = await skipped(reset - 1000);
    expect(textOf(one(drawn, "event-line"))).toMatch(
      /Nightly backup.*Work is used up until 4:20\sPM/u,
    );
    expect(all(drawn, "skipped-run-now")).toHaveLength(0);
    await act(async () => void vi.advanceTimersByTime(1000));
    expect(textOf(one(drawn, "event-line"))).toMatch(/Work was used up until 4:20\sPM/u);
    expect(of(drawn, "runRoutineNow")).toEqual([]);
    const button = one(drawn, "skipped-run-now");
    expect(button.props.accessibilityLabel).toBe("Run now");
    await press(button);
    expect(of(drawn, "runRoutineNow")).toEqual([
      {
        type: "runRoutineNow",
        id: routine.id,
        listedOn: 1,
        stamp: { gatewayId: "gateway-test", target: 1 },
      },
    ]);
    expect(all(drawn, "skipped-run-now")).toHaveLength(0);
    expect(native.announced).toContain("Queued");
    // The previous result can still say "skipped" while the new run is in progress.
    await act(async () =>
      drawn.client.set((state) => ({
        ...state,
        routines: { ...state.routines, routines: [{ ...routine, runningAt: reset }] },
      })),
    );
    expect(textOf(drawn.renderer.root)).toContain("Running…");
  });

  it("#5276: confirming a lost start leaves a later skip for a separate press", async () => {
    const confirmation = deferred<unknown>();
    const answer = vi
      .fn()
      .mockResolvedValueOnce({ status: "unknown", error: "Reply lost." })
      .mockReturnValueOnce(confirmation.promise)
      .mockResolvedValueOnce({ status: "started", runId: null });
    const drawn = await skipped(reset, answer);
    const button = () => one(drawn, "skipped-run-now");
    await press(button());
    expect(textOf(drawn.renderer.root)).toContain("Not confirmed.");
    await press(button());
    // The refreshed routine still has a skipped slot, under the same notice.
    await act(async () => {
      drawn.client.set((state) => ({
        ...state,
        routines: { ...state.routines, routines: [{ ...routine, lastRunAt: dueAt + 1000 }] },
      }));
      confirmation.resolve({ status: "started", runId: null, retried: true });
    });
    expect(answer).toHaveBeenCalledTimes(2);
    expect(button().props.accessibilityLabel).toBe("Run now");
    expect(textOf(drawn.renderer.root)).not.toContain("Queued");
    await press(button());
    expect(answer).toHaveBeenCalledTimes(3);
    expect(all(drawn, "skipped-run-now")).toHaveLength(0);
  });

  it.each(["start", "retry"])(
    "#5276: a %s waits for a fresh list even when its chat row remounts",
    async (action) => {
      const reading = deferred<void>();
      const stale = deferred<void>();
      const fresh = deferred<void>();
      const commandOnce = vi.fn().mockResolvedValue({ sequence: 1, made: [] });
      const calls = action === "retry" ? 2 : 1;
      let reads = 0;
      const read = async (kind: string) => {
        if (kind === "checkins.list") {
          reads++;
          reading.resolve();
          await (reads === 1 ? stale : fresh).promise;
          return {
            checkIns: [{ id: routine.id, lastRunAt: reads === 1 ? dueAt : reset }],
            next: null,
          };
        }
        if (kind === "checkin.runs") return { runs: [], next: null };
        return {
          ...routine,
          text: ASK,
          schedule: { kind: "every", ms: 3_600_000, anchor: dueAt },
          target: "new-task",
          lastStatus: reads === 1 ? "skipped-run-limit" : "sent",
          lastError: reads === 1 ? "Work was used up." : null,
          lastRunAt: reads === 1 ? dueAt : reset,
        };
      };
      const drawn = await skipped(reset, (command) => phone.apply(command));
      const phone = createEngineSession(
        Object.assign(drawn.client, { read, commandOnce }) as unknown as EngineClient,
        { retryRoutineStarts: true },
      );
      onTestFinished(() => phone.dispose());
      if (action === "retry") {
        commandOnce.mockRejectedValueOnce(new OutcomeUnknownError());
        await press(one(drawn, "skipped-run-now"));
      }
      // A list read begun before the press still has the skip. Hold the next read too.
      const pending = phone.apply({ type: "refreshRoutines" });
      await reading.promise;
      const start = one(drawn, "skipped-run-now").props.onPress;
      await act(async () => start({ nativeEvent: {} }));
      await act(async () => {
        stale.resolve();
        await pending;
      });
      expect(reads).toBe(2);
      expect(one(drawn, "skipped-run-now").props.accessibilityLabel).toBe("Starting…");
      await act(async () => start({ nativeEvent: {} }));
      expect(commandOnce).toHaveBeenCalledTimes(calls);
      // Scrolling the notice offscreen and back gives it a new button on the same session.
      const transcript = drawn.client.state.transcripts[KEY]!;
      await act(async () => drawn.client.put({ ...transcript, items: [] }));
      expect(all(drawn, "skipped-run-now")).toHaveLength(0);
      await act(async () => drawn.client.put(transcript));
      await press(one(drawn, "skipped-run-now"));
      expect(of(drawn, "runRoutineNow")).toHaveLength(calls + 1);
      expect(commandOnce).toHaveBeenCalledTimes(calls);
      await act(async () => fresh.resolve());
      expect(all(drawn, "skipped-run-now")).toHaveLength(0);
      expect(commandOnce).toHaveBeenCalledTimes(calls);
    },
  );

  it("#5276: a missed schedule between two plan skips gets Run now at reset", async () => {
    const drawn = await skipped(reset - 1000);
    const { client } = drawn;
    const transcript = client.state.transcripts[KEY]!;
    const first = transcript.items[0]!;
    const { routineId, name, timeZone, wallAt } = first.missedRun!;
    const missed = {
      ...first,
      id: "missed",
      timestamp: dueAt + 1000,
      missedRun: {
        kind: "routine-missed" as const,
        routineId,
        name,
        timeZone,
        wallAt,
        dueAt: dueAt + 1000,
      },
      blocks: [{ kind: "text" as const, text: "Nightly backup was missed." }],
    };
    await act(async () => {
      client.put({ ...transcript, items: [first, missed] });
      // The engine records another plan skip, without repeating its notice before reset.
      client.set((state) => ({
        ...state,
        routines: { ...state.routines, routines: [{ ...routine, lastRunAt: dueAt + 2000 }] },
      }));
    });
    expect(all(drawn, "skipped-run-now")).toHaveLength(0);
    await act(async () => void vi.advanceTimersByTime(1000));
    expect(all(drawn, "event-line").map(textOf)).toContain("Nightly backup was missed.");
    await press(one(drawn, "skipped-run-now"));
    expect(of(drawn, "runRoutineNow")).toHaveLength(1);
  });

  function failedRequest(at: number) {
    const request = {
      id: "request",
      role: "user" as const,
      model: null,
      timestamp: at,
      sender: "check-in" as const,
      routineId: routine.id,
      blocks: [{ kind: "text" as const, text: ASK }],
    };
    const failed = ended("failed", {
      anchorItemId: request.id,
      startedAt: at,
      endedAt: at + 1000,
      error: { message: REASON, kind: "other" },
    });
    return { request, failed };
  }

  it("#5276: the skipped line takes Run now from the earlier failure in the same chat", async () => {
    const drawn = await skipped(reset);
    const { client } = drawn;
    const transcript = client.state.transcripts[KEY]!;
    const { request, failed } = failedRequest(dueAt - 2000);
    await act(async () => client.put({ ...transcript, items: [request], runs: [failed] }));
    expect(all(drawn, "turn-error-run-now")).toHaveLength(1);
    await act(async () =>
      client.put({ ...transcript, items: [request, ...transcript.items], runs: [failed] }),
    );
    expect(all(drawn, "skipped-run-now")).toHaveLength(1);
    expect(all(drawn, "turn-error-run-now")).toHaveLength(0);
  });

  it("#5276: a second plan skip in a shared chat leaves Run now only on the original notice", async () => {
    const drawn = await skipped(reset);
    const { client } = drawn;
    const transcript = client.state.transcripts[KEY]!;
    const { request, failed } = failedRequest(dueAt + 1000);
    const update = (held: Routine) =>
      client.set((state) => ({
        ...state,
        routines: { ...state.routines, routines: [{ ...held, sharedSessionKey: KEY }] },
      }));
    await act(async () => {
      client.put({ ...transcript, items: [...transcript.items, request], runs: [failed] });
      update({ ...routine, lastStatus: "error", lastRunAt: dueAt + 1000 });
    });
    const old = one(drawn, "turn-error-run-now").props.onPress;
    expect(all(drawn, "skipped-run-now")).toHaveLength(0);
    await act(async () => update({ ...routine, lastRunAt: dueAt + 3000 }));
    expect(all(drawn, "turn-error-run-now")).toHaveLength(0);
    await act(async () => old({ nativeEvent: {} }));
    expect(of(drawn, "runRoutineNow")).toHaveLength(0);
    await press(one(drawn, "skipped-run-now"));
    expect(of(drawn, "runRoutineNow")).toHaveLength(1);
  });

  it("#5276: moving off the used-up plan offers Run now early, only on the newest notice", async () => {
    const drawn = await skipped(dueAt);
    const { client } = drawn;
    const transcript = client.state.transcripts[KEY]!;
    const earlier = transcript.items[0]!;
    const later = {
      ...earlier,
      id: "later",
      missedRun: { ...earlier.missedRun!, dueAt: dueAt + 1 },
    };
    await act(async () => client.put({ ...transcript, items: [earlier, later] }));
    await act(async () =>
      client.set((state) => ({
        ...state,
        accounts: {
          ...state.accounts,
          bindings: [{ ...state.accounts.bindings[0]!, account: "claude:other" }],
        },
      })),
    );
    expect(all(drawn, "event-line")).toHaveLength(2);
    expect(one(drawn, "skipped-run-now").props.accessibilityLabel).toBe("Run now");
    expect(of(drawn, "runRoutineNow")).toEqual([]);
  });

  it("#5276: a skipped routine can't be started offline or after a later run", async () => {
    const drawn = await skipped(reset);
    const { client } = drawn;
    const old = one(drawn, "skipped-run-now").props.onPress;
    const connection = client.state.connection;
    await act(async () =>
      client.set((state) => ({
        ...state,
        connection: { ...connection, status: "disconnected" },
      })),
    );
    expect(all(drawn, "skipped-run-now")).toHaveLength(0);
    await act(async () =>
      client.set((state) => ({
        ...state,
        connection,
        routines: {
          ...state.routines,
          routines: [{ ...routine, lastStatus: "ok", lastRunAt: reset }],
        },
      })),
    );
    expect(all(drawn, "skipped-run-now")).toHaveLength(0);
    await act(async () => old({ nativeEvent: {} }));
    expect(of(drawn, "runRoutineNow")).toEqual([]);
  });
});

it("#8282: a Stop held while the next run starts stops neither run", async () => {
  const pace = paced();
  const made = await onEngine(
    [[PAUSE, { type: "say", pieces: ["Both disks have room."] }], [PAUSE]],
    pace,
  );
  await made.send();
  await until(() => made.t().runs[0]?.state === "running");
  await made.chat.session.apply({
    type: "sendMessage",
    key: made.chat.key,
    text: "And the backup?",
    mode: "queue",
    attachmentIds: [],
  });
  const drawn = await drawEngine(made);
  const held = one(drawn, "stop");
  await act(async () => {
    await pace.next();
    await until(() => made.t().runs[1]?.state === "running");
  });
  // Pressability drops a press whose button is gone.
  expect(one(drawn, "stop") === held).toBe(false);
  await press(one(drawn, "stop"));
  expect(of(drawn, "stopRun")).toEqual([
    { type: "stopRun", key: made.chat.key, runId: made.t().runs[1]!.id },
  ]);
});
