// Three tool calls in a row that time out: the machine may not be responding, so this
// client stops the run and says why (F-101).

import { describe, expect, it } from "vitest";
import { newRun, type Step, timeoutsInARow } from "../src/runs.ts";

// An exec that ran out of its own time, as OpenClaw 2026.10.6 reports it.
const TIMED_OUT = {
  status: "failed",
  failureKind: "overall-timeout",
  exitReason: "overall-timeout",
  timedOut: true,
};
const FINISHED = { status: "completed", exitCode: 0, exitReason: "exit", timedOut: false };

describe("tool calls that keep timing out (F-101)", () => {
  it("F-101: a call still waiting for its approval neither counts nor breaks the count", () => {
    const tool = (id: string, status: Step["status"], at: number, details?: object) =>
      ({
        id: `tool:${id}`,
        kind: "tool",
        status,
        startedAt: at,
        endedAt: status === "waiting" ? null : at + 5,
        details: details ?? null,
      }) as unknown as Step;
    const run = newRun("run-x", { state: "running", origin: "gateway" }, 0);
    // c4 asked for approval after c2 timed out, and waits while c3 times out too.
    run.steps = [
      tool("c1", "failed", 0, TIMED_OUT),
      tool("c2", "failed", 10, TIMED_OUT),
      tool("c4", "waiting", 17),
      tool("c3", "failed", 15, TIMED_OUT),
    ];
    expect(timeoutsInARow(run)).toBe(3);
    // A call that finished in time still breaks it.
    run.steps = [...run.steps.slice(0, 2), tool("c4", "done", 12, FINISHED), run.steps[3]!];
    expect(timeoutsInARow(run)).toBe(1);
  });
});
