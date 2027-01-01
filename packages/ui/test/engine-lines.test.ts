// The words of the engine's lines, for any screen: each kind the conversation draws, and nothing
// for one it doesn't know. A plain module, which the phone imports too.
import { readFileSync } from "node:fs";
import type { EngineLine } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { MAC_LEVEL_WORDS } from "../../engine/src/bots/mac-level.ts";
import { engineLineWords, runsOnUndoWords, settingJobWords } from "../src/engine-lines.ts";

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

  it("#3873: says of which bot a bot made a copy", () => {
    const copy = { ...made, name: "Kit copy", job: "A copy of Kit", copyOf: "Kit" };
    expect(said(copy)).toBe("Ada made a copy of Kit, called Kit copy.");
    expect(said({ ...copy, undone: true })).toBe("Kit copy was removed.");
  });

  it("says a bot renamed itself, while its name is put back, and once it is", () => {
    expect(said(renamed)).toBe("Ada renamed itself to Bea.");
    expect(said(renamed, true)).toBe("Putting back Ada…");
    expect(said({ ...renamed, undone: true })).toBe("Back to Ada.");
  });

  it("#2531: says where the bot moved here from, how it works, and what of it is on", () => {
    const moved = { kind: "bot-moved", botId: "ada", permissions: "ask", routines: 0 } as const;
    const here = "Ada moved here from MacBook, and keeps working there.";
    const from = "MacBook";
    expect(said({ ...moved, from, rules: true, routines: 2 })).toBe(
      `${here} It asks before changes, has rules of its own, and 2 of its routines are on.`,
    );
    expect(said({ ...moved, from, routines: 1 })).toBe(
      `${here} It asks before changes, and one of its routines is on.`,
    );
    expect(said({ ...moved, from })).toBe(`${here} It asks before changes.`);
    expect(said({ ...moved, from, rules: true })).toBe(
      `${here} It asks before changes and has rules of its own.`,
    );
    expect(said({ ...moved, from, permissions: "full", routines: 1 })).toBe(
      `${here} It works without asking, and one of its routines is on.`,
    );
    expect(said(moved)).toBe("Ada moved here. It asks before changes.");
  });

  it("says that the runs of a bot that moved here don't start yet, why, and what whoever reads it can do", () => {
    const here = { kind: "bot-moved", botId: "ada", permissions: "ask", routines: 0 } as const;
    const moved = { ...here, notYet: "OpenCode" };
    const why =
      "Ada moved here. It asks before changes. Ada's runs don't start yet, because asking before changes doesn't work with OpenCode on Windows.";
    expect(said(moved)).toBe(`${why} Choose another agent for Ada, or give Ada full access.`);
    expect(said({ ...moved, limited: true })).toBe(`${why} Choose another agent for Ada.`);
    const others = { ...moved, others: true } as const;
    expect(said(others)).toBe(
      `${why} A Manager or the owner can choose another agent for Ada or give Ada full access.`,
    );
    expect(said({ ...others, limited: true })).toBe(
      `${why} A Manager or the owner can choose another agent for Ada.`,
    );
  });

  it("#2990: says of a bot that moved here on an agent that decides when it asks that it does, with its rules and routines", () => {
    const moved = { kind: "bot-moved", botId: "ada", decides: "Kiro", routines: 0 } as const;
    const decides = "Kiro decides by itself when it asks.";
    for (const permissions of ["ask", "full"] as const) {
      const on = { ...moved, permissions };
      expect(said(on)).toBe(`Ada moved here. ${decides}`);
      expect(said({ ...on, from: "MacBook", rules: true, routines: 2 })).toBe(
        `Ada moved here from MacBook, and keeps working there. ${decides} Ada has rules of its own, and 2 of Ada's routines are on.`,
      );
      expect(said({ ...on, rules: true })).toBe(
        `Ada moved here. ${decides} Ada has rules of its own.`,
      );
      expect(said({ ...on, routines: 1 })).toBe(
        `Ada moved here. ${decides} One of Ada's routines is on.`,
      );
    }
  });

  it("#3190: says the bot can't use Clawtrate's tools, naming the program and what to change", () => {
    expect(said({ kind: "tools-shadowed", agent: "claude" })).toBe(
      "Ada can't use Clawtrate's tools. Rename the other tool server called “clawtrate” in Claude Code.",
    );
    expect(said({ kind: "tools-shadowed", agent: "codex" })).toBe(
      "Ada can't use Clawtrate's tools. Rename the other tool server called “clawtrate” in Codex.",
    );
    // A program it can't name gives no line.
    expect(said({ kind: "tools-shadowed", agent: "kiro" } as unknown as EngineLine)).toBeNull();
  });

  it("#5080: says that the connected tools a bot's folder brings stay off while it asks first", () => {
    expect(said({ kind: "folder-tools-off" })).toBe(
      "Ada's folder brings connected tools of its own. They stay off while Ada asks first.",
    );
  });

  it("#5080: says that a bot asks about every command, or works without its folder's settings", () => {
    expect(said({ kind: "folder-asks-each" })).toBe(
      "Ada asks about every command, because its folder has Claude Code settings of its own.",
    );
    const words =
      "Ada's folder has Claude Code settings that don't go with Ask before changes. Ada works without them";
    for (const [missing, then] of [
      [[], "."],
      [["helpers"], ", and without the folder's helpers."],
      [["tools"], ", and without the folder's connected tools."],
      [["helpers", "commands"], ", and without the folder's helpers and commands."],
      [
        ["helpers", "commands", "tools", "plugins"],
        ", and without the folder's helpers, commands, connected tools and plugins.",
      ],
    ] as const)
      expect(said({ kind: "folder-settings-off", missing })).toBe(`${words}${then}`);
    for (const [missing, skills, then] of [
      [[], "some", "some of the folder's skills"],
      [[], "all", "the folder's skills"],
      [["tools"], "some", "the folder's connected tools and some of its skills"],
      [["helpers", "commands"], "some", "the folder's helpers, commands and some of its skills"],
      [["helpers", "commands"], "all", "the folder's helpers, commands and skills"],
    ] as const)
      expect(said({ kind: "folder-settings-off", missing, skills })).toBe(
        `${words}, and without ${then}.`,
      );
    // A newer engine's word it doesn't know is left out.
    const newer = { kind: "folder-settings-off", missing: [], skills: "few" };
    expect(said(newer as unknown as EngineLine)).toBe(`${words}.`);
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
    expect(said(moved)).toBe("Ada moved itself to Opus on your Claude plan\u00a0·\u00a0Work.");
    expect(engineLineWords(moved, "Bo", false, "bo")?.before).toBe(
      "Bo moved Ada to Opus on your Claude plan\u00a0·\u00a0Work.",
    );
    expect(said(moved, true)).toBe("Putting back your ChatGPT plan…");
    expect(said({ ...moved, undone: true })).toBe("Ada moved back to your ChatGPT plan.");
    expect(engineLineWords({ ...moved, undone: true }, "Bo", false, "bo")?.before).toBe(
      "Bo moved Ada back to your ChatGPT plan.",
    );
    expect(runsOnUndoWords(moved)).toBe("Undo: back to your ChatGPT plan");
    // Where a model was chosen, Undo and the undone line name it.
    const chosen = { ...moved, from: { ...side, modelId: "gpt-5", model: "GPT-5" } };
    expect(runsOnUndoWords(chosen)).toBe("Undo: back to GPT-5 on your ChatGPT plan");
    expect(said({ ...chosen, undone: true })).toBe("Ada moved back to GPT-5 on your ChatGPT plan.");
    const checked = {
      kind: "subscription-checked",
      check: "signed-in",
      agent: "claude",
      subscription: null,
      models: 1,
    } as const;
    // The person signed in, not the bot: the line names only the subscription.
    expect(said(checked)).toBe("Your Claude plan is signed in. 1 model available.");
    expect(said({ ...checked, agent: "codex", models: 5 })).toBe(
      "Your ChatGPT plan is signed in. 5 models available.",
    );
    expect(said({ ...checked, models: 0 })).toBe("Your Claude plan is signed in.");
    expect(
      said({ ...checked, check: "models", agent: "codex", subscription: "Work", models: 0 }),
    ).toBe("Ada read the models for your ChatGPT plan\u00a0·\u00a0Work again: 0 models listed.");
  });

  it("#4425: a move, its Undo, models read again and a sign-in name the subscription as Settings does", () => {
    // What the line keeps is all it reads, so it says the same once its subscription is gone.
    const side = { agent: "codex", subscriptionId: "codex", modelId: null, model: null };
    const moved = {
      kind: "runs-on-changed",
      botId: "ada",
      changeId: "c1",
      bot: "Ada",
      from: { ...side, subscription: "Plus", effort: null },
      to: { ...side, subscriptionId: "s1", subscription: "Work", effort: null },
      undone: false,
    } as const;
    const plus = "ChatGPT plan\u00a0·\u00a0Plus";
    const work = "ChatGPT plan\u00a0·\u00a0Work";
    expect(said(moved)).toBe(
      `Ada moved itself to your ${work}, and now uses the model Codex picks.`,
    );
    expect(runsOnUndoWords(moved)).toBe(`Undo: back to your ${plus}`);
    expect(said(moved, true)).toBe(`Putting back your ${plus}…`);
    expect(said({ ...moved, undone: true })).toBe(`Ada moved back to your ${plus}.`);
    const checked = { kind: "subscription-checked", agent: "codex", models: 2 } as const;
    // At the sentence's start its capital, inside it a small letter.
    expect(said({ ...checked, check: "signed-in", subscription: "Work" })).toBe(
      `Your ${work} is signed in. 2 models available.`,
    );
    expect(said({ ...checked, check: "models", subscription: "Work" })).toBe(
      `Ada read the models for your ${work} again: 2 models listed.`,
    );
    // An agent with no plan of its own name goes by its program's.
    expect(
      said({ ...checked, agent: "opencode", check: "models", subscription: null, models: 1 }),
    ).toBe("Ada read the models for OpenCode again: 1 model listed.");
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
    expect(words(moved, "Nova", "ada")).toBe("Nova moved itself to Opus on your Claude plan.");
    expect(words({ ...moved, undone: true }, "Nova", "ada")).toBe(
      "Nova moved back to your ChatGPT plan.",
    );
    // Another bot that took the old name is another bot.
    expect(words(moved, "Ada", "ada-2")).toBe("Ada moved Ada to Opus on your Claude plan.");
    expect(words({ ...moved, undone: true }, "Ada", "ada-2")).toBe(
      "Ada moved Ada back to your ChatGPT plan.",
    );
    // Without the task's bot's id, the line has no words rather than a guess.
    expect(words(moved, "Nova")).toBeUndefined();
  });

  it("#4119: says a bot added a named subscription, while Undo removes it, and once it is removed", () => {
    const added = {
      kind: "subscription-added",
      subscriptionId: "s1",
      addId: "a1",
      agent: "codex",
      name: "Work",
      undone: false,
    } as const;
    expect(said(added)).toBe("Ada added your ChatGPT plan\u00a0·\u00a0Work.");
    expect(said(added, true)).toBe("Removing your ChatGPT plan\u00a0·\u00a0Work…");
    expect(said({ ...added, undone: true })).toBe(
      "Your ChatGPT plan\u00a0·\u00a0Work was removed.",
    );
    expect(said({ ...added, agent: "claude" })).toBe(
      "Ada added your Claude plan\u00a0·\u00a0Work.",
    );
  });

  it("#4094: says a bot changed its own job or instructions or turned on Ask before changes, while Undo runs, and once undone", () => {
    const change = { kind: "bot-setting-changed", botId: "ada", changeId: "c1", undone: false };
    const job = { ...change, setting: "job", job: "Plans hikes.", jobCut: false };
    const instructions = { ...change, setting: "instructions" };
    const on = { ...change, setting: "asking" };
    const lines = [job, instructions, on] as EngineLine[];
    expect(lines.map((line) => said(line))).toEqual([
      "Ada changed its job.",
      "Ada changed its instructions.",
      "Ada turned on Ask before changes.",
    ]);
    expect(lines.map((line) => said(line, true))).toEqual([
      "Putting back Ada's earlier job…",
      "Putting back Ada's earlier instructions…",
      "Turning Ask before changes off…",
    ]);
    expect(lines.map((line) => said({ ...line, undone: true } as EngineLine))).toEqual([
      "Ada's earlier job is back.",
      "Ada's earlier instructions are back.",
      "Ask before changes is off again.",
    ]);
    const cut = { ...job, job: "Plans hikes", jobCut: true } as const;
    expect(settingJobWords(job as Extract<EngineLine, { kind: "bot-setting-changed" }>)).toBe(
      "“Plans hikes.”",
    );
    expect(settingJobWords(cut as Extract<EngineLine, { kind: "bot-setting-changed" }>)).toBe(
      "“Plans hikes…”",
    );
    expect(
      settingJobWords(instructions as Extract<EngineLine, { kind: "bot-setting-changed" }>),
    ).toBeNull();
  });

  it("#4657: says a bot changed itself to View only, while Undo runs, and once undone", () => {
    const line = { kind: "mac-view-only", botId: "ada", changeId: "c1", undone: false } as const;
    expect(said(line)).toBe("Ada changed itself to View only in Computer use.");
    expect(said(line)).toBe(MAC_LEVEL_WORDS.line("Ada"));
    expect(said(line, true)).toBe("Putting back View and control for Ada…");
    expect(said({ ...line, undone: true })).toBe(
      "Ada is back to View and control in Computer use.",
    );
  });

  it("#3873: says a bot changed how hard it thinks or turned off fast mode, while Undo runs, and once undone, in the effort menu's names", () => {
    const change = { kind: "run-setting-changed", botId: "pip", changeId: "c1", undone: false };
    const effort = { ...change, setting: "effort", from: "medium", to: "high" };
    const fast = { ...change, setting: "fast" };
    const lines = [effort, fast] as EngineLine[];
    const words = (line: EngineLine, working = false) =>
      engineLineWords(line, "Pip", working)?.before;
    expect(lines.map((line) => words(line))).toEqual([
      "Pip changed how hard it thinks from Medium to High.",
      "Pip turned off fast mode.",
    ]);
    expect(lines.map((line) => words(line, true))).toEqual([
      "Putting back how hard Pip thinks…",
      "Turning fast mode back on…",
    ]);
    expect(lines.map((line) => words({ ...line, undone: true } as EngineLine))).toEqual([
      "Pip thinks at Medium again.",
      "Fast mode is on again.",
    ]);
    // A level the engine lists by its own id is named as the effort menu names it.
    expect(words({ ...effort, from: "xhigh", to: "low" } as EngineLine)).toBe(
      "Pip changed how hard it thinks from Xhigh to Low.",
    );
  });

  it("#4240: an undone change of how hard a bot thinks names the level that applies since, or none where its model offers none", () => {
    const line = {
      kind: "run-setting-changed",
      botId: "pip",
      changeId: "c1",
      setting: "effort",
      to: "high",
      undone: true,
    };
    const words = (each: object) => engineLineWords(each as EngineLine, "Pip")?.before;
    expect(words({ ...line, from: "low" })).toBe("Pip thinks at Low again.");
    expect(words(line)).toBe("How hard Pip thinks is back as it was.");
  });

  it("#3617: says whose words ended the use of the owner's accounts, and of a phone nobody marked, where to mark it", () => {
    expect(said({ kind: "accounts-ended", name: "Noor" })).toBe(
      "Noor wrote here, so this chat can't use the owner's connected accounts any more. A new chat can.",
    );
    expect(said({ kind: "accounts-ended", answered: true })).toBe(
      "Someone else answered here, so this chat can't use the owner's connected accounts any more. A new chat can.",
    );
    const line = { kind: "accounts-ended", device: "Phone", mark: "can" } as const;
    expect(engineLineWords(line, "Otto", false, "otto", "this Mac")?.before).toBe(
      "Phone isn't marked as yours, so Otto can't use your connected accounts in this chat. Mark it on this Mac, then start a new chat.",
    );
    expect(said(line)).toMatch(/ Mark it on your computer, then start a new chat\.$/);
    expect(said({ kind: "accounts-ended", device: "Phone", works: "marked" })).toMatch(
      / in this chat\. Start a new chat on a device that's marked as yours\.$/,
    );
    expect(said({ ...line, mark: "done" })).toMatch(
      /^This chat has messages from before Phone was marked as yours, .+ here\. Start a new chat\.$/,
    );
  });

  it("#9081: connected accounts still point to a marked device when there is one", () => {
    const line = { kind: "accounts-ended", device: "Laptop" } as const;
    const said = (works?: "marked") =>
      engineLineWords({ ...line, ...(works && { works }) }, "Ada", false, undefined, "Studio", true)
        ?.before;
    expect(said()).toBe(
      "Laptop isn't marked as yours, so Ada can't use your connected accounts in this chat. No device can be marked as yours on Studio yet.",
    );
    expect(said("marked")).toMatch(/Start a new chat on a device that's marked as yours\.$/);
  });

  it("gives nothing for a kind it doesn't know", () => {
    expect(engineLineWords({ kind: "made-up" } as unknown as EngineLine, "Ada")).toBeNull();
  });

  it("is plain enough for the phone: no React, no DOM, no declare fields", () => {
    const source = readFileSync(new URL("../src/engine-lines.ts", import.meta.url), "utf8");
    const imports = source
      .match(/^import [^;]+;/gm)
      ?.map((line) => line.replace(/\s+/g, " ").replace(", }", " }"));
    expect(imports).toEqual([
      'import { nameInWords, noDeviceMarkWords, type EngineLine, type LimitLowered, type RunsOnSide } from "@clawtrate/core";',
      'import { askingTurnedOffWords } from "./cards/stop-asking-words.ts";',
      'import { botMovedLine } from "@clawtrate/engine/ask-words";',
      'import { subscriptionNameOf, type NamePlace } from "@clawtrate/engine/subscription-name";',
      'import { botChangedWords } from "./bots/changed-words.ts";',
      'import { blockedWords } from "./bots/rule-words.ts";',
      'import { ENGINE_AGENT_NAMES, levelWord } from "./bots/words.ts";',
    ]);
    expect(source).not.toMatch(/\b(document|window|declare)\b/);
    for (const file of [
      "../src/bots/changed-words.ts",
      "../src/bots/rule-words.ts",
      "../src/bots/words.ts",
      "../src/cards/stop-asking-words.ts",
      "../../engine/src/bots/ask-words.ts",
      "../../engine/src/wire/subscription-name.ts",
    ]) {
      const words = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(words, file).not.toMatch(/\b(document|window|declare|react)\b/);
    }
  });
});
