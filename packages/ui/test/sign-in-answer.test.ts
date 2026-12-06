import { expect, it } from "vitest";
import { answerDigest, isPastedAnswer } from "../src/bots/sign-in-answer.ts";

it("a paste sends itself only when it is recognisably a whole answer for the code step", () => {
  // OpenClaw reads a callback address, a raw query, code#state, or a plain code.
  for (const whole of [
    "http://localhost:1455/auth/callback?code=ac-made-up-0001&state=fixture",
    "https://example.invalid/callback?state=x&code=made-up-0002",
    "code=made-up-0003&state=fixture",
    "?code=made-up-0004",
    "made-up-code#made-up-state",
    "madeUpCode0005madeUpCode",
    "  made-up-code-0006-fixture\n",
  ])
    expect(isPastedAnswer(whole), whole).toBe(true);
  // Near misses: words, paths, addresses with no code, short or one-kind tokens, spaces inside.
  for (const not of [
    "",
    "/",
    "hello",
    "https://example.invalid/",
    "https://example.invalid/callback?state=only",
    "https://example.invalid/callback?code=short",
    "ftp://example.invalid/?code=made-up-0007",
    "code=",
    "a#b",
    "made-up#",
    "one#two#three-made-up-0008",
    "madeupcodewithoutanydigit",
    "12345678901234567890123",
    "made-up-0009",
    "two words made-up-0010-fixture",
    "made-up-code\n0011-fixture",
    "made up code 0012 fixture long enough",
  ])
    expect(isPastedAnswer(not), not).toBe(false);
});

it("an answer is known again by its SHA-256, trimmed, and two answers never share a digest", () => {
  expect(answerDigest("made-up-code-0001")).toBe(answerDigest("  made-up-code-0001\n"));
  expect(answerDigest("made-up-code-0001")).toMatch(/^[0-9a-f]{64}$/);
  expect(answerDigest("made-up-code-0001")).not.toContain("made-up");
  // The pair a 32-bit digest gave the same value (review of #1889).
  expect(answerDigest("fixture-code-1enyqp6")).not.toBe(answerDigest("fixture-code-9afwi"));
});
