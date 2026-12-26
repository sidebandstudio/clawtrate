// Which files a bot's rules let it write, where that goes by the real file: links and second names
// that lead out of the bot's folder, and how a path is spelled. The rest of the rules' cases are in
// `rules.test.ts`.
import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { Asks } from "../src/claude/asks.ts";
import type { AgentEvent } from "../src/index.ts";
import { ruleRefusal } from "../src/rule-check.ts";
import type { BotRules } from "../src/rules.ts";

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
  // A junction on Windows, which needs no right of its own to make.
  symlinkSync(outside, join(folder, "linked"), "junction");
  linkSync(join(outside, "secret.txt"), join(folder, "notes", "second.txt"));
  return { folder, outside };
}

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

  it.each(["ListMcpResourcesTool", "McpEvents", "ReadMcpResourceTool", "ReadMcpResourceDirTool"])(
    "#5080: a rule about a tool server covers its resources: %s",
    (tool) => {
      const { folder } = botFolder();
      const refused = (deny: string[], server?: unknown) =>
        ruleRefusal({ deny }, folder, tool, { server, uri: "notes://1" });
      const mail = { what: "using mail", rule: "no mcp__mail" };
      expect(refused(["mcp__mail"], "mail")).toEqual(mail);
      expect(refused(["web", "mcp__mail"], "Mail")).toEqual(mail);
      for (const other of ["docs", "mailbox", "my mail"])
        expect(refused(["mcp__mail"], other), other).toBeUndefined();
      // However the server is spelled, and as Claude Code shortens a connector's name.
      expect(refused(["mcp__my_docs"], "my docs")?.rule).toBe("no mcp__my_docs");
      expect(refused(["mcp__claude_ai_My_Docs"], "claude.ai My (Docs)")).toBeDefined();
      // None named is every server's, for the listing alone or a call that leaves it out.
      for (const none of [undefined, "", " ", null, 1])
        expect(refused(["mcp__docs", "mcp__mail"], none)?.rule).toBe("no mcp__docs");
      // No rule about a whole server says nothing of resources.
      for (const deny of [[], ["shell", "web", "Read"], ["mcp__mail__send"]])
        for (const server of ["mail", undefined])
          expect(refused(deny, server), deny.join()).toBeUndefined();
    },
  );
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

  it("#5080: refuses a ruled server's resources, and asks for a name where none is given", async () => {
    const { folder } = botFolder();
    const rules: BotRules = { deny: ["mcp__mail"] };
    const asks = new Asks(() => {}, false, undefined, folder, undefined, rules);
    const says = (tool: string, input: Record<string, unknown>) =>
      asks.beforeTool("turn-1", hook(folder, tool, input));
    const read = { server: "mail", uri: "notes://1" };
    expect(await says("ReadMcpResourceTool", read)).toEqual(
      denied("Not allowed for this bot: using mail."),
    );
    expect(asks.blocked("toolu_1")).toEqual({ what: "using mail", rule: "no mcp__mail" });
    expect(await says("ListMcpResourcesTool", {})).toEqual(
      denied("Not allowed for this bot: using mail. Name one server."),
    );
    const helper = { agent_id: "a1", agent_type: "general-purpose" };
    expect(
      await asks.beforeTool("turn-1", hook(folder, "ReadMcpResourceTool", read, helper)),
    ).toEqual(denied("Not allowed for this bot: using mail."));
    expect(await says("ListMcpResourcesTool", { server: "docs" })).toEqual({});
    expect(await says("ReadMcpResourceTool", { ...read, server: "docs" })).toEqual({});
  });

  it("#5080: leaves the resources of every server to a bot without rules", async () => {
    const { folder } = botFolder();
    const asks = new Asks(() => {}, false, undefined, folder);
    for (const input of [{}, { server: "mail", uri: "notes://1" }])
      for (const tool of ["ListMcpResourcesTool", "ReadMcpResourceTool"])
        expect(await asks.beforeTool("turn-1", hook(folder, tool, input))).toEqual({});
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
});
