import { describe, expect, it } from "vitest";
import { cronDateWords } from "../src/schedule-words.ts";

describe("the one date of a schedule", () => {
  it.each([
    ["30 14 28 2 *", "on February 28 at 2:30 PM"],
    ["0 0 29 2 *", "on February 29 at 12:00 AM"],
    ["5 9 1 12 ?", null],
    ["30 14 31 2 *", null],
    ["30 14 28 2 1", null],
    ["30 14 28 * *", null],
    ["30 14,15 28 2 *", null],
    ["*/5 14 28 2 *", null],
    ["tomorrow", null],
  ])("#5080: %s is said as %s", (expression, words) => {
    expect(cronDateWords(expression)).toBe(words);
  });
});
