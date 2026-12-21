// Approval payloads exactly as OpenClaw 2026.10.6 produces them, and the order
// in which they can arrive. System-agent requests and resolutions are their own
// envelopes, not `ApprovalSnapshot`s; `approval.resolve` answers with the
// approval's actual outcome; a resolution that comes before its request is
// kept; and the gateway's word corrects what the client only inferred.

import { describe, expect, it } from "vitest";
import { parsePluginApproval } from "../src/approvals.ts";
import { KEY } from "./client-harness.ts";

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
