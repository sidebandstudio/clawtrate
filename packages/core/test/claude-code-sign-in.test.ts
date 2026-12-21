// Switching a bot to Claude Code's sign-in on the gateway's computer (#934): the gateway's finder
// lists Claude Code, and its activation (`openclaw.setup.activate`, kind `claude-cli`) runs one test
// turn through it and, only when that answers, points the bot at it. The answers and the config
// writes here are OpenClaw's, read from 2026.10.6, 2026.11.10 and 2026.12.1
// (docs/research/claude-code-sign-in.md): the finder's Claude Code row is the same on each, as is
// what activation writes. Nothing here runs a finder or a Claude Code.
import { describe, expect, it } from "vitest";
import { readClaudeCode } from "../src/found-accounts.ts";

type Json = Record<string, unknown>;

/** The finder's Claude Code row, as 2026.10.6 through 2026.12.1 word it: installed, nothing more. */
const CLAUDE_CODE_ROW: Json = {
  kind: "claude-cli",
  modelRef: "claude-cli/claude-opus-5-5",
  label: "Claude Code",
  detail: "installed; login status unverified",
  recommended: false,
  brandId: "claude",
};

describe("Claude Code on the gateway's computer", () => {
  it("F-679: reads the finder's Claude Code row, which no version words as signed in", () => {
    expect(readClaudeCode({ candidates: [CLAUDE_CODE_ROW] })).toBe("claude-cli/claude-opus-5-5");
    expect(readClaudeCode({ candidates: [{ ...CLAUDE_CODE_ROW, modelRef: "anthropic/x" }] })).toBe(
      null,
    );
    for (const answer of [null, {}, { candidates: [{ kind: "codex-cli", modelRef: "openai/x" }] }])
      expect(readClaudeCode(answer)).toBeNull();
  });
});
