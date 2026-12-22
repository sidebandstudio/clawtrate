// Where a task's work runs and what it did there (`machine.ts`): three facts
// kept apart, each node's record read now, and the task's browser use from its
// steps (docs/design/work-pane.md, sections 16 and 19).

import { describe, expect, it } from "vitest";
import { browserFailure, browserUse, computerWorking } from "../src/machine.ts";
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

describe("without the computer plugin: a failed browser call (#1243)", () => {
  const failed = (id: string, at: number) =>
    step(id, "browser", at, { status: "failed", details: { error: "no browser" } });

  it("the task's newest finished browser call, when it failed, with the reason its card reads; none when it succeeded", () => {
    const reason = (s: Step) => String(s.details?.error ?? "");
    expect(
      browserFailure(
        transcript("k", [run("r", [step("ok", "browser", 1_000), failed("f1", 2_000)])]),
        reason,
      ),
    ).toEqual({ stepId: "tool:f1", reason: "no browser" });
    // A later call that worked: the browser can be used.
    expect(
      browserFailure(
        transcript("k", [run("r", [failed("f1", 1_000), step("ok", "browser", 2_000)])]),
        reason,
      ),
    ).toBeNull();
    // A call still running is not finished: the failure before it is still the newest.
    expect(
      browserFailure(
        transcript("k", [
          run("r", [
            failed("f1", 1_000),
            step("b", "browser", 2_000, { status: "running", endedAt: null }),
          ]),
        ]),
        reason,
      ),
    ).toEqual({ stepId: "tool:f1", reason: "no browser" });
    expect(
      browserFailure(
        transcript("k", [
          run(
            "r",
            [failed("x", 1_000)].map((s) => ({ ...s, toolName: "exec" })),
          ),
        ]),
        reason,
      ),
    ).toBeNull();
    expect(browserFailure(undefined, reason)).toBeNull();
  });

  it("only a browser call with a confirmed result counts: one a stopped run closed unanswered hides nothing", () => {
    const reason = (s: Step) => String(s.details?.error ?? "");
    // A stopped run closes a call that never returned as `unknown`, stamped with the run's end.
    expect(
      browserFailure(
        transcript("k", [
          run("r", [
            failed("f1", 1_000),
            step("b", "browser", 2_000, { status: "unknown", endedAt: 9_000 }),
          ]),
        ]),
        reason,
      ),
    ).toEqual({ stepId: "tool:f1", reason: "no browser" });
  });
});

describe("the gateway's computer at work", () => {
  const running = (
    args: Record<string, unknown>,
    details: Record<string, unknown> | null = null,
  ) => ({
    t: transcript("agent:otto:main", [
      run("r1", [
        step("c1", "computer", 1000, {
          status: "running",
          endedAt: null,
          args,
          ...(details ? { details } : {}),
        }),
      ]),
    ]),
  });
  it("is working for a running call on the gateway, and not for one that names another computer", () => {
    expect(computerWorking(running({ action: "screenshot" }))).toBe(true);
    expect(computerWorking(running({ action: "screenshot", target: "gateway" }))).toBe(true);
    expect(computerWorking(running({ action: "screenshot", target: "node" }))).toBe(false);
    expect(computerWorking(running({ action: "click", node: "studio-mac" }))).toBe(false);
    expect(computerWorking(running({ action: "click", environmentId: "env-1" }))).toBe(false);
    expect(computerWorking(running({ action: "click" }, { nodeId: "studio-mac" }))).toBe(false);
  });
});
