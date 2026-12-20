// An approval answered from its iPhone notification (#3754): the category's two actions, what a
// notification's payload answers, and the answer sent as the card sends it, or the note's words.

import {
  createStore,
  initialState,
  type BridgeCommand,
  type ClawtrateState,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { APPROVAL_CATEGORY as SENT_CATEGORY } from "../../../packages/push-sender/src/handler.ts";
import { answerApproval, NOT_ANSWERED, type Answering } from "../src/approval-answers.ts";
import {
  APPROVAL_ACTIONS,
  APPROVAL_CATEGORY,
  noticeAnswerOf,
  type NoticeAnswer,
} from "../src/host/push.ts";

const IDS = { engineId: "engine-1", botId: "bot-1", taskId: "task-1" };
const NOTICE: NoticeAnswer = { ...IDS, turnId: "turn-1", requestId: "call-1", decision: "deny" };

/** A machine on `engineId` whose task record holds the request with `status`, and what it was sent. */
function machine(
  options: {
    status?: string;
    canApprove?: boolean;
    engineId?: string;
    connected?: boolean;
    refuse?: true;
  } = {},
) {
  const { status = "open", canApprove = true, engineId = IDS.engineId, connected = true } = options;
  const store = createStore<ClawtrateState>({
    ...initialState,
    connection: {
      ...initialState.connection,
      status: connected ? "connected" : "connecting",
      gatewayId: engineId,
      canApprove,
    },
  });
  const sent: BridgeCommand[] = [];
  const record = { requests: [{ turnId: "turn-1", id: "call-1", status }] };
  const answering: Answering = {
    client: { store },
    work: { record: (taskId) => (taskId === IDS.taskId ? (record as never) : undefined) },
    send: async (command) => {
      sent.push(command);
      if (command.type === "resolveApproval" && options.refuse)
        throw new Error("That question is no longer open.");
    },
  };
  return { answering, sent: () => sent.map((each) => each.type), commands: sent };
}

describe("#3754: an approval's notification", () => {
  it("offers Allow, which needs the phone unlocked, and Don't allow, neither opening the app", () => {
    expect(APPROVAL_CATEGORY).toBe(SENT_CATEGORY);
    expect(APPROVAL_ACTIONS).toEqual([
      {
        identifier: "allow",
        buttonTitle: "Allow",
        options: { opensAppToForeground: false, isAuthenticationRequired: true },
      },
      {
        identifier: "deny",
        buttonTitle: "Don't allow",
        options: { opensAppToForeground: false, isAuthenticationRequired: false },
      },
    ]);
  });

  it("answers Allow once or Don't allow for the approval its payload names, and nothing for a tap", () => {
    const payload = { ...IDS, kind: "approval", turnId: "turn-1", requestId: "call-1" };
    expect(noticeAnswerOf("allow", payload)).toEqual({ ...NOTICE, decision: "allow-once" });
    expect(noticeAnswerOf("deny", payload)).toEqual(NOTICE);
    expect(noticeAnswerOf("expo.modules.notifications.actions.DEFAULT", payload)).toBeNull();
    // A device that can't approve is sent no ids, and so has nothing to answer.
    expect(noticeAnswerOf("allow", { ...IDS, kind: "approval" })).toBeNull();
    expect(noticeAnswerOf("allow", { ...payload, requestId: "" })).toBeNull();
    expect(noticeAnswerOf("allow", { ...payload, engineId: 7 })).toBeNull();
  });

  it("sends the card's own command for the approval, with the task held open only meanwhile", async () => {
    const { answering, commands } = machine();
    expect(await answerApproval(answering, { ...NOTICE, decision: "allow-once" })).toBeNull();
    expect(commands).toEqual([
      { type: "openSession", key: "task-1" },
      {
        type: "resolveApproval",
        key: "task-1",
        approvalId: "turn-1:call-1",
        decision: "allow-once",
        expiresInDays: null,
        shownDigest: null,
      },
      { type: "closeSession", key: "task-1" },
    ]);
  });

  it("leaves an approval alone without the scope to approve, or on another engine", async () => {
    for (const options of [{ canApprove: false }, { engineId: "another-engine" }]) {
      const { answering, sent } = machine(options);
      expect(await answerApproval(answering, NOTICE)).toBeNull();
      expect(sent()).toEqual(["openSession", "closeSession"]);
    }
  });

  it("says in words that an approval was answered already, gone, or couldn't be reached", async () => {
    const answered = machine({ status: "answered" });
    expect(await answerApproval(answered.answering, NOTICE)).toBe(NOT_ANSWERED.gone);
    expect(answered.sent()).toEqual(["openSession", "closeSession"]);

    const refused = machine({ refuse: true });
    expect(await answerApproval(refused.answering, NOTICE)).toBe(NOT_ANSWERED.gone);

    const away = machine({ connected: false });
    expect(await answerApproval(away.answering, NOTICE, 20)).toBe(NOT_ANSWERED.unreachable);
    expect(away.sent()).toEqual(["openSession", "closeSession"]);
    expect(NOT_ANSWERED.unreachable).toMatch(/Open the task/);
  });
});
