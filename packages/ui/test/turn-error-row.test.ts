// A turn that started and failed, after a reload, is said once: by its card, not also as a reply
// whose text is the error (#723, #1277).
import {
  emptyActivity,
  initialState,
  lastSaidItem,
  saidErrorRows,
  mapHistory,
  RawTable,
  runsFromHistory,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { activitySignature, buildLive, Conversation } from "../src/Conversation.tsx";
import { withoutSaidErrors } from "../src/live.ts";
import { messageOf, repliesTo } from "../src/Messages.tsx";
import { indexLinks } from "../src/search/match.ts";
import { endPlaces } from "../../../apps/mobile/src/presentation/endings.ts";
import { drawnHere } from "../../../apps/mobile/src/presentation/search.ts";
import { openingOutcome } from "../src/search/rules.ts";

// The server renderer can't draw Conversation's composer portal (#2011): draw it in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));

// Markup renders have no browser storage or external-store subscriptions: defaults for device switches.
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [false, () => {}],
  useShowThinking: () => [false, () => {}],
}));
vi.mock("../src/task-model.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useModelChanges: () => [],
  useRunEffortsVersion: () => 0,
}));
vi.mock("../src/actions/view-state.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useView: (_task: string, _key: string, fallback: unknown) => [fallback, () => {}],
}));

const KEY = "agent:otto:disk-space";
const T0 = 1_795_000_000_000;
const bot = { id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot;
const task = {
  key: KEY,
  botId: "otto",
  title: "Disk space",
  status: "failed",
  updatedAt: T0 + 10,
} as unknown as Task;
const info: HostInfo = {
  kind: "desktop",
  version: "0.1.0",
  devGateway: null,
};

const liveOptions = {
  connected: true,
  current: true,
  interactive: true,
  may: { canApprove: true, canAnswer: true },
  onRequestAccess: null,
  onShowAction: () => false,
  onReview: () => {},
  leaving: null,
};

function reloaded(rows: unknown[]): Transcript {
  const ctx = { raw: new RawTable(), sessionKey: KEY, now: T0 + 10_000 };
  return {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: KEY,
    status: "ready",
    items: mapHistory(rows),
    runs: runsFromHistory(rows, null, ctx),
    error: null,
    hasMore: false,
    live: null,
    loadedAt: T0 + 10_000,
  } as Transcript;
}

/** The history items drawn as a reply: the bot's items that don't only repeat a run's error. */
function replies(transcript: Transcript): string[] {
  const live = buildLive(bot, task, transcript, liveOptions);
  return transcript.items
    .filter((item) => item.role === "assistant" && !live.echoes.has(item.id))
    .map((item) => item.id);
}

/** Render the real Conversation component to HTML with this transcript loaded. */
function renderConversation(transcript: Transcript): string {
  const state: ClawtrateState = {
    ...initialState,
    connection: { ...initialState.connection, status: "connected", canWrite: true },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [bot],
    tasksByBot: { otto: [task] },
    transcripts: { [KEY]: transcript },
  };
  const bridge: ClawtrateBridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: () => Promise.reject(new Error("not in this test")),
  } as unknown as ClawtrateBridge;
  // Conversation makes its composer host element on first render (#2011).
  vi.stubGlobal("document", { documentElement: { dataset: {} }, createElement: () => ({}) });
  try {
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(Conversation, {
          task,
          bot,
          taskCount: 1,
          discovery: state.discovery,
          transcript,
          openError: null,
          panelOpen: false,
          onTogglePanel: () => {},
          onOpenPanel: () => {},
          onBack: () => {},
          onReload: () => {},
          strip: null,
          refreshNote: false,
          interactive: true,
          connection: state.connection,
          info,
          online: true,
          current: true,
          granted: false,
        }),
      }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
}

const user = (id: string, seq: number, key?: string) => ({
  role: "user",
  content: `message ${id}`,
  timestamp: T0 + seq,
  __openclaw: { id, seq, ...(key ? { idempotencyKey: key } : {}) },
});
const errorRow = (
  id: string,
  runId: string,
  seq: number,
  text = "provider down",
  extra: Record<string, unknown> = {},
) => ({
  role: "assistant",
  content: text,
  stopReason: "error",
  errorMessage: text,
  timestamp: T0 + seq,
  __openclaw: { id, seq, runId },
  ...extra,
});
const withGatewayTimeout = (transcript: Transcript): Transcript => ({
  ...transcript,
  runs: transcript.runs.map((run) => ({
    ...run,
    ending: { stopReason: "error", timeoutPhase: "model", providerStarted: true, status: null },
  })),
});

