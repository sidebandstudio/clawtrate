import { describe, expect, it } from "vitest";
import { turnFailure } from "../../src/codex/failure.ts";
import type { RateLimitSnapshot } from "../../src/codex/protocol/v2/RateLimitSnapshot.ts";
import type { TurnError } from "../../src/codex/protocol/v2/TurnError.ts";

const limit: TurnError = {
  message: "You've hit your usage limit.",
  codexErrorInfo: "usageLimitExceeded",
  additionalDetails: null,
  misalignment: null,
};

/** Codex's limits with its five-hour window used up, resetting at `resetsAt` (seconds). */
const exhausted = (resetsAt: number) =>
  ({
    primary: { usedPercent: 100, windowDurationMins: 300, resetsAt },
    secondary: { usedPercent: 41, windowDurationMins: 10080, resetsAt: 1790900000 },
  }) as RateLimitSnapshot;

it("#3828: Codex reports busy only for the serverOverloaded code", () => {
  const error = { ...limit, message: "Server overloaded", codexErrorInfo: "serverOverloaded" };
  expect(turnFailure(error, [])).toEqual({ kind: "busy", message: error.message });
  expect(turnFailure({ ...error, codexErrorInfo: "internalServerError" }, []).kind).toBe("other");
});

it("#4332: Codex marks a conversation too long only for the contextWindowExceeded code", () => {
  const message = "Codex ran out of room in the model's context window.";
  const error = { ...limit, message, codexErrorInfo: "contextWindowExceeded" } as const;
  expect(turnFailure(error, [])).toEqual({ kind: "other", tooLong: true, message });
  expect(turnFailure(error, [], true)).toEqual({
    kind: "other",
    tooLong: true,
    acted: true,
    message,
  });
  // The same words under another code, and with none, are any other failure.
  for (const codexErrorInfo of ["badRequest", "sessionBudgetExceeded", null] as const) {
    expect(turnFailure({ ...error, codexErrorInfo }, [])).toEqual({ kind: "other", message });
  }
});

describe("a Codex turn that failed on a usage limit", () => {
  it("gives an ordinary reset time as a date", () => {
    expect(turnFailure(limit, [exhausted(1790310000)])).toEqual({
      kind: "usage_limit",
      resetsAt: new Date(1790310000 * 1000).toISOString(),
      message: "You've hit your usage limit.",
    });
  });

  it("leaves out a reset time that is not a date", () => {
    for (const resetsAt of [1e20, Infinity, NaN, -1e20]) {
      expect(turnFailure(limit, [exhausted(resetsAt)])).toEqual({
        kind: "usage_limit",
        message: "You've hit your usage limit.",
      });
    }
  });
});

describe("a Codex turn that failed because Codex is signed out", () => {
  it("stays not signed in, the program's own state, with no model named", () => {
    const unauthorized: TurnError = {
      message: "Your access token could not be refreshed.",
      codexErrorInfo: "unauthorized",
      additionalDetails: null,
      misalignment: null,
    };
    expect(turnFailure(unauthorized, [])).toEqual({
      kind: "not_signed_in",
      message: "Your access token could not be refreshed.",
    });
  });
});
