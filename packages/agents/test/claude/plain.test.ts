// The bot's folder as Ask before changes takes it (`src/claude/plain.ts`), and what a session on
// Claude Code does by it. No test here starts Claude Code: the session's query is a stand-in.
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CanUseTool, HookInput, Options } from "@anthropic-ai/claude-agent-sdk";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  folderLook,
  heldFolder,
  settingsRefusalOf,
  settingsRefusalText,
  headerNamesOnly,
  isFolderSkill,
} from "../../src/claude/plain.ts";
import {
  NOT_KEPT_TOOL,
  NOT_OWN_SKILL,
  NOT_THIS_RUN,
  SKILL_COMMAND_ASKS,
} from "../../src/claude/asks.ts";
import type { QueryLike } from "../../src/claude/launch.ts";
import { LOOK_MS } from "../../src/claude/session.ts";
import type { Clock } from "../../src/clock.ts";
import {
  CantAskEveryTimeError,
  ClaudeAdapter,
  FolderSettingsError,
  type AgentEvent,
  type OpenSessionInput,
} from "../../src/index.ts";
import { claude, saysVersion } from "./harness.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));

afterAll(() => claude.remove());

type Call = readonly [tool: string, input: Record<string, unknown>];
type Files = Record<string, string>;
const put = (folder: string, files: Files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
};
/** A bot's folder two folders below a home of its own. */
function bot(files: Files = {}) {
  const home = tempDir("claude-plain-");
  const folder = join(home, "bots", "ada");
  put(folder, {
    "bot.json": "{}",
    "AGENTS.md": "Be brief.\n",
    "CLAUDE.md": "@AGENTS.md\n",
    ...files,
  });
  return { home, folder, env: { HOME: home } };
}
const skill = (header: string) => `---\nname: menus\n${header}---\n\nPlan a menu.\n`;
const SKILL = ".claude/skills/menus/SKILL.md";