describe("#723: a failed turn's stored error, once", () => {
  it("F-102: no message known to have started the run: its card at the end, and its error row no reply", () => {
    const transcript = reloaded([
      user("u-1", 1),
      errorRow("a-2", "run-a", 2),
      user("u-3", 3, "run-b:user"),
      {
        role: "assistant",
        content: "Done.",
        stopReason: "stop",
        timestamp: T0 + 4,
        __openclaw: { id: "a-4", seq: 4, runId: "run-b" },
      },
    ]);
    expect(transcript.runs.find((run) => run.id === "run-a")!.anchorItemId).toBeNull();
    expect(replies(transcript)).toEqual(["a-4:3"]);
  });

  it("F-102: a run whose card sits under its message: its error row is no reply either", () => {
    const transcript = reloaded([user("u-1", 1, "run-a:user"), errorRow("a-2", "run-a", 2)]);
    expect(transcript.runs[0]!.anchorItemId).toBe("u-1:0");
    expect(replies(transcript)).toEqual([]);
  });

  it("F-102: a partial reply on an error row with no message of the gateway's own stays a reply", () => {
    const transcript = reloaded([
      user("u-1", 1),
      {
        role: "assistant",
        content: [
          { type: "text", text: "Checking the disk." },
          { type: "text", text: "The largest folder is" },
        ],
        stopReason: "error",
        timestamp: T0 + 2,
        __openclaw: { id: "a-2", seq: 2, runId: "run-a" },
      },
    ]);
    expect(transcript.runs[0]).toMatchObject({ state: "failed", anchorItemId: null });
    expect(replies(transcript)).toEqual(["a-2:1"]);
  });

  it("F-102: a stored terminal error keeps the previous text and call out of the card", () => {
    const transcript = reloaded([
      user("u-1", 1, "run-a:user"),
      {
        role: "assistant",
        content: [
          { type: "text", text: "Checking the disk." },
          { type: "toolCall", id: "c1", name: "read", arguments: { path: "notes.md" } },
        ],
        stopReason: "toolUse",
        __openclaw: { id: "a-2", seq: 2, runId: "run-a" },
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "LLM request rejected: Format invalid\\." }],
        stopReason: "error",
        idempotencyKey: "run-a:terminal-error",
        __openclaw: { id: "a-3", seq: 3, runId: "run-a" },
      },
    ]);
    expect(transcript.runs[0]?.error?.message).toBe("LLM request rejected: Format invalid.");
    expect(replies(transcript)).toEqual(["a-2:1"]);
    expect(withoutSaidErrors(transcript).items.at(-1)?.blocks).toMatchObject([
      { kind: "text", text: "Checking the disk." },
      { kind: "tool-call", callId: "c1" },
    ]);
  });

  it("F-102: the gateway's time limit card has words of its own, so the error row stays", () => {
    const transcript = reloaded([user("u-1", 1), errorRow("a-2", "run-a", 2)]);
    expect(replies(transcript)).toEqual([]);
    expect(replies(withGatewayTimeout(transcript))).toEqual(["a-2:1"]);
  });

  it("F-102: an anchored gateway time limit card never hides the only copy of the reason (#1277)", () => {
    const anchored = reloaded([user("u-1", 1, "run-a:user"), errorRow("a-2", "run-a", 2)]);
    expect(anchored.runs[0]!.anchorItemId).toBe("u-1:0");
    expect(replies(anchored)).toEqual([]);
    expect(replies(withGatewayTimeout(anchored))).toEqual(["a-2:1"]);

    // Even when only `echoesError` (not `errorItemId`) would match, as for markdown-escaped text.
    const escaped = reloaded([
      user("u-1", 1, "run-a:user"),
      {
        role: "assistant",
        content: "provider down\\.",
        stopReason: "error",
        errorMessage: "provider down.",
        timestamp: T0 + 2,
        __openclaw: { id: "a-2", seq: 2, runId: "run-a" },
      },
    ]);
    expect(escaped.runs[0]!.errorItemId).toBeUndefined();
    expect(replies(escaped)).toEqual([]);
    expect(replies(withGatewayTimeout(escaped))).toEqual(["a-2:1"]);
  });

  it("F-033 F-102: a row followed by another run's reply is left out of the conversation and of search alike", () => {
    const transcript = reloaded([
      user("u-1", 1, "run-a:user"),
      errorRow("a-2", "run-a", 2, "provider down, see https://status.example.com"),
      {
        role: "assistant",
        content: "Done.",
        stopReason: "stop",
        timestamp: T0 + 3,
        __openclaw: { id: "a-3", seq: 3, runId: "run-b" },
      },
    ]);
    expect(transcript.runs.find((run) => run.id === "run-a")!.anchorItemId).toBe("u-1:0");
    expect(replies(transcript)).toEqual(["a-3:2"]);
    expect(messageOf(transcript, "a-2")).toBeNull();
    expect(messageOf(withoutSaidErrors(transcript), "a-2")).toBeNull();
    expect(messageOf(transcript, "a-3")).not.toBeNull();
  });

  it("F-033 F-102: search finds no link or message in a row the card stands in for", () => {
    const transcript = reloaded([
      user("u-1", 1),
      errorRow("a-2", "run-a", 2, "provider down, see https://status.example.com"),
    ]);
    expect(replies(transcript)).toEqual([]);
    expect(messageOf(transcript, "a-2")).toBeNull();
    expect(messageOf(withoutSaidErrors(transcript), "a-2")).toBeNull();
    expect(indexLinks({ [KEY]: transcript })).toEqual([]);
    const state: ClawtrateState = {
      ...initialState,
      bots: [bot],
      tasksByBot: { otto: [task] },
      transcripts: { [KEY]: transcript },
    };
    expect(
      openingOutcome(
        state,
        () => "Otto",
        {
          key: KEY,
          botId: "otto",
          messageId: "a-2",
          timestamp: T0 + 2,
          sessionId: null,
          wasListed: true,
        },
        withoutSaidErrors,
      ),
    ).toEqual({
      status: "missing",
      line: "This message isn't in the conversation's loaded messages.",
    });
  });

  it("F-067 F-102: messageOf and repliesTo leave out a row the failure card stands in for, and keep one it doesn't (#1277)", () => {
    const transcript = reloaded([
      user("u-1", 1),
      errorRow("a-2", "run-a", 2, "provider down", { openclawDelivery: { replyToId: "u-1" } }),
    ]);
    expect(messageOf(transcript, "a-2")).toBeNull();
    expect(repliesTo(transcript, "u-1")).toEqual({ history: [], pending: [], count: 0 });

    const timedOut = withGatewayTimeout(transcript);
    expect(messageOf(timedOut, "a-2")).toMatchObject({
      messageId: "a-2",
      role: "assistant",
      text: "provider down",
    });
    expect(repliesTo(timedOut, "u-1").count).toBe(1);
    expect(repliesTo(timedOut, "u-1").history[0]?.text).toBe("provider down");
  });

  it("F-102: the activity signature leaves out a failed run's hidden error row (#1277)", () => {
    const transcript = reloaded([user("u-1", 1), errorRow("a-2", "run-a", 2)]);
    const live = buildLive(bot, task, transcript, liveOptions);
    // Before history holds the hidden error row vs after: the last drawn item stays `u-1`.
    const beforeRow: Transcript = {
      ...transcript,
      items: transcript.items.filter((item) => item.id !== "a-2:1"),
    };
    const liveBefore = buildLive(bot, task, beforeRow, liveOptions);
    expect(activitySignature(transcript.items, live.echoes, live.signature)).toBe(
      activitySignature(beforeRow.items, liveBefore.echoes, liveBefore.signature),
    );
    expect(
      activitySignature(transcript.items, live.echoes, live.signature).startsWith("u-1:"),
    ).toBe(true);

    // A gateway-timeout card leaves the row drawn, so the activity signature counts it.
    const timedOut = withGatewayTimeout(transcript);
    const liveTimedOut = buildLive(bot, task, timedOut, liveOptions);
    expect(
      activitySignature(timedOut.items, liveTimedOut.echoes, liveTimedOut.signature).startsWith(
        "a-2:",
      ),
    ).toBe(true);
  });

  it("F-102: rendered Conversation draws the failure card once with no duplicate reply, and keeps a timeout's reason (#1277)", () => {
    for (const rows of [
      [user("u-1", 1), errorRow("a-2", "run-a", 2, "provider down")],
      [user("u-1", 1, "run-a:user"), errorRow("a-2", "run-a", 2, "provider down")],
    ]) {
      const html = renderConversation(reloaded(rows));
      expect(html.match(/data-testid="turn-error"/g)).toHaveLength(1);
      expect(html).not.toContain('data-item="a-2:1"');
      // The card sums the failure up and keeps the gateway's words behind Details (#1943).
      expect(html.match(/The model&#x27;s provider refused the request\./g)).toHaveLength(1);
      expect(html).not.toContain("provider down");
    }

    const timedOutHtml = renderConversation(
      withGatewayTimeout(
        reloaded([user("u-1", 1, "run-a:user"), errorRow("a-2", "run-a", 2, "provider down")]),
      ),
    );
    expect(timedOutHtml.match(/data-testid="turn-error"/g)).toHaveLength(1);
    expect(timedOutHtml).toContain("gateway&#x27;s time limit");
    expect(timedOutHtml).toContain('data-item="a-2:1"');
    expect(timedOutHtml.match(/provider down/g)).toHaveLength(1);
  });
});

