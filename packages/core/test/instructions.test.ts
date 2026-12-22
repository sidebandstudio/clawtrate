// A bot's instructions in its settings (F-040): AGENTS.md and SOUL.md, read with agents.files.get
// and saved one file at a time held to the hash each was read with. The answers are as development
// gateways gave them on OpenClaw 2026.10.6 and 2026.11.12: `{agentId, workspace, file: {name, path,
// missing, size, updatedAtMs, hash, content}}`, a held write of a changed file refused with
// 'agent file "AGENTS.md" changed since it was read', and a read-only connection refused with
// "missing scope: operator.admin".

import { describe, expect, it } from "vitest";
import {
  instructionOf,
  instructionsTooLong,
  MAX_INSTRUCTION_EDIT_BYTES,
} from "../src/instructions.ts";

describe("F-040: a bot's instructions", () => {
  it("F-040: oversized instructions report a plain share to shorten by, with no byte count", () => {
    expect(instructionsTooLong(66_000, MAX_INSTRUCTION_EDIT_BYTES)).toBe(
      "These instructions are too long to save. Shorten them a little.",
    );
    expect(instructionsTooLong(72_000, MAX_INSTRUCTION_EDIT_BYTES)).toBe(
      "These instructions are too long to save. Shorten them by about a tenth.",
    );
    expect(instructionsTooLong(80_000, MAX_INSTRUCTION_EDIT_BYTES)).toBe(
      "These instructions are too long to save. Shorten them by about a fifth.",
    );
    expect(instructionsTooLong(100_000, MAX_INSTRUCTION_EDIT_BYTES)).toBe(
      "These instructions are too long to save. Shorten them by about a third.",
    );
    expect(instructionsTooLong(131_072, MAX_INSTRUCTION_EDIT_BYTES)).toBe(
      "These instructions are too long to save. Shorten them by about half.",
    );
    expect(instructionsTooLong(360_270, MAX_INSTRUCTION_EDIT_BYTES)).toBe(
      "These instructions are too long to save. Shorten them by more than half.",
    );
    for (const bytes of [66_000, 72_000, 80_000, 100_000, 131_072, 360_270]) {
      const words = instructionsTooLong(bytes, MAX_INSTRUCTION_EDIT_BYTES);
      expect(words).not.toMatch(/\d/);
      expect(words).not.toMatch(/bytes|message/i);
    }
  });

  it("F-040: an answer for another bot or another file is refused", () => {
    const answer = { agentId: "otto", file: { name: "AGENTS.md", missing: true } };
    expect(() => instructionOf(answer, "pip", "AGENTS.md")).toThrow(
      "The gateway answered for another bot or file.",
    );
    expect(() =>
      instructionOf(
        { agentId: "pip", file: { name: "SOUL.md", missing: true } },
        "pip",
        "AGENTS.md",
      ),
    ).toThrow("The gateway answered for another bot or file.");
  });
});
