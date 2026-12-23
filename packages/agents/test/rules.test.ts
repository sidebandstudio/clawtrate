import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HookInput, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { AcpAdapter } from "../src/acp/adapter.ts";
import { COPILOT } from "../src/acp/copilot.ts";
import { KIRO } from "../src/acp/kiro.ts";
import { OPENCODE } from "../src/acp/opencode.ts";
import { Asks } from "../src/claude/asks.ts";
import { Translator } from "../src/claude/events.ts";
import { queryOptions } from "../src/claude/launch.ts";
import { Secrets } from "../src/codex/scrub.ts";
import { codexRuleArgs } from "../src/codex/launch.ts";
import { CodexAdapter } from "../src/codex/adapter.ts";
import type { StartProgram } from "../src/name.ts";
import { ProgramNotFoundError } from "../src/find.ts";
import { ruleRefusal, WRITE_TOOLS } from "../src/rule-check.ts";
import {
  type AllowedAction,
  allowedOf,
  ALLOWED_MAX_CHARS,
  type BotRules,
  checkAllowed,
  checkRules,
  ruledOut,
  denyingRule,
  FILE_TOOLS,
  isAboutServer,
  notHeldLine,
  RULES_ENFORCED,
  RulesNotHeldError,
  ruleStatuses,
  unenforced,
} from "../src/rules.ts";
import type { AgentEvent, WorkItemEvent } from "../src/index.ts";
import { closed, ended, playCodex, recordedText } from "./codex/replay.ts";
import { loadRecording } from "./recordings.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));

