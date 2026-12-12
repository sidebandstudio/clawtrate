// How a run ended, on iPhone (#55, #56; conversation.md, sections 7.7, 16 and 17): the failed
// turn's card, a quiet end that is no failure, "Incomplete", the run line, Stop's note and the
// notices above the composer. The rows are the chat's own (`chatRows`, `withOutgoing`) over the
// real core client and the in-memory gateway core's tests use; the presses are the real chat's,
// drawn over the client and its bridge session, as send-modes.test.ts draws it. Every name and
// text is invented.

import {
  AttachmentStore,
  createBridgeSession,
  emptyActivity,
  mapHistory,
  newRun,
  notRunRetryKey,
  RawTable,
  runsFromHistory,
  type BridgeCommand,
  type ClawtrateClient,
  type ClawtrateState,
  type Run,
  type OutgoingMessage,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { NotAvailable } from "@clawtrate/engine-client";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentEvent,
  grantingGateway,
  KEY,
  openTask,
} from "../../../packages/core/test/client-harness.ts";
import {
  deferred,
  GatewayError,
  memoryStorage,
  until,
  type FakeGateway,
} from "../../../packages/core/test/fake-gateway.ts";
import { createAttached } from "../src/attached.ts";
import { historyStamps } from "../src/bot-files.ts";
import { PHONE_CLIENT } from "../src/client-options.ts";
import { ChevronIcon } from "../src/components/icons.tsx";
import type { MessageEnv } from "../src/components/MessageActions.tsx";
import { RunActivity } from "../src/components/RunActivity.tsx";
import type * as StripModule from "../src/components/Strip.tsx";
import type * as GatewayReadModule from "../src/gateway-read.ts";
import { createDrafts } from "../src/drafts.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { COMPOSER_WORDS } from "../src/presentation/composer.ts";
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
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A credential this device holds, and core doesn't know. */
const SECRET = "host-secret-4b8e1d07a9c3";
const ASK = "How much room is left on the disks?";
const REASON = "The model provider is overloaded.";
const MISSING_ACCOUNT =
  "Your request couldn't be completed: This saved login isn't available. Choose another login under Models in the Control UI or run `openclaw configure`.";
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
const readCall = (id: string): Frame[] => [
  ["tool", { toolCallId: id, name: "read", phase: "start", args: { path: "notes.md" } }],
  ["tool", { toolCallId: id, name: "read", phase: "result", result: "Disk notes" }],
];
const said = (text: string): Frame[] => [["assistant", { text, delta: text, itemId: "s:1" }]];
/** The run fails, settled, at `at`: the gateway's time of its lifecycle error. */
const failedAt = (at: number, error = REASON): Frame[] => [
  ["lifecycle", { phase: "error", error, executionSettled: true }, at],
];
const endedAt = (at: number): Frame[] => [["lifecycle", { phase: "end", endedAt: at }]];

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
const call = (id: string) => ({ type: "toolCall", id, name: "read", arguments: { path: "a" } });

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

