// The reply's own row in history while its run is still drawn (#872, #738): known by where it
// stands after a call this connection saw start, or after the run's own start, never by its
// words. Every name and text is invented.

import { describe, expect, it } from "vitest";
import { mapHistory } from "../src/mapping.ts";
import {
  applyAgentEvent,
  emptyActivity,
  markEndsUnread,
  RawTable,
  replyRow,
  runsFromHistory,
  type Run,
} from "../src/runs.ts";
import { KEY } from "./client-harness.ts";

describe("replyRow: the row is the reply's only where nothing else can stand", () => {
  const RUN = "run-1";
  const KEY_ = "agent:otto:logs";
  /** The engine's run after these `agent` events. */
  const runOf = (events: Array<[string, Record<string, unknown>]>): Run => {
    const raw = new RawTable();
    let activity = emptyActivity;
    events.forEach(([stream, data], i) => {
      const payload = { runId: RUN, seq: i + 1, stream, ts: 1_000 + i, sessionKey: KEY_, data };
      activity = applyAgentEvent(activity, payload, { sessionKey: KEY_, now: 5_000, raw }).activity;
    });
    return activity.runs[0]!;
  };
  const start: [string, Record<string, unknown>] = ["lifecycle", { phase: "start" }];
  const tool = (id: string): Array<[string, Record<string, unknown>]> => [
    ["tool", { toolCallId: id, name: "ls", phase: "start", args: { path: "." } }],
    ["tool", { toolCallId: id, name: "ls", phase: "result", result: { content: [] } }],
  ];
  const said = (itemId: string, text: string): [string, Record<string, unknown>] => [
    "assistant",
    { text, delta: text, itemId },
  ];
  const user = { role: "user", content: "List the logs.", __openclaw: { id: "u1", seq: 1 } };
  const row = (id: string, seq: number, content: unknown[], runId: string | null = RUN) => ({
    role: "assistant",
    content,
    __openclaw: { id, seq, ...(runId ? { runId } : {}) },
  });
  const text = (value: string) => ({ type: "text", text: value });
  const call = (id: string) => ({ type: "toolCall", id, name: "ls", arguments: { path: "." } });

  it("the first text after the call's block, in the call's row or the next of its run", () => {
    const run = runOf([start, ...tool("c1"), said("s:1", "Clean.")]);
    const items = mapHistory([user, row("a1", 2, [call("c1")]), row("a2", 4, [text("Clean.")])]);
    expect(replyRow(run, items)).toEqual({ itemId: items[1]!.id, block: 1 });
  });

  it("another call's block before any text: none", () => {
    // The two calls of one message started in the other order from the one their row holds.
    const run = runOf([start, ...tool("c1"), said("s:1", "Clean.")]);
    const items = mapHistory([
      user,
      row("a1", 2, [call("c1"), call("c2")]),
      row("a2", 4, [text("Clean.")]),
    ]);
    expect(replyRow(run, items)).toBeNull();
  });

  it("a person's message between the call and the text (a steer): none", () => {
    const run = runOf([start, ...tool("c1"), said("s:1", "Clean.")]);
    const steer = { role: "user", content: "And the cache?", __openclaw: { id: "u2", seq: 3 } };
    const items = mapHistory([
      user,
      row("a1", 2, [call("c1")]),
      steer,
      row("a2", 4, [text("Clean.")]),
    ]);
    expect(replyRow(run, items)).toBeNull();
  });

  it("from the run's start, only after the person's row the run is keyed to", () => {
    const run = runOf([start, said("s:0", "Clean.")]);
    const items = mapHistory([user, row("a1", 2, [text("Clean.")])]);
    expect(replyRow({ ...run, anchorItemId: items[0]!.id, anchorKeyed: true }, items)).toEqual({
      itemId: items[1]!.id,
      block: 0,
    });
    // Drawn under that row only for want of a better place: not the row it came from.
    expect(replyRow({ ...run, anchorItemId: items[0]!.id }, items)).toBeNull();
  });

  it("a row that names no run after the person's row: none", () => {
    const run = runOf([start, said("s:0", "Clean.")]);
    const items = mapHistory([user, row("a1", 2, [text("A note the gateway added.")], null)]);
    expect(items[1]!.runless).toBe(true);
    expect(replyRow({ ...run, anchorItemId: items[0]!.id, anchorKeyed: true }, items)).toBeNull();
  });

  it("a call's second start frame does not count its items again", () => {
    // Both a `tool` start and an `item` start come for one call, in either order.
    const itemStart: [string, Record<string, unknown>] = [
      "item",
      { itemId: "tool:c1", toolCallId: "c1", name: "ls", kind: "tool", phase: "start" },
    ];
    const run = runOf([
      start,
      ...tool("c1"),
      said("s:1", "Reading."),
      itemStart,
      said("s:2", "Clean."),
    ]);
    expect(run.followed).toEqual({ call: "c1", items: 2 });
    expect(run.textAfter).toBeUndefined();
  });

  it("a run rebuilt from history's in-flight events is not followed: this connection did not see them come", () => {
    const events = [start, ...tool("c1"), said("s:1", "Clean.")].map(([stream, data], i) => ({
      runId: RUN,
      seq: i + 1,
      stream,
      ts: 1_000 + i,
      sessionKey: KEY_,
      data,
    }));
    const [run] = runsFromHistory(
      [user],
      { runId: RUN, startedAt: 1_000, events },
      {
        sessionKey: KEY_,
        now: 5_000,
        raw: new RawTable(),
      },
    );
    expect(run!.text).toBe("Clean.");
    expect(run!.followed).toBeUndefined();
    expect(run!.textAfter).toBeUndefined();
  });

  it("an item that was not the first since the call: none", () => {
    const run = runOf([start, ...tool("c1"), said("s:1", "Reading."), said("s:2", "Clean.")]);
    expect(run.textAfter).toBeUndefined();
    const items = mapHistory([user, row("a1", 2, [call("c1")]), row("a2", 4, [text("Reading.")])]);
    expect(replyRow(run, items)).toBeNull();
  });
});

