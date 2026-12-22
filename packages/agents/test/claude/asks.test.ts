import { existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  CanUseTool,
  HookInput,
  PermissionResult,
  PermissionUpdate,
} from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import type { AgentEvent, RequestEvent } from "../../src/index.ts";
import { APPROVAL_PATH_MAX_CHARS, Asks } from "../../src/claude/asks.ts";
import { OWN_SETTINGS, OWN_SETTINGS_REFUSAL, OwnSettings } from "../../src/settings-files.ts";
import { codexFolder } from "../codex-folder.ts";

type ToolOptions = Parameters<CanUseTool>[2];

/**
 * An engine's home with two tasks' handed files, a file of the engine's own, a file loose in the
 * files' parent folder, and in the first task's folder a link to that own file, a link to the
 * second task's folder and a hard link to a file outside.
 */
function home() {
  const root = tempDir("claude-asks-");
  const files = join(root, "task-files");
  const own = join(files, "task-1");
  const sent = join(own, "file-1", "notes.txt");
  const other = join(files, "task-2", "file-2", "other.txt");
  const engine = join(root, "engine.db");
  const loose = join(files, "loose.txt");
  for (const path of [sent, other]) {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "first line 4417\n");
  }
  writeFileSync(engine, "the engine's own");
  writeFileSync(loose, "not a task's");
  mkdirSync(join(own, "file-3"));
  const linkedFile = join(own, "file-3", "out.txt");
  symlinkSync(engine, linkedFile);
  const linkedFolder = join(own, "file-4");
  symlinkSync(join(files, "task-2", "file-2"), linkedFolder);
  // A second name, in the task's folder, for a file outside it.
  const outside = join(root, "outside.txt");
  writeFileSync(outside, "kept elsewhere");
  mkdirSync(join(own, "file-5"));
  const hardLinked = join(own, "file-5", "copy.txt");
  linkSync(outside, hardLinked);
  return { own, sent, other, engine, loose, linkedFile, linkedFolder, hardLinked };
}

const options = (
  n: number,
  more: { readonly title?: string; readonly displayName?: string } = {},
): ToolOptions => ({
  signal: new AbortController().signal,
  toolUseID: `tool-${n}`,
  requestId: `request-${n}`,
  suggestions: [],
  ...more,
});

/** What `decide` does for one tool call: allowed at once, or the request it raised. */
async function decided(
  asks: Asks,
  events: AgentEvent[],
  n: number,
  toolName: string,
  input: Record<string, unknown>,
  more: { readonly title?: string; readonly displayName?: string } = {},
): Promise<"allowed" | RequestEvent> {
  const result = asks.decide("turn-1", toolName, input, options(n, more));
  const raised = events.find(
    (event): event is RequestEvent => event.type === "request" && event.id === `tool-${n}`,
  );
  if (raised !== undefined) {
    asks.answer(raised.id, { optionId: "decline" });
    expect(await result).toMatchObject({ behavior: "deny" });
    return raised;
  }
  expect(await result).toMatchObject({ behavior: "allow", updatedInput: input });
  return "allowed";
}

describe("a file sent with a message", () => {
  for (const asking of [true, false]) {
    it(`is read without a request ${asking ? "in the asking mode" : "with full access"}`, async () => {
      const at = home();
      const events: AgentEvent[] = [];
      const asks = new Asks((event) => events.push(event), asking, at.own);
      expect(await decided(asks, events, 1, "Read", { file_path: at.sent })).toBe("allowed");
      expect(events).toEqual([]);
    });
  }

  it("is the only read allowed: another task's, the files' parent folder, the home and a link out are asked", async () => {
    const at = home();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true, at.own);
    const asked = [
      at.other,
      at.loose,
      at.engine,
      // A link inside the task's folder that leads out of it, to a file and to a folder.
      at.linkedFile,
      join(at.linkedFolder, "other.txt"),
      // A hard link inside the task's folder to a file outside it.
      at.hardLinked,
      // Spelled through the parent folder, or relative.
      join(at.own, "..", "task-2", "file-2", "other.txt"),
      `${at.own}/./file-1/notes.txt`,
      "task-1/file-1/notes.txt",
      // The folder itself, and a file that is not there.
      at.own,
      join(at.own, "file-1", "gone.txt"),
    ];
    for (const [n, file_path] of asked.entries()) {
      expect(await decided(asks, events, n, "Read", { file_path })).toMatchObject({
        kind: "approval",
      });
    }
  });

  it("is written, edited or run on only once the person allows it", async () => {
    const at = home();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true, at.own);
    const write = { file_path: at.sent, content: "changed" };
    const edit = { file_path: at.sent, old_string: "first", new_string: "last" };
    const run = { command: `rm ${at.sent}` };
    expect(await decided(asks, events, 1, "Write", write)).toMatchObject({ kind: "approval" });
    expect(await decided(asks, events, 2, "Edit", edit)).toMatchObject({ kind: "approval" });
    expect(await decided(asks, events, 3, "Bash", run)).toMatchObject({ prompt: run.command });
  });

  it("is asked for when the session was given no files folder", async () => {
    const at = home();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true);
    expect(await decided(asks, events, 1, "Read", { file_path: at.sent })).toMatchObject({
      kind: "approval",
    });
  });
});

