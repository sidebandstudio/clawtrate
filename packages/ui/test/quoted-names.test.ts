// A spoken name that quotes someone's words ends them in one mark: their own, or a period.
import { describe, expect, it } from "vitest";
import { statusLineName } from "../src/live.ts";
import { replyLineName, replyQuoteWords } from "../src/message-words.ts";

describe("#4109: a quote in a spoken name", () => {
  for (const [quote, closed] of [
    ["Here is the budget.", "Here is the budget."],
    ["Is this the budget?", "Is this the budget?"],
    ["Here it is!", "Here it is!"],
    ["Here is the bud…", "Here is the bud…"],
    ["Here is the budget", "Here is the budget."],
  ] as const) {
    it(`#4109: a reply line ends "${quote}" in one mark`, () => {
      const words = replyQuoteWords({ text: quote, sender: "Otto" });
      expect(replyLineName(words, true)).toBe(`Replying to Otto: ${closed} Open the thread`);
      expect(replyLineName(words, false)).toBe(
        `Replying to Otto: ${closed} Not in the loaded history`,
      );
    });

    it(`#4109: a status line ends "${quote}" in one mark`, () => {
      const view = { state: "working", phrase: quote } as const;
      expect(statusLineName({ name: "Otto" }, view, true)).toBe(
        `Otto, working: ${closed} Show the action.`,
      );
      expect(statusLineName({ name: "Otto" }, view, false)).toBe(`Otto, working: ${closed}`);
    });
  }
});
