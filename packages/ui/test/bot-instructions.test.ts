// A bot's instructions in its settings (F-040): the words of its row and page.
import type { InstructionRead } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  FILE_TITLE,
  instructionsAbout,
  instructionsSummary,
  linesWord,
} from "../src/bots/Instructions.tsx";

const read = (name: InstructionRead["name"], lines: number, missing = false): InstructionRead => ({
  name,
  missing,
  hash: missing ? null : "0".repeat(64),
  guide: "",
  text: "",
  tooLong: false,
  lines,
  updatedAt: null,
});

describe("F-040: the words of a bot's instructions", () => {
  it("F-040: the row names each file with its lines, and a file not there yet as none", () => {
    expect(instructionsSummary([read("AGENTS.md", 5), read("SOUL.md", 1)])).toBe(
      "How it works, 5 lines · Personality, 1 line",
    );
    expect(linesWord(read("SOUL.md", 0, true))).toBe("none");
    expect(instructionsSummary([read("AGENTS.md", 3), read("SOUL.md", 0)])).toBe(
      "How it works, 3 lines · Personality, none",
    );
  });

  it("F-040: a row with nothing written says so, not 0 lines", () => {
    expect(instructionsSummary([read("AGENTS.md", 0), read("SOUL.md", 0)])).toBe(
      "Not written yet",
    );
    expect(instructionsSummary([read("AGENTS.md", 0), read("SOUL.md", 0, true)])).toBe(
      "Not written yet",
    );
  });

  it("F-040: the page names the two files and says, behind its i, that memory is apart", () => {
    expect(FILE_TITLE).toEqual({ "AGENTS.md": "How it works", "SOUL.md": "Personality" });
    expect(instructionsAbout("Pip")).toBe(
      "What Pip was told: how it works (AGENTS.md) and its personality (SOUL.md), as the gateway has them. The gateway decides when it loads these files and how much of them it includes. Memory is separate, under Memory.",
    );
  });
});
