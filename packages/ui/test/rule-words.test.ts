// The words of a bot's rules, which the Mac and the iPhone both show: titles, statuses, how to make
// a rule hold, what can be added, and the chat's row for a blocked call.
import { describe, expect, it } from "vitest";
import { RULES_ENFORCED } from "../../agents/src/rules.ts";
import { engineLineWords } from "../src/engine-lines.ts";
import {
  allowedLead,
  allowedPageLead,
  allowedRemoved,
  allowedRow,
  alwaysAllowedLine,
  blockedWords,
  neverAskWords,
  ruleChoices,
  ruleDetail,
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
  it("#3775: names each rule by what the bot can't do, never by its raw id", () => {
    expect(ruleTitle("shell")).toBe("Can't run programs on this computer");
    expect(ruleTitle("web")).toBe("Can't browse the web");
    expect(ruleTitle("mcp__mail")).toBe("Can't use mail");
    expect(ruleTitle("mcp__course__submit_assignment")).toBe(
      "Can't use course to submit assignment",
    );
    expect(ruleTitle("Write")).toBe("Can't use Write");
    expect(["shell", "web", "mcp__mail", "mcp__mail__read_inbox", "Write"].map(ruleDetail)).toEqual(
      [
        "Blocks commands and scripts.",
        "Blocks web searches, opening pages and its other tools that go online.",
        "Blocks all of mail's tools.",
        "Blocks mail's read inbox tool.",
        "Blocks its Write tool.",
      ],
    );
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
        title: "Can't use mail to send",
        detail: "Blocks mail's send tool.",
        statusWord: "Enforced",
        hint: null,
      },
      {
        title: "Can't use course to submit assignment",
        detail: "Blocks course's submit assignment tool.",
        statusWord: "Enforced",
        hint: null,
      },
      {
        title: "Can't run programs on this computer",
        detail: "Blocks commands and scripts.",
        statusWord: "Enforced",
        hint: null,
      },
      { title: "Only these files", detail: "habits.md", statusWord: "Enforced", hint: null },
    ]);
    expect(rows[0]?.without).toEqual({
      deny: ["mcp__course__submit_assignment", "shell"],
      writeOnly: ["habits.md"],
    });
    expect(rows[3]?.without).toEqual({ deny: STUDY.deny });
    expect(rulesSummary(STUDY)).toBe("4 rules, enforced");
  });

  it("#3775: gives a bypassable rule one line steering to Only these files and no programs", () => {
    const open = {
      deny: ["mcp__mail__send"],
      status: { deny: { mcp__mail__send: "bypassable" } },
    };
    expect(ruleRows(open, "claude", "Tutor")[0]?.hint).toBe(
      "Holds once Tutor has Only these files and can't run programs.",
    );
    const files = {
      ...open,
      writeOnly: ["habits.md"],
      status: { ...open.status, writeOnly: "bypassable" },
    };
    expect(ruleRows(files, "claude", "Tutor").map((row) => row.hint)).toEqual([
      "Holds once Tutor can't run programs too.",
      "Holds once Tutor can't run programs too.",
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

  it("#3548: offers programs and the web always, then the tool servers and tools the bot's agent reported", () => {
    expect(ruleChoices({}).map((each) => each.title)).toEqual([
      "Can't run programs on this computer",
      "Can't browse the web",
    ]);
    const tools = ["Bash", "Read", "mcp__mail__send", "mcp__mail__read", "mcp__course", "Write"];
    expect(
      ruleChoices({
        tools,
        rules: { deny: ["shell", "mcp__mail__send"], status: { deny: {} } },
      }).map((each) => each.pattern),
    ).toEqual(["web", "mcp__course", "mcp__mail", "mcp__mail__read"]);
  });

  it("#4320: offers each server the engine reports for a Codex bot, servers it can't hold left out", () => {
    // The engine reports only the servers a rule can be held to (`tools`); the page lists those.
    expect(
      ruleChoices({ tools: ["mcp__docs", "mcp__my-notes"] }).map((each) => each.pattern),
    ).toEqual(["shell", "web", "mcp__docs", "mcp__my-notes"]);
  });

  it("#4320: doesn't offer a server or a tool a rule already names, however the rule spells it", () => {
    const tools = ["mcp__my_docs", "mcp__mail__read_all", "mcp__course"];
    const deny = ["mcp__My-Docs", "mcp__mail__Read-All", "shell"];
    expect(
      ruleChoices({ tools, rules: { deny, status: { deny: {} } } }).map((each) => each.pattern),
    ).toEqual(["web", "mcp__course", "mcp__mail"]);
  });

  it("#4320: a rule about a whole server hides only that server, never a tool of the same spelling", () => {
    // The tool docs of the server my, and the server my--docs.
    const tools = ["mcp__my__docs", "mcp__my--docs"];
    const deny = ["mcp__my--docs"];
    expect(
      ruleChoices({ tools, rules: { deny, status: { deny: {} } } }).map((each) => each.pattern),
    ).toEqual(["shell", "web", "mcp__my", "mcp__my__docs"]);
  });

  it("#4320: says a rule can be got around on each program that can't limit a bot's files", () => {
    const deny = ["mcp__clawtrate__message_bot"];
    const rules = { deny, status: { deny: { mcp__clawtrate__message_bot: "bypassable" } } };
    const hints = ["codex", "opencode", "copilot", "kiro"].map(
      (agent) => ruleRows(rules, agent, "Juniper")[0]?.hint,
    );
    expect(hints).toEqual(
      ["Codex", "OpenCode", "GitHub Copilot", "Kiro"].map(
        (program) =>
          `${program} can't limit which files Juniper changes, so this can be got around.`,
      ),
    );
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

  it("#4320: says a call the web rule blocked was using the web, whatever it went online for", () => {
    expect(blockedWords("using the web", "no web")).toBe(
      "Blocked: using the web. Rule: Can't browse the web.",
    );
  });

  it("#4320: names a tool the web rule blocked that the engine doesn't know", () => {
    expect(blockedWords("using NewTool", "no web")).toBe(
      "Blocked: using NewTool. Rule: Can't browse the web.",
    );
  });

  it("#3548: draws a blocked call as one row in plain words, on any screen", () => {
    expect(blockedWords("using mail's send", "no mcp__mail__send")).toBe(
      "Blocked: using mail's send. Rule: Can't use mail to send.",
    );
    expect(blockedWords("running commands", "no shell")).toBe(
      "Blocked: running programs. Rule: Can't run programs on this computer.",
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
      before:
        "Blocked: using course's submit assignment. Rule: Can't use course to submit assignment.",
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

describe("#4315: what a bot does without asking, in words", () => {
  const tool = (tool: string) => ({ kind: "tool", tool }) as const;

  it("#4315: names a tool by what it does, over how far it goes", () => {
    expect(allowedRow(tool("WebSearch"))).toEqual({
      title: "Search the web",
      detail: "Every search.",
    });
    expect(allowedRow(tool("WebFetch"))).toEqual({
      title: "Open web pages",
      detail: "Every site.",
    });
    expect(allowedRow(tool("Skill"))).toEqual({ title: "Use Skill", detail: "Every use of it." });
    expect(alwaysAllowedLine("Pip", tool("WebSearch"))).toBe(
      "Always allowed. Pip searches the web without asking.",
    );
    expect(alwaysAllowedLine("Pip", tool("WebFetch"))).toBe(
      "Always allowed. Pip opens web pages without asking.",
    );
    expect(alwaysAllowedLine("Pip", tool("Skill"))).toBe(
      "Always allowed. Pip uses Skill without asking.",
    );
  });

  it("#4315: the page's top line names the computer only when there are several", () => {
    const line = "Answered with Always allow. Remove one and that bot asks again.";
    expect(allowedPageLead(undefined)).toBe(line);
    expect(allowedPageLead("studio")).toBe(`On studio: ${line}`);
  });

  it("#4315: a bot that never asks is never said to ask again once one is removed", () => {
    expect(allowedLead("Pip", true)).toBe(
      "You answered Always allow for these. Remove one and Pip asks again.",
    );
    expect(allowedRemoved("Pip", true)).toBe("Pip asks again next time");
    const never = "Pip never asks: Ask before changes is off.";
    expect(allowedLead("Pip", false)).toBe(`You answered Always allow for these. ${never}`);
    expect(allowedRemoved("Pip", false)).toBe(`Removed. ${never}`);
  });

  it("#4315: names the bots that never ask, and counts the rest past three", () => {
    const said = (names: string[]) => {
      const { named, between, after } = neverAskWords(names);
      const list = names.slice(0, named).map((name, at) => `${between[at]}${name}`);
      return `${list.join("")}${after}`;
    };
    const rest = "never ask: Ask before changes is off for them.";
    expect(said(["Pip"])).toBe("Pip never asks: Ask before changes is off.");
    expect(said(["Pip", "Otto"])).toBe(`Pip and Otto ${rest}`);
    expect(said(["Pip", "Otto", "Wren"])).toBe(`Pip, Otto and Wren ${rest}`);
    expect(said(["Pip", "Otto", "Wren", "Fern", "Ada"])).toBe(`Pip, Otto and 3 more ${rest}`);
  });
});