/** A bot's folder with a habit log, a notes folder, and links and a second name leading out. */
function botFolder() {
  const root = tempDir("bot-rules-");
  const folder = join(root, "planner");
  const outside = join(root, "elsewhere");
  mkdirSync(join(folder, "notes"), { recursive: true });
  mkdirSync(join(folder, ".claude"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(folder, "habits.md"), "");
  writeFileSync(join(folder, "bot.json"), "{}");
  writeFileSync(join(outside, "secret.txt"), "");
  symlinkSync(outside, join(folder, "notes", "out"));
  symlinkSync(outside, join(folder, "linked"));
  linkSync(join(outside, "secret.txt"), join(folder, "notes", "second.txt"));
  return { folder, outside };
}

describe("#3548: a bot's rules as a person sets them", () => {
  it("#3548: takes tool patterns and paths in the bot's folder, and refuses anything else", () => {
    expect(checkRules(null)).toBeNull();
    expect(checkRules({ deny: [] })).toBeNull();
    expect(
      checkRules({ deny: ["shell", "mcp__mail__send", "shell"], writeOnly: ["habits.md"] }),
    ).toEqual({ deny: ["shell", "mcp__mail__send"], writeOnly: ["habits.md"] });
    // An empty list of files is kept: it may change none.
    expect(checkRules({ deny: [], writeOnly: [] })).toEqual({ deny: [], writeOnly: [] });
    for (const bad of [
      { deny: ["mcp__"] },
      { deny: ["mcp__mail__"] },
      { deny: ["mcp___mail"] },
      { deny: ["rm -rf"] },
      { deny: "shell" },
      { deny: [], other: 1 },
      { deny: [], writeOnly: ["/etc/passwd"] },
      { deny: [], writeOnly: ["C:\\Windows"] },
      { deny: [], writeOnly: ["notes/../../x"] },
      { deny: Array.from({ length: 65 }, (_, n) => `Tool${n}`) },
      ["shell"],
    ]) {
      expect(checkRules(bad), JSON.stringify(bad)).toHaveProperty("refused");
    }
  });

  it("#3548: matches the shell, the web, a whole tool server, one of its tools and a built-in tool", () => {
    const deny = ["shell", "web", "mcp__mail", "mcp__school__submit", "NotebookEdit"];
    expect(denyingRule(deny, "Bash")).toBe("shell");
    expect(denyingRule(deny, "PowerShell")).toBe("shell");
    expect(denyingRule(deny, "WebFetch")).toBe("web");
    expect(denyingRule(deny, "mcp__mail__send")).toBe("mcp__mail");
    expect(denyingRule(deny, "mcp__school__submit")).toBe("mcp__school__submit");
    expect(denyingRule(deny, "NotebookEdit")).toBe("NotebookEdit");
    for (const allowed of ["mcp__school__read", "mcp__mailbox__send", "Read"]) {
      expect(denyingRule(deny, allowed), allowed).toBeUndefined();
    }
    expect(denyingRule(["NotebookEdit"], "notebookedit")).toBeUndefined();
  });

  it("#3548: says per agent program whether each rule is enforced, bypassable or not enforced", () => {
    const rules: BotRules = { deny: ["mcp__mail__send", "web"], writeOnly: ["habits.md"] };
    const claude = RULES_ENFORCED.claude!;
    const codex = RULES_ENFORCED.codex!;
    expect(ruleStatuses(rules, claude)).toEqual({
      deny: { mcp__mail__send: "bypassable", web: "bypassable" },
      writeOnly: "bypassable",
    });
    const noShell = { ...rules, deny: [...rules.deny, "shell"] };
    expect(ruleStatuses(noShell, claude)).toEqual({
      deny: { mcp__mail__send: "enforced", web: "enforced", shell: "enforced" },
      writeOnly: "enforced",
    });
    // Codex holds no file rule, so its bot may always write any file.
    expect(ruleStatuses({ deny: [...noShell.deny, "mcp__mail"] }, codex)).toEqual({
      deny: {
        mcp__mail__send: "not-enforced",
        web: "bypassable",
        shell: "bypassable",
        mcp__mail: "bypassable",
      },
    });
    expect(unenforced(noShell, codex)).toEqual(["using mail's send", "changing only some files"]);
    expect(unenforced(noShell, [])).toHaveLength(4);
  });

  it("#3548: calls every rule bypassable while the bot may write any file", () => {
    const claude = RULES_ENFORCED.claude!;
    // The shell is denied, but any file can be written: its program's settings among them.
    expect(ruleStatuses({ deny: ["shell", "mcp__mail"] }, claude)).toEqual({
      deny: { shell: "bypassable", mcp__mail: "bypassable" },
    });
    // Every file tool denied holds its writes as `writeOnly` does; some of them do not.
    expect(
      ruleStatuses({ deny: ["shell", "mcp__mail", ...FILE_TOOLS] }, claude).deny.mcp__mail,
    ).toBe("enforced");
    expect(ruleStatuses({ deny: ["shell", "mcp__mail", "Write"] }, claude).deny.shell).toBe(
      "bypassable",
    );
    expect(ruleStatuses({ deny: ["shell"], writeOnly: [] }, claude).deny.shell).toBe("enforced");
    // The file tools named are the ones whose writes the hook checks.
    expect(FILE_TOOLS).toEqual([...WRITE_TOOLS.keys()]);
  });
});

describe("#3548: a call checked against a bot's rules", () => {
  it("#3548: lets a write to a listed file or below a listed folder through, and nothing else", () => {
    const { folder, outside } = botFolder();
    const rules: BotRules = { deny: [], writeOnly: ["habits.md", "notes", "linked"] };
    const write = (path: string, cwd?: string) =>
      ruleRefusal(rules, folder, "Write", { file_path: path, content: "x" }, cwd)?.what;
    expect(write(join(folder, "habits.md"))).toBeUndefined();
    expect(write("habits.md")).toBeUndefined();
    expect(write(join(folder, "notes", "new", "today.md"))).toBeUndefined();
    expect(ruleRefusal(rules, folder, "Write", { file_path: "bot.json" })).toEqual({
      what: "changing bot.json",
      rule: "only habits.md, notes, linked",
    });
    expect(write(join(folder, ".claude", "settings.json"))).toBe(
      `changing ${join(".claude", "settings.json")}`,
    );
    expect(write(join(outside, "secret.txt"))).toBe("changing a file outside its folder");
    // `..` in the text, a link inside a listed folder, a listed link out, and a second name.
    expect(write(join(folder, "notes", "..", "bot.json"))).toBe("changing bot.json");
    expect(write(join(folder, "notes", "..", "..", "elsewhere", "secret.txt"))).toBe(
      "changing a file outside its folder",
    );
    expect(write(join(folder, "notes", "out", "secret.txt"))).toBe(
      "changing a file outside its folder",
    );
    expect(write(join(folder, "linked", "secret.txt"))).toBe("changing a file outside its folder");
    expect(write(join(folder, "notes", "second.txt"))).toBe(
      `changing ${join("notes", "second.txt")}`,
    );
    // A relative path is read from where the program says it is.
    expect(write("today.md", join(folder, "notes"))).toBeUndefined();
    expect(ruleRefusal(rules, folder, "Edit", {})?.what).toBe("changing files");
    expect(ruleRefusal(rules, folder, "NotebookEdit", { notebook_path: "x.ipynb" })?.what).toBe(
      "changing x.ipynb",
    );
    // An empty list changes nothing at all.
    expect(
      ruleRefusal({ deny: [], writeOnly: [] }, folder, "Write", { file_path: "habits.md" }),
    ).toEqual({ what: "changing habits.md", rule: "no file changes" });
    // A tool that writes no file is not a file rule's to refuse.
    expect(
      ruleRefusal(rules, folder, "Read", { file_path: join(outside, "secret.txt") }),
    ).toBeUndefined();
  });

  it("#3548: names the denied tool in plain words and the rule that denied it, before any file rule", () => {
    const { folder } = botFolder();
    const rules: BotRules = { deny: ["mcp__mail__send", "shell"], writeOnly: [] };
    expect(ruleRefusal(rules, folder, "mcp__mail__send", { to: "x" })).toEqual({
      what: "using mail's send",
      rule: "no mcp__mail__send",
    });
    expect(ruleRefusal(rules, folder, "mcp__mail__read", {})).toBeUndefined();
    expect(ruleRefusal(rules, folder, "Bash", { command: "ls" })).toEqual({
      what: "running commands",
      rule: "no shell",
    });
  });
});

describe("#3548: Claude Code's hook holds a bot's rules", () => {
  const hook = (
    cwd: string,
    tool_name: string,
    tool_input: Record<string, unknown>,
    more: Record<string, unknown> = {},
  ) =>
    ({
      hook_event_name: "PreToolUse",
      session_id: "s",
      transcript_path: "/nowhere",
      cwd,
      tool_name,
      tool_input,
      tool_use_id: "toolu_1",
      ...more,
    }) as HookInput;
  const denied = (reason: string, event = "PreToolUse") => ({
    hookSpecificOutput: {
      hookEventName: event,
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  });

  it("#3548: denies what the rules deny without asking, in the mode that never asks", async () => {
    const { folder } = botFolder();
    const events: AgentEvent[] = [];
    const rules: BotRules = { deny: ["mcp__mail__send", "shell"], writeOnly: ["habits.md"] };
    const asks = new Asks(
      (event) => events.push(event),
      false,
      undefined,
      folder,
      undefined,
      rules,
    );
    expect(await asks.beforeTool("turn-1", hook(folder, "mcp__mail__send", { to: "x" }))).toEqual(
      denied("Not allowed for this bot: using mail's send."),
    );
    expect(asks.blocked("toolu_1")).toEqual({
      what: "using mail's send",
      rule: "no mcp__mail__send",
    });
    expect(asks.blocked("toolu_1")).toBeUndefined();
    expect(await asks.beforeTool("turn-1", hook(folder, "mcp__mail__read", {}))).toEqual({});
    expect(
      await asks.beforeTool("turn-1", hook(folder, "Write", { file_path: join(folder, "x.md") })),
    ).toEqual(denied("Not allowed for this bot: changing x.md."));
    expect(
      await asks.beforeTool(
        "turn-1",
        hook(folder, "Edit", { file_path: join(folder, "habits.md") }),
      ),
    ).toEqual({});
    // A sub-agent's call, and a skill's own command, meet the same rules.
    const sub = hook(folder, "Bash", { command: "curl example.invalid" }, { agent_id: "a1" });
    expect(await asks.beforeTool("turn-1", sub)).toEqual(
      denied("Not allowed for this bot: running commands."),
    );
    const skill = {
      ...hook(folder, "Bash", { command: "ls" }),
      hook_event_name: "PreSkillShellCommand",
    };
    expect(await asks.beforeTool("turn-1", skill as HookInput)).toEqual(
      denied("Not allowed for this bot: running commands.", "PreSkillShellCommand"),
    );
    // Nothing was put to the person.
    expect(events).toEqual([]);
  });

  it("#3548: refuses a write to the bot's own settings files once it has rules, whatever they allow", async () => {
    const { folder } = botFolder();
    const asks = new Asks(() => {}, false, undefined, folder, undefined, { deny: ["web"] });
    expect(
      await asks.beforeTool(
        "turn-1",
        hook(folder, "Write", { file_path: join(folder, ".mcp.json") }),
      ),
    ).toEqual(denied("Not allowed for this bot: changing this bot's settings files."));
    // Without rules, the mode that never asks leaves them alone, as before.
    const open = new Asks(() => {}, false, undefined, folder);
    expect(
      await open.beforeTool(
        "turn-1",
        hook(folder, "Write", { file_path: join(folder, ".mcp.json") }),
      ),
    ).toEqual({});
  });

  it("#3548: installs the hook in every mode for a bot with rules, and only then outside asking", () => {
    const input = { cwd: "/tmp/bot", instructions: "", env: {} };
    const callbacks = {
      canUseTool: async () => ({ behavior: "allow" as const }),
      beforeTool: async () => ({}),
      stderr: () => {},
    };
    const ruled = queryOptions({ ...input, rules: { deny: ["web"] } }, "/bin/claude", callbacks);
    expect(ruled.permissionMode).toBe("bypassPermissions");
    expect(ruled.hooks?.PreToolUse?.[0]?.hooks).toEqual([callbacks.beforeTool]);
    expect(ruled.hooks?.PreSkillShellCommand?.[0]?.hooks).toEqual([callbacks.beforeTool]);
    expect(queryOptions(input, "/bin/claude", callbacks).hooks).toBeUndefined();
  });

  it("#3548: marks a call the rules blocked with what it would have done and the rule", () => {
    const blocked = { what: "using mail's send", rule: "no mcp__mail__send" };
    const translator = new Translator(new Secrets([]), undefined, (id) =>
      id === "toolu_1" ? blocked : undefined,
    );
    const messages = [
      {
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          id: "msg_1",
          content: [
            { type: "tool_use", id: "toolu_1", name: "mcp__mail__send", input: { to: "x" } },
            { type: "tool_use", id: "toolu_2", name: "mcp__mail__read", input: {} },
          ],
        },
      },
      {
        type: "user",
        parent_tool_use_id: null,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_1",
              content: "Not allowed.",
              is_error: true,
            },
            { type: "tool_result", tool_use_id: "toolu_2", content: "Failed.", is_error: true },
          ],
        },
      },
    ] as unknown as SDKMessage[];
    const done = messages
      .flatMap((message) => translator.events(message, "turn-1"))
      .filter((event): event is WorkItemEvent => event.type === "work_item")
      .filter((item) => item.status !== "running");
    expect(done.map(({ id, status, title, blocked }) => ({ id, status, title, blocked }))).toEqual([
      { id: "toolu_1", status: "failed", title: "mcp__mail__send", blocked },
      { id: "toolu_2", status: "failed", title: "mcp__mail__read", blocked: undefined },
    ]);
  });
});

