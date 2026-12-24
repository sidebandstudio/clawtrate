import { BUILTIN_TOOL_NAMES, type HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { AgentInput, MonitorInput } from "@anthropic-ai/claude-agent-sdk/sdk-tools";
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/adapter.ts";
import { Asks } from "../src/claude/asks.ts";
import { codexRuleArgs } from "../src/codex/launch.ts";
import type { ThreadItem } from "../src/codex/protocol/v2/ThreadItem.ts";
import { ruleRefusal } from "../src/rule-check.ts";
import {
  allowedOf,
  denyingRule,
  goesOnline,
  LOCAL_TOOLS,
  ruledOut,
  SOMETIMES_ONLINE,
  WEB_TOOLS,
} from "../src/rules.ts";

/** Every tool that goes online whatever it is asked, as `WEB_TOOLS` has them. */
const ONLINE = `Artifact ArtifactCheck ArtifactComments ArtifactData ClaudeDesign CodeHost Config DesignSync ListAgents ListConnectors ListPlugins ListSkills Projects PushNotification REPL ReadNotifications RemoteTrigger SavePlugin SearchMcpRegistry SearchPlugins SearchSkills SendFile SendToProject SendToProjectContext SendUserFile ShareOnboardingGuide SuggestConnectors SuggestPluginInstall SuggestSkills WebFetch WebSearch Workflow propose_skills`;
/** The names Claude Code's versions have in common. */
const EVERY_VERSION = `AskUserQuestion Bash CronCreate CronDelete CronList Edit EnterPlanMode EnterWorktree ExitPlanMode ExitWorktree NotebookEdit Read ScheduleWakeup SendMessage Skill Task TaskStop WebFetch WebSearch Write`;
/** The rest of the names each version has: from its first frame, or for 2.1.111 from its own text. */
const VERSIONS: Record<string, string> = {
  "2.1.111": `Agent AgentOutputTool BashOutputTool Brief Config Glob Grep KillShell LSP ListMcpResourcesTool Monitor PowerShell PushNotification REPL ReadMcpResourceTool RemoteTrigger SendUserMessage StructuredOutput TaskCreate TaskGet TaskList TaskOutput TaskUpdate TeamCreate TeamDelete TodoWrite ToolSearch`,
  "2.1.200": `Agent DesignSync ReportFindings TaskCreate TaskGet TaskList TaskOutput TaskUpdate Workflow`,
  "2.1.250": `Agent DesignSync ListAgents ReportFindings TaskOutput Workflow`,
  "2.1.300": `Agent DesignSync ListAgents ReportFindings Workflow`,
  "2.1.337": `Agent DeferredToolPlaceholder DesignSync ListAgents Monitor ReportFindings ToolSearch Workflow`,
  "2.1.352": `Agent DeferredToolPlaceholder ListAgents Monitor ReportFindings ToolSearch Workflow`,
  "2.1.355": `Agent DeferredToolPlaceholder ListAgents Monitor ReportFindings ToolSearch Workflow`,
};
const names = (list: string) => list.split(/\s+/u);

// Each way these two tools can be asked, by the SDK's own types: one it adds, drops or renames
// fails the type check until it is said here whether it goes online.
const HELPER_RUNS: Record<NonNullable<AgentInput["isolation"]>, boolean> = {
  worktree: false,
  remote: true,
};
const WATCHES: Record<keyof MonitorInput, boolean> = {
  description: false,
  timeout_ms: false,
  command: false,
  ws: true,
};

// What Codex can do in a turn, by its protocol's own types, the same way. A picture comes from the
// service that answers the bot, and a tool server has a rule of its own.
const CODEX_ITEMS: Record<ThreadItem["type"], boolean> = {
  agentMessage: false,
  collabAgentToolCall: false,
  commandExecution: false,
  contextCompaction: false,
  dynamicToolCall: false,
  enteredReviewMode: false,
  exitedReviewMode: false,
  fileChange: false,
  functionCallOutput: false,
  hookPrompt: false,
  imageGeneration: false,
  imageView: false,
  mcpToolCall: false,
  plan: false,
  reasoning: false,
  sleep: false,
  subAgentActivity: false,
  userMessage: false,
  webSearch: true,
};

describe("#4320: the web rule covers every tool that goes online", () => {
  const sorted = (tool: string) =>
    [WEB_TOOLS, SOMETIMES_ONLINE, LOCAL_TOOLS].filter((list) => list.has(tool)).length;

  it("#4320: every tool the program's SDK and its versions name is in one list", () => {
    // A name the SDK adds or renames belongs in one of the three lists in `rules.ts`.
    for (const tool of BUILTIN_TOOL_NAMES) expect(sorted(tool), tool).toBe(1);
    for (const [version, more] of Object.entries(VERSIONS)) {
      for (const tool of names(`${EVERY_VERSION} ${more}`)) {
        expect(sorted(tool), `${tool} in ${version}`).toBe(1);
      }
    }
  });

  it("#4320: a tool the engine doesn't know is refused, by its name", () => {
    const refuse = (tool: string, deny: string[]) => ruleRefusal({ deny }, "/tmp/bot", tool, {});
    expect(refuse("NewTool", ["web"])).toEqual({ what: "using NewTool", rule: "no web" });
    expect(refuse("WebFetch", ["web"])).toEqual({ what: "using the web", rule: "no web" });
    // Workflow, REPL and Config are blocked for what the engine can't see, and named the same way.
    for (const tool of ["Workflow", "REPL", "Config"]) {
      expect(refuse(tool, ["web"]), tool).toEqual({ what: `using ${tool}`, rule: "no web" });
    }
    // A tool server's tool, Clawtrate's own included, is never one of the program's.
    for (const tool of ["mcp__clawtrate__remember", "mcp__mail__send"]) {
      expect(refuse(tool, ["web"]), tool).toBeUndefined();
    }
  });

  it("a tool Clawtrate doesn't know follows the rule on running programs too, by its name", () => {
    const refuse = (tool: string, deny: string[]) => ruleRefusal({ deny }, "/tmp/bot", tool, {});
    expect(refuse("NewTool", ["shell"])).toEqual({ what: "using NewTool", rule: "no shell" });
    expect(refuse("Bash", ["shell"])).toEqual({ what: "running commands", rule: "no shell" });
    expect(refuse("NewTool", ["Write", "mcp__mail"])).toBeUndefined();
  });

  it("the rule on running programs covers no known tool but the shell's own", () => {
    const known = [...BUILTIN_TOOL_NAMES, ...WEB_TOOLS, ...SOMETIMES_ONLINE.keys(), ...LOCAL_TOOLS];
    const servers = ["mcp__clawtrate__remember", "mcp__mail__send", "mcp__claude-in-chrome__find"];
    const covered = [...known, ...servers].filter((tool) => denyingRule(["shell"], tool, {}));
    expect([...new Set(covered)].sort()).toEqual(["Bash", "Monitor", "PowerShell"]);
  });

  it("#4320: covers each tool that goes online, its browser and its cloud sessions, and no tool that stays on the machine", () => {
    expect([...WEB_TOOLS].sort()).toEqual(names(ONLINE));
    const online = ["mcp__claude-in-chrome__navigate", "mcp__claude-code-remote__list_events"];
    for (const tool of [...names(ONLINE), ...online]) {
      expect(denyingRule(["web"], tool, {}), tool).toBe("web");
    }
    for (const tool of [...LOCAL_TOOLS, "mcp__claude-in-chrome-notes__read"]) {
      expect(denyingRule(["web"], tool, {}), tool).toBeUndefined();
    }
  });

  it("#4320: covers a helper started elsewhere and a watched socket, and no other call of those tools", () => {
    for (const [isolation, online] of Object.entries(HELPER_RUNS)) {
      expect(goesOnline("Agent", { isolation }), isolation).toBe(online);
      expect(goesOnline("Task", { isolation }), isolation).toBe(online);
    }
    // A value the SDK's types don't have yet.
    expect(goesOnline("Agent", { isolation: "elsewhere" })).toBe(true);
    for (const [key, online] of Object.entries(WATCHES)) {
      expect(goesOnline("Monitor", { [key]: { url: "wss://example.com" } }), key).toBe(online);
    }
  });

  it("#4320: a message reaches the bot's own helpers, and no other session", () => {
    const send = (to: unknown) => denyingRule(["web"], "SendMessage", { to, message: "Go on" });
    for (const to of ["main", "a0123456789abcdef"]) expect(send(to), to).toBeUndefined();
    for (const to of ["laptop", "@parent", "laptop [3f]", "session_01", " main", undefined]) {
      expect(send(to), String(to)).toBe("web");
    }
    expect(denyingRule(["web"], "SendUserMessage", { message: "Done" })).toBeUndefined();
    expect(denyingRule(["web"], "SendUserMessage", { message: "", attachments: ["a.png"] })).toBe(
      "web",
    );
  });

  it("#4320: an Always allow never covers a call that goes online of a tool whose others don't", async () => {
    const asked: AgentEvent[] = [];
    const asks = new Asks((event) => asked.push(event), true);
    const allowed = (tool: string, input: Record<string, unknown>) => {
      void asks.decide("turn-1", tool, input, {
        signal: new AbortController().signal,
        toolUseID: `toolu_${asked.length}`,
        requestId: "r",
      });
      const event = asked.at(-1);
      return event?.type === "request" ? allowedOf(event.action) : undefined;
    };
    const agent = { kind: "tool", tool: "Agent" } as const;
    expect(allowed("Agent", { prompt: "Look" })).toEqual(agent);
    expect(ruledOut({ deny: ["web"] }, agent)).toBe(false);
    expect(allowed("Agent", { prompt: "Look", isolation: "remote" })).toBeUndefined();
    expect(allowed("Monitor", { ws: { url: "wss://example.com" } })).toBeUndefined();
    expect(allowed("SendMessage", { to: "laptop", message: "Go on" })).toBeUndefined();
    // One that goes online whatever it is asked is held back by its name.
    const search = { kind: "tool", tool: "WebSearch" } as const;
    expect(allowed("WebSearch", { query: "tides" })).toEqual(search);
    expect(ruledOut({ deny: ["web"] }, search)).toBe(true);
  });

  it("#4320: on Codex, web search is what goes online, and the rule starts Codex with it off", () => {
    const online = Object.entries(CODEX_ITEMS).flatMap(([item, goes]) => (goes ? [item] : []));
    expect(online).toEqual(["webSearch"]);
    expect(codexRuleArgs({ deny: ["web"] }, [], false)).toContain('web_search="disabled"');
  });

  it("#4320: the hook refuses those calls, a helper's too, and lets the rest through", async () => {
    const asks = new Asks(() => {}, false, undefined, "/tmp/bot", undefined, { deny: ["web"] });
    const call = (tool_name: string, tool_input: Record<string, unknown>, agent_id?: string) =>
      asks.beforeTool("turn-1", {
        hook_event_name: "PreToolUse",
        session_id: "s",
        transcript_path: "/nowhere",
        cwd: "/tmp/bot",
        tool_name,
        tool_input,
        tool_use_id: "toolu_1",
        ...(agent_id === undefined ? {} : { agent_id }),
      } as HookInput);
    const refused = {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "Not allowed for this bot: using the web.",
      },
    };
    const task = { description: "Look", prompt: "Look" };
    expect(await call("Artifact", { file_path: "page.html" })).toEqual(refused);
    expect(asks.blocked("toolu_1")).toEqual({ what: "using the web", rule: "no web" });
    expect(await call("Artifact", { file_path: "page.html" }, "a1")).toEqual(refused);
    expect(await call("Agent", { ...task, isolation: "remote" })).toEqual(refused);
    expect(await call("Monitor", { ws: { url: "wss://example.com" } })).toEqual(refused);
    expect(await call("SendMessage", { to: "laptop", message: "Go on" })).toEqual(refused);
    await call("NewTool", {});
    expect(asks.blocked("toolu_1")).toEqual({ what: "using NewTool", rule: "no web" });
    expect(await call("Agent", task)).toEqual({});
    expect(await call("Monitor", { command: "tail -f log.txt" })).toEqual({});
  });
});