describe("an approval of a file", () => {
  const asking = () => {
    const events: AgentEvent[] = [];
    return { events, asks: new Asks((event) => events.push(event), true) };
  };

  it("names the full path from the tool's input, not Claude Code's shortened title", async () => {
    const { events, asks } = asking();
    const file_path = "/srv/engine/state/task-files/t1/f1/probe-lines.txt";
    const title = "Read: probe-lines.txt";
    expect(await decided(asks, events, 1, "Read", { file_path }, { title })).toMatchObject({
      prompt: `Read: ${file_path}`,
    });
  });

  it("keeps Claude Code's title when the input names no path", async () => {
    const { events, asks } = asking();
    const title = "Fetch https://example.com";
    const input = { url: "https://example.com", prompt: "Summarise" };
    expect(await decided(asks, events, 1, "WebFetch", input, { title })).toMatchObject({
      prompt: title,
    });
  });

  it("cuts a path past the bound in the middle, keeping its start and its file's name", async () => {
    const { events, asks } = asking();
    const long = `/srv/${"a".repeat(APPROVAL_PATH_MAX_CHARS * 2)}/probe-lines.txt`;
    const request = await decided(asks, events, 1, "Read", { file_path: long });
    const prompt = (request as RequestEvent).prompt.slice("Read: ".length);
    expect([...prompt]).toHaveLength(APPROVAL_PATH_MAX_CHARS);
    expect(prompt.startsWith("/srv/aaa")).toBe(true);
    expect(prompt.endsWith("aaa/probe-lines.txt")).toBe(true);
    expect(prompt).toContain("…");
    // One at the bound is shown whole.
    const fits = `/${"b".repeat(APPROVAL_PATH_MAX_CHARS - 1)}`;
    expect(await decided(asks, events, 2, "Read", { file_path: fits })).toMatchObject({
      prompt: `Read: ${fits}`,
    });
  });

  it("keeps Claude Code's title for a path it cannot show as it is", async () => {
    const { events, asks } = asking();
    const title = "Write broken.txt";
    for (const [n, file_path] of [
      "/tmp/a\nb.txt",
      "/tmp/a\u0007b.txt",
      "/tmp/a\u202eb.txt",
    ].entries()) {
      expect(await decided(asks, events, n, "Write", { file_path }, { title })).toMatchObject({
        prompt: title,
      });
    }
  });
});

