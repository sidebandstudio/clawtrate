import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join, parse } from "node:path";
import type {
  CanUseTool,
  HookInput,
  PermissionResult,
  PermissionUpdate,
} from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, vi } from "vitest";
import { nothingAbove } from "../../../../test/own-folders.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import type { AgentEvent, RequestEvent } from "../../src/index.ts";
import {
  APPROVAL_PATH_MAX_CHARS,
  Asks,
  KEPT_TOOLS,
  NOT_KEPT_TOOL,
  NOT_OWN_SKILL,
  OUTSIDE_FOLDER,
  ownSkills,
  QUIET_TOOLS,
  SKILL_COMMAND_ASKS,
} from "../../src/claude/asks.ts";
import { queryOptions } from "../../src/claude/launch.ts";
import { OWN_SETTINGS, OWN_SETTINGS_REFUSAL, OwnSettings } from "../../src/settings-files.ts";
import { OpenWork } from "../../src/settle.ts";
import { HERE_REACH, type Reach } from "../../src/there.ts";
import { codexFolder } from "../codex-folder.ts";
import { GONE, KEPT, otherFolder } from "../other-folder.ts";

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
  more: {
    readonly title?: string;
    readonly displayName?: string;
    readonly decisionReason?: string;
  } = {},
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
  more: Parameters<typeof options>[1] = {},
): Promise<"allowed" | RequestEvent> {
  const result = asks.decide("turn-1", toolName, input, options(n, more));
  const shown = () =>
    events.find(
      (event): event is RequestEvent => event.type === "request" && event.id === `tool-${n}`,
    );
  let over = false;
  void result.finally(() => (over = true));
  // A card that names the place it reads is up once that was looked at.
  while (shown() === undefined && !over) await new Promise((next) => setImmediate(next));
  const raised = shown();
  if (raised !== undefined) {
    asks.answer(raised.id, { optionId: "decline" });
    expect(await result).toMatchObject({ behavior: "deny" });
    return raised;
  }
  expect(await result).toMatchObject({ behavior: "allow", updatedInput: input });
  return "allowed";
}

it("#7415: declining one question keeps the other answer in Claude Code's reply", async () => {
  const questions = [
    { question: "Which day?", options: [{ label: "Monday" }, { label: "Tuesday" }] },
    { question: "Where?", options: [{ label: "Home" }, { label: "Office" }] },
  ];
  const skip = { optionId: "decline" };
  for (const which of ["first", "last", "both", "cancel"]) {
    const asks = new Asks(() => {}, true);
    const controller = new AbortController();
    const result = asks.decide(
      "turn-1",
      "AskUserQuestion",
      { questions },
      { ...options(1), signal: controller.signal },
    );
    asks.answer("tool-1/1", which === "first" || which === "both" ? skip : { optionId: "2" });
    if (which === "cancel") controller.abort();
    else asks.answer("tool-1/2", which === "first" ? { text: "Park" } : skip);
    if (which === "both" || which === "cancel") {
      expect(await result).toMatchObject({ behavior: "deny" });
    } else {
      const answers =
        which === "first"
          ? { "Which day?": "User skipped this question.", "Where?": "Park" }
          : { "Which day?": "Tuesday", "Where?": "User skipped this question." };
      expect(await result).toMatchObject({
        behavior: "allow",
        updatedInput: { questions, answers },
      });
    }
  }
});

