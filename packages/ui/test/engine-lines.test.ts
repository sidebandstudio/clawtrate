// The words of the engine's lines, for any screen: each kind the conversation draws, and nothing
// for one it doesn't know. A plain module, which the phone imports too.
import { readFileSync } from "node:fs";
import type { EngineLine } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { engineLineWords, runsOnUndoWords } from "../src/engine-lines.ts";

const said = (line: EngineLine, working = false) => {
  const words = engineLineWords(line, "Ada", working, "ada");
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

  it("#4093: says a bot's move to another model, its Undo, and a subscription it checked", () => {
    const side = {
      agent: "codex",
      subscriptionId: "codex",
      subscription: null,
      modelId: null,
      model: null,
      effort: null,
    } as const;
    const moved = {
      kind: "runs-on-changed",
      botId: "ada",
      changeId: "c1",
      bot: "Ada",
      from: side,
      to: {
        ...side,
        agent: "claude",
        subscriptionId: "work",
        subscription: "Work",
        modelId: "opus",
        model: "Opus",
      },
      undone: false,
    } as const;
    expect(said(moved)).toBe("Ada moved itself to Opus on Claude Code (Work).");
    expect(engineLineWords(moved, "Bo", false, "bo")?.before).toBe(
      "Bo moved Ada to Opus on Claude Code (Work).",
    );
    expect(said(moved, true)).toBe("Putting back Codex…");
    expect(said({ ...moved, undone: true })).toBe("Ada moved back to Codex.");
    expect(engineLineWords({ ...moved, undone: true }, "Bo", false, "bo")?.before).toBe(
      "Bo moved Ada back to Codex.",
    );
    expect(runsOnUndoWords(moved)).toBe("Undo: back to Codex");
    // Where a model was chosen, Undo and the undone line name it.
    const chosen = { ...moved, from: { ...side, modelId: "gpt-5", model: "GPT-5" } };
    expect(runsOnUndoWords(chosen)).toBe("Undo: back to GPT-5 on Codex");
    expect(said({ ...chosen, undone: true })).toBe("Ada moved back to GPT-5 on Codex.");
    const checked = {
      kind: "subscription-checked",
      check: "signed-in",
      agent: "claude",
      subscription: null,
      models: 1,
    } as const;
    expect(said(checked)).toBe("Ada added Claude Code: signed in, 1 model listed.");
    expect(
      said({ ...checked, check: "models", agent: "codex", subscription: "Work", models: 0 }),
    ).toBe("Ada read the models for Codex (Work) again: 0 models listed.");
  });

  it("#4093: a bot's move says who moved whom by the bots' ids, so a rename since changes nothing", () => {
    const side = {
      agent: "codex",
      subscriptionId: "codex",
      subscription: null,
      modelId: null,
      model: null,
      effort: null,
    } as const;
    // Ada moved herself, and has been renamed Nova since: the line still keeps "Ada".
    const moved = {
      kind: "runs-on-changed",
      botId: "ada",
      changeId: "c1",
      bot: "Ada",
      from: side,
      to: { ...side, agent: "claude", subscriptionId: "claude", modelId: "opus", model: "Opus" },
      undone: false,
    } as const;
    const words = (line: EngineLine, bot: string, botId?: string) =>
      engineLineWords(line, bot, false, botId)?.before;
    expect(words(moved, "Nova", "ada")).toBe("Nova moved itself to Opus on Claude Code.");
    expect(words({ ...moved, undone: true }, "Nova", "ada")).toBe("Nova moved back to Codex.");
    // Another bot that took the old name is another bot.
    expect(words(moved, "Ada", "ada-2")).toBe("Ada moved Ada to Opus on Claude Code.");
    expect(words({ ...moved, undone: true }, "Ada", "ada-2")).toBe("Ada moved Ada back to Codex.");
    // Without the task's bot's id, the line has no words rather than a guess.
    expect(words(moved, "Nova")).toBeUndefined();
  });

  it("gives nothing for a kind it doesn't know", () => {
    expect(engineLineWords({ kind: "made-up" } as unknown as EngineLine, "Ada")).toBeNull();
  });

  it("is plain enough for the phone: no React, no DOM, no declare fields", () => {
    const source = readFileSync(new URL("../src/engine-lines.ts", import.meta.url), "utf8");
    const imports = source.match(/^import .*$/gm) ?? [];
    expect(imports).toEqual([
      'import type { EngineLine, RunsOnSide } from "@clawtrate/core";',
      'import { blockedWords } from "./bots/rule-words.ts";',
      'import { ENGINE_AGENT_NAMES } from "./bots/words.ts";',
    ]);
    expect(source).not.toMatch(/\b(document|window|declare)\b/);
    for (const file of ["../src/bots/rule-words.ts", "../src/bots/words.ts"]) {
      const words = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(words, file).not.toMatch(/\b(document|window|declare|react)\b/);
    }
  });
});