/** A message of this device's that the gateway failed before any run of it started. */
async function notRunOwn(reason: string) {
  const task = await opened();
  const id = await sentOwn(task.client, task.gateway, task.transcript);
  task.gateway.emit("chat", {
    runId: id,
    sessionKey: KEY,
    seq: 1,
    state: "error",
    errorMessage: reason,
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

describe("F-647: a message sent again in the chat", () => {
  const original = "run-1";
  const retry = notRunRetryKey(KEY, original);
  const failed = {
    role: "custom",
    customType: "run-failed-before-reply",
    display: true,
    content: MISSING_ACCOUNT,
    __openclaw: { id: "failure", seq: 2, runId: original },
  };
  const history = [person("first", 1, ASK, `${original}:user`), failed];
  const fromHistory = (rows: unknown[]) =>
    blank({
      items: mapHistory(rows),
      runs: runsFromHistory(rows, null, { raw: new RawTable(), sessionKey: KEY, now: 10_000 }),
    });
  const heldRetry: OutgoingMessage = {
    id: retry,
    text: ASK,
    mode: "steer",
    status: "held",
    runId: "asking",
    messageSeq: null,
    leftAt: null,
    createdAt: 10_000,
    error: null,
    attachments: [],
  };
  const messages = (t: Transcript) =>
    shown(t).flatMap((row) =>
      row.kind === "user"
        ? [{ key: row.messageKey, text: row.text }]
        : row.kind === "outgoing"
          ? [{ key: row.id, text: row.text }]
          : [],
    );

  it("shows the Try again copy once while it is on its way", async () => {
    const { client, gateway, transcript, id } = await notRunOwn(MISSING_ACCOUNT);
    const answer = deferred<unknown>();
    gateway.handlers["chat.send"] = () => answer.promise;
    try {
      const again = client.retryNotRun(KEY, id);
      expect(again).toBe(notRunRetryKey(KEY, id));
      await until(() =>
        transcript().outbox.some((row) => row.id === again && row.status === "sending"),
      );
      expect(messages(transcript())).toEqual([{ key: again, text: ASK }]);
      expect(rowOf(transcript(), "turn-error")).toBeUndefined();

      const anchored = fromHistory(history);
      const sending = transcript().outbox.find((row) => row.id === again)!;
      const going = { ...anchored, outbox: [{ ...sending, id: retry, runId: retry }] };
      expect(messages(going)).toEqual([{ key: `${original}:user`, text: ASK }]);
      expect(rowOf(going, "turn-error")).toBeUndefined();
    } finally {
      answer.resolve({ runId: notRunRetryKey(KEY, id), status: "started" });
      client.stop();
    }
  });

  it("keeps the Try again copy and its reply once they are in history", () => {
    const t = fromHistory([
      ...history,
      person("again", 3, ASK, `${retry}:user`),
      reply("answer", 4, retry, [words("40 GB free.")]),
    ]);
    expect(messages(t)).toEqual([{ key: `${retry}:user`, text: ASK }]);
    expect(shown(t)).toContainEqual(expect.objectContaining({ kind: "bot", text: "40 GB free." }));
    expect(rowOf(t, "turn-error")).toBeUndefined();
  });

  it("brings the failed message and Try again back when the resend is refused", async () => {
    const { client, gateway, transcript, id } = await notRunOwn(MISSING_ACCOUNT);
    const answer = deferred<unknown>();
    gateway.handlers["chat.send"] = () => answer.promise;
    try {
      const again = client.retryNotRun(KEY, id);
      await until(() => gateway.calls("chat.send").length === 2);
      expect(rowOf(transcript(), "turn-error")).toBeUndefined();
      answer.reject(new GatewayError({ code: "INVALID_REQUEST", message: "Send refused." }));
      await until(() => !transcript().outbox.some((row) => row.id === again));
      expect(messages(transcript())).toEqual([{ key: id, text: ASK }]);
      expect(rowOf(transcript(), "turn-error")).toMatchObject({ runId: id, tryAgain: "offered" });
      expect(client.retryNotRun(KEY, id)).toBe(again);
    } finally {
      client.stop();
    }
  });

  it("keeps both messages when the person sends the same words twice", () => {
    const other = "run-2";
    const t = fromHistory([
      ...history,
      person("second", 3, ASK, `${other}:user`),
      reply("answer", 4, other, [words("40 GB free.")]),
    ]);
    expect(messages(t)).toEqual([
      { key: `${original}:user`, text: ASK },
      { key: `${other}:user`, text: ASK },
    ]);
    expect(rowOf(t, "turn-error")).toMatchObject({ runId: original, tryAgain: "offered" });
  });

  it("keeps Edit and Cancel when a pending question holds Try again on the shelf", () => {
    const t = { ...fromHistory(history), outbox: [heldRetry] };
    expect(rowOf(t, "turn-error")).toBeUndefined();
    expect(shown(t).at(-1)).toMatchObject({
      kind: "outgoing",
      id: retry,
      text: ASK,
      caption: "Held until you answer",
      actions: [
        { label: "Edit", command: "takeBackMessage" },
        { label: "Cancel", command: "cancelQueued" },
      ],
    });
  });

  it("keeps the resend Stop parked when a history reload leaves the original off the page", () => {
    const parked: OutgoingMessage = { ...heldRetry, status: "not-sent", runId: null };
    const t = { ...fromHistory([failed]), hasMore: true, outbox: [parked] };
    expect(t.runs).toContainEqual(expect.objectContaining({ id: original, state: "failed" }));
    expect(messages(t)).toEqual([{ key: retry, text: ASK }]);
    expect(shown(t).at(-1)).toMatchObject({
      kind: "outgoing",
      id: retry,
      caption: "Not sent",
      actions: [
        { label: "Send", command: "retryMessage" },
        { label: "Remove", command: "deleteMessage" },
      ],
    });
  });
});

describe("#55: how a run ended, in the chat's rows", () => {
  it("F-102 F-090 F-092 F-433: a failed turn keeps its reply, marked Incomplete, then ends in its card in the desktop's words, then its run line with the failed count", async () => {
    const { client, transcript, id } = await failedOwn();
    try {
      expect(kinds(transcript())).toEqual(["outgoing", "bot", "note", "turn-error", "run-line"]);
      const rows = shown(transcript());
      expect(rows[2]).toMatchObject({ kind: "note", text: "Incomplete" });
      expect(rowOf(transcript(), "turn-error")).toMatchObject({
        runId: id,
        title: "Otto couldn't finish this turn",
        reason: REASON,
        tryAgain: "offered",
        raw: true,
        requestId: transcript().runs[0]!.requestId,
      });
      expect(rowOf(transcript(), "run-line")).toMatchObject({
        head: "Failed after 12s · 1 action",
        failed: "1 failed",
        text: "Failed after 12s · 1 action · 1 failed",
      });
    } finally {
      client.stop();
    }
  });

  it("F-102: once history holds the failure, the gateway's row that only repeats its error is left to the card: one copy", async () => {
    const { client, gateway, transcript, id } = await failedOwn();
    try {
      gateway.handlers["chat.history"] = () => ({
        messages: [
          person("u-1", 1, ASK, `${id}:user`),
          reply("a-2", 2, id, [words(REASON)], "error"),
        ],
        hasMore: false,
      });
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => transcript().items.length === 2 && transcript().outbox.length === 0);
      const rows = shown(transcript());
      expect(rows.map((row) => row.kind)).toEqual(["user", "turn-error", "run-line"]);
      expect(rows.filter((row) => JSON.stringify(row).includes(REASON))).toHaveLength(1);
    } finally {
      client.stop();
    }
  });

  it("#680: a turn no person asked for that the gateway ended quietly has no card, by core's own reading; one whose history shows it answered nothing does", async () => {
    const quiet = "No answer was returned. Ask again if you still need one.";
    const { client, gateway, transcript } = await opened();
    try {
      frames(gateway, "wake-1", [...start, ...readCall("c1")]);
      gateway.emit("chat", {
        runId: "wake-1",
        sessionKey: KEY,
        seq: 5,
        state: "error",
        errorMessage: quiet,
        suppressErrorNotice: true,
      });
      await until(() => transcript().runs[0]?.state === "completed");
      expect(kinds(transcript())).not.toContain("turn-error");
      // Its line says it worked, not that it failed.
      expect(rowOf(transcript(), "run-line")?.text).toMatch(/^Worked/);
      // History holds a row of it that answered nothing: the failure the gateway sent.
      gateway.handlers["chat.history"] = () => ({
        messages: [
          reply("a-1", 1, "wake-1", [call("c1")], "toolUse"),
          reply("a-2", 2, "wake-1", [{ type: "thinking", thinking: "Only thinking." }]),
        ],
        hasMore: false,
      });
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => transcript().runs[0]?.state === "failed");
      expect(rowOf(transcript(), "turn-error")).toMatchObject({
        title: "Otto couldn't finish an earlier turn",
        reason: "No answer was returned.",
        details: quiet,
        tryAgain: null,
      });
    } finally {
      client.stop();
    }
  });

  it("F-433: a reply a stop cut off ends in its stop's note alone, with no Incomplete over it (#2430); a complete one has no note", async () => {
    const { client, gateway, transcript } = await opened([person("u-1", 1, ASK)]);
    try {
      frames(gateway, "run-9", [...start, ...said(PARTIAL)]);
      await until(() => transcript().runs[0]?.text === PARTIAL);
      await client.stopRun(KEY, "run-9");
      gateway.emit("chat", { runId: "run-9", sessionKey: KEY, seq: 3, state: "aborted" });
      await until(() => transcript().runs[0]?.state === "stopped");
      gateway.handlers["chat.history"] = () => ({
        messages: [person("u-1", 1, ASK), reply("a-2", 2, "run-9", [words(PARTIAL)], "aborted")],
        hasMore: false,
      });
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => transcript().items.length === 2);
      expect(shown(transcript()).map((row) => row.id)).toEqual([
        "u-1:0",
        "a-2:1:t0",
        "ending:run-9",
      ]);
    } finally {
      client.stop();
    }
    const done = await opened([person("u-1", 1, ASK)]);
    try {
      frames(done.gateway, "run-8", [...start, ...said(PARTIAL), ...endedAt(5_000)]);
      await until(() => done.transcript().runs[0]?.state === "completed");
      expect(kinds(done.transcript())).not.toContain("note");
    } finally {
      done.client.stop();
    }
  });

  it("F-090: the run line follows everything the run put in the transcript: before your next message, after a steer it took, after its reply at the foot; none while it runs, none with no action", async () => {
    const { client, gateway, transcript } = await opened([person("u-1", 1, ASK)]);
    try {
      frames(gateway, "run-9", [...start, ...readCall("c1"), ...readCall("c2")]);
      await until(() => transcript().runs[0]?.steps.length === 2);
      // While it runs: no line.
      expect(kinds(transcript())).not.toContain("run-line");
      frames(gateway, "run-9", [...said("Both disks have room."), ...endedAt(13_000)], 6);
      await until(() => transcript().runs[0]?.state === "completed");
      // Its reply at the foot, then the line.
      expect(kinds(transcript()).slice(-2)).toEqual(["bot", "run-line"]);
      expect(rowOf(transcript(), "run-line")?.text).toBe("Worked for 12s · 2 actions");
      // History holds the run, a steer it took, and your next message: the line after the steer's
      // reply, before the next message.
      gateway.handlers["chat.history"] = () => ({
        messages: [
          person("u-1", 1, ASK),
          reply("a-2", 2, "run-9", [call("c1")], "toolUse"),
          person("u-3", 3, "Only the first disk."),
          reply("a-4", 4, "run-9", [call("c2"), words("Both disks have room.")]),
          person("u-5", 5, "Thanks."),
        ],
        hasMore: false,
      });
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => transcript().items.length === 5);
      const ids = shown(transcript()).map((row) => row.id);
      expect(ids.indexOf("run-line:run-9")).toBe(ids.indexOf("u-5:4") - 1);
      expect(ids.indexOf("run-line:run-9")).toBeGreaterThan(ids.indexOf("a-4:3:t1"));
    } finally {
      client.stop();
    }
    // A run with no action has no line.
    const plain = await opened([person("u-1", 1, ASK)]);
    try {
      frames(plain.gateway, "run-8", [...start, ...said("Yes."), ...endedAt(5_000)]);
      await until(() => plain.transcript().runs[0]?.state === "completed");
      expect(kinds(plain.transcript())).not.toContain("run-line");
    } finally {
      plain.client.stop();
    }
  });

  it("F-090: a stopped action run ends with the stop note and one timed line counting its calls", async () => {
    const { client, gateway, transcript } = await opened([person("u-1", 1, ASK)]);
    try {
      frames(gateway, "run-9", [...start, ...readCall("c1"), ...readCall("c2")]);
      await until(() => transcript().runs[0]?.steps.length === 2);
      await client.stopRun(KEY, "run-9");
      frames(
        gateway,
        "run-9",
        [["lifecycle", { phase: "end", endedAt: 13_000, aborted: true }]],
        6,
      );
      await until(() => transcript().runs[0]?.state === "stopped");
      expect(kinds(transcript()).slice(-2)).toEqual(["ending", "run-line"]);
      expect(rowOf(transcript(), "run-line")?.text).toBe("Stopped after 12s · 2 actions");
    } finally {
      client.stop();
    }
  });

  it("F-419: a run that completes after Stop was pressed, before it took effect, ends completed, and its note says so", async () => {
    const { client, gateway, transcript } = await opened([person("u-1", 1, ASK)]);
    try {
      const abort = deferred<unknown>();
      gateway.handlers["chat.abort"] = () => abort.promise;
      frames(gateway, "run-9", [...start, ...said("Both disks have room.")]);
      await until(() => transcript().runs[0]?.text === "Both disks have room.");
      const stopping = client.stopRun(KEY, "run-9");
      await until(() => transcript().runs[0]?.state === "stopping");
      frames(gateway, "run-9", endedAt(5_000), 3);
      await until(() => transcript().runs[0]?.state === "completed");
      abort.resolve({ ok: true, aborted: false, runIds: [] });
      await stopping;
      expect(rowOf(transcript(), "ending")).toMatchObject({
        mark: "done",
        text: "Finished before Stop took effect. The turn completed normally.",
      });
    } finally {
      client.stop();
    }
  });

  it("F-299 F-419: Stop's note says what the desktop's says: stopped here, stopped from another device, a finish that beat Stop, and what stopped with it", () => {
    const here = { stopRequestedAt: 5, reportedStartAt: 0, endedAt: 12_000 };
    expect(noteOf(ended("stopped", here))).toBe(
      "Stopped after 12s. Completed actions are not undone.",
    );
    expect(noteOf(ended("stopped", { ...here, stopRequestedAt: null }))).toBe(
      "Stopped after 12s, with no local Stop confirmed. Completed actions are not undone.",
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

  it("F-102: a failure no message anchors has its card, and its own error row is left to it: one copy", async () => {
    // The gateway's row of the failure names its run and carries its error; no row of the
    // person's is keyed to it.
    const { client, transcript } = await opened([
      person("u-1", 1, ASK),
      { ...reply("a-2", 2, "run-h", [words(REASON)], "error"), errorMessage: REASON },
    ]);
    try {
      expect(transcript().runs[0]).toMatchObject({
        state: "failed",
        anchorItemId: null,
        errorItemId: expect.any(String),
      });
      const rows = shown(transcript());
      expect(rows.map((row) => row.kind)).toContain("turn-error");
      expect(rows.map((row) => row.kind)).not.toContain("bot");
      expect(rows.filter((row) => JSON.stringify(row).includes(REASON))).toHaveLength(1);
    } finally {
      client.stop();
    }
  });

  it("F-102: this device's failed turn keeps its card, Raw and Try again once history holds its error row", async () => {
    const { client, gateway, transcript, id } = await failedOwn();
    try {
      // History now holds the gateway's row of the failure; none of the person's is keyed to it.
      gateway.handlers["chat.history"] = () => ({
        messages: [{ ...reply("a-9", 9, id, [words(REASON)], "error"), errorMessage: REASON }],
        hasMore: false,
      });
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => transcript().runs[0]?.errorItemId !== undefined);
      expect(transcript().runs[0]?.anchorItemId).toBeNull();
      const rows = shown(transcript());
      expect(rows.find((row) => row.kind === "turn-error")).toMatchObject({
        tryAgain: "offered",
        raw: true,
      });
      expect(rows.filter((row) => JSON.stringify(row).includes(REASON))).toHaveLength(1);
    } finally {
      client.stop();
    }
  });

  it("F-102: an anchored gateway time limit card on iPhone keeps the error row with the reason (#1277)", async () => {
    const { client, transcript } = await opened([
      person("u-1", 1, ASK, "run-h:user"),
      { ...reply("a-2", 2, "run-h", [words(REASON)], "error"), errorMessage: REASON },
    ]);
    try {
      const timedOut: Transcript = {
        ...transcript(),
        runs: transcript().runs.map((run) => ({
          ...run,
          ending: {
            stopReason: "error",
            timeoutPhase: "model",
            providerStarted: true,
            status: null,
          },
        })),
      };
      const rows = shown(timedOut);
      expect(rows.map((row) => row.kind)).toContain("turn-error");
      expect(rows.map((row) => row.kind)).toContain("bot");
      expect(rows.filter((row) => JSON.stringify(row).includes(REASON))).toHaveLength(1);
    } finally {
      client.stop();
    }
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
        expect(bubble.findByProps({ testID: "streaming-caret" }).props.style).toMatchObject({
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
        await emit(4, ending, ending === "final" ? text : undefined);
        expect(bubbles().map(textOf)).toEqual([old, text]);
        expect(marker()).toHaveLength(0);
        // A stop's note says it was cut off, so only a failure's reply is captioned (#2430).
        expect(all(drawn, "incomplete").map(textOf)).toEqual(
          ending === "error" ? ["Incomplete"] : [],
        );
        expect(all(drawn, "stop-note")).toHaveLength(ending === "aborted" ? 1 : 0);
        gateway.handlers["chat.history"] = () => ({
          messages: [
            ...history,
            reply("a-4", 4, "run-1", [words(text)], ending === "final" ? "stop" : ending),
          ],
        });
        await act(async () => {
          gateway.emit("session.message", { sessionKey: KEY });
          await until(() => transcript().items.some((item) => item.id.startsWith("a-4:")));
        });
        expect(bubbles().map(textOf)).toEqual([old, text]);
        expect(marker()).toHaveLength(0);
        // A stop's note says it was cut off, so only a failure's reply is captioned (#2430).
        expect(all(drawn, "incomplete").map(textOf)).toEqual(
          ending === "error" ? ["Incomplete"] : [],
        );
        expect(all(drawn, "stop-note")).toHaveLength(ending === "aborted" ? 1 : 0);
      } finally {
        await act(async () => drawn.renderer.unmount());
        client.stop();
      }
    },
  );

  it("F-433: a reply kept across a reconnect only regains its caret after this task catches up", async () => {
    const { client, gateway } = await opened([person("u-1", 1, ASK)]);
    let stale = false;
    const drawn = await draw(client, (state) =>
      stale
        ? {
            ...state,
            connection: {
              ...state.connection,
              connectedAt: (state.transcripts[KEY]?.loadedAt ?? 0) + 1,
            },
          }
        : state,
    );
    try {
      await act(async () => frames(gateway, "run-1", [...start, ...said(PARTIAL)]));
      expect(textOf(one(drawn, "streaming-reply"))).toBe(PARTIAL);
      stale = true;
      await act(async () => frames(gateway, "run-1", said(PARTIAL + " disk"), 3));
      expect(textOf(one(drawn, "turn-bot"))).toBe(PARTIAL + " disk");
      expect(all(drawn, "streaming-caret")).toHaveLength(0);
      expect(all(drawn, "streaming-reply")).toHaveLength(0);
      stale = false;
      await act(async () => frames(gateway, "run-1", said("> - Almost done"), 4));
      expect(textOf(one(drawn, "streaming-reply"))).toBe("Almost done");
      expect(all(drawn, "streaming-caret")).toHaveLength(1);
    } finally {
      await act(async () => drawn.renderer.unmount());
      client.stop();
    }
  });
});

describe("the iPhone transcript after a steer", () => {
  const prompt = person("u1", 1, ASK, "run-1");
  const action = reply("a1", 2, "run-1", [call("read")], "toolUse");
  const steer = person("u2", 3, "Only the first disk.", "steer-1");
  const next = person("u3", 4, "Check another disk.", "run-2");
  const finished = newRun(
    "run-1",
    {
      state: "completed",
      origin: "local",
      bound: true,
      anchorItemId: "u1:0",
      anchorKeyed: true,
      endedAt: 1000,
      endReadWhole: true,
      steers: ["steer-1"],
    },
    1,
  );
  const outgoing: OutgoingMessage = {
    id: "steer-1",
    runId: "before-rename",
    mode: "steer",
    status: "sent",
    text: steer.content,
    messageSeq: null,
    createdAt: 1,
    leftAt: 1,
    error: null,
    attachments: [],
  };

  it("F-616: a run line follows a confirmed steer in history before the next message", async () => {
    const { client, gateway, transcript } = await opened([prompt, action, steer, next]);
    try {
      frames(gateway, "run-1", [...start, ...readCall("read")]);
      await until(() => transcript().runs.some((run) => run.steps.length > 0));
      const t = transcript();
      const run = { ...finished, steps: t.runs.find((run) => run.id === "run-1")!.steps };
      // The history row has no mark of its own. Core's record still confirms the steer.
      const items = mapHistory([prompt, action, steer, next]);
      const ids = shown({ ...t, items, runs: [run] }).map((row) => row.id);
      expect(ids.slice(-4)).toEqual(["u2:2", "no-reply:run-1", "run-line:run-1", "u3:3"]);
    } finally {
      client.stop();
    }
  });

  it("F-616: a finished run with a steer still in the outbox ends in the foot under that steer", async () => {
    const { client, gateway, transcript } = await opened([prompt, action, next]);
    try {
      frames(gateway, "run-1", [...start, ...readCall("read")]);
      await until(() => transcript().runs.some((run) => run.steps.length > 0));
      const t = transcript();
      const run = { ...finished, steps: t.runs.find((run) => run.id === "run-1")!.steps };
      const ids = shown({
        ...t,
        items: mapHistory([prompt, action, next]),
        runs: [run],
        outbox: [outgoing],
        steerAliases: { "steer-1": "before-rename" },
        queueAliases: { "before-rename": "run-1" },
      }).map((row) => row.id);
      expect(ids.slice(-3)).toEqual(["u3:2", "steer-1", "run-line:run-1"]);
    } finally {
      client.stop();
    }
  });

  it("F-616: the quiet line under the last unanswered message is read in full by VoiceOver", async () => {
    const { client } = await opened([prompt, action, steer, next]);
    try {
      const items = mapHistory([prompt, action, steer, next]);
      const drawn = await draw(client, (state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [KEY]: { ...state.transcripts[KEY]!, items, runs: [finished] },
        },
      }));
      const line = one(drawn, "no-reply");
      expect(line.props.accessible).toBe(true);
      expect(line.props.accessibilityLabel).toBe("Otto finished without replying.");
      expect(textOf(line)).toBe(line.props.accessibilityLabel);
      expect(
        shown({
          ...client.store.get().transcripts[KEY]!,
          items,
          runs: [{ ...finished, endUnread: true }],
        }).some((row) => row.kind === "no-reply"),
      ).toBe(false);
      await act(async () => drawn.renderer.unmount());
    } finally {
      client.stop();
    }
  });

  it("F-096: a confirmed steer in history keeps its Steer caption on the person's message", async () => {
    const { client } = await opened([prompt, action, steer, next]);
    try {
      const items = mapHistory([prompt, action, steer, next]);
      const drawn = await draw(client, (state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [KEY]: { ...state.transcripts[KEY]!, items, runs: [finished] },
        },
      }));
      const caption = one(drawn, "turn-steer");
      expect(textOf(caption)).toBe("Steer");
      let message = caption.parent!;
      while (typeof message.props.onLayout !== "function") message = message.parent!;
      expect(textOf(message)).toContain(steer.content);
      await act(async () => drawn.renderer.unmount());
    } finally {
      client.stop();
    }
  });
});

