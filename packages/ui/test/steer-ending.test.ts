// Where a run's ending and line are drawn against the messages sent into it (#1244, F-616): after
// every steer that joined it, live and from history, never above one. Every name is invented.

import {
  emptyActivity,
  endingPlace,
  mapHistory,
  newRun,
  unansweredMessage,
  type OutgoingMessage,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { historyEnding } from "../src/Conversation.tsx";
import { steersOutside } from "../src/live.ts";

const NOW = 1_800_000_000_000;

const rows = (steerRow: boolean) => [
  {
    role: "user",
    content: "Back up the photos.",
    __openclaw: { id: "u1", idempotencyKey: "run-1" },
  },
  {
    role: "assistant",
    content: [{ type: "toolCall", id: "call-1", name: "read", arguments: {} }],
    stopReason: "toolUse",
    __openclaw: { id: "a1", runId: "run-1" },
  },
  ...(steerRow
    ? [
        {
          role: "user",
          content: "Only this year's.",
          __openclaw: { id: "u2", idempotencyKey: "steer-1" },
        },
      ]
    : []),
  { role: "user", content: "And the videos?", __openclaw: { id: "u3", idempotencyKey: "run-2" } },
];

function transcript(run: Run, steerRow: boolean, outbox: OutgoingMessage[] = []): Transcript {
  return {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: "agent:otto:photos",
    status: "ready",
    items: mapHistory(rows(steerRow)),
    error: null,
    hasMore: false,
    live: null,
    loadedAt: NOW,
    runs: [run],
    outbox,
    steerAliases: { "steer-1": "run-1" },
  };
}

const finished = (state: "completed" | "failed" | "stopped", steers?: string[]): Run =>
  newRun(
    "run-1",
    {
      state,
      origin: "local",
      bound: true,
      anchorItemId: "u1:0",
      anchorKeyed: true,
      endedAt: NOW,
      endReadWhole: true,
      ...(steers ? { steers } : {}),
    },
    NOW - 9_000,
  );

const steer: OutgoingMessage = {
  id: "steer-1",
  text: "Only this year's.",
  mode: "steer",
  status: "sent",
  runId: "run-1",
  messageSeq: null,
  leftAt: NOW - 5_000,
  createdAt: NOW - 5_000,
  error: null,
  attachments: [],
  steer: "joined",
};

describe("F-616: a run's ending comes after every message sent into it (#1244)", () => {
  it("from history: after the steer the gateway took in, before the next message of the person's", () => {
    for (const state of ["completed", "failed", "stopped"] as const) {
      const t = transcript(finished(state, ["steer-1"]), true);
      expect(endingPlace(t.runs[0]!, t), state).toBe("u3:3");
    }
  });

  it("with no word that the steer joined, history places the ending as it can: above it", () => {
    // No record, no alias: the steer was let go with its task, and history marks nothing.
    const t = { ...transcript(finished("failed"), true), steerAliases: {} };
    expect(endingPlace(t.runs[0]!, t)).toBe("u2:2");
  });

  it("live: a steer still in the outbox keeps the run's ending under its bubble, in the foot", () => {
    const t = transcript(finished("failed", ["steer-1"]), false, [steer]);
    expect(steersOutside(t.runs[0]!, t).map((message) => message.id)).toEqual(["steer-1"]);
    // Refused, or not yet accepted: drawn on its own, as before.
    for (const status of ["failed", "sending"] as const) {
      const other = transcript(finished("failed", ["steer-1"]), false, [{ ...steer, status }]);
      expect(steersOutside(other.runs[0]!, other), status).toEqual([]);
    }
  });

  it("the line under the steer, never under the run's first message, and never with a steer pending", () => {
    const t = transcript(finished("completed", ["steer-1"]), true);
    expect(unansweredMessage(t.runs[0]!, t)).toBe("u2:2");
    const pending = transcript(finished("completed", ["steer-1"]), false, [steer]);
    expect(unansweredMessage(pending.runs[0]!, pending)).toBeNull();
  });
});

/** The steer before the gateway said where it went. */
const { steer: _joined, ...unjoined } = steer;

describe("F-616: where the ending goes, and what it speaks for (#1244, review)", () => {
  it("a failed run whose steer is still a bubble: its ending in the foot, and its error row not drawn twice", () => {
    const run = finished("failed", ["steer-1"]);
    const failed: Run = {
      ...run,
      ranInHistory: true,
      error: { message: "The model gave up.", kind: null },
    };
    const t: Transcript = {
      ...transcript(failed, false, [steer]),
      items: mapHistory([
        rows(false)[0]!,
        {
          role: "assistant",
          content: [{ type: "text", text: "The model gave up." }],
          stopReason: "error",
          __openclaw: { id: "e1", runId: "run-1" },
        },
      ]),
    };
    const ending = historyEnding(failed, t);
    expect(ending.foot.map((message) => message.id)).toEqual(["steer-1"]);
    expect(ending.cut).toEqual({ kind: "echo", itemId: "e1:1" });
  });

  it("a steer that became a run of its own is not drawn above the earlier run's ending", () => {
    const own = newRun("steer-1", { state: "running", origin: "gateway", bound: true }, NOW);
    // Its id names a run of its own, whatever alias a history read left beside it.
    const t: Transcript = transcript(finished("failed"), false, [unjoined]);
    t.runs = [...t.runs, own];
    expect(steersOutside(t.runs[0]!, t)).toEqual([]);
    // Still the run's while it is its alias: the frame left and the gateway hasn't said yet.
    const pending = transcript(finished("failed"), false, [unjoined]);
    expect(steersOutside(pending.runs[0]!, pending).map((message) => message.id)).toEqual([
      "steer-1",
    ]);
  });

  it("a message keyed to a run of its own, between two rows of the earlier run: the earlier ending stays above it", () => {
    const items = mapHistory([
      { role: "user", content: "One.", __openclaw: { id: "u1", idempotencyKey: "run-1" } },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "c1", name: "read", arguments: {} }],
        stopReason: "toolUse",
        __openclaw: { id: "a1", runId: "run-1" },
      },
      { role: "user", content: "Two.", __openclaw: { id: "u2", idempotencyKey: "run-2" } },
      {
        role: "assistant",
        content: [{ type: "text", text: "One's answer." }],
        stopReason: "stop",
        __openclaw: { id: "a2", runId: "run-1" },
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "Two's answer." }],
        stopReason: "stop",
        __openclaw: { id: "a3", runId: "run-2" },
      },
    ]);
    const one = finished("completed");
    const two = newRun(
      "run-2",
      {
        state: "completed",
        origin: "history",
        bound: true,
        anchorItemId: "u2:2",
        anchorKeyed: true,
      },
      NOW,
    );
    const t: Transcript = { ...transcript(one, false), items, runs: [one, two], steerAliases: {} };
    expect(endingPlace(one, t)).toBe("u2:2");
  });
});
