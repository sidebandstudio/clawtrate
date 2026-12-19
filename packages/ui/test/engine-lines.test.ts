// The words of the engine's lines, for any screen: each kind the conversation draws, and nothing
// for one it doesn't know. A plain module, which the phone imports too.
import { readFileSync } from "node:fs";
import type { EngineLine } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { engineLineWords } from "../src/engine-lines.ts";

const said = (line: EngineLine, working = false) => {
  const words = engineLineWords(line, "Ada", working);
  return words && `${words.before}${words.path === null ? "" : `[${words.path}]`}${words.after}`;
};

const made = {
  kind: "bot-made",
  botId: "scout",
  name: "Scout",
  makeId: "m1",
  job: "Finds flights.",
  jobCut: false,
  undone: false,
} as const;
const renamed = {
  kind: "bot-renamed",
  botId: "ada",
  renameId: "r1",
  from: "Ada",
  to: "Bea",
  undone: false,
} as const;

describe("the words of the engine's lines", () => {
  it("says a skill wasn't set up, the path apart", () => {
    expect(said({ kind: "skill-left", reason: "place", name: null, path: ".agents/skills" })).toBe(
      "Ada's skills couldn't be set up in [.agents/skills].",
    );
    expect(
      said({ kind: "skill-left", reason: "in-the-way", name: "plan", path: ".claude/skills/plan" }),
    ).toBe(
      'The skill "plan" isn\'t set up: something at [.claude/skills/plan] is in the way. It was left as it is.',
    );
    expect(
      said({ kind: "skill-left", reason: "in-the-way", name: null, path: ".claude/skills/x" }),
    ).toBe(
      "A skill isn't set up: something at [.claude/skills/x] is in the way. It was left as it is.",
    );
    expect(said({ kind: "skills-left", count: 3 })).toBe("3 more couldn't be set up.");
  });

  it("says a bot made a bot, while it is removed, and once it is", () => {
    expect(said(made)).toBe("Ada made Scout.");
    expect(said(made, true)).toBe("Removing Scout…");
    expect(said({ ...made, undone: true })).toBe("Scout was removed.");
  });

  it("says a bot renamed itself, while its name is put back, and once it is", () => {
    expect(said(renamed)).toBe("Ada renamed itself to Bea.");
    expect(said(renamed, true)).toBe("Putting back Ada…");
    expect(said({ ...renamed, undone: true })).toBe("Back to Ada.");
  });

  it("#3190: says the bot can't use Clawtrate's tools, naming the program and what to change", () => {
    expect(said({ kind: "tools-shadowed", agent: "claude" })).toBe(
      "Ada can't use Clawtrate's tools: Claude Code has another tool server named “clawtrate”. " +
        "Rename or remove that server in Claude Code's settings.",
    );
    expect(said({ kind: "tools-shadowed", agent: "codex" })).toBe(
      "Ada can't use Clawtrate's tools: Codex has another tool server named “clawtrate”. " +
        "Rename or remove that server in Codex's settings.",
    );
    // A program it can't name gives no line.
    expect(said({ kind: "tools-shadowed", agent: "kiro" } as unknown as EngineLine)).toBeNull();
  });

  it("gives nothing for a kind it doesn't know", () => {
    expect(engineLineWords({ kind: "made-up" } as unknown as EngineLine, "Ada")).toBeNull();
  });

  it("is plain enough for the phone: no React, no DOM, no declare fields", () => {
    const source = readFileSync(new URL("../src/engine-lines.ts", import.meta.url), "utf8");
    const imports = source.match(/^import .*$/gm) ?? [];
    expect(imports).toEqual([
      'import type { EngineLine } from "@clawtrate/core";',
      'import { blockedWords } from "./bots/rule-words.ts";',
    ]);
    expect(source).not.toMatch(/\b(document|window|declare)\b/);
    const rules = readFileSync(new URL("../src/bots/rule-words.ts", import.meta.url), "utf8");
    expect(rules).not.toMatch(/\b(document|window|declare|react)\b/);
  });
});