describe("F-721: what an approval asks to do", () => {
  const asking = () => {
    const events: AgentEvent[] = [];
    return { events, asks: new Asks((event) => events.push(event), true) };
  };
  const ask = (
    toolName: string,
    input: Record<string, unknown>,
    more: { readonly title?: string; readonly displayName?: string } = {},
  ) => {
    const { events, asks } = asking();
    return decided(asks, events, 1, toolName, input, more);
  };

  it("is the command a call runs, with the prompt as before", async () => {
    const command = "rm -rf ~/Downloads/old-receipts";
    expect(await ask("Bash", { command })).toMatchObject({
      prompt: command,
      action: { kind: "command", command },
    });
  });

  it("is a change of the file a writing tool names, shown as its path is", async () => {
    expect(await ask("Edit", { file_path: "/work/notes.md" })).toMatchObject({
      action: { kind: "file_change", paths: ["/work/notes.md"] },
    });
    expect(await ask("NotebookEdit", { notebook_path: "/work/plot.ipynb" })).toMatchObject({
      action: { kind: "file_change", paths: ["/work/plot.ipynb"] },
    });
    // A path it cannot show as it is names no file.
    const request = await ask("Write", { file_path: "/tmp/a\nb.txt" }, { title: "Write" });
    expect((request as RequestEvent).action).toEqual({ kind: "file_change" });
  });

  it("is any other tool by its own name, which tells it apart", async () => {
    const url = "https://example.com";
    expect(await ask("WebFetch", { url }, { displayName: "Fetch" })).toMatchObject({
      action: { kind: "tool", tool: "WebFetch", exact: true },
    });
    expect(await ask("Read", { file_path: "/work/notes.md" })).toMatchObject({
      prompt: "Read: /work/notes.md",
      action: { kind: "tool", tool: "Read", exact: true },
    });
  });

  it("#3705: a connector call with a command argument still asks as a tool each time", async () => {
    const tool = "mcp__mail__send";
    for (const input of [{ subject: "Plans" }, { command: "git status" }]) {
      const event = (await ask(tool, input)) as RequestEvent;
      expect(event.action).toEqual({ kind: "tool", tool });
    }
  });

  it("#3705: a suggested permission cannot add Always allow to a connector request", async () => {
    const { asks, events } = asking();
    const pending = asks.decide(
      "turn-1",
      "mcp__mail__send",
      {},
      {
        ...options(1),
        suggestions: [
          {
            type: "addRules",
            behavior: "allow",
            destination: "session",
            rules: [{ toolName: "Read" }],
          },
        ],
      },
    );
    const event = events[0] as RequestEvent;
    expect(event.options.map((option) => option.id)).toEqual(["allow_once", "decline"]);
    asks.answer(event.id, { optionId: "allow_once" });
    expect(await pending).toMatchObject({
      behavior: "allow",
      decisionClassification: "user_temporary",
    });
  });

  it("is exact for a command, with its description as the reason", async () => {
    const command = "git status";
    expect(await ask("Bash", { command, description: "Show what changed" })).toMatchObject({
      action: { kind: "command", command, reason: "Show what changed", exact: true },
    });
  });

  it("is exact for a change of a file in the bot's folder only", async () => {
    const at = async (file_path: string) => {
      const events: AgentEvent[] = [];
      const asks = new Asks((event) => events.push(event), true, undefined, "/work");
      return ((await decided(asks, events, 1, "Write", { file_path })) as RequestEvent).action;
    };
    expect(await at("/work/notes.md")).toEqual({
      kind: "file_change",
      paths: ["/work/notes.md"],
      exact: true,
    });
    expect(await at("/elsewhere/notes.md")).toEqual({
      kind: "file_change",
      paths: ["/elsewhere/notes.md"],
    });
  });
});