describe("#3548: Codex holds what its settings can", () => {
  it("#3548: turns off its shell, its web search and a denied tool server it has, by name", () => {
    const rules: BotRules = { deny: ["shell", "web", "mcp__mail", "mcp__gone", "mcp__clawtrate"] };
    expect(codexRuleArgs(rules, ["mail", "school"], true)).toEqual(
      [
        "features.shell_tool=false",
        "features.unified_exec=false",
        "features.js_repl=false",
        'web_search="disabled"',
        "tools.web_search=false",
        "features.web_search_request=false",
        "mcp_servers.mail.enabled=false",
        "mcp_servers.clawtrate.enabled=false",
      ].flatMap((setting) => ["-c", setting]),
    );
    expect(codexRuleArgs(undefined, ["mail"], true)).toEqual([]);
  });

  it("#3548: never starts a session with a rule it can't hold", async () => {
    const start = vi.fn(() => {
      throw new Error("started");
    });
    const adapter = new CodexAdapter({ version: "0.0.0", start });
    const input = { cwd: "/tmp/bot", instructions: "", env: {} };
    for (const rules of [{ deny: ["mcp__mail__send"] }, { deny: [], writeOnly: ["habits.md"] }]) {
      await expect(adapter.openSession({ ...input, rules })).rejects.toThrow(
        "This bot's rules are not enforced on Codex",
      );
    }
    expect(start).not.toHaveBeenCalled();
  });
});

