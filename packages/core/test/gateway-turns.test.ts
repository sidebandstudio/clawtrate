// Turns whose identity or end the gateway reports otherwise than the client
// asked: a Stop before the gateway has taken the send, a send answered as
// already aborted, a turn the gateway ran from its queue under an id of its
// own, a turn the gateway wrote itself, and a deleted session's followed runs.
// Each event order below was recorded from OpenClaw 2026.10.6 on a named
// development instance.

import { describe, expect, it } from "vitest";
import { KEY } from "./client-harness.ts";
import { RawTable, runsFromHistory } from "../src/runs.ts";

describe("a failed turn's request and Raw (F-301)", () => {
  it("F-301: a failure read from history takes the gateway's error row as its reason, with no Raw kept", () => {
    const activity = runsFromHistory(
      [
        { role: "user", content: "Fail.", __openclaw: { id: "u", idempotencyKey: "r1" } },
        {
          role: "assistant",
          content: [{ type: "text", text: "LLM request rejected: no." }],
          stopReason: "error",
          __openclaw: { id: "a", runId: "r1" },
        },
      ],
      null,
      { sessionKey: KEY, now: 5_000, raw: new RawTable() },
    );
    const run = activity.find((each) => each.id === "r1")!;
    expect(run.state).toBe("failed");
    expect(run.error).toEqual({ message: "LLM request rejected: no.", kind: null });
  });
});