describe("what a bot that asks first works with", () => {
  it.each<[string, Files]>([
    ["nothing of its own", {}],
    ["words for the bot", { ".claude/CLAUDE.md": "Be kind.", ".claude/AGENTS.md": "Be brief." }],
    [
      "a skill that only says what it is",
      { [SKILL]: skill("description: Plans.\nmetadata:\n  a: 1\n") },
    ],
    ["a skill with no header", { [SKILL]: "Plan a menu." }],
    [
      "rules for some of its files",
      { ".claude/rules/web/a.md": "---\npaths:\n  - 'src/**'\n---\nx" },
    ],
    [
      "what the program leaves there",
      { ".claude/scheduled_tasks.lock": "", ".claude/worktrees/a/x": "" },
    ],
    [
      "a project's own files",
      { "src/settings.json": "{}", "agents/a.md": "x", "plugins/b/c.js": "" },
    ],
    ["a repository", { ".git/HEAD": "ref: refs/heads/main\n" }],
  ])("#5080: is taken as it is, %#", async (_what, files) => {
    const { folder, env } = bot(files);
    expect(await folderLook(folder, env)).toBe("plain");
  });

  it.each<[string, Files]>([
    ["settings", { ".claude/settings.json": "{}" }],
    ["settings of this computer", { ".claude/settings.local.json": "{}" }],
    ["helpers", { ".claude/agents/a.md": "x" }],
    ["commands", { ".claude/commands/a.md": "x" }],
    ["workflows", { ".claude/workflows/a.js": "" }],
    ["plugins", { ".claude/plugins/a/b.json": "{}" }],
    ["a name that isn't known", { ".claude/new-thing": "" }],
    ["tool servers", { ".mcp.json": "{}" }],
    ["a checkout kept elsewhere", { ".git": "gitdir: ../other\n" }],
    ["a skill with a field that isn't on the list", { [SKILL]: skill("allowed-tools: Read\n") }],
    [
      "a skill that is a plugin",
      { [SKILL]: "x", ".claude/skills/menus/.claude-plugin/plugin.json": "{}" },
    ],
    ["rules with another field", { ".claude/rules/a.md": "---\npaths: a\nmodel: b\n---\nx" }],
  ])("#5080: has each step asked about, %#", async (_what, files) => {
    const { folder, env } = bot(files);
    expect(await folderLook(folder, env)).toBe("set-up");
  });

  it.each<[string, Files]>([
    ["with no text", { ".claude/skills/menus/notes.md": "x" }],
    ["with half a header", { [SKILL]: "---\nname: menus\nallow" }],
  ])("#5080: is looked at again while it is being written, %#", async (_, files) => {
    const { folder, env } = bot(files);
    expect(await folderLook(folder, env)).toBe("unfinished");
    put(folder, { ".claude/settings.json": "{}" });
    expect(await folderLook(folder, env)).toBe("set-up");
  });

  it("#5080: ends where the person's own begins", async () => {
    const { home, folder, env } = bot();
    put(home, { ".claude/settings.json": "{}", ".mcp.json": "{}" });
    expect(await folderLook(folder, env)).toBe("plain");
    put(join(home, "bots"), { ".claude/settings.json": "{}" });
    expect(await folderLook(folder, env)).toBe("set-up");
  });

  it("#5080: is where the call runs, too", async () => {
    const { folder, env } = bot({ "site/pages/a.md": "x", "site/.claude/settings.json": "{}" });
    expect(await folderLook(folder, env)).toBe("plain");
    expect(await folderLook(folder, env, join(folder, "site", "pages"))).toBe("set-up");
  });

  it("#5080: is what is there at the time", async () => {
    const { home, folder, env } = bot({ "skills/menus/SKILL.md": skill("") });
    const link = join(folder, ".claude", "skills", "menus");
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync("../../skills/menus", link);
    expect(await folderLook(folder, env)).toBe("plain");
    // Its target changes, then the link itself, then the skill's text is a link.
    put(folder, { "skills/menus/SKILL.md": skill("hooks: {}\n") });
    expect(await folderLook(folder, env)).toBe("set-up");
    put(home, { "elsewhere/SKILL.md": skill("") });
    rmSync(link);
    symlinkSync(join(home, "elsewhere"), link);
    expect(await folderLook(folder, env)).toBe("set-up");
    rmSync(link);
    symlinkSync("../../nowhere", link);
    expect(await folderLook(folder, env)).toBe("set-up");
    rmSync(link);
    mkdirSync(link);
    symlinkSync(join(home, "elsewhere", "SKILL.md"), join(link, "SKILL.md"));
    expect(await folderLook(folder, env)).toBe("set-up");
    rmSync(join(folder, ".claude"), { recursive: true });
    put(home, { "own/CLAUDE.md": "x" });
    symlinkSync(join(home, "own"), join(folder, ".claude"));
    expect(await folderLook(folder, env)).toBe("set-up");
  });

  it.each([
    ["a quoted field", '"model": x\n'],
    ["a field in braces", "{ model: x }\n"],
    ["a first line that is set in", "  model: x\n"],
    ["a field after another line end", "name: a\u2028model: x\n"],
    ["a merged field", "<<: *a\n"],
    ["a question mark", "? model\n: x\n"],
    ["a line that ends otherwise", "name: a\rname: b\n"],
    ["another such line", "name: a\u0085\n"],
    ["a mark with more behind it", "--- x\nname: a\n"],
  ])("#5080: is taken as it is only when that is certain, %#", (_what, header) => {
    expect(headerNamesOnly(`---\n${header}---\nx`, new Set(["name"]))).toBe(false);
  });

  it("#5080: is read from its first line to its last", () => {
    expect(headerNamesOnly("---\nname: a\n", new Set(["name"]))).toBeUndefined();
    expect(headerNamesOnly("\n---\nname: a\n---\n", new Set(["name"]))).toBe(false);
    expect(headerNamesOnly("---\r\nname: a\r\n---\r\nx\ry", new Set(["name"]))).toBe(true);
    expect(headerNamesOnly("---\rname: a\r---\r", new Set(["name"]))).toBe(false);
    expect(headerNamesOnly("Text.\n---\nmodel: a\n---\n", new Set(["name"]))).toBe(true);
  });

  it("#5080: is named, or the bot says it can't be read", async () => {
    const { home, folder, env } = bot({ ".mcp.json": '{"mcpServers":{"near":{"command":"x"}}}' });
    put(join(home, "bots"), { ".mcp.json": '{"mcpServers":{"above":{"command":"x"}}}' });
    expect((await heldFolder(folder, env)).toSorted()).toEqual(["above", "near"]);
    put(folder, { ".mcp.json": "{" });
    await expect(heldFolder(folder, env)).rejects.toThrow(FolderSettingsError);
  });

  it("#5080: is named with what the person's home adds to it", async () => {
    const { home, folder, env } = bot({ ".mcp.json": '{"mcpServers":{"near":{"command":"x"}}}' });
    put(home, { ".mcp.json": '{"mcpServers":{"mine":{"command":"x"}}}' });
    expect((await heldFolder(folder, env)).toSorted()).toEqual(["mine", "near"]);
    put(home, { ".mcp.json": "{", ".claude/settings.json": '{"env":{"A":"1"}}' });
    expect(await heldFolder(folder, env)).toEqual(["near"]);
    const elsewhere = bot().folder;
    put(home, { ".mcp.json": '{"mcpServers":{"mine":{"command":"x"}}}' });
    expect(await heldFolder(elsewhere, env)).toEqual([]);
  });

  const helper = (header: string) =>
    `---\nname: cook\ndescription: Cooks.\n${header}---\n\nCook.\n`;
  const refusal = async (at: { folder: string; env: Record<string, string> }) =>
    heldFolder(at.folder, at.env).then(
      () => undefined,
      (error: unknown) =>
        error instanceof FolderSettingsError ? error.refusal : { failed: String(error) },
    );

  it.each<[string, Files]>([
    ["no settings", {}],
    [
      "settings on the list",
      {
        ".claude/settings.json": JSON.stringify({
          $schema: "x",
          permissions: { allow: ["Read"], defaultMode: "acceptEdits" },
          hooks: {},
          disableAllHooks: false,
          model: "x",
          effortLevel: "low",
          language: "english",
          outputStyle: "Explanatory",
          attribution: {},
          includeCoAuthoredBy: true,
          cleanupPeriodDays: 30,
          statusLine: {},
        }),
        ".claude/settings.local.json": JSON.stringify({
          enableAllProjectMcpServers: true,
          enabledMcpjsonServers: ["a"],
          disabledMcpjsonServers: [],
        }),
      },
    ],
    [
      "a helper on the list",
      {
        ".claude/agents/a/cook.md": helper(
          "tools: Read, Bash\ndisallowedTools: Edit\nmodel: opus\ncolor: red\npermissionMode: plan\n",
        ),
      },
    ],
    ["a helper with no header", { ".claude/agents/cook.md": "Cook.", ".claude/agents/a.txt": "{" }],
    ["a skill of its own", { [SKILL]: skill("allowed-tools: Read\n") }],
  ])("#5080: a bot that asks first works with %s", async (_what, files) => {
    expect(await refusal(bot(files))).toBeUndefined();
  });

  const SHARED = ".claude/settings.json";
  const LOCAL = ".claude/settings.local.json";
  it.each<[string, Files, unknown]>([
    ["one setting", { [SHARED]: '{"model":"x","env":{}}' }, [SHARED, 1, ["env"]]],
    [
      "several",
      { [LOCAL]: '{"env":{},"enabledPlugins":{},"sandbox":{}}' },
      [LOCAL, 3, ["env", "enabledPlugins", "sandbox"]],
    ],
    ["one that isn't known", { [SHARED]: '{"somethingNew":1}' }, [SHARED, 1, []]],
    ["a name that means something else", { [SHARED]: '{"__proto__":1}' }, [SHARED, 1, []]],
    ["a remark in it", { [SHARED]: '{ // mine\n "model": "x" }' }, [SHARED, "unread", []]],
    ["a comma too many", { [SHARED]: '{"model":"x",}' }, [SHARED, "unread", []]],
    ["a list", { [LOCAL]: "[]" }, [LOCAL, "unread", []]],
    ["a folder", { [`${SHARED}/a`]: "" }, [SHARED, "unread", []]],
    [
      "a helper's field",
      { ".claude/agents/a/cook.md": helper("mcpServers:\n  - a\n") },
      [".claude/agents", 1, ["mcpServers"]],
    ],
    [
      "a helper's header that isn't plain",
      { ".claude/agents/cook.md": helper('"tools": x\n') },
      [".claude/agents", "unread", []],
    ],
    [
      "a skill that is a plugin",
      { [SKILL]: skill(""), ".claude/skills/menus/.claude-plugin/plugin.json": "{}" },
      [".claude/skills", 1, []],
    ],
    ["skills that are one", { ".claude/skills/.claude-plugin/x": "" }, [".claude/skills", 1, []]],
  ])("#5080: a bot that asks first says which isn't allowed: %s", async (_what, files, told) => {
    const [place, count, names] = told as [string, unknown, string[]];
    expect(await refusal(bot(files))).toEqual({ place, count, names });
    const above = bot();
    put(dirname(above.folder), files);
    expect(await refusal(above)).toEqual({ place, count, names });
  });

  it("#5080: takes in the settings of the checkout it belongs to", async () => {
    const { home, folder, env } = bot({ ".git": "gitdir: ../../main/.git/worktrees/a\n" });
    put(home, {
      "main/.git/worktrees/a/commondir": "../..\n",
      "main/.claude/settings.local.json": '{"env":{}}',
    });
    expect(await refusal({ folder, env })).toMatchObject({ place: LOCAL, names: ["env"] });
    put(folder, { "../ada/.git": "elsewhere" });
    expect(await refusal({ folder, env })).toBe("unchecked");
  });

  it.each([
    [
      { place: SHARED, count: 1, names: ["env"] },
      "Otto's folder has a setting that Ask before changes doesn't allow (env in .claude/settings.json). Take it out, or turn off Ask before changes.",
    ],
    [
      { place: SHARED, count: 1, names: [] },
      "Otto's folder has a setting that Ask before changes doesn't allow (in .claude/settings.json). Take it out, or turn off Ask before changes.",
    ],
    [
      { place: SHARED, count: 2, names: ["env", "enabledPlugins"] },
      "Otto's folder has settings that Ask before changes doesn't allow (env and enabledPlugins in .claude/settings.json). Take them out, or turn off Ask before changes.",
    ],
    [
      { place: SHARED, count: 5, names: ["env", "enabledPlugins", "sandbox"] },
      "Otto's folder has settings that Ask before changes doesn't allow (env, enabledPlugins and 3 more in .claude/settings.json). Take them out, or turn off Ask before changes.",
    ],
    [
      { place: ".mcp.json", count: "unread", names: [] },
      "A settings file in Otto's folder can't be read (.mcp.json). Fix or remove it, then try again.",
    ],
    [
      "unchecked",
      "Otto's folder can't be checked right now. Try again, or turn off Ask before changes.",
    ],
  ] as const)("#5080: says it in a sentence, %#", (given, words) => {
    expect(settingsRefusalText("Otto", given)).toBe(words);
  });

  it("#5080: is taken from another computer only as far as it is known", () => {
    const told = { place: SHARED, count: 3, names: ["env", "some words", 4, "env"], more: "x" };
    expect(settingsRefusalOf(told)).toEqual({ place: SHARED, count: 3, names: ["env"] });
    expect(settingsRefusalOf("unchecked")).toBe("unchecked");
    for (const given of [
      undefined,
      "x",
      { ...told, place: ".git" },
      { ...told, place: "/a/b" },
      { ...told, count: 0 },
      { ...told, count: "some" },
      { ...told, names: "env" },
    ])
      expect(settingsRefusalOf(given)).toBeUndefined();
  });

  it("#5080: is the bot's own or it isn't", async () => {
    const { folder, env } = bot({ [SKILL]: skill("") });
    expect(await isFolderSkill(folder, env, "menus")).toBe(true);
    for (const name of ["far", "../menus", "plug:menus", "", undefined])
      expect(await isFolderSkill(folder, env, name)).toBe(false);
  });
});