describe("#55: the failed turn's card, pressed", () => {
  it("F-102: Try again sends the same message again as a new run, once however often it is pressed before the gateway answers", async () => {
    const { client, gateway, id } = await failedOwn();
    try {
      const drawn = await draw(client);
      const answer = deferred<unknown>();
      gateway.handlers["chat.send"] = () => answer.promise;
      await act(async () => {
        const retry = one(drawn, "turn-error-retry");
        retry.props.onPress({ nativeEvent: {} });
        retry.props.onPress({ nativeEvent: {} });
      });
      expect(of(drawn, "sendAgain")).toEqual([{ type: "sendAgain", key: KEY, messageId: id }]);
      // Each press after the last one's answer sends once more.
      await press(one(drawn, "turn-error-retry"));
      expect(of(drawn, "sendAgain")).toHaveLength(2);
      await act(async () => answer.resolve({ runId: "run-again", status: "started" }));
    } finally {
      client.stop();
    }
  });

  it("F-102: Try again sends only to the gateway the chat was opened on, and only where the connection writes", async () => {
    const { client } = await failedOwn();
    try {
      // The chat was opened on another gateway than the one the connection now has.
      const drawn = await draw(client, (state) => ({
        ...state,
        connection: { ...state.connection, gatewayId: "gateway-other" },
        discovery: {
          ...state.discovery,
          tasksRead: {
            gatewayId: "gateway-other",
            target: state.connection.target,
            connectedAt: state.connection.connectedAt,
          },
        },
      }));
      await press(one(drawn, "turn-error-retry"));
      expect(of(drawn, "sendAgain")).toEqual([]);
      expect(textOf(one(drawn, "turn-error-refused"))).toBe(COMPOSER_WORDS.elsewhere);
      drawn.renderer.unmount();
      // A connection that doesn't write offers no Try again.
      const reading = await draw(client, (state) => ({
        ...state,
        connection: { ...state.connection, canWrite: false },
      }));
      expect(all(reading, "turn-error")).toHaveLength(1);
      expect(all(reading, "turn-error-retry")).toHaveLength(0);
    } finally {
      client.stop();
    }
  });

  it.each([
    ["auth", "The provider refused the last attempt's sign-in."],
    ["billing", "The provider refused the last attempt for billing."],
    ["rate_limit", "The provider limited the last attempt's requests."],
    ["timeout", "The last attempt timed out."],
    [null, "The connection to the model's provider dropped."],
  ])("F-102: the failed turn uses the shared words for %s", async (kind, expected) => {
    const raw = kind === null ? "The connection dropped unexpectedly." : "The request failed.";
    const { client, transcript } = await failedOwn(raw, [], kind ?? undefined);
    try {
      expect(rowOf(transcript(), "turn-error")).toMatchObject({ reason: expected, details: raw });
    } finally {
      client.stop();
    }
  });

  it("F-102: the rejected turn shows the gateway's sentence only behind Details", async () => {
    const reason = "LLM request rejected: The scripted model was asked to fail.";
    const escaped = reason.replace(/\.$/, "\\.");
    const { client, gateway, transcript, id } = await failedOwn(escaped);
    try {
      gateway.handlers["chat.history"] = () => ({
        messages: [
          person("u-1", 1, ASK, `${id}:user`),
          reply("a-2", 2, id, [words(PARTIAL), call("c1")], "toolUse"),
          { role: "toolResult", toolCallId: "c1", content: "Disk notes" },
          {
            ...reply("a-4", 4, id, [words(escaped)], "error"),
            idempotencyKey: `${id}:terminal-error`,
          },
        ],
        hasMore: false,
      });
      gateway.emit("session.message", { sessionKey: KEY });
      await until(() => transcript().items.length === 3 && transcript().outbox.length === 0);
      expect(shown(transcript()).filter((row) => row.kind === "bot")).toHaveLength(1);
      const drawn = await draw(client);
      const chat = one(drawn, "transcript");
      expect(textOf(chat)).toContain(PARTIAL);
      expect(textOf(chat)).not.toContain("LLM request rejected");
      expect(textOf(one(drawn, "turn-error-reason"))).toBe(
        "The model's provider refused the request.",
      );
      expect(all(drawn, "turn-error-details")).toHaveLength(0);
      const details = one(drawn, "turn-error-raw-toggle");
      expect(textOf(details)).toBe("Details");
      await press(details);
      expect(textOf(one(drawn, "turn-error-details"))).toBe(reason);
      expect(textOf(chat).split("LLM request rejected")).toHaveLength(2);
    } finally {
      client.stop();
    }
  });

  it("F-102: the failure details are scrubbed of a credential before they are cut", async () => {
    // Quotes take two characters each in the JSON text the cut counts, so the credential lands
    // across the cut.
    const long = `${'"'.repeat(1_020)}${SECRET} and more after it.`;
    const { client } = await failedOwn(long);
    try {
      const drawn = await draw(client);
      await press(one(drawn, "turn-error-raw-toggle"));
      const shownReason = textOf(one(drawn, "turn-error-details"));
      expect(shownReason).toContain(REDACTED);
      expect(shownReason).not.toContain(SECRET.slice(0, 6));
    } finally {
      client.stop();
    }
  });

  it("F-102: the gateway's own words behind Details lose a credential's piece where core cut them", async () => {
    // Core keeps 300 characters of them: the credential lands across that cut.
    const { client } = await notRunOwn(`${"x".repeat(290)}${SECRET} and more after it.`);
    try {
      const drawn = await draw(client);
      const toggle = one(drawn, "turn-error-raw-toggle");
      expect(textOf(toggle)).toBe("Details");
      await press(toggle);
      const details = textOf(one(drawn, "turn-error-raw"));
      expect(details).toContain(REDACTED);
      expect(details).not.toContain(SECRET.slice(0, 6));
    } finally {
      client.stop();
    }
  });

  it("F-301: Copy request ID copies exactly the id Raw shows, and Raw shows what the gateway sent, scrubbed", async () => {
    const { client, transcript } = await failedOwn(`${REASON} Key ${SECRET}.`);
    try {
      const drawn = await draw(client);
      await press(one(drawn, "turn-error-copy"));
      expect(native.copied).toEqual([transcript().runs[0]!.requestId]);
      expect(native.announced).toContain("Copied request ID");
      await press(one(drawn, "turn-error-raw-toggle"));
      expect(of(drawn, "readRunRaw")).toHaveLength(0);
      await press(one(drawn, "turn-error-payload-toggle"));
      expect(of(drawn, "readRunRaw")).toHaveLength(1);
      await act(() => until(() => all(drawn, "run-raw").length === 1));
      expect(textOf(one(drawn, "request-id"))).toBe(native.copied[0]);
      const raw = textOf(one(drawn, "turn-error-raw"));
      expect(raw).toMatch(/The (chat event|data of the agent lifecycle event) that ended the turn/);
      expect(raw).not.toContain(SECRET);
    } finally {
      client.stop();
    }
  });

  it("F-301: a failed Raw read says so and reopening it retries", async () => {
    const { client } = await failedOwn();
    const read = vi.spyOn(client, "readRunRaw").mockImplementationOnce(() => {
      throw new Error("Couldn't read the run.");
    });
    try {
      const drawn = await draw(client);
      await press(one(drawn, "turn-error-raw-toggle"));
      const toggle = () => press(one(drawn, "turn-error-payload-toggle"));
      await toggle();
      expect(textOf(one(drawn, "run-raw-error"))).toBe("Couldn't read Raw.");
      await toggle();
      await toggle();
      expect(read).toHaveBeenCalledTimes(2);
      expect(all(drawn, "run-raw")).toHaveLength(1);
    } finally {
      client.stop();
    }
  });

  it("a Raw read the engine doesn't answer yet is one quiet line, and reopening it asks again", async () => {
    const { client } = await failedOwn();
    const read = vi.spyOn(client, "readRunRaw").mockImplementationOnce(() => {
      throw new NotAvailable();
    });
    try {
      const drawn = await draw(client);
      await press(one(drawn, "turn-error-raw-toggle"));
      await press(one(drawn, "turn-error-payload-toggle"));
      expect(textOf(one(drawn, "run-raw-not-yet"))).toBe("Raw isn't available yet.");
      expect(all(drawn, "run-raw-error")).toHaveLength(0);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      client.stop();
    }
  });

  it("F-301: a failure of a run this device didn't send offers no Copy request ID", async () => {
    const { client, gateway, transcript } = await opened([person("u-1", 1, ASK)]);
    try {
      frames(gateway, "run-7", [...start, ...failedAt(5_000)]);
      gateway.emit("chat", {
        runId: "run-7",
        sessionKey: KEY,
        seq: 3,
        state: "error",
        errorMessage: REASON,
      });
      await until(() => transcript().runs[0]?.state === "failed");
      const drawn = await draw(client);
      expect(all(drawn, "turn-error")).toHaveLength(1);
      expect(all(drawn, "turn-error-copy")).toHaveLength(0);
    } finally {
      client.stop();
    }
  });

  it("F-102: Dismiss folds the card to its line, which opens it again, VoiceOver going to each", async () => {
    const { client } = await failedOwn();
    try {
      const drawn = await draw(client);
      await press(one(drawn, "turn-error-dismiss"));
      expect(all(drawn, "turn-error")).toHaveLength(0);
      expect(textOf(one(drawn, "turn-error-line"))).toBe("Otto couldn't finish this turn");
      await press(one(drawn, "turn-error-line"));
      expect(all(drawn, "turn-error")).toHaveLength(1);
      expect(all(drawn, "turn-error-line")).toHaveLength(0);
      expect(native.focused).toEqual([1, 2]);
    } finally {
      client.stop();
    }
  });

  it("F-102: VoiceOver hears a turn the chat followed fail once, in its card's words", async () => {
    const { client, gateway, transcript } = await opened();
    try {
      const drawn = await draw(client);
      const id = await sentOwn(client, gateway, transcript);
      await act(async () => frames(gateway, id, [...start, ...failedCall("c1")]));
      await act(async () => {
        frames(gateway, id, failedAt(13_000), 4);
        gateway.emit("chat", {
          runId: id,
          sessionKey: KEY,
          seq: 9,
          state: "error",
          errorMessage: REASON,
        });
        await until(() => transcript().runs[0]?.state === "failed");
      });
      const heard = () => native.announced.filter((words) => words.includes("couldn't finish"));
      expect(heard()).toEqual([`Otto couldn't finish this turn. ${REASON}`]);
      await press(one(drawn, "turn-error-dismiss"));
      await press(one(drawn, "turn-error-line"));
      expect(heard()).toHaveLength(1);
    } finally {
      client.stop();
    }
  });

  it("F-102: VoiceOver doesn't hear a failure again when history changes its card's words", async () => {
    const { client, gateway, transcript } = await opened();
    try {
      const drawn = await draw(client);
      // A run of the gateway's own fails: no message of the person's is known to have started it.
      await act(async () => frames(gateway, "run-g", start));
      await act(async () => {
        frames(gateway, "run-g", failedAt(13_000), 2);
        await until(() => transcript().runs[0]?.state === "failed");
      });
      const heard = () => native.announced.filter((words) => words.includes("couldn't finish"));
      expect(heard()).toEqual([`Otto couldn't finish an earlier turn. ${REASON}`]);
      // History keys it to the person's message: the card is for this turn now, heard no more.
      gateway.handlers["chat.history"] = () => ({
        messages: [
          person("u-1", 1, ASK, "run-g:user"),
          reply("a-2", 2, "run-g", [words(REASON)], "error"),
        ],
        hasMore: false,
      });
      await act(async () => {
        gateway.emit("session.message", { sessionKey: KEY });
        await until(() => transcript().items.length === 2);
      });
      expect(textOf(one(drawn, "turn-error-title"))).toBe("Otto couldn't finish this turn");
      expect(heard()).toHaveLength(1);
    } finally {
      client.stop();
    }
  });

  it("F-090: a tap on the run line opens the run's record, only what the gateway reported and no run id", async () => {
    const { client } = await failedOwn();
    try {
      const drawn = await draw(client);
      expect(all(drawn, "run-record")).toHaveLength(0);
      await press(one(drawn, "run-line"));
      expect(textOf(one(drawn, "run-record"))).toBe("requested effort high");
      expect(all(drawn, "run-id")).toHaveLength(0);
      expect(all(drawn, "copy-run-id")).toHaveLength(0);
      await press(one(drawn, "run-line"));
      expect(all(drawn, "run-record")).toHaveLength(0);
    } finally {
      client.stop();
    }
  });

  it("F-090: with no model and no effort reported, the opened run line has no record", async () => {
    const { client, id } = await failedOwn();
    try {
      const { effort: _effort, ...noEffort } = TASK;
      const drawn = await draw(client, undefined, false, noEffort);
      await press(one(drawn, "run-line"));
      expect(all(drawn, "run-record")).toHaveLength(0);
      const shown = textOf(drawn.renderer.root);
      expect(shown).not.toContain("not reported");
      expect(shown).not.toContain(id);
    } finally {
      client.stop();
    }
  });

  it("F-090: touch and hold on the run line offers Copy run id, under the run's id", async () => {
    const { client, id } = await failedOwn();
    try {
      const drawn = await draw(client);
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
    } finally {
      client.stop();
    }
  });

  it("F-090: the model the run line's record shows is scrubbed of a credential", async () => {
    const { client } = await failedOwn(REASON, [
      ["lifecycle", { phase: "model", model: `acme/${SECRET}` }],
    ]);
    try {
      const drawn = await draw(client);
      await press(one(drawn, "run-line"));
      const record = textOf(one(drawn, "run-record"));
      expect(record).toContain(`acme/${REDACTED}`);
      expect(record).not.toContain(SECRET);
    } finally {
      client.stop();
    }
  });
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
  async function drawLine(hasDetails: boolean) {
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
            finished,
            text: finished.text,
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

it("F-045: the task model picker filters, marks availability, holds a choice, scrubs a refusal and posts one line after Retry", async () => {
  const gateway = grantingGateway();
  const connect = gateway.connectReply;
  gateway.connectReply = (params, url) => {
    const reply = connect(params, url);
    if (!reply.ok) return reply;
    (reply.payload as { features: { methods: string[] } }).features.methods = [
      "models.list",
      "sessions.patch",
    ];
    return reply;
  };
  let row = {
    key: KEY,
    agentId: "otto",
    sessionId: "disk-task",
    hasActiveRun: true,
    model: "first",
    modelProvider: "scripted",
    modelOverrideSource: "user",
    thinkingLevel: "low",
  };
  const list = () => ({ sessions: [row], hasMore: false });
  gateway.handlers["agents.list"] = () => ({ agents: [{ id: "otto" }], defaultId: "otto" });
  gateway.handlers["sessions.list"] = list;
  gateway.handlers["sessions.subscribe"] = () => ({ subscribed: true, list: list() });
  gateway.handlers["sessions.describe"] = () => ({ session: row });
  const models = () => ({
    models: [
      { id: "first", provider: "scripted", thinkingLevels: [{ id: "low" }] },
      { id: SECRET, provider: "scripted", available: false },
      { id: "second", provider: "scripted", thinkingLevels: [{ id: "high" }] },
      ...Array.from({ length: 9 }, (_, i) => ({ id: `other-${i}`, provider: "scripted" })),
    ],
  });
  const catalog = deferred<ReturnType<typeof models>>();
  gateway.handlers["models.list"] = () => catalog.promise;
  gateway.handlers["sessions.patch"] = () => {
    throw new GatewayError({ code: "INVALID_REQUEST", message: `Model refused ${SECRET}` });
  };
  const { client } = await openTask({ gateway, client: PHONE_CLIENT });
  const drawn = await draw(client, (state) => state, true);
  const choices = () => all(drawn, "task-model-choice");
  const button = (label: string) =>
    drawn.renderer.root.findAll(
      (node) => typeof node.type === "string" && node.props.accessibilityLabel === label,
    )[0]!;
  try {
    const more = one(drawn, "chat-more");
    await act(async () =>
      more.props.onChoose({ nativeEvent: { id: "details", offer: more.props.menu.offer } }),
    );
    expect(one(drawn, "task-model-row").props.accessibilityLabel).toBe(
      "Model, scripted/first · Low",
    );
    await press(one(drawn, "task-model-row"));
    expect(textOf(one(drawn, "task-model-page"))).toContain("Loading models…");
    await act(async () => {
      catalog.reject(new GatewayError({ code: "UNAVAILABLE", message: `Catalog busy ${SECRET}` }));
    });
    await act(() => until(() => textOf(one(drawn, "task-model-page")).includes("Catalog busy")));
    expect(textOf(one(drawn, "task-model-page"))).toContain(`Catalog busy ${REDACTED}`);
    gateway.handlers["models.list"] = models;
    await press(button("Try again"));
    await act(() => until(() => choices().length === 12));
    const [first, unavailable] = choices();
    expect(first!.props.accessibilityRole).toBe("radio");
    expect(first!.props.accessibilityState).toMatchObject({ checked: true, disabled: false });
    expect(first!.props.style({ pressed: false }).minHeight).toBeGreaterThanOrEqual(44);
    expect(unavailable!.props.accessibilityState).toMatchObject({ checked: false, disabled: true });
    expect(unavailable!.props.accessibilityLabel).toBe(`${REDACTED}, Not available`);
    expect(one(drawn, "task-effort-choice").props.accessibilityLabel).toBe("Low");
    await act(async () => one(drawn, "task-model-filter").props.onChangeText("second"));
    expect(choices()).toHaveLength(1);
    await press(choices()[0]!);
    expect(textOf(one(drawn, "task-model-saving"))).toBe("From the next turn");
    expect(gateway.calls("sessions.patch")).toHaveLength(0);
    expect(all(drawn, "task-model-change")).toHaveLength(0);
    await act(async () => {
      row = { ...row, hasActiveRun: false };
      gateway.emit("sessions.changed", { session: row });
    });
    const alert = () =>
      drawn.renderer.root
        .findAll(
          (node) => typeof node.type === "string" && node.props.accessibilityRole === "alert",
        )
        .find((node) => textOf(node).startsWith("Model refused"));
    await act(() => until(() => alert() !== undefined));
    expect(textOf(alert()!)).toBe(`Model refused ${REDACTED}`);
    expect(all(drawn, "task-model-change")).toHaveLength(0);
    gateway.handlers["sessions.patch"] = () => {
      row = { ...row, model: "second", thinkingLevel: "high" };
      return { ok: true };
    };
    await press(button("Try again"));
    await act(() => until(() => all(drawn, "task-model-page").length === 0));
    expect(one(drawn, "task-model-row").props.accessibilityLabel).toBe(
      "Model, scripted/second · High",
    );
    await press(button("Back to chat"));
    expect(textOf(one(drawn, "task-model-change"))).toBe("Model changed to scripted/second");
    expect(of(drawn, "setTaskModel")).toHaveLength(2);
  } finally {
    await act(async () => drawn.renderer.unmount());
    client.stop();
  }
});

describe("#56: the notices above the composer", () => {
  it("F-103 F-300: a Stop the gateway refused says so above the composer, with Try again and Dismiss, and Clear all takes every notice away", async () => {
    const { client, gateway, transcript } = await opened([person("u-1", 1, ASK)]);
    try {
      gateway.handlers["chat.abort"] = () => {
        throw new GatewayError({ code: "UNAVAILABLE", message: "The gateway is busy." });
      };
      const drawn = await draw(client);
      // A run that goes on, and a Stop the gateway refuses.
      await act(async () => frames(gateway, "run-1", start));
      await act(() => until(() => all(drawn, "stop").length === 1));
      await press(one(drawn, "stop"));
      await act(() => until(() => transcript().runs[0]?.stopError !== null));
      expect(one(drawn, "notices").props.accessibilityLabel).toBe("Notifications");
      expect(textOf(one(drawn, "stop-notice"))).toContain("Couldn't stop Otto.");
      expect(textOf(one(drawn, "stop-notice"))).toContain("The gateway is busy.");
      // Try again asks once more.
      const asked = of(drawn, "stopRun").length;
      await press(one(drawn, "stop-notice-retry"));
      expect(of(drawn, "stopRun")).toHaveLength(asked + 1);
      await act(() => until(() => transcript().runs[0]?.stopError !== null));
      await press(one(drawn, "notice-dismiss"));
      expect(all(drawn, "stop-notice")).toHaveLength(0);
      // The run ends; the next one's Stop is refused too: two notices, and Clear all.
      gateway.handlers["chat.abort"] = () => {
        throw new GatewayError({ code: "UNAVAILABLE", message: "Try later." });
      };
      await act(async () => frames(gateway, "run-1", endedAt(5_000), 2));
      await act(async () => frames(gateway, "run-2", start, 1));
      await act(() => until(() => all(drawn, "stop").length === 1));
      await press(one(drawn, "stop"));
      const second = () => transcript().runs.find((run) => run.id === "run-2");
      await act(() => until(() => !!second()?.stopError));
      await act(async () => frames(gateway, "run-2", endedAt(6_000), 2));
      // Ended, its notice stays, with no Try again: core would drop the press.
      await act(() => until(() => all(drawn, "stop-notice").length === 1));
      expect(all(drawn, "stop-notice-retry")).toHaveLength(0);
      await act(async () => frames(gateway, "run-3", start, 1));
      await act(() => until(() => all(drawn, "stop").length === 1));
      await press(one(drawn, "stop"));
      await act(() => until(() => all(drawn, "stop-notice").length === 2));
      // Only the run Stop stops now offers Try again.
      expect(all(drawn, "stop-notice-retry")).toHaveLength(1);
      await press(one(drawn, "notices-clear"));
      expect(all(drawn, "notices")).toHaveLength(0);
    } finally {
      client.stop();
    }
  });

  it("F-103: a refused Stop's notice offers Try again only while the chat is on the gateway it was opened on", async () => {
    const { client, gateway, transcript } = await opened([person("u-1", 1, ASK)]);
    try {
      gateway.handlers["chat.abort"] = () => {
        throw new GatewayError({ code: "UNAVAILABLE", message: "The gateway is busy." });
      };
      // The connection, as the chat is given it, can move to another gateway.
      let elsewhere = false;
      const drawn = await draw(client, (state) =>
        elsewhere
          ? { ...state, connection: { ...state.connection, gatewayId: "gateway-other" } }
          : state,
      );
      await act(async () => frames(gateway, "run-1", start));
      await act(() => until(() => all(drawn, "stop").length === 1));
      await press(one(drawn, "stop"));
      await act(() => until(() => transcript().runs[0]?.stopError !== null));
      expect(all(drawn, "stop-notice-retry")).toHaveLength(1);
      // Now on another gateway: the notice stays, with no Try again.
      elsewhere = true;
      await act(async () => frames(gateway, "run-1", said("Still working."), 2));
      await act(() => until(() => transcript().runs[0]?.text === "Still working."));
      expect(all(drawn, "stop-notice")).toHaveLength(1);
      expect(all(drawn, "stop-notice-retry")).toHaveLength(0);
    } finally {
      client.stop();
    }
  });

  it("F-103: a Stop refused again with the same words, after its notice was dismissed, says so again", async () => {
    const { client, gateway, transcript } = await opened([person("u-1", 1, ASK)]);
    try {
      gateway.handlers["chat.abort"] = () => {
        throw new GatewayError({ code: "UNAVAILABLE", message: "The gateway is busy." });
      };
      const drawn = await draw(client);
      await act(async () => frames(gateway, "run-1", start));
      await act(() => until(() => all(drawn, "stop").length === 1));
      await press(one(drawn, "stop"));
      await act(() => until(() => all(drawn, "stop-notice").length === 1));
      await press(one(drawn, "notice-dismiss"));
      expect(all(drawn, "stop-notice")).toHaveLength(0);
      // Stop again, refused in the same words.
      await press(one(drawn, "stop"));
      await act(() => until(() => transcript().runs[0]?.stopError !== null));
      expect(textOf(one(drawn, "stop-notice"))).toContain("The gateway is busy.");
      // Dismissed again; a Stop the app asks elsewhere (as archiving does) is refused in other
      // words, then its Try again in the first ones.
      await press(one(drawn, "notice-dismiss"));
      gateway.handlers["chat.abort"] = () => {
        throw new GatewayError({ code: "UNAVAILABLE", message: "Try later." });
      };
      await act(() => client.stopRun(KEY, "run-1"));
      await act(() => until(() => all(drawn, "stop-notice").length === 1));
      gateway.handlers["chat.abort"] = () => {
        throw new GatewayError({ code: "UNAVAILABLE", message: "The gateway is busy." });
      };
      await press(one(drawn, "stop-notice-retry"));
      await act(() => until(() => transcript().runs[0]?.stopError === "The gateway is busy."));
      expect(textOf(one(drawn, "stop-notice"))).toContain("The gateway is busy.");
    } finally {
      client.stop();
    }
  });
});
