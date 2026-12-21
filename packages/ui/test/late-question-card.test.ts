// The late question card's placement on the desktop (core's `late-questions.ts`): one gateway
// record is one call's.

import { askUserQuestionId, type LateQuestion, type QuestionCard, type Run } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { KEY } from "../../core/test/client-harness.ts";
import { placeCards } from "../src/cards/placement.ts";

describe("item 4: placement pairs one gateway record with one call", () => {
  const run = { id: "run-1", anchorItemId: "u1", steps: [] } as unknown as Run;
  const late = (callId: string): LateQuestion => ({
    id: `late:run-1:${callId}`,
    runId: "run-1",
    toolCallId: callId,
    stepId: `tool:${callId}`,
    kind: "needs",
    questions: [{ id: "needs_route", question: "Which route?", options: ["A", "B"] }],
    waitMs: 3_600_000,
    state: "open",
    askedAt: 1,
    gatewayIds: [askUserQuestionId("run-1", callId), askUserQuestionId(KEY, callId)],
  });
  const record = (callId: string, status: QuestionCard["status"]) =>
    ({
      id: askUserQuestionId("run-1", callId),
      runId: "run-1",
      status,
      createdAt: 2,
      questions: [{ id: "needs_route" }],
    }) as unknown as QuestionCard;
  const placed = (questions: QuestionCard[], lates: LateQuestion[]) =>
    placeCards(
      {
        runs: [run],
        approvals: [],
        questions,
        items: [{ id: "u1", role: "user", timestamp: 0, blocks: [], model: null }],
        interSession: [],
      },
      { botMessages: [], mcpCalls: [], incoming: [] },
      [],
      lates,
    )
      .byRun.get("run-1")!
      .map((ref) => ref.kind);

  it("a pending gateway card and a late card of the same call: only the gateway's", () => {
    expect(placed([record("call-1", "pending")], [late("call-1")])).toEqual(["question"]);
  });

  it("an ended gateway card gives way to its own call's late card, and only to that one", () => {
    expect(placed([record("call-1", "expired")], [late("call-1")])).toEqual(["late-question"]);
    // The same question id answered live on another call of the run stays.
    expect(placed([record("call-1", "answered")], [late("call-2")])).toEqual([
      "late-question",
      "question",
    ]);
  });
});
