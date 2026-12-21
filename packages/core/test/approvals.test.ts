// Approvals, exec, plugin and generic, through request, resolution and every
// way they end (capability map rows 8 and 19). Test names carry parity rows.

import { beforeEach, describe, expect, it } from "vitest";
import {
  applyApprovalRequested,
  normalizeApprovals,
  parseExecApproval,
  resolveRequest,
  type ApprovalCard,
} from "../src/approvals.ts";
import {
  applyAgentEvent,
  applyChatEvent,
  emptyActivity,
  RawTable,
  registerSteerAlias,
  type EngineContext,
  type TaskActivity,
} from "../src/runs.ts";

const KEY = "agent:otto:disk-space";
let raw: RawTable;
const ctx = (): EngineContext => ({ sessionKey: KEY, now: 5_000, raw });
beforeEach(() => {
  raw = new RawTable();
});

const agent = (runId: string, seq: number, stream: string, data: Record<string, unknown>) => ({
  runId,
  seq,
  stream,
  ts: 1_000 + seq,
  sessionKey: KEY,
  data,
});

function feed(activity: TaskActivity, ...events: Array<ReturnType<typeof agent>>): TaskActivity {
  let next = activity;
  for (const event of events)
    next = normalizeApprovals(applyAgentEvent(next, event, ctx()).activity);
  return next;
}

/** An `exec.approval.list` item, as the map records it live. */
function execItem(id: string, request: Record<string, unknown> = {}) {
  return {
    id,
    request: {
      command: "uname -s",
      cwd: "/workspace",
      host: "gateway",
      nodeId: null,
      security: "allowlist",
      ask: "on-miss",
      agentId: "otto",
      sessionKey: KEY,
      runId: "run-1",
      toolCallId: "call_exec",
      allowedDecisions: ["allow-once", "allow-always", "deny"],
      commandAnalysis: { risk: "low" },
      resolvedPath: "/usr/bin/uname",
      ...request,
    },
    createdAtMs: 2_000,
    expiresAtMs: 9_000_000_000_000,
    approvalKind: "exec",
  };
}

const execStart = agent("run-1", 2, "tool", {
  phase: "start",
  name: "exec",
  toolCallId: "call_exec",
  args: { command: "uname -s" },
});

function waitingOnExec(): TaskActivity {
  let activity = feed(emptyActivity, agent("run-1", 1, "lifecycle", { phase: "start" }), execStart);
  activity = applyApprovalRequested(activity, parseExecApproval(execItem("ap-1"))!);
  return activity;
}

const run = (activity: TaskActivity) => activity.runs[0]!;
const approval = (activity: TaskActivity, id = "ap-1") =>
  activity.approvals.find((each) => each.id === id)!;

describe("what an approval carries (F-163, F-164, F-171)", () => {
  it("keeps every field of an exec approval, exactly as listed", () => {
    const card = parseExecApproval(execItem("ap-1"))!;
    expect(card).toMatchObject({
      id: "ap-1",
      kind: "exec",
      status: "pending",
      sessionKey: KEY,
      agentId: "otto",
      runId: "run-1",
      toolCallId: "call_exec",
      createdAt: 2_000,
      expiresAt: 9_000_000_000_000,
      allowedDecisions: ["allow-once", "allow-always", "deny"],
      exec: {
        command: "uname -s",
        cwd: "/workspace",
        host: "gateway",
        security: "allowlist",
        ask: "on-miss",
        resolvedPath: "/usr/bin/uname",
        commandAnalysis: { risk: "low" },
      },
    });
    expect(card.raw).toEqual(execItem("ap-1"));
  });

  it("always offers deny, whatever the gateway lists", () => {
    expect(
      parseExecApproval(execItem("ap-1", { allowedDecisions: ["allow-once"] }))!.allowedDecisions,
    ).toEqual(["allow-once", "deny"]);
    expect(
      parseExecApproval(execItem("ap-1", { allowedDecisions: undefined }))!.allowedDecisions,
    ).toContain("deny");
  });
});

describe("an approval is its tool step's waiting status", () => {
  it("makes the running step waiting without adding a step; the run follows its own lifecycle (F-163)", () => {
    const activity = waitingOnExec();
    expect(run(activity).steps).toHaveLength(1);
    expect(run(activity).steps[0]).toMatchObject({
      id: "tool:call_exec",
      status: "waiting",
      approvalId: "ap-1",
    });
    expect(approval(activity).stepId).toBe("tool:call_exec");
    // No waiting-approval lifecycle event yet: the run is not assumed blocked.
    expect(run(activity)).toMatchObject({ state: "running", pendingCards: [] });
    const blocked = feed(activity, agent("run-1", 3, "lifecycle", { phase: "waiting-approval" }));
    expect(run(blocked).state).toBe("waiting");
    const released = feed(blocked, agent("run-1", 4, "lifecycle", { phase: "approval-resolved" }));
    expect(run(released).state).toBe("running");
  });

  it("links once the step appears when the approval comes first", () => {
    let activity = feed(emptyActivity, agent("run-1", 1, "lifecycle", { phase: "start" }));
    activity = applyApprovalRequested(activity, parseExecApproval(execItem("ap-1"))!);
    expect(approval(activity).stepId).toBeNull();
    activity = feed(activity, execStart);
    expect(approval(activity).stepId).toBe("tool:call_exec");
    expect(run(activity).steps[0]!.status).toBe("waiting");
  });

  it("is a card of its own when it names no tool call", () => {
    let activity = feed(emptyActivity, agent("run-1", 1, "lifecycle", { phase: "start" }));
    activity = applyApprovalRequested(
      activity,
      parseExecApproval(execItem("ap-2", { toolCallId: undefined }))!,
    );
    expect(approval(activity, "ap-2").stepId).toBeNull();
    expect(run(activity).steps).toEqual([]);
  });

  it("does not invent a run for an approval whose run the task has not seen", () => {
    const activity = applyApprovalRequested(emptyActivity, parseExecApproval(execItem("ap-1"))!);
    expect(activity.runs).toEqual([]);
    expect(approval(activity)).toMatchObject({ status: "pending", stepId: null, runEnded: false });
  });

  it("stays pending when the tool returns approval-pending and the run ends: it outlives its run", () => {
    let activity = feed(
      waitingOnExec(),
      agent("run-1", 3, "tool", {
        phase: "result",
        name: "exec",
        toolCallId: "call_exec",
        isError: false,
        result: {
          content: [{ type: "text", text: "Waiting for approval in the background" }],
          details: { status: "approval-pending" },
        },
      }),
    );
    expect(run(activity).steps[0]).toMatchObject({ status: "done", approvalId: "ap-1" });
    expect(approval(activity)).toMatchObject({ status: "pending", runEnded: false });
    activity = feed(activity, agent("run-1", 4, "lifecycle", { phase: "end", aborted: false }));
    expect(run(activity).state).toBe("completed");
    expect(approval(activity)).toMatchObject({ status: "pending", runEnded: true });
    expect(approval(activity).allowedDecisions).toContain("deny");
  });

  it("normalizing twice changes nothing", () => {
    const activity = waitingOnExec();
    expect(normalizeApprovals(activity)).toBe(activity);
  });
});