describe("#1277: an error row with no gateway id, hidden by its text alone", () => {
  // A failed run's error row and a later reply, both answering u-1 and neither with an id: only
  // the error row's text, the same as the card's, marks it.
  const rows = [
    user("u-1", 1, "run-a:user"),
    {
      role: "assistant",
      content: "provider down",
      stopReason: "error",
      errorMessage: "provider down",
      timestamp: T0 + 2,
      __openclaw: { seq: 2, runId: "run-a" },
      openclawDelivery: { replyToId: "u-1" },
    },
    user("u-3", 3, "run-b:user"),
    {
      role: "assistant",
      content: "Done.",
      stopReason: "stop",
      timestamp: T0 + 4,
      __openclaw: { seq: 4, runId: "run-b" },
      openclawDelivery: { replyToId: "u-1" },
    },
  ];
  const HIDDEN = "row-1:1";
  const LATER = "row-3:3";
  const before = reloaded(rows.slice(0, 1));
  const failed = reloaded(rows.slice(0, 2));
  const answered = reloaded(rows);

  it("F-102: the card stands in for it by its text alone, on the desktop and on iPhone", () => {
    const run = answered.runs.find((each) => each.id === "run-a")!;
    expect(run).toMatchObject({ state: "failed", anchorItemId: "u-1:0" });
    expect(run.errorItemId).toBeUndefined();
    expect(answered.items.map((item) => item.id)).toEqual(["u-1:0", HIDDEN, "u-3:2", LATER]);
    expect(replies(answered)).toEqual([LATER]);
    expect([...endPlaces(answered).echoes]).toEqual([HIDDEN]);
  });

  it("F-067 F-102: reply lookup and the reply count leave it out and keep the later reply", () => {
    expect(repliesTo(answered, "u-1")).toMatchObject({
      count: 1,
      history: [{ key: `${LATER}:0`, text: "Done." }],
    });
    // Neither row has a message id to look one up by; the messages around them stay found.
    expect(messageOf(answered, "u-1")?.text).toBe("message u-1");
    expect(messageOf(answered, "u-3")?.text).toBe("message u-3");
  });

  it("F-033 F-102: search on the desktop and on iPhone leaves it out and keeps the later reply", () => {
    for (const drawn of [withoutSaidErrors, drawnHere])
      expect(drawn(answered).items.map((item) => item.id)).toEqual(["u-1:0", "u-3:2", LATER]);
  });

  it("F-102: it is no new activity for Jump to latest, and the later reply is", () => {
    expect(lastSaidItem(failed.items, saidErrorRows(failed))?.id).toBe("u-1:0");
    expect(lastSaidItem(answered.items, saidErrorRows(answered))?.id).toBe(LATER);
    const activity = (transcript: Transcript) => {
      const live = buildLive(bot, task, transcript, liveOptions);
      return activitySignature(transcript.items, live.echoes, live.signature);
    };
    expect(activity(failed)).toBe(activity(before));
    expect(activity(answered).startsWith("row-3:")).toBe(true);
  });
});
