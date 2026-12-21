// #1255: the line on the desktop's question card after a press (`failureWords`): what core
// recorded first, and a refusal only until the card's words change.

import { describe, expect, it } from "vitest";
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
});
