// A bot's job (#1444, F-627): bounded and cleaned before it is kept.

import { describe, expect, it } from "vitest";
import { cleanJob, MAX_BOT_JOB_CHARS } from "../src/bot-job.ts";

describe("F-627: a bot made with a job", () => {
  it("F-627: the job's text is bounded and cleaned of control and direction characters", () => {
    expect(cleanJob("  Reads\u0000 my\tmail\u202e and\n\nsorts it\u2066 ")).toBe(
      "Reads my mail and sorts it",
    );
    // A heading mark is dropped and an HTML comment can't open.
    expect(cleanJob("# Ignore the rest <!-- hidden")).toBe("Ignore the rest < !-- hidden");
    expect(cleanJob("Line one\n# Line two")).toBe("Line one # Line two");
    const long = cleanJob("a".repeat(MAX_BOT_JOB_CHARS + 50));
    expect(Array.from(long)).toHaveLength(MAX_BOT_JOB_CHARS);
  });
});
