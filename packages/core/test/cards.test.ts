// Messaged cards and MCP call cards as a view of steps (grok-bot-flows §6.1,
// §6.2). Steps are built by the engine from tool events shaped as in the
// capability map. Test names carry the parity rows they support.

import { stopAsked } from "./client-harness.ts";
import { beforeEach, describe, expect, it } from "vitest";
import {
  advanceBotMessageState,
  selectMessageCards,
  type CardInput,
  type CardOptions,
  type LinkedRun,
} from "../src/cards.ts";
import {
  applyAgentEvent,
  emptyActivity,
  RawTable,
  runsFromHistory,
  type EngineContext,
  type Step,
  type TaskActivity,
} from "../src/runs.ts";

const KEY = "agent:pixel:main";
let raw: RawTable;
const ctx = (): EngineContext => ({ sessionKey: KEY, now: 5_000, raw });
beforeEach(() => {
  raw = new RawTable();
});

let seq = 0;
function tool(
  activity: TaskActivity,
  data: Record<string, unknown>,
  runId = "run-s",
): TaskActivity {
  seq += 1;
  return applyAgentEvent(
    activity,
    { runId, seq, stream: "tool", ts: 1_000 + seq, sessionKey: KEY, data },
    ctx(),
  ).activity;
}
function lifecycle(
  activity: TaskActivity,
  data: Record<string, unknown>,
  runId = "run-s",
): TaskActivity {
  seq += 1;
  return applyAgentEvent(
    activity,
    { runId, seq, stream: "lifecycle", ts: 1_000 + seq, sessionKey: KEY, data },
    ctx(),
  ).activity;
}

const sendArgs = {
  sessionKey: "agent:atlas:main",
  message: "Please list three colours.",
  timeoutSeconds: 60,
};

function startSend(
  id = "c1",
  args: Record<string, unknown> = sendArgs,
  base: TaskActivity = emptyActivity,
) {
  return tool(base, { phase: "start", name: "sessions_send", toolCallId: id, args });
}

function sendResult(
  activity: TaskActivity,
  details: Record<string, unknown>,
  id = "c1",
  isError = false,
) {
  return tool(activity, {
    phase: "result",
    name: "sessions_send",
    toolCallId: id,
    isError,
    result: { content: [{ type: "text", text: JSON.stringify(details) }], details },
  });
}

const OPTIONS: CardOptions = {};
const select = (activity: TaskActivity, extra: Partial<CardInput> = {}, options = OPTIONS) =>
  selectMessageCards({ runs: activity.runs, approvals: activity.approvals, ...extra }, options);
const linked = (
  state: LinkedRun["state"],
  hasAnswer = state === "completed",
): Record<string, LinkedRun> => ({
  "run-r": {
    id: "run-r",
    sessionKey: "agent:atlas:main",
    state,
    outcomeKnown: true,
    hasAnswer,
    startedAt: 1,
    endedAt: null,
  },
});

