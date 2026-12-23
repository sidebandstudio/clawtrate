// Message cards claim no more than the gateway establishes: an explicit
// correction of a tool result is honoured even by a view that keeps state, a
// request time is not a delivery time, an uncertain recipient outcome stays
// uncertain, and a returned error stays visible when Stop wins the sender's run.

import { stopAsked } from "./client-harness.ts";
import { beforeEach, describe, expect, it } from "vitest";
import {
  linkedRunOf,
  selectMessageCards,
  type LinkedRun,
  type SelectedCards,
} from "../src/cards.ts";
import {
  applyAgentEvent,
  emptyActivity,
  mergeHistoryRuns,
  RawTable,
  runsFromHistory,
  type EngineContext,
  type Step,
  type TaskActivity,
} from "../src/runs.ts";

const KEY = "agent:pixel:main";
const PEER = "agent:atlas:main";
let raw: RawTable;
const ctx = (): EngineContext => ({ sessionKey: KEY, now: 5_000, raw });
beforeEach(() => {
  raw = new RawTable();
});

let seq = 0;
const event = (
  activity: TaskActivity,
  stream: string,
  data: Record<string, unknown>,
  ts?: number,
  runId = "run-s",
) => {
  seq += 1;
  return applyAgentEvent(
    activity,
    { runId, seq, stream, ts: ts ?? 1_000 + seq, sessionKey: KEY, data },
    ctx(),
  ).activity;
};

const rawOf = (step: Step) => step.raw ?? raw.get(KEY, step.id);
const select = (
  activity: TaskActivity,
  extra: { previous?: SelectedCards; linkedRuns?: Record<string, LinkedRun> } = {},
) =>
  selectMessageCards(
    { runs: activity.runs, approvals: activity.approvals, linkedRuns: extra.linkedRuns ?? {} },
    { rawOf, ...(extra.previous ? { previous: extra.previous } : {}) },
  );

const started = () => event(emptyActivity, "lifecycle", { phase: "start" });

describe("an explicit correction of a tool result (D4)", () => {
  it("replaces a failed state a view kept, for Messaged cards", () => {
    let activity = event(started(), "tool", {
      phase: "start",
      name: "sessions_send",
      toolCallId: "s1",
      args: { sessionKey: PEER, message: "hi" },
    });
    const sendResult = (base: TaskActivity, status: string, extra: Record<string, unknown>) =>
      event(base, "tool", {
        phase: "result",
        name: "sessions_send",
        toolCallId: "s1",
        isError: status === "error",
        ...extra,
        result: {
          content: [{ type: "text", text: status }],
          details: { status, sessionKey: PEER },
        },
      });
    activity = sendResult(activity, "error", { replaceable: true });
    const before = select(activity);
    expect(before.botMessages[0]!.state).toBe("failed");
    activity = sendResult(activity, "ok", { replace: true });
    expect(select(activity, { previous: before }).botMessages[0]!.state).toBe("sent");
  });

  it("is the same after a resync that takes the transcript's canonical copy, and on a fresh mount", () => {
    let activity = event(started(), "tool", {
      phase: "start",
      name: "sessions_send",
      toolCallId: "s1",
      args: { sessionKey: PEER, message: "hi" },
    });
    activity = event(activity, "tool", {
      phase: "result",
      name: "sessions_send",
      toolCallId: "s1",
      isError: true,
      replaceable: true,
      result: {
        content: [{ type: "text", text: "error" }],
        details: { status: "error", sessionKey: PEER },
      },
    });
    activity = event(activity, "lifecycle", { phase: "end" });
    const before = select(activity);
    expect(before.botMessages[0]!.state).toBe("failed");
    const rows = [
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "s1",
            name: "sessions_send",
            arguments: { sessionKey: PEER, message: "hi" },
          },
        ],
        __openclaw: { id: "a1", seq: 1, runId: "run-s" },
      },
      {
        role: "toolResult",
        toolCallId: "s1",
        isError: false,
        content: [{ type: "text", text: "ok" }],
        details: { status: "ok", sessionKey: PEER },
        __openclaw: { id: "t1", seq: 2, runId: "run-s" },
      },
    ];
    const scratch = new RawTable();
    const history = runsFromHistory(rows, null, { ...ctx(), raw: scratch });
    const merge = mergeHistoryRuns(activity.runs, history, ctx());
    for (const stepId of merge.fromHistory) raw.set(KEY, stepId, scratch.get(KEY, stepId)!);
    const resynced = { ...activity, runs: merge.runs };
    expect(select(resynced, { previous: before }).botMessages[0]!.state).toBe("sent");
    const freshRaw = (step: Step) => step.raw ?? scratch.get(KEY, step.id);
    expect(selectMessageCards({ runs: history }, { rawOf: freshRaw }).botMessages[0]!.state).toBe(
      "sent",
    );
  });
});

describe("a request time is not a sent time (D5)", () => {
  it("a start-only Messaged card says when it was requested and claims no sent time", () => {
    const activity = event(
      started(),
      "tool",
      {
        phase: "start",
        name: "sessions_send",
        toolCallId: "s1",
        args: { sessionKey: PEER, message: "hi" },
      },
      1_001,
    );
    expect(select(activity).botMessages[0]).toMatchObject({
      state: "started",
      requestedAt: 1_001,
      sentAt: null,
      resultAt: null,
      recipientRunId: null,
    });
  });
});