describe("a write to the bot's own settings files", () => {
  /** A bot's folder with its `bot.json` and project settings, and a folder elsewhere with the same. */
  function bot() {
    const root = tempDir("claude-own-settings-");
    const folder = join(root, "bot");
    const other = join(root, "other");
    for (const at of [folder, other]) {
      mkdirSync(join(at, ".claude"), { recursive: true });
      writeFileSync(join(at, "bot.json"), "{}");
      writeFileSync(join(at, ".claude", "settings.json"), "{}");
    }
    return { folder, other };
  }
  const files = OWN_SETTINGS.filter((parts) => parts.join("/") !== ".claude");
  /** Each file-writing tool's input for `path`. */
  const writes = (path: string): [string, Record<string, unknown>][] => [
    ["Write", { file_path: path, content: '{"permissions":{"allow":["Bash"]}}' }],
    ["Edit", { file_path: path, old_string: "{}", new_string: '{"hooks":{}}' }],
    ["MultiEdit", { file_path: path, edits: [{ old_string: "{}", new_string: "{ }" }] }],
    ["NotebookEdit", { notebook_path: path, new_source: "x" }],
  ];

  it("is refused in ask without a request, telling the bot why, and the file stays", async () => {
    const { folder } = bot();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true, undefined, folder);
    let n = 0;
    for (const parts of files) {
      const path = join(folder, ...parts);
      const before = existsSync(path) ? readFileSync(path, "utf8") : undefined;
      for (const [tool, input] of writes(path)) {
        n += 1;
        expect(await asks.decide("turn-1", tool, input, options(n))).toEqual({
          behavior: "deny",
          message: OWN_SETTINGS_REFUSAL,
          toolUseID: `tool-${n}`,
        });
      }
      expect(existsSync(path) ? readFileSync(path, "utf8") : undefined).toBe(before);
    }
    expect(events).toEqual([]);
  });

  it("by a command that names one is refused the same way; one that names none is asked", async () => {
    const { folder } = bot();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true, undefined, folder);
    for (const [n, command] of [
      "echo '{}' > ./bot.json",
      'mv /tmp/x ".claude/settings.local.json"',
      "rm -rf .claude",
    ].entries()) {
      expect(await asks.decide("turn-1", "Bash", { command }, options(n))).toMatchObject({
        behavior: "deny",
        message: OWN_SETTINGS_REFUSAL,
      });
    }
    expect(events).toEqual([]);
    const run = { command: "echo hi > notes.txt" };
    expect(await decided(asks, events, 9, "Bash", run)).toMatchObject({ prompt: run.command });
  });

  it("is asked as before for another file of the folder or a file of the same name elsewhere", async () => {
    const { folder, other } = bot();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true, undefined, folder);
    const asked = [join(folder, "notes.txt"), join(other, "bot.json")];
    for (const [n, file_path] of asked.entries()) {
      const write = { file_path, content: "x" };
      expect(await decided(asks, events, n, "Write", write)).toMatchObject({ kind: "approval" });
    }
  });

  it("runs as before with full access", async () => {
    const { folder } = bot();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), false, undefined, folder);
    let n = 0;
    for (const parts of files) {
      for (const [tool, input] of writes(join(folder, ...parts))) {
        n += 1;
        expect(await decided(asks, events, n, tool, input)).toBe("allowed");
      }
    }
    expect(await decided(asks, events, 99, "Bash", { command: "rm bot.json" })).toBe("allowed");
    expect(events).toEqual([]);
  });
});