describe("resolving (F-165, F-166, F-167)", () => {
  it("a standing allow carries its duration where the kind takes one", () => {
    const exec = parseExecApproval(execItem("ap-1"))!;
    expect(resolveRequest(exec, "allow-always", 30)).toEqual({
      method: "exec.approval.resolve",
      params: { id: "ap-1", decision: "allow-always", grantExpiresInDays: 30 },
    });
    expect(resolveRequest(exec, "allow-always", null)).toEqual({
      method: "exec.approval.resolve",
      params: { id: "ap-1", decision: "allow-always" },
    });
    expect(resolveRequest(exec, "deny", 30).params).toEqual({ id: "ap-1", decision: "deny" });
    const plugin = { ...exec, kind: "plugin" } as ApprovalCard;
    expect(resolveRequest(plugin, "allow-once", null)).toEqual({
      method: "plugin.approval.resolve",
      params: { id: "ap-1", decision: "allow-once" },
    });
    const generic = { ...exec, kind: "system-agent" } as ApprovalCard;
    expect(resolveRequest(generic, "allow-always", 7)).toEqual({
      method: "approval.resolve",
      params: { id: "ap-1", kind: "system-agent", decision: "allow-always", grantExpiresInDays: 7 },
    });
  });
});

describe("how pending approvals end (F-168, F-169)", () => {
  it("an interrupt aborts the run; the approval waits for the gateway's word too", () => {
    const activity = normalizeApprovals(
      applyAgentEvent(
        waitingOnExec(),
        agent("run-1", 3, "lifecycle", { phase: "end", status: "cancelled", aborted: true }),
        ctx(),
      ).activity,
    );
    expect(run(activity).state).toBe("stopped");
    expect(approval(activity)).toMatchObject({ status: "pending", runEnded: true });
  });

  it("a steer leaves them pending", () => {
    const activity = normalizeApprovals(registerSteerAlias(waitingOnExec(), "steer-run", "run-1"));
    expect(approval(activity).status).toBe("pending");
    expect(run(activity).steps[0]!.status).toBe("waiting");
  });

  it("a run timeout keeps its structured classification and leaves them pending", () => {
    const activity = normalizeApprovals(
      applyChatEvent(
        waitingOnExec(),
        {
          runId: "run-1",
          sessionKey: KEY,
          seq: 3,
          state: "error",
          errorMessage: "Timed out",
          errorKind: "timeout",
        },
        null,
        ctx(),
      ),
    );
    expect(run(activity)).toMatchObject({ state: "failed", error: { kind: "timeout" } });
    expect(approval(activity)).toMatchObject({ status: "pending", runEnded: true });
  });
});

describe("decisions, node plans and origins (F-166, F-167, F-098)", () => {
  it("offers only the decisions the request offers, and never synthesizes an always allow", () => {
    expect(
      parseExecApproval(execItem("a", { allowedDecisions: ["allow-once", "deny"] }))!
        .allowedDecisions,
    ).toEqual(["allow-once", "deny"]);
    expect(
      parseExecApproval(
        execItem("b", { allowedDecisions: undefined, unavailableDecisions: ["allow-always"] }),
      )!,
    ).toMatchObject({
      allowedDecisions: ["allow-once", "deny"],
      unavailableDecisions: ["allow-always"],
    });
    expect(
      parseExecApproval(execItem("c", { allowedDecisions: undefined }))!.allowedDecisions,
    ).toEqual(["allow-once", "deny"]);
    expect(
      parseExecApproval(execItem("d", { allowedDecisions: ["allow-always"] }))!.allowedDecisions,
    ).toEqual(["allow-always", "deny"]);
  });

  it("reads what will run from the request's command, and keeps a node's plan apart", () => {
    const card = parseExecApproval(
      execItem("n", {
        command: "ls -la",
        host: "node",
        nodeId: "node-1",
        systemRunPlan: { commandText: "ls -la", argv: ["ls", "-la"] },
      }),
    )!;
    expect(card.exec).toMatchObject({
      command: "ls -la",
      runsOn: "node",
      nodeId: "node-1",
      systemRunPlan: { argv: ["ls", "-la"] },
    });
    expect(parseExecApproval(execItem("g"))!.exec!.runsOn).toBe("gateway");
  });
});