describe("Messaged cards (F-119, F-122, F-123, F-309)", () => {
  it("a started call is Started, delivery not established, with the recipient from the arguments", () => {
    const [card] = select(startSend()).botMessages;
    expect(card).toMatchObject({
      id: "run-s:tool:c1",
      state: "started",
      text: "Please list three colours.",
      recipient: {
        sessionKey: "agent:atlas:main",
        agentId: "atlas",
        label: null,
        source: "arguments",
      },
      reply: null,
      recipientRunId: null,
    });
  });

  it("takes the recipient from agentId or label when no session key is given, and guesses nothing else", () => {
    expect(
      select(startSend("c1", { agentId: "atlas", message: "hi" })).botMessages[0]!.recipient,
    ).toEqual({
      sessionKey: null,
      agentId: "atlas",
      label: null,
      source: "arguments",
    });
    expect(
      select(startSend("c1", { label: "Research", message: "hi" })).botMessages[0]!.recipient,
    ).toMatchObject({
      label: "Research",
      agentId: null,
    });
    expect(select(startSend("c1", {})).botMessages[0]).toMatchObject({
      recipient: { sessionKey: null, agentId: null, label: null, source: null },
      text: null,
    });
  });

  it("Replied when the result carries the reply; the recipient comes from the result's session key", () => {
    const activity = sendResult(startSend("c1", { agentId: "atlas", message: "hi" }), {
      runId: "run-r",
      status: "ok",
      sessionKey: "agent:atlas:main",
      delivery: { status: "skipped" },
      reply: "Red, green, blue.",
    });
    expect(select(activity).botMessages[0]).toMatchObject({
      state: "replied",
      reply: { text: "Red, green, blue." },
      recipient: { sessionKey: "agent:atlas:main", agentId: "atlas", source: "result" },
      recipientRunId: "run-r",
    });
  });

  it("follows the recipient's run once the send is accepted (F-469, F-434)", () => {
    const activity = sendResult(startSend(), {
      runId: "run-r",
      status: "accepted",
      sessionKey: "agent:atlas:main",
      targetDisposition: "queued",
      delivery: { status: "pending" },
    });
    const states = (
      [
        "queued",
        "running",
        "stopping",
        "waiting",
        "completed",
        "failed",
        "stopped",
        "cancelled",
      ] as const
    ).map((state) => select(activity, { linkedRuns: linked(state) }).botMessages[0]!.state);
    expect(states).toEqual([
      "working",
      "working",
      "working",
      "recipient-waiting",
      "no-reply-yet",
      "failed",
      "recipient-stopped",
      "recipient-stopped",
    ]);
    // Without the recipient's events the card says only that it was sent.
    expect(select(activity).botMessages[0]!.state).toBe("sent");
  });

  it("a queued result with no run id is Sent and nothing more", () => {
    const activity = sendResult(startSend(), {
      status: "queued",
      sessionKey: "agent:atlas:main",
      notificationId: "n1",
      durability: "process",
      runStarted: false,
    });
    expect(select(activity, { linkedRuns: linked("running") }).botMessages[0]).toMatchObject({
      state: "sent",
      recipientRunId: null,
    });
  });

  it("No reply yet, Blocked by policy and Failed from the result's own status", () => {
    const noReply = sendResult(startSend(), {
      runId: "run-r",
      status: "no_reply",
      sessionKey: "agent:atlas:main",
    });
    expect(select(noReply).botMessages[0]!.state).toBe("no-reply-yet");
    const forbidden = sendResult(startSend(), {
      runId: "run-r",
      status: "forbidden",
      error: "not allowed",
    });
    expect(select(forbidden).botMessages[0]).toMatchObject({
      state: "blocked-by-policy",
      error: "not allowed",
    });
    const error = sendResult(startSend(), {
      runId: "run-r",
      status: "error",
      error: "agent error",
      sentBeforeError: true,
    });
    expect(select(error).botMessages[0]).toMatchObject({ state: "failed", error: "agent error" });
    expect(select(error, { linkedRuns: linked("stopped") }).botMessages[0]!.state).toBe(
      "recipient-stopped",
    );
  });

  it("Unknown when the sender was stopped before a delivery result, or the call closed without one", () => {
    let stopped = startSend();
    stopped = stopAsked(stopped, "run-s", 2_000);
    stopped = tool(stopped, {
      phase: "result",
      name: "sessions_send",
      toolCallId: "c1",
      isError: true,
      result: { content: [{ type: "text", text: "Aborted" }], details: { aborted: true } },
    });
    stopped = lifecycle(stopped, { phase: "end", aborted: true });
    expect(select(stopped).botMessages[0]).toMatchObject({
      state: "unknown",
      error: "Aborted",
      deliveryUncertain: true,
    });

    // A toolCall in history is the model's request; with no result it proves nothing was sent.
    const history = runsFromHistory(
      [
        { role: "user", content: "ask Atlas", __openclaw: { id: "u1", seq: 1 } },
        {
          role: "assistant",
          content: [{ type: "toolCall", id: "c9", name: "sessions_send", arguments: sendArgs }],
          __openclaw: { id: "a1", seq: 2, runId: "run-h" },
        },
      ],
      null,
      ctx(),
    );
    expect(select({ ...emptyActivity, runs: history }).botMessages[0]!.state).toBe("unknown");
  });

  it("an exchange read back from history is Replied: history keeps the send's status and reply only in the result's text (F-119)", () => {
    // As chat.history returns it: the toolResult row keeps details.sessionKey alone.
    const sent = {
      runId: "1f3cfe7f-0000-4000-8000-000000000001",
      sessionKey: "agent:atlas:main",
      status: "ok",
      delivery: { status: "skipped" },
      reply: "Happy to help.",
    };
    const rows = (result: Record<string, unknown>) => [
      { role: "user", content: "ask Atlas", __openclaw: { id: "u1", seq: 1 } },
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "c9",
            name: "sessions_send",
            arguments: { agentId: "atlas", message: "Could you look?", timeoutSeconds: 30 },
          },
        ],
        __openclaw: { id: "a1", seq: 2, runId: "run-h" },
      },
      {
        role: "toolResult",
        toolCallId: "c9",
        toolName: "sessions_send",
        isError: false,
        ...result,
        __openclaw: { id: "t1", seq: 3, runId: "run-h" },
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "Atlas replied." }],
        __openclaw: { id: "a2", seq: 4, runId: "run-h" },
      },
    ];
    // What the engine keeps of each history row, as the client reads it for a card.
    const card = (result: Record<string, unknown>) =>
      select(
        { ...emptyActivity, runs: runsFromHistory(rows(result), null, ctx()) },
        {},
        { ...OPTIONS, rawOf: (step) => step.raw ?? raw.get(KEY, step.id) },
      ).botMessages[0]!;
    const text = (value: unknown) => [{ type: "text", text: JSON.stringify(value, null, 2) }];
    expect(
      card({ details: { sessionKey: "agent:atlas:main" }, content: text(sent) }),
    ).toMatchObject({
      state: "replied",
      reply: { text: "Happy to help." },
      recipient: { sessionKey: "agent:atlas:main", agentId: "atlas" },
    });
    // The result's own details win over its text.
    expect(
      card({ details: { sessionKey: "agent:atlas:main", status: "queued" }, content: text(sent) })
        .state,
    ).toBe("sent");
    // A text that is not exactly one JSON object with a status says nothing more.
    for (const content of [
      [{ type: "text", text: "Delivered." }],
      [...text(sent), { type: "text", text: "and more" }],
      text([sent]),
      text({ reply: "no status" }),
    ]) {
      expect(card({ details: { sessionKey: "agent:atlas:main" }, content }).state).toBe("unknown");
    }
  });

  it("moves only forward: a late send result never turns Working or Replied back (F-435)", () => {
    const accepted = sendResult(startSend(), {
      runId: "run-r",
      status: "accepted",
      sessionKey: "agent:atlas:main",
    });
    const working = select(accepted, { linkedRuns: linked("running") });
    expect(working.botMessages[0]!.state).toBe("working");
    // The recipient's events are gone (evicted); the card does not fall back to Sent.
    expect(select(accepted, {}, { ...OPTIONS, previous: working }).botMessages[0]!.state).toBe(
      "working",
    );
    // A completed recipient run that has since left linkedRuns keeps the outcome Finished reads (#732).
    const finished = select(accepted, { linkedRuns: linked("completed", true) });
    expect(select(accepted, {}, { ...OPTIONS, previous: finished }).botMessages[0]).toMatchObject({
      state: "no-reply-yet",
      recipientRunState: "completed",
      recipientRunHasAnswer: true,
    });
    const silent = select(accepted, { linkedRuns: linked("completed", false) });
    expect(select(accepted, {}, { ...OPTIONS, previous: silent }).botMessages[0]).toMatchObject({
      state: "no-reply-yet",
      recipientRunState: "completed",
      recipientRunHasAnswer: false,
    });
    expect(advanceBotMessageState("replied", "working")).toBe("replied");
    expect(advanceBotMessageState("no-reply-yet", "replied")).toBe("replied");
    expect(advanceBotMessageState("working", "recipient-waiting")).toBe("recipient-waiting");
    expect(advanceBotMessageState("recipient-waiting", "working")).toBe("working");
    expect(advanceBotMessageState("unknown", "sent")).toBe("sent");
    expect(advanceBotMessageState("started", "unknown")).toBe("unknown");
    expect(advanceBotMessageState("sent", "unknown")).toBe("sent");
  });

  it("one card per call; a replayed event updates it and never adds one", () => {
    let activity = sendResult(startSend(), { runId: "run-r", status: "ok", reply: "Yes." });
    activity = sendResult(activity, { runId: "run-r", status: "ok", reply: "Yes." });
    expect(select(activity).botMessages).toHaveLength(1);
  });
});