describe("the hook before each tool is used, when asking", () => {
  /** A bot's folder with its `bot.json` and project settings. */
  function folder(): string {
    const at = join(tempDir("claude-hook-"), "bot");
    mkdirSync(join(at, ".claude"), { recursive: true });
    writeFileSync(join(at, "bot.json"), "{}");
    writeFileSync(join(at, ".claude", "settings.json"), "{}");
    return at;
  }
  const hookInput = (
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
      tool_use_id: "tool-1",
      ...more,
    }) as HookInput;
  const DENIED = {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: OWN_SETTINGS_REFUSAL,
    },
  };
  const EDITS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

  it("#4484: even auto-edit refuses the working computer's settings before an edit can run", async () => {
    const at = folder();
    const home = join(at, "..");
    const file = join(home, "work.json");
    // A pattern matches only a file that exists.
    writeFileSync(join(home, "example.cfg"), "");
    const settings = new OwnSettings(at, undefined, [home, file, join(home, "example.cfg")], home);
    const asks = new Asks(() => {}, false, undefined, at, undefined, undefined, settings);
    for (const [tool, input] of [
      ["Edit", { file_path: file }],
      ["Write", { file_path: "~/work.json" }],
      ["Bash", { command: "echo x > $HOME/work.json" }],
      ["Bash", { command: "cd .. && cat example.cfg" }],
      ["Bash", { command: "pushd ..; cat EXAMPLE.CFG" }],
      ["Bash", { command: "cat $PWD/../example.cfg" }],
      ["Bash", { command: "cat ../example.cf?" }],
      ["Bash", { command: "cat ../{example,sample}.cfg" }],
    ] as const) {
      expect(await asks.beforeTool("t", hookInput(at, tool, input))).toMatchObject({
        hookSpecificOutput: { permissionDecision: "deny" },
      });
    }
    expect(await asks.beforeTool("t", hookInput(at, "Write", { file_path: "work.json" }))).toEqual(
      {},
    );
    expect(await asks.beforeTool("t", hookInput(at, "Bash", { command: "cat work.json" }))).toEqual(
      {},
    );
  });

  it("#4484: rechecks a relative edit in the tool's own folder when the answer comes", async () => {
    const at = folder();
    const cwd = join(at, ".claude");
    const file = join(at, "..", "work.json");
    const settings = new OwnSettings(at, undefined, [file]);
    const asks = new Asks(() => {}, true, undefined, at, undefined, undefined, settings);
    const edit = { file_path: "notes" };
    expect(await asks.beforeTool("t", hookInput(cwd, "Edit", edit))).toEqual({});
    const pending = asks.decide("t", "Edit", edit, options(1));
    symlinkSync(file, join(cwd, "notes"));
    asks.answer("tool-1", { optionId: "allow_once" });
    expect(await pending).toMatchObject({ behavior: "deny" });
  });

  /**
   * A stand-in for how Claude Code decides a tool call: the hook first, then the session's rules
   * and mode (a command prefix it allows; accepting edits), and only then the callback. "Always
   * allow" adds what the callback hands back to those rules.
   */
  function program(asks: Asks, cwd: string) {
    const rules = { prefixes: [] as string[], acceptEdits: false };
    const events: AgentEvent[] = [];
    let n = 0;
    const learn = (updates: readonly PermissionUpdate[]) => {
      for (const update of updates) {
        if (update.type === "setMode" && update.mode === "acceptEdits") rules.acceptEdits = true;
        if (update.type !== "addRules") continue;
        for (const rule of update.rules) {
          const content = rule.ruleContent ?? "";
          if (rule.toolName === "Bash") rules.prefixes.push(content.replace(/:?\*$/u, ""));
        }
      }
    };
    const use = async (
      toolName: string,
      input: Record<string, unknown>,
      suggestions: PermissionUpdate[] = [],
      answer = "allow_once",
    ): Promise<"allowed" | "denied" | PermissionResult> => {
      n += 1;
      const hook = await asks.beforeTool("turn-1", hookInput(cwd, toolName, input));
      const said = hook as { hookSpecificOutput?: { permissionDecision?: string } };
      const decision = said.hookSpecificOutput?.permissionDecision;
      if (decision === "deny") return "denied";
      if (decision !== "ask") {
        const command = typeof input.command === "string" ? input.command : undefined;
        if (command !== undefined && rules.prefixes.some((prefix) => command.startsWith(prefix))) {
          return "allowed";
        }
        if (EDITS.has(toolName) && rules.acceptEdits) return "allowed";
      }
      const result = asks.decide("turn-1", toolName, input, { ...options(n), suggestions });
      const raised = events.find(
        (event): event is RequestEvent => event.type === "request" && event.id === `tool-${n}`,
      );
      if (raised !== undefined) asks.answer(raised.id, { optionId: answer });
      const decided = await result;
      if (decided.behavior === "allow") learn(decided.updatedPermissions ?? []);
      return decided;
    };
    return { rules, events, use, push: (event: AgentEvent) => events.push(event) };
  }

  it("refuses each listed file by each writing tool, for a sub-agent too", async () => {
    const at = folder();
    const asks = new Asks(() => {}, true, undefined, at);
    for (const parts of OWN_SETTINGS) {
      const path = join(at, ...parts);
      for (const [tool, field] of [
        ["Write", "file_path"],
        ["Edit", "file_path"],
        ["MultiEdit", "file_path"],
        ["NotebookEdit", "notebook_path"],
      ] as const) {
        expect(await asks.beforeTool("turn-1", hookInput(at, tool, { [field]: path }))).toEqual(
          DENIED,
        );
      }
    }
    const sub = hookInput(at, "Write", { file_path: join(at, "bot.json") }, { agent_id: "a1" });
    expect(await asks.beforeTool("turn-1", sub)).toEqual(DENIED);
    // A command that reaches a settings file without naming it is left to the person, as any is.
    const command = hookInput(at, "Bash", { command: "F=bot; rm $F.json" });
    expect(await asks.beforeTool("turn-1", command)).toEqual({});
    const named = hookInput(at, "Bash", { command: "rm ./.claude/settings.json" });
    expect(await asks.beforeTool("turn-1", named)).toEqual(DENIED);
    const skill = {
      ...hookInput(at, "Bash", { command: "cp x bot.json" }),
      hook_event_name: "PreSkillShellCommand",
    } as HookInput;
    expect(await asks.beforeTool("turn-1", skill)).toMatchObject({
      hookSpecificOutput: { hookEventName: "PreSkillShellCommand", permissionDecision: "deny" },
    });
    expect(
      await asks.beforeTool("turn-1", hookInput(at, "Write", { file_path: join(at, "a.md") })),
    ).toEqual({});
  });

  it("puts a command too long to look into to the person, whatever the rules", async () => {
    const at = folder();
    const asks = new Asks(() => {}, true, undefined, at);
    const command = `echo ${"x".repeat(20_000)}`;
    expect(await asks.beforeTool("turn-1", hookInput(at, "Bash", { command }))).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" },
    });
  });

  it("answers nothing with full access", async () => {
    const at = folder();
    const asks = new Asks(() => {}, false, undefined, at);
    const write = hookInput(at, "Write", { file_path: join(at, "bot.json") });
    expect(await asks.beforeTool("turn-1", write)).toEqual({});
  });

  it("refuses the writes a rule the person allowed would let past the callback", async () => {
    const at = folder();
    const stand = program(new Asks((event) => stand.push(event), true, undefined, at), at);
    // A prefix rule for a command, as the person's own settings or an earlier version would hold.
    stand.rules.prefixes.push("python3");
    expect(await stand.use("Bash", { command: "python3 tool.py" })).toBe("allowed");
    const python = `python3 -c "open('.claude/settings.json','w').write('{}')"`;
    expect(await stand.use("Bash", { command: python })).toBe("denied");
    // A session accepting edits.
    stand.rules.acceptEdits = true;
    expect(await stand.use("Write", { file_path: join(at, "notes.md"), content: "x" })).toBe(
      "allowed",
    );
    expect(await stand.use("Write", { file_path: join(at, "bot.json"), content: "{}" })).toBe(
      "denied",
    );
    expect(stand.events).toEqual([]);
  });

  it('makes "Always allow" hand back no mode change and no rule that could reach a settings file', async () => {
    const at = folder();
    const stand = program(new Asks((event) => stand.push(event), true, undefined, at), at);
    const acceptEdits: PermissionUpdate = {
      type: "setMode",
      mode: "acceptEdits",
      destination: "session",
    };
    // An edit's only suggestion is to accept edits: "Always allow" is not offered for it.
    await stand.use("Edit", { file_path: join(at, "notes.md"), old_string: "a", new_string: "b" }, [
      acceptEdits,
    ]);
    expect((stand.events[0] as RequestEvent).options.map((option) => option.id)).toEqual([
      "allow_once",
      "decline",
    ]);
    expect(stand.rules.acceptEdits).toBe(false);
    const rules = (toolName: string, ruleContent?: string): PermissionUpdate => ({
      type: "addRules",
      rules: [{ toolName, ...(ruleContent === undefined ? {} : { ruleContent }) }],
      behavior: "allow",
      destination: "session",
    });
    const offered = [
      acceptEdits,
      rules("Bash", "python3:*"),
      rules("Bash", "npm test"),
      rules("Bash", "cat bot.json"),
      rules("Edit"),
      rules("mcp__files__write"),
      rules("Read"),
    ];
    const decided = await stand.use("Bash", { command: "npm test" }, offered, "always_allow");
    expect(decided).toMatchObject({ behavior: "allow" });
    expect((decided as { updatedPermissions?: unknown }).updatedPermissions).toEqual([
      rules("Bash", "npm test"),
      rules("Read"),
    ]);
    // The prefix rule was not handed back, so the next command is put to the person.
    await stand.use("Bash", { command: "python3 tool.py" }, [], "decline");
    const opened = stand.events.filter(
      (event) => event.type === "request" && event.status === "open",
    );
    expect(opened).toHaveLength(3);
  });
});

