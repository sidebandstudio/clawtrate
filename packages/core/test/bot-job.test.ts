// A bot's job (#1444, F-627): bounded and cleaned before it is kept.

import { describe, expect, it } from "vitest";
import {
  cleanJob,
  JOB_TOO_LONG,
  jobDigest,
  jobProblem,
  MAX_BOT_JOB_CHARS,
  NEEDS_A_JOB,
} from "../src/bot-job.ts";
import { parseBridgeCommand } from "../src/bridge.ts";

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

  it("#1699: the bridge takes a job's Save only with a well-formed digest, null for no job, or none", () => {
    const command = (expected: unknown) => ({
      type: "setBotJob",
      botId: "otto",
      job: "Plans the week.",
      stamp: { gatewayId: "gateway-a", target: 1 },
      expected,
    });
    const digest = jobDigest("Plans the week.")!;
    expect(parseBridgeCommand(command(digest))).toMatchObject({ expected: digest });
    expect(parseBridgeCommand(command(null))).toMatchObject({ expected: null });
    expect(parseBridgeCommand(command(undefined))).not.toHaveProperty("expected");
    for (const expected of ["abc", digest.toUpperCase(), 7, {}])
      expect(() => parseBridgeCommand(command(expected))).toThrow("invalid job digest");
  });
});

it("#8490: a job is too long by the characters it would keep, not by what was typed around them", () => {
  const full = "🌱".repeat(MAX_BOT_JOB_CHARS);
  expect(jobProblem(full)).toBeNull();
  expect(cleanJob(full)).toBe(full);
  expect(jobProblem(`#  ${"a ".repeat(MAX_BOT_JOB_CHARS / 2)}\n\n\n`)).toBeNull();
  expect(jobProblem(`${full}a`)).toBe(JOB_TOO_LONG);
  expect(jobProblem(" \u202e\n")).toBe(NEEDS_A_JOB);
});
