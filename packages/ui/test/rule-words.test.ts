// The words of a bot's rules, which the Mac and the iPhone both show: titles, statuses, how to make
// a rule hold, what can be added, and the chat's row for a blocked call.
import type { Bot } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { RULES_ENFORCED } from "../../agents/src/rules.ts";
import { askStatus } from "../../engine/src/bots/can-ask.ts";
import { engineLineWords } from "../src/engine-lines.ts";
import {
  allowedLead,
  allowedPageLead,
  allowedRemoved,
  allowedOnlyOn,
  allowedRow,
  alwaysAllowedLine,
  type AskOffer,
  askOffer,
  askRows,
  blockedWords,
  cantAskNote,
  allowedAskedLine,
  askFirstAround,
  askHolds,
  moveLine,
  neverAskWords,
  pageSummary,
  ruleChoices,
  ruleDetail,
  ruleRows,
  RULES_AGENTS,
  rulesOffered,
  rulesSummary,
  ruleTitle,
  stopsLine,
  statusWord,
  takenIn,
  toolChoices,
  withOnlyFiles,
  withRule,
} from "../src/bots/rule-words.ts";

const ROUTINES = [
  "schedule_check_in",
  "pause_routine",
  "resume_routine",
  "change_routine_schedule",
  "change_routine_message",
  "remove_routine",
];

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

  it("#4320: doesn't offer a server with two underscores in its name as a tool, and offers its tools", () => {
    const tools = [
      "mcp__my__docs",
      "mcp__my__docs__read",
      "mcp__mail__read",
      "mcp__mail__read_all",
    ];
    expect(ruleChoices({ tools }).map((each) => each.pattern)).toEqual([
      "shell",
      "web",
      "mcp__mail",
      "mcp__my",
      "mcp__mail__read",
      "mcp__mail__read_all",
      "mcp__my__docs__read",
    ]);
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

  it("names a tool Clawtrate doesn't know that the rule on running programs blocked", () => {
    expect(blockedWords("using NewTool", "no shell")).toBe(
      "Blocked: using NewTool. Rule: Can't run programs on this computer.",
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

  it("#5718: Rules distinguishes every file from one file and all reads below a folder", () => {
    expect(allowedRow({ kind: "tool", tool: "Read" })).toEqual({
      title: "Read any file",
      detail: "Every file.",
    });
    expect(allowedRow({ kind: "read_folder", path: "/work/May" })).toEqual({
      title: "Read files in this folder and its subfolders",
      detail: "/work/May",
    });
    expect(allowedRow({ kind: "read_file", path: "/work/notes.txt" })).toEqual({
      title: "Read this file only",
      detail: "/work/notes.txt",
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

  it("#2531: an action allowed on another computer says it counts only there", () => {
    expect(allowedOnlyOn("studio")).toBe("Only on studio");
    expect(allowedOnlyOn(undefined)).toBe("Only on another computer");
    const there = { ...tool("WebSearch"), on: "m1" };
    expect(alwaysAllowedLine("Pip", there, "studio")).toBe(
      "Always allowed. On studio, Pip searches the web without asking.",
    );
    expect(alwaysAllowedLine("Pip", there)).toBe(
      "Always allowed. On that computer, Pip searches the web without asking.",
    );
  });

  it("#4315: the page's top line names the computer only when there are several", () => {
    const line = "Answered with Always allow. Remove one and that bot asks again.";
    expect(allowedPageLead(undefined)).toBe(line);
    expect(allowedPageLead("studio")).toBe(`On studio: ${line}`);
  });

  it("#4443: over a program's kept entries too, the top line speaks only of what was answered in Clawtrate", () => {
    const line = "Answered with Always allow in Clawtrate. Remove one and that bot asks again.";
    expect(allowedPageLead(undefined, { kept: true })).toBe(line);
    expect(allowedPageLead("studio", { kept: true })).toBe(`On studio: ${line}`);
  });

  it("#7290: saved answers do not say the person looking at the list gave them", () => {
    for (const line of [
      allowedLead("Pip"),
      allowedLead("Pip", false),
      allowedLead("Pip", true, "kiro"),
    ]) {
      expect(line).toMatch(/^Answered with Always allow\./);
    }
  });

  it("#4315: a bot that never asks is never said to ask again once one is removed", () => {
    expect(allowedLead("Pip", true)).toBe(
      "Answered with Always allow. Remove one and Pip asks again.",
    );
    expect(allowedRemoved("Pip", true)).toBe("Pip asks again next time");
    const never = "Pip never asks: Ask before changes is off.";
    expect(allowedLead("Pip", false)).toBe(`Answered with Always allow. ${never}`);
    expect(allowedRemoved("Pip", false)).toBe(`Removed. ${never}`);
  });

  it("#5080: on an agent that decides by itself when it asks, neither is said, whatever the bot is set to", () => {
    for (const asks of [true, false]) {
      expect(allowedLead("Pip", asks, "kiro")).toBe(
        "Answered with Always allow. Kiro decides by itself when it asks, whatever is on this list.",
      );
      expect(allowedRemoved("Pip", asks, "kiro")).toBe("Removed");
    }
  });

  it("#6492: with a rule to ask, no line says the bot never asks or surely asks again", () => {
    const off = "Ask before changes is off for Pip. A rule can still make it ask.";
    expect(allowedLead("Pip", false, undefined, true)).toBe(`Answered with Always allow. ${off}`);
    expect(allowedRemoved("Pip", false, undefined, true)).toBe(`Removed. ${off}`);
    // Asking first, or on an agent that decides that, the rule changes no words.
    for (const [asks, decides] of [
      [true, undefined],
      [false, "kiro"],
    ] as const) {
      expect(allowedLead("Pip", asks, decides, true)).toBe(allowedLead("Pip", asks, decides));
      expect(allowedRemoved("Pip", asks, decides, true)).toBe(allowedRemoved("Pip", asks, decides));
    }
    const { named, between, after } = neverAskWords(["Pip", "Otto"], true);
    expect(named).toBe(2);
    expect(`${between[0]}Pip${between[1]}Otto${after}`).toBe(
      "Ask before changes is off for Pip and Otto. A rule can still make them ask.",
    );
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

describe("#4320: the tools a bot asks about first", () => {
  const own = (tool: string) => `mcp__clawtrate__${tool}`;
  const on = { claude: ["own", "connected", "shell", "web"], codex: ["own"], opencode: ["own"] };
  const mine = ["message_bot", "send_to_t3_thread", "pause_routine", "remove_routine"];
  const claude = { tools: mine, connected: true, held: on.claude };
  const codex = { tools: mine, connected: false, held: on.codex };
  // As Claude Code names them, each server by itself too.
  const tools = [
    "mcp__mail",
    "mcp__mail__read",
    "mcp__mail__send",
    "mcp__my__docs",
    "mcp__my__docs__read",
  ];
  const set = (deny: string[], status = "enforced") => ({
    deny,
    status: { deny: Object.fromEntries(deny.map((each) => [each, status])) },
  });
  /** What the picker has for a bot with `deny` off and `askFirst` on its list: each line's name. */
  const offered = (deny: string[], askFirst: string[]) =>
    toolChoices({ tools, rules: set(deny), askFirst }, "claude", claude, true).map(
      (each) => each.title,
    );
  const titles = (askFirst: string[], deny: string[] = []) =>
    askRows(askFirst, deny).map((each) => [each.title, each.detail]);

  it("#4320: a bot is offered Ask first only for what its engine says it can be asked about", () => {
    const asks = (agent: string, offer: AskOffer, t3Code = false) =>
      toolChoices({ tools }, agent, offer, t3Code).map((each) => [each.title, each.asks]);
    expect(asks("claude", claude, true)).toEqual([
      ["Run programs on this computer", true],
      ["Browse the web", true],
      ["Message another bot", true],
      ["Change routines", true],
      ["Send to a T3 Code thread", true],
      ["Use mail", true],
      // Its name is cut at two underscores: it may be another server's.
      ["Use my", false],
      ["Use mail to read", true],
      ["Use mail to send", true],
      ["Use my to docs  read", true],
    ]);
    const own = [
      ["Message another bot", true],
      ["Change routines", true],
    ];
    expect(asks("codex", codex).filter(([, can]) => can)).toEqual(own);
    expect(asks("opencode", codex)).toEqual(own);
    expect(
      asks("claude", { ...claude, connected: "needs-update" }).filter(([, can]) => can),
    ).toEqual(own);
    expect(asks("kiro", { tools: [], connected: false, held: [] })).toEqual([]);
  });

  it("#4320: what a bot is offered is the engine's own tools but those it can't be asked about, and nothing to one who can't change it", () => {
    const all = { tools: mine, on };
    const canAsk = { without: ["send_to_t3_thread"], connected: "needs-update" } as const;
    const some = { canAsk: { ...canAsk, without: [...canAsk.without] } };
    expect(askOffer(some, "claude", all)).toEqual({
      tools: ["message_bot", "pause_routine", "remove_routine"],
      connected: "needs-update",
      held: on.claude,
    });
    expect(askOffer({ canAsk: { connected: true } }, "claude", all)).toEqual(claude);
    expect(askOffer({ askFirst: ["mcp__mail"] }, "kiro", all)).toEqual({
      tools: [],
      connected: false,
      held: [],
    });
    expect(askOffer({}, "claude", all)).toBeUndefined();
  });

  it("#4320: a tool that is turned off isn't offered to ask about, by itself or with its whole server", () => {
    expect(offered([own("message_bot"), "mcp__mail__send"], [])).toEqual([
      "Run programs on this computer",
      "Browse the web",
      "Change routines",
      "Send to a T3 Code thread",
      "Use mail",
      "Use my",
      "Use mail to read",
      "Use my to docs  read",
    ]);
    // Nothing of mail's is left to ask about, however the rule spells it.
    for (const mail of ["mcp__mail", "mcp__Mail"])
      expect(offered([mail], []).filter((title) => title.includes("mail"))).toEqual([]);
  });

  it("#4320: a tool that asks first isn't offered to turn off, by itself or with its whole server", () => {
    const left = offered([], [own("pause_routine"), "mcp__mail__send"]);
    expect(left).not.toContain("Change routines");
    expect(left).not.toContain("Use mail to send");
    expect(left).toContain("Use mail");
    expect(offered([], ["mcp__mail"]).filter((title) => title.includes("mail"))).toEqual([]);
  });

  it("#4320: a tool another device left on both lists shows once, as turned off", () => {
    const both = ["mcp__mail__send", own("message_bot"), ...ROUTINES.map(own)];
    expect(titles(both, both)).toEqual([]);
    // With one of the routines' tools off, the others still ask.
    expect(titles(both, ["mcp__mail", own("pause_routine")])).toEqual([
      ["Message another bot", "Starts a task with that bot."],
      ["Change routines", "Makes, changes, pauses, resumes or removes one."],
    ]);
    expect(titles(["mcp__mail"], ["mcp__mail__send"])).toEqual([
      ["Use mail", "mail's other tools, new ones too."],
    ]);
    expect(titles(["mcp__mail"])).toEqual([["Use mail", "All of mail's tools, new ones too."]]);
    expect(pageSummary({ rules: set(both), askFirst: both })).toBe("3 rules, enforced");
  });

  it("#4320: a whole server added takes in what of it asked first", () => {
    const [mail] = toolChoices({ tools }, "claude", claude, false).filter(
      (each) => each.title === "Use mail",
    );
    expect(takenIn(mail!, ["mcp__mail__send", own("message_bot"), "mcp__my__docs__read"])).toEqual([
      "mcp__mail__send",
    ]);
  });

  it("#4320: why a connected tool can only be turned off says what is missing, and where", () => {
    const note = (known: string[], title: string, offer: AskOffer, worksOn?: string) => {
      const agent = offer === codex ? "codex" : "claude";
      const bot = { tools: known, ...(worksOn !== undefined && { worksOn }) };
      const line = toolChoices(bot, agent, offer, false).find((each) => each.title === title);
      return cantAskNote(line, agent, bot, offer, "Juniper");
    };
    expect(note(tools, "Use mail to send", codex)).toBe(
      "Codex can't ask before each use of a connected tool. You can turn the tool off instead.",
    );
    expect(note(["mcp__mail"], "Use mail", codex)).toBe(
      "Codex can't ask before each use of a connected tool. You can turn its whole server off instead.",
    );
    // The line picked says which, whatever else the bot has.
    expect(note(tools, "Use mail", codex)).toBe(
      "Codex can't ask before each use of a connected tool. You can turn its whole server off instead.",
    );
    const old = { ...claude, connected: "needs-update" } as const;
    expect(note(tools, "Use mail to send", old)).toBe(
      "To be asked before each use of a connected tool, update Claude Code. You can turn the tool off instead.",
    );
    expect(note(tools, "Use mail to send", old, "far")).toBe(
      "To be asked before each use of a connected tool, update Claude Code on the computer Juniper works on. You can turn the tool off instead.",
    );
    const there = { ...claude, connected: "needs-update-there" } as const;
    expect(note(tools, "Use mail to send", there, "far")).toBe(
      "To be asked before each use of a connected tool, update Clawtrate on the computer Juniper works on. You can turn the tool off instead.",
    );
    for (const offer of [claude, codex, old])
      expect(note(tools, "Message another bot", offer)).toBeNull();
    expect(note(tools, "Use mail to send", claude)).toBeNull();
  });

  it("#5080: running programs and browsing the web can be set to Ask first where connected tools can, and where they can't the page says why", () => {
    const line = (title: string, offer: AskOffer, agent = "claude") =>
      toolChoices({ tools }, agent, offer, false).find((each) => each.title === title)!;
    for (const title of ["Run programs on this computer", "Browse the web"])
      expect(line(title, claude).asks).toBe(true);
    const note = (title: string, offer: AskOffer, agent = "claude", worksOn?: string) => {
      const bot = worksOn === undefined ? {} : { worksOn };
      return cantAskNote(line(title, offer, agent), agent, bot, offer, "Juniper");
    };
    expect(note("Run programs on this computer", codex, "codex")).toBe(
      "Codex can't ask before running programs. With Ask before changes on, it asks before a command that changes something.",
    );
    expect(note("Browse the web", codex, "codex")).toBe(
      "Codex can't ask before using the web. You can turn it off instead.",
    );
    expect(note("Run programs on this computer", { ...claude, connected: "needs-update" })).toBe(
      "To be asked before running programs, update Claude Code. You can turn it off instead.",
    );
    const there = { ...claude, connected: "needs-update-there" } as const;
    expect(note("Browse the web", there, "claude", "far")).toBe(
      "To be asked before using the web, update Clawtrate on the computer Juniper works on. You can turn it off instead.",
    );
    expect(note("Run programs on this computer", claude)).toBeNull();
    // Connected tools only, from an engine there, or the one the app is on, from before them.
    const update =
      "To be asked before running programs, update Clawtrate on the computer Juniper works on. You can turn it off instead.";
    for (const offer of [
      { ...claude, shellAndWeb: "needs-update-there" },
      { ...claude, held: ["own", "connected"] },
    ] as const) {
      expect(line("Run programs on this computer", offer).asks).toBe(false);
      expect(line("Use mail to send", offer).asks).toBe(true);
      expect(note("Run programs on this computer", offer)).toBe(update);
    }

    const list = ["shell", "web"];
    expect(titles(list)).toEqual([
      ["Run programs on this computer", "Commands and scripts."],
      ["Browse the web", "Searches, pages and other online tools."],
    ]);
    expect(titles(list, ["shell"])).toEqual([
      ["Browse the web", "Searches, pages and other online tools."],
    ]);
    expect(offered([], list)).not.toContain("Run programs on this computer");
    const stops = (offer: AskOffer, agent: string) =>
      askRows(list, [], offer.held).map((row) => stopsLine(row, agent, {}, offer, "Juniper"));
    expect(stops(codex, "codex")).toEqual(
      Array(2).fill("Codex can't ask before this. Juniper won't run until you remove it."),
    );
    expect(stops({ ...claude, shellAndWeb: "needs-update-there" }, "claude")).toEqual([
      "To be asked before running programs, update Clawtrate on the computer Juniper works on. Juniper won't run until you do, or remove this rule.",
      "To be asked before using the web, update Clawtrate on the computer Juniper works on. Juniper won't run until you do, or remove this rule.",
    ]);
    expect(stops({ ...claude, connected: "needs-update" }, "claude")).toEqual([
      "To be asked before running programs, update Claude Code. Juniper won't run until you do, or remove this rule.",
      "To be asked before using the web, update Claude Code. Juniper won't run until you do, or remove this rule.",
    ]);
    expect(moveLine({ askFirst: list }, "codex", on, "Juniper")).toBe(
      "Codex can't ask before running programs or using the web. Juniper won't run until you change that in Rules.",
    );
    expect(pageSummary({ askFirst: list })).toBe("2 ask first");
  });

  it("#5080: what was allowed for good asks anyway while running programs or the web is on Ask first, and the page says so", () => {
    const allowed = [{ kind: "command", command: "git status" }] as const;
    const search = { kind: "tool", tool: "WebSearch" } as const;
    const said = (bot: Parameters<typeof allowedAskedLine>[0]) => allowedAskedLine(bot, "Ada");
    const commands =
      "While Run programs on this computer is on Ask first, Ada asks before the commands here too. Remove that rule and they're allowed again.";
    const web =
      "While Browse the web is on Ask first, Ada asks before the web searches and pages here too. Remove that rule and they're allowed again.";
    expect(said({ askFirst: ["shell"], allowed: [...allowed] })).toBe(commands);
    expect(said({ askFirst: ["web"], allowed: [...allowed] })).toBeNull();
    expect(said({ askFirst: ["shell"], allowed: [search] })).toBeNull();
    expect(said({ askFirst: ["web"], allowed: [{ kind: "tool", tool: "WebFetch" }] })).toBe(web);
    expect(said({ askFirst: ["web", "shell"], allowed: [search, ...allowed] })).toBe(
      `${commands} ${web}`,
    );
    expect(said({ askFirst: ["web"], allowed: [{ kind: "tool", tool: "Read" }] })).toBeNull();
    // Turned off, it runs no command at all.
    expect(
      said({
        askFirst: ["shell"],
        allowed: [...allowed],
        rules: { deny: ["shell"], status: { deny: {} } },
      }),
    ).toBeNull();
  });

  /** How well the row for `pattern` holds, for a bot the engine says `status` of. */
  const holds = (
    pattern: string,
    status: string | undefined,
    bot: Pick<Bot, "rules" | "askStatus"> = {},
    [agent, offer]: [string, AskOffer] = ["claude", claude],
  ) => {
    const askStatus = { ...bot.askStatus, ...(status !== undefined && { [pattern]: status }) };
    const row = askRows([pattern], [], offer.held)[0]!;
    return askHolds(row, agent, { ...bot, askStatus }, offer, "Ada");
  };
  const EACH = ["shell", "web", "mcp__mail__send", "mcp__mail", own("message_bot")];

  it("#4320: a row says Enforced only where the engine says so, and Not known yet where it can't tell or is from before it says", () => {
    const files = { deny: [], writeOnly: ["notes.md"], status: { deny: {} } };
    const unknown = { word: "Not known yet", tone: null, line: null };
    for (const pattern of EACH) {
      expect(holds(pattern, "enforced")).toEqual({ word: "Enforced", tone: "ok", line: null });
      // Also with all set that would make it hold.
      for (const status of ["unknown", "newer-word", undefined])
        expect(holds(pattern, status, { rules: files })).toEqual(unknown);
    }
    // The routines are one row, and one of them turned off has no status.
    const routines = ["pause_routine", "remove_routine"].map(own);
    const [row] = askRows(routines, [routines[0]!]);
    const askStatus = { [routines[1]!]: "enforced" };
    expect(askHolds(row!, "claude", { askStatus }, claude, "Ada").word).toBe("Enforced");
  });

  it("#5080: a bypassable row says what makes it hold, for Clawtrate's own tools too", () => {
    const line = (pattern: string, bot?: Pick<Bot, "rules" | "askStatus">) => {
      const said = holds(pattern, "bypassable", bot);
      expect(said).toMatchObject({ word: "Bypassable", tone: "warn" });
      return said.line;
    };
    expect(line("shell")).toBe("Holds once Ada has Only these files.");
    const files = { deny: [], writeOnly: ["notes.md"], status: { deny: {} } };
    const off = { deny: ["shell"], status: { deny: {} } };
    for (const pattern of EACH.slice(1)) {
      expect(line(pattern)).toBe(
        "Holds once Ada has Only these files and asks before running programs.",
      );
      expect(line(pattern, { askStatus: { shell: "bypassable" } })).toBe(
        "Holds once Ada has Only these files.",
      );
      expect(line(pattern, { rules: off })).toBe("Holds once Ada has Only these files.");
      expect(line(pattern, { rules: files })).toBe("Holds once Ada asks before running programs.");
    }
  });

  const NOTES: NonNullable<Bot["rules"]> = {
    deny: [],
    writeOnly: ["notes.md"],
    status: { deny: {}, writeOnly: "bypassable" },
  };
  const ASKED = [own("message_bot"), "mcp__mail__send", "web", "shell"];
  type Says = ReturnType<Parameters<typeof askStatus>[0]["here"]>;
  /** The rows of a bot on Claude Code, as the engine answers for a program that says `says`. */
  const rowsOf = (askFirst: string[], rules: NonNullable<Bot["rules"]>, says: Says) => {
    const status = askStatus({ here: () => says, there: () => says })();
    const askStatusOf = status({ id: "ada", agent: "claude", rules, askFirst })!;
    return askRows(askFirst, rules.deny, claude.held).map((row) => ({
      pattern: row.patterns[0]!,
      ...askHolds(row, "claude", { askStatus: askStatusOf, rules }, claude, "Ada"),
    }));
  };
  const ASKS = { askFirst: true, asksShellAndWeb: true } as const;
  const TOO_OLD: Says = { ...ASKS, asksEveryTime: "needs-update" };
  const UNREADABLE: Says = { ...ASKS, asksEveryTime: false };
  const OLDER_ENGINE: Says = { askFirst: true, asksEveryTime: true };

  it.each([
    ["Clawtrate's own tool, with Claude Code too old", own("message_bot"), TOO_OLD],
    ["Clawtrate's own tool, with a version that can't be read", own("message_bot"), UNREADABLE],
    ["Clawtrate's own tool, with an older engine there", own("message_bot"), OLDER_ENGINE],
    ["a connected tool, with an older engine there", "mcp__mail__send", OLDER_ENGINE],
  ])(
    "#4320: with Only these files and programs on the list but not asked about yet, %s is bypassable and says what makes it hold",
    (_, pattern, says) => {
      expect(rowsOf(ASKED, NOTES, says).find((row) => row.pattern === pattern)).toMatchObject({
        word: "Bypassable",
        line: "Holds once Ada asks before running programs.",
      });
    },
  );

  it("#4320: no row reads Bypassable without what makes it hold, whatever the bot's rules, its list and its program", () => {
    const file = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
    const programs: Says[] = [true, false, "needs-update", "unknown"].flatMap((asksEveryTime) => {
      const says = { askFirst: true, asksEveryTime } as NonNullable<Says>;
      return [says, { ...says, asksShellAndWeb: true }];
    });
    let bypassable = 0;
    for (const deny of [[], ["shell"], file, [...file, "shell"]])
      for (const files of [undefined, ["notes.md"]])
        for (const list of [ASKED, ASKED.slice(0, 3)])
          for (const says of [undefined, ...programs]) {
            const rules = { deny, ...(files && { writeOnly: files }), status: { deny: {} } };
            for (const row of rowsOf(list, rules, says)) {
              if (row.word !== "Bypassable") continue;
              bypassable += 1;
              expect(row.line, JSON.stringify([rules, list, says])).toMatch(/^Holds once Ada /u);
            }
          }
    expect(bypassable).toBeGreaterThan(50);
  });

  it("#4320: on Codex and OpenCode a bypassable row names no step, as none would make it hold", () => {
    for (const [agent, program] of [
      ["codex", "Codex"],
      ["opencode", "OpenCode"],
    ] as const)
      expect(holds(own("message_bot"), "bypassable", {}, [agent, codex])).toEqual({
        word: "Bypassable",
        tone: "warn",
        line: `${program} can't limit which files Ada changes, so this can be got around.`,
      });
  });

  it("#4320: a row the bot can't run with says Not enforced with why, and why alone where the engine gives no status", () => {
    const stops = "Codex can't ask before this. Ada won't run until you remove it.";
    const word = "Not enforced on Codex";
    const at: [string, AskOffer] = ["codex", codex];
    expect(holds("web", "not-enforced", {}, at)).toEqual({ word, tone: "bad", line: stops });
    expect(holds("web", undefined, {}, at)).toEqual({ word: null, tone: "bad", line: stops });
    // To one who can't change it the engine doesn't say what to update.
    expect(holds("web", "not-enforced", {}, ["claude", { ...claude, connected: false }])).toEqual({
      word: "Not enforced on Claude Code",
      tone: "bad",
      line: "Ada won't run while this rule is set.",
    });
  });

  it('#5080: behind the Ask first "i", that only the person answers on Claude Code, and what asking doesn\'t cover', () => {
    const around = (askFirst: string[], agent = "claude", deny: string[] = []) =>
      askFirstAround({ askFirst, rules: { deny, status: { deny: {} } } }, agent, "Ada");
    const hooks =
      "Hooks you set up in Claude Code don't run for Ada while it asks first, so only you can answer.";
    const another =
      "If Ada can run programs on this computer, it may do the same thing another way.";
    expect(around(["web"])).toBe(`${hooks} ${another}`);
    expect(around(["shell"])).toBe(
      `${hooks} A connected tool that runs programs has a row of its own.`,
    );
    expect(around(["mcp__mail__send"], "claude", ["shell"])).toBe(hooks);
    // The engine asks about its own, and Claude Code's hooks run as ever.
    expect(around([own("message_bot")])).toBe(another);
    expect(around([own("message_bot")], "codex")).toBe(another);
    expect(around([own("message_bot")], "codex", ["shell"])).toBeNull();
  });

  it("#4320: a move to a program that can't be held to the list says so, and where to change it", () => {
    const list = ["mcp__mail__send", own("pause_routine"), own("remove_routine")];
    const to = (agent: string, deny: string[] = []) =>
      moveLine({ askFirst: list, rules: set(deny) }, agent, on, "Juniper");
    expect(to("claude")).toBeNull();
    expect(to("codex")).toBe(
      "Codex can't ask before mail's send. Juniper won't run until you change that in Rules.",
    );
    expect(to("kiro")).toBe(
      "Kiro can't ask before mail's send or changing routines. Juniper won't run until you change that in Rules.",
    );
    // What is turned off stops nothing, by itself or with its whole server.
    for (const mail of ["mcp__mail__send", "mcp__Mail"]) expect(to("codex", [mail])).toBeNull();
    expect(to("kiro", ["mcp__mail", own("pause_routine")])).toBe(
      "Kiro can't ask before changing routines. Juniper won't run until you change that in Rules.",
    );
    expect(moveLine({ askFirst: ["mcp__mail"], rules: set(list) }, "codex", on, "Juniper")).toBe(
      "Codex can't ask before mail. Juniper won't run until you change that in Rules.",
    );
  });

  it("#4320: a tool on the list its bot's program can't ask about says what stops the bot, and shows whenever it does", () => {
    const list = ["mcp__mail__send", own("message_bot"), ...ROUTINES.map(own)];
    const said = (agent: string, offer: AskOffer, deny: string[] = [], worksOn?: string) =>
      askRows(list, deny, offer.held).map((row) => [
        row.title,
        stopsLine(row, agent, worksOn === undefined ? {} : { worksOn }, offer, "Juniper"),
      ]);
    const stops = (program: string) =>
      `${program} can't ask before this. Juniper won't run until you remove it.`;
    expect(said("claude", claude).map(([, line]) => line)).toEqual([null, null, null]);
    expect(said("codex", codex)).toEqual([
      ["Use mail to send", stops("Codex")],
      ["Message another bot", null],
      ["Change routines", null],
    ]);
    expect(said("codex", codex, ["mcp__mail"]).map(([title]) => title)).toEqual([
      "Message another bot",
      "Change routines",
    ]);
    const kiro = { tools: [], connected: false, held: [] };
    // One of the routines' tools turned off leaves the others, to be asked about or to stop it.
    expect(said("codex", codex, ["mcp__mail__send", own("pause_routine")])).toEqual([
      ["Message another bot", null],
      ["Change routines", null],
    ]);
    expect(said("kiro", kiro, ["mcp__mail", own("pause_routine")])).toEqual([
      ["Message another bot", stops("Kiro")],
      ["Change routines", stops("Kiro")],
    ]);
    const update = "To be asked before each use of a connected tool, update";
    const then = "Juniper won't run until you do, or remove this rule.";
    expect(said("claude", { ...claude, connected: "needs-update" })[0]![1]).toBe(
      `${update} Claude Code. ${then}`,
    );
    expect(said("claude", { ...claude, connected: "needs-update-there" }, [], "far")[0]![1]).toBe(
      `${update} Clawtrate on the computer Juniper works on. ${then}`,
    );
    // Whoever can't change the list has no word on what is missing.
    expect(said("claude", { tools: [], connected: false, held: on.claude })[0]![1]).toBeNull();
  });

  it("#4320: the routines' tools are one row, go together and count once, in both lists", () => {
    const deny = ROUTINES.map(own);
    const rows = ruleRows(set(deny), "claude", "Juniper");
    expect(rows.map((row) => [row.title, row.without])).toEqual([["Can't change routines", null]]);
    expect(rulesSummary(set(deny))).toBe("1 rule, enforced");
    expect(pageSummary({ rules: set(["shell"]), askFirst: deny })).toBe(
      "1 rule, enforced · 1 ask first",
    );
    // Each of them taken off, one its rules turn off included, and no row with all of them off.
    for (const off of [[], [own("pause_routine")]])
      expect(askRows(deny, off)).toMatchObject([{ title: "Change routines", patterns: deny }]);
    expect(askRows(deny, deny)).toEqual([]);
  });

  it("#4320: the chat names a blocked tool of Clawtrate's own as the Rules page does", () => {
    const blocked = (tool: string) =>
      blockedWords(`using clawtrate's ${tool}`, `no mcp__clawtrate__${tool}`);
    expect(blocked("message_bot")).toBe(
      "Blocked: messaging another bot. Rule: Can't message another bot.",
    );
    expect(blocked("remove_routine")).toBe(
      "Blocked: changing routines. Rule: Can't change routines.",
    );
    expect(blocked("send_file")).toBe("Blocked: sending you a file. Rule: Can't send you a file.");
    // One with no name of its own on the page is said by the engine's.
    expect(blocked("search_memory")).toBe(
      "Blocked: using clawtrate's search memory. Rule: Can't use clawtrate to search memory.",
    );
  });
});
