// The engine keeps, bounded, the records the gateway sent that settled an
// approval or a question, as it sent them, and the parameters this client
// sent (conversation.md sections 9, 12 and 13: Raw shows them). Nothing is
// made up: where no record arrived, none is kept.
import { describe, expect, it } from "vitest";
import { enforce, worstCase } from "../src/bounds.ts";
import {
  APPROVAL,
  APPROVAL_OUTCOME,
  MAX_RECORD_CHARS,
  MAX_SENT_DECISIONS,
  QUESTION,
} from "../src/state-bounds.ts";

describe("settling records and what was sent", () => {
  it("are bounded: records are cut to their bound, and only the newest decisions sent are kept", () => {
    const big = { id: "ap-9", note: "x".repeat(10 * MAX_RECORD_CHARS) };
    const card = enforce(APPROVAL, {
      id: "ap-9",
      settledBy: [{ via: "exec.approval.resolved", record: big }],
      sent: Array.from({ length: MAX_SENT_DECISIONS + 3 }, (_, i) => ({
        method: "exec.approval.resolve",
        params: { id: "ap-9", decision: "deny", n: i },
      })),
    } as never) as unknown as {
      settledBy: Array<{ record: unknown }>;
      sent: Array<{ params: { n: number } }>;
    };
    expect(JSON.stringify(card.settledBy[0]!.record ?? null).length).toBeLessThanOrEqual(
      MAX_RECORD_CHARS,
    );
    expect(card.sent.map((each) => each.params.n)).toEqual([3, 4, 5, 6]);
    // Every kept record is in the worst cases the documented totals are built from.
    for (const bound of [APPROVAL, APPROVAL_OUTCOME, QUESTION]) {
      expect(worstCase(bound)).toBeGreaterThan(3 * MAX_RECORD_CHARS);
    }
  });
});
