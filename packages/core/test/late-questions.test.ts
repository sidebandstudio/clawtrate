// A question past the gateway's wait: its kind from its id, each kind's card at each stage, a late
// answer and a skip as one message each, the answered state read from the conversation, a question
// left open by a restart, the scrub, and the hint that marks a task "Waiting for you".
import { describe, expect, it } from "vitest";
import { projectArgs } from "../src/actions.ts";
import {
  addOpenQuestion,
  isSkipAnswer,
  lateQuestionLine,
  lateQuestionMessage,
  MAX_OPEN_QUESTIONS,
  openQuestionOf,
  parseOpenQuestions,
  questionKind,
  reconcileOpenQuestions,
  selectLateQuestions,
  SKIP_ANSWER,
  waitWords,
  type LateQuestion,
  type OutgoingMessage,
  type Run,
  type Step,
  type TranscriptItem,
} from "../src/index.ts";

const ROUTE = "Which route should I plan for Saturday?";

function step(over: {
  id?: string;
  status?: Step["status"];
  outcome?: string | null;
  questionId?: string;
  question?: string;
  timeoutSeconds?: number | undefined;
  startedAt?: number;
}): Step {
  const outcome = over.outcome === undefined ? "no_answer" : over.outcome;
  return {
    id: `tool:${over.id ?? "call-1"}`,
    toolName: "ask_user",
    toolCallId: over.id ?? "call-1",
    status: over.status ?? "done",
    startedAt: over.startedAt ?? 1_000,
    endedAt: 2_000,
    args: {
      questions: [
        {
          id: over.questionId ?? "needs_route",
          header: "Route",
          question: over.question ?? ROUTE,
          options: [{ label: "Lake loop" }, { label: "Ridge trail" }],
        },
      ],
      ...(over.timeoutSeconds === undefined ? {} : { timeoutSeconds: over.timeoutSeconds }),
    },
    result:
      outcome === null
        ? null
        : {
            text: `No answer arrived; proceed with best judgment.\n\n${JSON.stringify({ status: outcome }, null, 2)}`,
          },
  } as unknown as Step;
}

const run = (steps: Step[], state: Run["state"] = "completed", id = "run-1") =>
  ({ id, state, steps }) as unknown as Run;
const said = (text: string, timestamp = 5_000): TranscriptItem =>
  ({
    id: `u${timestamp}`,
    role: "user",
    timestamp,
    blocks: [{ kind: "text", text }],
  }) as TranscriptItem;
const cards = (runs: Run[], items: TranscriptItem[] = [], outbox: OutgoingMessage[] = []) =>
  selectLateQuestions({ runs, items, outbox });

describe("a question's kind is its id's prefix and nothing else", () => {
  it("needs_, default_, or neither", () => {
    expect(questionKind("needs_route")).toBe("needs");
    expect(questionKind("default_route")).toBe("default");
    expect(questionKind("route")).toBe("plain");
    expect(questionKind("Needs_route")).toBe("plain");
    expect(questionKind(null)).toBe("plain");
  });
});

describe("each kind's card, once the gateway's wait is over", () => {
  it("needs_: open, with no line about time", () => {
    const [card] = cards([run([step({ timeoutSeconds: 3600 })])]);
    expect(card).toMatchObject({ kind: "needs", state: "open", answers: [null] });
    expect(lateQuestionLine(card!, "Otto")).toBeNull();
  });

  it("default_: the bot went with its first option, in the desk's words", () => {
    const [card] = cards([run([step({ questionId: "default_route", timeoutSeconds: 3600 })])]);
    expect(card?.state).toBe("went-default");
    expect(lateQuestionLine(card!, "Otto")).toBe(
      "No answer in an hour, so Otto went with Lake loop.",
    );
  });

  it("unmarked: how long it waited, and that the bot carried on", () => {
    const line = (timeoutSeconds?: number) =>
      lateQuestionLine(cards([run([step({ questionId: "route", timeoutSeconds })])])[0]!, "Otto");
    expect(line(40)).toBe("No answer in 40 seconds, so Otto carried on without one.");
    expect(line(60)).toBe("No answer in 1 minute, so Otto carried on without one.");
    // No wait given: the gateway's own, 15 minutes; below its floor, its 30 seconds.
    expect(line()).toBe("No answer in 15 minutes, so Otto carried on without one.");
    expect(line(5)).toBe("No answer in 30 seconds, so Otto carried on without one.");
    expect(line(3600)).toBe("No answer in 1 hour, so Otto carried on without one.");
    expect([40_000, 60_000, 900_000, 3_600_000].map(waitWords)).toEqual([
      "40 seconds",
      "1 minute",
      "15 minutes",
      "1 hour",
    ]);
  });

  it("offers the options the step keeps of the call", () => {
    const kept = step({});
    kept.args = projectArgs(kept.args);
    expect(cards([run([kept])])[0]!.questions[0]!.options).toEqual(["Lake loop", "Ridge trail"]);
  });

  it("a question left waiting when its run ended (a gateway restart) is open; one answered, still waiting, or refused is not a late card", () => {
    expect(cards([run([step({ status: "waiting", outcome: null })], "failed")])[0]?.state).toBe(
      "open",
    );
    expect(cards([run([step({ status: "waiting", outcome: null })], "running")])).toEqual([]);
    expect(cards([run([step({ outcome: "answered" })])])).toEqual([]);
    expect(cards([run([step({ status: "failed", outcome: null })])])).toEqual([]);
  });
});