// F-551's run (`#think #tool-fail`): reasoning, a failed read, then the answer in a message of its
// own, with each version's frames in the order a client watching the task received them on a
// development gateway, and the rows of the history read that held the answer while the run was
// still drawn. Ids and the workspace path are made up; the frames' other fields are as sent.
describe("F-551's run on each version: the answer's row is known while the run goes on", () => {
  const RUN = "run-551";
  const KEY_ = "agent:pip:old-notes";
  const ANSWER = "That file does not exist, so the step failed. I will carry on without it.";
  const BESIDE = "I thought it over first. This is the answer that follows the reasoning.";
  const play = (frames: Array<[number, string, Record<string, unknown>]>): Run => {
    const raw = new RawTable();
    let activity = emptyActivity;
    for (const [seq, stream, data] of frames) {
      const payload = { runId: RUN, seq, stream, ts: 1_000 + seq, sessionKey: KEY_, data };
      activity = applyAgentEvent(activity, payload, { sessionKey: KEY_, now: 5_000, raw }).activity;
    }
    return activity.runs[0]!;
  };
  const user = {
    role: "user",
    content: "Look for my old notes. #think #tool-fail",
    idempotencyKey: `${RUN}:user`,
    __openclaw: { id: "u-1", seq: 1, idempotencyKey: `${RUN}:user` },
  };
  const failed = {
    role: "toolResult",
    toolCallId: "call_read_1",
    toolName: "read",
    content: [{ type: "text", text: '{"status":"error","tool":"read","error":"File not found."}' }],
    isError: true,
    __openclaw: { id: "r-3", seq: 3, runId: RUN },
  };
  const answerRow = {
    role: "assistant",
    content: [{ type: "text", text: ANSWER }],
    api: "openai-completions",
    provider: "scripted",
    model: "dev-1",
    __openclaw: { id: "a-4", seq: 4, runId: RUN },
  };

  it("on 2026.11.10: one row holds the reasoning, the text beside the call and the call", () => {
    const stream = "5f0c2d8e-0000-4000-8000-00000000a11c";
    const run = play([
      [3, "lifecycle", { phase: "start", startedAt: 1_003 }],
      [5, "lifecycle", { phase: "model", provider: "scripted", model: "dev-1" }],
      [6, "thinking", { text: "The user wants", delta: "The user wants", itemId: "think-1" }],
      [
        10,
        "assistant",
        { text: "I thought it over", delta: "I thought it over", itemId: `${stream}:1` },
      ],
      [13, "assistant", { delta: BESIDE.slice("I thought it over".length), itemId: `${stream}:1` }],
      [
        18,
        "thinking",
        { phase: "persisted", itemId: "think-1", messageId: "a-2", messageRunId: RUN },
      ],
      [
        19,
        "item",
        {
          itemId: "tool:call_read_1",
          toolCallId: "call_read_1",
          name: "read",
          kind: "tool",
          phase: "start",
          title: "Read",
          status: "running",
        },
      ],
      [
        22,
        "item",
        {
          itemId: "tool:call_read_1",
          toolCallId: "call_read_1",
          name: "read",
          kind: "tool",
          phase: "end",
          title: "Read",
          status: "failed",
        },
      ],
      [23, "lifecycle", { phase: "model", provider: "scripted", model: "dev-1" }],
      [
        24,
        "assistant",
        { text: "That file does not", delta: "That file does not", itemId: `${stream}:2` },
      ],
      [
        27,
        "assistant",
        { delta: ANSWER.slice("That file does not".length), itemId: `${stream}:2` },
      ],
      [29, "lifecycle", { phase: "finishing", stopReason: "stop", aborted: false }],
    ]);
    expect(run.text).toBe(ANSWER);
    expect(run.textAfter).toEqual({ call: "call_read_1" });
    const items = mapHistory([
      user,
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "The user wants to see reasoning first." },
          { type: "text", text: BESIDE },
          { type: "thinking", thinking: "I will read my old notes. They may not exist." },
          {
            type: "toolCall",
            id: "call_read_1",
            name: "read",
            arguments: { path: "missing/old-notes.md" },
          },
        ],
        api: "openai-completions",
        provider: "scripted",
        model: "dev-1",
        __openclaw: { id: "a-2", seq: 2, runId: RUN },
      },
      failed,
      answerRow,
    ]);
    expect(replyRow(run, items)).toEqual({ itemId: items[1]!.id, block: 4 });
  });
});

