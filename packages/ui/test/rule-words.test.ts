// The words of a bot's rules, which the Mac and the iPhone both show: titles, statuses, how to make
// a rule hold, what can be added, and the chat's row for a blocked call.
import { describe, expect, it } from "vitest";
import { RULES_ENFORCED } from "../../agents/src/rules.ts";
import { engineLineWords } from "../src/engine-lines.ts";
import {
  blockedWords,
  ruleChoices,
  ruleRows,
  RULES_AGENTS,
  rulesOffered,
  rulesSummary,
  ruleTitle,
  statusWord,
  withOnlyFiles,
  withRule,
} from "../src/bots/rule-words.ts";

const STUDY = {
  deny: ["mcp__mail__send", "mcp__course__submit_assignment", "shell"],
  writeOnly: ["habits.md"],
  status: {
    deny: {
      mcp__mail__send: "enforced",
      mcp__course__submit_assignment: "enforced",
      shell: "enforced",
    },
    writeOnly: "enforced",
  },
};

describe("#3548: a bot's rules in words", () => {
  it("#3548: names each rule plainly, never by its raw id", () => {
    expect(ruleTitle("shell")).toBe("No shell");
    expect(ruleTitle("web")).toBe("No web");
    expect(ruleTitle("mcp__mail")).toBe("No mail");
    expect(ruleTitle("mcp__course__submit_assignment")).toBe("No course: submit assignment");
    expect(ruleTitle("Write")).toBe("No Write");
  });

  it("#3548: says Enforced, Bypassable or Not enforced on the bot's program", () => {
    expect(statusWord("enforced", "claude")).toBe("Enforced");
    expect(statusWord("bypassable", "claude")).toBe("Bypassable");
    expect(statusWord("not-enforced", "codex")).toBe("Not enforced on Codex");
    expect(statusWord("not-enforced", "opencode")).toBe("Not enforced on OpenCode");
  });

  it("#3548: lists a study bot's rules as enforced once its files are limited and the shell is off", () => {
    const rows = ruleRows(STUDY, "claude", "Tutor");
    expect(
      rows.map(({ title, detail, statusWord, hint }) => ({ title, detail, statusWord, hint })),
    ).toEqual([
      {
        title: "No mail: send",
        detail: "Can't use mail's send.",
        statusWord: "Enforced",
        hint: null,
      },
      {
        title: "No course: submit assignment",
        detail: "Can't use course's submit assignment.",
        statusWord: "Enforced",
        hint: null,
      },
      { title: "No shell", detail: "Can't run commands.", statusWord: "Enforced", hint: null },
      { title: "Only these files", detail: "habits.md", statusWord: "Enforced", hint: null },
    ]);
    expect(rows[0]?.without).toEqual({
      deny: ["mcp__course__submit_assignment", "shell"],
      writeOnly: ["habits.md"],
    });
    expect(rows[3]?.without).toEqual({ deny: STUDY.deny });
    expect(rulesSummary(STUDY)).toBe("4 rules, enforced");
  });

  it("#3548: gives a bypassable rule one line steering to Only these files and No shell", () => {
    const open = {
      deny: ["mcp__mail__send"],
      status: { deny: { mcp__mail__send: "bypassable" } },
    };
    expect(ruleRows(open, "claude", "Tutor")[0]?.hint).toBe(
      "Holds once Tutor has Only these files and No shell.",
    );
    const files = {
      ...open,
      writeOnly: ["habits.md"],
      status: { ...open.status, writeOnly: "bypassable" },
    };
    expect(ruleRows(files, "claude", "Tutor").map((row) => row.hint)).toEqual([
      "Holds once Tutor has No shell too.",
      "Holds once Tutor has No shell too.",
    ]);
    const shell = { deny: ["shell"], status: { deny: { shell: "bypassable" } } };
    expect(ruleRows(shell, "claude", "Tutor")[0]?.hint).toBe(
      "Holds once Tutor has Only these files.",
    );
    expect(rulesSummary(open)).toBe("1 rule, bypassable");
  });

  it("#3548: says a bot whose program can't hold a rule doesn't run", () => {
    const codex = {
      deny: ["mcp__mail__send", "shell"],
      status: { deny: { mcp__mail__send: "not-enforced", shell: "bypassable" } },
    };
    const rows = ruleRows(codex, "codex", "Tutor");
    expect(rows.map((row) => [row.statusWord, row.tone, row.hint])).toEqual([
      ["Not enforced on Codex", "bad", "Tutor won't run while this rule is set."],
      [
        "Bypassable",
        "warn",
        "Codex can't limit which files Tutor changes, so this can be got around.",
      ],
    ]);
    expect(rulesSummary(codex)).toBe("2 rules, not all enforced");
    expect(rulesSummary(undefined)).toBe("None");
    expect(
      ruleRows({ deny: ["shell"], status: { deny: { shell: "enforced" } } }, "claude", "T")[0]
        ?.without,
    ).toBeNull();
  });

  it("#3548: offers no shell and no web always, then the tool servers and tools the bot's agent reported", () => {
    expect(ruleChoices({}).map((each) => each.title)).toEqual(["No shell", "No web"]);
    const tools = ["Bash", "Read", "mcp__mail__send", "mcp__mail__read", "mcp__course", "Write"];
    expect(
      ruleChoices({
        tools,
        rules: { deny: ["shell", "mcp__mail__send"], status: { deny: {} } },
      }).map((each) => each.pattern),
    ).toEqual(["web", "mcp__course", "mcp__mail", "mcp__mail__read"]);
  });

  it("#3548: adds a rule and sets the only files, keeping the rest", () => {
    expect(withRule(undefined, "shell")).toEqual({ deny: ["shell"] });
    expect(withRule(STUDY, "web")).toEqual({
      deny: [...STUDY.deny, "web"],
      writeOnly: ["habits.md"],
    });
    expect(withOnlyFiles(undefined, [])).toEqual({ deny: [], writeOnly: [] });
    expect(withOnlyFiles(STUDY, ["notes"])).toEqual({ deny: STUDY.deny, writeOnly: ["notes"] });
  });

  it("#3548: draws a blocked call as one row in plain words, on any screen", () => {
    expect(blockedWords("using mail's send", "no mcp__mail__send")).toBe(
      "Blocked: using mail's send. Rule: No mail: send.",
    );
    expect(blockedWords("running commands", "no shell")).toBe(
      "Blocked: running commands. Rule: No shell.",
    );
    expect(blockedWords("changing plan.md", "only habits.md")).toBe(
      "Blocked: changing plan.md. Rule: Only these files: habits.md.",
    );
    expect(blockedWords("changing files", "no file changes")).toBe(
      "Blocked: changing files. Rule: No file changes.",
    );
    expect(
      engineLineWords(
        {
          kind: "blocked",
          what: "using course's submit_assignment",
          rule: "no mcp__course__submit_assignment",
        },
        "Tutor",
      ),
    ).toEqual({
      before: "Blocked: using course's submit assignment. Rule: No course: submit assignment.",
      path: null,
      after: "",
    });
  });

  it("#3548: offers Rules only on an agent the engine can hold a rule on, or to a bot that has rules", () => {
    expect([...RULES_AGENTS].sort()).toEqual(Object.keys(RULES_ENFORCED).sort());
    expect(rulesOffered({}, "claude")).toBe(true);
    expect(rulesOffered({}, "codex")).toBe(true);
    expect(rulesOffered({}, "copilot")).toBe(false);
    expect(rulesOffered({}, null)).toBe(false);
    expect(
      rulesOffered(
        { rules: { deny: ["shell"], status: { deny: { shell: "not-enforced" } } } },
        "copilot",
      ),
    ).toBe(true);
  });
});
