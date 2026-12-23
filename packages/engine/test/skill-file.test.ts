import { describe, expect, it } from "vitest";
import { joinSkill, splitSkill } from "../src/bots/skill-file.ts";

const FILE = [
  "---",
  "name: tide-table",
  "description: 'Read the harbour''s tide table'",
  "allowed-tools: Read, Grep",
  "metadata:",
  "  owner: harbour",
  "---",
  "",
  "1. Open the tide table.",
  "",
].join("\n");

describe("a skill's description and instructions, apart and back", () => {
  it("#3651: splits the front matter's description from the instructions, quoted or not", () => {
    expect(splitSkill(FILE)).toEqual({
      description: "Read the harbour's tide table",
      body: "1. Open the tide table.\n",
    });
    expect(splitSkill('---\ndescription: "Say \\"hi\\": now"\n---\nText').description).toBe(
      'Say "hi": now',
    );
    expect(splitSkill("---\ndescription: Plain words\n---\n").description).toBe("Plain words");
    expect(splitSkill("---\ndescription: >\n  Two\n  lines\nname: x\n---\n").description).toBe(
      "Two lines",
    );
    expect(splitSkill("description: not front matter\n")).toEqual({
      description: "",
      body: "description: not front matter\n",
    });
  });

  it("#3651: saving writes both back and keeps every other front matter line as it was", () => {
    const saved = joinSkill(FILE, "tide-table", {
      description: "Read the river's tides",
      body: "1. Open the tide table.\n2. Say when the next high tide is.",
    });
    expect(saved).toBe(
      [
        "---",
        "name: tide-table",
        'description: "Read the river\'s tides"',
        "allowed-tools: Read, Grep",
        "metadata:",
        "  owner: harbour",
        "---",
        "",
        "1. Open the tide table.",
        "2. Say when the next high tide is.",
        "",
      ].join("\n"),
    );
    // Unchanged, the file reads back as the same parts.
    const parts = splitSkill(saved);
    expect(splitSkill(joinSkill(saved, "tide-table", parts))).toEqual(parts);
    // A description that went on over indented lines is replaced whole.
    expect(
      joinSkill("---\ndescription: >\n  Two\n  lines\nname: x\n---\nBody\n", "x", {
        description: "One",
        body: "Body",
      }),
    ).toBe('---\ndescription: "One"\nname: x\n---\n\nBody\n');
  });

  it("#3651: a file with no front matter gets one, with its name, once it has a description", () => {
    expect(joinSkill("Steps.\n", "notes", { description: "", body: "Steps." })).toBe("Steps.\n");
    expect(joinSkill("Steps.\n", "notes", { description: "Take notes", body: "Steps." })).toBe(
      '---\nname: notes\ndescription: "Take notes"\n---\n\nSteps.\n',
    );
  });
});
