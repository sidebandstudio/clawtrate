// Where a task's work runs and what it did there (`machine.ts`): three facts
// kept apart, each node's record read now, and the task's browser use from its
// steps (docs/design/work-pane.md, sections 16 and 19).

import { describe, expect, it } from "vitest";
import { browserUse } from "../src/machine.ts";
import { newRun, type Run, type Step } from "../src/runs.ts";
import type { ApprovalCard } from "../src/approvals.ts";
import type { Transcript } from "../src/types.ts";

function step(id: string, toolName: string, at: number, extra: Partial<Step> = {}): Step {
  return {
    id: `tool:${id}`,
    kind: "tool",
    title: toolName,
    toolName,
    toolCallId: id,
    status: "done",
    startedAt: at,
    endedAt: at + 1000,
    argsText: null,
    output: null,
    result: null,
    error: null,
    approvalId: null,
    failureKind: null,
    truncated: false,
    replaceable: false,
    correction: 0,
    continuation: null,
    raw: null,
    rawSize: null,
    ...extra,
  };
}

function transcript(key: string, runs: Run[], extra: Partial<Transcript> = {}) {
  return {
    sessionKey: key,
    runs,
    approvals: [] as ApprovalCard[],
    items: [],
    interSession: [],
    ...extra,
  } as unknown as Transcript;
}

const run = (id: string, steps: Step[], startedAt = 1000) => {
  const r = newRun(id, { state: "completed", origin: "history", bound: true }, startedAt);
  r.steps = steps;
  r.startedAt = startedAt;
  return r;
};

describe("the computer button (F-139)", () => {
  it("F-139: the computer button shows once the task used the browser tool, and its dot while a browser call runs", () => {
    expect(browserUse(undefined)).toEqual({ used: false, active: false });
    expect(browserUse(transcript("k", [run("r", [step("e", "exec", 1)])]))).toEqual({
      used: false,
      active: false,
    });
    expect(browserUse(transcript("k", [run("r", [step("b", "browser", 1)])]))).toEqual({
      used: true,
      active: false,
    });
    expect(
      browserUse(
        transcript("k", [
          run("r", [step("b", "browser", 1, { status: "running", endedAt: null })]),
        ]),
      ),
    ).toEqual({ used: true, active: true });
  });
});
