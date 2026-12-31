// An approval answered from its iPhone notification (#3754): the category's two actions, what a
// notification's payload answers, and the answer sent as the card sends it, or the note's words.

import {
  createStore,
  initialState,
  type BridgeCommand,
  type ClawtrateState,
} from "@clawtrate/core";
import { OutcomeUnknownError } from "@clawtrate/engine-client";
import { describe, expect, it } from "vitest";
import { APPROVAL_CATEGORY as SENT_CATEGORY } from "../../../packages/push-sender/src/handler.ts";
import type { RequestAction } from "../../../packages/engine/src/wire/frames.ts";
import { answerApproval, NOT_ANSWERED, type Answering } from "../src/approval-answers.ts";
import {
  APPROVAL_ACTIONS,
  APPROVAL_CATEGORY,
  noticeAnswerOf,
  type NoticeAnswer,
} from "../src/host/push.ts";

const IDS = { engineId: "engine-1", botId: "bot-1", taskId: "task-1" };
const NOTICE: NoticeAnswer = { ...IDS, turnId: "turn-1", requestId: "call-1", decision: "deny" };

/**
 * A machine on `engineId` whose task record holds the request with `status` and `action`, or no
 * record at all with `unread`, and what it was sent. With `refuse` the engine refuses the answer, and
 * the request then has that status.
 */
function machine(
  options: {
    status?: string;
    action?: RequestAction;
    text?: string;
    unread?: true;
    canApprove?: boolean;
    engineId?: string;
    connected?: boolean;
    refuse?: "open" | "answered";
    lost?: true;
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
  const { action = { kind: "command", command: "npm test" } } = options;
  const record = {
    requests: [{ turnId: "turn-1", id: "call-1", status, action, text: options.text }],
  };
  const answering: Answering = {
    client: { store },
    work: {
      record: (taskId) =>
        taskId === IDS.taskId && !options.unread ? (record as never) : undefined,
    },
    send: async (command) => {
      sent.push(command);
      if (command.type === "resolveApproval" && options.refuse) {
        record.requests[0]!.status = options.refuse;
        throw new Error("Refused.");
      }
      if (command.type === "resolveApproval" && options.lost) {
        store.set({
          ...store.get(),
          connection: { ...store.get().connection, status: "connecting" },
        });
        throw new OutcomeUnknownError();
      }
    },
  };
  /** Connected again, with the request as the engine has it now. */
  const back = (now: { status: string; answer?: unknown }) => {
    Object.assign(record.requests[0]!, now);
    store.set({ ...store.get(), connection: { ...store.get().connection, status: "connected" } });
  };
  return { answering, sent: () => sent.map((each) => each.type), commands: sent, back };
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
      { type: "openSession", key: "task-1", preview: true },
      {
        type: "resolveApproval",
        key: "task-1",
        approvalId: "turn-1:call-1",
        decision: "allow-once",
        expiresInDays: null,
        shownDigest: null,
      },
      { type: "closeSession", key: "task-1", preview: true },
    ]);
  });

  it("#6376: finds the approval by its task, whatever stands for the bot", async () => {
    for (const botId of ["3_cnHevGmBIt8Uj4iOMnFV", "task-1", "bot-1", "something-unknown"]) {
      const { answering, sent } = machine();
      expect(await answerApproval(answering, { ...NOTICE, botId })).toBeNull();
      expect(sent()).toEqual(["openSession", "resolveApproval", "closeSession"]);
    }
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

    const refused = machine({ refuse: "answered" });
    expect(await answerApproval(refused.answering, NOTICE)).toBe(NOT_ANSWERED.gone);

    const away = machine({ connected: false });
    expect(await answerApproval(away.answering, NOTICE, 20)).toBe(NOT_ANSWERED.unreachable);
    expect(away.sent()).toEqual(["openSession", "closeSession"]);
    expect(NOT_ANSWERED.unreachable).toMatch(/Open the task/);
  });

  it.each(["allow-once", "deny"] as const)(
    "#8652: a refused %s says that the approval still waits only while it is open",
    async (decision) => {
      const said = (refuse: "open" | "answered") =>
        answerApproval(machine({ refuse }).answering, { ...NOTICE, decision });
      expect(await said("open")).toBe(NOT_ANSWERED.waiting);
      expect(await said("answered")).toBe(NOT_ANSWERED.gone);
    },
  );

  it("#8320: an answer the connection went silent under is looked up again before anything is said", async () => {
    const answer = async (now?: { status: string; answer?: unknown }) => {
      const { answering, sent, back } = machine({ lost: true });
      const words = answerApproval(answering, { ...NOTICE, decision: "allow-once" }, 30);
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (now) back(now);
      const said = await words;
      expect(sent()).toEqual(["openSession", "resolveApproval", "closeSession"]);
      return said;
    };
    expect(await answer({ status: "answered", answer: { optionId: "approved" } })).toBeNull();
    expect(await answer({ status: "answered", answer: { optionId: "denied" } })).toBe(
      NOT_ANSWERED.gone,
    );
    expect(await answer({ status: "open" })).toBe(NOT_ANSWERED.unsure);
    expect(await answer()).toBe(NOT_ANSWERED.unsure);
  });

  it("never answers a connector call's approval its notification names, and says to review it in the app", async () => {
    // An engine before #3798 still names it with both ids, and a delivered notification keeps them.
    const connectors: RequestAction[] = [
      { kind: "tool", tool: "mcp__mail__send" },
      // Codex names a connector's tool without `mcp__`.
      { kind: "tool", tool: "send_email" },
    ];
    for (const action of connectors) {
      const { answering, sent } = machine({ action });
      expect(await answerApproval(answering, { ...NOTICE, decision: "allow-once" })).toBe(
        NOT_ANSWERED.card,
      );
      expect(sent()).toEqual(["openSession", "closeSession"]);
    }
    expect(NOT_ANSWERED.card).toMatch(/Open the task to review/);
  });

  it("doesn't answer an approval answered elsewhere since its notification came", async () => {
    const { answering, sent } = machine({ status: "answered" });
    expect(await answerApproval(answering, { ...NOTICE, decision: "allow-once" })).toBe(
      NOT_ANSWERED.gone,
    );
    expect(sent()).toEqual(["openSession", "closeSession"]);
  });

  it("doesn't answer an approval whose request it can't read", async () => {
    const { answering, sent } = machine({ unread: true });
    expect(await answerApproval(answering, { ...NOTICE, decision: "allow-once" }, 20)).toBe(
      NOT_ANSWERED.unreachable,
    );
    expect(sent()).toEqual(["openSession", "closeSession"]);
  });

  it("#7166: a delivered Allow with extra text to review directs the person to the card", async () => {
    const { answering, sent } = machine({ text: "Count the ferns by the pond." });
    expect(await answerApproval(answering, { ...NOTICE, decision: "allow-once" })).toBe(
      NOT_ANSWERED.card,
    );
    expect(sent()).toEqual(["openSession", "closeSession"]);
  });

  it("still answers a command's or a file change's approval from its notification", async () => {
    const actions: RequestAction[] = [
      { kind: "command", command: "npm test" },
      { kind: "file_change", paths: ["notes.md"] },
    ];
    for (const action of actions) {
      const { answering, sent } = machine({ action });
      expect(await answerApproval(answering, { ...NOTICE, decision: "allow-once" })).toBeNull();
      expect(sent()).toEqual(["openSession", "resolveApproval", "closeSession"]);
    }
  });
});