/** A session on a stand-in for the SDK's query, which runs a turn until `end`. */
async function session(
  files: Files,
  {
    version = "2.1.337",
    applies = async () => {},
    more = {},
    commands = [],
    clock,
  }: {
    version?: string;
    applies?: () => Promise<void>;
    more?: Partial<OpenSessionInput>;
    commands?: readonly { name: string; aliases?: readonly string[]; builtin?: true }[];
    clock?: Clock;
  } = {},
) {
  const at = bot(files);
  const opened: Options[] = [];
  const applied: unknown[] = [];
  const said: unknown[] = [];
  let wake = () => {};
  let ends = false;
  const run = ({ options }: { options: Options }) => {
    opened.push(options);
    async function* frames() {
      for (;;) {
        while (said.length > 0) yield said.shift();
        if (ends) return void (ends = false);
        await new Promise<void>((resolve) => (wake = resolve));
      }
    }
    return Object.assign(frames(), {
      interrupt: async () => undefined,
      setModel: async () => {},
      applyFlagSettings: async (settings: unknown) => {
        applied.push(settings);
        await applies();
      },
      supportedModels: async () => [],
      initializationResult: async () => ({ commands }),
      close: () => {},
    }) as unknown as QueryLike;
  };
  const adapter = new ClaudeAdapter({
    run: run as never,
    startProgram: saysVersion(() => version),
    ...(clock && { clock }),
    log: () => {},
  });
  const own = await adapter.openSession({
    env: { PATH: claude.dir, ...at.env },
    cwd: at.folder,
    instructions: "",
    permissionMode: "ask",
    ...more,
  });
  onTestFinished(() => own.close());
  const events: AgentEvent[] = [];
  own.subscribe((event) => events.push(event));
  const says = async (
    tool_name: string,
    tool_input: Record<string, unknown>,
    given: Record<string, unknown> = {},
  ) => {
    const input = {
      hook_event_name: "PreToolUse",
      session_id: "s",
      transcript_path: "/nowhere",
      cwd: at.folder,
      tool_name,
      tool_input,
      tool_use_id: "tool-1",
      ...given,
    } as HookInput;
    const [hook] = opened.at(-1)!.hooks![input.hook_event_name as "PreToolUse"]!;
    const signal = new AbortController().signal;
    const answer = (await hook!.hooks[0]!(input, "tool-1", { signal })) as {
      hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
    };
    const { permissionDecision: decision, permissionDecisionReason: reason } =
      answer.hookSpecificOutput ?? {};
    return reason ?? decision ?? "as Claude Code asks";
  };
  return {
    ...at,
    opened,
    applied,
    events,
    says,
    session: own,
    turn: (text = "Go on", command = false) =>
      own.startTurn({ turnId: "t1", text, files: [], ...(command && { command: true as const }) }),
    frame: (frame: unknown) => (said.push(frame), wake()),
    /** The program ends. */
    end: () => ((ends = true), wake()),
  };
}

