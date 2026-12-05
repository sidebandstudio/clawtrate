// The late question card's partners on the desktop (core's `late-questions.ts`): the live card's X
// on a `needs_` question, which skips it in words by the gateway record's own ids, through the
// bridge to a fake gateway; and placement, where one gateway record is one call's.

import {
  askUserQuestionId,
  createBridgeSession,
  SKIP_ANSWER,
  type BridgeCommand,
  type LateQuestion,
  type QuestionCard,
  type Run,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { KEY, openTask } from "../../core/test/client-harness.ts";
import { until } from "../../core/test/fake-gateway.ts";
import { dismissPress } from "../src/cards/QuestionCard.tsx";
import { pressQuestion } from "../src/cards/question-press.ts";
import { placeCards } from "../src/cards/placement.ts";
import { shownStamp } from "../src/stamp.ts";

const ASK = "ask_1";

/** A pending question whose one item has this id, on a gateway that takes one resolve for it. */
async function asked(questionId: string) {
  const opened = await openTask();
  const { gateway, client } = opened;
  const record = {
    id: ASK,
    questions: [
      {
        questionId,
        header: "Route",
        question: "Which route?",
        options: [{ label: "Lake loop" }, { label: "Ridge trail" }],
        isOther: true,
      },
    ],
    agentId: "otto",
    sessionKey: KEY,
    runId: "run-1",
    createdAtMs: 1,
    expiresAtMs: 9_000_000_000_000,
    status: "pending",
  };
  const open = new Map<string, unknown>([[ASK, record]]);
  gateway.handlers["question.list"] = () => ({ questions: [...open.values()] });
  gateway.handlers["question.resolve"] = (params) => {
    const sent = params as { id: string; cancel?: boolean; answers?: unknown };
    open.delete(sent.id);
    return sent.cancel ? { status: "cancelled" } : { status: "answered", answers: sent.answers };
  };
  gateway.emit("question.requested", record);
  await until(() => opened.transcript().questions[0]?.status === "pending");
  await until(() => client.state.connection.gatewayId === "gateway-test");
  const session = createBridgeSession(client);
  await session.apply({ type: "openSession", key: KEY });
  const bridge = {
    getState: () => client.state,
    subscribe: (listener: (state: typeof client.state) => void) =>
      client.store.subscribe(() => listener(client.state)),
  };
  const x = () =>
    pressQuestion(
      bridge,
      (command: BridgeCommand) => session.apply(command),
      shownStamp(client.state.connection),
      dismissPress(opened.transcript().questions[0]!, KEY),
    );
  return { ...opened, x };
}

describe("item 6: the live X", () => {
  it("skips a needs_ question of any id the gateway takes: one question.resolve, no message", async () => {
    for (const length of [65, 200]) {
      const id = `needs_${"r".repeat(length - 6)}`;
      const { client, gateway, x } = await asked(id);
      expect(await x()).toBeNull();
      expect(gateway.calls("question.resolve")).toEqual([
        { id: ASK, answers: { answers: { [id]: [SKIP_ANSWER] } } },
      ]);
      expect(gateway.calls("chat.send")).toEqual([]);
      client.stop();
    }
  });

  it("dismisses any other question as before", async () => {
    const { client, gateway, x } = await asked("route");
    expect(await x()).toBeNull();
    expect(gateway.calls("question.resolve")).toEqual([{ id: ASK, cancel: true }]);
    expect(gateway.calls("chat.send")).toEqual([]);
    client.stop();
  });
});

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