describe("#4320: a rule about a tool server on Codex", () => {
  type Listed = { name?: string; enabled?: unknown };
  /** `codex mcp list`, stood in for: the person's own servers, and every one Codex has. */
  const lists = (own: Listed[] | string | null, all: Listed[] | string | null = own) => {
    const asked: string[] = [];
    const start: StartProgram = (call) => {
      const every = !call.args.includes("features.plugins=false");
      asked.push(every ? "every" : "own");
      const list = every ? all : own;
      const stdout = typeof list === "string" ? list : JSON.stringify(list ?? []);
      return { ended: Promise.resolve({ code: list === null ? 1 : 0, stdout }), stop: () => {} };
    };
    return { start, asked };
  };
  const on = (name: string) => ({ name, enabled: true });
  const off = (name: string) => ({ name, enabled: false });
  const opening = (startProgram: StartProgram, deny: string[]) => {
    const start = vi.fn(() => {
      throw new Error("no such program");
    });
    const adapter = new CodexAdapter({ version: "0.0.0", start, startProgram });
    const input = { cwd: "/tmp/bot", instructions: "", env: {}, rules: { deny } };
    return { start, opened: adapter.openSession(input).catch((error: unknown) => error) };
  };

  it("#4320: a bot on Codex doesn't run with a rule its program can't be held to", async () => {
    const { start: list } = lists([on("mail")], [on("docs"), on("mail")]);
    const { start, opened } = opening(list, ["mcp__mail", "mcp__docs", "web"]);
    const error = await opened;
    expect(error).toBeInstanceOf(RulesNotHeldError);
    expect(error).toMatchObject({
      message:
        "This bot's rules are not enforced on Codex: using docs. Change its rules or what it runs on.",
      unheld: ["mcp__docs"],
    });
    expect(start).not.toHaveBeenCalled();
  });

  it("#4320: a bot on Codex runs with a rule for a server that is off or not there", async () => {
    const { start: list } = lists(
      [on("mail"), off("course")],
      [on("mail"), off("course"), off("docs")],
    );
    const { start, opened } = opening(list, ["mcp__mail", "mcp__course", "mcp__docs", "mcp__gone"]);
    await opened;
    expect(start).toHaveBeenCalledOnce();
    const [launch] = start.mock.calls[0] as unknown as [{ args: string[] }];
    expect(launch.args.slice(0, 3)).toEqual(["app-server", "-c", "mcp_servers.mail.enabled=false"]);
    expect(launch.args.filter((arg) => arg.startsWith("mcp_servers."))).toHaveLength(1);
  });

  it("#4320: a rule and a tool server are matched by one form of their names", () => {
    const about: [pattern: string, name: string][] = [
      ["mcp__docs", "docs"],
      ["mcp__Docs", "docs"],
      ["mcp__my-docs", "my_docs"],
      ["mcp__my_docs", "my.docs"],
      ["mcp__my_docs", "my docs"],
      ["mcp__my", "my__docs"],
      ["mcp__docs", "mcp__docs"],
    ];
    for (const [pattern, name] of about) expect(isAboutServer(pattern, name), name).toBe(true);
    const apart: [pattern: string, name: string][] = [
      ["mcp__my", "my_docs"],
      ["mcp__docs", "docs2"],
      ["mcp__docs__read", "docs"],
      ["shell", "shell"],
    ];
    for (const [pattern, name] of apart) expect(isAboutServer(pattern, name), name).toBe(false);
  });

  it("#4320: a bot on Codex runs with a rule spelled another way than its server, and that server is off", async () => {
    for (const [pattern, name] of [
      ["mcp__Docs", "docs"],
      ["mcp__my-docs", "my_docs"],
      ["mcp__my_docs", "My-Docs"],
    ] as const) {
      const { start, opened } = opening(lists([on(name), on("mail")]).start, [pattern]);
      await opened;
      const [launch] = start.mock.calls[0] as unknown as [{ args: string[] }];
      expect(launch.args.filter((arg) => arg.startsWith("mcp_servers."))).toEqual([
        `mcp_servers.${name}.enabled=false`,
      ]);
    }
  });

  it("#4320: a bot on Codex doesn't run with a rule for a server that can't be turned off by it alone", async () => {
    const cases: [pattern: string, own: Listed[], all?: Listed[]][] = [
      // No rule can be written for these.
      ["mcp__my", [on("my__docs")]],
      ["mcp__my_docs", [on("my.docs")]],
      ["mcp__my_docs", [on("my docs")]],
      // Two alike, whoever's they are: a rule for either.
      ["mcp__my-docs", [on("my-docs"), on("my_docs")]],
      ["mcp__my_docs", [on("my-docs"), on("my_docs")]],
      ["mcp__docs", [on("docs")], [on("docs"), on("Docs")]],
      ["mcp__my", [on("my"), on("my__docs")]],
    ];
    for (const [pattern, own, all] of cases) {
      const { start, opened } = opening(lists(own, all).start, [pattern]);
      const words = `using ${pattern.slice("mcp__".length)}`;
      const error = await opened;
      expect(error).toBeInstanceOf(RulesNotHeldError);
      expect(error).toMatchObject({ message: notHeldLine("Codex", [words]), unheld: [pattern] });
      expect(start).not.toHaveBeenCalled();
    }
    // One of two alike that is off is not in the way.
    const { start, opened } = opening(lists([on("my-docs"), off("my_docs")]).start, [
      "mcp__my-docs",
    ]);
    await opened;
    expect(start).toHaveBeenCalledOnce();
  });

  it("#4320: a bot on Codex doesn't run with a rule about one tool, and Codex is not asked", async () => {
    const { start: list, asked } = lists([on("my__docs")]);
    const { start, opened } = opening(list, ["mcp__my__docs"]);
    const error = await opened;
    expect(error).toBeInstanceOf(RulesNotHeldError);
    expect(error).toMatchObject({ message: notHeldLine("Codex", ["using my's docs"]) });
    expect(asked).toEqual([]);
    expect(start).not.toHaveBeenCalled();
  });

  /** A run on Codex with these servers, all the person's own: what it reports of them. */
  const reported = async (names: string[], own: readonly string[] | "not said" = names) => {
    const recording = loadRecording("program_notices/codex_transcript.ndjson");
    const entries = recording.entries.flatMap((entry) =>
      JSON.stringify(entry).includes('"docs"')
        ? names.map(
            (name) =>
              JSON.parse(
                JSON.stringify(entry).replaceAll('"docs"', JSON.stringify(name)),
              ) as typeof entry,
          )
        : [entry],
    );
    const play = playCodex({ ...recording, entries }, {}, undefined, { own });
    const session = await play.open();
    await session.startTurn({ turnId: "t1", text: "Say hi.", files: [] });
    await play.events.until(ended);
    return play.events.of("tools").at(-1);
  };

  it("#4320: the Rules page offers a server on Codex only where a rule means it alone", async () => {
    const report = await reported(["docs", "my-notes", "my__docs", "a.b", "Mail", "mail"]);
    expect(report).toMatchObject({
      tools: ["mcp__docs", "mcp__my-notes"],
      unheld: expect.arrayContaining(["mcp__my__docs", "mcp__a_b", "mcp__mail"]),
    });
    const { unheld } = report ?? {};
    // A rule brought from another program says the same of each, as it spells it.
    const deny = ["mcp__Docs", "mcp__my", "mcp__a-b", "mcp__Mail"];
    expect(ruleStatuses({ deny }, RULES_ENFORCED.codex!, unheld).deny).toEqual({
      mcp__Docs: "bypassable",
      mcp__my: "not-enforced",
      "mcp__a-b": "not-enforced",
      mcp__Mail: "not-enforced",
    });
  });

  it("#4320: Codex's servers are not reported when its answer has no word of the person's own", async () => {
    expect(await reported(["docs"], "not said")).toBeUndefined();
  });

  it("#4320: a missing Codex says it isn't installed, whatever the bot's rules", async () => {
    const { start: startProgram, asked } = lists([]);
    const adapter = new CodexAdapter({
      version: "0",
      codexPath: "/nonexistent/codex",
      startProgram,
    });
    for (const deny of [["mcp__docs"], ["web"]])
      await expect(
        adapter.openSession({ cwd: "/tmp/bot", instructions: "", env: {}, rules: { deny } }),
      ).rejects.toBeInstanceOf(ProgramNotFoundError);
    expect(asked).toEqual([]);
  });

  it("#4320: a bot on Codex doesn't run while its tool servers can't be read", async () => {
    const unread = [null, "not json", "{}", [{ name: "docs" }], [{ enabled: true }]];
    for (const [own, all] of unread.flatMap((bad) => [[bad, []] as const, [[], bad] as const])) {
      const { start, opened } = opening(lists(own as Listed[], all as Listed[]).start, [
        "mcp__docs",
      ]);
      const error = await opened;
      expect(error).toBeInstanceOf(RulesNotHeldError);
      expect(error).toMatchObject({
        message:
          "This bot's rules can't be checked on Codex: using docs. Try again, or change its rules or what it runs on.",
        unheld: [],
      });
      expect(start).not.toHaveBeenCalled();
    }
  });

  it("#4320: a run ends when Codex starts a server its rules deny", async () => {
    const play = playCodex("simple", {}, undefined, { startProgram: lists([on("mail")]).start });
    const session = await play.open({ rules: { deny: ["mcp__mail", "mcp__codex_apps"] } });
    await session.startTurn({
      turnId: "t1",
      text: recordedText(play.recording, "turn/start"),
      files: [],
    });
    const message =
      "This bot's rules are not enforced on Codex: using codex_apps. Change its rules or what it runs on.";
    expect(await play.events.until(ended)).toMatchObject({
      outcome: "failed",
      failure: { kind: "other", rulesNotHeld: true, message },
    });
    await play.events.until(closed);
    expect(play.stops()).toBe(1);
    // The server a rule holds stays one to choose; the other never is.
    expect(play.events.of("tools").at(-1)).toMatchObject({
      tools: ["mcp__mail"],
      unheld: expect.arrayContaining(["mcp__codex_apps"]),
    });
  });

  it("#4320: a bot is given nothing when Codex started a denied server as its session opened", async () => {
    const play = playCodex("program_notices", {}, undefined, { startProgram: lists([]).start });
    const opened = play
      .open({ rules: { deny: ["mcp__docs"] } })
      .then((session) => session.startTurn({ turnId: "t1", text: "Say hi.", files: [] }));
    await expect(opened).rejects.toBeInstanceOf(RulesNotHeldError);
    expect(play.sent.map((frame) => frame.method)).not.toContain("turn/start");
    expect(play.stops()).toBe(1);

    // However the rule spells it.
    const other = playCodex("program_notices", {}, undefined, { startProgram: lists([]).start });
    await expect(other.open({ rules: { deny: ["mcp__Docs"] } })).rejects.toMatchObject({
      unheld: ["mcp__Docs"],
    });
  });

  it("#4320: a bot whose rule is about Clawtrate's tools is given nothing when Codex started a server named alike", async () => {
    const recording = loadRecording("program_notices/codex_transcript.ndjson");
    const entries = JSON.parse(
      JSON.stringify(recording.entries).replaceAll('"docs"', '"Clawtrate"'),
    ) as typeof recording.entries;
    const play = playCodex({ ...recording, entries });
    const opened = play
      .open({ rules: { deny: ["mcp__clawtrate"] } })
      .then((session) => session.startTurn({ turnId: "t1", text: "Say hi.", files: [] }));
    await expect(opened).rejects.toMatchObject({ unheld: ["mcp__clawtrate"] });
    expect(play.sent.map((frame) => frame.method)).not.toContain("turn/start");
  });

  it("#4320: a bot is given nothing when Codex started a denied server before its first message", async () => {
    const label = "mcpServer/startupStatus/updated";
    const play = playCodex("program_notices", { holdAt: [label] }, undefined, {
      startProgram: lists([]).start,
    });
    const session = await play.open({ rules: { deny: ["mcp__docs"] } });
    play.player.release(label);
    await play.events.until(closed);
    await expect(
      session.startTurn({ turnId: "t1", text: "Say hi.", files: [] }),
    ).rejects.toBeInstanceOf(RulesNotHeldError);
    expect(play.sent.map((frame) => frame.method)).not.toContain("turn/start");
  });

  it("#4320: Codex's servers are reported only once it says which a rule can turn off", async () => {
    const play = playCodex("program_notices", {}, undefined, { own: null });
    const session = await play.open();
    await session.startTurn({ turnId: "t1", text: "Say hi.", files: [] });
    await play.events.until(ended);
    expect(play.events.of("tools")).toEqual([]);
  });

  it("#4320: a run that has no server left says so, so what was kept of it goes", async () => {
    const play = playCodex("late_item", {}, undefined, { startProgram: lists([]).start });
    const session = await play.open({ rules: { deny: ["mcp__docs"] } });
    await session.startTurn({
      turnId: "t1",
      text: recordedText(play.recording, "turn/start"),
      files: [],
    });
    await play.events.until(ended);
    expect(play.events.of("tools")).toEqual([{ type: "tools", tools: [], unheld: [] }]);
  });

  it("#4320: a server its program can't hold a rule for reads as not enforced", () => {
    const rules: BotRules = { deny: ["mcp__docs", "mcp__mail"] };
    expect(ruleStatuses(rules, RULES_ENFORCED.codex!, ["mcp__docs"])).toEqual({
      deny: { mcp__docs: "not-enforced", mcp__mail: "bypassable" },
    });
  });
});