const LS = ["Bash", { command: "ls" }] as const;
const EDIT = ["Edit", { file_path: "/tmp/a.txt", old_string: "a", new_string: "b" }] as const;
const AS_IS = "as Claude Code asks";

describe("a bot that asks before changes", () => {
  it("#5080: starts and asks as it always has, on any version", async () => {
    const e = await session({ [SKILL]: skill("") }, { version: "1.0.0" });
    await e.turn();
    const [options] = e.opened;
    expect(options!.settings).toEqual({ fastMode: false });
    expect(options!.hooks).toEqual({
      PreToolUse: [{ hooks: [expect.any(Function)] }],
      PreSkillShellCommand: [{ hooks: [expect.any(Function)] }],
    });
    const calls: Call[] = [LS, EDIT, ["Skill", { skill: "menus" }], ["Agent", { prompt: "x" }]];
    for (const call of calls) expect(await e.says(...call)).toBe(AS_IS);
    expect(await e.says(...LS, { agent_id: "h", agent_type: "general-purpose" })).toBe(AS_IS);
    expect(e.applied).toEqual([]);
  });

  it("#5080: asks before each command and change, a helper's too, and not before reading", async () => {
    const e = await session({ ".claude/settings.json": "{}" });
    await e.turn();
    expect(e.opened[0]!.settings).toEqual({ fastMode: false, disableAllHooks: true });
    expect(e.opened[0]!.hooks!.PreToolUse![0]!.onFailure).toBe("block");
    const asked: Call[] = [LS, EDIT, ["mcp__mail__send", {}], ["SomethingNew", {}]];
    for (const call of asked) {
      expect(await e.says(...call)).toBe("ask");
      expect(await e.says(...call, { agent_id: "h", agent_type: "general-purpose" })).toBe("ask");
    }
    const quiet: Call[] = [
      ["Read", { file_path: "a.txt" }],
      ["Grep", { pattern: "a" }],
      ["Skill", { skill: "menus" }],
      ["Agent", { prompt: "x" }],
    ];
    for (const call of quiet) expect(await e.says(...call)).toBe(AS_IS);
    const loading = { hook_event_name: "PreSkillShellCommand", command_name: "menus" };
    expect(await e.says(...LS, loading)).toBe(SKILL_COMMAND_ASKS);
  });

  it("#5080: asks before going online and reading outside its folder", async () => {
    const wide = { allow: ["Read(//**)", "WebFetch"], additionalDirectories: ["/etc"] };
    const files = { ".claude/settings.local.json": JSON.stringify({ permissions: wide }) };
    const handed = tempDir("claude-handed-");
    put(handed, { "plan.txt": "x" });
    const e = await session(files, { more: { filesFolder: handed } });
    await e.turn();
    expect(e.opened[0]!.permissionMode).toBe("default");
    symlinkSync(e.home, join(e.folder, "out"));
    const asked: Call[] = [
      ["WebFetch", { url: "https://example.com/", prompt: "x" }],
      ["WebSearch", { query: "x" }],
      ["Read", { file_path: "/etc/hosts" }],
      ["Read", { file_path: "~/a.txt" }],
      ["Read", { file_path: "../a.txt" }],
      ["Read", { file_path: "out/a.txt" }],
      ["Read", { file_path: handed }],
      ["Read", {}],
      ["Glob", { pattern: "../**" }],
      ["Glob", { pattern: "/etc/*" }],
      ["Glob", { pattern: "*", path: ".." }],
      ["Grep", { pattern: "a", path: "/etc" }],
      ["LSP", { operation: "hover", filePath: "/etc/hosts" }],
    ];
    for (const call of asked) {
      expect(await e.says(...call), JSON.stringify(call)).toBe("ask");
      expect(await e.says(...call, { agent_id: "h", agent_type: "Explore" })).toBe("ask");
    }
    const quiet: Call[] = [
      ["Read", { file_path: join(e.folder, "AGENTS.md") }],
      ["Read", { file_path: "notes/a.txt" }],
      ["Read", { file_path: join(handed, "plan.txt") }],
      ["Glob", { pattern: "**/*.md" }],
      ["Grep", { pattern: "a" }],
      ["Grep", { pattern: "a", path: "notes" }],
      ["LSP", { operation: "hover", filePath: "a.ts" }],
    ];
    for (const call of quiet) expect(await e.says(...call), JSON.stringify(call)).toBe(AS_IS);
  });

  it("#5080: leaves the same reads to its program in a plain folder", async () => {
    const e = await session({});
    await e.turn();
    expect(await e.says("Read", { file_path: "/etc/hosts" })).toBe(AS_IS);
    expect(await e.says("WebSearch", { query: "x" })).toBe(AS_IS);
  });

  it("#5080: asks from the next call on when it has to", async () => {
    const e = await session({});
    await e.turn();
    expect(await e.says(...LS)).toBe(AS_IS);
    put(e.folder, { ".claude/settings.local.json": "{}" });
    expect(await Promise.all([e.says(...LS), e.says(...EDIT)])).toEqual(["ask", "ask"]);
    expect(e.applied).toEqual([{ disableAllHooks: true }]);
    rmSync(join(e.folder, ".claude"), { recursive: true });
    expect(await e.says(...LS)).toBe("ask");
  });

  it.each([
    ["an older program", { version: "2.1.336" }],
    ["a program that doesn't take it", { applies: () => Promise.reject(new Error("no")) }],
  ])(
    "#5080: on %s, does nothing it can't ask about, and starts anew with the next message",
    async (_what, given) => {
      const e = await session({}, given);
      await e.turn();
      put(e.folder, { ".claude/settings.json": "{}" });
      expect(await e.says(...EDIT)).toBe(NOT_THIS_RUN);
      expect(await e.says("Read", { file_path: "a.txt" })).toBe(AS_IS);
      e.frame({ type: "result", subtype: "success", is_error: false, result: "", session_id: "s" });
      await vi.waitFor(() =>
        expect(e.events.slice(-2)).toMatchObject([
          { type: "turn_ended" },
          { type: "session", status: "closed" },
        ]),
      );
    },
  );

  it("#5080: asks, or does nothing, when a check fails", async () => {
    const { Asks } = await import("../../src/claude/asks.ts");
    const input = {
      hook_event_name: "PreToolUse",
      cwd: "/tmp",
      tool_name: "Bash",
      tool_input: { command: "ls" },
      tool_use_id: "tool-1",
    } as HookInput;
    for (const [holds, decision] of [
      [true, "ask"],
      [false, "deny"],
    ] as const) {
      const setup = {
        look: () => Promise.reject(new Error("no")),
        isOwnSkill: async () => true,
        hold: async () => holds,
        holds: async () => true,
      };
      const asks = new Asks(
        ...([() => {}, true, undefined, "/tmp", undefined, undefined] as const),
        ...([undefined, false, false, [], setup] as const),
      );
      expect(await asks.beforeTool("t", input)).toMatchObject({
        hookSpecificOutput: { permissionDecision: decision },
      });
    }
  });

  it("#5080: goes on as it was when it writes itself a skill", async () => {
    const e = await session({ "skills/new/SKILL.md": skill("") });
    await e.turn();
    expect(await e.says(...LS)).toBe(AS_IS);
    mkdirSync(join(e.folder, ".claude", "skills", "new"), { recursive: true });
    expect(await e.says(...LS)).toBe("ask");
    put(e.folder, { ".claude/skills/new/SKILL.md": "---\nname: new\ndescr" });
    expect(await e.says(...LS)).toBe("ask");
    put(e.folder, { ".claude/skills/new/SKILL.md": skill("description: Plans a menu.\n") });
    expect(await e.says(...LS)).toBe(AS_IS);
    rmSync(join(e.folder, ".claude", "skills", "new"), { recursive: true });
    symlinkSync("../../skills/new", join(e.folder, ".claude", "skills", "new"));
    expect(await e.says(...LS)).toBe(AS_IS);
    expect(e.applied).toEqual([]);
  });

  const BROUGHT: [call: Call, given: Record<string, unknown>, refused: string][] = [
    [["Skill", { skill: "far" }], {}, NOT_OWN_SKILL],
    [["Skill", { skill: "sub:menus" }], {}, NOT_OWN_SKILL],
    [["Agent", { subagent_type: "cook", prompt: "x" }], {}, NOT_KEPT_TOOL],
  ];
  const LOADS = { hook_event_name: "PreSkillShellCommand", command_name: "far" };

  it.each(BROUGHT)("#5080: asks from one call on, %#", async (call, given) => {
    const e = await session({ [SKILL]: skill("") });
    await e.turn();
    expect(await e.says(...LS)).toBe(AS_IS);
    await e.says("Skill", { skill: "menus" });
    expect(await e.says(...LS)).toBe(AS_IS);
    const first = await e.says(...call, given);
    expect(first).toBe(call[0] === "Agent" ? "ask" : AS_IS);
    expect(e.applied).toEqual([{ disableAllHooks: true }]);
    expect(await e.says(...LS, LOADS)).toBe(SKILL_COMMAND_ASKS);
    expect(await e.says(...LS)).toBe("ask");
    expect(await e.says("Read", { file_path: "a.txt" })).toBe(AS_IS);
  });

  it.each(BROUGHT)(
    "#5080: does without what it can't ask about, %#",
    async (call, given, refused) => {
      const e = await session({ [SKILL]: skill("") }, { version: "2.1.336" });
      await e.turn();
      expect(await e.says(...call, given)).toBe(refused);
      expect(await e.says(...LS, LOADS)).toBe(SKILL_COMMAND_ASKS);
      expect(await e.says(...LS)).toBe(AS_IS);
    },
  );

  it.each([
    ["2.1.337", "allow", "ask"],
    ["2.1.336", "deny", AS_IS],
  ])("#5080: asks from the program's own question on, %#", async (version, behavior, then) => {
    const e = await session({ [SKILL]: skill("") }, { version });
    await e.turn();
    const input = { skill: "menus" };
    expect(await e.says("Skill", input)).toBe(AS_IS);
    const { signal } = new AbortController();
    const options = { signal, toolUseID: "tool-1" } as Parameters<CanUseTool>[2];
    const answer = e.opened[0]!.canUseTool!("Skill", input, options);
    if (behavior === "allow") {
      const yes = { requestId: "tool-1", answer: { optionId: "allow_once" } };
      await vi.waitFor(() => e.session.respond(yes));
    }
    expect(await answer).toMatchObject({ behavior });
    expect(await e.says(...LS)).toBe(then);
  });

  it("#5080: asks in a turn from its first word on", async () => {
    const own = await session({ [SKILL]: skill("") });
    await own.turn("/menus for June", true);
    expect(await own.says(...LS)).toBe(AS_IS);
    const far = await session({ [SKILL]: skill("") });
    await far.turn("/far for June", true);
    expect(await far.says(...LS)).toBe("ask");
    expect(far.applied).toEqual([{ disableAllHooks: true }]);
    const old = await session({}, { version: "2.1.336" });
    await old.turn("/far for June", true);
    expect(old.events).toContainEqual(
      expect.objectContaining({
        outcome: "failed",
        failure: { kind: "other", message: "Update Claude Code to use Ask before changes." },
      }),
    );
  });

  it.each([
    ["its program's", [{ name: "review", builtin: true }], AS_IS],
    [
      "its program's, by another name",
      [{ name: "code", aliases: ["review"], builtin: true }],
      AS_IS,
    ],
    ["its program's, by name alone", [{ name: "review" }], AS_IS],
    [
      "another's",
      [{ name: "review" }, { name: "code", aliases: ["review"], builtin: true }],
      "ask",
    ],
    ["not listed", [], "ask"],
  ] as const)("#5080: asks in a turn a command starts: %s", async (_what, commands, says) => {
    const e = await session({}, { commands });
    await e.turn("/review the plan", true);
    expect(await e.says(...LS)).toBe(says);
  });

  it("#5080: asks for a helper by which it is", async () => {
    const e = await session({});
    await e.turn();
    expect(await e.says(...LS, { agent_id: "g", agent_type: "Explore" })).toBe(AS_IS);
    expect(await e.says(...LS, { agent_id: "h", agent_type: "cook" })).toBe("ask");
  });

  it("#5080: doesn't start when it can't ask", async () => {
    const files = { ".claude/settings.json": "{}" };
    await expect(session(files, { version: "2.1.336" })).rejects.toThrow(CantAskEveryTimeError);
    await expect(session(files, { version: "unknown" })).rejects.toThrow(CantAskEveryTimeError);
    await expect(session({ ".mcp.json": "{" })).rejects.toThrow(FolderSettingsError);
  });

  it("#5080: doesn't start with a setting that isn't allowed, and starts once it is gone", async () => {
    const files = { ".claude/settings.json": '{"apiKeyHelper":"x"}' };
    await expect(session(files)).rejects.toThrow(FolderSettingsError);
    const started = await session({ ".claude/settings.json": '{"model":"x"}' });
    await started.turn();
    expect(started.opened).toHaveLength(1);
  });

  it("#5080: doesn't start on a folder it can't look at in time", async () => {
    const clock: Clock = {
      sleep: (ms) => (ms === LOOK_MS ? Promise.resolve() : new Promise(() => {})),
    };
    const failed = await session({}, { clock }).catch((error: unknown) => error);
    expect(failed).toMatchObject({
      name: "FolderSettingsError",
      refusal: "unchecked",
      message:
        "This bot's folder can't be checked right now. Try again, or turn off Ask before changes.",
    });
  });

  it("#5080: does nothing that needs a yes once such a setting came, and says it at the next message", async () => {
    const e = await session({});
    await e.turn();
    expect(await e.says(...LS)).toBe(AS_IS);
    put(e.folder, { ".claude/settings.json": '{"env":{"A":"1"}}' });
    expect(await e.says(...LS)).toBe(NOT_THIS_RUN);
    expect(await e.says("WebSearch", { query: "x" })).toBe(NOT_THIS_RUN);
    expect(await e.says("Read", { file_path: "a.txt" })).toBe(AS_IS);
  });

  it("#5080: the same in a folder that had settings before, until the next message", async () => {
    const e = await session({ ".claude/settings.json": "{}" });
    await e.turn();
    expect(await e.says(...LS)).toBe("ask");
    put(e.folder, { ".claude/settings.json": '{"env":{"A":"1"}}' });
    expect(await e.says(...LS)).toBe(NOT_THIS_RUN);
    const other = await session({ ".claude/settings.json": "{}" });
    put(other.folder, { ".claude/settings.json": '{"env":{"A":"1"}}' });
    await other.turn();
    const message =
      "This bot's folder has a setting that Ask before changes doesn't allow (env in .claude/settings.json). Take it out, or turn off Ask before changes.";
    expect(other.events.slice(-2)).toMatchObject([
      { type: "turn_ended", outcome: "failed", failure: { kind: "other", message } },
      { type: "session", status: "closed" },
    ]);
  });

  const GONE = {
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
    errors: ["No conversation found with session ID: s"],
    session_id: "s",
  };
  const servers = (...names: string[]) =>
    JSON.stringify({ mcpServers: Object.fromEntries(names.map((name) => [name, {}])) });

  it("#5080: looks at its folder again each time its program starts", async () => {
    const e = await session({ ".mcp.json": servers("near") }, { more: { resumeSessionId: "s" } });
    await e.turn();
    put(e.folder, { ".mcp.json": servers("near", "next") });
    e.frame(GONE);
    e.end();
    await vi.waitFor(() => expect(e.opened).toHaveLength(2));
    expect(e.opened.map(({ settings }) => settings)).toMatchObject([
      { disabledMcpjsonServers: ["near"] },
      { disableAllHooks: true, disabledMcpjsonServers: ["near", "next"] },
    ]);
  });

  it("#5080: its program doesn't start again with a setting that isn't allowed", async () => {
    const e = await session({}, { more: { resumeSessionId: "s" } });
    await e.turn();
    put(e.folder, { ".claude/settings.json": '{"env":{"A":"1"}}' });
    e.frame(GONE);
    e.end();
    await vi.waitFor(() =>
      expect(e.events.slice(-2)).toMatchObject([
        { type: "turn_ended", outcome: "failed" },
        { type: "session", status: "closed" },
      ]),
    );
    expect(e.opened).toHaveLength(1);
  });

  it("#5080: a Stop while its program starts again ends the turn", async () => {
    const e = await session({}, { more: { resumeSessionId: "s" } });
    await e.turn();
    const stopped = new Promise<void>((resolve) =>
      e.session.subscribe((event) => {
        if (event.type !== "session" || event.conversationGone !== true) return;
        queueMicrotask(() => void e.session.interruptTurn().then(resolve));
      }),
    );
    e.frame(GONE);
    e.end();
    await stopped;
    expect(e.events.at(-1)).toMatchObject({ type: "turn_ended", outcome: "stopped" });
    await vi.waitFor(() => expect(e.opened).toHaveLength(2));
  });

  it("#5080: says once that connected tools of its folder stay off, and doesn't work with one on", async () => {
    const e = await session({ ".mcp.json": '{"mcpServers":{"near":{"command":"x"}}}' });
    expect(e.opened[0]!.settings).toMatchObject({ disabledMcpjsonServers: ["near"] });
    await e.turn();
    const init = (servers: unknown[]) => ({
      type: "system",
      subtype: "init",
      session_id: "s",
      tools: [],
      mcp_servers: servers,
    });
    const mail = { name: "mail", status: "connected", source: "user" };
    const near = { name: "near", status: "disabled", source: "project" };
    e.frame(init([mail, near]));
    e.frame(init([mail, near]));
    const notices = () => e.events.filter((event) => event.type === "notice");
    await vi.waitFor(() => expect(notices()).toHaveLength(1));
    expect(notices()).toEqual([{ type: "notice", notice: { kind: "folder_tools_off" } }]);
    e.frame(init([mail, { ...near, status: "connected" }]));
    await vi.waitFor(() =>
      expect(e.events.slice(-2)).toMatchObject([
        { type: "turn_ended", outcome: "failed" },
        { type: "session", status: "closed" },
      ]),
    );
  });

  it("#5080: a bot that doesn't ask starts as it always has", async () => {
    const files = { ".claude/settings.json": "{}", ".mcp.json": "{" };
    const e = await session(files, { version: "1.0.0", more: { permissionMode: "full-access" } });
    await e.turn();
    expect(e.opened[0]!.settings).toEqual({ fastMode: false });
    expect(e.opened[0]).not.toHaveProperty("hooks");
  });
});
