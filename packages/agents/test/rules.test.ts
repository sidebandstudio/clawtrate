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
import { TOOL_SERVERS_GRACE_MS } from "../src/codex/conversation.ts";
import { codexRuleArgs } from "../src/codex/launch.ts";
import { saysTools } from "../src/codex/rpc.ts";
import { CodexAdapter } from "../src/codex/adapter.ts";
import type { StartProgram } from "../src/name.ts";
import { ProgramNotFoundError } from "../src/find.ts";
import { ruleRefusal, WRITE_TOOLS } from "../src/rule-check.ts";
import {
  type AllowedAction,
  allowedOf,
  ALLOWED_MAX_CHARS,
  allowedNamed,
  type BotRules,
  checkAllowed,
  checkRules,
  ruledOut,
  deniedWords,
  denyingRule,
  FILE_TOOLS,
  isAboutServer,
  notCheckedLine,
  notHeldLine,
  RULES_ENFORCED,
  RulesNotHeldError,
  ruleStatuses,
  unenforced,
} from "../src/rules.ts";
import type { AgentEvent, AgentSession, ReplayOptions, WorkItemEvent } from "../src/index.ts";
import {
  closed,
  ended,
  heldClock,
  playCodex,
  recordedText,
  type SaysTools,
} from "./codex/replay.ts";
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
        mcp__mail__send: "bypassable",
        web: "bypassable",
        shell: "bypassable",
        mcp__mail: "bypassable",
      },
    });
    expect(unenforced(noShell, codex)).toEqual(["changing only some files"]);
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

  it("#4320: Claude Code is told to ask about the connected tools a bot asks about, in full access and in a conversation taken up again", () => {
    const callbacks = {
      canUseTool: async () => ({ behavior: "allow" as const }),
      beforeTool: async () => ({}),
      stderr: () => {},
    };
    const input = { cwd: "/tmp/bot", instructions: "", env: {}, resumeSessionId: "s-1" };
    const start = (askFirst: string[], more = {}) =>
      queryOptions({ ...input, ...more, askFirst }, "/bin/claude", callbacks);
    const asking = start(["mcp__mail__send", "mcp__clawtrate__message_bot", "mcp__docs"]);
    expect(asking).toMatchObject({ permissionMode: "bypassPermissions", resume: "s-1" });
    expect(asking.settings).toEqual({
      fastMode: false,
      disableAllHooks: true,
      permissions: { ask: ["mcp__mail__send", "mcp__docs"] },
    });
    expect(asking.hooks?.PreToolUse?.[0]?.hooks).toEqual([callbacks.beforeTool]);
    // The engine asks about its own.
    const own = start(["mcp__clawtrate__message_bot"]);
    expect(own.settings).toEqual({ fastMode: false });
    expect(own.hooks).toBeUndefined();
    expect(start(["mcp__mail"], { ownFolderOnly: true }).settings).toMatchObject({
      permissions: { ask: ["mcp__mail"], blockReadsOutsideWorkingDirectories: true },
    });
  });

  it("#5080: Claude Code is told to ask before each command by its shell's tools, and the hook alone asks before going online", () => {
    const callbacks = {
      canUseTool: async () => ({ behavior: "allow" as const }),
      beforeTool: async () => ({}),
      stderr: () => {},
    };
    const start = (askFirst: string[]) =>
      queryOptions(
        { cwd: "/tmp/bot", instructions: "", env: {}, askFirst },
        "/bin/claude",
        callbacks,
      );
    const both = start(["shell", "mcp__mail__send", "web"]);
    expect(both.settings).toEqual({
      fastMode: false,
      disableAllHooks: true,
      permissions: { ask: ["Bash", "PowerShell", "Monitor", "mcp__mail__send"] },
    });
    expect(both.hooks?.PreToolUse?.[0]?.hooks).toEqual([callbacks.beforeTool]);
    const web = start(["web"]);
    expect(web.settings).toEqual({
      fastMode: false,
      disableAllHooks: true,
      permissions: { ask: [] },
    });
    expect(web.hooks?.PreToolUse?.[0]?.hooks).toEqual([callbacks.beforeTool]);
    expect(web.hooks?.PreSkillShellCommand?.[0]?.hooks).toEqual([callbacks.beforeTool]);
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

  it.each([
    { deny: ["shell"], commands: false },
    { deny: ["web", "Bash"], commands: false },
    { deny: ["PowerShell"], commands: false },
    { deny: ["Monitor"], commands: true },
    { deny: ["web"], commands: true },
    { deny: ["Read"], commands: true },
    { deny: [], writeOnly: ["habits.md"], commands: true },
    { commands: true },
  ])(
    "#5080: a bot's rules hold for files a message names and commands in a skill: $deny",
    ({ commands, ...rules }) => {
      const { env, settings } = queryOptions(
        {
          ...{ cwd: "/tmp/bot", instructions: "", env: {} },
          ...(rules.deny && { rules: { ...rules, deny: rules.deny } }),
        },
        "/bin/claude",
        { canUseTool: async () => ({ behavior: "allow" as const }), stderr: () => {} },
      );
      expect(settings).toEqual({
        fastMode: false,
        ...(!commands && { disableSkillShellExecution: true }),
      });
      expect(env).toEqual({
        CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1",
        ...(rules.deny && { CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1" }),
      });
    },
  );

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
    for (const rules of [{ deny: ["Write"] }, { deny: [], writeOnly: ["habits.md"] }]) {
      await expect(adapter.openSession({ ...input, rules })).rejects.toThrow(
        "This bot's rules are not enforced on Codex",
      );
    }
    expect(start).not.toHaveBeenCalled();
  });
});

