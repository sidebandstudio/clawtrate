// Approval payloads exactly as OpenClaw 2026.10.6 produces them, and the order
// in which they can arrive. System-agent requests and resolutions are their own
// envelopes, not `ApprovalSnapshot`s; `approval.resolve` answers with the
// approval's actual outcome; a resolution that comes before its request is
// kept; and the gateway's word corrects what the client only inferred.

import { describe, expect, it } from "vitest";
import {
  applyApprovalRequested,
  applyApprovalResolved,
  expireApprovals,
  parseApprovalResolved,
  parseApprovalSnapshot,
  parseExecApproval,
  parsePluginApproval,
  parseSystemAgentApproval,
  resolutionFromSnapshot,
  settleUnlistedApprovals,
} from "../src/approvals.ts";
import { emptyActivity } from "../src/runs.ts";
import { KEY } from "./client-harness.ts";

/** `buildRequestedApprovalEvent(record, "system-agent")`: `{approvalKind, id, request, createdAtMs, expiresAtMs}`. */
function systemAgentRequest(id: string, request: Record<string, unknown> = {}) {
  return {
    approvalKind: "system-agent",
    id,
    request: {
      title: "OpenClaw change",
      description: "Set the default model to dev-2",
      command: "Set the default model to dev-2",
      proposalHash: "hash-1",
      allowedDecisions: ["allow-once", "deny"],
      agentId: "otto",
      sessionKey: KEY,
      sessionId: "s-1",
      turnSourceChannel: null,
      runId: "run-1",
      ...request,
    },
    createdAtMs: 1_000,
    expiresAtMs: 9_999_999_999_999,
  };
}

/** `listVisiblePendingApprovalRequests`: the list item carries no `approvalKind`. */
function systemAgentListItem(id: string) {
  const { approvalKind: _kind, ...item } = systemAgentRequest(id);
  return item;
}

function execItem(id: string, request: Record<string, unknown> = {}) {
  return {
    id,
    request: {
      command: "uname -s",
      host: "gateway",
      agentId: "otto",
      sessionKey: KEY,
      runId: "run-1",
      toolCallId: "call_exec",
      allowedDecisions: ["allow-once", "allow-always", "deny"],
      ...request,
    },
    createdAtMs: 2_000,
    expiresAtMs: 9_000_000_000_000,
  };
}

/** A terminal `ApprovalSnapshot` (`buildApprovalSnapshot`): `source` and a typed `resolver`. */
function terminalSnapshot(id: string, fields: Record<string, unknown>) {
  return {
    id,
    urlPath: `/approve/${id}`,
    createdAtMs: 1_000,
    expiresAtMs: 9_999_999_999_999,
    resolvedAtMs: 3_000,
    presentation: {
      kind: "system-agent",
      title: "OpenClaw change",
      description: "Set the default model to dev-2",
      proposalHash: "hash-1",
      allowedDecisions: ["allow-once", "deny"],
    },
    ...fields,
  };
}

describe("system-agent requests are their own envelope (C1)", () => {
  it("reads the request's title, description, command, hash, decisions, session and run", () => {
    for (const value of [systemAgentRequest("sa-1"), systemAgentListItem("sa-1")]) {
      expect(parseSystemAgentApproval(value)).toMatchObject({
        id: "sa-1",
        kind: "system-agent",
        status: "pending",
        sessionKey: KEY,
        agentId: "otto",
        runId: "run-1",
        createdAt: 1_000,
        allowedDecisions: ["allow-once", "deny"],
        systemAgent: {
          title: "OpenClaw change",
          description: "Set the default model to dev-2",
          command: "Set the default model to dev-2",
          proposalHash: "hash-1",
        },
      });
    }
    // Read as a snapshot, the real envelope has no presentation: it would be lost.
    expect(parseApprovalSnapshot(systemAgentRequest("sa-1"))).toBeNull();
    expect(
      parseSystemAgentApproval({ ...systemAgentRequest("x"), approvalKind: "exec" }),
    ).toBeNull();
  });
});