describe("#912: an ended run's reply is drawn from the run until a read asked after its end lands", () => {
  it("the gateway's end of a run history only inferred to have ended starts the wait", () => {
    const ctx = { sessionKey: KEY, now: 5_000, raw: new RawTable() };
    const event = (seq: number, stream: string, data: Record<string, unknown>) => ({
      runId: "run-9",
      seq,
      stream,
      ts: 1_000 + seq,
      sessionKey: KEY,
      data,
    });
    let activity = emptyActivity;
    for (const payload of [
      event(1, "lifecycle", { phase: "start" }),
      event(2, "assistant", { text: "Half an", delta: "Half an", itemId: "s:0" }),
    ])
      activity = applyAgentEvent(activity, payload, ctx).activity;
    const inferred = {
      ...activity,
      runs: [
        { ...activity.runs[0]!, state: "completed" as const, endedAt: 1_003, outcomeKnown: false },
      ],
    };
    const ended = applyAgentEvent(inferred, event(3, "lifecycle", { phase: "end" }), ctx).activity;
    expect(ended.runs[0]!.outcomeKnown).toBe(true);
    const marked = markEndsUnread(inferred, ended);
    expect(marked.runs[0]!.endUnread).toBe(true);
    // Once that end is known, the gateway's end again is not a new one.
    const { endUnread: _read, ...known } = marked.runs[0]!;
    const read = { ...marked, runs: [known] };
    const again = applyAgentEvent(read, event(4, "lifecycle", { phase: "end" }), ctx).activity;
    expect(markEndsUnread(read, again).runs[0]!.endUnread).toBeUndefined();
  });
});