describe("#4320: a rule about a tool server on Codex", () => {
  type Listed = { name?: string; enabled?: unknown };
  /**
   * `codex mcp list`, stood in for: the person's own servers, and every one Codex has. And `codex mcp
   * get`: each server's settings, `off` the tools they turn off.
   */
  const lists = (
    own: Listed[] | string | null,
    all: Listed[] | string | null = own,
    off: unknown = null,
  ) => {
    const asked: string[] = [];
    const start: StartProgram = (call) => {
      if (call.args.includes("get")) {
        asked.push(call.args.at(-2)!);
        const stdout = JSON.stringify({ enabled_tools: ["read", "send"], disabled_tools: off });
        return { ended: Promise.resolve({ code: 0, stdout }), stop: () => {} };
      }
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
    const start = vi.fn((_launch: { args: readonly string[] }) => {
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

  // One tool of a server.
  /** Why a session with these rules isn't started, or the settings it starts with. */
  const starting = async (list: ReturnType<typeof lists>, deny: string[]) => {
    const { start, opened } = opening(list.start, deny);
    const error = await opened;
    return start.mock.calls[0]?.[0].args.filter((arg) => arg.startsWith("mcp_servers.")) ?? error;
  };
  const notHeld = (pattern: string) => ({
    message: notHeldLine("Codex", [deniedWords(pattern)]),
    unheld: [pattern],
  });

  /** What Codex says of a server's tools. */
  const toolsOf = (name: string, tools: string[]) => {
    return { name, tools: Object.fromEntries(tools.map((tool) => [tool, {}])) };
  };
  /** A conversation whose server `docs`, the person's own, is `status` by the end of its start. */
  const recordingOf = (status = "ready", name = "docs", version = "0.159.0") => {
    const recording = loadRecording("program_notices/codex_transcript.ndjson");
    const entries = recording.entries.map(
      (entry) =>
        JSON.parse(
          JSON.stringify(entry)
            .replace('"name":"docs","status":"failed"', `"name":"docs","status":"${status}"`)
            .replace("clawtrate_desktop/0.171.0", `Clawtrate/${version} (Mac OS 26.0; arm64)`)
            .replaceAll('"docs"', JSON.stringify(name)),
        ) as typeof entry,
    );
    return { ...recording, entries };
  };
  /** That conversation, with Codex saying `tools` of its server; undefined, it refuses to. */
  const playing = (
    tools: (launch: number) => string[] | undefined | Promise<string[]>,
    {
      recording = recordingOf(),
      own = ["docs"],
      origins = undefined as unknown,
      listed = ["docs"],
      clock = heldClock().clock,
      holdAt = [] as NonNullable<ReplayOptions["holdAt"]>,
      says = (async (server, launch) => {
        const said = await tools(launch);
        return said && { data: [toolsOf(server, said)] };
      }) as SaysTools,
      lingers = false,
    } = {},
  ) =>
    playCodex(recording, { holdAt: [...holdAt, "turn/completed"] }, clock, {
      own,
      origins,
      startProgram: lists(listed.map(on)).start,
      says,
      lingers,
    });
  const noSend = { rules: { deny: ["mcp__docs__send"] } };
  const finished = async (play: ReturnType<typeof playCodex>, session: AgentSession) => {
    await session.startTurn({ turnId: "t1", text: "Say hi.", files: [] });
    // Once every server has said its tools.
    await play.events.until((event) => event.type === "tools");
    play.player.release("turn/completed");
    expect(await play.events.until(ended)).toMatchObject({ outcome: "finished" });
    return play.events.of("tools").at(-1);
  };
  const toolsOff = (launch: { args: readonly string[] }) =>
    launch.args.filter((arg) => arg.includes("disabled_tools"));

  it("#4320: turns off one tool of the person's server with the ones they turned off, and leaves their list of allowed ones", async () => {
    const list = lists([on("mail"), on("docs")], undefined, ["archive", "send"]);
    expect(await starting(list, ["mcp__mail__send", "mcp__mail__delete"])).toEqual([
      'mcp_servers.mail.disabled_tools=["archive","send","delete"]',
    ]);
    // Only the server a rule is about is read.
    expect(list.asked).toEqual(["own", "every", "mail"]);
  });

  it("#4320: a rule about a tool of a server that isn't there, or is off, has nothing to hold", async () => {
    const list = lists([on("mail"), off("course")]);
    expect(await starting(list, ["mcp__gone__read", "mcp__course__submit"])).toEqual([]);
    const both = ["mcp__mail", "mcp__mail__send"];
    expect(await starting(list, both)).toEqual(["mcp_servers.mail.enabled=false"]);
    expect(list.asked).not.toContain("mail");
  });

  it("#4320: a bot on Codex doesn't run with a rule about a tool of a server that isn't the person's own", async () => {
    const list = lists([on("mail")], [on("mail"), on("calendar")]);
    const error = await starting(list, ["mcp__mail__send", "mcp__calendar__add"]);
    expect(error).toBeInstanceOf(RulesNotHeldError);
    expect(error).toMatchObject(notHeld("mcp__calendar__add"));
  });

  it("#4320: a server and a tool spelled alike never stand for each other", async () => {
    const cases: [pattern: string, servers: string[]][] = [
      // `docs__read` on `my`, or `read` on `my__docs`.
      ["mcp__my__docs__read", ["my", "my__docs"]],
      ["mcp__my-docs__read", ["my-docs", "my_docs"]],
      ["mcp__my_docs__read", ["my.docs"]],
    ];
    for (const [pattern, servers] of cases)
      expect(await starting(lists(servers.map(on)), [pattern])).toMatchObject(notHeld(pattern));
    // `docs` on `my`, which isn't there: the server `my__docs` is not what the rule is about.
    expect(await starting(lists([on("my__docs")]), ["mcp__my__docs"])).toEqual([]);
    const rules: BotRules = { deny: ["mcp__my__docs", "mcp__docs__read", "mcp__docs__send"] };
    // The server `my__docs` can't be held, and `my`'s tool `docs` can; of `docs`, one tool can't.
    const [servers, tools] = [["mcp__my__docs"], ["mcp__docs__read"]];
    expect(ruleStatuses(rules, RULES_ENFORCED.codex!, servers, tools).deny).toEqual({
      mcp__my__docs: "bypassable",
      mcp__docs__read: "not-enforced",
      mcp__docs__send: "bypassable",
    });
  });

  it("#4320: a bot on Codex doesn't run while the tools a person turned off can't be read", async () => {
    for (const unread of [{}, "send", [1]]) {
      const list = lists([on("mail")], undefined, unread);
      const error = await starting(list, ["mcp__mail__send", "web"]);
      expect(error).toBeInstanceOf(RulesNotHeldError);
      const message = notCheckedLine("Codex", ["using mail's send"]);
      expect(error).toMatchObject({ message, unheld: [] });
    }
  });

  it("#4320: a session is ready once Codex says the server has left the tool out", async () => {
    const answer = Promise.withResolvers<string[]>();
    const play = playing(() => answer.promise);
    const ready = vi.fn((session: AgentSession) => session);
    const opened = play.open(noSend).then(ready);
    await vi.waitFor(() =>
      expect(play.launches.map(toolsOff)).toEqual([['mcp_servers.docs.disabled_tools=["send"]']]),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ready).not.toHaveBeenCalled();
    answer.resolve(["read"]);
    // The page offers the server and its tools, the one turned off too.
    expect(await finished(play, await opened)).toEqual({
      type: "tools",
      tools: ["mcp__docs", "mcp__docs__read", "mcp__docs__send"],
      unheld: ["mcp__clawtrate"],
    });
  });

  it("#4320: a tool the rule spells another way is turned off by its own name", async () => {
    const play = playing((launch) => (launch === 1 ? ["read.file", "send"] : ["send"]));
    const session = await play.open({ rules: { deny: ["mcp__Docs__read_file"] } });
    expect(play.launches.map(toolsOff)).toEqual([
      ['mcp_servers.docs.disabled_tools=["read_file"]'],
      ['mcp_servers.docs.disabled_tools=["read.file"]'],
    ]);
    // The first is over before the bot is given anything.
    expect(play.stops()).toBe(1);
    await finished(play, session);
  });

  it("#4320: a bot is given nothing when its server still has a tool its rules deny", async () => {
    // Two alike, or one Codex keeps on whatever it is told.
    for (const tools of [["read.file", "read-file"], ["read_file"]]) {
      const play = playing(() => tools);
      await expect(play.open({ rules: { deny: ["mcp__docs__read_file"] } })).rejects.toMatchObject(
        notHeld("mcp__docs__read_file"),
      );
      expect(play.launches).toHaveLength(tools.length === 2 ? 1 : 2);
      expect(play.stops()).toBe(play.launches.length);
      expect(play.sent.map((frame) => frame.method)).not.toContain("turn/start");
    }
  });

  it("#4320: a bot is given nothing while Codex doesn't say which tools a server with such a rule has", async () => {
    const play = playing(() => undefined);
    await expect(play.open(noSend)).rejects.toMatchObject({
      message: notCheckedLine("Codex", ["using docs's send"]),
      unheld: [],
    });
    expect(play.sent.map((frame) => frame.method)).not.toContain("turn/start");
  });

  it("#4320: a server that fails to start has no tool to turn off, and the bot runs", async () => {
    const play = playing(() => undefined, { recording: recordingOf("failed") });
    await finished(play, await play.open(noSend));
  });

  it("#4320: a server still starting holds the bot up only as long as Codex waits for it, and is held as it starts", async () => {
    const { clock, passAll } = heldClock();
    const slow = "mcpServer/startupStatus/updated";
    const holdAt = [{ label: slow, occurrence: 4 }];
    const play = playing(() => ["send"], { clock, holdAt });
    let session: AgentSession | undefined;
    const opened = play.open(noSend).then((open) => (session = open));
    await play.player.reached(slow, 4);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(session).toBeUndefined();
    passAll();
    await opened;
    play.player.release(slow, 4);
    await play.events.until(closed);
    await expect(finished(play, session!)).rejects.toMatchObject({ unheld: ["mcp__docs__send"] });
  });

  it("#4320: a session whose program ends while its servers start doesn't open, and doesn't wait", async () => {
    const recording = recordingOf("starting");
    const start = recording.entries.findIndex(
      (entry) => "label" in entry && entry.label === "turn/start",
    );
    const entries = recording.entries.toSpliced(start, 0, recording.entries.at(-1)!);
    const play = playing(() => [], { recording: { ...recording, entries } });
    await expect(play.open(noSend)).rejects.toThrow("Codex stopped unexpectedly");
  });

  it("#4320: a bot is given nothing when Codex starts a server it didn't list, with a tool its rules deny", async () => {
    const play = playing(() => ["read"], { listed: [] });
    await expect(play.open(noSend)).rejects.toMatchObject(notHeld("mcp__docs__send"));
  });

  it("#4320: the Rules page offers each tool of the person's servers that a rule means alone", async () => {
    const report = async (name: string, tools: string[] | undefined) => {
      const play = playing(() => tools, { recording: recordingOf("ready", name), own: [name] });
      return finished(play, await play.open());
    };
    expect(await report("docs", ["read", "a.b", "a-b", "Send", "send", "find/it"])).toEqual({
      type: "tools",
      tools: ["mcp__docs", "mcp__docs__read"],
      unheld: ["mcp__clawtrate"],
      unheldTools: expect.arrayContaining(["mcp__docs__a_b", "mcp__docs__send"]),
    });
    // None of a server no rule can name, and only the server when Codex doesn't say.
    expect(await report("my docs", ["read"])).toMatchObject({ tools: [] });
    expect(await report("docs", undefined)).toMatchObject({ tools: ["mcp__docs"] });
  });

  /** What is reported of `docs` and its tool `read` when Codex says its settings come from `origins`. */
  const reportedFrom = async (origins: unknown) => {
    const play = playing(() => ["read"], { origins });
    return (await finished(play, await play.open()))?.tools;
  };
  const [folder, person] = ["project", "user"].map((type) => ({ name: { type }, version: "1" }));

  it("#4320: a server set up only in the bot's folder is offered whole, without its single tools", async () => {
    const origins = {
      "mcp_servers.docs.command": folder,
      "mcp_servers.docs.args.0": folder,
      // Another server's, whatever its name starts with.
      "mcp_servers.docs2.command": person,
      model: person,
    };
    expect(await reportedFrom(origins)).toEqual(["mcp__docs"]);
  });

  it("#4320: the person's own server keeps its single tools on offer, also with something added in the bot's folder", async () => {
    const own = { "mcp_servers.docs.command": person, "mcp_servers.docs.env.LANG": folder };
    // As one does when Codex doesn't say where its settings come from.
    for (const origins of [own, undefined, null, {}, "?", { "mcp_servers.docs.command": null }])
      expect(await reportedFrom(origins)).toEqual(["mcp__docs", "mcp__docs__read"]);
  });

  it("#4320: Codex is asked for tools only from the version that answers about a session's own server", async () => {
    const calls = (version: string) =>
      saysTools(`Clawtrate/${version} (Mac OS 26.0; arm64) unknown`);
    for (const version of ["0.159.0", "0.159.1", "0.160.0-alpha.1", "0.179.0", "1.0.0"])
      expect(calls(version), version).toBe(true);
    for (const version of ["0.158.0", "0.159.0-alpha.3", "0.99.0", "0.0.0", "next"])
      expect(calls(version), version).toBe(false);
    for (const unread of [undefined, "", "Codex", 159]) expect(saysTools(unread)).toBe(false);
  });

  it("#4320: an older Codex, or one whose version can't be read, is never asked for tools, and a rule about one stops the bot", async () => {
    for (const version of ["0.158.0", "next"]) {
      const says = vi.fn();
      const recording = recordingOf("ready", "docs", version);
      const ruled = playing(() => [], { recording, says });
      const opened = ruled.open({ rules: { deny: ["mcp__docs__send", "mcp__docs__read"] } });
      await expect(opened).rejects.toMatchObject({
        message: notHeldLine("Codex", ["using docs's send", "using docs's read"]),
        unheld: ["mcp__docs__send", "mcp__docs__read"],
      });
      expect(ruled.stops()).toBe(1);
      expect(ruled.sent.map((frame) => frame.method)).not.toContain("thread/start");

      // Without one, or with one for a server that isn't there, it runs, and only servers are offered.
      for (const deny of [undefined, ["mcp__gone__read"]]) {
        const play = playing(() => [], { recording, says });
        const report = await finished(play, await play.open(deny && { rules: { deny } }));
        expect(report).toMatchObject({ tools: ["mcp__docs"], unheld: ["mcp__clawtrate"] });
      }
      expect(says).not.toHaveBeenCalled();
    }
  });

  it("#4320: a server that has started is waited for until Codex answers about it, however late", async () => {
    const { clock, pass } = heldClock();
    const answers = [Promise.withResolvers<string[]>(), Promise.withResolvers<string[]>()];
    const play = playing((launch) => answers[launch - 1]!.promise, { clock });
    const ready = vi.fn((session: AgentSession) => session);
    const opened = play.open({ rules: { deny: ["mcp__docs__read_file"] } }).then(ready);
    const later = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      pass(TOOL_SERVERS_GRACE_MS);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(ready).not.toHaveBeenCalled();
    };
    await later();
    answers[0]!.resolve(["read.file"]);
    await later();
    expect(play.launches).toHaveLength(2);
    answers[1]!.resolve([]);
    await finished(play, await opened);

    // One that never comes.
    const none = playing(() => new Promise(() => {}), { clock });
    const failed = none.open(noSend).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 20));
    pass(30_000);
    expect(await failed).toMatchObject({
      message: notCheckedLine("Codex", ["using docs's send"]),
    });
  });

  it("#4320: a server whose tools Codex couldn't list can't be checked, and isn't one without tools", async () => {
    const says: SaysTools = (name) => ({
      data: [{ ...toolsOf(name, []), toolsError: "timed out" }],
    });
    await expect(playing(() => [], { says }).open(noSend)).rejects.toMatchObject({
      message: notCheckedLine("Codex", ["using docs's send"]),
      unheld: [],
    });
  });

  it("#4320: Codex is started again only once the one before it has ended, or a while after it was killed", async () => {
    for (const late of [false, true]) {
      const { clock, pass } = heldClock();
      const play = playing((launch) => (launch === 1 ? ["read.file"] : []), {
        lingers: true,
        clock,
      });
      const opened = play.open({ rules: { deny: ["mcp__docs__read_file"] } });
      await vi.waitFor(() => expect(play.stops()).toBe(1));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(play.launches).toHaveLength(1);
      if (late) pass(3_000);
      else play.endAll();
      await opened;
      expect(play.launches).toHaveLength(2);
    }
  });

  it("#4320: a session still opening ends at once when it is told to, and one that has opened doesn't", async () => {
    // While a server starts, while Codex is asked about one, and while the first program ends.
    const waits = [
      { recording: recordingOf("starting") },
      { says: () => new Promise(() => {}) },
      { says: () => ({ data: [toolsOf("docs", ["read.file"])] }), lingers: true },
    ];
    for (const wait of waits) {
      const stop = new AbortController();
      const play = playing(() => [], wait);
      const rules = { deny: ["mcp__docs__read_file"] };
      const failed = play.open({ rules, signal: stop.signal }).catch((error: unknown) => error);
      await vi.waitFor(() => expect(play.sent.at(-1)?.method).toMatch(/thread|mcpServer/u));
      await new Promise((resolve) => setTimeout(resolve, 20));
      stop.abort();
      expect(await failed).toBeInstanceOf(Error);
      expect(play.stops()).toBe(1);
      expect(play.launches).toHaveLength(1);
    }
    const stop = new AbortController();
    const play = playing(() => []);
    const session = await play.open({ ...noSend, signal: stop.signal });
    stop.abort();
    await finished(play, session);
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

  it("#4320: Codex, OpenCode, Copilot and Kiro don't start for a tool they can't be held to ask about", async () => {
    const start = vi.fn(() => {
      throw new Error("started");
    });
    const adapters = [OPENCODE, COPILOT, KIRO].map((agent) => ({
      name: agent.name,
      adapter: new AcpAdapter({ agent, version: "1", start }),
    }));
    const codex = { name: "Codex", adapter: new CodexAdapter({ version: "0.0.0", start }) };
    for (const { name, adapter } of [codex, ...adapters]) {
      const askFirst = ["mcp__mail__send"];
      await expect(
        adapter.openSession({ cwd: "/work", instructions: "", env: {}, model: "a/b", askFirst }),
      ).rejects.toThrow(notHeldLine(name, ["asking before using mail's send"]));
    }
    expect(start).not.toHaveBeenCalled();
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

  it("#2531: an action is named with the computer where it was given, and an app that names none can still remove it", () => {
    const here: AllowedAction = { kind: "command", command: "ls" };
    const there: AllowedAction = { ...here, on: "studio" };
    expect(allowedNamed([there, here], here)).toEqual([here]);
    expect(allowedNamed([there, here], there)).toEqual([there]);
    expect(allowedNamed([there], here)).toEqual([there]);
    expect(allowedNamed([there, here], { ...here, on: null })).toEqual([here]);
    expect(allowedNamed([there], { ...here, on: null })).toEqual([]);
    expect(allowedNamed([here], there)).toEqual([]);
    expect(allowedNamed([here], null)).toEqual([]);
    expect(checkAllowed([here], [there])).toEqual([there]);
    expect(checkAllowed([there], [here])).toHaveProperty("refused");
  });
});
