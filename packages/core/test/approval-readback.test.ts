// A decision on an approval that failed says what it established
// (conversation.md section 12, "What happens to a decision"): a gateway error
// refused that decision; no answer leaves it unknown, and nothing but deny is
// accepted until the request's state is read back with `approval.get`.
import { describe, expect, it } from "vitest";
import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { isRefusedDecision, REFUSED_DECISION_ANSWERS } from "../src/approval-refusals.ts";

describe("a decision that failed, read back", () => {
  it("a refusal the gateway gives before deciding is refused: missing scope, an unoffered decision, invalid parameters", async () => {
    for (const [shape, method] of [
      [
        {
          code: "FORBIDDEN",
          message: "missing scope: operator.approvals",
          details: {
            code: "MISSING_SCOPE",
            missingScope: "operator.approvals",
            requiredScopes: ["operator.approvals"],
          },
        },
        "exec.approval.resolve",
      ],
      [
        {
          code: "INVALID_REQUEST",
          message: "invalid exec.approval.resolve params: /id must be string",
        },
        "exec.approval.resolve",
      ],
      [{ code: "INVALID_REQUEST", message: "invalid decision" }, "exec.approval.resolve"],
      [
        {
          code: "INVALID_REQUEST",
          message: "allow-always is unavailable for this plugin approval",
          details: { allowedDecisions: ["allow-once", "deny"] },
        },
        "plugin.approval.resolve",
      ],
    ] as const) {
      expect(isRefusedDecision(method, new GatewayProtocolRequestError(shape)), shape.message).toBe(
        true,
      );
    }
    // The same parameter error from the generic method is not a refusal: it turns a malformed decision into a deny.
    expect(
      isRefusedDecision(
        "approval.resolve",
        new GatewayProtocolRequestError({
          code: "INVALID_REQUEST",
          message: "invalid approval.resolve params: x",
        }),
      ),
    ).toBe(false);
    // A plugin's list of decisions is no refusal from another method.
    expect(
      isRefusedDecision(
        "exec.approval.resolve",
        new GatewayProtocolRequestError({
          code: "INVALID_REQUEST",
          message: "x",
          details: { allowedDecisions: [] },
        }),
      ),
    ).toBe(false);
    expect(isRefusedDecision("exec.approval.resolve", new Error("socket closed"))).toBe(false);
    expect(REFUSED_DECISION_ANSWERS.every((each) => each.source && each.why)).toBe(true);
  });

  it("a refusal's structured detail counts only under the outer code the gateway sends it with", () => {
    const refused = (method: string, shape: { code: string; message: string; details?: unknown }) =>
      isRefusedDecision(method, new GatewayProtocolRequestError(shape));
    const scope = { code: "MISSING_SCOPE", missingScope: "operator.approvals" };
    expect(
      refused("exec.approval.resolve", { code: "FORBIDDEN", message: "x", details: scope }),
    ).toBe(true);
    expect(
      refused("exec.approval.resolve", { code: "UNAVAILABLE", message: "x", details: scope }),
    ).toBe(false);
    for (const reason of ["APPROVAL_ALREADY_RESOLVED", "APPROVAL_ALLOW_ALWAYS_UNAVAILABLE"]) {
      expect(
        refused("exec.approval.resolve", {
          code: "INVALID_REQUEST",
          message: "x",
          details: { reason },
        }),
        reason,
      ).toBe(true);
      expect(
        refused("exec.approval.resolve", {
          code: "UNAVAILABLE",
          message: "x",
          details: { reason },
        }),
        reason,
      ).toBe(false);
    }
    const plugin = { allowedDecisions: ["deny"] };
    expect(
      refused("plugin.approval.resolve", {
        code: "INVALID_REQUEST",
        message: "x",
        details: plugin,
      }),
    ).toBe(true);
    expect(
      refused("plugin.approval.resolve", { code: "UNAVAILABLE", message: "x", details: plugin }),
    ).toBe(false);
  });
});