describe("system-agent resolutions (C2)", () => {
  const resolved = (fields: Record<string, unknown>) => ({
    id: "sa-1",
    decision: "deny",
    resolvedBy: null,
    ts: 4_000,
    request: systemAgentRequest("sa-1").request,
    ...fields,
  });

  it("takes terminalStatus as authoritative: a cancellation or expiry is not a user's denial", () => {
    expect(
      parseApprovalResolved(resolved({ terminalStatus: "cancelled" }), "system-agent"),
    ).toMatchObject({
      status: "cancelled",
      decision: null,
    });
    expect(
      parseApprovalResolved(resolved({ terminalStatus: "expired" }), "system-agent"),
    ).toMatchObject({
      status: "expired",
      decision: null,
      reason: "timeout",
    });
    expect(parseApprovalResolved(resolved({}), "system-agent")).toMatchObject({
      status: "denied",
      decision: "deny",
    });
    // terminalStatus belongs to the system-agent kind only; an exec deny says only that it is settled.
    expect(parseApprovalResolved(resolved({ terminalStatus: "cancelled" }), "exec")).toMatchObject({
      status: "closed",
      decision: null,
      lossy: true,
    });
  });
});

describe("terminal snapshots name a typed resolver and their source (C4, C5)", () => {
  it.each([
    [
      { kind: "device", id: "device-9" },
      { kind: "device", id: "device-9" },
    ],
    [
      { kind: "channel", id: "slack:U1" },
      { kind: "channel", id: "slack:U1" },
    ],
    [
      { kind: "runtime", id: "gateway-client" },
      { kind: "runtime", id: "gateway-client" },
    ],
    [{ kind: "system" }, { kind: "system", id: null }],
  ])("keeps resolver %j without inventing a label", (resolver, expected) => {
    const card = parseApprovalSnapshot(
      terminalSnapshot("sa-1", {
        status: "allowed",
        decision: "allow-once",
        reason: "user",
        resolver,
      }),
    )!;
    expect(card.resolver).toEqual(expected);
    expect(card.resolvedBy).toBeNull();
  });

  it("reads the session and agent from source on a terminal snapshot", () => {
    const card = parseApprovalSnapshot(
      terminalSnapshot("sa-1", {
        status: "cancelled",
        reason: "run-aborted",
        source: { agentId: "atlas", sessionKey: "agent:atlas:main" },
      }),
    )!;
    expect(card).toMatchObject({ sessionKey: "agent:atlas:main", agentId: "atlas" });
    expect(
      resolutionFromSnapshot(
        terminalSnapshot("sa-1", {
          status: "expired",
          reason: "timeout",
          source: { sessionKey: KEY },
        }),
      ),
    ).toMatchObject({
      status: "expired",
      sessionKey: KEY,
    });
    // A pending snapshot names its session as `sourceSessionKey`.
    expect(
      parseApprovalSnapshot({
        ...terminalSnapshot("sa-2", {}),
        status: "pending",
        sourceSessionKey: KEY,
      })!.sessionKey,
    ).toBe(KEY);
  });
});

describe("plugin approvals without a decisions list (D7)", () => {
  const pluginRequest = (request: Record<string, unknown>) => ({
    id: "pl-1",
    request: {
      title: "Post publicly",
      description: "Post to the channel",
      severity: "warning",
      sessionKey: KEY,
      ...request,
    },
    createdAtMs: 1,
    expiresAtMs: 9_999_999_999_999,
  });

  it("offers the gateway's plugin default, including the standing allow", () => {
    expect(parsePluginApproval(pluginRequest({}))!.allowedDecisions).toEqual([
      "allow-once",
      "allow-always",
      "deny",
    ]);
    expect(
      parsePluginApproval(pluginRequest({ allowedDecisions: null }))!.allowedDecisions,
    ).toEqual(["allow-once", "allow-always", "deny"]);
  });

  it("keeps a restrictive list exactly, with deny", () => {
    expect(
      parsePluginApproval(pluginRequest({ allowedDecisions: ["allow-once"] }))!.allowedDecisions,
    ).toEqual(["allow-once", "deny"]);
  });
});