describe("#4320: a rule about Clawtrate's own tools", () => {
  const OWN = ["mcp__clawtrate", "mcp__clawtrate__message_bot"];

  it("#4320: is held on every program, and enforced only where the bot's files and commands are limited", () => {
    for (const program of ["claude", "codex", "opencode", "copilot", "kiro"]) {
      const enforced = RULES_ENFORCED[program] ?? [];
      expect(unenforced({ deny: OWN }, enforced), program).toEqual([]);
      expect(Object.values(ruleStatuses({ deny: OWN }, enforced).deny), program).toEqual([
        "bypassable",
        "bypassable",
      ]);
    }
    const limited = { deny: [...OWN, "shell"], writeOnly: ["habits.md"] };
    expect(ruleStatuses(limited, RULES_ENFORCED.claude!).deny).toEqual({
      mcp__clawtrate: "enforced",
      mcp__clawtrate__message_bot: "enforced",
      shell: "enforced",
    });
    // Spelled another way it may mean another server, and one alike is one Codex can't turn off.
    expect(unenforced({ deny: ["mcp__Clawtrate", "mcp__clawtrate2__send"] }, [])).toHaveLength(2);
    expect(
      ruleStatuses({ deny: OWN }, RULES_ENFORCED.codex!, ["mcp__clawtrate"]).deny.mcp__clawtrate,
    ).toBe("not-enforced");
  });

  it("#4320: a rule refuses a tool of a server however either is spelled, and no other", () => {
    const tool = "mcp__clawtrate__message_bot";
    for (const rule of [...OWN, "mcp__Clawtrate", "mcp__CLAWTRATE__Message-Bot"])
      expect(denyingRule([rule], tool), rule).toBe(rule);
    expect(denyingRule(["mcp__my-docs"], "mcp__My_Docs__read")).toBe("mcp__my-docs");
    const others = ["mcp__claw", "mcp__clawtrate2", "mcp__clawtrate__message", "message_bot"];
    expect(denyingRule([...others, "mcp__mail__message_bot", "shell", "web"], tool)).toBe(
      undefined,
    );
  });

  it("#4320: a bot on OpenCode, Copilot or Kiro starts with it, and with no rule that only its program could hold", async () => {
    for (const agent of [OPENCODE, COPILOT, KIRO]) {
      const start = vi.fn(() => {
        throw new Error("started");
      });
      const adapter = new AcpAdapter({ agent, version: "1", start });
      const opening = (deny: string[]) =>
        adapter
          .openSession({ cwd: "/work", instructions: "", env: {}, model: "a/b", rules: { deny } })
          .catch((error: unknown) => error);
      const stopped = await opening([...OWN, "shell"]);
      expect(stopped).toBeInstanceOf(RulesNotHeldError);
      expect(stopped).toMatchObject({ message: notHeldLine(agent.name, ["running commands"]) });
      expect(start).not.toHaveBeenCalled();
      await opening(OWN);
      expect(start).toHaveBeenCalledOnce();
    }
  });

  it("#4320: a bot on Codex starts with it, without Clawtrate's server for a rule about all, and Codex is asked nothing", async () => {
    const start = vi.fn(() => {
      throw new Error("no such program");
    });
    const startProgram = vi.fn<StartProgram>();
    const adapter = new CodexAdapter({ version: "0.0.0", start, startProgram });
    const toolServer = { url: "http://127.0.0.1:1/mcp", bearerToken: "made-up-token" };
    for (const deny of OWN) {
      const rules = { deny: [deny] };
      const input = { cwd: "/tmp/bot", instructions: "", env: {}, toolServer, rules };
      await adapter.openSession(input).catch(() => {});
    }
    const off = (start.mock.calls as unknown as [{ args: string[] }][]).map(([launch]) =>
      launch.args.includes("mcp_servers.clawtrate.enabled=false"),
    );
    expect(off).toEqual([true, false]);
    expect(startProgram).not.toHaveBeenCalled();
  });
});