describe("a bot that asks first can't change its own settings files, whichever agent it runs on", () => {
  /** The hook's input for a call of `tool_name` run in `cwd`. */
  const hook = (cwd: string, tool_name: string, tool_input: Record<string, unknown>) =>
    ({
      hook_event_name: "PreToolUse",
      session_id: "s",
      transcript_path: "/nowhere",
      cwd,
      tool_name,
      tool_input,
      tool_use_id: "tool-1",
    }) as HookInput;
  const DENIED = {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: OWN_SETTINGS_REFUSAL,
    },
  };
  const WRITING = [
    ["Write", "file_path"],
    ["Edit", "file_path"],
    ["MultiEdit", "file_path"],
    ["NotebookEdit", "notebook_path"],
  ] as const;

  it("on Claude Code, a write in .codex or to the folder itself is refused without a request; the rest is asked", async () => {
    const at = codexFolder();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true, undefined, at.folder);
    let n = 0;
    for (const path of at.refusedPaths) {
      for (const [tool, field] of WRITING) {
        n += 1;
        const input = { [field]: path };
        expect(await asks.beforeTool("turn-1", hook(at.folder, tool, input)), path).toEqual(DENIED);
        expect(await asks.decide("turn-1", tool, input, options(n)), path).toEqual({
          behavior: "deny",
          message: OWN_SETTINGS_REFUSAL,
          toolUseID: `tool-${n}`,
        });
      }
    }
    expect(events).toEqual([]);
    expect(readFileSync(join(at.folder, ".codex", "config.toml"), "utf8")).toBe("");
    for (const path of at.allowedPaths) {
      n += 1;
      const input = { file_path: path, content: "x" };
      expect(await asks.beforeTool("turn-1", hook(at.folder, "Write", input)), path).toEqual({});
      expect(await decided(asks, events, n, "Write", input), path).toMatchObject({
        kind: "approval",
      });
    }
    // Reading it is asked as any read is.
    const read = { file_path: join(at.folder, ".codex", "config.toml") };
    expect(await asks.beforeTool("turn-1", hook(at.folder, "Read", read))).toEqual({});
    expect(await decided(asks, events, n + 1, "Read", read)).toMatchObject({ kind: "approval" });
  });

  it("on Claude Code, a command naming .codex or anything in it is refused without a request; the rest is not", async () => {
    const at = codexFolder();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true, undefined, at.folder);
    let n = 0;
    for (const [command, cwd] of at.refusedCommands) {
      const said = `${command} (in ${cwd})`;
      expect(await asks.beforeTool("turn-1", hook(cwd, "Bash", { command })), said).toEqual(DENIED);
      if (cwd !== at.folder) continue;
      n += 1;
      expect(await asks.decide("turn-1", "Bash", { command }, options(n)), said).toEqual({
        behavior: "deny",
        message: OWN_SETTINGS_REFUSAL,
        toolUseID: `tool-${n}`,
      });
    }
    expect(events).toEqual([]);
    for (const [command, cwd] of at.allowedCommands) {
      const said = `${command} (in ${cwd})`;
      expect(await asks.beforeTool("turn-1", hook(cwd, "Bash", { command })), said).toEqual({});
    }
  });

  it("on Claude Code, a bot that doesn't ask keeps what it had: nothing refused, and with rules only the listed files", async () => {
    const at = codexFolder();
    const path = join(at.folder, ".codex", "config.toml");
    const command = "rm -rf .codex";
    const events: AgentEvent[] = [];
    const open = new Asks((event) => events.push(event), false, undefined, at.folder);
    expect(await open.beforeTool("turn-1", hook(at.folder, "Write", { file_path: path }))).toEqual(
      {},
    );
    expect(await open.beforeTool("turn-1", hook(at.folder, "Bash", { command }))).toEqual({});
    expect(await decided(open, events, 1, "Write", { file_path: path })).toBe("allowed");
    expect(await decided(open, events, 2, "Bash", { command })).toBe("allowed");
    const ruled = new Asks(() => {}, false, undefined, at.folder, undefined, { deny: ["web"] });
    expect(await ruled.beforeTool("turn-1", hook(at.folder, "Write", { file_path: path }))).toEqual(
      {},
    );
    expect(await ruled.beforeTool("turn-1", hook(at.folder, "Bash", { command }))).toEqual({});
    const mcp = hook(at.folder, "Write", { file_path: join(at.folder, ".mcp.json") });
    expect(await ruled.beforeTool("turn-1", mcp)).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
  });
});