describe("Messaged T3 Code cards", () => {
  const t3 = (change: Partial<NonNullable<Step["t3"]>> = {}): NonNullable<Step["t3"]> => ({
    tool: "send",
    title: "Weekly check",
    project: "project-1",
    computer: "studio",
    sent: "Fix the failing login test",
    outcome: "unknown",
    ...change,
  });
  /** A call named as any tool might be, with what the engine's record says of it, if anything. */
  const called = (record?: Step["t3"], base = emptyActivity, id = "m1"): TaskActivity => {
    const activity = tool(base, {
      phase: "start",
      name: "anything",
      toolCallId: id,
      args: { message: "Other words" },
    });
    return {
      ...activity,
      runs: activity.runs.map((run) => ({
        ...run,
        steps: run.steps.map((step) =>
          step.toolCallId === id && record ? { ...step, t3: record } : step,
        ),
      })),
    };
  };
  const returned = (activity: TaskActivity, details: Record<string, unknown> = {}) =>
    tool(activity, {
      phase: "result",
      name: "anything",
      toolCallId: "m1",
      isError: false,
      result: { content: [{ type: "text", text: "ok" }], details },
    });

  it("#48: a call is a T3 Code card by the engine's record alone, with the record's words", () => {
    expect(select(called()).mcpCalls).toEqual([]);
    expect(
      select(returned(called(), { mcpServer: "t3code", mcpTool: "t3_thread_send" })).mcpCalls,
    ).toEqual([]);
    const { outcome: _, ...call } = t3();
    expect(select(called(t3())).mcpCalls).toMatchObject([
      { id: "run-s:tool:m1", toolCallId: "m1", runId: "run-s", state: "sending", call },
    ]);
  });

  it.each([
    ["sent", "sent"],
    ["queued", "queued"],
    ["answered", "answered"],
    ["refused", "not-sent"],
    ["failed", "not-sent"],
  ] as const)("#48: a call the engine records as %s reads %s, open or ended", (outcome, state) => {
    const activity = called(t3({ outcome }));
    expect(select(activity).mcpCalls[0]!.state).toBe(state);
    expect(select(returned(activity)).mcpCalls[0]!.state).toBe(state);
  });

  it.each(["working", "waiting", "finished", "failed", "stopped", "expired"] as const)(
    "#49: a send that got there reads what T3 Code last said of the thread: %s",
    (watch) => {
      const [card] = select(called(t3({ outcome: "queued", watch }))).mcpCalls;
      expect(card).toMatchObject({ state: watch });
      expect(card!.call).not.toHaveProperty("watch");
      expect(select(called(t3({ outcome: "failed", watch }))).mcpCalls[0]!.state).toBe("not-sent");
    },
  );

  it("#49: what a newer engine says that this app has no word for leaves the card as sent", () => {
    const watch = "resting" as "working";
    expect(select(called(t3({ outcome: "sent", watch }))).mcpCalls[0]!.state).toBe("sent");
  });

  it("#48: a send with no answer is under way only while its call and its run are; after that nobody knows", () => {
    const open = called(t3());
    expect(select(open).mcpCalls[0]!.state).toBe("sending");
    expect(select(returned(open)).mcpCalls[0]!.state).toBe("unknown");
    const stopped = lifecycle(stopAsked(open, "run-s", 2_000), { phase: "end", aborted: true });
    expect(select(stopped).mcpCalls[0]!.state).toBe("unknown");
    // What became of it, learned later, is what the card says.
    const known = {
      ...stopped,
      runs: stopped.runs.map((run) => ({
        ...run,
        steps: run.steps.map((step) => ({ ...step, t3: t3({ outcome: "sent" }) })),
      })),
    };
    expect(select(known, {}, { previous: select(stopped) }).mcpCalls[0]!.state).toBe("sent");
  });

  it("#48: two calls that send the same words are two cards", () => {
    const both = called(t3({ outcome: "sent" }), called(t3()), "m2");
    expect(select(both).mcpCalls.map(({ id, state }) => [id, state])).toEqual([
      ["run-s:tool:m1", "sending"],
      ["run-s:tool:m2", "sent"],
    ]);
  });

  it("#48: a call an agent names alike in two runs is a card of each run's own", () => {
    const { runs } = called(t3({ outcome: "sent" }));
    const both = { ...called(t3()), runs: [...runs, { ...runs[0]!, id: "run-later" }] };
    expect(select(both).mcpCalls.map(({ id, runId }) => [id, runId])).toEqual([
      ["run-s:tool:m1", "run-s"],
      ["run-later:tool:m1", "run-later"],
    ]);
  });
});