describe("the gateway's outcome corrects a closure the client inferred (B5)", () => {
  const pending = () =>
    applyApprovalRequested(emptyActivity, parseExecApproval(execItem("ap", {}))!);
  const expired = () =>
    expireApprovals(
      applyApprovalRequested(emptyActivity, {
        ...parseExecApproval(execItem("ap"))!,
        expiresAt: 5_000,
      }),
      5_000,
    );
  const closed = () => settleUnlistedApprovals(pending(), ["exec"], new Set());

  it.each([
    ["allow once", { decision: "allow-once", ts: 4_000, resolvedBy: "Ops" }, "allowed"],
    ["allow always", { decision: "allow-always", ts: 4_000 }, "allowed"],
  ])(
    "a local expiry followed by a delayed %s takes the gateway's outcome",
    (_name, event, status) => {
      const before = expired();
      expect(before.approvals[0]).toMatchObject({ status: "expired", inferred: true });
      const after = applyApprovalResolved(
        before,
        parseApprovalResolved({ id: "ap", ...event }, "exec")!,
      );
      expect(after.approvals[0]).toMatchObject({ status, inferred: false, reason: null });
    },
  );

  it("a local expiry followed by a legacy deny is settled with its cause unknown, then exact from the snapshot", () => {
    const lossy = applyApprovalResolved(
      expired(),
      parseApprovalResolved({ id: "ap", decision: "deny", ts: 4_000 }, "exec")!,
    );
    expect(lossy.approvals[0]).toMatchObject({
      status: "closed",
      inferred: false,
      outcomeUnknown: true,
      decision: null,
    });
    const exact = applyApprovalResolved(
      lossy,
      resolutionFromSnapshot({
        ...terminalSnapshot("ap", { status: "denied", decision: "deny", reason: "user" }),
        presentation: { kind: "exec", commandText: "uname -s", allowedDecisions: ["deny"] },
      })!,
    );
    expect(exact.approvals[0]).toMatchObject({
      status: "denied",
      decision: "deny",
      outcomeUnknown: false,
    });
  });

  it("an inferred closure followed by a gateway cancellation or allow takes the gateway's outcome", () => {
    const cancelled = applyApprovalResolved(
      closed(),
      resolutionFromSnapshot({
        ...terminalSnapshot("ap", { status: "cancelled", reason: "run-aborted" }),
        presentation: { kind: "exec", commandText: "uname -s", allowedDecisions: ["deny"] },
      })!,
    );
    expect(cancelled.approvals[0]).toMatchObject({ status: "cancelled", reason: "run-aborted" });
    const allowed = applyApprovalResolved(
      closed(),
      parseApprovalResolved({ id: "ap", decision: "allow-always", ts: 9 }, "exec")!,
    );
    expect(allowed.approvals[0]).toMatchObject({ status: "allowed", decision: "allow-always" });
  });

  it("a settled approval is never reopened by a replayed request, and a gateway outcome is final", () => {
    const denied = applyApprovalResolved(
      pending(),
      resolutionFromSnapshot({
        ...terminalSnapshot("ap", { status: "denied", decision: "deny", reason: "user" }),
        presentation: { kind: "exec", commandText: "uname -s", allowedDecisions: ["deny"] },
      })!,
    );
    expect(applyApprovalRequested(denied, parseExecApproval(execItem("ap"))!)).toBe(denied);
    const again = applyApprovalResolved(
      denied,
      parseApprovalResolved({ id: "ap", decision: "allow-once" }, "exec")!,
    );
    expect(again.approvals[0]!.status).toBe("denied");
    // A local inference never overrides the gateway's word.
    expect(expireApprovals(denied, Number.MAX_SAFE_INTEGER)).toBe(denied);
  });
});