describe("an uncertain recipient outcome stays uncertain (D6)", () => {
  function acceptedSend(): TaskActivity {
    const activity = event(started(), "tool", {
      phase: "start",
      name: "sessions_send",
      toolCallId: "s1",
      args: { sessionKey: PEER, message: "hi" },
    });
    return event(activity, "tool", {
      phase: "result",
      name: "sessions_send",
      toolCallId: "s1",
      isError: false,
      result: {
        content: [{ type: "text", text: "{}" }],
        details: { status: "accepted", runId: "run-r", sessionKey: PEER },
      },
    });
  }

  it("a recipient run history could not settle is not completed-without-reply", () => {
    // History holds only a tool-use row for the recipient's run, and it is not in flight.
    const recipient = runsFromHistory(
      [
        {
          role: "assistant",
          content: [{ type: "toolCall", id: "x", name: "ls", arguments: {} }],
          stopReason: "toolUse",
          __openclaw: { id: "a1", seq: 1, runId: "run-r" },
        },
      ],
      null,
      ctx(),
    )[0]!;
    expect(recipient).toMatchObject({ state: "completed", outcomeKnown: false });
    const linked = { "run-r": linkedRunOf(recipient, PEER) };
    expect(linked["run-r"]!.outcomeKnown).toBe(false);
    const card = select(acceptedSend(), { linkedRuns: linked }).botMessages[0]!;
    expect(card.state).toBe("recipient-outcome-unknown");
  });

  it("with a previous Working card, it moves on to the uncertain outcome, never back", () => {
    const linked = (state: LinkedRun["state"], outcomeKnown: boolean) => ({
      "run-r": {
        id: "run-r",
        sessionKey: PEER,
        state,
        outcomeKnown,
        hasAnswer: false,
        startedAt: 1,
        endedAt: null,
      },
    });
    const working = select(acceptedSend(), { linkedRuns: linked("running", true) });
    expect(working.botMessages[0]!.state).toBe("working");
    const after = select(acceptedSend(), {
      previous: working,
      linkedRuns: linked("completed", false),
    });
    expect(after.botMessages[0]!.state).toBe("recipient-outcome-unknown");
    // A stopped recipient whose end was only inferred is not recipient-stopped.
    const stopped = select(acceptedSend(), { linkedRuns: linked("stopped", false) });
    expect(stopped.botMessages[0]!.state).toBe("recipient-outcome-unknown");
  });
});

describe("Stop does not hide a returned Messaged-card error (C6)", () => {
  const sendStart = (activity: TaskActivity) =>
    event(activity, "tool", {
      phase: "start",
      name: "sessions_send",
      toolCallId: "s1",
      args: { sessionKey: PEER, message: "hi" },
    });
  const sendError = (activity: TaskActivity, details: Record<string, unknown> = {}) =>
    event(activity, "tool", {
      phase: "result",
      name: "sessions_send",
      toolCallId: "s1",
      isError: true,
      result: { content: [{ type: "text", text: "thread not found" }], details },
    });
  const stopNow = (activity: TaskActivity, at: number) =>
    event(stopAsked(activity, "run-s", at), "lifecycle", { phase: "end", aborted: true });

  it("an error returned during Stop stays failed with its text", () => {
    let activity = stopAsked(sendStart(started()), "run-s", 1_500);
    activity = sendError(activity);
    activity = event(activity, "lifecycle", { phase: "end", aborted: true });
    expect(select(activity).botMessages[0]).toMatchObject({
      state: "failed",
      error: "thread not found",
      deliveryUncertain: true,
    });
  });

  it("an error returned before Stop stays failed", () => {
    const activity = stopNow(sendError(sendStart(started())), 2_000);
    expect(select(activity).botMessages[0]).toMatchObject({
      state: "failed",
      error: "thread not found",
    });
  });

  it("an error returned after Stop was asked but before it took stays failed", () => {
    let activity = stopAsked(sendStart(started()), "run-s", 1_500);
    activity = sendError(activity);
    expect(activity.runs[0]!.state).toBe("stopping");
    expect(select(activity).botMessages[0]).toMatchObject({
      state: "failed",
      error: "thread not found",
    });
  });

  it("only a result that says it was aborted leaves delivery unknown, still with its error", () => {
    let activity = stopAsked(sendStart(started()), "run-s", 1_500);
    activity = sendError(activity, { aborted: true });
    activity = event(activity, "lifecycle", { phase: "end", aborted: true });
    expect(select(activity).botMessages[0]).toMatchObject({
      state: "unknown",
      error: "thread not found",
      deliveryUncertain: true,
    });
  });

  it("an unreturned call closed by Stop is unknown with no error invented", () => {
    const activity = stopNow(sendStart(started()), 1_500);
    expect(select(activity).botMessages[0]).toMatchObject({ state: "unknown", error: null });
  });

  it("an established send (sentBeforeError) is still sent, not unknown", () => {
    let activity = stopAsked(sendStart(started()), "run-s", 1_500);
    activity = event(activity, "tool", {
      phase: "result",
      name: "sessions_send",
      toolCallId: "s1",
      isError: true,
      result: {
        content: [{ type: "text", text: "timed out" }],
        details: { status: "timeout", sentBeforeError: true, sessionKey: PEER },
      },
    });
    activity = event(activity, "lifecycle", { phase: "end", aborted: true });
    expect(select(activity).botMessages[0]!.state).toBe("sent");
  });
});