describe("#3705: an action allowed for good", () => {
  it("is only an exact action: a command, one file or a tool", () => {
    expect(allowedOf({ kind: "command", command: "git status", exact: true })).toEqual({
      kind: "command",
      command: "git status",
    });
    expect(allowedOf({ kind: "file_change", paths: ["/bot/notes.md"], exact: true })).toEqual({
      kind: "file_change",
      path: "/bot/notes.md",
    });
    expect(allowedOf({ kind: "tool", tool: "Read", exact: true })).toEqual({
      kind: "tool",
      tool: "Read",
    });
    // Not marked exact, two files, more access, or too long to keep: never allowed for good.
    expect(allowedOf({ kind: "command", command: "git status" })).toBeUndefined();
    expect(allowedOf({ kind: "file_change", paths: ["/a", "/b"], exact: true })).toBeUndefined();
    expect(allowedOf({ kind: "access", exact: true })).toBeUndefined();
    const long = "x".repeat(ALLOWED_MAX_CHARS + 1);
    expect(allowedOf({ kind: "command", command: long, exact: true })).toBeUndefined();
  });

  it("#3705: a connector tool is never allowed for good, even when marked exact", () => {
    for (const tool of ["mcp__mail__send", "mcp__calendar__create_event", "mcp__mail"]) {
      expect(allowedOf({ kind: "tool", tool, exact: true })).toBeUndefined();
    }
  });

  it("is held back by a rule that denies it", () => {
    const command: AllowedAction = { kind: "command", command: "ls" };
    const file: AllowedAction = { kind: "file_change", path: "/bot/notes.md" };
    const tool: AllowedAction = { kind: "tool", tool: "mcp__mail__send" };
    expect(ruledOut(null, command)).toBe(false);
    expect(ruledOut({ deny: ["shell"] }, command)).toBe(true);
    expect(ruledOut({ deny: ["shell"] }, tool)).toBe(false);
    expect(ruledOut({ deny: ["mcp__mail"] }, tool)).toBe(true);
    expect(ruledOut({ deny: [], writeOnly: ["notes.md"] }, file)).toBe(true);
    expect(ruledOut({ deny: ["Edit"] }, file)).toBe(true);
    expect(ruledOut({ deny: ["web"] }, file)).toBe(false);
  });

  it("is removed by a person, never added: a list takes only what it holds", () => {
    const one: AllowedAction = { kind: "command", command: "ls" };
    const two: AllowedAction = { kind: "tool", tool: "Read" };
    expect(checkAllowed([two], [one, two])).toEqual([two]);
    expect(checkAllowed([], [one])).toEqual([]);
    expect(checkAllowed([{ kind: "command", command: "rm -rf /" }], [one])).toHaveProperty(
      "refused",
    );
    expect(checkAllowed({ kind: "command" }, [one])).toHaveProperty("refused");
  });
});
