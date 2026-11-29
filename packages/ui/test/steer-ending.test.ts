// Where a run's ending and line are drawn against the messages sent into it (#1244, F-616): after
// every steer that joined it, live and from history, never above one. Every name is invented.

import {
  emptyActivity,
  mapHistory,
  newRun,
  unansweredMessage,
  type OutgoingMessage,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { endingPlace, steersOutside } from "../src/live.ts";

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
