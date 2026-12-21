// What a viewer can make the host keep, at each bound and one past it. Every
// path into retained work counts: failed and cancelled messages and their
// files, operations waiting for access from viewers that went away, tasks being
// created, steps in one run and activity across tasks. Nothing accepted is
// dropped to make room; what is dropped from view is counted.

import { describe, expect, it } from "vitest";
import {
  applyAgentEvent,
  emptyActivity,
  MAX_STEPS_PER_RUN,
  RawTable,
  retainActivity,
  type EngineContext,
  type TaskActivity,
} from "../src/runs.ts";
import { agentEvent, KEY } from "./client-harness.ts";

describe("steps and activity a task keeps (A6)", () => {
  let raw: RawTable;
  const ctx = (): EngineContext => ({ sessionKey: KEY, now: 5_000, raw });

  function runWithTools(count: number, text = "ok"): TaskActivity {
    raw = new RawTable();
    let activity = emptyActivity;
    let seq = 0;
    const event = (stream: string, data: Record<string, unknown>) =>
      (activity = applyAgentEvent(
        activity,
        agentEvent("run-1", (seq += 1), stream, data),
        ctx(),
      ).activity);
    event("lifecycle", { phase: "start" });
    for (let i = 1; i <= count; i += 1) {
      event("tool", { phase: "start", name: "ls", toolCallId: `c${i}`, args: {} });
      event("tool", {
        phase: "result",
        name: "ls",
        toolCallId: `c${i}`,
        isError: false,
        result: { content: [{ type: "text", text }], details: {} },
      });
    }
    event("lifecycle", { phase: "end" });
    return activity;
  }

  it(`keeps MAX_STEPS_PER_RUN (${MAX_STEPS_PER_RUN}) steps per run and counts what it drops`, () => {
    const atBound = retainActivity(runWithTools(MAX_STEPS_PER_RUN));
    expect(atBound.runs[0]!.steps).toHaveLength(MAX_STEPS_PER_RUN);
    expect(atBound.runs[0]!.omittedSteps).toBe(0);
    const past = retainActivity(runWithTools(MAX_STEPS_PER_RUN + 1));
    expect(past.runs[0]!.steps).toHaveLength(MAX_STEPS_PER_RUN);
    expect(past.runs[0]!.omittedSteps).toBe(1);
    expect(past.runs[0]!.steps[0]!.id).toBe("tool:c2");
    expect(retainActivity(past)).toBe(past);
  });
});