it("#6256: a question that takes several answers says so, and Claude Code gets them as one text", async () => {
  const questions = ["Which beds?", "Which tool?"].map((question, at) => ({
    ...{ question, multiSelect: at === 0 },
    options: [{ label: "North" }, { label: "South" }, { label: "East" }],
  }));
  const events: AgentEvent[] = [];
  const asks = new Asks((event) => events.push(event), true);
  const result = asks.decide("turn-1", "AskUserQuestion", { questions }, options(1));
  const raised = events.filter((event) => event.type === "request");
  expect(raised.map(({ prompt, several }) => [prompt, several])).toEqual([
    ["Which beds?", true],
    ["Which tool?", undefined],
  ]);
  asks.answer(raised[0]!.id, { text: "North, East" });
  asks.answer(raised[1]!.id, { optionId: "2" });
  expect(await result).toMatchObject({
    behavior: "allow",
    updatedInput: { questions, answers: { "Which beds?": "North, East", "Which tool?": "South" } },
  });
});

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
    const title = "Stop the preview";
    const input = { task_id: "b1" };
    expect(await decided(asks, events, 1, "TaskStop", input, { title })).toMatchObject({
      prompt: title,
    });
  });

  it("#4187: names the whole address or search a tool goes online for, never the title alone", async () => {
    const { events, asks } = asking();
    const url = `https://example.com/menu?${"day=monday&".repeat(400)}end`;
    const page = { url, prompt: "Summarise" };
    expect(
      await decided(asks, events, 1, "WebFetch", page, { title: "Claude wants to fetch content" }),
    ).toMatchObject({ prompt: `WebFetch: ${url}` });
    const search = { query: "lunch near the harbour" };
    expect(await decided(asks, events, 2, "WebSearch", search)).toMatchObject({
      prompt: "WebSearch: lunch near the harbour",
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
      action: { kind: "tool", tool: "Read", readScope: "once" },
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
      action: {
        kind: "command",
        command,
        reason: "Show what changed",
        botReason: true,
        exact: true,
      },
    });
  });

  it("#6585: says the bot's folder only for a command that starts in it", async () => {
    const said = async (command: string, cwd: string | undefined, description?: string) => {
      const events: AgentEvent[] = [];
      const asks = new Asks((event) => events.push(event), true, undefined, "/work");
      const input = { command, ...(description && { description }) };
      const hook = { hook_event_name: "PreToolUse", session_id: "s", transcript_path: "/nowhere" };
      const call = { ...hook, tool_name: "Bash", tool_input: input, tool_use_id: "tool-1", cwd };
      if (cwd !== undefined) await asks.beforeTool("turn-1", call as HookInput);
      return ((await decided(asks, events, 1, "Bash", input)) as RequestEvent).action?.folder;
    };
    expect(await said("cat /work/notes.md", "/work")).toBe("/work");
    expect(await said("cat notes.md", "/work", "Read the notes")).toBe(".");
    expect(await said("cat notes.md", "/work")).toBeUndefined();
    expect(await said("cat /work/notes.md", "/elsewhere", "Read the notes")).toBeUndefined();
    expect(await said("cat /work/notes.md", undefined, "Read the notes")).toBeUndefined();
  });

  it("#6050: has the description in one line, so none of it looks like Clawtrate's own", async () => {
    const own = "If you allow this, it lasts until the end of this run.";
    for (const end of ["\n", "\r", "\u0085", "\u2028"]) {
      const description = ["Tidy up", own, "Thanks"].join(end);
      expect(await ask("Bash", { command: "ls", description })).toMatchObject({
        action: { reason: `Tidy up ${own} Thanks` },
      });
    }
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

  /** A session that asks every time, or with `every` off an ordinary one, beside the engine's tools. */
  function askingEveryTime(at: string, every = true) {
    const engine = { name: "clawtrate" };
    const asks = new Asks(
      (event) => stand.push(event),
      true,
      undefined,
      at,
      engine,
      undefined,
      undefined,
      every,
    );
    const stand = program(asks, at);
    return { asks, stand };
  }

  it("#3617: a session that asks every time puts every call to the person but those that only read, keep notes or are the engine's own, and an ordinary one leaves them to the callback", async () => {
    const at = folder();
    const { asks } = askingEveryTime(at);
    const asked = [
      hookInput(at, "Bash", { command: "git status" }),
      hookInput(at, "PowerShell", { command: "git status" }),
      hookInput(at, "Monitor", { command: "tail -f log" }),
      hookInput(at, "Monitor", { ws: { url: "wss://example.com" } }),
      hookInput(at, "Write", { file_path: join(at, "notes.md"), content: "x" }),
      hookInput(at, "Edit", { file_path: join(at, "notes.md"), old_string: "a", new_string: "b" }),
      hookInput(at, "NotebookEdit", { notebook_path: join(at, "n.ipynb"), new_source: "x" }),
      hookInput(at, "mcp__mail__send", { to: "kit@example.com" }),
      hookInput(at, "Bash", { command: "git status" }, { agent_id: "a1" }),
      hookInput(at, "Artifact", { file_path: join(at, "page.html") }),
      hookInput(at, "EnterWorktree", { name: "plan" }),
      hookInput(at, "Agent", { prompt: "Plan", name: "planner" }),
      // Its own file can give it a folder and a branch of its own, one named as a built-in's too.
      hookInput(at, "Agent", { prompt: "Plan", subagent_type: "Explore" }),
      hookInput(at, "MadeUpTool", {}),
    ];
    const left = [
      hookInput(at, "Read", { file_path: join(at, "notes.md") }),
      ...["Glob", "Grep", "LSP", "WebFetch", "WebSearch", "ToolSearch", "Skill"].map((tool) =>
        hookInput(at, tool, {}),
      ),
      ...["TodoWrite", "TaskCreate", "TaskGet", "TaskList", "TaskUpdate"].map((tool) =>
        hookInput(at, tool, {}),
      ),
      ...["TaskOutput", "BashOutput"].map((tool) => hookInput(at, tool, { task_id: "b1" })),
      hookInput(at, "ReportFindings", { findings: [] }),
      hookInput(at, "AskUserQuestion", { questions: [] }),
      hookInput(at, "mcp__clawtrate__start_task", { message: "Plan" }),
    ];
    const answers = (inputs: HookInput[], by = asks) =>
      Promise.all(inputs.map((input) => by.beforeTool("turn-1", input)));
    const ask = {
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" },
    };
    expect(await answers(asked)).toEqual(asked.map(() => ask));
    expect(await answers(left)).toEqual(left.map(() => ({})));
    const ordinary = askingEveryTime(at, false).asks;
    expect(await answers([...asked, ...left], ordinary)).toEqual(
      [...asked, ...left].map(() => ({})),
    );
  });

  it("#3617: a session that asks every time refuses the program's own scheduler, RemoteTrigger's runs in the cloud and messages to another session, and an ordinary one doesn't", async () => {
    const at = folder();
    const later = "You can't schedule anything with this tool here.";
    for (const [tool, words] of [
      ["CronCreate", later],
      ["ScheduleWakeup", later],
      ["RemoteTrigger", later],
      ["McpEvents", later],
      ["SendMessage", "You can't send a message with this tool here."],
    ] as const) {
      const input = hookInput(at, tool, { prompt: "Plan", server: "mail" });
      const said = (every: boolean) => askingEveryTime(at, every).asks.beforeTool("turn-1", input);
      expect(await said(true), tool).toEqual({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: expect.stringContaining(words),
        },
      });
      expect(await said(false), tool).toEqual(
        tool === "McpEvents"
          ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" } }
          : {},
      );
    }
  });

  it("#3617: a session that asks every time gives the person's no on a command to the program", async () => {
    const at = folder();
    const { stand } = askingEveryTime(at);
    stand.rules.prefixes.push("git ");
    expect(await stand.use("Bash", { command: "git status" }, [], "decline")).toMatchObject({
      behavior: "deny",
    });
    expect(stand.events).toMatchObject([
      { type: "request", kind: "approval", prompt: "git status", status: "open" },
      { status: "answered" },
    ]);
  });

  it("#3617: a session that asks every time refuses a settings file as any that asks does, and runs no command as a skill loads", async () => {
    const at = folder();
    const { asks } = askingEveryTime(at);
    const own = hookInput(at, "Write", { file_path: join(at, "bot.json") });
    expect(await asks.beforeTool("turn-1", own)).toEqual(DENIED);
    const skill = {
      ...hookInput(at, "Bash", { command: "git status" }),
      hook_event_name: "PreSkillShellCommand",
    } as HookInput;
    expect(await asks.beforeTool("turn-1", skill)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreSkillShellCommand",
        permissionDecision: "deny",
        permissionDecisionReason: SKILL_COMMAND_ASKS,
      },
    });
    const ordinary = askingEveryTime(at, false).asks;
    expect(await ordinary.beforeTool("turn-1", skill)).toEqual({});
  });

  /** A session that asks every time and is kept to the bot's folder, with a task's files. */
  function keptToFolder(at: string, files?: string) {
    const engine = { name: "clawtrate" };
    const asks = new Asks(
      (event) => stand.push(event),
      true,
      files,
      at,
      engine,
      undefined,
      undefined,
      true,
      true,
    );
    const stand = program(asks, at);
    return { asks, stand };
  }
  const refusedWith = (permissionDecisionReason: string) => ({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason,
    },
  });
  const ASKED = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" } };

  it("#4187: a session kept to the bot's folder puts every web address and search to the person, with no answer for good", async () => {
    const at = folder();
    const { asks, stand } = keptToFolder(at);
    const web = [
      ["WebFetch", { url: "https://example.com/menu", prompt: "What is on it?" }],
      ["WebSearch", { query: "lunch menu" }],
    ] as const;
    for (const [n, [tool, input]] of web.entries()) {
      expect(await asks.beforeTool("turn-1", hookInput(at, tool, input)), tool).toEqual(ASKED);
      const suggestions: PermissionUpdate[] = [
        {
          type: "addRules",
          rules: [{ toolName: tool }],
          behavior: "allow",
          destination: "session",
        },
      ];
      const asked = asks.decide("turn-1", tool, input, { ...options(n), suggestions });
      const card = stand.events.at(-1) as RequestEvent;
      expect(card.options.map(({ id }) => id)).toEqual(["allow_once", "decline"]);
      expect(card.prompt).toBe(`${tool}: ${"url" in input ? input.url : input.query}`);
      asks.answer(card.id, { optionId: "decline" });
      expect(await asked).toMatchObject({ behavior: "deny" });
    }
  });

  it("#4187: a session kept to the bot's folder marks no action as one the app may allow for good, and an ordinary one does", async () => {
    const at = folder();
    const calls = [
      ["Bash", { command: "git status" }, { kind: "command", command: "git status" }],
      [
        "Write",
        { file_path: join(at, "notes.md"), content: "x" },
        { kind: "file_change", paths: [join(at, "notes.md")] },
      ],
      ["WebFetch", { url: "https://example.com" }, { kind: "tool", tool: "WebFetch" }],
      ["WebSearch", { query: "lunch" }, { kind: "tool", tool: "WebSearch" }],
      ["Agent", { prompt: "Plan", isolation: "worktree" }, { kind: "tool", tool: "Agent" }],
    ] as const;
    const kept = keptToFolder(at);
    const ordinary = askingEveryTime(at);
    for (const [n, [tool, input, action]] of calls.entries()) {
      for (const { asks, stand } of [kept, ordinary]) {
        const asked = asks.decide("turn-1", tool, input, options(n));
        const card = stand.events.at(-1) as RequestEvent;
        expect(card.action, tool).toEqual({
          ...action,
          // A helper in a working copy of its own has a card each time.
          ...(asks === ordinary.asks && tool !== "Agent" && { exact: true }),
        });
        asks.answer(card.id, { optionId: "decline" });
        await asked;
      }
    }
  });

  it("#4187: a session kept to the bot's folder puts a command to the person, one that only reads a file elsewhere too, with the path on its card", async () => {
    const at = folder();
    const h = home();
    const { asks, stand } = keptToFolder(at, h.own);
    stand.rules.prefixes.push("cat ");
    const input = { command: `cat ${h.engine}` };
    expect(await asks.beforeTool("turn-1", hookInput(at, "Bash", input))).toEqual(ASKED);
    expect(await stand.use("Bash", input, [], "decline")).toMatchObject({ behavior: "deny" });
    expect(stand.events[0]).toMatchObject({ kind: "approval", prompt: input.command });
  });

  it("#4187: a session kept to the bot's folder reads no other file, by a link, a pattern or a path that goes up either", async () => {
    const at = folder();
    const h = home();
    const { asks } = keptToFolder(at, h.own);
    mkdirSync(join(at, "notes"));
    writeFileSync(join(at, "notes", "a.md"), "a");
    symlinkSync(join(at, "notes"), join(at, "same"));
    symlinkSync(h.engine, join(at, "out.txt"));
    // A folder two below the engine's home: ".." after it leads there, and before it to the bot's.
    symlinkSync(h.own, join(at, "out"));
    const inside: [string, Record<string, unknown>][] = [
      ["Read", { file_path: join(at, "notes", "a.md") }],
      ["Read", { file_path: "notes/a.md" }],
      ["Read", { file_path: "notes/../notes/a.md" }],
      ["Read", { file_path: "same/a.md" }],
      ["Read", { file_path: join(at, "not-made.md") }],
      ["Read", { file_path: h.sent }],
      ["Grep", { pattern: "first", path: h.sent }],
      ["Glob", { pattern: "**/*.md" }],
      ["Glob", { pattern: "*.md", path: join(at, "notes") }],
      ["Glob", { pattern: join(at, "notes", "*.md") }],
      ["Grep", { pattern: "a../b" }],
      ["Grep", { pattern: "a", path: at }],
    ];
    const outside: [string, Record<string, unknown>][] = [
      ["Read", { file_path: h.engine }],
      ["Read", { file_path: ` ${h.engine}` }],
      ["Read", { file_path: "../bot.json" }],
      ["Read", { file_path: join(at, "..", "bot-2", "notes.md") }],
      ["Read", { file_path: "~/notes.txt" }],
      ["Read", { file_path: "out.txt" }],
      ["Read", { file_path: join(at, "out.txt") }],
      ["Read", { file_path: "out/file-1/notes.txt" }],
      ["Read", { file_path: "out/../../engine.db" }],
      ["Read", { file_path: "out/../notes" }],
      ["Read", { file_path: h.linkedFile }],
      ["Read", { file_path: h.hardLinked }],
      ["Read", { file_path: h.other }],
      ["Read", {}],
      ["Read", { file_path: 7 }],
      ["Glob", { pattern: "*", path: join(at, "..") }],
      ["Glob", { pattern: "../../../*", path: h.sent }],
      ["Glob", { pattern: join(h.engine, "..", "*"), path: h.sent }],
      ["Glob", { pattern: "../*" }],
      ["Glob", { pattern: "{..,notes}/*" }],
      ["Glob", { pattern: join(h.engine, "..", "*") }],
      ["Glob", { pattern: "~/*" }],
      ["Glob", { pattern: "out/*" }],
      ["Grep", { pattern: "a", path: join(h.engine, "..") }],
      ["Grep", { pattern: "a", path: "out" }],
      ["Grep", { pattern: "a", path: h.own }],
    ];
    for (const [tool, input] of inside) {
      const said = await asks.beforeTool("turn-1", hookInput(at, tool, input));
      expect(said, `${tool} ${JSON.stringify(input)}`).toEqual({});
    }
    for (const [n, [tool, input]] of outside.entries()) {
      const what = `${tool} ${JSON.stringify(input)}`;
      // The callback says the same, whatever the hook did.
      expect(await asks.decide("turn-1", tool, input, options(100 + n)), what).toMatchObject({
        behavior: "deny",
        message: OUTSIDE_FOLDER,
      });
      const said = await asks.beforeTool("turn-1", hookInput(at, tool, input));
      expect(said, what).toEqual(refusedWith(OUTSIDE_FOLDER));
    }
    const ordinary = askingEveryTime(at).asks;
    for (const [tool, input] of outside) {
      expect(await ordinary.beforeTool("turn-1", hookInput(at, tool, input))).toEqual({});
    }
  });

  it("#6016: a session kept to the bot's folder looks for no names beside or above it, and still for any in it", async () => {
    const at = folder();
    const { asks } = keptToFolder(at);
    const above = join(at, "..");
    const name = basename(at);
    mkdirSync(join(at, "notes"));
    symlinkSync(above, join(at, "out"));
    const beside = [
      ...[`${at}*`, `${at}?`, `${at}**/*.md`, `${at}[-_]2/*`, `${at}{,-2}/*.md`],
      ...[at, `${at}/`, `${at}//`, `{${at}/,notes}`],
      ...[`${above}/{${name},bot-2}/*`, `${above}/[a-z]*`, `${above}/${name}*/**`],
      ...[`{${at},${above}}/*`, `{notes,${above}/x}/*.md`, "{~,notes}/*"],
      ...["{,notes}/*", "{{,a},b}/*"],
      ...["{.,notes}./*", "{notes,{a,.}.}/*", "{out,notes}/*", `${at}/{notes,out}/*`],
      ...["[.][.]/*", ".[.]/*", "[.][.]/bot-2/*", `${at}/[.][.]/*`, "\\.\\./*", "[\\.]./*"],
      ...["[.-.][.-.]/*", `${at}/[o-o]ut/*`],
      ...["{[.],a}[.]/*", "{[}],.}./*", "{[}],/etc}/*", "{[]}],.}./*", "{\\},.}./*"],
      ...["\\/etc/*", `${at}/[o]ut/*`, `${at}/\\out/*`],
      ...["{a},.}./*", "{notes},b}/*", "\\./*", "{\\./*,notes}", "{notes,\\.}/*"],
    ];
    const inside = [
      ...["*", "**", "*.md", "**/*.md", "./**/*.md", "*.{md,txt}", "**/*.{ts,tsx,js,jsx}"],
      ...["{notes,plans}/**/*.md", "notes/{a,b}/{c,d}/*.md", "[a-z]*.md", "**/[Rr]eadme*"],
      ...["notes.md", "notes/", "notes*", "notes/2026-*/**", ".claude/**"],
      ...[`${name}*`, "**/{a,b{1,2}}.md"],
      ...["src/[!.]*", "[!.]*", "app/[id]/*", "[a,b]*.md", "{a,b}[0-9].[jt]s", "notes\\ 1/*"],
      ...[`${at}/*`, `${at}/**`, `${at}/notes*`, `${at}/notes/*.md`, `${at}/{notes,plans}/**`],
      ...[`${at}/notes.md`, `${at}/notes/`, `${at}/[a-z]*`],
    ];
    const says = (input: Record<string, unknown>) =>
      asks.beforeTool("turn-1", hookInput(at, "Glob", input));
    for (const path of [undefined, at, "notes", join(at, "notes")]) {
      const from = path === undefined ? {} : { path };
      for (const pattern of beside)
        // A link is one only from the folder it is in.
        if (path === undefined || path === at || !pattern.startsWith("{out"))
          expect(await says({ pattern, ...from }), `${pattern} ${path}`).toEqual(
            refusedWith(OUTSIDE_FOLDER),
          );
      for (const pattern of inside)
        expect(await says({ pattern, ...from }), `${pattern} ${path}`).toEqual({});
    }
  });

  it("#6016: a session kept to the bot's folder searches for many names at once, up to a limit", async () => {
    const at = folder();
    const { asks } = keptToFolder(at);
    const says = (pattern: string) => asks.beforeTool("turn-1", hookInput(at, "Glob", { pattern }));
    const endings = "ts,tsx,js,jsx,mjs,cjs,json,md,mdx,css,scss,html,yml,yaml,toml,sh,txt";
    const ten = "{a,b,c,d,e,f,g,h,i,j}";
    for (const pattern of [
      `{src,test,lib,app}/**/*.{${endings}}`,
      `${at}/{src,test,lib,app}/**/*.{${endings}}`,
      `${ten}${ten}${ten}/*`,
    ])
      expect(await says(pattern), pattern).toEqual({});
    for (const pattern of [
      `${ten}${ten}{${"a,".repeat(10)}a}/*`,
      `${"{a,b}".repeat(63)}/*`,
      `${"{".repeat(100_000)}/*`,
      `{${",a".repeat(100_000)}}/*`,
      `{${"a,".repeat(900)}a}${"/x".repeat(3000)}/*`,
    ])
      expect(await says(pattern), pattern.slice(0, 60)).toEqual(refusedWith(OUTSIDE_FOLDER));
  });

  it("#4187: a session kept to the bot's folder takes a relative path from where the program is, and refuses one from elsewhere", async () => {
    const at = folder();
    const { asks } = keptToFolder(at);
    mkdirSync(join(at, "notes"));
    writeFileSync(join(at, "a.md"), "a");
    const up = { file_path: "../a.md" };
    const read = (cwd: string, input: Record<string, unknown>, tool = "Read") =>
      asks.beforeTool("turn-1", hookInput(cwd, tool, input));
    expect(await read(join(at, "notes"), up)).toEqual({});
    // The callback isn't told the folder: it goes by what the hook of the same call was told.
    const asked = asks.decide("turn-1", "Read", up, options(1));
    await vi.waitFor(() => asks.answer("tool-1", { optionId: "allow_once" }), { interval: 1 });
    expect(await asked).toMatchObject({ behavior: "allow" });
    expect(await read(join(at, ".."), { file_path: "engine.db" })).toEqual(
      refusedWith(OUTSIDE_FOLDER),
    );
    expect(await read(join(at, ".."), { pattern: "*" }, "Glob")).toEqual(
      refusedWith(OUTSIDE_FOLDER),
    );
  });

  it("#4187: a session kept to the bot's folder loads a skill or command only from there, and none a link leads out to", async () => {
    nothingAbove();
    const at = folder();
    const elsewhere = tempDir("claude-skills-");
    const { asks } = keptToFolder(at);
    const skill = (root: string, ...parts: string[]) => {
      mkdirSync(join(root, ...parts), { recursive: true });
      writeFileSync(join(root, ...parts, "SKILL.md"), "Plan a trip.");
    };
    skill(at, "skills", "trips");
    skill(at, ".claude", "skills", "menus");
    symlinkSync("../../skills/trips", join(at, ".claude", "skills", "trips"));
    mkdirSync(join(at, ".claude", "commands"));
    writeFileSync(join(at, ".claude", "commands", "tidy.md"), "Tidy up.");
    skill(elsewhere, "theirs");
    symlinkSync(join(elsewhere, "theirs"), join(at, ".claude", "skills", "theirs"));
    mkdirSync(join(at, ".claude", "skills", "empty"));
    const use = async (named: unknown) =>
      asks.beforeTool("turn-1", hookInput(at, "Skill", { skill: named }));
    for (const named of ["trips", "menus", "tidy", "/tidy", " menus "]) {
      expect(await use(named), named).toEqual({});
    }
    for (const named of ["theirs", "empty", "loop", "mail:send", "../skills/menus", "..", "", 7]) {
      expect(await use(named), String(named)).toEqual(refusedWith(NOT_OWN_SKILL));
      expect(await asks.decide("turn-1", "Skill", { skill: named }, options(1))).toMatchObject({
        behavior: "deny",
        message: NOT_OWN_SKILL,
      });
    }
    expect(ownSkills(at).toSorted()).toEqual(["menus", "tidy", "trips"]);
  });

  it("#4187: a command of the bot's isn't its own while a folder above has a skill of that name, and a skill of the bot's is", async () => {
    nothingAbove();
    const root = tempDir("claude-above-");
    const at = join(root, "bots", "ada");
    const write = (path: string) => {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "Tidy up.");
    };
    for (const name of ["tidy", "menus"]) write(join(at, ".claude", "commands", `${name}.md`));
    write(join(at, ".claude", "skills", "trips", "SKILL.md"));
    for (const name of ["tidy", "trips"]) write(join(root, ".claude", "skills", name, "SKILL.md"));
    const { asks } = keptToFolder(at);
    const use = (skill: string) => asks.beforeTool("turn-1", hookInput(at, "Skill", { skill }));
    expect(await use("tidy")).toEqual(refusedWith(NOT_OWN_SKILL));
    expect(await use("menus")).toEqual({});
    expect(await use("trips")).toEqual({});
    expect(ownSkills(at).toSorted()).toEqual(["menus", "trips"]);
  });

  it("#4187: names the bot's own skills and commands as the program takes them, and none from a folder with none", () => {
    const at = folder();
    expect(ownSkills(at)).toEqual([]);
    for (const name of ["plan a trip", "menus", "a,b", "c(d)", ".hidden", "e *"]) {
      mkdirSync(join(at, ".claude", "skills", name), { recursive: true });
      writeFileSync(join(at, ".claude", "skills", name, "SKILL.md"), "Plan.");
    }
    expect(ownSkills(at).toSorted()).toEqual(["menus", "plan a trip"]);
  });

  const HELP = { description: "Look it up", prompt: "Find the menu of the harbour cafe." };
  /** What the program says of a call of a helper, and of one a helper started. */
  const HELPERS = [
    { agent_id: "a3f0c1d2e4b5a6978", agent_type: "general-purpose", permission_mode: "default" },
    { agent_id: "a9b8c7d6e5f4a3b21", agent_type: "web-fetch", permission_mode: "default" },
  ];

  it("#4187: in a session kept to the bot's folder one of the program's own helpers starts with no card, for a helper too", async () => {
    nothingAbove();
    const at = folder();
    const { asks } = keptToFolder(at);
    const every = askingEveryTime(at).asks;
    const starts = [
      HELP,
      ...["general-purpose", "Explore", "Plan", "web-fetch", "claude"].map((subagent_type) => ({
        ...HELP,
        subagent_type,
      })),
      { ...HELP, model: "haiku", effort: "low", run_in_background: true },
      { ...HELP, run_in_background: false },
    ];
    for (const tool of ["Agent", "Task"])
      for (const input of starts)
        for (const by of [{}, ...HELPERS]) {
          const call = hookInput(at, tool, input, by);
          expect(await asks.beforeTool("turn-1", call), JSON.stringify(input)).toEqual({});
          // One that only asks every time asks for each, as ever.
          expect(await every.beforeTool("turn-1", call)).toEqual(ASKED);
        }
  });

  it("#4187: a helper that isn't the program's own, or is given anything more, asks before it starts", async () => {
    const at = folder();
    const { asks } = keptToFolder(at);
    const starts = [
      { ...HELP, isolation: "worktree" },
      { ...HELP, name: "planner" },
      { ...HELP, mode: "bypassPermissions" },
      { ...HELP, cwd: "/" },
      { ...HELP, something_new: true },
      ...["reviewer", "mail:send", "explore", "fork", "", 7, null].map((subagent_type) => ({
        ...HELP,
        subagent_type,
      })),
    ];
    for (const tool of ["Agent", "Task"])
      for (const input of starts)
        for (const by of [{}, ...HELPERS])
          expect(
            await asks.beforeTool("turn-1", hookInput(at, tool, input, by)),
            JSON.stringify(input),
          ).toEqual(ASKED);
  });

  it("#4187: a helper asks before it starts while the bot's folder or one above has a folder of agents or is a git repository, or that can't be told", async () => {
    nothingAbove();
    const places: [string, (root: string, at: string) => void][] = [
      ["its own", (_, at) => mkdirSync(join(at, ".claude", "agents"), { recursive: true })],
      ["one above", (root) => mkdirSync(join(root, ".claude", "agents"), { recursive: true })],
      ["a git repository", (_, at) => mkdirSync(join(at, ".git"))],
      ["a git worktree above", (root) => writeFileSync(join(root, ".git"), "gitdir: elsewhere")],
      [
        "a link that leads nowhere",
        (root) => {
          mkdirSync(join(root, ".claude"));
          symlinkSync(join(root, "gone"), join(root, ".claude", "agents"));
        },
      ],
      // A link to itself: what is in it can't be looked for.
      ["one that can't be told", (root) => symlinkSync(".claude", join(root, ".claude"))],
    ];
    for (const [what, make] of places) {
      const root = tempDir("claude-agents-");
      const at = join(root, "bots", "ada");
      mkdirSync(at, { recursive: true });
      const { asks } = keptToFolder(at);
      const start = () => asks.beforeTool("turn-1", hookInput(at, "Agent", HELP));
      expect(await start(), what).toEqual({});
      make(root, at);
      expect(await start(), what).toEqual(ASKED);
    }
  });

  it("#4187: every call of a helper, and of one it started, asks as the bot's own does, with the same card", async () => {
    const at = folder();
    const { asks, stand } = keptToFolder(at);
    // What the person allowed elsewhere answers for none of them.
    stand.rules.prefixes.push("git ");
    stand.rules.acceptEdits = true;
    const calls: [string, Record<string, unknown>][] = [
      ["Write", { file_path: join(at, "notes.md"), content: "x" }],
      ["Edit", { file_path: join(at, "notes.md"), old_string: "a", new_string: "b" }],
      ["Bash", { command: "git status" }],
      ["Bash", { command: "git status", run_in_background: true }],
      ["WebFetch", { url: "https://example.com/menu", prompt: "What is on it?" }],
      ["WebSearch", { query: "lunch menu" }],
      ["Agent", { ...HELP, isolation: "worktree" }],
    ];
    let n = 200;
    for (const [tool, input] of calls) {
      const cards: Partial<RequestEvent>[] = [];
      for (const by of [{}, ...HELPERS]) {
        const call = hookInput(at, tool, input, by);
        expect(await asks.beforeTool("turn-1", call), tool).toEqual(ASKED);
        const agentID = "agent_id" in by ? { agentID: String(by.agent_id) } : {};
        const asked = asks.decide("turn-1", tool, input, { ...options(n++), ...agentID });
        const card = stand.events.at(-1) as RequestEvent;
        expect(card, tool).toMatchObject({ kind: "approval", status: "open", turnId: "turn-1" });
        const { id: _, itemId: __, ...shown } = card;
        cards.push(shown);
        asks.answer(card.id, { optionId: "decline" });
        expect(await asked).toMatchObject({ behavior: "deny" });
      }
      expect(cards[1], tool).toEqual(cards[0]);
      expect(cards[2], tool).toEqual(cards[0]);
    }
  });

  it("#4187: what a helper may not do is refused as the bot's own is: a read elsewhere, a skill that isn't the bot's, anything for later", async () => {
    const at = folder();
    const { asks } = keptToFolder(at);
    for (const [tool, input] of [
      ["Read", { file_path: "../bot.json" }],
      ["Grep", { pattern: "a", path: ".." }],
      ["Skill", { skill: "loop" }],
      ["CronCreate", { prompt: "Plan" }],
      ["SendMessage", { to: "a1", message: "Go on" }],
      ["Write", { file_path: join(at, "bot.json") }],
    ] as const) {
      const said = await asks.beforeTool("turn-1", hookInput(at, tool, input));
      expect(said, tool).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
      for (const by of HELPERS)
        expect(await asks.beforeTool("turn-1", hookInput(at, tool, input, by)), tool).toEqual(said);
    }
  });

  it("#4187: a session kept to the bot's folder refuses a tool that isn't on its list, one nobody named yet and one of another server, with no card, for the bot and a helper", async () => {
    const at = folder();
    const { asks, stand } = keptToFolder(at);
    const other = { mcp_server: { name: "mail", source: "user" } };
    const calls: [string, Record<string, unknown>, Record<string, unknown>?][] = [
      ["NotebookEdit", { notebook_path: join(at, "n.ipynb"), new_source: "x" }],
      ["Monitor", { command: "tail -f log" }],
      ["CronCreate", { prompt: "Plan" }],
      ["MadeUpTool", { anything: true }],
      ["read", { file_path: join(at, "notes.md") }],
      ["mcp__mail__send", { to: "kit@example.com" }],
      ["mcp__clawtrate_2__start_task", { message: "Plan" }],
      // The engine's name, given by another server.
      ["mcp__clawtrate__start_task", { message: "Plan" }, other],
      // Those a session that only asks every time leaves to the program.
      ...[...QUIET_TOOLS]
        .filter((tool) => !KEPT_TOOLS.has(tool))
        .map((tool): [string, Record<string, unknown>] => [tool, {}]),
    ];
    expect(calls.map(([tool]) => tool)).toEqual(expect.arrayContaining(["LSP", "TodoWrite"]));
    let n = 300;
    for (const [tool, input, from] of calls)
      for (const by of [{}, ...HELPERS]) {
        const said = await asks.beforeTool(
          "turn-1",
          hookInput(at, tool, input, { ...by, ...from }),
        );
        expect(said, tool).toEqual(refusedWith(NOT_KEPT_TOOL));
        // The callback says the same, whatever the hook did.
        const more = {
          ...("agent_id" in by && { agentID: String(by.agent_id) }),
          ...(from !== undefined && { mcpServer: other.mcp_server }),
        } as Partial<ToolOptions>;
        const decision = asks.decide("turn-1", tool, input, { ...options(n++), ...more });
        expect(await decision, tool).toMatchObject({ behavior: "deny", message: NOT_KEPT_TOOL });
      }
    expect(stand.events).toEqual([]);
  });

  it("#4187: each tool on that list asks or is left to the program as before, and the engine's own are never refused by it", async () => {
    nothingAbove();
    const at = folder();
    const { asks, stand } = keptToFolder(at);
    mkdirSync(join(at, ".claude", "skills", "menus"), { recursive: true });
    writeFileSync(join(at, ".claude", "skills", "menus", "SKILL.md"), "Plan a menu.");
    const file_path = join(at, "notes.md");
    const on: Record<string, [Record<string, unknown>, object]> = {
      Read: [{ file_path }, {}],
      Write: [{ file_path, content: "x" }, ASKED],
      Edit: [{ file_path, old_string: "a", new_string: "b" }, ASKED],
      Glob: [{ pattern: "*.md" }, {}],
      Grep: [{ pattern: "a" }, {}],
      Bash: [{ command: "git status" }, ASKED],
      PowerShell: [{ command: "git status" }, ASKED],
      WebFetch: [{ url: "https://example.com" }, ASKED],
      WebSearch: [{ query: "lunch" }, ASKED],
      ToolSearch: [{ query: "menu" }, {}],
      AskUserQuestion: [{ questions: [] }, {}],
      Skill: [{ skill: "menus" }, {}],
      Agent: [HELP, {}],
      Task: [HELP, {}],
    };
    expect(Object.keys(on).toSorted()).toEqual([...KEPT_TOOLS].toSorted());
    for (const by of [{}, ...HELPERS]) {
      for (const [tool, [input, says]] of Object.entries(on))
        expect(await asks.beforeTool("turn-1", hookInput(at, tool, input, by)), tool).toEqual(says);
      for (const tool of ["mcp__clawtrate__start_task", "mcp__clawtrate__made_up"])
        for (const from of [{}, { mcp_server: { name: "clawtrate", source: "dynamic" } }]) {
          const call = hookInput(at, tool, {}, { ...by, ...from });
          expect(await asks.beforeTool("turn-1", call), tool).toEqual({});
        }
    }
    // Its own card, as ever.
    const asked = asks.decide("turn-1", "mcp__clawtrate__made_up", {}, options(400));
    expect(stand.events).toMatchObject([{ kind: "approval", status: "open" }]);
    asks.answer("tool-400", { optionId: "allow_once" });
    expect(await asked).toMatchObject({ behavior: "allow" });
  });

  it("#4187: a session kept to the bot's folder refuses every call while no turn goes on, one that asks nothing too", async () => {
    const at = folder();
    const { asks, stand } = keptToFolder(at);
    for (const [tool, input] of [
      ["Read", { file_path: join(at, "notes.md") }],
      ["Agent", HELP],
      ["Bash", { command: "git status" }],
      ["WebFetch", { url: "https://example.com" }],
      ["mcp__clawtrate__read_gmail", {}],
    ] as const) {
      const said = await asks.beforeTool(null, hookInput(at, tool, input, HELPERS[0]));
      expect(said, tool).toEqual(refusedWith("No turn is running."));
      expect(await asks.decide(null, tool, input, options(1))).toMatchObject({ behavior: "deny" });
    }
    expect(stand.events).toEqual([]);
  });

  it("#4320: puts each call of a tool the bot asks about to the person in full access, a helper's too, with no answer for good", async () => {
    const at = folder();
    const events: AgentEvent[] = [];
    const tools = ["mcp__mail__send", "mcp__my-docs"];
    const rules = { deny: ["mcp__my_docs__drop"] };
    const asks = new Asks(
      (event) => events.push(event),
      ...([false, undefined, at, undefined, rules, undefined, false, false, tools] as const),
    );
    const hook = (tool: string, more = {}) => asks.beforeTool("t", hookInput(at, tool, {}, more));
    const ask = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" } };
    // The same call twice; and one of a whole server, however its name is spelled.
    for (const [n, tool] of [
      "mcp__mail__send",
      "mcp__mail__send",
      "mcp__My_Docs__read",
    ].entries()) {
      expect(await hook(tool, { agent_id: "helper-1" })).toEqual(ask);
      const card = await decided(asks, events, n, tool, { to: "Bo" });
      expect(card).toMatchObject({ kind: "approval", ruleAsked: true, action: { tool } });
      expect(card).not.toHaveProperty("action.exact");
      expect((card as RequestEvent).options.map(({ label }) => label)).toEqual([
        "Allow",
        "Decline",
      ]);
    }
    // What the rules deny is refused, and nothing else asks.
    expect(await hook("mcp__my_docs__drop")).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
    for (const tool of ["mcp__mail__read", "Bash"]) {
      expect(await hook(tool)).toEqual({});
      expect(await decided(asks, events, 9, tool, { command: "ls" })).toBe("allowed");
    }
  });

  it("#5080: puts reading a server's resources to the person when the bot asks first about that server, and asks for a name where none is given", async () => {
    const at = folder();
    const read = { server: "Mail", uri: "notes://1" };
    // In full access, and for a bot that asks before changes.
    for (const asking of [false, true]) {
      const events: AgentEvent[] = [];
      const asks = new Asks(
        (event) => events.push(event),
        ...([
          asking,
          undefined,
          at,
          undefined,
          undefined,
          undefined,
          false,
          false,
          ["mcp__mail", "mcp__docs__read"],
        ] as const),
      );
      const hook = (tool: string, input: object) =>
        asks.beforeTool("t", hookInput(at, tool, { ...input }, HELPERS[0]));
      const ask = {
        hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" },
      };
      const tools = [
        "ListMcpResourcesTool",
        "McpEvents",
        "ReadMcpResourceDirTool",
        "ReadMcpResourceTool",
      ];
      for (const [n, tool] of tools.entries()) {
        expect(await hook(tool, read), tool).toEqual(ask);
        const card = await decided(asks, events, n, tool, read);
        const action = { kind: "tool", tool: "mcp__mail" };
        expect(card, tool).toMatchObject({ kind: "approval", ruleAsked: true, action });
        expect(card, tool).not.toHaveProperty("action.exact");
        expect((card as RequestEvent).options.map(({ label }) => label)).toEqual([
          "Allow",
          "Decline",
        ]);
        // None named is every server's, so no card says which.
        for (const none of [{}, { server: " " }]) {
          expect(await hook(tool, none), tool).toEqual({
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: "Name one server.",
            },
          });
          expect(await asks.decide("t", tool, none, options(20 + n))).toMatchObject({
            behavior: "deny",
            message: "Name one server.",
          });
        }
        // Another server's, one with only a tool on the list too, only in Ask before changes.
        for (const server of ["docs", "mailbox"])
          expect(await hook(tool, { ...read, server }), server).toEqual(asking ? ask : {});
      }
      expect(events.filter(({ type }) => type === "request")).toHaveLength(2 * tools.length);
    }
  });

  describe("what a tool server offers to read, for a bot that asks before changes", () => {
    const TOOLS = [
      "ListMcpResourcesTool",
      "McpEvents",
      "ReadMcpResourceDirTool",
      "ReadMcpResourceTool",
    ];
    const ask = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" } };
    const denied = (words: string) => ({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: words,
      },
    });
    /** A bot in the asking mode whose folder is `look`, or one in full access. */
    const bot = (at: string, look: "plain" | "set-up", asking = true, own?: () => boolean) => {
      const events: AgentEvent[] = [];
      const setup = {
        look: async () => look,
        skillName: (name: unknown) => name,
        isOwnSkill: async () => true,
        hold: async () => true,
        holds: async () => true,
        worktrees: async () => true,
        needsNewer: async () => false,
        answeredElsewhere: async () => false,
        startsAnother: async () => false,
        theirs: async () => ({}),
      };
      const engine = { name: "clawtrate", ...(own && { asks: { tools: [], own } }) };
      const asks = new Asks(
        (event) => events.push(event),
        asking,
        undefined,
        at,
        engine,
        undefined,
        undefined,
        false,
        false,
        [],
        setup,
      );
      return { asks, events };
    };

    it.each(
      (["plain", "set-up"] as const).flatMap((look) =>
        [undefined, ...HELPERS].map((helper) => [look, helper] as const),
      ),
    )(
      "#5080: is put to the person on a card that names the server, as its tools are, in a folder that is %s, %#",
      async (look, helper) => {
        const at = folder();
        const { asks, events } = bot(at, look);
        const own = await decided(asks, events, 0, "mcp__mail__send", { to: "kit@example.com" });
        for (const [n, tool] of TOOLS.entries()) {
          const input = { server: "mail", uri: "notes://1" };
          expect(await asks.beforeTool("t", hookInput(at, tool, input, helper)), tool).toEqual(ask);
          const card = await decided(asks, events, n + 1, tool, input);
          expect(card, tool).toMatchObject({ kind: "approval" });
          expect((card as RequestEvent).action, tool).toEqual({ kind: "tool", tool: "mcp__mail" });
          expect((card as RequestEvent).options, tool).toEqual((own as RequestEvent).options);
          expect(card, tool).not.toHaveProperty("ruleAsked");
          for (const none of [{}, { server: " " }, { server: 1 }]) {
            expect(await asks.beforeTool("t", hookInput(at, tool, none, helper)), tool).toEqual(
              denied("Name one server."),
            );
            expect(await asks.decide("t", tool, none, options(50 + n))).toMatchObject({
              behavior: "deny",
              message: "Name one server.",
            });
          }
        }
        const cards = events.filter((each) => each.type === "request" && each.status === "open");
        expect(cards).toHaveLength(TOOLS.length + 1);
      },
    );

    it("#5080: names a server on its card as its tools' names start, never as one of its tools", async () => {
      const { asks, events } = bot(folder(), "plain");
      const shown = async (n: number, server: string) =>
        ((await decided(asks, events, n, TOOLS[3]!, { server })) as RequestEvent).action?.tool;
      expect(await shown(0, "claude.ai Mail")).toBe("mcp__claude_ai_Mail");
      expect(await shown(1, " my-docs ")).toBe("mcp__my-docs");
      expect(await shown(2, "mail__send")).toBe("mcp__mail_send");
    });

    it("#5080: says on its card what it reads from which service, or that it lists what one offers", async () => {
      const { asks, events } = bot(folder(), "plain");
      let n = 0;
      // Whatever Claude Code itself calls the tool.
      const given = { title: "ReadMcpResourceTool", displayName: "Read MCP resource" };
      const says = async (tool: string, input: Record<string, unknown>) =>
        ((await decided(asks, events, n++, tool, input, given)) as RequestEvent).prompt;
      const [list, events_, folderOf, read] = TOOLS as [string, string, string, string];
      const one = { server: "shelf", uri: "note://one" };
      expect(await says(read, one)).toBe("Read from shelf: note://one");
      expect(await says(folderOf, one)).toBe("Read from shelf: note://one");
      expect(await says(list, { server: "shelf" })).toBe("List what shelf offers");
      // The service as its card's headline names it.
      expect(await says(list, { server: "claude.ai Mail" })).toBe(
        "List what claude_ai_Mail offers",
      );
      // Nothing from the service breaks the line or hides in it, and a long address shows its end.
      expect(await says(read, { server: "sh\nelf", uri: " note://a\n\u202eb\u0007\tc " })).toBe(
        "Read from sh_elf: note://a b c",
      );
      const long = await says(read, { ...one, uri: `note://${"a".repeat(5000)}/end` });
      expect(long).toMatch(/^Read from shelf: note:\/\/a+…a+\/end$/u);
      expect(long.length).toBeLessThan(1100);
      // With nothing to say of the address, and for events, Claude Code's own words stand.
      expect(await says(read, { ...one, uri: " \n" })).toBe("ReadMcpResourceTool");
      expect(await says(read, { server: "shelf" })).toBe("ReadMcpResourceTool");
      expect(await says(events_, one)).toBe("ReadMcpResourceTool");
    });

    it.each(["plain", "set-up"] as const)(
      "#5080: has no card for the engine's own server, in a folder that is %s, but for another under its name",
      async (look) => {
        const at = folder();
        const input = { server: "clawtrate", uri: "notes://1" };
        const { asks, events } = bot(at, look);
        for (const [n, tool] of TOOLS.entries()) {
          expect(await asks.beforeTool("t", hookInput(at, tool, input)), tool).toEqual({});
          expect(await decided(asks, events, n, tool, input), tool).toBe("allowed");
        }
        const other = bot(at, look, true, () => false);
        expect(await other.asks.beforeTool("t", hookInput(at, TOOLS[0]!, input))).toEqual(ask);
      },
    );

    it("#5080: is left as it is in full access", async () => {
      const at = folder();
      const { asks } = bot(at, "plain", false);
      for (const tool of TOOLS)
        for (const input of [{}, { server: "mail" }])
          expect(await asks.beforeTool("t", hookInput(at, tool, input)), tool).toEqual({});
    });
  });

  it("#5080: puts each command and each call that goes online to the person in full access when the bot asks first about them, with no answer for good, and runs no command as a skill loads", async () => {
    const at = folder();
    const events: AgentEvent[] = [];
    const asking = (askFirst: string[]) =>
      new Asks(
        (event) => events.push(event),
        ...([
          false,
          undefined,
          at,
          undefined,
          undefined,
          undefined,
          false,
          false,
          askFirst,
        ] as const),
      );
    const asks = asking(["shell", "web"]);
    const hook = (tool: string, input: Record<string, unknown>) =>
      asks.beforeTool("t", hookInput(at, tool, input, HELPERS[0]));
    const asked = { hookSpecificOutput: { permissionDecision: "ask" } };
    for (const [n, [tool, input]] of [
      ["Bash", { command: "git status" }],
      ["Monitor", { command: "tail -f build.log" }],
      ["WebFetch", { url: "https://example.com/menu", prompt: "What is on it?" }],
      ["Agent", { ...HELP, isolation: "remote" }],
      // One the engine doesn't know.
      ["Lookahead", {}],
    ].entries() as Iterable<[number, [string, Record<string, unknown>]]>) {
      expect(await hook(tool, input), tool).toMatchObject(asked);
      const card = await decided(asks, events, n, tool, input);
      expect(card, tool).toMatchObject({ kind: "approval", ruleAsked: true });
      expect(card, tool).not.toHaveProperty("action.exact");
      expect((card as RequestEvent).options.map(({ label }) => label)).toEqual([
        "Allow",
        "Decline",
      ]);
    }
    // Either rule alone asks about the one the engine doesn't know.
    for (const only of ["shell", "web"]) {
      const says = await asking([only]).beforeTool("t", hookInput(at, "Lookahead", {}, HELPERS[0]));
      expect(says, only).toMatchObject(asked);
    }
    // What Claude Code would keep for good isn't offered, and a yes lets that one call run.
    const suggestions: PermissionUpdate[] = [
      {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "git status" }],
        behavior: "allow",
        destination: "localSettings",
      },
    ];
    const call = { command: "git status" };
    const result = asks.decide("t", "Bash", call, { ...options(9), suggestions });
    const card = events.findLast((event): event is RequestEvent => event.type === "request")!;
    expect(card.options.map(({ id }) => id)).toEqual(["allow_once", "decline"]);
    asks.answer(card.id, { optionId: "allow_once" });
    expect(await result).toEqual({
      behavior: "allow",
      updatedInput: call,
      toolUseID: "tool-9",
      decisionClassification: "user_temporary",
    });
    // A read stays on the machine, and a helper that does only starts in the foreground.
    expect(await hook("Read", { file_path: join(at, "notes.md") })).toEqual({});
    expect(await hook("Agent", HELP)).not.toHaveProperty("hookSpecificOutput.permissionDecision");
    const skill = (each: Asks) =>
      each.beforeTool("t", {
        ...hookInput(at, "Bash", { command: "git status" }),
        hook_event_name: "PreSkillShellCommand",
      } as HookInput);
    expect(await skill(asks)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreSkillShellCommand",
        permissionDecision: "deny",
        permissionDecisionReason: SKILL_COMMAND_ASKS,
      },
    });
    // The web alone leaves commands be.
    const web = asking(["web"]);
    expect(await skill(web)).toEqual({});
    expect(await web.beforeTool("t", hookInput(at, "Bash", call))).toEqual({});
  });

  it("#4320: a bot that asks about a connected tool starts its helpers in the foreground, a helper's own too, and nothing else about a call changes", async () => {
    const at = folder();
    const said = (askFirst: string[], tool: string, input: object, by = {}, every = false) =>
      new Asks(
        () => {},
        ...([
          every,
          undefined,
          at,
          undefined,
          undefined,
          undefined,
          every,
          false,
          askFirst,
        ] as const),
      ).beforeTool("t", hookInput(at, tool, { ...input }, by));
    const mail = ["mcp__mail__send"];
    const updatedInput = { ...HELP, run_in_background: false };
    const held = { hookEventName: "PreToolUse", updatedInput };
    const left = { ...HELP, run_in_background: true };
    for (const by of [{}, HELPERS[0]]) {
      for (const input of [HELP, left])
        expect(await said(mail, "Agent", input, by)).toEqual({ hookSpecificOutput: held });
      expect(await said(mail, "Agent", updatedInput, by)).toEqual({});
      // A command stays in the background. So does a workflow, which has no foreground.
      const command = { command: "npm test", run_in_background: true };
      expect(await said(mail, "Bash", command, by)).toEqual({});
      expect(await said(mail, "Workflow", { script: "return 1;" }, by)).toEqual({});
    }
    expect(await said(mail, "Agent", left, {}, true)).toEqual({
      hookSpecificOutput: { ...held, permissionDecision: "ask" },
    });
    expect(await said([], "Agent", left)).toEqual({});
  });

  it("#4320: an approval its turn's end closed says nobody answered it, and one the program took back doesn't", async () => {
    const open = new OpenWork();
    const events: AgentEvent[] = [];
    const asks = new Asks(
      (event) => (events.push(event), open.track(event)),
      true,
      undefined,
      folder(),
    );
    const taken = new AbortController();
    const first = asks.decide("t", "mcp__mail__send", {}, { ...options(1), signal: taken.signal });
    taken.abort();
    expect(await first).toMatchObject({ behavior: "deny" });
    expect(events.at(-1)).toMatchObject({ status: "dismissed" });
    expect(events.at(-1)).not.toHaveProperty("unanswered");
    const second = asks.decide("t", "mcp__mail__send", {}, options(2));
    asks.forget("t");
    expect(open.settle("t")).toMatchObject([{ status: "dismissed", unanswered: true }]);
    expect(await second).toMatchObject({ behavior: "deny" });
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

describe("#5833: the one place a call reads or searches, on its card", () => {
  /** A bot's folder and a user's home beside it, with a file and a folder of notes there. */
  const places = () => {
    const root = realpathSync(tempDir("claude-places-"));
    const [folder, home] = [join(root, "bot-1"), join(root, "sam")];
    mkdirSync(folder);
    mkdirSync(join(home, "Documents", "Invoices"), { recursive: true });
    writeFileSync(join(home, "Documents", "june.pdf"), "june");
    return { root, folder, home, documents: join(home, "Documents") };
  };
  const bot = ({ folder, home }: { folder: string; home: string }, reach?: Reach) => {
    const events: AgentEvent[] = [];
    const emit = (event: AgentEvent) => events.push(event);
    const asks = new Asks(
      ...([emit, true, undefined, folder, undefined, undefined, undefined, false, false] as const),
      ...([[], undefined, false, home, reach] as const),
    );
    return { asks, events };
  };
  const asking = (at: { folder: string; home: string }) => {
    const { asks, events } = bot(at);
    let n = 0;
    return async (tool: string, input: Record<string, unknown>) =>
      (await decided(asks, events, ++n, tool, input)) as RequestEvent;
  };
  it("#5718: Read offers just the verified folder, or one file at home and in its main folders", async () => {
    const at = places();
    const ask = asking(at);
    for (const folder of [
      "",
      "Documents",
      "Desktop",
      "Downloads",
      "Library",
      "dOcUmEnTs",
      "Documents/Invoices",
    ]) {
      const parent = join(at.home, folder);
      mkdirSync(parent, { recursive: true });
      const file_path = join(parent, "may.txt");
      writeFileSync(file_path, "may");
      const read = await ask("Read", { file_path });
      expect(read.action).not.toHaveProperty("exact");
      expect(read.action?.readScope).toEqual(
        folder === "Documents/Invoices"
          ? { kind: "read_folder", path: parent.replaceAll("\\", "/") }
          : { kind: "read_file", path: file_path.replaceAll("\\", "/") },
      );
      expect(read.options.map(({ id }) => id)).toEqual(["allow_once", "decline"]);
    }
    const link = join(at.folder, "alias");
    symlinkSync(join(at.documents, "june.pdf"), link);
    expect((await ask("Read", { file_path: link })).action?.readScope).toBe("once");
    const hard = join(at.root, "another-name");
    linkSync(join(at.documents, "june.pdf"), hard);
    for (const file_path of [join(at.home, "missing"), at.documents, hard]) {
      const read = await ask("Read", { file_path });
      expect(read.action).not.toHaveProperty("exact");
      expect(read.action?.readScope).toBe("once");
      expect(read.action?.externalDisk).toBeUndefined();
    }
  });

  it("#5718: a path in the bot's own folder gets one use even when it leads elsewhere", async () => {
    const at = places();
    const directory = join(at.folder, "notes");
    mkdirSync(directory);
    const inside = join(directory, "todo.txt");
    writeFileSync(inside, "today");
    const outside = join(at.documents, "Invoices", "may.txt");
    writeFileSync(outside, "May");
    const link = join(directory, "link");
    symlinkSync(outside, link);
    const ask = asking(at);
    for (const file_path of [inside, link])
      expect((await ask("Read", { file_path })).action?.readScope).toBe("once");
  });

  it("#5718: the same home and Desktop under another spelling offer only the file", async () => {
    const at = places();
    const other = join(at.root, "another spelling");
    for (const folder of [other, join(other, "alias")]) {
      const file_path = join(folder, "notes.txt");
      const { asks, events } = bot(at, {
        ms: 1000,
        look: async (path) => ({
          entry: {
            dev: 2n,
            ino:
              path === at.home || path === other
                ? 10n
                : path === join(at.home, "Desktop") || path === join(other, "alias")
                  ? 11n
                  : path === at.folder
                    ? 12n
                    : 13n,
            nlink: 1n,
            isSymbolicLink: () => false,
            isFile: () => path === file_path,
          },
        }),
      });
      expect(await decided(asks, events, 1, "Read", { file_path })).toMatchObject({
        action: { readScope: { kind: "read_file", path: file_path.replaceAll("\\", "/") } },
      });
    }
  });

  it("#5718: missing Downloads leaves Taxes eligible, but an unknown lookup offers only the file", async () => {
    const at = places();
    for (const name of ["Taxes", "Desktop", "Library"]) mkdirSync(join(at.home, name));
    const parent = join(at.home, "Taxes");
    const file_path = join(parent, "notes.txt");
    writeFileSync(file_path, "May");
    expect((await asking(at)("Read", { file_path })).action?.readScope).toEqual({
      kind: "read_folder",
      path: parent.replaceAll("\\", "/"),
    });
    const { asks, events } = bot(at, {
      ms: 1000,
      look: async (path) =>
        path === join(at.home, "Downloads") ? { entry: undefined } : HERE_REACH.look(path),
    });
    expect(await decided(asks, events, 1, "Read", { file_path })).toMatchObject({
      action: { readScope: { kind: "read_file", path: file_path.replaceAll("\\", "/") } },
    });
  });

  it("#5718: a file on another disk gets one use at its root and in a folder", async () => {
    const at = places();
    const mount = join(at.documents, "Invoices", "disk");
    for (const folder of [mount, join(mount, "May")]) {
      const file_path = join(folder, "notes.txt");
      const { asks, events } = bot(at, {
        ms: 1000,
        look: async (path) => ({
          entry: {
            dev: path.startsWith(mount) ? 2n : 1n,
            ino: path === folder ? 45n : path === mount ? 44n : path === at.folder ? 3n : 1n,
            nlink: 1n,
            isSymbolicLink: () => false,
            isFile: () => path === file_path,
          },
        }),
      });
      const event = (await decided(asks, events, 1, "Read", { file_path })) as RequestEvent;
      expect(event.action?.readScope).toBe("once");
      expect(event.action?.externalDisk).toBe(true);
      expect(event.action?.readFolders).toBeUndefined();
    }
  });

  it("#5718: at the root of a disk only that file is offered", async () => {
    const at = places();
    const file_path = join(parse(at.root).root, "may.txt");
    const { asks, events } = bot(at, {
      ms: 1000,
      look: async (path) => ({
        entry: {
          dev: 1n,
          ino: path === at.folder ? 3n : 1n,
          nlink: 1n,
          isSymbolicLink: () => false,
          isFile: () => path === file_path,
        },
      }),
    });
    const result = await decided(asks, events, 1, "Read", { file_path });
    expect(result).toMatchObject({
      action: { readScope: { kind: "read_file", path: file_path.replaceAll("\\", "/") } },
    });
  });

  const JUNE = { name: "june.pdf", folder: join("~", "Documents") };

  it("#5833: names a file by its name and its folder, from the user's own, and asks as before", async () => {
    const at = places();
    const file_path = join(at.documents, "june.pdf");
    expect(await asking(at)("Read", { file_path })).toMatchObject({
      prompt: `Read: ${file_path}`,
      options: [{ id: "allow_once" }, { id: "decline" }],
      action: { kind: "tool", tool: "Read", place: { ...JUNE, asGiven: true } },
    });
    const elsewhere = await asking(at)("Read", { file_path: join(at.root, "plan.md") });
    expect(elsewhere.action?.place).toEqual({ name: "plan.md", folder: at.root, asGiven: true });
  });

  it("#5833: names the folder a search is in, for a pattern of names alone", async () => {
    const at = places();
    const ask = asking(at);
    const path = join(at.documents, "Invoices");
    const place = { name: "Invoices", folder: join("~", "Documents"), search: true, asGiven: true };
    expect((await ask("Grep", { pattern: "../total", path })).action?.place).toEqual(place);
    for (const pattern of ["*.pdf", "**/*.pdf", "june*"])
      expect((await ask("Glob", { pattern, path })).action?.place, pattern).toEqual(place);
    // Each of these can lead on from the folder, or to several.
    for (const pattern of [
      "../*",
      "/etc/*",
      "~/*",
      "2026/*",
      "{a,../b}/*",
      "[a]*",
      "**/../*",
      "..",
    ])
      expect((await ask("Glob", { pattern, path })).action, pattern).not.toHaveProperty("place");
    for (const [tool, input] of [
      ["Grep", { pattern: "total" }],
      ["Glob", { pattern: "*.pdf" }],
      ["LSP", { filePath: join(at.documents, "june.pdf") }],
      ["WebFetch", { url: "https://example.com/june.pdf" }],
    ] as const)
      expect((await ask(tool, input)).action, tool).not.toHaveProperty("place");
  });

  it("#5833: names what a link leads to, and where that is, never the link", async () => {
    const at = places();
    const ask = asking(at);
    mkdirSync(join(at.home, "keys"));
    writeFileSync(join(at.home, "keys", "secret.txt"), "s");
    symlinkSync(join(at.home, "keys", "secret.txt"), join(at.folder, "june.pdf"));
    symlinkSync(join(at.home, "keys"), join(at.folder, "notes"));
    const secret = { name: "secret.txt", folder: join("~", "keys") };
    for (const path of ["june.pdf", join("notes", "secret.txt")])
      expect((await ask("Read", { file_path: join(at.folder, path) })).action?.place, path).toEqual(
        secret,
      );
    const search = await ask("Grep", { pattern: "a", path: join(at.folder, "notes") });
    expect(search.action?.place).toEqual({ name: "keys", folder: "~", search: true });
    // A ".." after a link: the system takes it from where the link leads, the text from before it.
    const up = `${join(at.folder, "notes")}/../june.pdf`;
    expect((await ask("Read", { file_path: up })).action).not.toHaveProperty("place");
    // With no link on the way, both are one place.
    const plain = `${at.documents}/Invoices/../june.pdf`;
    expect((await ask("Read", { file_path: plain })).action?.place).toEqual(JUNE);
  });

  it("#5833: names no path that can't be told, or that wouldn't show as it is", async () => {
    const at = places();
    const ask = asking(at);
    const { documents } = at;
    for (const file_path of [
      "~/Documents/june.pdf",
      // From which folder isn't known.
      "june.pdf",
      ` ${join(documents, "june.pdf")}`,
      `${join(documents, "june.pdf")} `,
      join(documents, "june\u202efdp.exe"),
      join(documents, "june\u200b.pdf"),
      join(documents, "june\u3164.pdf"),
      join(documents, "june\u2800.pdf"),
      join(documents, "june.pdf  .exe"),
      join(documents, "june\n.pdf"),
      join(documents, "\u05d0\u05d1.pdf"),
      join(documents, "\u0627\u0628", "june.pdf"),
      join(documents, ...Array.from({ length: 20 }, () => "a".repeat(100)), "june.pdf"),
      "",
      "/",
      // The user's own folder has their name.
      at.home,
      at.home.toUpperCase(),
      7,
    ])
      expect((await ask("Read", { file_path })).action, String(file_path)).not.toHaveProperty(
        "place",
      );
  });

  it("#5833: a file at a path that only ends like the one given isn't said to be it", async () => {
    const at = places();
    mkdirSync(join(at.root, "copies"));
    symlinkSync(at.documents, join(at.root, "copies", "Documents"));
    const file_path = join(at.root, "copies", "Documents", "june.pdf");
    expect((await asking(at)("Read", { file_path })).action?.place).toEqual(JUNE);
  });

  it("#5833: a disk that doesn't answer holds up only that card, briefly, which keeps its title", async () => {
    const at = places();
    let answers = () => {};
    const off = new Promise<{ entry: undefined }>((resolve) => {
      answers = () => resolve({ entry: undefined });
    });
    let looked = 0;
    const look = () => {
      looked += 1;
      return off;
    };
    const { asks, events } = bot(at, { look, ms: 40 });
    const file_path = join(at.documents, "june.pdf");
    const from = performance.now();
    const waits = decided(asks, events, 1, "Read", { file_path });
    // Another call's card is up while the look goes on.
    expect(await decided(asks, events, 2, "Bash", { command: "date" })).toMatchObject({
      prompt: "date",
    });
    expect(events.some((event) => event.type === "request" && event.id === "tool-1")).toBe(false);
    expect((await waits) as RequestEvent).toMatchObject({
      prompt: `Read: ${file_path}`,
      action: { kind: "tool", tool: "Read", readScope: "once" },
    });
    // The next card doesn't take another of the few threads that look.
    const next = (await decided(asks, events, 3, "Read", { file_path })) as RequestEvent;
    expect(next.action).not.toHaveProperty("place");
    expect(looked).toBe(1);
    expect(performance.now() - from).toBeGreaterThanOrEqual(75);
    answers();
  });

  it("#5833: a turn that ends while its file is looked at leaves no card open", async () => {
    const at = places();
    let answers = () => {};
    const slow = new Promise<{ entry: undefined }>((resolve) => {
      answers = () => resolve({ entry: undefined });
    });
    const { asks, events } = bot(at, { look: () => slow, ms: 5_000 });
    const file_path = join(at.documents, "june.pdf");
    const asked = asks.decide("turn-1", "Read", { file_path }, options(1));
    await Promise.resolve();
    asks.forget("turn-1");
    answers();
    expect(await asked).toMatchObject({ behavior: "deny" });
    expect(events).toEqual([]);
  });
});

it.each([
  ["with full access", "full-access", [], false],
  ["with full access, asking first about commands", "full-access", ["shell"], true],
  ["asking before changes", "ask", [], true],
] as const)(
  "#6589: Claude Code holds a command that deletes another folder until the person answers: %s",
  async (_, permissionMode, askFirst, holds) => {
    const { root, bot, command, deletes, there } = otherFolder();
    const events: AgentEvent[] = [];
    const asks = new Asks(
      (event) => events.push(event),
      ...([permissionMode === "ask", undefined, bot, undefined, undefined, undefined] as const),
      ...([false, false, askFirst, undefined, false, join(root, "home")] as const),
    );
    const started = queryOptions(
      { cwd: bot, instructions: "", env: {}, permissionMode, askFirst },
      "claude",
      {
        canUseTool: (tool, input, more) => asks.decide("t", tool, input, more),
        beforeTool: (input) => asks.beforeTool("t", input),
        stderr: () => {},
      },
    );
    // As Claude Code goes about a call: its hooks first, then its mode, unless a hook has it ask.
    const input = { command };
    const call = {
      ...{ hook_event_name: "PreToolUse", session_id: "s", transcript_path: "/nowhere", cwd: bot },
      ...{ tool_name: "Bash", tool_input: input, tool_use_id: "tool-1" },
    } as HookInput;
    const said: unknown[] = [];
    for (const { hooks } of started.hooks?.PreToolUse ?? [])
      for (const hook of hooks)
        said.push(await hook(call, "tool-1", { signal: new AbortController().signal }));
    const asksHere =
      started.permissionMode !== "bypassPermissions" ||
      JSON.stringify(said).includes('"permissionDecision":"ask"');
    expect(asksHere).toBe(holds);
    if (!asksHere) {
      deletes();
      expect([events, there()]).toEqual([[], GONE]);
      return;
    }
    const answer = started.canUseTool!("Bash", input, options(1));
    await expect.poll(() => events).toHaveLength(1);
    expect(events).toMatchObject([
      { type: "request", kind: "approval", status: "open", action: { command } },
    ]);
    expect(there()).toEqual(KEPT);
    asks.answer("tool-1", { optionId: "decline" });
    const { behavior } = (await answer)!;
    if (behavior === "allow") deletes();
    expect([behavior, there()]).toEqual(["deny", KEPT]);
  },
);

it("#7444: both of Claude Code's questions reach it even when their words repeat", async () => {
  for (const sameHeading of [false, true]) {
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true);
    const questions = ["Outbound", sameHeading ? "Outbound" : "Return"].map((header) => ({
      header,
      question: "Which time?",
      options: [{ label: "Morning" }, { label: "Evening" }],
      multiSelect: false,
    }));
    const reply = asks.decide("turn-1", "AskUserQuestion", { questions }, options(1));
    const prompts = sameHeading
      ? ["1 of 2 · Outbound — Which time?", "2 of 2 · Outbound — Which time?"]
      : ["Outbound — Which time?", "Return — Which time?"];
    expect(events).toMatchObject(prompts.map((prompt) => ({ prompt })));
    asks.answer("tool-1/2", { optionId: "2" });
    asks.answer("tool-1/1", { optionId: "1" });
    expect(await reply).toMatchObject({
      behavior: "allow",
      updatedInput: {
        questions: questions.map((item, index) => ({ ...item, question: prompts[index] })),
        answers: { [prompts[0]!]: "Morning", [prompts[1]!]: "Evening" },
      },
    });
  }
});

it("#8339: a question's choices keep what Claude Code says of each", async () => {
  const events: AgentEvent[] = [];
  const asks = new Asks((event) => events.push(event), true);
  const questions = [
    {
      header: "Route",
      question: "Which route?",
      options: [
        { label: "East", description: "Arrives at 6 pm.\nOne change." },
        { label: "West", description: "" },
      ],
      multiSelect: false,
    },
  ];
  const reply = asks.decide("turn-1", "AskUserQuestion", { questions }, options(1));
  expect(events).toMatchObject([
    {
      options: [
        { id: "1", label: "East", description: "Arrives at 6 pm. One change." },
        { id: "2", label: "West" },
        { id: "decline" },
      ],
    },
  ]);
  asks.answer("tool-1", { optionId: "1" });
  expect(await reply).toMatchObject({
    updatedInput: { questions, answers: { "Which route?": "East" } },
  });
});

describe("a delete Claude Code itself stops at", () => {
  const input = { command: "a delete" };
  const says = (asks: Asks, decisionReason?: string) =>
    asks.decide("turn-1", "Bash", input, options(1, decisionReason ? { decisionReason } : {}));

  it.each([
    "Dangerous rm operation on critical path: /",
    "Dangerous rm operation on possibly-empty variable path: $FOLDER/*",
    "Dangerous rm operation on statically-unresolvable target: command substitution output",
  ])("#6589: isn't let through by a bot that works without asking (%s)", async (reason) => {
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), false);
    const answer = await says(asks, reason);
    expect(answer).toMatchObject({ behavior: "deny", toolUseID: "tool-1" });
    expect(answer).toHaveProperty("message", expect.stringContaining(reason));
    expect(answer).toHaveProperty("message", expect.stringContaining("tell the person what you"));
    expect(events).toEqual([]);
  });

  // Claude Code alone says where it stops: the words of a command are never judged here.
  it.each(["rm -r build/old", "rm -r ../../notes", 'rm -r "$FOLDER"/old'])(
    "#6589: one it doesn't stop at still goes through where the bot works without asking (%s)",
    async (command) => {
      const events: AgentEvent[] = [];
      const asks = new Asks((event) => events.push(event), false);
      const answer = await asks.decide("turn-1", "Bash", { command }, options(1));
      expect(answer).toMatchObject({ behavior: "allow", updatedInput: { command } });
      expect(events).toEqual([]);
    },
  );

  it.each([
    undefined,
    "Dangerous rm operation on mounted drive path: /Volumes/Disk/build",
    "Dangerous rm operation not ruled out",
  ])("#6589: anything else such a bot does goes on as before (%s)", async (reason) => {
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), false);
    expect(await says(asks, reason)).toMatchObject({ behavior: "allow", updatedInput: input });
    expect(events).toEqual([]);
  });

  it("#6589: is still the person's to answer where the bot asks before changes", async () => {
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true);
    const raised = await decided(asks, events, 1, "Bash", input, {
      decisionReason: "Dangerous rm operation on critical path: /",
    });
    expect(raised).toMatchObject({ type: "request" });
  });
});
