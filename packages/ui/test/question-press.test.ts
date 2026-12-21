// #1255: the line on the desktop's question card after a press (`failureWords`): what core
// recorded first, and a refusal only until the card's words change. The card sends nothing a
// connection may not answer (`mayDispatch`).

import { describe, expect, it } from "vitest";
import { mayDispatch } from "../src/cards/model.ts";
import { failureWords } from "../src/cards/question-press.ts";
const ANOTHER_GATEWAY = "This change was made for another gateway, so nothing was sent.";

describe("the desktop's question card answers only the gateway it was drawn on (#1255)", () => {
  it("the card's line says what core recorded first, and a refusal only until the card's words change", () => {
    // Refused at once, not recorded: the card's words are what they were at the press.
    expect(failureWords({ words: ANOTHER_GATEWAY, over: null }, null)).toBe(ANOTHER_GATEWAY);
    expect(failureWords({ words: ANOTHER_GATEWAY, over: "Try later" }, "Try later")).toBe(
      ANOTHER_GATEWAY,
    );
    // Recorded on the card as well as thrown: the card's words.
    expect(failureWords({ words: "Error: Try later", over: null }, "Try later")).toBe("Try later");
    // The card's words changed since: the newer words, not the old refusal.
    expect(failureWords({ words: ANOTHER_GATEWAY, over: null }, "Gone")).toBe("Gone");
    expect(failureWords({ words: ANOTHER_GATEWAY, over: "Try later" }, null)).toBeNull();
    expect(failureWords(null, "Try later")).toBe("Try later");
  });

  it("on a connection that may not answer, neither an answer nor a dismissal is sent", () => {
    const answer = { type: "answerQuestion" };
    const dismiss = { type: "dismissQuestion" };
    const refusing = { canApprove: true, canAnswer: false };
    expect(mayDispatch(answer, refusing)).toBe(false);
    expect(mayDispatch(dismiss, refusing)).toBe(false);
    expect(mayDispatch(answer, { ...refusing, canAnswer: true })).toBe(true);
    expect(mayDispatch(dismiss, { ...refusing, canAnswer: true })).toBe(true);
    // Approval access is its own: it decides an approval and never answers a question.
    expect(mayDispatch({ type: "resolveApproval" }, { canApprove: false, canAnswer: true })).toBe(
      false,
    );
  });
});