describe("a late answer and a skip: one message each, the card answered from the conversation", () => {
  const scrub = (text: string) => text.split("tok-123").join("[credential]");

  it("writes the desk's words, the bot's text through the scrub", () => {
    const [card] = cards([run([step({})])]);
    expect(lateQuestionMessage(card!, 0, { option: 1 }, scrub)).toBe(
      `About your question "${ROUTE}": Ridge trail`,
    );
    expect(lateQuestionMessage(card!, 0, { text: " the lake " }, scrub)).toBe(
      `About your question "${ROUTE}": the lake`,
    );
    expect(lateQuestionMessage(card!, 0, "skip", scrub)).toBe(
      `About your question "${ROUTE}": skipped. Don't do anything that needed my answer.`,
    );
    const secret = cards([run([step({ question: "Use tok-123 for the upload?" })])])[0]!;
    expect(lateQuestionMessage(secret, 0, "skip", scrub)).toContain(
      'About your question "Use [credential] for the upload?"',
    );
    expect(() => lateQuestionMessage(card!, 0, { option: 5 }, scrub)).toThrow();
  });

  it("is answered, or skipped, when the conversation holds the message after the question", () => {
    const answered = cards(
      [run([step({})])],
      [said(`About your question "${ROUTE}": Ridge trail`)],
    )[0]!;
    expect(answered).toMatchObject({ state: "answered", answers: ["Ridge trail"] });
    const skipped = cards(
      [run([step({})])],
      [said(`About your question "${ROUTE}": skipped. Don't do anything that needed my answer.`)],
    )[0]!;
    expect(skipped.state).toBe("skipped");
    // Still on its way counts too; a message before the question doesn't.
    const sending = { createdAt: 9_000, text: `About your question "${ROUTE}": Lake loop` };
    expect(cards([run([step({})])], [], [sending as OutgoingMessage])[0]!.state).toBe("answered");
    expect(
      cards(
        [run([step({ startedAt: 6_000 })])],
        [said(`About your question "${ROUTE}": A`, 5_000)],
      )[0]!.state,
    ).toBe("open");
  });

  it("a scrubbed question is still matched; one message answers the newest of two the same", () => {
    const secret = cards(
      [run([step({ question: "Use tok-123 for the upload?" })])],
      [said('About your question "Use [credential] for the upload?": Lake loop')],
    )[0]!;
    expect(secret.state).toBe("answered");
    const both = cards(
      [run([step({ id: "old", startedAt: 1_000 }), step({ id: "new", startedAt: 2_000 })])],
      [said(`About your question "${ROUTE}": Lake loop`)],
    );
    expect(both.map((card: LateQuestion) => [card.toolCallId, card.state])).toEqual([
      ["old", "open"],
      ["new", "answered"],
    ]);
  });

  it("a live skip is the person's own words, recognised only by them", () => {
    expect(SKIP_ANSWER).toBe("Skipped. Don't do anything that needed my answer.");
    expect(isSkipAnswer({ needs_route: [SKIP_ANSWER] })).toBe(true);
    expect(isSkipAnswer({ needs_route: ["skip it"] })).toBe(false);
  });
});

describe("the hint that marks a task waiting, kept with the person's preferences", () => {
  const a = "ask_" + "a".repeat(32);
  const b = "ask_" + "b".repeat(32);
  const key = "agent:otto:dashboard:1";

  it("is reconciled from the conversation's record: added while open, removed once answered", () => {
    const added = reconcileOpenQuestions([], key, [a], [a], 10)!;
    expect(added).toEqual([{ key, id: a, since: 10 }]);
    expect(reconcileOpenQuestions(added, key, [a], [a], 20)).toBeNull();
    expect(reconcileOpenQuestions(added, key, [], [a], 20)).toEqual([]);
    // A question the loaded record doesn't hold (an earlier page) stays.
    expect(reconcileOpenQuestions(added, key, [], [b], 20)).toBeNull();
    expect(openQuestionOf(added, key)?.since).toBe(10);
  });

  it("is bounded, the oldest dropped first, and anything else in it dropped", () => {
    let hint = [] as ReturnType<typeof parseOpenQuestions>;
    for (let n = 0; n < MAX_OPEN_QUESTIONS + 5; n += 1)
      hint = addOpenQuestion(hint, {
        key,
        id: `ask_${n.toString(16).padStart(32, "0")}`,
        since: n,
      })!;
    expect(hint).toHaveLength(MAX_OPEN_QUESTIONS);
    expect(hint[0]!.since).toBe(5);
    expect(
      parseOpenQuestions({ open: [{ key, id: a, since: 1 }, { key: "x", id: a, since: 1 }, "no"] }),
    ).toEqual([{ key, id: a, since: 1 }]);
  });
});
